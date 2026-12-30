use crate::core::Core;
use crate::pvrun::{self, Around, Event, Ring, Said, Spec, Stats, Want, World};
use crate::{util, win};
use std::cell::RefCell;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State, WebviewWindow};

type St<'a> = State<'a, Arc<Core>>;

struct Run {
    id: u64,
    window: String,
    tag: u64,
    stop: Arc<AtomicBool>,
    seen: Arc<AtomicU64>,
    tell: Sender<Event>,
}

static RUN: Mutex<Option<Run>> = Mutex::new(None);
static SEQ: AtomicU64 = AtomicU64::new(1);
static THREADS: AtomicU32 = AtomicU32::new(0);
static LAST: Mutex<String> = Mutex::new(String::new());

const KEEP: Duration = Duration::from_secs(5);
const LOOK_AGAIN: Duration = Duration::from_secs(1);

/// Glint's own view of the memory, so that a window or a WebView2 that goes away takes nothing from under the writer.
#[cfg_attr(not(windows), allow(dead_code))]
struct View(Ring);

#[cfg(windows)]
impl Drop for View {
    fn drop(&mut self) {
        use windows::Win32::System::Memory::{UnmapViewOfFile, MEMORY_MAPPED_VIEW_ADDRESS};
        let _ = unsafe { UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS { Value: self.0.start().cast() }) };
    }
}

pub fn own_page(uri: &str) -> bool {
    tauri::Url::parse(uri).is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str() == Some("tauri.localhost") && u.port().is_none() && u.username().is_empty())
}

#[cfg(windows)]
mod wv {
    use super::View;
    use crate::pvrun::{Ring, RING};
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use tauri::{AppHandle, WebviewWindow};
    use webview2_com::take_pwstr;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment12, ICoreWebView2SharedBuffer, ICoreWebView2_17, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY};
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Memory::{MapViewOfFile, FILE_MAP_WRITE};
    use windows_core_wv::{Interface, HSTRING, PWSTR};

    thread_local! {
        static POSTED: RefCell<Vec<(u64, ICoreWebView2SharedBuffer)>> = const { RefCell::new(Vec::new()) };
    }

    pub fn share(window: &WebviewWindow, id: u64, tag: u64, stop: Arc<AtomicBool>) -> Result<View, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .with_webview(move |wv| {
                let _ = tx.send(if stop.load(Ordering::Relaxed) { Err("it is not wanted any more".into()) } else { unsafe { post(&wv, id, tag) } });
            })
            .map_err(|e| e.to_string())?;
        rx.recv().unwrap_or_else(|_| Err("its WebView2 was not reachable".into()))
    }

    unsafe fn post(wv: &tauri::webview::PlatformWebview, id: u64, tag: u64) -> Result<View, String> {
        let text = |e: windows_core_wv::Error| e.to_string();
        let web = wv.controller().CoreWebView2().map_err(text)?;
        let mut uri = PWSTR::null();
        web.Source(&mut uri).map_err(text)?;
        if !super::own_page(&take_pwstr(uri)) {
            return Err("the window shows another page".into());
        }
        let web = web.cast::<ICoreWebView2_17>().map_err(text)?;
        let buffer = wv.environment().cast::<ICoreWebView2Environment12>().and_then(|env| env.CreateSharedBuffer(RING as u64)).map_err(text)?;
        let made = (|| {
            let mut handle = Default::default();
            buffer.FileMappingHandle(&mut handle).map_err(text)?;
            let at = MapViewOfFile(HANDLE(handle.0), FILE_MAP_WRITE, 0, 0, RING).Value;
            if at.is_null() {
                return Err("the shared memory could not be opened".to_string());
            }
            let view = View(Ring::new(at.cast()));
            web.PostSharedBufferToScript(&buffer, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &HSTRING::from(format!("{{\"glintPreview\":{tag}}}"))).map_err(text)?;
            Ok(view)
        })();
        match &made {
            Ok(_) => POSTED.with(|p| p.borrow_mut().push((id, buffer))),
            Err(_) => drop(buffer.Close()),
        }
        made
    }

    pub fn unshare(app: &AppHandle, id: u64) {
        let _ = app.run_on_main_thread(move || {
            POSTED.with(|p| {
                p.borrow_mut().retain(|(of, buffer)| {
                    if *of == id {
                        let _ = unsafe { buffer.Close() };
                    }
                    *of != id
                })
            });
        });
    }
}

