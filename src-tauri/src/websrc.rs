use crate::util;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PREFIX: &str = "websrc-";

// WebView2 stops painting a window it thinks nobody can see; Graphics Capture would then get a frozen page.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required";

static PAGES: Mutex<Option<HashMap<String, (String, String)>>> = Mutex::new(None);

fn label_of(id: &str) -> Result<String, String> {
    let ok = !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(format!("{PREFIX}{id}"))
    } else {
        Err("This source has a bad id".into())
    }
}

fn page_url(url: &str) -> Result<tauri::Url, String> {
    let u: tauri::Url = url.trim().parse().map_err(|_| "This is not a web address".to_string())?;
    match u.scheme() {
        "http" | "https" => Ok(u),
        _ => Err("Only http and https pages can be shown".into()),
    }
}

/// Graphics Capture sends nothing while a page stands still, and the whole scene waits for its next picture. So every
/// page has a point that moves and cannot be seen.
const KEEPS_PAINTING: &str = "html::after{content:'';position:fixed;left:0;top:0;width:1px;height:1px;background:#000;opacity:.01;pointer-events:none;z-index:2147483647;animation:glint-paints 1s linear infinite}@keyframes glint-paints{to{transform:translateX(1px)}}\n";

/// Lets a widget of Streamlabs play a test (`web_source_test`, and the preview asks its own copy).
pub const WIDGET_TEST: &str = include_str!("widgettest.js");

fn style_script(css: &str) -> String {
    let css = serde_json::to_string(&format!("{KEEPS_PAINTING}{css}")).unwrap_or_else(|_| "\"\"".into());
    format!("(()=>{{const add=()=>{{const s=document.createElement('style');s.textContent={css};(document.head||document.documentElement).append(s)}};document.readyState==='loading'?document.addEventListener('DOMContentLoaded',add):add()}})()")
}

#[cfg(windows)]
pub fn hwnd_of(w: &tauri::WebviewWindow) -> Result<u64, String> {
    w.hwnd().map(|h| h.0 as isize as u64).map_err(|e| e.to_string())
}
#[cfg(not(windows))]
pub fn hwnd_of(_: &tauri::WebviewWindow) -> Result<u64, String> {
    Err("Web pages can only be captured on Windows".into())
}

#[tauri::command(async)]
pub fn web_source_open(app: AppHandle, id: String, url: String, width: u32, height: u32, css: Option<String>) -> Result<u64, String> {
    let label = label_of(&id)?;
    let page = page_url(&url)?;
    let css = css.unwrap_or_default();
    let (w, h) = (width.clamp(16, 3840) as f64, height.clamp(16, 2160) as f64);
    let want = (page.to_string(), css.clone());
    let _one = crate::app::one_opens();
    if let Some(win) = app.get_webview_window(&label) {
        let same = PAGES.lock().unwrap().as_ref().and_then(|m| m.get(&label).cloned()) == Some(want.clone());
        if same {
            let _ = win.set_size(tauri::LogicalSize::new(w, h));
            return hwnd_of(&win);
        }
        let _ = win.destroy();
        // It is listed until it is gone, and a second one with its name is refused.
        let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
        while app.get_webview_window(&label).is_some() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    let opened = window(&app, &label, crate::wvseal::blank(), w, h, &css).and_then(|win| crate::wvseal::open(&win, page).map(|()| win));
    let win = opened.map_err(|e| format!("The web page could not be opened: {e}"))?;
    PAGES.lock().unwrap().get_or_insert_with(HashMap::new).insert(label.clone(), want);
    util::log(&format!("web source: opened {label} at {w}x{h}"));
    hwnd_of(&win)
}

/// Outside of every screen: one can stand left of the main one.
fn left_of_all(w: f64) -> f64 {
    crate::win::monitors().iter().map(|m| m.x as f64).fold(0.0, f64::min) - w - 64.0
}

/// The process whose children play the pages' sound. All of them share one.
#[cfg(windows)]
pub fn sound_pid(app: &AppHandle) -> Option<u32> {
    let w = app.webview_windows().into_iter().find(|(label, _)| label.starts_with(PREFIX))?.1;
    let (tx, rx) = std::sync::mpsc::channel();
    w.with_webview(move |wv| unsafe {
        let mut pid = 0;
        let ok = wv.controller().CoreWebView2().and_then(|web| web.BrowserProcessId(&mut pid)).is_ok();
        let _ = tx.send(ok.then_some(pid));
    })
    .ok()?;
    rx.recv_timeout(std::time::Duration::from_secs(2)).ok().flatten()
}
#[cfg(not(windows))]
pub fn sound_pid(_: &AppHandle) -> Option<u32> {
    None
}

pub fn window(app: &AppHandle, label: &str, start: WebviewUrl, w: f64, h: f64, css: &str) -> Result<WebviewWindow, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("WebSources");
    WebviewWindowBuilder::new(app, label, start)
        .title("Glint web source")
        .inner_size(w, h)
        .resizable(false)
        .decorations(false)
        .skip_taskbar(true)
        .focused(false)
        .always_on_bottom(true)
        .position(left_of_all(w), 0.0)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .data_directory(dir)
        .additional_browser_args(BROWSER_ARGS)
        .initialization_script(style_script(css))
        .initialization_script(WIDGET_TEST)
        .disable_drag_drop_handler()
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn web_source_reload(app: AppHandle, id: String) -> Result<(), String> {
    let win = app.get_webview_window(&label_of(&id)?).ok_or("This web page is not open")?;
    win.eval("location.reload()").map_err(|e| e.to_string())
}

/// `ask`: `{ event }` as Streamlabs would send it, or `{ sample }`, for how many milliseconds the widget shows its sample.
/// Gives what widgettest.js says at once: "sent", "sample", "offline" or "dead", or "" when nobody answers.
#[tauri::command(async)]
pub fn web_source_test(app: AppHandle, id: String, ask: serde_json::Value) -> Result<String, String> {
    let win = app.get_webview_window(&label_of(&id)?).ok_or("This web page is not open")?;
    let (tx, rx) = std::sync::mpsc::channel();
    win.eval_with_callback(format!("window.__glintWidget ? window.__glintWidget({ask}) : ''"), move |said| {
        let _ = tx.send(said);
    })
    .map_err(|e| e.to_string())?;
    let said = rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap_or_default();
    Ok(serde_json::from_str(&said).unwrap_or_default())
}

#[tauri::command(async)]
pub fn web_source_close(app: AppHandle, keep: Vec<String>) {
    let keep: Vec<String> = keep.iter().filter_map(|id| label_of(id).ok()).collect();
    close_except(&app, &keep);
}

pub fn close_except(app: &AppHandle, keep: &[String]) {
    for (label, w) in app.webview_windows() {
        if label.starts_with(PREFIX) && !keep.contains(&label) {
            let _ = w.destroy();
            if let Some(m) = PAGES.lock().unwrap().as_mut() {
                m.remove(&label);
            }
        }
    }
}
