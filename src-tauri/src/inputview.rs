//! The Keystrokes plugin uses it for overlay.girlglock.com (github.com/girlglock/input-overlay,
//! GPL-3.0). The page stays its author's: Glint loads it from its own address like a browser would,
//! and carries none of its files. What Glint adds is what the page otherwise needs a helper program
//! for: the input feed (keyfeed.rs) on 127.0.0.1.
//! Windows only. The overlay is an ordinary window on the screen: a capture of the monitor has it,
//! a capture of the game's window alone (GAME mode's Graphics Capture) does not.
use crate::keyfeed::{Allow, Ev, Feed, Moves, MOVE_EVERY};
use crate::util;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const LABEL: &str = "inputview";

/// What a plugin asks for (`c.invoke("inputview_start", { plugin, spec })`).
#[derive(Deserialize, Clone)]
pub struct Spec {
    /// The overlay page, https, on a host the plugin's manifest lists. Glint adds where the feed is
    /// (`ws=127.0.0.1:<port>`) and this run's token (`wsauth=`) to its query.
    url: String,
    /// The keys the page shows, as Windows virtual-key codes (left and right Shift, Ctrl and Alt are 160 to 165).
    #[serde(default)]
    keys: Vec<u16>,
    /// The mouse buttons it shows: 1 left, 2 right, 3 middle, 4, 5.
    #[serde(default)]
    buttons: Vec<u8>,
    /// It draws mouse movement.
    #[serde(default)]
    moves: bool,
    /// It shows the wheel.
    #[serde(default)]
    wheel: bool,
    /// Where the window goes, in pixels of the whole desktop. None: the main screen's bottom left corner.
    x: Option<i32>,
    y: Option<i32>,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    /// How large the page is drawn (1 = as its author made it) and how see-through (1 = not at all).
    zoom: Option<f64>,
    opacity: Option<f64>,
}

struct Live {
    plugin: String,
    feed: Arc<Feed>,
    input: u32,
    editing: bool,
    rect: (i32, i32, u32, u32),
}

static LIVE: Mutex<Option<Live>> = Mutex::new(None);
static APP: OnceLock<AppHandle> = OnceLock::new();
static GATE: Mutex<()> = Mutex::new(());

fn status_json() -> Value {
    match &*LIVE.lock().unwrap() {
        Some(l) => json!({ "on": true, "plugin": l.plugin, "connected": l.feed.clients() > 0, "editing": l.editing, "x": l.rect.0, "y": l.rect.1, "width": l.rect.2, "height": l.rect.3 }),
        None => json!({ "on": false }),
    }
}

fn stop_now(app: &AppHandle) {
    let was = LIVE.lock().unwrap().take();
    if let Some(l) = was {
        l.feed.stop();
        raw::end(l.input);
        util::log("inputview: stopped");
    }
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
}

pub fn stop_for(plugin: &str) {
    let ours = LIVE.lock().unwrap().as_ref().is_some_and(|l| l.plugin == plugin);
    if let (true, Some(app)) = (ours, APP.get()) {
        let _gate = GATE.lock().unwrap();
        stop_now(app);
    }
}

pub fn resume(app: &AppHandle, settings: &crate::settings::Settings) {
    let _ = APP.set(app.clone());
    for p in crate::plugins::installed() {
        let saved = settings.plugins.get(&p.manifest.id).map(|v| v["inputview"].clone()).unwrap_or(Value::Null);
        if saved["on"] != true {
            continue;
        }
        let Ok(spec) = serde_json::from_value::<Spec>(saved["spec"].clone()) else { continue };
        let (app, id) = (app.clone(), p.manifest.id.clone());
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(2));
            if let Err(e) = start(&app, &id, spec) {
                util::log(&format!("inputview: {id}'s overlay did not come back: {e}"));
            }
        });
        return;
    }
}