#[cfg(not(windows))]
mod wv {
    pub fn share(_: &tauri::WebviewWindow, _: u64, _: u64, _: super::Arc<super::AtomicBool>) -> Result<super::View, String> {
        Err("The moving preview needs Windows".into())
    }

    pub fn unshare(_: &tauri::AppHandle, _: u64) {}
}

/// ffmpeg 6.0 has Desktop Duplication without this option, and refuses a command line that names it.
fn has_dup_frames(ffmpeg: &std::path::Path) -> bool {
    static KNOWN: Mutex<Option<(std::path::PathBuf, bool)>> = Mutex::new(None);
    let mut known = KNOWN.lock().unwrap();
    if let Some((_, has)) = known.as_ref().filter(|(of, _)| of == ffmpeg) {
        return *has;
    }
    let help = util::hidden_cmd(ffmpeg).args(["-hide_banner", "-h", "filter=ddagrab"]).stdin(Stdio::null()).stderr(Stdio::null()).output();
    let has = help.is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("dup_frames"));
    *known = Some((ffmpeg.to_path_buf(), has));
    has
}

fn spawn(ffmpeg: &std::path::Path, spec: &Spec) -> std::io::Result<Child> {
    let args = crate::recorder::retarget(pvrun::args(spec), spec.monitor, win::monitor_source(spec.monitor).as_ref());
    let args = args.into_iter().map(|a| if has_dup_frames(ffmpeg) { a } else { a.replace(":dup_frames=0", "") });
    let child = util::hidden_cmd(ffmpeg).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    #[cfg(windows)]
    util::track_child(&child);
    Ok(child)
}

/// The replay buffer counts only with Desktop Duplication on more than one monitor: with one, a place stays free.
fn busy(core: &Core) -> bool {
    let now = crate::quit::under_way(core);
    now.stream || now.recording || core.rec.stats().captures.iter().filter(|c| c.status.method == "dda").count() > 1
}

/// Hidden, minimized or in the tray, the window shows nothing, and WebView2 is not told of all of them.
struct Sight {
    hwnd: u64,
    screens: RefCell<Option<(Instant, bool, Vec<win::Monitor>)>>,
}

impl Sight {
    fn look(&self, monitor: u32) -> Option<Around> {
        let on = win::monitor_under(self.hwnd)?;
        let mut kept = self.screens.borrow_mut();
        if kept.as_ref().is_none_or(|(at, ..)| at.elapsed() >= LOOK_AGAIN) {
            *kept = Some((Instant::now(), win::screen_taken(), win::monitors()));
        }
        let (_, taken, mons) = kept.as_ref()?;
        (!taken).then(|| Around { screen: mons.iter().find(|m| m.index == monitor).map(|m| (m.width, m.height)), hz: mons.iter().find(|m| m.name == on).map(|m| m.hz) })
    }
}

fn end(mine: impl Fn(&Run) -> bool) -> bool {
    let mut g = RUN.lock().unwrap();
    if !g.as_ref().is_some_and(mine) {
        return false;
    }
    if let Some(r) = g.take() {
        r.stop.store(true, Ordering::Relaxed);
    }
    true
}

