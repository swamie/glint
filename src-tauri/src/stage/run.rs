//! The commands of the preview on the graphics card. One runs at a time, on a thread of its own (`live`).
pub mod live;

use super::draw::place::GROUND;
use super::{capture, Scene, Tell};
use crate::core::Core;
use crate::{util, websrc};
use live::{Eyes, Link, Said};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{State, WebviewWindow};
use windows::Win32::Foundation::HWND;

/// Off: `stage_open` refuses, and nothing in Glint is different.
pub const NATIVE: bool = false;

const OPENS_WITHIN: Duration = Duration::from_secs(8);

struct Run {
    id: u64,
    window: String,
    link: Arc<Link>,
}

static RUN: Mutex<Option<Run>> = Mutex::new(None);
static LAST: Mutex<Option<Said>> = Mutex::new(None);
static SEQ: AtomicU64 = AtomicU64::new(1);
static THREADS: AtomicU32 = AtomicU32::new(0);
/// A window has room for one tree below its page: the last one has ended before the next one is made.
static ALONE: Mutex<()> = Mutex::new(());

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn on() -> bool {
    NATIVE || std::env::var_os("GLINT_NATIVE_STAGE").is_some_and(|v| v == "1")
}

/// The page's own background. See-through, what is below it shows wherever the page paints nothing.
fn see_through(window: &WebviewWindow, on: bool) {
    let [r, g, b] = GROUND;
    let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, if on { 0 } else { 255 })));
}

#[tauri::command(async)]
pub fn stage_open(window: WebviewWindow, core: State<Arc<Core>>, scene: Scene, on_event: Channel<Tell>) -> Result<(), String> {
    if !on() {
        return Err("The preview on the graphics card is switched off".into());
    }
    open(&window, scene, move |t| drop(on_event.send(t)), Eyes { card_of: capture::card_of, open: capture::open, method: core.settings().method })
}

/// Returns when it is known whether it works here. From then on `tell` hears of the first picture and of the end.
pub fn open(window: &WebviewWindow, scene: Scene, tell: impl Fn(Tell) + Send + 'static, eyes: Eyes) -> Result<(), String> {
    let hwnd = websrc::hwnd_of(window)?;
    let link = Arc::new(Link::new()?);
    let id = SEQ.fetch_add(1, Ordering::Relaxed);
    if let Some(before) = lock(&RUN).replace(Run { id, window: window.label().to_string(), link: link.clone() }) {
        before.link.stop();
    }
    let (started, start) = channel();
    let (ours, page) = (link.clone(), window.clone());
    THREADS.fetch_add(1, Ordering::SeqCst);
    let thread = std::thread::Builder::new().name("stage".into()).spawn(move || {
        let _count = Count;
        let _alone = lock(&ALONE);
        let hwnd = HWND(hwnd as usize as *mut _);
        // The panic itself is in the log already (crashlog.rs).
        let ended = catch_unwind(AssertUnwindSafe(|| live::run(&ours, hwnd, scene, eyes, &started, &tell))).unwrap_or_else(|_| Err("it crashed".into()));
        let said = ours.said();
        if !said.way.is_empty() {
            util::log(&said.to_string());
            *lock(&LAST) = Some(Said { way: "ended".into(), ..said });
        }
        end(id, &page);
        if let Err(why) = ended {
            util::log(&format!("stage: {why}"));
            let _ = started.send(Err(why.clone()));
            if !ours.stopped() {
                tell(Tell::Lost { why });
            }
        }
    });
    if let Err(e) = thread {
        THREADS.fetch_sub(1, Ordering::SeqCst);
        end(id, window);
        return Err(e.to_string());
    }
    let works = start.recv_timeout(OPENS_WITHIN).unwrap_or_else(|_| Err("the graphics card does not answer".into()));
    let run = lock(&RUN);
    let wanted = run.as_ref().is_some_and(|r| r.id == id) && !link.stopped();
    match works {
        Ok(()) if wanted => {
            see_through(window, true);
            Ok(())
        }
        Ok(()) => Err("it is not wanted any more".into()),
        Err(why) => {
            link.stop();
            Err(why)
        }
    }
}

struct Count;

impl Drop for Count {
    fn drop(&mut self) {
        THREADS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The page gets its own background back, unless a newer preview needs it see-through.
fn end(id: u64, page: &WebviewWindow) {
    let mut run = lock(&RUN);
    if run.as_ref().is_some_and(|r| r.id == id) {
        *run = None;
    }
    if run.is_none() {
        see_through(page, false);
    }
}

fn with(f: impl FnOnce(&Run)) {
    if let Some(run) = lock(&RUN).as_ref() {
        f(run);
    }
}

#[tauri::command]
pub fn stage_scene(scene: Scene) {
    with(|r| r.link.show(scene));
}

#[tauri::command(async)]
pub fn stage_close(window: WebviewWindow) {
    close(&window);
}

pub fn close(window: &WebviewWindow) {
    let mut run = lock(&RUN);
    if run.as_ref().is_some_and(|r| r.window != window.label()) {
        return;
    }
    if let Some(r) = run.take() {
        r.link.stop();
        see_through(window, false);
    }
}

#[tauri::command]
pub fn stage_said() -> Said {
    let now = lock(&RUN).as_ref().map(|r| r.link.said()).filter(|s| !s.way.is_empty());
    now.or_else(|| lock(&LAST).clone()).unwrap_or(Said { way: "off".into(), ..Default::default() })
}

/// The preview that runs, or the last one that did. "" before the first.
pub fn last() -> String {
    Some(stage_said()).filter(|s| s.way != "off").map(|s| s.to_string()).unwrap_or_default()
}

/// The window was shown, hidden, minimized or sized.
pub fn look_again() {
    with(|r| r.link.look_again());
}

/// The recorder, the stream and the screenshots call this before they capture a screen: when it returns, the preview has let
/// go of it, and it takes it again a second later.
pub fn give_way() {
    let link = lock(&RUN).as_ref().map(|r| r.link.clone());
    if let Some(link) = link {
        link.give_way();
    }
}

/// The page with the hole is gone: reloaded, crashed, or its window closed. The thread gives the page its background back.
pub fn page_gone(window: &str) {
    lock(&RUN).take_if(|r| r.window == window).inspect(|r| r.link.stop());
}

/// Once for a window: a page that crashes says nothing else.
pub fn watch(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED};
    use webview2_com::ProcessFailedEventHandler;
    if !on() {
        return;
    }
    let label = window.label().to_string();
    let _ = window.with_webview(move |wv| unsafe {
        let Ok(web) = wv.controller().CoreWebView2() else { return };
        let failed = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
            }
            if [COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED].contains(&kind) {
                page_gone(&label);
            }
            Ok(())
        }));
        let _ = web.add_ProcessFailed(&failed, &mut 0);
    });
}

pub fn running() -> bool {
    THREADS.load(Ordering::SeqCst) > 0
}

pub fn quit() {
    if let Some(r) = lock(&RUN).take() {
        r.link.stop();
    }
    let t0 = Instant::now();
    while running() && t0.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(10));
    }
}
