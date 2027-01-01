use crate::core::{Core, Status};
use crate::library::ClipMeta;
use crate::settings::Settings;
use crate::{blur, hotkeys, library, util, win};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder};

type St<'a> = State<'a, Arc<Core>>;

pub fn tray_toggle(app: &AppHandle) -> bool {
    let Some(w) = app.get_webview_window("main") else {
        show_main(app);
        return false;
    };
    if !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false) {
        show_main(app);
        return false;
    }
    hide_main(app)
}

pub fn hide_main(app: &AppHandle) -> bool {
    let Some(w) = app.get_webview_window("main") else { return false };
    let _ = w.hide();
    crate::stage::run::look_again();
    if let Some(l) = app.get_webview_window(LIBRARY_WINDOW) {
        let _ = l.close();
    }
    crate::wvmem::follow(&w);
    true
}

pub fn main_place(app: &AppHandle) -> crate::gametray::Win {
    use crate::gametray::Win;
    let Some(w) = app.get_webview_window("main") else { return Win::Away };
    if !w.is_visible().unwrap_or(false) {
        return Win::Away;
    }
    let lib_front = app.get_webview_window(LIBRARY_WINDOW).is_some_and(|l| l.is_focused().unwrap_or(false));
    if !w.is_minimized().unwrap_or(false) && (w.is_focused().unwrap_or(false) || lib_front) {
        Win::Front
    } else {
        Win::Back
    }
}

pub fn open_clips_folder(settings: &crate::settings::Settings) -> Result<(), String> {
    let dir = PathBuf::from(&settings.clips_dir);
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(windows)]
    return std::process::Command::new("explorer").arg(dir).spawn().map(|_| ()).map_err(|e| e.to_string());
    #[cfg(not(windows))]
    return crate::plat::open(dir);
}

#[tauri::command]
fn open_recordings_folder(core: St) -> Result<(), String> {
    let s = core.settings();
    let name = crate::util::sanitize_filename(if s.record_folder.trim().is_empty() { "Recordings" } else { s.record_folder.trim() });
    let dir = PathBuf::from(&s.clips_dir).join(name);
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(windows)]
    return std::process::Command::new("explorer").arg(dir).spawn().map(|_| ()).map_err(|e| e.to_string());
    #[cfg(not(windows))]
    return crate::plat::open(dir);
}

pub(crate) const PAGE_ANSWERS: Duration = Duration::from_secs(5);
static ASKED: AtomicU64 = AtomicU64::new(0);
static ANSWERED: AtomicU64 = AtomicU64::new(0);
static CLOSE_AFTER_EXPORT: AtomicBool = AtomicBool::new(false);
static UPDATE_READY: AtomicBool = AtomicBool::new(false);
static CLOSE_AFTER_HOLD: AtomicBool = AtomicBool::new(false);
static HOLD_CHANGES: AtomicU64 = AtomicU64::new(0);
/// A stream that starts again or a jam that changes its host lets go of the window for a few seconds.
const HOLD_PAUSE: Duration = Duration::from_secs(10);

fn ask_page(app: &AppHandle, how: &'static str) {
    use tauri::Emitter;
    let n = ASKED.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    thread::spawn(move || {
        let _ = app.emit("close-asked", how);
        thread::sleep(PAGE_ANSWERS);
        if ANSWERED.load(Ordering::SeqCst) >= n {
            return;
        }
        util::log("window: its page does not answer; going on without it");
        if how == "quit" {
            crate::quit::ask_first(&app, quit_now);
        } else if app.state::<Arc<Core>>().settings().close_to_tray {
            close_main_for_good(&app);
        } else {
            crate::quit::ask_first(&app, close_main);
        }
    });
}

fn ready_for_update(app: &AppHandle) -> bool {
    use tauri::Emitter;
    UPDATE_READY.store(false, Ordering::SeqCst);
    let _ = app.emit("close-asked", "update");
    let until = std::time::Instant::now() + PAGE_ANSWERS * 2;
    while !UPDATE_READY.load(Ordering::SeqCst) && std::time::Instant::now() < until {
        thread::sleep(Duration::from_millis(100));
    }
    UPDATE_READY.load(Ordering::SeqCst)
}

static PAGE_ALIVE: AtomicBool = AtomicBool::new(false);

fn look_at_page(app: &AppHandle, window_seen: &mut bool) -> crate::trial::Page {
    use crate::trial::Page;
    use tauri::Emitter;
    if app.get_webview_window("main").is_none() || crate::warm::going() {
        return if *window_seen { Page::NoWindow } else { Page::Expected };
    }
    *window_seen = true;
    PAGE_ALIVE.store(false, Ordering::SeqCst);
    let _ = app.emit("alive-asked", ());
    let until = std::time::Instant::now() + PAGE_ANSWERS;
    while !PAGE_ALIVE.load(Ordering::SeqCst) && std::time::Instant::now() < until {
        thread::sleep(Duration::from_millis(100));
    }
    if PAGE_ALIVE.load(Ordering::SeqCst) { Page::Answers } else { Page::Silent }
}

fn watch_trial(app: AppHandle, minimized: bool) {
    if !crate::update::on_trial() {
        return crate::update::cleanup();
    }
    thread::spawn(move || {
        let mut window_seen = minimized;
        loop {
            let page = look_at_page(&app, &mut window_seen);
            if crate::update::trial_over(util::now_secs() as u64, page) {
                return;
            }
            thread::sleep(Duration::from_secs(if util::now_secs() < 30.0 { 2 } else { 10 }));
        }
    });
}

fn hold_is_over(closed_by_player: bool, held: bool, changed_since: bool, visible: bool) -> bool {
    closed_by_player && !held && !changed_since && !visible
}

/// A plugin began or stopped holding the window. After the last one the close it delayed is finished.
pub fn hold_changed(app: &AppHandle) {
    use tauri::Emitter;
    let n = HOLD_CHANGES.fetch_add(1, Ordering::SeqCst) + 1;
    if crate::music::keep_open() {
        if let Some(w) = app.get_webview_window("main") {
            crate::wvmem::follow(&w);
        }
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(HOLD_PAUSE);
        let Some(w) = app.get_webview_window("main") else { return };
        let changed = HOLD_CHANGES.load(Ordering::SeqCst) != n;
        if hold_is_over(CLOSE_AFTER_HOLD.load(Ordering::SeqCst), crate::music::keep_open(), changed, w.is_visible().unwrap_or(true)) {
            crate::wvmem::follow(&w);
            let _ = app.emit("close-asked", "hold-over");
        }
    });
}

/// A plugin's key may be starting what holds the window next.
pub fn plugin_key(app: &AppHandle) {
    if CLOSE_AFTER_HOLD.load(Ordering::SeqCst) {
        hold_changed(app);
    }
}

fn close_main(app: &AppHandle) {
    if !app.state::<Arc<Core>>().settings().close_to_tray {
        return quit_now(app);
    }
    let Some(w) = app.get_webview_window("main") else { return };
    if crate::music::keep_open() {
        CLOSE_AFTER_HOLD.store(true, Ordering::SeqCst);
        hide_main(app);
    } else if !crate::warm::keep(app, app.state::<Arc<Core>>().inner(), &w) {
        crate::warm::drop_now(app);
    }
}

/// A page that does not answer is not worth keeping.
fn close_main_for_good(app: &AppHandle) {
    if crate::music::keep_open() {
        close_main(app);
    } else {
        crate::warm::drop_now(app);
    }
}

pub fn window_closed(app: &AppHandle) {
    ANSWERED.store(ASKED.load(Ordering::SeqCst), Ordering::SeqCst);
    CLOSE_AFTER_HOLD.store(false, Ordering::SeqCst);
    crate::music::page_gone();
    crate::plugins::page_gone();
    if let Some(l) = app.get_webview_window(LIBRARY_WINDOW) {
        let _ = l.close();
    }
    for (label, d) in app.webview_windows() {
        if label.starts_with(DOCK_PREFIX) {
            let _ = d.close();
        }
    }
    crate::websrc::close_except(app, &[]);
}

fn ask_to_quit(app: &AppHandle) {
    if crate::quit::asking() {
        return;
    }
    if app.get_webview_window("main").is_some() && !crate::warm::unused() {
        ask_page(app, "quit");
    } else {
        crate::quit::ask_first(app, quit_now);
    }
}

fn quit_now(app: &AppHandle) {
    let core = app.state::<Arc<Core>>();
    crate::longrec::finish(&core, 15);
    core.rec.stop();
    app.exit(0);
}

pub fn show_main(app: &AppHandle) {
    WOKEN.store(false, Ordering::SeqCst);
    CLOSE_AFTER_EXPORT.store(false, Ordering::SeqCst);
    CLOSE_AFTER_HOLD.store(false, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main").filter(|_| !crate::warm::going()) {
        crate::warm::take(&w);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        crate::stage::run::look_again();
        crate::wvmem::follow(&w);
        return;
    }
    open_main(app, true);
}

static WOKEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static WOKE_AT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