fn start(app: &AppHandle, plugin: &str, spec: Spec) -> Result<Value, String> {
    let _ = APP.set(app.clone());
    let _gate = GATE.lock().unwrap();
    crate::plugins::web_allowed(plugin, &spec.url)?;
    if spec.url.contains('#') {
        return Err("The overlay's address must not have a # part".into());
    }
    let url = tauri::Url::parse(&spec.url).map_err(|_| "That is not a web address")?;
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let origin = format!("https://{host}");
    let allow = Allow::new(&spec.keys, &spec.buttons, spec.moves, spec.wheel);
    if !allow.any_key() && !allow.any_mouse() {
        return Err("This overlay shows no keys and no mouse".into());
    }
    stop_now(app);
    // A closed window keeps its name for a moment, and a second one with that name is refused.
    let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
    while app.get_webview_window(LABEL).is_some() && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }

    let token = crate::plugins::token();
    let feed = Arc::new(Feed::start(&origin, &token, allow.clone()).map_err(|e| format!("The overlay's input feed could not start: {e}"))?);
    let full = format!("{}{}ws=127.0.0.1:{}&wsauth={token}", spec.url, if spec.url.contains('?') { "&" } else { "?" }, feed.port);
    let full = tauri::Url::parse(&full).map_err(|_| "That is not a web address")?;

    let (w, h) = (spec.width.clamp(120, 4000), spec.height.clamp(80, 4000));
    let (x, y) = place(app, spec.x, spec.y, w, h);
    let nav_host = host.clone();
    let zoom = spec.zoom.filter(|z| z.is_finite()).unwrap_or(1.0).clamp(0.25, 4.0);
    let opacity = spec.opacity.filter(|o| o.is_finite()).unwrap_or(1.0).clamp(0.1, 1.0);
    let go_on = move |u: &tauri::Url| u.scheme() == "https" && u.host_str().is_some_and(|h| h.eq_ignore_ascii_case(&nav_host));
    let built = window(app, crate::wvseal::blank(), go_on, zoom, opacity).map_err(|e| {
        feed.stop();
        format!("The overlay's window could not open: {e}")
    })?;
    let _ = built.set_size(PhysicalSize::new(w, h));
    let _ = built.set_position(PhysicalPosition::new(x, y));
    let _ = built.set_ignore_cursor_events(true);
    permissions(&built, origin.clone());
    crate::wvseal::open(&built, full).map_err(|e| {
        feed.stop();
        format!("The overlay's window could not open: {e}")
    })?;
    built.on_window_event(|e| match e {
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
            if let Some(app) = APP.get() {
                let rect = app.get_webview_window(LABEL).and_then(|w| inner_rect(&w));
                if let (Some(rect), Some(l)) = (rect, LIVE.lock().unwrap().as_mut()) {
                    if l.editing {
                        l.rect = rect;
                    }
                }
            }
        }
        tauri::WindowEvent::Destroyed => {
            if let Some(l) = LIVE.lock().unwrap().take() {
                l.feed.stop();
                raw::end(l.input);
                util::log("inputview: the overlay's window was closed");
            }
        }
        _ => {}
    });
    let input = raw::begin(feed.clone(), allow);
    *LIVE.lock().unwrap() = Some(Live { plugin: plugin.to_string(), feed, input, editing: false, rect: (x, y, w, h) });
    let _ = built.show();
    util::log(&format!("inputview: {plugin} shows {host} at {x},{y} {w}x{h} ({} keys, mouse {})", spec.keys.len(), if spec.moves || spec.wheel || !spec.buttons.is_empty() { "yes" } else { "no" }));
    Ok(status_json())
}

pub fn window(app: &AppHandle, start: WebviewUrl, go_on: impl Fn(&tauri::Url) -> bool + Send + 'static, zoom: f64, opacity: f64) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, LABEL, start)
        .title("Glint Keystrokes")
        .visible(false)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .zoom_hotkeys_enabled(false)
        .disable_drag_drop_handler()
        .on_navigation(go_on)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(move |w, load| {
            if load.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = w.set_zoom(zoom);
                if opacity < 1.0 {
                    let _ = w.eval(format!("document.documentElement.style.opacity='{opacity}'"));
                }
            }
        })
        .build()
}

