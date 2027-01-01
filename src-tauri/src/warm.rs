//! A window closed to the tray stays loaded out of sight for a while, so that Glint opens at once.
//! What waits there is a fresh page that has drawn the library and stops there: its plugins, sounds and dialogs
//! start when the window is wanted (`pageWanted` in ui/app.js), as they do in a new window.
use crate::{core::Core, util};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;

const LOADS_WITHIN: Duration = Duration::from_secs(15);
const MIN_FREE_RAM: u64 = 3 << 30;

/// It takes about 110 MB while it waits.
fn stays(free_ram: u64) -> Duration {
    match free_ram {
        r if r < MIN_FREE_RAM => Duration::ZERO,
        r if r < 8 << 30 => Duration::from_secs(5 * 60),
        _ => Duration::from_secs(30 * 60),
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Is {
    Off,
    Waiting(u64),
    Going,
}

static STATE: Mutex<Is> = Mutex::new(Is::Off);
static DRAWN: AtomicBool = AtomicBool::new(false);

fn state() -> MutexGuard<'static, Is> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn waits() -> bool {
    matches!(*state(), Is::Waiting(_))
}

/// There is a window, but nobody has it open: it waits, or it is on its way out.
pub fn unused() -> bool {
    *state() != Is::Off
}

pub fn drawn() {
    DRAWN.store(true, Ordering::SeqCst);
}

/// The window was closed for good a moment ago and is still listed.
pub fn going() -> bool {
    *state() == Is::Going
}

pub fn gone() {
    *state() = Is::Off;
}

/// Closes the window for good. Until it is gone it is still listed, and must not be taken for one that can be shown.
pub fn drop_now(app: &AppHandle) {
    let handle = app.clone();
    // Windows end on the main thread, so there a listed one is alive and its end will be told.
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window("main") else { return };
        *state() = Is::Going;
        if window.destroy().is_err() {
            gone();
        }
    });
}

/// The waiting window is wanted, in sight or for a plugin's key: it is a normal window again.
pub fn take(window: &WebviewWindow) -> bool {
    {
        let mut s = state();
        if !matches!(*s, Is::Waiting(_)) {
            return false;
        }
        *s = Is::Off;
    }
    // Also for a plugin's key: a page that counts as hidden has slow timers, and a stream's chat needs them.
    draws(window, None);
    crate::wvmem::rests(window, false);
    let _ = window.emit("window-wanted", ());
    true
}

/// `only_while`: out of sight, unless that window was taken before the main thread came to this.
fn draws(window: &WebviewWindow, only_while: Option<u64>) {
    let _ = window.with_webview(move |wv| unsafe {
        if only_while.is_some_and(|id| *state() != Is::Waiting(id)) {
            return;
        }
        let on = only_while.is_none();
        let controller: ICoreWebView2Controller = wv.controller();
        if let Err(e) = controller.SetIsVisible(on) {
            util::log(&format!("window: its page was not told that it is {}: {e}", if on { "seen" } else { "out of sight" }));
        }
    });
}

#[derive(Debug, PartialEq)]
enum Now {
    Stay,
    Hide,
    Drop(&'static str),
}

fn now(age: Duration, stays: Duration, ready_for: Option<Duration>, hidden: bool, game: bool) -> Now {
    if game {
        Now::Drop("a game started")
    } else if ready_for.is_none() && age >= LOADS_WITHIN {
        Now::Drop("its page did not load")
    } else if age >= stays {
        Now::Drop("")
    } else if !hidden && ready_for.is_some_and(|t| t >= Duration::from_secs(1)) {
        Now::Hide
    } else {
        Now::Stay
    }
}

/// Puts the closed window aside. `false`: it cannot wait here and has to be destroyed.
pub fn keep(app: &AppHandle, core: &Arc<Core>, window: &WebviewWindow) -> bool {
    // Leaving fullscreen puts a hidden window back on the screen.
    if core.playing_pid().is_some() || stays(crate::capture2::free_ram()).is_zero() || window.is_fullscreen().unwrap_or(true) {
        return false;
    }
    let id = util::unix_ms();
    DRAWN.store(false, Ordering::SeqCst);
    {
        let mut s = state();
        if *s == Is::Going {
            return true;
        }
        *s = Is::Waiting(id);
    }
    if window.hide().is_err() || window.reload().is_err() {
        gone();
        return false;
    }
    crate::app::window_closed(app);
    let (core, window) = (core.clone(), window.clone());
    std::thread::spawn(move || {
        let since = Instant::now();
        let (mut ready, mut hidden) = (None, false);
        loop {
            std::thread::sleep(Duration::from_millis(if hidden { 2000 } else { 500 }));
            if ready.is_none() && DRAWN.load(Ordering::SeqCst) {
                ready = Some(Instant::now());
            }
            if *state() != Is::Waiting(id) {
                return;
            }
            match now(since.elapsed(), stays(crate::capture2::free_ram()), ready.map(|t| t.elapsed()), hidden, core.playing_pid().is_some()) {
                Now::Stay => {}
                Now::Hide => {
                    hidden = true;
                    draws(&window, Some(id));
                    crate::wvmem::follow(&window);
                }
                Now::Drop(why) => {
                    if !why.is_empty() {
                        util::log(&format!("window: not kept ready in the tray: {why}"));
                    }
                    {
                        let mut s = state();
                        if *s != Is::Waiting(id) {
                            return;
                        }
                        *s = Is::Going;
                    }
                    if window.destroy().is_err() {
                        gone();
                    }
                    return;
                }
            }
        }
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closed_window_waits_a_while_and_makes_room_for_a_game() {
        let s = Duration::from_secs;
        let long = stays(16 << 30);
        assert_eq!(now(s(1), long, None, false, false), Now::Stay);
        assert_eq!(now(s(3), long, Some(s(0)), false, false), Now::Stay);
        assert_eq!(now(s(4), long, Some(s(1)), false, false), Now::Hide);
        assert_eq!(now(s(600), long, Some(s(597)), true, false), Now::Stay);
        assert_eq!(now(long, long, Some(s(200)), true, false), Now::Drop(""));
        assert_eq!(now(s(600), stays(4 << 30), Some(s(597)), true, false), Now::Drop(""));
        assert_eq!(now(s(60), stays(2 << 30), Some(s(57)), true, false), Now::Drop(""));
        assert!(matches!(now(s(2), long, Some(s(1)), false, true), Now::Drop(w) if !w.is_empty()));
        assert!(matches!(now(LOADS_WITHIN, long, None, false, false), Now::Drop(w) if !w.is_empty()));
    }
}
