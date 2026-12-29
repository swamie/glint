//! wry answers `http://asset.*`, `http://ipc.*` and `http://tauri.*` in every window it makes, for every
//! page and frame in it, and the asset answers are the files of this PC. A window that shows an outside
//! page must not have them. Glint's own window needs them, so there only its own page knows their address
//! (assets.rs), and no frame may show such a file: a page on asset.localhost reads all the others.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::http::{Request, Response};
use tauri::{Builder, Runtime, Url, WebviewUrl, WebviewWindow, Wry};
use webview2_com::{take_pwstr, NavigationStartingEventHandler};
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL};
use windows_core_wv::{Interface, HSTRING, PWSTR};

const ANSWERED: [&str; 3] = ["asset", "ipc", "tauri"];

pub fn serve_files(app: Builder<Wry>, answered: impl Fn(&Request<Vec<u8>>, &Response<Vec<u8>>) + Clone + Send + Sync + 'static) -> Builder<Wry> {
    app.register_asynchronous_uri_scheme_protocol("asset", move |_, request, responder| {
        let answered = answered.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let reply = crate::assets::respond(&request);
            answered(&request, &reply);
            responder.respond(reply);
        });
    })
}

pub fn blank() -> WebviewUrl {
    WebviewUrl::External(Url::parse("about:blank").unwrap())
}

pub fn open<R: Runtime>(window: &WebviewWindow<R>, page: Url) -> Result<(), String> {
    let done = seal(window).and_then(|()| window.navigate(page).map_err(|e| e.to_string()));
    if let Err(e) = &done {
        crate::util::log(&format!("window: {} was closed, its page could not be kept from the PC's files: {e}", window.label()));
        let _ = window.destroy();
    }
    done
}

fn seal<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |wv| {
            let done = unsafe { wv.controller().CoreWebView2().and_then(|web| stop_answering(&web)) };
            let _ = tx.send(done.map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())?;
    rx.recv().unwrap_or_else(|_| Err("its WebView2 was not reachable".into()))
}

/// Filter, context and kinds are those wry adds (webview2/mod.rs, attach_custom_protocol_handler).
/// WebView2 refuses to remove a filter that was not added, so a wry that adds others is an error here.
unsafe fn stop_answering(web: &ICoreWebView2) -> windows_core_wv::Result<()> {
    for name in ANSWERED {
        let filter = HSTRING::from(format!("http://{name}.*"));
        match web.cast::<ICoreWebView2_22>() {
            Ok(web) => web.RemoveWebResourceRequestedFilterWithRequestSourceKinds(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL)?,
            Err(_) => web.RemoveWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?,
        }
    }
    Ok(())
}

/// For Glint's own window, which shows outside pages in frames (the Studio's picture of a Browser source).
/// Such a page can put a file of its own there, one on a network share (`http://asset.localhost/\\host\share\x.html`).
/// A frame with Glint's own page would be a second Glint that saves over the first one's settings.
pub fn no_file_frames<R: Runtime>(window: &WebviewWindow<R>) {
    static SAID: AtomicBool = AtomicBool::new(false);
    let done = window.with_webview(|wv| unsafe {
        let mut token = 0i64;
        let added = wv.controller().CoreWebView2().and_then(|web| {
            web.add_FrameNavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(|_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    if is_answered(&take_pwstr(uri)) {
                        args.SetCancel(true)?;
                        if !SAID.swap(true, Ordering::SeqCst) {
                            crate::util::log("window: a page in a frame tried to open a file of this PC or a page of Glint's and was refused");
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )
        });
        if let Err(e) = added {
            crate::util::log(&format!("window: its frames could not be kept from the PC's files: {e}"));
        }
    });
    if done.is_err() {
        crate::util::log("window: its frames could not be kept from the PC's files, its WebView2 was not reachable");
    }
}

fn is_answered(uri: &str) -> bool {
    Url::parse(uri).is_ok_and(|u| u.scheme() == "http" && u.host_str().and_then(|h| h.split_once('.')).is_some_and(|(name, _)| ANSWERED.contains(&name)))
}

#[cfg(test)]
mod tests {
    use super::is_answered;

    #[test]
    fn only_what_wry_answers_is_refused() {
        for uri in ["http://asset.localhost/C%3A%5Cx.html", "http://asset.localhost/%5C%5Chost%5Cshare%5Cx.html", "HTTP://ASSET.localhost/x", "http://asset.anything/x", "http://user:pw@asset.localhost/x", "http://asset.localhost:80/x", "http://tauri.localhost/index.html", "http://ipc.localhost/x"] {
            assert!(is_answered(uri), "{uri}");
        }
        for uri in ["https://asset.example.com/", "http://assets.example.com/", "http://tauri/", "https://example.com/?u=http://asset.localhost/x", "http://127.0.0.1:8080/asset.html", "about:blank", "about:srcdoc", "blob:http://tauri.localhost/1", ""] {
            assert!(!is_answered(uri), "{uri}");
        }
    }
}