fn inner_rect(w: &WebviewWindow) -> Option<(i32, i32, u32, u32)> {
    let (p, s) = (w.inner_position().ok()?, w.inner_size().ok()?);
    (s.width > 0 && s.height > 0).then_some((p.x, p.y, s.width, s.height))
}

fn place(app: &AppHandle, x: Option<i32>, y: Option<i32>, w: u32, h: u32) -> (i32, i32) {
    let screens = app.available_monitors().unwrap_or_default();
    if let (Some(x), Some(y)) = (x, y) {
        let seen = screens.iter().any(|m| {
            let (p, s) = (m.position(), m.size());
            x + w as i32 > p.x + 60 && x < p.x + s.width as i32 - 60 && y + h as i32 > p.y + 60 && y < p.y + s.height as i32 - 60
        });
        if seen || screens.is_empty() {
            return (x, y);
        }
    }
    let main = app.primary_monitor().ok().flatten().or_else(|| screens.first().cloned());
    match main {
        Some(m) => (m.position().x + 32, m.position().y + m.size().height as i32 - h as i32 - 96),
        None => (32, 32),
    }
}

/// Show a plugin's overlay page, fed with the keys and mouse parts it shows. An overlay already
/// showing is replaced.
#[tauri::command(async)]
pub fn inputview_start(app: AppHandle, plugin: String, spec: Spec) -> Result<Value, String> {
    start(&app, &plugin, spec)
}

#[tauri::command(async)]
pub fn inputview_stop(app: AppHandle) -> Value {
    let _gate = GATE.lock().unwrap();
    stop_now(&app);
    status_json()
}

/// { on, plugin, connected, editing, x, y, width, height }
#[tauri::command]
pub fn inputview_status() -> Value {
    status_json()
}

/// "Move": with `on` the window gets a frame and takes the mouse, so it can be dragged and sized;
/// without, it is the overlay again, where it was left. The status carries the new place.
#[tauri::command(async)]
pub fn inputview_edit(app: AppHandle, on: bool) -> Result<Value, String> {
    let _gate = GATE.lock().unwrap();
    let w = app.get_webview_window(LABEL).ok_or("The overlay is not showing")?;
    if LIVE.lock().unwrap().is_none() {
        return Err("The overlay is not showing".into());
    }
    if on {
        let _ = w.set_ignore_cursor_events(false);
        let _ = w.set_focusable(true);
        let _ = w.set_resizable(true);
        let _ = w.set_decorations(true);
        let _ = w.eval("document.documentElement.style.outline='2px dashed rgba(255,255,255,.85)';document.documentElement.style.outlineOffset='-2px';document.documentElement.style.background='rgba(0,0,0,.45)'");
        let _ = w.set_focus();
        if let Some(l) = LIVE.lock().unwrap().as_mut() {
            l.editing = true;
        }
    } else {
        let rect = inner_rect(&w);
        if let Some(l) = LIVE.lock().unwrap().as_mut() {
            l.editing = false;
            if let Some(r) = rect {
                l.rect = r;
            }
        }
        let _ = w.eval("document.documentElement.style.outline='';document.documentElement.style.background=''");
        let _ = w.set_decorations(false);
        let _ = w.set_resizable(false);
        if let Some((x, y, wd, ht)) = rect {
            let _ = w.set_size(PhysicalSize::new(wd, ht));
            let _ = w.set_position(PhysicalPosition::new(x, y));
        }
        let _ = w.set_focusable(false);
        let _ = w.set_ignore_cursor_events(true);
    }
    Ok(status_json())
}