/// The page puts `tag` on its request and finds it on the memory it is handed, so memory of an older request is not
/// mistaken for it. It only grows: requests run side by side, and an older one that comes late must not end a newer one.
#[tauri::command(async)]
pub fn live_preview_start(window: WebviewWindow, core: St, want: Want, tag: u64) -> Result<u64, String> {
    if !cfg!(windows) {
        return Err("The moving preview needs Windows".into());
    }
    let ffmpeg = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    let sight = Sight { hwnd: crate::websrc::hwnd_of(&window)?, screens: RefCell::default() };
    let id = SEQ.fetch_add(1, Ordering::Relaxed);
    let stop = Arc::new(AtomicBool::new(false));
    let seen = Arc::new(AtomicU64::new(util::now_secs().to_bits()));
    let (tell, told) = channel();
    {
        let mut run = RUN.lock().unwrap();
        if run.as_ref().is_some_and(|r| r.window == window.label() && r.tag > tag) {
            return Err("a newer preview runs".into());
        }
        if let Some(old) = run.replace(Run { id, window: window.label().to_string(), tag, stop: stop.clone(), seen: seen.clone(), tell: tell.clone() }) {
            old.stop.store(true, Ordering::Relaxed);
        }
    }
    let view = wv::share(&window, id, tag, stop.clone()).inspect_err(|e| {
        if !stop.load(Ordering::Relaxed) {
            util::log(&format!("livepreview: no shared memory, still pictures instead: {e}"));
        }
        end(|r| r.id == id);
    })?;
    let app: AppHandle = window.app_handle().clone();
    let core = core.inner().clone();
    THREADS.fetch_add(1, Ordering::SeqCst);
    std::thread::spawn(move || {
        let world = World {
            start: &|spec| spawn(&ffmpeg, spec),
            look: &|monitor| sight.look(monitor),
            busy: &|| busy(&core),
            going: &|| !stop.load(Ordering::Relaxed) && util::now_secs() - f64::from_bits(seen.load(Ordering::Relaxed)) <= KEEP.as_secs_f64(),
            said: &|said: &Said| *LAST.lock().unwrap() = said.to_string(),
        };
        pvrun::supervise(&world, &view.0, &tell, &told, want);
        end(|r| r.id == id);
        drop(view);
        wv::unshare(&app, id);
        THREADS.fetch_sub(1, Ordering::SeqCst);
    });
    Ok(id)
}

/// The preview that runs, or the last one that did. "" before the first.
pub fn last() -> String {
    LAST.lock().unwrap().clone()
}

fn tell(id: u64, event: Event) -> bool {
    RUN.lock().unwrap().as_ref().is_some_and(|r| r.id == id && r.tell.send(event).is_ok())
}

#[tauri::command]
pub fn live_preview_want(id: u64, want: Want) -> bool {
    tell(id, Event::Want(want))
}

#[tauri::command]
pub fn live_preview_keep(id: u64, stats: Stats) -> bool {
    if let Some(r) = RUN.lock().unwrap().as_ref().filter(|r| r.id == id) {
        r.seen.store(util::now_secs().to_bits(), Ordering::Relaxed);
    }
    tell(id, Event::Seen(stats))
}

#[tauri::command]
pub fn live_preview_stop(id: u64, stats: Stats) -> bool {
    tell(id, Event::Seen(stats));
    end(|r| r.id == id)
}

/// The page that read the pictures is gone: reloaded, or its window closed.
pub fn page_gone(window: &str) {
    end(|r| r.window == window);
}

pub fn quit() {
    end(|_| true);
    let t0 = Instant::now();
    while THREADS.load(Ordering::SeqCst) > 0 && t0.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub fn self_test(report_path: &str) {
    if report_path == crate::pvruntest::FAKE {
        return crate::pvruntest::fake();
    }
    let mut lines: Vec<String> = Vec::new();
    let mut failed = 0;
    let mut check = |name: &str, ok: bool, detail: String| {
        if !ok {
            failed += 1;
        }
        lines.push(format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!("  [{detail}]") }));
    };
    check("page: only Glint's own page is handed the memory", ["http://tauri.localhost/", "http://tauri.localhost/index.html#stream", "https://tauri.localhost/"].iter().all(|u| own_page(u)) && !["http://tauri.localhost.example.com/", "http://example.com/?http://tauri.localhost/", "http://asset.localhost/x.html", "http://tauri.localhost:81/", "http://a@tauri.localhost/", "about:blank", "blob:http://tauri.localhost/1", "file:///C:/x.html", ""].iter().any(|u| own_page(u)), String::new());
    let far = win::MonitorSource { name: "DISPLAY3".into(), hmonitor: 3, dxgi_output: Some(0), dxgi_adapter: Some(1), turned: 0 };
    let spec = pvrun::plan(&Want { monitor: 2, fps: 60, w: 1280, h: 720 }, &Around::default());
    let line = crate::recorder::retarget(pvrun::args(&spec), 2, Some(&far)).join(" ");
    check("args: a monitor on the second graphics card is captured there", line.contains("-init_hw_device d3d11va=glintdda:1 -filter_hw_device glintdda -filter_complex ddagrab=output_idx=0:"), line.clone());
    crate::pvruntest::run(&mut check);
    lines.push(if failed == 0 { "all passed".into() } else { format!("{failed} failed") });
    let _ = std::fs::write(report_path, lines.join("\n") + "\n");
    std::process::exit(if failed == 0 { 0 } else { 1 });
}