pub fn wake_main(app: &AppHandle) {
    *WOKE_AT.lock().unwrap() = Some(std::time::Instant::now());
    match app.get_webview_window("main").filter(|_| !crate::warm::going()) {
        Some(w) if crate::warm::take(&w) => WOKEN.store(true, std::sync::atomic::Ordering::SeqCst),
        Some(_) => return,
        None => {
            WOKEN.store(true, std::sync::atomic::Ordering::SeqCst);
            util::log("window: opened out of sight for a plugin");
            open_main(app, false);
        }
    }
    let app = app.clone();
    thread::spawn(move || loop {
        thread::sleep(std::time::Duration::from_secs(30));
        let Some(w) = app.get_webview_window("main") else { return };
        if !WOKEN.load(std::sync::atomic::Ordering::SeqCst) || w.is_visible().unwrap_or(true) {
            return;
        }
        let idle = WOKE_AT.lock().unwrap().is_none_or(|t| t.elapsed() > std::time::Duration::from_secs(120));
        if idle && !crate::music::keep_open() {
            util::log("window: closed again after a plugin's keybind");
            crate::warm::drop_now(&app);
            return;
        }
    });
}

/// Tauri lists a window only once it is made. Two of one name could be made at the same time, and when one of them
/// closed, the other was no longer listed: it stayed on the screen, and nothing in it worked.
static OPENING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Held from the look at the list until the window is made. Never on the main thread, which makes the window.
pub fn one_opens() -> std::sync::MutexGuard<'static, ()> {
    OPENING.lock().unwrap_or_else(|e| e.into_inner())
}

fn open_main(app: &AppHandle, visible: bool) {
    let app = app.clone();
    thread::spawn(move || {
        let _one = one_opens();
        for _ in 0..100 {
            match app.get_webview_window("main") {
                None => {
                    crate::warm::gone();
                    break;
                }
                Some(_) if !crate::warm::going() => {
                    if visible {
                        show_main(&app);
                    }
                    return;
                }
                Some(_) => thread::sleep(Duration::from_millis(20)),
            }
        }
        let b = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .visible(visible)
            .title("Glint")
            .inner_size(1320.0, 840.0)
            .min_inner_size(980.0, 620.0)
            .decorations(false)
            .background_color(tauri::window::Color(7, 10, 16, 255))
            .initialization_script(crate::assets::page_script())
            .initialization_script_for_all_frames(crate::websrc::WIDGET_TEST)
            .on_new_window({
                let app = app.clone();
                move |url, features| dock_window(&app, url, features)
            })
            .center();
        #[cfg(not(windows))]
        let b = if crate::nvview::available() { b.transparent(true).background_color(tauri::window::Color(7, 10, 16, 0)) } else { b };
        let built = b.build();
        match &built {
            Ok(_) => crate::wvmem::fresh(),
            Err(e) => util::log(&format!("window: could not be made: {e}")),
        }
        if let Ok(w) = &built {
            let owner = app.clone();
            let hide = w.clone();
            crate::stage::run::watch(w);
            w.on_window_event(move |e| {
                if matches!(e, tauri::WindowEvent::Resized(_)) {
                    crate::stage::run::look_again();
                }
                if let (tauri::WindowEvent::CloseRequested { api, .. }, false) = (e, crate::session::ending()) {
                    api.prevent_close();
                    ask_page(&owner, "close");
                }
                if matches!(e, tauri::WindowEvent::Focused(true)) {
                    crate::wvmem::rests(&hide, false);
                } else if matches!(e, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(_)) {
                    crate::wvmem::follow(&hide);
                }
                if matches!(e, tauri::WindowEvent::Destroyed) {
                    crate::livepreview::page_gone(hide.label());
                    crate::stage::run::page_gone(hide.label());
                    crate::warm::gone();
                    window_closed(&owner);
                }
            });
            #[cfg(windows)]
            if let Ok(h) = w.hwnd() {
                let hwnd = h.0 as isize;
                let _ = app.run_on_main_thread(move || {
                    if !win::calm_frame(hwnd) {
                        util::log("window: the frame subclass was refused");
                    }
                });
            }
        }
        if let Ok(w) = &built {
            crate::camperm::install(w, app.state::<Arc<Core>>().inner().clone());
            crate::wvseal::no_file_frames(w);
        }
        if built.is_ok() {
            let zoom = app.state::<Arc<Core>>().settings().ui_zoom;
            apply_zoom(&app, zoom);
            crate::polish::apply_icon(&app, &app.state::<Arc<Core>>().settings());
        }
    });
}

/// Whether enough of a window's title lies on a monitor to take hold of it.
fn in_reach(x: i32, y: i32, width: u32, monitors: &[win::Monitor]) -> bool {
    const TITLE: i32 = 16;
    monitors.iter().any(|m| (x + width as i32).min(m.x + m.width as i32) - x.max(m.x) >= 80 && (m.y..m.y + m.height as i32).contains(&(y + TITLE)))
}

/// A dock's window comes back where it was, and that monitor may be gone.
fn bring_into_reach(app: &AppHandle, w: &tauri::WebviewWindow) {
    let (Ok(at), Ok(size)) = (w.outer_position(), w.outer_size()) else { return };
    let monitors = win::monitors();
    if monitors.is_empty() || in_reach(at.x, at.y, size.width, &monitors) {
        return;
    }
    let main = app.get_webview_window("main").and_then(|m| m.outer_position().ok()).filter(|p| in_reach(p.x + 60, p.y + 60, size.width, &monitors));
    let _ = match main {
        Some(p) => w.set_position(tauri::PhysicalPosition::new(p.x + 60, p.y + 60)),
        None => w.center(),
    };
}

const DOCK_PREFIX: &str = "dock-";
static DOCK_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

fn dock_window(app: &AppHandle, url: tauri::Url, features: tauri::webview::NewWindowFeatures) -> tauri::webview::NewWindowResponse<tauri::Wry> {
    if url.as_str() != "about:blank" {
        util::log(&format!("window: refused to open {url}"));
        return tauri::webview::NewWindowResponse::Deny;
    }
    let label = format!("{DOCK_PREFIX}{}", DOCK_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .window_features(features)
        .title("Glint")
        .min_inner_size(220.0, 140.0)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(7, 10, 16, 255))
        .disable_drag_drop_handler()
        .on_document_title_changed(|w, title| {
            let _ = w.set_title(&title);
        })
        .build();
    match built {
        Ok(w) => {
            let zoom = app.state::<Arc<Core>>().settings().ui_zoom;
            let _ = w.set_zoom(zoom.clamp(50, 200) as f64 / 100.0);
            bring_into_reach(app, &w);
            tauri::webview::NewWindowResponse::Create { window: w }
        }
        Err(e) => {
            util::log(&format!("window: the dock window could not be made: {e}"));
            tauri::webview::NewWindowResponse::Deny
        }
    }
}

const LIBRARY_WINDOW: &str = "library";

#[tauri::command]
fn open_library_window(app: AppHandle) {
    thread::spawn(move || {
        let _one = one_opens();
        if let Some(w) = app.get_webview_window(LIBRARY_WINDOW) {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            return;
        }
        let built = WebviewWindowBuilder::new(&app, LIBRARY_WINDOW, WebviewUrl::App("libwin.html".into()))
            .title("Glint Library")
            .inner_size(760.0, 620.0)
            .min_inner_size(380.0, 320.0)
            .decorations(false)
            .background_color(tauri::window::Color(7, 10, 16, 255))
            // Files dropped on this window are not for it. Without Tauri's handler its drag events are not
            // sent at all, so the editor's listener (which hears every window's) never takes them for its own.
            .disable_drag_drop_handler()
            .initialization_script(crate::assets::page_script())
            .build();
        match &built {
            Ok(w) => {
                #[cfg(windows)]
                if let Ok(h) = w.hwnd() {
                    let hwnd = h.0 as isize;
                    let _ = app.run_on_main_thread(move || {
                        let _ = win::calm_frame(hwnd);
                    });
                }
                let zoom = app.state::<Arc<Core>>().settings().ui_zoom;
                let _ = w.set_zoom(zoom.clamp(50, 200) as f64 / 100.0);
            }
            Err(e) => util::log(&format!("library window: could not create it: {e}")),
        }
    });
}

#[derive(Serialize)]
struct AppState {
    settings: Settings,
    monitors: Vec<win::Monitor>,
    status: Status,
    ffmpeg: Option<String>,
    blur: Option<String>,
    hardware: win::Hardware,
    version: &'static str,
    auto: crate::capture2::AutoInfo,
    store: bool,
}

#[tauri::command(async)]
fn get_state(core: St) -> AppState {
    let started = std::time::Instant::now();
    let s = core.settings();
    let state = AppState {
        auto: crate::capture2::resolve_auto(&core, false),
        monitors: win::monitors(),
        status: core.status(),
        ffmpeg: util::find_exe(&s.ffmpeg_path, "ffmpeg").map(|p| p.to_string_lossy().into_owned()),
        blur: blur::find(&s).map(|p| p.to_string_lossy().into_owned()),
        hardware: win::hardware(),
        version: concat!(env!("CARGO_PKG_VERSION"), env!("GLINT_BUILD_TAG")),
        store: crate::store::ON,
        settings: s,
    };
    static FIRST: std::sync::Once = std::sync::Once::new();
    FIRST.call_once(|| util::log(&format!("startup: the window's first state took {} ms, {:.1} s after Glint started", started.elapsed().as_millis(), util::now_secs())));
    state
}