fn permissions(window: &WebviewWindow, origin: String) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2PermissionRequestedEventArgs3, COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY};
    use webview2_com::PermissionRequestedEventHandler;
    use windows_core_wv::{Interface, PWSTR};
    /// COREWEBVIEW2_PERMISSION_KIND_LOOPBACK_NETWORK: newer than the WebView2 headers Glint is built with.
    const LOOPBACK_NETWORK: i32 = 15;
    static SAID: AtomicBool = AtomicBool::new(false);
    let done = window.with_webview(move |wv| unsafe {
        let Ok(web) = wv.controller().CoreWebView2() else { return };
        let mut token = 0i64;
        let _ = web.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                let mut uri = PWSTR::null();
                let from = if args.Uri(&mut uri).is_ok() && !uri.is_null() { uri.to_string().unwrap_or_default() } else { String::new() };
                let ours = from.to_ascii_lowercase().trim_end_matches('/') == origin || from.to_ascii_lowercase().starts_with(&format!("{origin}/"));
                let allow = kind.0 == LOOPBACK_NETWORK && ours;
                if !allow && !SAID.swap(true, Ordering::SeqCst) {
                    crate::util::log(&format!("inputview: the overlay page asked for permission {} and was refused", kind.0));
                }
                args.SetState(if allow { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })?;
                if let Ok(a3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    let _ = a3.SetSavesInProfile(false);
                }
                Ok(())
            })),
            &mut token,
        );
    });
    if done.is_err() {
        util::log("inputview: the overlay window's WebView2 was not reachable");
    }
}

