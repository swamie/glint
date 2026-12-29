//! The small picture in the corner after a screenshot key, with Edit, Copy and Delete. Never while a game runs,
//! never with the focus, and never in a screenshot or clip itself.
use crate::core::Core;
use crate::library::ClipMeta;
use crate::util;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindowBuilder};

const WINDOW: &str = "shot-preview";
const SIZE: (f64, f64) = (300.0, 214.0);
const GAP: f64 = 16.0;
/// The page closes itself after some seconds. This is for a page that never came up.
const LONGEST: Duration = Duration::from_secs(60);

static SHOWN: Mutex<Option<ClipMeta>> = Mutex::new(None);
static TURN: AtomicU32 = AtomicU32::new(0);
static LAST_WINDOW: Mutex<Option<Instant>> = Mutex::new(None);

/// The desktop itself covers its monitor, as a game does.
fn is_desktop(class: &str) -> bool {
    matches!(class, "Progman" | "WorkerW")
}

fn wanted(on: bool, game: bool, front_covers_monitor: bool) -> bool {
    on && !game && !front_covers_monitor
}

pub fn show(core: &Arc<Core>, meta: &ClipMeta) {
    let Some(app) = core.app.get().cloned() else { return };
    let covered = crate::win::foreground().is_some_and(|f| f.fullscreen && !is_desktop(&f.class));
    if !wanted(core.settings().shot_preview, core.game_running().is_some(), covered) {
        return;
    }
    *SHOWN.lock().unwrap() = Some(meta.clone());
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(old) = app.get_webview_window(WINDOW) {
        let _ = old.eval("location.reload()");
    } else if let Err(e) = open(&app) {
        util::log(&format!("screenshot preview: could not be shown: {e}"));
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(LONGEST);
        if TURN.load(Ordering::SeqCst) == turn {
            close(&app);
        }
    });
}

fn open(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("shotpop.html".into()))
        .title("Glint")
        .inner_size(SIZE.0, SIZE.1)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .content_protected(true)
        .visible(false)
        .background_color(tauri::window::Color(7, 10, 16, 255))
        .disable_drag_drop_handler()
        .initialization_script(crate::assets::page_script())
        .build()?;
    let mouse = app.cursor_position().ok().and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten());
    if let Some(m) = mouse.or(app.primary_monitor()?) {
        let (area, k) = (m.work_area(), m.scale_factor());
        let edge = |start: i32, length: u32, size: f64| start + length as i32 - ((size + GAP) * k).round() as i32;
        window.set_position(PhysicalPosition::new(edge(area.position.x, area.size.width, SIZE.0), edge(area.position.y, area.size.height, SIZE.1)))?;
    }
    Ok(())
}

fn close(app: &AppHandle) {
    *SHOWN.lock().unwrap() = None;
    if let Some(w) = app.get_webview_window(WINDOW) {
        if app.webview_windows().len() == 1 {
            *LAST_WINDOW.lock().unwrap() = Some(Instant::now());
        }
        let _ = w.destroy();
    }
}

/// Whether Tauri wants to quit only because the preview was the last window. Glint lives on in the tray then.
pub fn was_last_window() -> bool {
    LAST_WINDOW.lock().unwrap().take().is_some_and(|at| at.elapsed() < Duration::from_secs(5))
}

/// An answer that comes late, for the picture before this one, leaves the window open.
fn is_shown(shown: Option<&str>, id: &str) -> bool {
    id.is_empty() || shown.is_none_or(|now| now == id)
}

/// Asked by the page when it is ready, so the window never shows empty.
#[tauri::command(async)]
pub fn shot_preview(app: AppHandle) -> Option<ClipMeta> {
    let clip = SHOWN.lock().unwrap().clone()?;
    if let Some(w) = app.get_webview_window(WINDOW) {
        // Tauri's own `show` would take the focus.
        #[cfg(windows)]
        if let Ok(h) = w.hwnd() {
            crate::win::show_quietly(h.0 as isize);
        }
        #[cfg(not(windows))]
        let _ = w.show();
    }
    Some(clip)
}

#[tauri::command(async)]
pub fn shot_preview_act(app: AppHandle, core: State<'_, Arc<Core>>, act: String, id: String) -> Result<(), String> {
    match act.as_str() {
        "edit" => core.edit_now(id.clone()),
        "delete" => {
            core.bin_clip(&id)?;
            core.emit("clips-changed", String::new());
        }
        "copy" => {
            let path = core.lib.lock().unwrap().get(&id).map(|c| c.path).ok_or("Clip not found")?;
            crate::screenshot::copy_to_clipboard(util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").as_deref(), &path)?;
        }
        _ => {}
    }
    let still = is_shown(SHOWN.lock().unwrap().as_ref().map(|c| c.id.as_str()), &id);
    if still {
        close(&app);
    }
    Ok(())
}

/// Edits whose screenshot was deleted outside of Glint go away, long after the start.
pub fn sweep_later(core: Arc<Core>) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(90));
        let ids = {
            let lib = core.lib.lock().unwrap();
            if lib.unread {
                return;
            }
            lib.all_ids()
        };
        crate::shotstore::sweep(&ids);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_outside_of_a_game_and_when_it_is_on() {
        assert!(wanted(true, false, false));
        assert!(!wanted(false, false, false) && !wanted(true, true, false) && !wanted(true, false, true));
        assert!(is_desktop("Progman") && is_desktop("WorkerW") && !is_desktop("UnrealWindow"));
    }

    #[test]
    fn a_late_answer_does_not_close_the_next_preview() {
        assert!(is_shown(Some("a"), "a") && is_shown(Some("a"), "") && is_shown(None, "a"));
        assert!(!is_shown(Some("b"), "a"));
    }
}
