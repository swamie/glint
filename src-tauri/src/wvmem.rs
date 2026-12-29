use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL};
use windows_core_wv::Interface;

static LOW: AtomicBool = AtomicBool::new(false);
static SAID: AtomicBool = AtomicBool::new(false);
static RESTS: AtomicBool = AtomicBool::new(false);

pub fn fresh() {
    LOW.store(false, Ordering::SeqCst);
    RESTS.store(false, Ordering::SeqCst);
}

pub fn rests<R: Runtime>(window: &WebviewWindow<R>, rests: bool) {
    RESTS.store(rests, Ordering::SeqCst);
    follow(window);
}

pub fn follow<R: Runtime>(window: &WebviewWindow<R>) {
    let out_of_sight = window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true);
    set(window, (out_of_sight || RESTS.load(Ordering::SeqCst)) && !crate::music::keep_open());
}

fn set<R: Runtime>(window: &WebviewWindow<R>, low: bool) {
    if LOW.swap(low, Ordering::SeqCst) == low {
        return;
    }
    let done = window.with_webview(move |wv| unsafe {
        let level = if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
        let set = wv.controller().CoreWebView2().and_then(|web| web.cast::<ICoreWebView2_19>()).and_then(|web| web.SetMemoryUsageTargetLevel(level));
        if !SAID.swap(true, Ordering::SeqCst) {
            match set {
                Ok(()) => crate::util::log("window: its memory target follows the window (low while minimized, or left alone behind other windows)"),
                Err(e) => crate::util::log(&format!("window: this WebView2 has no memory target ({e}); a minimized window keeps its memory")),
            }
        }
    });
    if done.is_err() {
        LOW.store(!low, Ordering::SeqCst);
    }
}
