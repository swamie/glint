#![cfg(not(windows))]

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_video::prelude::*;
use std::os::fd::{AsFd, FromRawFd, OwnedFd};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use wayland_backend::client::{Backend, ObjectId};
use wayland_client::protocol::{wl_buffer::WlBuffer, wl_compositor::WlCompositor, wl_registry, wl_shm, wl_shm::WlShm, wl_shm_pool::WlShmPool, wl_subcompositor::WlSubcompositor, wl_subsurface::WlSubsurface, wl_surface::WlSurface};
use wayland_client::{delegate_noop, Connection, Dispatch, EventQueue, Proxy, QueueHandle};

extern "C" {
    fn gdk_wayland_window_get_wl_surface(w: *mut gdk::ffi::GdkWindow) -> *mut std::ffi::c_void;
    fn gdk_wayland_display_get_wl_display(d: *mut gdk::ffi::GdkDisplay) -> *mut std::ffi::c_void;
}

pub fn available() -> bool {
    crate::plat::wayland() && std::env::var("GLINT_NO_NATIVE_PLAYER").map_or(true, |v| v != "1")
}

#[derive(Default)]
struct Globals {
    comp: Option<WlCompositor>,
    sub: Option<WlSubcompositor>,
    shm: Option<WlShm>,
}

impl Dispatch<wl_registry::WlRegistry, ()> for Globals {
    fn event(state: &mut Self, reg: &wl_registry::WlRegistry, ev: wl_registry::Event, _: &(), _: &Connection, qh: &QueueHandle<Self>) {
        if let wl_registry::Event::Global { name, interface, version } = ev {
            match interface.as_str() {
                "wl_compositor" => state.comp = Some(reg.bind(name, version.min(4), qh, ())),
                "wl_subcompositor" => state.sub = Some(reg.bind(name, 1, qh, ())),
                "wl_shm" => state.shm = Some(reg.bind(name, 1, qh, ())),
                _ => {}
            }
        }
    }
}
delegate_noop!(Globals: WlCompositor);
delegate_noop!(Globals: WlSubcompositor);
delegate_noop!(Globals: ignore WlShm);
delegate_noop!(Globals: WlShmPool);
delegate_noop!(Globals: ignore WlBuffer);
delegate_noop!(Globals: ignore WlSurface);
delegate_noop!(Globals: WlSubsurface);

struct Under {
    conn: Connection,
    _queue: EventQueue<Globals>,
    holder: WlSurface,
    sub: WlSubsurface,
    _buf: WlBuffer,
    _pool: WlShmPool,
}

impl Drop for Under {
    fn drop(&mut self) {
        self.sub.destroy();
        self.holder.destroy();
        let _ = self.conn.flush();
    }
}

struct Player {
    app: AppHandle,
    path: String,
    pipe: gst::Element,
    sink: gst::Element,
    under: Under,
    rect: (i32, i32, i32, i32),
    playing: bool,
    rate: f64,
    fixes: u32,
    opened: std::time::Instant,
}

impl Drop for Player {
    fn drop(&mut self) {
        // The sink that really draws (glimagesink is a bin around one) reports what it showed.
        let stats = self
            .pipe
            .downcast_ref::<gst::Bin>()
            .map(|b| b.iterate_recurse().into_iter().flatten().collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .filter(|e| e.is::<gstreamer_base::BaseSink>() && e.find_property("stats").is_some())
            .find_map(|e| e.property::<Option<gst::Structure>>("stats"));
        let (shown, dropped) = stats.map_or((0, 0), |s| (s.get::<u64>("rendered").unwrap_or(0), s.get::<u64>("dropped").unwrap_or(0)));
        crate::util::log(&format!(
            "viewer GPU picture: closed after {:.0} s; {shown} pictures shown, {dropped} dropped; {} drift fixes",
            self.opened.elapsed().as_secs_f64(),
            self.fixes
        ));
        let _ = self.pipe.set_state(gst::State::Null);
        redraw(&self.app);
    }
}

/// Ask the window's thread to commit the window again (a subsurface's new place, or its removal,
/// shows on the parent's next commit). Does not wait.
fn redraw(app: &AppHandle) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        use gtk::prelude::WidgetExt;
        if let Some(w) = a.get_webview_window("main").and_then(|w| w.gtk_window().ok()) {
            w.queue_draw();
        }
    });
}