#[tauri::command(async)]
fn save_settings(app: AppHandle, core: St, settings: Settings) -> Status {
    core.apply_settings(settings);
    apply_zoom(&app, core.settings().ui_zoom);
    core.status()
}

fn apply_zoom(app: &AppHandle, percent: u32) {
    for (label, w) in app.webview_windows() {
        if label == "main" || label == LIBRARY_WINDOW || label.starts_with(DOCK_PREFIX) {
            let _ = w.set_zoom(percent.clamp(50, 200) as f64 / 100.0);
        }
    }
}

#[tauri::command(async)]
fn get_status(core: St) -> Status {
    core.status()
}

#[tauri::command(async)]
fn startup_state() -> String {
    crate::store::startup_state()
}

#[tauri::command]
fn launch_id() -> String {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| format!("{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0))).clone()
}

#[tauri::command(async)]
fn toggle_recording(core: St) -> Status {
    core.toggle_recording();
    core.status()
}

#[tauri::command(async)]
fn clip_now(core: St, seconds: u32) -> Result<ClipMeta, String> {
    core.clip_blocking(seconds.clamp(5, 3600), -1)
}

#[tauri::command(async)]
fn screenshot_now(core: St, monitor: Option<i32>) -> Result<ClipMeta, String> {
    crate::screenshot::take(core.inner(), monitor.unwrap_or(-1), false)
}

#[tauri::command(async)]
fn record_toggle(core: St) -> Result<serde_json::Value, String> {
    crate::longrec::toggle(core.inner())
}
#[tauri::command(async)]
fn record_space(core: St) -> Option<u64> {
    crate::longrec::space(&core)
}
#[tauri::command]
fn record_status() -> serde_json::Value {
    let mut v = crate::longrec::status();
    v["discord"] = serde_json::json!(crate::appaudio::discord_exes());
    v
}
/// The encoder that Auto takes for recordings and streams, tested once for each ffmpeg, graphics card and driver.
#[tauri::command(async)]
fn tested_encoder(core: St) -> String {
    let s = core.settings();
    util::find_exe(&s.ffmpeg_path, "ffmpeg").map(|f| crate::recorder::resolve_encoder(&f, "auto")).unwrap_or_default()
}
/// The page could not begin a recording that a key asked for.
#[tauri::command(async)]
fn record_refused(core: St) {
    crate::recend::by_itself(&core.settings());
}
#[tauri::command]
fn record_marker(core: St) -> Result<usize, String> {
    crate::longrec::marker(core.inner())
}
#[tauri::command]
fn record_pause(core: St) -> Result<serde_json::Value, String> {
    crate::longrec::pause(core.inner())
}
#[tauri::command(async)]
fn record_split(core: St) -> Result<serde_json::Value, String> {
    crate::longrec::split(core.inner())
}

/// The body is the picture, so that 33 MB of pixels do not go through JSON.
#[tauri::command(async)]
fn screenshot_out(core: St, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
    use crate::screenshot::{copy_edit, save_edit, save_edit_as, Edited};
    let head = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else { return Err("No picture arrived".into()) };
    let number = |name: &str| head(name).parse::<u32>().unwrap_or(0);
    let edit = if head("x-kind") == "rgba" { Edited::pixels(number("x-width"), number("x-height"), body.clone())? } else { Edited::File(body.clone()) };
    let id = head("x-id");
    match head("x-to") {
        "clipboard" => {
            let title = core.lib.lock().unwrap().get(id).map(|c| c.title).unwrap_or_default();
            copy_edit(core.inner(), &edit, &title).map(|()| serde_json::Value::Null)
        }
        "size" => edit.file().map(|f| serde_json::json!({ "size": f.len() })),
        "file" => save_edit_as(core.inner(), id, &edit).map(|name| name.map_or(serde_json::Value::Null, |title| serde_json::json!({ "title": title }))),
        to => save_edit(core.inner(), id, &edit, to == "replace", head("x-layers")).and_then(|meta| {
            let mut out = serde_json::to_value(&meta).map_err(|e| e.to_string())?;
            out["layers"] = crate::shotstore::has_edit(&meta.id).into();
            Ok(out)
        }),
    }
}

fn picture_of(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(body) => Ok(body.clone()),
        _ => Err("No picture arrived".into()),
    }
}

/// The edit that is open, saved as it goes on. `x-id` is the screenshot, `x-from` what `draft` takes, the body the document.
#[tauri::command(async)]
fn shot_draft_put(core: St, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let head = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let id = head("x-id");
    let path = core.lib.lock().unwrap().get(id).map(|c| c.path);
    if path.is_none() && !id.starts_with(crate::shotstore::PASTED) {
        return Err("Clip not found".into());
    }
    crate::shotstore::draft(id, head("x-from"), Path::new(&path.unwrap_or_default()), &picture_of(&request)?)
}

#[tauri::command(async)]
fn shot_draft_drop(id: String, name: Option<String>) {
    crate::shotstore::drop_draft(&id, name.as_deref());
}

#[tauri::command(async)]
fn shot_drafts() -> Vec<String> {
    crate::shotstore::drafts()
}

#[tauri::command(async)]
fn shot_edit_open(core: St, id: String) -> Result<Option<serde_json::Value>, String> {
    let path = core.lib.lock().unwrap().get(&id).map(|c| c.path).unwrap_or_default();
    Ok(crate::shotstore::open(&id, Path::new(&path))?.map(|k| serde_json::json!({ "draft": k.draft, "name": k.name, "doc": k.doc, "changed": k.changed })))
}