mod raw {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Instant;
    use windows::core::w;
    use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, WAIT_FAILED, WPARAM};
    use windows::Win32::System::Threading::{GetCurrentThreadId, INFINITE};
    use windows::Win32::UI::Input::{GetRawInputData, RegisterRawInputDevices, HRAWINPUT, RAWINPUT, RAWINPUTDEVICE, RAWINPUTHEADER, RIDEV_INPUTSINK, RIDEV_REMOVE, RID_INPUT};
    use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, DispatchMessageW, MsgWaitForMultipleObjectsEx, PeekMessageW, PostThreadMessageW, HMENU, HWND_MESSAGE, MSG, MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT, WINDOW_EX_STYLE, WINDOW_STYLE, WM_INPUT, WM_QUIT};

    const KEYBOARD: u16 = 6;
    const MOUSE: u16 = 2;

    pub fn begin(feed: Arc<Feed>, allow: Allow) -> u32 {
        let (tx, rx) = channel::<u32>();
        std::thread::spawn(move || unsafe {
            // A window that is never shown, only there to be sent the input.
            let Ok(hwnd) = CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("Glint input view"), WINDOW_STYLE(0), 0, 0, 0, 0, HWND_MESSAGE, HMENU::default(), HINSTANCE::default(), None) else {
                let _ = tx.send(0);
                return util::log("inputview: the input window could not be made");
            };
            let dev = |usage| RAWINPUTDEVICE { usUsagePage: 1, usUsage: usage, dwFlags: RIDEV_INPUTSINK, hwndTarget: hwnd };
            let mut devs = Vec::new();
            if allow.any_key() {
                devs.push(dev(KEYBOARD));
            }
            if allow.any_mouse() {
                devs.push(dev(MOUSE));
            }
            if let Err(e) = RegisterRawInputDevices(&devs, std::mem::size_of::<RAWINPUTDEVICE>() as u32) {
                let _ = DestroyWindow(hwnd);
                let _ = tx.send(0);
                return util::log(&format!("inputview: Windows refused the raw input: {e}"));
            }
            let _ = tx.send(GetCurrentThreadId());
            let mut down = [false; 256];
            let mut held = 0u8;
            let mut moves = Moves::default();
            let mut msg = MSG::default();
            'pump: loop {
                while PeekMessageW(&mut msg, HWND::default(), 0, 0, PM_REMOVE).as_bool() {
                    if msg.message == WM_QUIT {
                        break 'pump;
                    }
                    if msg.message == WM_INPUT {
                        read(msg.lParam, &feed, &allow, &mut down, &mut held, &mut moves);
                    }
                    DispatchMessageW(&msg); // WM_INPUT's own clean-up is the default window procedure's
                }
                if let Some(ev) = moves.due(Instant::now()) {
                    feed.send(ev);
                }
                let wait = moves.wait(Instant::now()).map_or(INFINITE, |d| d.as_micros().div_ceil(1000) as u32);
                if MsgWaitForMultipleObjectsEx(None, wait, QS_ALLINPUT, MWMO_INPUTAVAILABLE) == WAIT_FAILED {
                    std::thread::sleep(MOVE_EVERY);
                }
            }
            for d in devs.iter_mut() {
                d.dwFlags = RIDEV_REMOVE;
                d.hwndTarget = HWND::default();
            }
            let _ = RegisterRawInputDevices(&devs, std::mem::size_of::<RAWINPUTDEVICE>() as u32);
            let _ = DestroyWindow(hwnd);
        });
        rx.recv().unwrap_or(0)
    }

    pub fn end(thread: u32) {
        if thread != 0 {
            unsafe {
                let _ = PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
    }

    unsafe fn read(lparam: LPARAM, feed: &Feed, allow: &Allow, down: &mut [bool; 256], held: &mut u8, moves: &mut Moves) {
        let now = Instant::now();
        let send = |ev: Ev, moves: &mut Moves| {
            if let Some(m) = moves.flush(now) {
                feed.send(m);
            }
            feed.send(ev);
        };
        let mut buf = [0u64; 16];
        let mut size = std::mem::size_of_val(&buf) as u32;
        let got = GetRawInputData(HRAWINPUT(lparam.0 as _), RID_INPUT, Some(buf.as_mut_ptr() as _), &mut size, std::mem::size_of::<RAWINPUTHEADER>() as u32);
        if got == u32::MAX || (got as usize) < std::mem::size_of::<RAWINPUTHEADER>() {
            return;
        }
        let ri = &*(buf.as_ptr() as *const RAWINPUT);
        if ri.header.dwType == 1 {
            let k = ri.data.keyboard;
            let (up, e0) = (k.Flags & 1 != 0, k.Flags & 2 != 0);
            // Shift, Ctrl and Alt by side, and the number pad's Enter (108 in the overlay's table).
            let code = match k.VKey {
                0 | 255 => return,
                0x10 => if k.MakeCode == 0x36 { 0xA1 } else { 0xA0 },
                0x11 => if e0 { 0xA3 } else { 0xA2 },
                0x12 => if e0 { 0xA5 } else { 0xA4 },
                0x0D if e0 => 108,
                v => v,
            };
            if !allow.key(code) || down[code as usize] != up {
                return;
            }
            down[code as usize] = !up;
            send(Ev::Key { code, down: !up }, moves);
        } else if ri.header.dwType == 0 {
            let m = ri.data.mouse;
            let flags = m.Anonymous.Anonymous.usButtonFlags;
            for (i, (press, release)) in [(0x1u16, 0x2u16), (0x4, 0x8), (0x10, 0x20), (0x40, 0x80), (0x100, 0x200)].into_iter().enumerate() {
                let n = i as u8 + 1;
                for (flag, is_down) in [(press, true), (release, false)] {
                    if flags & flag != 0 && allow.button(n) {
                        *held = if is_down { *held | 1 << i } else { *held & !(1 << i) };
                        send(Ev::Button { n, down: is_down, mask: *held }, moves);
                    }
                }
            }
            if flags & 0x400 != 0 && allow.wheel {
                let delta = m.Anonymous.Anonymous.usButtonData as i16;
                send(Ev::Wheel { rotation: if delta > 0 { -1 } else { 1 } }, moves);
            }
            // Relative movement only (a tablet or a remote session reports places, not steps).
            if allow.moves && m.usFlags.0 & 1 == 0 && (m.lLastX != 0 || m.lLastY != 0) {
                if let Some(ev) = moves.step(m.lLastX, m.lLastY, now) {
                    feed.send(ev);
                }
            }
        }
    }
}