enum Cmd {
    Open { app: AppHandle, path: String, dpy: usize, under: Under, handle: usize, rect: (i32, i32, i32, i32), t: f64, playing: bool, rate: f64, reply: std::sync::mpsc::Sender<Result<(), String>> },
    Rect((i32, i32, i32, i32)),
    Sync { t: f64, playing: bool, rate: f64, hard: bool },
    Close,
    Failed(String),
}

static OPEN_PATH: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// GStreamer calls can wait for the sink's GL thread, and that thread can wait for the compositor
/// (a frame callback while it swaps, a roundtrip while it starts). 0.1.74 made them on the window's
/// thread, so any such wait froze all of Glint ("not responding"). They run on this thread instead;
/// the window's thread only places the surface and redraws. A pipeline that is closed is stopped on
/// a thread of its own, so one that is slow to stop does not hold up the next clip.
fn send(cmd: Cmd) {
    static TX: std::sync::OnceLock<std::sync::Mutex<std::sync::mpsc::Sender<Cmd>>> = std::sync::OnceLock::new();
    let tx = TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<Cmd>();
        let _ = std::thread::Builder::new().name("glint-nvview".into()).spawn(move || {
            let mut player: Option<Player> = None;
            for cmd in rx {
                run(&mut player, cmd);
            }
        });
        std::sync::Mutex::new(tx)
    });
    let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send(cmd);
}

fn retire(p: Option<Player>) {
    if let Some(p) = p {
        *OPEN_PATH.lock().unwrap_or_else(|e| e.into_inner()) = String::new();
        let _ = std::thread::Builder::new().name("glint-nvview-end".into()).spawn(move || drop(p));
    }
}

fn run(player: &mut Option<Player>, cmd: Cmd) {
    match cmd {
        Cmd::Open { app, path, dpy, under, handle, rect, t, playing, rate, reply } => {
            if player.as_ref().is_some_and(|p| p.path == path) {
                drop(under);
                rect_of(player, rect);
                sync_of(player, t, playing, rate, true);
                let _ = reply.send(Ok(()));
                return;
            }
            retire(player.take());
            let r = open(app, path, dpy, under, handle, rect).map(|p| {
                *OPEN_PATH.lock().unwrap_or_else(|e| e.into_inner()) = p.path.clone();
                *player = Some(p);
                sync_of(player, t, playing, rate, true);
            });
            if let Err(e) = &r {
                crate::util::log(&format!("viewer GPU picture: not used: {e}"));
            }
            let _ = reply.send(r);
        }
        Cmd::Rect(r) => rect_of(player, r),
        Cmd::Sync { t, playing, rate, hard } => sync_of(player, t, playing, rate, hard),
        Cmd::Close => retire(player.take()),
        Cmd::Failed(path) => {
            if player.as_ref().is_some_and(|p| p.path == path) {
                retire(player.take());
            }
        }
    }
}

#[derive(serde::Serialize, Clone)]
struct Note {
    path: String,
    why: String,
}

/// Run `f` on the window's thread (GTK and the Wayland objects live there) and wait for its answer.
fn on_main<R: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> R + Send + 'static) -> Result<R, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let a = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&a));
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "the window did not answer".to_string())
}

fn to_window(win: &gtk::ApplicationWindow, x: f64, y: f64, w: f64, h: f64, dpr: f64) -> (i32, i32, i32, i32) {
    use gtk::prelude::WidgetExt;
    let k = if dpr > 0.0 { dpr / win.scale_factor().max(1) as f64 } else { 1.0 };
    ((x * k).round() as i32, (y * k).round() as i32, (w * k).round().max(1.0) as i32, (h * k).round().max(1.0) as i32)
}