#[tauri::command(async)]
fn shot_original(name: String) -> Result<tauri::ipc::Response, String> {
    crate::shotstore::original(&name).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
fn shot_paste(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    crate::shotstore::pasted(&picture_of(&request)?)
}

/// Reads the text in a part of the picture, with what Windows brings.
#[tauri::command(async)]
fn shot_text(request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
    let head = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let number = |name: &str| head(name).parse::<u32>().unwrap_or(0);
    crate::shottext::read(number("x-width"), number("x-height"), &picture_of(&request)?, head("x-lang")).and_then(|r| serde_json::to_value(r).map_err(|e| e.to_string()))
}

#[tauri::command(async)]
fn shot_text_languages() -> Vec<crate::shottext::Language> {
    crate::shottext::languages()
}

#[tauri::command(async)]
fn shot_store_put(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else { return Err("No picture arrived".into()) };
    crate::shotstore::put(request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or_default(), body)
}

#[tauri::command(async)]
fn shot_store_get(name: String) -> Result<tauri::ipc::Response, String> {
    crate::shotstore::get(&name).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
fn shot_store_list(kind: String) -> Vec<String> {
    crate::shotstore::list(&kind)
}

#[tauri::command(async)]
fn shot_store_delete(name: String) -> Result<(), String> {
    crate::shotstore::delete(&name)
}

#[tauri::command(async)]
fn screenshot_at(core: St, id: String, at: f64, path: Option<String>) -> Result<ClipMeta, String> {
    crate::screenshot::at_moment(core.inner(), &id, at, path)
}

#[tauri::command(async)]
fn list_clips(core: St) -> Vec<ClipMeta> {
    core.lib.lock().unwrap().visible()
}

#[tauri::command(async)]
fn rescan_library(core: St) -> Result<Vec<ClipMeta>, String> {
    if let Some(why) = core.rescan() {
        return Err(why.into());
    }
    crate::icons::fill_in_background(core.inner().clone());
    Ok(core.lib.lock().unwrap().visible())
}

#[tauri::command(async)]
fn rename_clip(core: St, id: String, title: String) -> Result<ClipMeta, String> {
    core.rename_clip(&id, &title)
}

#[tauri::command(async)]
fn rename_plan(core: St, ids: Vec<String>, opts: crate::naming::BulkOpts) -> Vec<crate::naming::PlanRow> {
    crate::naming::plan(&core, &ids, &opts)
}

#[tauri::command(async)]
fn rename_clips(core: St, ids: Vec<String>, opts: crate::naming::BulkOpts) -> Result<crate::naming::BulkDone, String> {
    let done = crate::naming::apply(&core, &ids, &opts)?;
    core.emit("clips-changed", String::new());
    Ok(done)
}

#[tauri::command(async)]
fn undo_rename_clips(core: St, token: String) -> Result<crate::naming::BulkDone, String> {
    let done = crate::naming::undo(&core, &token)?;
    core.emit("clips-changed", String::new());
    Ok(done)
}

#[tauri::command(async)]
fn set_favorite(core: St, id: String, favorite: bool) -> Result<ClipMeta, String> {
    core.lib.lock().unwrap().get_saved(&id)?;
    core.lib.lock().unwrap().update(&id, |c| c.favorite = favorite).ok_or_else(|| "Clip not found".into())
}

fn bin_clip(core: &Core, id: &str) -> Result<(), String> {
    core.lib.lock().unwrap().get_saved(id)?;
    core.bin_clip(id)
}

#[tauri::command(async)]
fn delete_clip(core: St, id: String) -> Result<(), String> {
    bin_clip(&core, &id)
}

#[tauri::command(async)]
fn copy_clip(core: St, id: String) -> Result<(), String> {
    let meta = core.lib.lock().unwrap().get_saved(&id)?;
    if !Path::new(&meta.path).is_file() {
        return Err("The clip file no longer exists".into());
    }
    if crate::library::is_shot(&meta) {
        let ffmpeg = crate::util::find_exe(&core.settings().ffmpeg_path, "ffmpeg");
        return crate::screenshot::copy_to_clipboard(ffmpeg.as_deref(), &meta.path);
    }
    files_to_clipboard(&[meta.path.as_str()])
}

#[cfg(not(windows))]
pub fn files_to_clipboard(paths: &[&str]) -> Result<(), String> {
    crate::plat::set_clipboard_files(&paths.iter().map(std::path::PathBuf::from).collect::<Vec<_>>())
}

#[cfg(windows)]
pub fn files_to_clipboard(paths: &[&str]) -> Result<(), String> {
    use clipboard_win::{formats, Clipboard, Setter};
    let _clip = Clipboard::new_attempts(10).map_err(|e| format!("Clipboard is busy: {e}"))?;
    formats::FileList.write_clipboard(paths).map_err(|e| format!("Could not copy: {e}"))
}

#[tauri::command(async)]
fn delete_clips(core: St, ids: Vec<String>) -> Result<usize, String> {
    let mut done = 0;
    let mut failed = 0;
    let _once = library::batch(&core.lib);
    for id in &ids {
        if core.lib.lock().unwrap().get_saved(id).is_err() {
            continue;
        }
        match bin_clip(&core, id) {
            Ok(()) => done += 1,
            Err(e) if e == library::STILL_MOVING => return Err(e),
            Err(_) => failed += 1,
        }
    }
    if failed > 0 {
        return Err(format!("{failed} of {} clips could not be moved to the Recycle Bin", ids.len()));
    }
    Ok(done)
}

#[tauri::command(async)]
fn copy_clips(core: St, ids: Vec<String>) -> Result<usize, String> {
    let paths: Vec<String> = {
        let lib = core.lib.lock().unwrap();
        ids.iter().filter_map(|id| lib.get_saved(id).ok()).map(|m| m.path).filter(|p| Path::new(p).is_file()).collect()
    };
    if paths.is_empty() {
        return Err("The clip files no longer exist".into());
    }
    files_to_clipboard(&paths.iter().map(String::as_str).collect::<Vec<_>>())?;
    Ok(paths.len())
}

#[tauri::command(async)]
fn set_favorites(core: St, ids: Vec<String>, favorite: bool) {
    let mut lib = core.lib.lock().unwrap();
    for c in lib.clips.iter_mut().filter(|c| !c.draft && ids.contains(&c.id)) {
        c.favorite = favorite;
    }
    lib.save();
}

#[tauri::command(async)]
fn set_game(core: St, ids: Vec<String>, game: String) -> Result<(), String> {
    core.set_game(&ids, &game)
}

#[tauri::command(async)]
fn sort_by_game(core: St) -> Result<usize, String> {
    core.sort_by_game()
}

#[derive(Serialize)]
struct SoundInfo {
    id: &'static str,
    name: &'static str,
}

#[tauri::command]
fn list_sounds() -> Vec<SoundInfo> {
    crate::sound::SOUNDS.iter().map(|(id, name)| SoundInfo { id, name }).collect()
}

#[tauri::command(async)]
fn audio_devices() -> crate::audio::DeviceList {
    crate::audio::list_devices()
}

#[tauri::command]
fn audio_levels() -> crate::audio::Levels {
    crate::audio::levels()
}

#[tauri::command(async)]
fn mixer_levels(core: St, audio: crate::live::Audio) -> serde_json::Value {
    crate::live::idle_levels(core.inner(), audio)
}

#[tauri::command(async)]
fn audio_programs() -> Vec<crate::appaudio::Program> {
    crate::appaudio::programs()
}

#[tauri::command(async)]
fn preview_sound(core: St, shot: Option<bool>, rec: Option<bool>) {
    let s = core.settings();
    if rec == Some(true) {
        for which in [crate::sound::Which::RecStart, crate::sound::Which::RecStop] {
            if let Some(spec) = crate::sound::Spec::of(&s, which, true) {
                crate::sound::play(&spec, 5);
                thread::sleep(Duration::from_millis(900));
            }
        }
        return;
    }
    let which = if shot == Some(true) { crate::sound::Which::Shot } else { crate::sound::Which::Clip };
    let Some(spec) = crate::sound::Spec::of(&s, which, true) else { return };
    crate::sound::warm(&spec, &s.ffmpeg_path, 5);
    crate::sound::play(&spec, 5);
}

#[tauri::command(async)]
fn pick_sound_file() -> Option<String> {
    rfd::FileDialog::new().add_filter("Audio", &["wav", "mp3", "m4a", "aac", "ogg", "opus", "flac", "wma"]).pick_file().map(|p| p.to_string_lossy().into_owned()).inspect(|p| crate::assets::chosen(p))
}

#[tauri::command(async)]
fn list_games(core: St) -> Vec<crate::games::Game> {
    core.games.lock().unwrap().list.clone()
}

#[tauri::command(async)]
fn pick_game_icon(core: St, game: String) -> Result<Option<crate::games::Game>, String> {
    let Some(file) = rfd::FileDialog::new().add_filter("Images", &["png", "jpg", "jpeg", "webp", "ico", "bmp", "gif"]).pick_file() else { return Ok(None) };
    core.games.lock().unwrap().set_icon(&game, &file).map(Some)
}

#[tauri::command(async)]
fn find_game_icon(core: St, game: String) -> Option<crate::games::Game> {
    crate::icons::find_again(&core.games, &crate::icons::RealHost, &game)
}

#[tauri::command(async)]
fn move_clips(core: St, ids: Vec<String>, folder: String) -> Result<usize, String> {
    core.move_clips(&ids, &folder)
}

#[tauri::command(async)]
fn move_clips_to(core: St, ids: Vec<String>, dir: String) -> Result<usize, String> {
    core.move_clips_to(&ids, &dir)
}

#[tauri::command(async)]
fn pick_move_folder(core: St, id: String) -> Option<String> {
    let start = core.lib.lock().unwrap().get(&id).and_then(|c| std::path::Path::new(&c.path).parent().map(|p| p.to_path_buf())).unwrap_or_else(|| core.settings().clips_dir.into());
    rfd::FileDialog::new().set_directory(start).pick_folder().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn list_folders(core: St) -> Vec<String> {
    core.folders()
}

#[tauri::command(async)]
fn create_folder(core: St, name: String) -> Result<String, String> {
    core.create_folder(&name)
}

#[tauri::command(async)]
fn rename_folder(core: St, from: String, to: String) -> Result<String, String> {
    core.rename_folder(&from, &to)
}

#[tauri::command(async)]
fn delete_folder(core: St, name: String) -> Result<(), String> {
    core.delete_folder(&name)
}

#[tauri::command(async)]
fn reveal_clip(core: St, id: String) -> Result<(), String> {
    let meta = core.lib.lock().unwrap().get_saved(&id)?;
    util::reveal(std::path::Path::new(&meta.path))
}

#[tauri::command(async)]
fn open_clips_dir(core: St) -> Result<(), String> {
    open_clips_folder(&core.settings())
}

#[tauri::command(async)]
fn cfa_status(core: St) -> crate::cfa::Status {
    crate::cfa::status(&core.settings())
}

#[tauri::command(async)]
fn cfa_open_settings() -> Result<(), String> {
    crate::cfa::open_settings()
}

#[tauri::command(async)]
fn export_encoders(core: St) -> crate::expout::Encoders {
    match crate::util::find_exe(&core.settings().ffmpeg_path, "ffmpeg") {
        Some(f) => crate::expout::encoders(&f),
        None => Default::default(),
    }
}

#[tauri::command(async)]
fn pick_folder(core: St) -> Option<String> {
    rfd::FileDialog::new().set_directory(core.settings().clips_dir).pick_folder().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn goes_with_glint(path: String) -> bool {
    crate::cfa::goes_with_glint(&path)
}

#[tauri::command]
fn thumb_retry(core: St, id: String, broken: Option<bool>) -> bool {
    static WAITING: std::sync::Mutex<(std::collections::VecDeque<(String, bool)>, bool)> = std::sync::Mutex::new((std::collections::VecDeque::new(), false));
    let Some(ffmpeg) = crate::util::find_exe(&core.settings().ffmpeg_path, "ffmpeg") else { return false };
    let broken = broken.unwrap_or(false);
    {
        let mut w = WAITING.lock().unwrap_or_else(|e| e.into_inner());
        if !w.0.iter().any(|(i, b)| *i == id && *b == broken) {
            w.0.push_back((id, broken));
        }
        if w.1 {
            return true;
        }
        w.1 = true;
    }
    let c = core.inner().clone();
    std::thread::spawn(move || loop {
        let next = {
            let mut w = WAITING.lock().unwrap_or_else(|e| e.into_inner());
            let next = w.0.pop_front();
            if next.is_none() {
                w.1 = false;
            }
            next
        };
        let Some((id, broken)) = next else { break };
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| crate::polish::retry_thumb_as(&c, &ffmpeg, &id, crate::util::unix_ms(), broken)));
    });
    true
}

#[tauri::command]
fn thumbs_refresh(core: St, all: bool) -> Result<serde_json::Value, String> {
    let (job, count) = crate::polish::refresh_thumbs(core.inner(), all)?;
    Ok(serde_json::json!({ "job": job, "count": count }))
}

#[tauri::command]
fn editor_prep_cancel() {
    crate::edcache::cancel();
}

#[tauri::command(async)]
fn editor_audio_tracks(core: St, id: String) -> Result<Vec<crate::editor::AudioTrack>, String> {
    let meta = core.lib.lock().unwrap().get(&id).ok_or("Clip not found")?;
    crate::editor::audio_tracks(&core.settings(), &meta)
}

#[tauri::command(async)]
fn clip_track_names(core: St, id: String) -> Result<Vec<String>, String> {
    let meta = core.lib.lock().unwrap().get(&id).ok_or("Clip not found")?;
    crate::editor::track_names(&core.settings(), &meta)
}

fn export_events(core: &St) -> crate::editor::SendProgress {
    let core = core.inner().clone();
    Box::new(move |e| core.emit("export-progress", e))
}

#[tauri::command(async)]
fn export_clip(core: St, id: String, opts: crate::editor::ExportOpts) -> Result<ClipMeta, String> {
    let _working = crate::update::working();
    let meta = core.lib.lock().unwrap().get(&id).ok_or("Clip not found")?;
    let new = crate::editor::export_cancellable(&core.settings(), &meta, &opts, &id, export_events(&core)).inspect_err(|e| util::log(&format!("export of {id}: {e}")))?;
    core.lib.lock().unwrap().add(new.clone());
    if meta.draft {
        crate::projects::mark_exported(core.inner(), &id);
    }
    core.emit("clips-changed", new.id.clone());
    Ok(new)
}

#[tauri::command(async)]
fn cancel_export(id: String) -> bool {
    crate::editor::cancel_export(&id)
}

#[tauri::command(async)]
fn export_project(core: St, id: String, opts: crate::editor::ExportOpts) -> Result<ClipMeta, String> {
    let _working = crate::update::working();
    let (target, sources) = crate::projexport::sources_of(core.inner(), &id)?;
    let new = crate::projexport::export_cancellable(&core.settings(), &target, &sources, &opts, &id, export_events(&core)).inspect_err(|e| util::log(&format!("export project {id}: {e}")))?;
    core.lib.lock().unwrap().add(new.clone());
    crate::projects::mark_exported(core.inner(), &id);
    core.emit("clips-changed", new.id.clone());
    Ok(new)
}
#[tauri::command(async)]
fn replace_clips(core: St, id: String, ids: Vec<String>, adopt: bool, expect: Option<f64>) -> Result<crate::core::Replaced, String> {
    let ffmpeg = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg");
    let probe = |p: &Path| ffmpeg.as_ref().and_then(|f| library::probe(f, p, false)).map(|x| x.duration);
    let done = core.replace_clips(&id, &ids, adopt, expect.unwrap_or(0.0), &probe, &|p| trash::delete(p).map_err(|e| format!("it could not be moved to the Recycle Bin ({e})")))?;
    core.emit("clips-changed", String::new());
    Ok(done)
}

#[tauri::command(async)]
fn take_pending_edit(core: St) -> Option<String> {
    core.take_pending_edit()
}

#[tauri::command]
fn take_pending_page(core: St) -> Option<String> {
    core.take_pending_page()
}

#[tauri::command(async)]
fn clipboard_text() -> String {
    #[cfg(windows)]
    return clipboard_win::get_clipboard_string().unwrap_or_default();
    #[cfg(not(windows))]
    return crate::plat::clipboard_text();
}

#[tauri::command(async)]
fn editor_waveforms(core: St, id: String) -> Result<Vec<crate::editor::Waveform>, String> {
    let meta = core.lib.lock().unwrap().get(&id).ok_or("Clip not found")?;
    crate::editor::waveforms(&core.settings(), &meta)
}

#[tauri::command(async)]
fn editor_thumbs(core: St, id: String, count: u32) -> Result<Vec<String>, String> {
    let meta = core.lib.lock().unwrap().get(&id).ok_or("Clip not found")?;
    crate::editor::thumbs(&core.settings(), &meta, count)
}

#[tauri::command(async)]
fn editor_audio_info(core: St, path: String) -> Result<crate::editor::AudioInfo, String> {
    crate::assets::chosen(&path);
    crate::editor::audio_info(&core.settings(), &path)
}

#[tauri::command(async)]
fn editor_overlay_png(data: String) -> Result<String, String> {
    crate::editor::save_overlay_png(&data)
}

#[tauri::command(async)]
fn system_fonts(fresh: Option<bool>) -> Vec<crate::fonts::SysFont> {
    crate::fonts::list(fresh.unwrap_or(false))
}

#[tauri::command(async)]
fn system_font_bytes(path: String, index: Option<u32>) -> Result<tauri::ipc::Response, String> {
    crate::fonts::bytes(&path, index.unwrap_or(0)).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
fn pick_audio_file() -> Option<String> {
    rfd::FileDialog::new().add_filter("Audio", &["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac", "wma", "mp4", "mkv", "mov", "webm"]).pick_file().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn pick_video_files() -> Vec<String> {
    rfd::FileDialog::new().add_filter("Videos", crate::library::VIDEO_EXTS).pick_files().unwrap_or_default().into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

#[tauri::command(async)]
fn pick_media_file() -> Option<String> {
    rfd::FileDialog::new().add_filter("Pictures, GIFs and videos", &crate::editor::MEDIA_EXT).pick_file().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn pick_scene_file() -> Option<String> {
    rfd::FileDialog::new().add_filter("Streamlabs themes and OBS scenes", &["overlay", "json"]).pick_file().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn pick_lut_file() -> Option<String> {
    rfd::FileDialog::new().add_filter("LUT files", &["cube", "3dl"]).pick_file().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn editor_media_info(core: St, path: String) -> Result<crate::editor::MediaInfo, String> {
    crate::assets::chosen(&path);
    crate::editor::media_info(&core.settings(), &path)
}

#[tauri::command(async)]
fn update_state() -> crate::update::UpdateInfo {
    crate::update::load()
}

#[tauri::command(async)]
fn update_check(core: St) -> crate::update::UpdateInfo {
    let info = crate::update::check(core.settings().update_early);
    core.emit("update-changed", info.clone());
    info
}

#[tauri::command(async)]
fn update_install(app: AppHandle, core: St, agreed: crate::quit::UnderWay) -> Result<Option<crate::quit::UnderWay>, String> {
    // Keeps an automatic update from restarting Glint into the tray under this one.
    let _working = crate::update::working();
    let mut info = crate::update::check(core.settings().update_early);
    if !info.error.is_empty() {
        info = crate::update::load();
    }
    core.emit("update-changed", info.clone());
    if !info.available {
        return Err(match info.blocked.as_str() {
            "no-file" => format!("Glint {} has no {} download yet. Try again in a few minutes", info.latest_name, info.platform),
            "package" => "This copy of Glint was installed from a package: update it with your system's package manager".into(),
            _ => "Glint is already up to date".into(),
        });
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("Glint's own folder was not found")?.to_path_buf();
    let emitter = core.inner().clone();
    crate::update::install_into(&info, &dir, &mut |pct| emitter.emit("update-progress", serde_json::json!({ "pct": pct })))?;
    if let Some(now) = crate::quit::not_agreed(&core, agreed) {
        util::log(&format!("update: {} is in place; asking before the restart: {now:?}", info.latest));
        return Ok(Some(now));
    }
    util::log(&format!("update: installed {} over {}; restarting", info.latest, info.current));
    if crate::update::relaunch(&crate::update::own_program(&dir), false, Some(core.clipping_wanted())).is_err() {
        crate::update::undo_swap();
        return Err(crate::update::E_NO_START.into());
    }
    app.exit(0);
    Ok(None)
}

const AUTO_RETRY: std::time::Duration = std::time::Duration::from_secs(6 * 3600);

struct AutoUpdate {
    calm: u32,
    failed: Option<(String, std::time::Instant)>,
    last_why: String,
}

impl AutoUpdate {
    fn state(app: &AppHandle, core: &Arc<Core>, available: bool) -> crate::update::AutoState {
        let window_open = app.get_webview_window("main").is_some_and(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false));
        crate::update::AutoState {
            enabled: core.settings().update_auto,
            available,
            window_open,
            game: None,
            connected: crate::music::keep_open(),
            jobs: core.jobs.active(),
            working: crate::update::working_now() + usize::from(!crate::deps::installing().is_empty()),
        }
    }

    fn blocker(app: &AppHandle, core: &Arc<Core>, available: bool) -> Option<String> {
        let mut s = Self::state(app, core, available);
        if let Some(why) = crate::update::auto_blocker(&s) {
            return Some(why);
        }
        s.game = core.game_running();
        crate::update::auto_blocker(&s)
    }

    fn tick(&mut self, app: &AppHandle, core: &Arc<Core>) {
        if crate::store::ON {
            return;
        }
        let mut info = crate::update::load();
        let in_place = crate::update::in_place();
        let failed_lately = self.failed.as_ref().is_some_and(|(v, at)| *v == info.latest && at.elapsed() < AUTO_RETRY);
        let waiting = in_place || (crate::update::wanted_by_itself(&info) && !failed_lately);
        if let Some(why) = Self::blocker(app, core, waiting) {
            if self.calm > 0 || (waiting && core.settings().update_auto && why != self.last_why) {
                util::log(&format!("update: {} waits: {why}", if info.latest.is_empty() { "the update" } else { info.latest.as_str() }));
            }
            self.last_why = why;
            self.calm = 0;
            return;
        }
        self.calm += 1;
        if self.calm < crate::update::AUTO_CALM_MINUTES {
            return;
        }
        self.calm = 0;
        let Ok(exe) = std::env::current_exe() else { return };
        let Some(dir) = exe.parent().map(|d| d.to_path_buf()) else { return };
        if !in_place {
            let found = info.latest;
            info = crate::update::check(core.settings().update_early);
            core.emit("update-changed", info.clone());
            if let Some(why) = crate::update::why_not_now(&info) {
                util::log(&format!("update: {found} is not installed: {why}"));
                self.failed = Some((found, std::time::Instant::now()));
                return;
            }
            util::log(&format!("update: installing {} by itself (no game running, window closed, nothing in progress)", info.latest));
            if let Err(e) = crate::update::install_into(&info, &dir, &mut |_| {}) {
                util::log(&format!("update: the automatic install of {} failed: {e}", info.latest));
                self.failed = Some((info.latest.clone(), std::time::Instant::now()));
                return;
            }
        }
        let not_now = Self::blocker(app, core, true).or_else(|| {
            let page = app.get_webview_window("main").is_some() && !crate::warm::unused();
            if page && !ready_for_update(app) {
                return Some("the window holds an unsaved edit or an export, or does not answer".into());
            }
            Self::blocker(app, core, true)
        });
        if let Some(why) = not_now {
            util::log(&format!("update: {} is in place; Glint restarts later: {why}", info.latest));
            self.last_why = why;
            return;
        }
        util::log(&format!("update: installed {} over {}; restarting in the tray", info.latest, info.current));
        if crate::update::relaunch(&crate::update::own_program(&dir), true, Some(core.clipping_wanted())).is_err() {
            crate::update::undo_swap();
            self.failed = Some((info.latest.clone(), std::time::Instant::now()));
            return;
        }
        app.exit(0);
    }
}

#[tauri::command(async)]
fn bug_report_info(core: St) -> crate::bugreport::BugInfo {
    crate::bugreport::info(&core)
}

#[tauri::command]
fn ui_log(text: String) {
    let line: String = text.chars().filter(|c| !c.is_control()).take(400).collect();
    crate::util::log(&format!("ui: {line}"));
}

#[tauri::command(async)]
fn send_bug_report(core: St, text: String, contact: String, include_log: bool) -> Result<(), String> {
    crate::bugreport::send(&core, &text, &contact, include_log)
}

#[tauri::command(async)]
fn feedback_info(core: St) -> crate::bugreport::FeedbackInfo {
    crate::bugreport::feedback_info(&core)
}

#[tauri::command(async)]
fn send_feedback(core: St, stars: u8, text: String, contact: String) -> Result<(), String> {
    crate::bugreport::send_feedback(&core, stars, &text, &contact)
}

#[tauri::command(async)]
fn send_suggestion(core: St, text: String, name: String, shots: Vec<String>) -> Result<(), String> {
    crate::bugreport::send_suggestion(&core, &text, &name, &shots)
}

#[tauri::command(async)]
fn list_jobs(core: St) -> Vec<crate::jobs::Job> {
    core.jobs.list()
}

#[tauri::command(async)]
fn plain_export_answer(ask: String, keep: bool) {
    crate::jobs::answer(&ask, keep);
}

#[tauri::command(async)]
fn cancel_job(core: St, id: String) -> bool {
    core.jobs.cancel(&id)
}

#[tauri::command(async)]
fn clear_jobs(core: St) {
    core.jobs.clear_finished();
}

#[tauri::command(async)]
fn import_sources() -> Vec<crate::import::Source> {
    crate::import::sources()
}

#[tauri::command(async)]
fn import_scan(core: St, path: String) -> Result<Vec<crate::import::Found>, String> {
    crate::import::scan(core.inner(), &path)
}

#[tauri::command(async)]
fn import_run(core: St, items: Vec<crate::import::Found>, copy: bool, place: Option<String>, folder: Option<String>) -> Result<usize, String> {
    let _working = crate::update::working();
    crate::import::run(core.inner(), items, copy, place.as_deref(), folder.as_deref())
}

#[tauri::command(async)]
fn import_files(core: St, paths: Vec<String>, copy: bool, folder: Option<String>) -> Result<Vec<crate::import::Dropped>, String> {
    let _working = crate::update::working();
    crate::import::import_files(core.inner(), paths, copy, folder.as_deref().unwrap_or(""), "")
}

#[tauri::command(async)]
fn pick_import_folder() -> Option<String> {
    rfd::FileDialog::new().pick_folder().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn blur_clip(core: St, id: String, drop_source: Option<bool>, look: Option<crate::editor::Color>) -> Result<(), String> {
    core.lib.lock().unwrap().get_saved(&id)?;
    core.inner().blur_clip(id, drop_source.unwrap_or(false), look)
}

#[tauri::command(async)]
fn compress_clip(core: St, id: String, mb: u32) -> Result<crate::jobs::Job, String> {
    core.lib.lock().unwrap().get_saved(&id)?;
    crate::compress::enqueue(core.inner(), id, mb)
}

#[tauri::command(async)]
fn join_clips(core: St, ids: Vec<String>) -> Result<crate::projects::Project, String> {
    crate::projects::join_clips(core.inner(), ids)
}

#[tauri::command(async)]
fn project_open(core: St, id: String) -> Result<serde_json::Value, String> {
    crate::projects::ensure_blanks(core.inner(), &id);
    crate::projects::open(core.inner(), &id)
}

#[tauri::command(async)]
fn project_add_blank(core: St, id: String) -> Result<serde_json::Value, String> {
    crate::projects::add_blank(core.inner(), &id)
}

#[tauri::command(async)]
fn list_projects(core: St) -> Vec<crate::projects::Project> {
    crate::projects::list(core.inner())
}

#[tauri::command(async)]
fn create_project(core: St, name: String) -> crate::projects::Project {
    crate::projects::create(core.inner(), &name)
}

#[tauri::command(async)]
fn project_add_clips(core: St, id: String, ids: Vec<String>, replace_blank: Option<bool>) -> Result<crate::projects::Added, String> {
    crate::projects::add_replacing(core.inner(), &id, ids, replace_blank.unwrap_or(false))
}

#[tauri::command(async)]
fn project_save_state(core: St, id: String, state: String) -> Result<crate::projects::Project, String> {
    crate::projects::save_state(core.inner(), &id, &state)
}

#[tauri::command(async)]
fn project_state(id: String) -> Option<String> {
    crate::projects::state(&id)
}

#[tauri::command(async)]
fn rename_project(core: St, id: String, name: String) -> Result<crate::projects::Project, String> {
    crate::projects::rename(core.inner(), &id, &name)
}

#[tauri::command(async)]
fn duplicate_project(core: St, id: String, name: String) -> Result<crate::projects::Project, String> {
    crate::projects::duplicate(core.inner(), &id, &name)
}

#[tauri::command(async)]
fn delete_project(core: St, id: String) -> bool {
    crate::projects::delete(core.inner(), &id)
}

#[tauri::command]
fn suspend_hotkeys(on: bool) {
    hotkeys::suspend(on);
}

#[tauri::command(async)]
fn fire_keybind(core: St, id: String) {
    core.inner().on_hotkey(&id);
}

#[tauri::command]
fn window_key(code: String, down: bool, ctrl: bool, shift: bool, alt: bool, win: bool) {
    hotkeys::window_key(&code, down, [ctrl, shift, alt, win]);
}

#[tauri::command]
fn window_left() {
    hotkeys::window_left();
}

#[tauri::command(async)]
fn check_deps(core: St) -> serde_json::Value {
    serde_json::json!({ "items": crate::deps::check(&core.settings()), "installing": crate::deps::installing() })
}

#[tauri::command(async)]
fn clip_preview(core: St, path: String) -> String {
    crate::preview::get(core.inner(), &path)
}

#[tauri::command(async)]
fn install_dep(core: St, id: String) -> Result<Vec<crate::deps::Item>, String> {
    crate::deps::install_for_ui(core.inner(), &id)
}

#[tauri::command]
fn cancel_dep_install() -> bool {
    crate::deps::cancel()
}

#[tauri::command(async)]
fn quit_ends(core: St) -> crate::quit::UnderWay {
    crate::quit::under_way(&core)
}

#[tauri::command]
fn window_waits(window: tauri::WebviewWindow) -> bool {
    window.label() == "main" && crate::warm::waits()
}

#[tauri::command]
fn win_action(window: tauri::WebviewWindow, action: String) {
    let main = window.label() == "main";
    let _ = match action.as_str() {
        "min" => window.minimize(),
        "max" => {
            if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() }
        }
        "close" if !main => window.close(),
        _ => Ok(()),
    };
    if main {
        match action.as_str() {
            "rest" => crate::wvmem::rests(&window, !window.is_focused().unwrap_or(true)),
            "awake" => crate::wvmem::rests(&window, false),
            _ => page_answered(window.app_handle(), &action),
        }
    }
}

fn page_answered(app: &AppHandle, action: &str) {
    match action {
        "asked" => ANSWERED.store(ASKED.load(Ordering::SeqCst), Ordering::SeqCst),
        "front" => show_main(app),
        "close" => close_main(app),
        "quit" => quit_now(app),
        "update-ready" => UPDATE_READY.store(true, Ordering::SeqCst),
        "alive" => PAGE_ALIVE.store(true, Ordering::SeqCst),
        "drawn" => crate::warm::drawn(),
        "close-after-export" => {
            CLOSE_AFTER_EXPORT.store(true, Ordering::SeqCst);
            hide_main(app);
        }
        "stay" => CLOSE_AFTER_EXPORT.store(false, Ordering::SeqCst),
        "hold-over" if CLOSE_AFTER_HOLD.swap(false, Ordering::SeqCst) => close_main(app),
        "exports-done" if CLOSE_AFTER_EXPORT.swap(false, Ordering::SeqCst) => close_main(app),
        _ => {}
    }
}

fn build_tray(app: &AppHandle, core: Arc<Core>) -> tauri::Result<()> {
    let lang = core.settings().language;
    let tr = |text: &'static str| crate::lang::tr(&lang, text);
    let open = MenuItem::with_id(app, "open", tr("Open Glint"), true, None::<&str>)?;
    let clip = MenuItem::with_id(app, "clip", tr("Save clip now"), true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", tr("Pause / resume clipping"), true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", tr("Quit Glint"), true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &clip, &toggle, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main").tooltip("Glint").menu(&menu).show_menu_on_left_click(false);
    if let Some(icon) = crate::polish::tray_image(&core.settings()) {
        tray = tray.icon(icon);
    }
    tray.on_menu_event(move |app, event| match event.id.as_ref() {
        "open" => show_main(app),
        "clip" => core.clip(core.settings().default_clip_secs(), -1),
        "toggle" => {
            // The lock it waits for can be held by a thread that asks this one about the window.
            let core = core.clone();
            thread::spawn(move || {
                core.toggle_recording();
                core.emit("status-changed", ());
            });
        }
        "quit" => ask_to_quit(app),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            show_main(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

pub fn context() -> tauri::Context {
    tauri::generate_context!()
}

pub fn run(minimized: bool) {
    let before_core = util::now_secs();
    let core = Core::new();
    let core_ms = (util::now_secs() - before_core) * 1000.0;
    let setup_core = core.clone();
    let run_core = core.clone();

    let app = crate::wvseal::serve_files(tauri::Builder::default(), |_, _| {})
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let core = app.state::<Arc<Core>>().inner().clone();
            if args.iter().any(|a| a == "--clip") {
                util::log("command line: --clip");
                core.clip(core.settings().default_clip_secs(), -1);
            } else if !(crate::store::ON && args.iter().any(|a| a == "--minimized")) {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_drag::init())
        .manage(core)
        .invoke_handler(tauri::generate_handler![
            ui_log,
            open_library_window,
            get_state,
            save_settings,
            get_status,
            launch_id,
            startup_state,
            toggle_recording,
            clip_now,
            screenshot_now,
            record_toggle,
            record_status,
            record_refused,
            tested_encoder,
            record_space,
            record_marker,
            record_pause,
            record_split,
            open_recordings_folder,
            screenshot_at,
            screenshot_out,
            shot_store_put,
            shot_store_get,
            shot_store_list,
            shot_store_delete,
            shot_draft_put,
            shot_draft_drop,
            shot_drafts,
            shot_edit_open,
            shot_original,
            shot_paste,
            shot_text,
            shot_text_languages,
            crate::shotpop::shot_preview,
            crate::shotpop::shot_preview_act,
            list_clips,
            rescan_library,
            rename_clip,
            rename_plan,
            rename_clips,
            undo_rename_clips,
            set_favorite,
            delete_clip,
            copy_clip,
            delete_clips,
            crate::dupes::find_duplicates,
            copy_clips,
            set_favorites,
            set_game,
            sort_by_game,
            list_sounds,
            audio_devices,
            preview_sound,
            pick_sound_file,
            audio_levels,
            mixer_levels,
            audio_programs,
            list_games,
            pick_game_icon,
            find_game_icon,
            move_clips,
            list_folders,
            create_folder,
            rename_folder,
            delete_folder,
            reveal_clip,
            open_clips_dir,
            pick_folder,
            goes_with_glint,
            pick_move_folder,
            move_clips_to,
            editor_audio_tracks,
            clip_track_names,
            editor_prep_cancel,
            thumb_retry,
            thumbs_refresh,
            editor_waveforms,
            editor_thumbs,
            editor_audio_info,
            export_encoders,
            editor_overlay_png,
            system_fonts,
            system_font_bytes,
            pick_audio_file,
            pick_media_file,
            editor_media_info,
            update_state,
            update_check,
            update_install,
            quit_ends,
            bug_report_info,
            send_bug_report,
            feedback_info,
            send_feedback,
            send_suggestion,
            list_jobs,
            cancel_job,
            plain_export_answer,
            clear_jobs,
            import_sources,
            import_scan,
            import_run,
            import_files,
            pick_import_folder,
            export_clip,
            export_project,
            cancel_export,
            replace_clips,
            take_pending_edit,
            take_pending_page,
            clipboard_text,
            blur_clip,
            compress_clip,
            crate::compress::compress_plan,
            crate::rules::rules_run,
            crate::gif::gif_export,
            crate::share::share_clip,
            crate::share::share_links,
            crate::share::share_open,
            crate::share::share_claim_name,
            crate::share::share_offload,
            crate::share::share_redownload,
            crate::share::share_delete,
            crate::share::share_test,
            crate::upscale::upscale_clips,
            crate::compress::compress_file,
            crate::compress::compress_info,
            crate::compress::pick_compress_files,
            crate::compress::compress_copy,
            crate::compress::compress_reveal,
            join_clips,
            project_open,
            project_add_blank,
            pick_video_files,
            pick_lut_file,
            pick_scene_file,
            list_projects,
            create_project,
            project_add_clips,
            project_save_state,
            project_state,
            rename_project,
            duplicate_project,
            delete_project,
            suspend_hotkeys,
            fire_keybind,
            window_key,
            window_left,
            check_deps,
            cfa_status,
            cfa_open_settings,
            install_dep,
            clip_preview,
            #[cfg(not(windows))]
            crate::nvview::nv_open,
            #[cfg(not(windows))]
            crate::nvview::nv_rect,
            #[cfg(not(windows))]
            crate::nvview::nv_sync,
            #[cfg(not(windows))]
            crate::nvview::nv_close,
            #[cfg(not(windows))]
            crate::plat::window_ok,
            #[cfg(not(windows))]
            crate::nvview::nv_available,
            #[cfg(not(windows))]
            crate::nvview::nv_sound,
            cancel_dep_install,
            win_action,
            window_waits,
            crate::polish::set_app_icon,
            crate::polish::reload_app_icon,
            crate::capture2::auto_info,
            crate::capture2::recommended_settings,
            crate::capmode::game_menu,
            crate::capmode::game_pick_exe,
            crate::monprev::monitor_preview,
            crate::livepreview::live_preview_start,
            crate::websrc::web_source_open,
            crate::websrc::web_source_reload,
            crate::websrc::web_source_test,
            crate::websrc::web_source_close,
            crate::livepreview::live_preview_want,
            crate::livepreview::live_preview_keep,
            crate::livepreview::live_preview_stop,
            crate::stage::run::stage_open,
            crate::stage::run::stage_scene,
            crate::stage::run::stage_close,
            crate::stage::run::stage_said,
            crate::capmode::game_mark,
            crate::capmode::program_icons,
            crate::polls::polls_list,
            crate::polls::polls_vote,
            crate::plugins::plugins_boot,
            crate::plugins::plugin_loading,
            crate::plugins::plugin_try_again,
            crate::plugins::plugins_state,
            crate::plugins::plugins_market,
            crate::plugins::plugin_install,
            crate::plugins::plugin_busy_set,
            crate::plugins::plugins_auto_now,
            crate::plugins::plugin_set_enabled,
            crate::plugins::plugin_uninstall,
            crate::plugins::plugins_restart,
            crate::sceneimport::scene_import,
            crate::plugins::plugin_server_times,
            crate::plugins::plugin_live_left,
            crate::plugins::plugin_live_forget,
            crate::plugins::plugin_live_restart,
            crate::plugins::plugin_proc_start,
            crate::plugins::plugin_file_keep,
            crate::plugins::plugin_http,
            crate::plugins::plugin_open,
            crate::plugins::plugin_file_drop,
            crate::plugins::plugin_proc_stop,
            crate::plugins::plugin_live_start,
            crate::plugins::plugin_live_update,
            crate::plugins::plugin_windows,
            crate::inputview::inputview_start,
            crate::inputview::inputview_stop,
            crate::inputview::inputview_status,
            crate::inputview::inputview_edit,
            crate::plugins::plugin_proc_status,
            crate::plugins::plugin_live_levels,
            crate::plugins::plugin_dl_state,
            crate::plugins::plugin_dl_get,
            crate::plugins::plugin_dl_cancel,
            crate::plugins::plugin_dl_remove,
            crate::plugins::plugin_work_read,
            crate::plugins::plugin_work_clear,
            crate::plugins::plugin_save_text,
            crate::plugins::plugin_ready,
            crate::plugins::plugin_reply,
            crate::music::media_now,
            crate::music::media_audio_apps,
            crate::music::plugin_audio_start,
            crate::music::plugin_audio_keep,
            crate::music::plugin_audio_stop,
            crate::music::plugin_keep_open,
            crate::plugins::plugin_take_actions,
            crate::rtccmd::rtc_open,
            crate::rtccmd::rtc_offer,
            crate::rtccmd::rtc_answer,
            crate::rtccmd::rtc_remote,
            crate::rtccmd::rtc_send,
            crate::rtccmd::rtc_mute,
            crate::rtccmd::rtc_volume,
            crate::rtccmd::rtc_close
        ])
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                crate::livepreview::page_gone(webview.label());
                crate::stage::run::page_gone(webview.label());
            }
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                crate::music::page_gone();
            }
            crate::plugins::on_page_load(webview, payload.event() == tauri::webview::PageLoadEvent::Finished)
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let core = setup_core;
            let _ = core.app.set(handle.clone());
            crate::deps::know(&core);
            crate::crashlog::started();
            let listed = {
                let dir = PathBuf::from(core.settings().clips_dir);
                let mut lib = core.lib.lock().unwrap();
                lib.start_again(&dir);
                crate::projects::sweep_at_start(&mut lib, &dir);
                lib.save_due(true);
                lib.clips.len()
            };
            std::thread::spawn(crate::projexport::sweep_tmp);
            let lost = core.clone();
            let started = util::unix_ms();
            std::thread::spawn(move || {
                // The clips folder can be on a drive that is connected later.
                loop {
                    lost.find_unlisted();
                    if lost.lib.lock().unwrap().search.is_none() {
                        break;
                    }
                    thread::sleep(Duration::from_secs(30));
                }
                crate::import::clear_unfinished(std::path::Path::new(&lost.settings().clips_dir), started);
                crate::longrec::finish_owed(&lost);
                lost.emit("clips-changed", ());
            });
            let _ = app.asset_protocol_scope().allow_directory(library::thumbs_dir(), true);
            let _ = app.asset_protocol_scope().allow_directory(crate::games::icons_dir(), true);
            build_tray(&handle, core.clone())?;
            crate::polish::apply_icon(&handle, &core.settings());
            crate::polish::spawn_thumb_repair(core.clone());
            crate::polish::spawn_thumb_retry(core.clone());
            crate::icons::fill_in_background(core.clone());
            core.watch();

            core.sync_autostart();
            util::log(&format!("startup: Glint {}{}", crate::vername::both(crate::vername::REAL), env!("GLINT_BUILD_TAG")));
            #[cfg(windows)]
            crate::update::name_in_installed_apps();
            #[cfg(not(windows))]
            crate::plat::integrate_desktop();
            let up_core = core.clone();
            let up_handle = handle.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(25));
                let mut auto = AutoUpdate { calm: 0, failed: None, last_why: String::new() };
                loop {
                    if up_core.settings().update_check && crate::update::due(&crate::update::load()) {
                        let info = crate::update::check(up_core.settings().update_early);
                        if !info.error.is_empty() {
                            util::log(&format!("update check: {}", info.error));
                        } else if info.available {
                            util::log(&format!("update check: {} is available", info.latest));
                        }
                        up_core.emit("update-changed", info);
                    }
                    for _ in 0..60 {
                        thread::sleep(Duration::from_secs(60));
                        auto.tick(&up_handle, &up_core);
                    }
                }
            });

            let cpu_core = core.clone();
            crate::expout::when_on_cpu(move |card| cpu_core.emit("export-on-cpu", card));
            crate::polls::spawn(core.clone());
            crate::plugins::spawn_auto(handle.clone(), core.clone());
            crate::plugins::start(handle.clone(), show_main);
            crate::inputview::resume(&handle, &core.settings());

            let (tx, rx) = std::sync::mpsc::channel::<String>();
            hotkeys::start(tx);
            let hk_core = core.clone();
            thread::spawn(move || {
                for id in rx {
                    match id.strip_prefix('!') {
                        Some(note) => util::log(note),
                        None => hk_core.hotkey_guarded(|| hk_core.on_hotkey(&id)),
                    }
                }
            });

            let args: Vec<String> = std::env::args().collect();
            if !minimized {
                show_main(&handle);
            } else if args.iter().any(|a| a == crate::comeback::BACK) {
                wake_main(&handle);
            }
            if crate::update::rec_override(&args).unwrap_or(core.settings().record_on_start) {
                // Right after Windows started, only listing the monitors took 1.0 to 1.5 s, and no window can open before this function ends.
                thread::spawn(move || core.first_recording());
            }
            util::log(&format!("startup: ready {:.0} ms after Glint started (settings and library {core_ms:.0} ms, {} clips)", util::now_secs() * 1000.0, listed));
            watch_trial(handle, minimized);
            crate::shotpop::sweep_later(app.state::<Arc<Core>>().inner().clone());
            Ok(())
        })
        .build(context())
        .expect("failed to start Glint");

    app.run(move |_app, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && (crate::shotpop::was_last_window() || run_core.settings().close_to_tray) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            crate::crashlog::closed();
            crate::livepreview::quit();
            crate::stage::run::quit();
            run_core.jobs.shutdown();
            crate::editor::cancel_all_exports(std::time::Duration::from_secs(3));
            run_core.finish_clips(std::time::Duration::from_secs(10));
            crate::longrec::finish(&run_core, 15);
            let unread = run_core.lib.lock().unwrap_or_else(|e| e.into_inner()).unread;
            if unread {
                run_core.read_held();
            }
            run_core.lib.lock().unwrap_or_else(|e| e.into_inner()).save_due(true);
            run_core.settings.lock().unwrap_or_else(|e| e.into_inner()).save_due(true);
            crate::comeback::quit();
            run_core.rec.stop();
            // Linux: a GPU Screen Recorder under Flatpak outlives its reader unless it is ended here.
            #[cfg(not(windows))]
            crate::lincap::end_all_gsr();
            crate::spill::drain(std::time::Duration::from_secs(3));
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_in_reach_when_its_title_can_be_taken_hold_of() {
        let monitor = |x, y| win::Monitor { index: 0, name: String::new(), width: 1920, height: 1080, hz: 60, primary: x == 0, x, y, native_width: 1920, native_height: 1080, id: String::new(), adapter: String::new() };
        let both = [monitor(0, 0), monitor(-1920, 200)];
        assert!(in_reach(100, 100, 360, &both) && in_reach(-1900, 300, 360, &both) && in_reach(1840, 0, 360, &both) && in_reach(100, -8, 360, &both));
        assert!(!in_reach(-1900, 300, 360, &both[..1]), "the second monitor is gone");
        assert!(!in_reach(1900, 100, 360, &both) && !in_reach(100, 1075, 360, &both) && !in_reach(100, -300, 360, &both));
    }

    #[test]
    fn only_a_close_the_player_asked_for_is_finished_when_the_hold_ends() {
        assert!(hold_is_over(true, false, false, false));
        assert!(!hold_is_over(false, false, false, false), "a window hidden for a game or woken by a key stays");
        assert!(!hold_is_over(true, true, false, false), "held again");
        assert!(!hold_is_over(true, false, true, false), "held again and let go: that end has its own wait");
        assert!(!hold_is_over(true, false, false, true), "the window is shown");
    }
}