fn make_under(win: &gtk::ApplicationWindow) -> Result<(Under, usize), String> {
    use glib::translate::ToGlibPtr;
    use gtk::prelude::WidgetExt;
    let gw = win.window().ok_or("the window is not shown")?;
    let display = gw.display();
    if !display.type_().name().contains("Wayland") {
        return Err("not a Wayland window".into());
    }
    let dpy = unsafe { gdk_wayland_display_get_wl_display(display.to_glib_none().0) };
    let top = unsafe { gdk_wayland_window_get_wl_surface(gw.to_glib_none().0) };
    if dpy.is_null() || top.is_null() {
        return Err("the window has no Wayland surface".into());
    }
    let backend = unsafe { Backend::from_foreign_display(dpy as *mut _) };
    let conn = Connection::from_backend(backend);
    let mut queue = conn.new_event_queue::<Globals>();
    let qh = queue.handle();
    let _reg = conn.display().get_registry(&qh, ());
    let mut g = Globals::default();
    queue.roundtrip(&mut g).map_err(|e| format!("wayland: {e}"))?;
    let (Some(comp), Some(subc), Some(shm)) = (g.comp.clone(), g.sub.clone(), g.shm.clone()) else {
        return Err("the compositor lacks wl_subcompositor or wl_shm".into());
    };
    let top_id = unsafe { ObjectId::from_ptr(WlSurface::interface(), top as *mut _) }.map_err(|_| "bad window surface".to_string())?;
    let top = WlSurface::from_id(&conn, top_id).map_err(|_| "bad window surface".to_string())?;
    // A surface needs a picture to be shown, and so do the ones in it: one clear pixel.
    let fd = unsafe { libc::memfd_create(c"glint-nvview".as_ptr(), libc::MFD_CLOEXEC) };
    if fd < 0 {
        return Err("memfd_create failed".into());
    }
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    if unsafe { libc::ftruncate(std::os::fd::AsRawFd::as_raw_fd(&fd), 4) } != 0 {
        return Err("ftruncate failed".into());
    }
    let pool = shm.create_pool(fd.as_fd(), 4, &qh, ());
    let buf = pool.create_buffer(0, 1, 1, 4, wl_shm::Format::Argb8888, &qh, ());
    let holder = comp.create_surface(&qh, ());
    let sub = subc.get_subsurface(&holder, &top, &qh, ());
    sub.place_below(&top);
    sub.set_desync();
    let empty = comp.create_region(&qh, ());
    holder.set_input_region(Some(&empty));
    empty.destroy();
    holder.attach(Some(&buf), 0, 0);
    holder.commit();
    conn.flush().map_err(|e| format!("wayland: {e}"))?;
    let handle = holder.id().as_ptr() as usize;
    Ok((Under { conn, _queue: queue, holder, sub, _buf: buf, _pool: pool }, handle))
}
delegate_noop!(Globals: wayland_client::protocol::wl_region::WlRegion);

/// The sink, told which Wayland connection the window uses (a sink with its own connection could
/// not put its surface inside the window's).
/// Returns what playbin gets and the element that is placed (VideoOverlay).
fn make_sink(dpy: usize) -> Result<(gst::Element, gst::Element), String> {
    let wayland = std::env::var("GLINT_NV_SINK").is_ok_and(|v| v == "wayland");
    if !wayland {
        // NVDEC's pictures come over in plain memory (a cheap copy of the small YUV picture) and glimagesink turns them
        // into RGB on the GPU: handing it NVDEC's own GL textures showed only green in a test compositor.
        if let Ok(bin) = gst::parse_bin_from_description("capsfilter caps=video/x-raw ! glimagesink name=s force-aspect-ratio=true", true) {
            use gstreamer_gl::prelude::ContextGLExt;
            let display = gl_display(dpy)?;
            let ctx = gst::Context::new(gstreamer_gl::GL_DISPLAY_CONTEXT_TYPE, true);
            ctx.set_gl_display(&display);
            bin.set_context(&ctx);
            let s = bin.by_name("s").ok_or("glimagesink")?;
            return Ok((bin.upcast(), s));
        }
    }
    let sink = gst::ElementFactory::make("waylandsink").build().map_err(|_| "no video sink (glimagesink, waylandsink)".to_string())?;
    let mut ctx = gst::Context::new("GstWlDisplayHandleContextType", true);
    {
        use glib::translate::{ToGlibPtr, ToGlibPtrMut};
        let s = ctx.get_mut().ok_or("context")?.structure_mut();
        unsafe {
            let mut v = glib::Value::from_type(glib::Type::POINTER);
            glib::gobject_ffi::g_value_set_pointer(v.to_glib_none_mut().0, dpy as *mut _);
            gst::ffi::gst_structure_set_value(s.as_mut_ptr(), c"handle".as_ptr(), v.to_glib_none().0);
        }
    }
    sink.set_context(&ctx);
    Ok((sink.clone(), sink))
}

/// The window's Wayland connection as GStreamer's GL display, made once. Each GLDisplayWayland
/// starts a thread that reads the connection and is never freed: 0.1.74 made one per clip, and
/// with dozens of them reading the same connection the window's own events came later and later.
fn gl_display(dpy: usize) -> Result<gstreamer_gl::GLDisplay, String> {
    static D: std::sync::Mutex<Option<(usize, gstreamer_gl::GLDisplay)>> = std::sync::Mutex::new(None);
    let mut d = D.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((p, g)) = d.as_ref() {
        if *p == dpy {
            return Ok(g.clone());
        }
    }
    let g: gstreamer_gl::GLDisplay = unsafe { gstreamer_gl_wayland::GLDisplayWayland::with_display(dpy) }.map_err(|e| e.to_string())?.upcast();
    *d = Some((dpy, g.clone()));
    Ok(g)
}

/// glimagesink's GL window shares the window's Wayland connection and binds its own wl_seat, so it
/// receives EVERY pointer event over Glint's window (Wayland sends them to each wl_pointer of the
/// app). For each one glimagesink, on its GL thread, sends a navigation event up the pipeline and
/// posts a message, which takes the sink's lock. A streaming thread that holds that lock while it
/// waits for the GL thread (negotiation while the clip opens) then waits forever, and so does the
/// window's thread at its next position query: Glint froze when the mouse moved while a clip was
/// opening (0.1.74, glint.log ends at "viewer GPU picture: opened"). The page has every control, so
/// the sink's mouse, key and scroll handlers are blocked. They are connected when the sink makes its
/// GL context (NULL to READY), so `sink` must be in READY when this is called.
/// Returns how many handlers were blocked (3 when it worked).
fn mute_gl_input(sink: &gst::Element) -> u32 {
    use glib::translate::{IntoGlib, ToGlibPtr};
    use gstreamer_gl::prelude::GLContextExt;
    let Some(ctx) = sink.find_property("context").and_then(|_| sink.property::<Option<gstreamer_gl::GLContext>>("context")) else { return 0 };
    let Some(win) = ctx.window() else { return 0 };
    let obj: *mut glib::gobject_ffi::GObject = win.upcast_ref::<glib::Object>().to_glib_none().0;
    let mut n = 0;
    for name in [c"mouse-event", c"key-event", c"scroll-event"] {
        let id = unsafe { glib::gobject_ffi::g_signal_lookup(name.as_ptr(), win.type_().into_glib()) };
        if id != 0 {
            n += unsafe { glib::gobject_ffi::g_signal_handlers_block_matched(obj as *mut _, glib::gobject_ffi::G_SIGNAL_MATCH_ID, id, 0, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
        }
    }
    n
}

fn init_gst() -> Result<(), String> {
    gst::init().map_err(|e| format!("gstreamer: {e}"))?;
    static RANKS: std::sync::Once = std::sync::Once::new();
    RANKS.call_once(|| {
        let reg = gst::Registry::get();
        for n in ["nvh264dec", "nvh265dec", "nvav1dec", "nvvp9dec", "nvvp8dec"] {
            if let Some(f) = reg.lookup_feature(n) {
                f.set_rank(gst::Rank::Primary);
            }
        }
        if let Some(f) = reg.lookup_feature("openh264dec") {
            f.set_rank(gst::Rank::Marginal);
        }
    });
    Ok(())
}

fn open(app: AppHandle, path: String, dpy: usize, under: Under, handle: usize, r: (i32, i32, i32, i32)) -> Result<Player, String> {
    init_gst()?;
    let (vsink, sink) = make_sink(dpy)?;
    let ov = sink.dynamic_cast_ref::<gstreamer_video::VideoOverlay>().ok_or("the sink cannot be placed")?;
    unsafe { ov.set_window_handle(handle) };
    let _ = ov.set_render_rectangle(0, 0, r.2, r.3);
    if sink.find_property("context").is_some() {
        if vsink.set_state(gst::State::Ready).is_err() {
            let _ = vsink.set_state(gst::State::Null);
            return Err("the GL sink could not start".into());
        }
        let muted = mute_gl_input(&sink);
        if muted < 3 {
            crate::util::log(&format!("viewer GPU picture: only {muted} of the GL window's 3 input handlers were blocked"));
        }
    }
    let uri = glib::filename_to_uri(&path, None).map_err(|e| e.to_string())?;
    let pipe = match gst::ElementFactory::make("playbin").property("uri", uri.as_str()).property("video-sink", &vsink).build() {
        Ok(p) => p,
        Err(_) => {
            let _ = vsink.set_state(gst::State::Null);
            return Err("playbin is missing".into());
        }
    };
    pipe.set_property_from_str("flags", "video");
    let bus = pipe.bus().ok_or("no bus")?;
    let (a, p2) = (app.clone(), path.clone());
    let shown = std::sync::atomic::AtomicBool::new(false);
    bus.set_sync_handler(move |_, msg| {
        use gst::MessageView;
        match msg.view() {
            MessageView::AsyncDone(_) if !shown.swap(true, std::sync::atomic::Ordering::Relaxed) => {
                let _ = a.emit("nv-shown", Note { path: p2.clone(), why: decoders(&msg.src().map(|s| s.clone())) });
            }
            MessageView::Error(e) => {
                let why = format!("{} ({})", e.error(), e.debug().map(|d| d.to_string()).unwrap_or_default());
                crate::util::log(&format!("viewer GPU picture: {why}"));
                let _ = a.emit("nv-failed", Note { path: p2.clone(), why });
                send(Cmd::Failed(p2.clone()));
            }
            _ => {}
        }
        gst::BusSyncReply::Drop
    });
    let player = Player { app: app.clone(), path, pipe, sink, under, rect: r, playing: false, rate: 1.0, fixes: 0, opened: std::time::Instant::now() };
    if player.pipe.set_state(gst::State::Paused).is_err() {
        retire(Some(player));
        return Err("the clip could not be opened".into());
    }
    redraw(&app);
    crate::util::log(&format!("viewer GPU picture: opened at {}x{}", r.2, r.3));
    Ok(player)
}

fn decoders(src: &Option<gst::Object>) -> String {
    let Some(bin) = src.as_ref().and_then(|s| s.downcast_ref::<gst::Bin>().cloned()) else { return String::new() };
    bin.iterate_recurse()
        .into_iter()
        .flatten()
        .filter_map(|e| e.factory().map(|f| f.name().to_string()))
        .filter(|n| n.ends_with("dec") && !n.contains("bin"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn rect_of(player: &mut Option<Player>, r: (i32, i32, i32, i32)) {
    let Some(pl) = player.as_mut() else { return };
    if r == pl.rect {
        return;
    }
    pl.under.sub.set_position(r.0, r.1);
    pl.under.holder.commit();
    let _ = pl.under.conn.flush();
    if let Some(ov) = pl.sink.dynamic_cast_ref::<gstreamer_video::VideoOverlay>() {
        let _ = ov.set_render_rectangle(0, 0, r.2, r.3);
        ov.expose();
    }
    pl.rect = r;
    redraw(&pl.app);
}

fn sync_of(player: &mut Option<Player>, t: f64, playing: bool, rate: f64, hard: bool) {
    let Some(pl) = player.as_mut() else { return };
    let rate = if rate > 0.0 { rate } else { 1.0 };
    let changed = hard || playing != pl.playing || (rate - pl.rate).abs() > 1e-3;
    let pos = pl.pipe.query_position::<gst::ClockTime>().map(|c| c.nseconds() as f64 / 1e9);
    let drift = pos.map_or(1.0, |p| (p - t).abs());
    if !changed && (!playing || drift < 0.1) {
        return;
    }
    if !changed {
        pl.fixes += 1;
    }
    let at = (t + if playing { 0.03 * rate } else { 0.0 }).max(0.0);
    let flags = gst::SeekFlags::FLUSH | gst::SeekFlags::ACCURATE;
    let _ = pl.pipe.seek(rate, flags, gst::SeekType::Set, gst::ClockTime::from_nseconds((at * 1e9) as u64), gst::SeekType::None, gst::ClockTime::NONE);
    if playing != pl.playing {
        let _ = pl.pipe.set_state(if playing { gst::State::Playing } else { gst::State::Paused });
    }
    pl.playing = playing;
    pl.rate = rate;
}

fn gtk_win(app: &AppHandle) -> Result<gtk::ApplicationWindow, String> {
    app.get_webview_window("main").ok_or("no main window")?.gtk_window().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn nv_open(app: AppHandle, path: String, x: f64, y: f64, w: f64, h: f64, dpr: f64, t: f64, playing: bool, rate: f64) -> Result<(), String> {
    if !available() {
        return Err("off".into());
    }
    if !std::path::Path::new(&path).is_file() {
        return Err("the clip is gone".into());
    }
    if *OPEN_PATH.lock().unwrap_or_else(|e| e.into_inner()) == path {
        return nv_rect(app, x, y, w, h, dpr).map(|_| send(Cmd::Sync { t, playing, rate, hard: true }));
    }
    let a = app.clone();
    let (under, handle, dpy, rect) = on_main(&app, move |_| -> Result<_, String> {
        use glib::translate::ToGlibPtr;
        use gtk::prelude::WidgetExt;
        let win = gtk_win(&a)?;
        let gw = win.window().ok_or("the window is not shown")?;
        let dpy = unsafe { gdk_wayland_display_get_wl_display(gw.display().to_glib_none().0) as usize };
        let (under, handle) = make_under(&win)?;
        let r = to_window(&win, x, y, w, h, dpr);
        under.sub.set_position(r.0, r.1);
        under.holder.commit();
        let _ = under.conn.flush();
        win.queue_draw();
        Ok((under, handle, dpy, r))
    })?
    .inspect_err(|e| crate::util::log(&format!("viewer GPU picture: not used: {e}")))?;
    let (tx, rx) = std::sync::mpsc::channel();
    send(Cmd::Open { app, path, dpy, under, handle, rect, t, playing, rate, reply: tx });
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "the GPU picture did not start in time".to_string())?
}

#[tauri::command(async)]
pub fn nv_rect(app: AppHandle, x: f64, y: f64, w: f64, h: f64, dpr: f64) -> Result<(), String> {
    let a = app.clone();
    let r = on_main(&app, move |_| gtk_win(&a).map(|win| to_window(&win, x, y, w, h, dpr)))??;
    send(Cmd::Rect(r));
    Ok(())
}

#[tauri::command(async)]
pub fn nv_sync(t: f64, playing: bool, rate: f64, hard: bool) -> Result<(), String> {
    send(Cmd::Sync { t, playing, rate, hard });
    Ok(())
}

#[tauri::command(async)]
pub fn nv_close() -> Result<(), String> {
    send(Cmd::Close);
    Ok(())
}

#[tauri::command(async)]
pub fn nv_sound(core: tauri::State<'_, std::sync::Arc<crate::core::Core>>, path: String) -> Result<String, String> {
    crate::preview::sound(core.inner(), &path)
}

#[tauri::command]
pub fn nv_available() -> bool {
    available()
}
