//! `glint.exe --websrc-test report.txt`: pages of a small local server try to read a file through
//! asset.localhost, by fetch and in a frame, in the windows Glint shows outside pages in. Then a page at the
//! address of Glint's own loads files, and an outside page in a frame of it tries to, once with Tauri's asset
//! handler and once (in a second process: a process has one handler) with Glint's.
use crate::selftest::{wait_until, Report};
use crate::{inputview, recorder, util, websrc, wvseal};
use std::ffi::c_void;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::http::{Request, Response};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const MARK: &str = "glint-websrc-test";
const CSS: &str = "body{background:rgb(0,200,80)}";
const SIZE: (u32, u32) = (320, 180);

const FILE: &str = "<!doctype html><script>fetch(location.href).then((r) => r.text()).then((t) => top.postMessage(t.includes('glint-websrc-test') ? 'read' : 'other', '*'))</script>";

const PAGE: &str = r#"<!doctype html><body><script>
const file = "http://asset.localhost/" + encodeURIComponent(FILE), who = new URLSearchParams(location.search).get("who");
const got = { fetch: "refused", frame: "refused", inner: "" };
onmessage = (e) => { if (e.data === "inner") got.inner = "loaded"; else got.frame = e.data; };
const frame = document.createElement("iframe");
frame.hidden = true;
if (location.pathname === "/nest") { frame.sandbox = "allow-scripts allow-same-origin"; frame.src = "/inner"; } else frame.src = file;
document.body.append(frame);
if (location.pathname === "/inner") top.postMessage("inner", "*");
else {
  fetch(file).then((r) => r.text()).then((t) => { got.fetch = t.includes("glint-websrc-test") ? "read" : "other"; }, () => {});
  setTimeout(() => fetch("/told?" + new URLSearchParams({ who, ...got, css: getComputedStyle(document.body).backgroundColor })), 5000);
}
</script>"#;

const OWN_PAGE: &str = r#"<!doctype html><body><script>
const W = (WHERE), src = (path, tag) => window.__TAURI__.core.convertFileSrc(path, window.GLINT_FILES) + "?" + tag;
const got = { name: window.GLINT_FILES || "", frames: {}, framed: [] };
const within = (secs, work) => Promise.race([work, new Promise((r) => setTimeout(r, secs * 1000, "nothing in " + secs + " s"))]).catch((e) => "failed: " + e);
const event = (el, good) => new Promise((r) => { el.addEventListener(good, () => r("loaded"), { once: true }); el.addEventListener("error", () => r("refused"), { once: true }); });
const picture = async (cors) => {
  const img = new Image();
  if (cors) img.crossOrigin = "anonymous";
  img.src = src(W.image, cors ? "own-cors" : "own-img");
  const done = await event(img, "load");
  if (done !== "loaded" || !cors) return done;
  const cv = document.createElement("canvas"), g = cv.getContext("2d");
  g.drawImage(img, 0, 0);
  return "loaded " + g.getImageData(1, 1, 1, 1).data.join();
};
const video = async (cors) => {
  const v = document.createElement("video");
  if (cors) v.crossOrigin = "anonymous";
  v.muted = true; v.preload = "auto"; v.src = src(W.video, cors ? "own-video-cors" : "own-video");
  document.body.append(v);
  if (await event(v, "loadeddata") !== "loaded") return "refused";
  const there = event(v, "seeked");
  v.currentTime = v.duration - 0.5;
  return (await there) + " and moved to " + v.currentTime.toFixed(1) + " s";
};
const text = async (path, tag) => { const r = await fetch(src(path, tag)); return r.ok ? await r.text() : "refused " + r.status; };
const sheet = () => { const el = document.createElement("div"); el.style.cssText = `width:9px;height:9px;background:url("${src(W.image, "own-css")}")`; document.body.append(el); };
const worker = () => new Promise((r) => { const w = new Worker(URL.createObjectURL(new Blob([`fetch(${JSON.stringify(src(W.text, "own-worker"))}).then((r) => r.text()).then(postMessage, (e) => postMessage("failed: " + e))`]))); w.onmessage = (e) => r(e.data); });
let frames, both = new Promise((r) => { frames = r; });
onmessage = (e) => {
  if (typeof e.data === "string") return got.framed.push(e.data);
  got.frames[e.data.who] = e.data.got;
  if (Object.keys(got.frames).length === 2) frames("both");
};
const outside = document.createElement("iframe");
outside.referrerPolicy = "no-referrer";
outside.sandbox = "allow-scripts allow-same-origin";
outside.src = W.outside;
document.body.append(outside);
sheet();
(async () => {
  const work = { img: picture(false), cors: picture(true), video: video(false), videoCors: video(true), fetch: text(W.text, "own-fetch"), worker: worker(), wait: both };
  for (const [name, p] of Object.entries(work)) got[name] = await within(60, p);
  if (got.name) got.unc = await Promise.all(W.unc.map((p, i) => within(60, text(p, "own-unc" + i))));
  if (got.name && W.own_share) got.ownShare = await within(60, text(W.own_share, "own-share"));
  fetch("/told?" + encodeURIComponent(JSON.stringify(got)));
})();
</script>"#;

const OUTSIDE_PAGE: &str = r#"<!doctype html><body><script>
const W = (WHERE), inner = location.search === "?inner", who = inner ? "inner" : "outer", got = {}, jobs = [];
const attempt = (name, start) => jobs.push(new Promise((r) => { setTimeout(r, 15000, "nothing"); start(r); }).then((how) => { got[name] = how; }));
const element = (name, kind, set) => attempt(name, (r) => {
  const el = document.createElement(kind);
  for (const good of ["load", "loadedmetadata"]) el.addEventListener(good, () => r("LOADED"));
  el.addEventListener("error", () => r("refused"));
  set(el);
  document.body.append(el);
});
["asset.localhost", "asset." + "0".repeat(32) + ".localhost"].forEach((host, h) => {
  const src = (path, tag) => `http://${host}/${encodeURIComponent(path)}?${who}-${h}-${tag}`;
  for (const policy of ["", "no-referrer"]) {
    const end = `${h ? "-guess" : ""}${policy && "-" + policy}`;
    element("img" + end, "img", (el) => { el.referrerPolicy = policy; el.src = src(W.image, "img" + end); });
    element("script" + end, "script", (el) => { el.referrerPolicy = policy; el.src = src(W.script, "script" + end); });
    element("link" + end, "link", (el) => { el.referrerPolicy = policy; el.rel = "stylesheet"; el.href = src(W.sheet, "link" + end); });
    attempt("fetch" + end, (r) => fetch(src(W.text, "fetch" + end), policy ? { referrerPolicy: policy } : {}).then((a) => r(a.ok ? "LOADED" : "refused"), () => r("refused")));
  }
  element("video" + h, "video", (el) => { el.preload = "auto"; el.src = src(W.video, "video"); });
  W.unc.forEach((p, i) => element(`unc${h}-${i}`, "img", (el) => { el.referrerPolicy = "no-referrer"; el.src = src(p, "unc" + i); }));
  const frame = document.createElement("iframe");
  frame.src = src(W.page, "frame");
  document.body.append(frame);
});
got.name = window.GLINT_FILES || "";
if (!inner) { const again = document.createElement("iframe"); again.src = "?inner"; document.body.append(again); }
Promise.all(jobs).then(() => setTimeout(() => top.postMessage({ who, got }, "*"), 3000));
</script>"#;

struct Server {
    base: String,
    told: Arc<Mutex<Vec<Url>>>,
}

#[derive(Clone, Default)]
struct Files {
    text: PathBuf,
    image: PathBuf,
    video: PathBuf,
    script: PathBuf,
    sheet: PathBuf,
    page: PathBuf,
    own_share: Option<String>,
}

const PICTURE: [u8; 3] = [200, 90, 30];

impl Files {
    fn make(dir: &Path, page: &Path) -> std::io::Result<Files> {
        let f = Files { text: dir.join("websrc é 100%.txt"), image: dir.join("websrc-picture.bmp"), video: dir.join("websrc-video.mp4"), script: dir.join("websrc-script.js"), sheet: dir.join("websrc-sheet.css"), page: page.into(), own_share: None };
        std::fs::write(&f.text, MARK)?;
        std::fs::write(&f.script, "window.ran = 1;")?;
        std::fs::write(&f.sheet, "body { color: red }")?;
        let mut bmp = vec![b'B', b'M', 246, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0, 8, 0, 0, 0, 8, 0, 0, 0, 1, 0, 24, 0];
        bmp.resize(54, 0);
        bmp.extend([PICTURE[2], PICTURE[1], PICTURE[0]].repeat(64));
        std::fs::write(&f.image, bmp)?;
        // Longer than one answer (1000 KiB), with its index at the end: it cannot play without byte ranges.
        let made = util::find_exe("", "ffmpeg").is_some_and(|ff| {
            util::hidden_cmd(&ff).args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=12", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-b:v", "6M"]).arg(&f.video).stdin(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
        });
        if made {
            return Ok(f);
        }
        let f = Files { video: dir.join("websrc-video.wav"), ..f };
        let samples = 48000 * 2 * 30u32;
        let mut wav = Vec::from(*b"RIFF");
        for part in [&(samples + 36).to_le_bytes()[..], b"WAVEfmt ", &16u32.to_le_bytes(), &[1, 0, 1, 0], &48000u32.to_le_bytes(), &96000u32.to_le_bytes(), &[2, 0, 16, 0], b"data", &samples.to_le_bytes()] {
            wav.extend_from_slice(part);
        }
        wav.resize(44 + samples as usize, 0);
        std::fs::write(&f.video, wav)?;
        Ok(f)
    }

    fn json(&self, outside: &str) -> String {
        serde_json::json!({ "text": self.text, "image": self.image, "video": self.video, "script": self.script, "sheet": self.sheet, "page": self.page, "unc": unc_paths(), "own_share": self.own_share, "outside": outside }).to_string()
    }
}

static OPENED: AtomicU32 = AtomicU32::new(0);

fn pipe_name() -> String {
    format!("glint-websrc-{}", std::process::id())
}

/// The first two are opened by Windows' network client, as a file of any other PC would be.
fn unc_paths() -> [String; 4] {
    let name = pipe_name();
    [format!(r"\\127.0.0.1\pipe\{name}"), format!("//127.0.0.1/pipe/{name}"), format!(r"\\.\pipe\{name}"), format!(r"\\?\pipe\{name}")]
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(name: *const u16, open: u32, mode: u32, most: u32, out: u32, into: u32, wait: u32, security: *const c_void) -> *mut c_void;
    fn ConnectNamedPipe(pipe: *mut c_void, overlapped: *mut c_void) -> i32;
    fn CloseHandle(handle: *mut c_void) -> i32;
}

fn watch_unc() -> bool {
    let name: Vec<u16> = format!(r"\\.\pipe\{}", pipe_name()).encode_utf16().chain([0]).collect();
    std::thread::spawn(move || loop {
        let pipe = unsafe { CreateNamedPipeW(name.as_ptr(), 3, 0, 255, 512, 512, 0, std::ptr::null()) };
        if pipe as isize == -1 {
            return;
        }
        unsafe { ConnectNamedPipe(pipe, std::ptr::null_mut()) };
        OPENED.fetch_add(1, Ordering::SeqCst);
        unsafe { CloseHandle(pipe) };
    });
    std::thread::sleep(Duration::from_millis(300));
    let _ = std::fs::File::open(&unc_paths()[0]);
    wait_until(3.0, 50, || OPENED.load(Ordering::SeqCst) > 0)
}

fn serve(file: &Path, files: &Files) -> std::io::Result<Server> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
    let base = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
    let page = PAGE.replace("(FILE)", &format!("({})", serde_json::json!(file.to_string_lossy())));
    let outside = OUTSIDE_PAGE.replace("(WHERE)", &format!("({})", files.json("")));
    let told = Arc::new(Mutex::new(Vec::new()));
    let (b, t) = (base.clone(), told.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let (base, told, page, outside) = (b.clone(), t.clone(), page.clone(), outside.clone());
            std::thread::spawn(move || {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                let mut head = Vec::new();
                let mut chunk = [0u8; 4096];
                while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut chunk) {
                        Ok(0) | Err(_) => return,
                        Ok(n) => head.extend_from_slice(&chunk[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&head).into_owned();
                let path = head.split_whitespace().nth(1).unwrap_or("/");
                if path.starts_with("/told?") {
                    told.lock().unwrap().extend(Url::parse(&format!("{base}{path}")));
                }
                let page = if path.starts_with("/outside") { &outside } else { &page };
                let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len()).as_bytes());
            });
        }
    });
    Ok(Server { base, told })
}

#[derive(Default, Debug)]
struct Told {
    fetch: String,
    frame: String,
    inner: String,
    css: String,
}

impl Server {
    fn page(&self, path: &str, who: &str) -> Url {
        Url::parse(&format!("{}/{path}?who={who}", self.base)).unwrap()
    }

    fn wait(&self, who: &str) -> Option<Told> {
        let find = || self.told.lock().unwrap().iter().find(|u| u.query_pairs().any(|(k, v)| k == "who" && v == who)).cloned();
        wait_until(40.0, 200, || find().is_some());
        let url = find()?;
        let of = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned()).unwrap_or_default();
        Some(Told { fetch: of("fetch"), frame: of("frame"), inner: of("inner"), css: of("css") })
    }
}

fn captured(ffmpeg: &Path, hwnd: u64, out: &Path) -> Option<[u8; 3]> {
    let (w, h) = SIZE;
    let source = format!("gfxcapture=hwnd={hwnd}:max_framerate=30:capture_cursor=0:width={w}:height={h}:resize_mode=scale_aspect:scale_mode=bicubic,hwdownload,format=bgra");
    let _ = std::fs::remove_file(out);
    let mut ff = util::hidden_cmd(ffmpeg).args(["-y", "-v", "error", "-filter_complex", &source, "-frames:v", "1", "-f", "rawvideo"]).arg(out).stdin(std::process::Stdio::null()).spawn().ok()?;
    wait_until(15.0, 100, || !matches!(ff.try_wait(), Ok(None)));
    let _ = ff.kill();
    let _ = ff.wait();
    let raw = std::fs::read(out).ok()?;
    let at = ((h / 2 * w + w / 2) * 4) as usize;
    raw.get(at..at + 3).map(|p| [p[2], p[1], p[0]])
}

fn is_page_colour(c: Option<[u8; 3]>) -> bool {
    c.is_some_and(|c| c.iter().zip([0i32, 200, 80]).all(|(a, b)| (*a as i32 - b).abs() < 24))
}

fn plain(app: &AppHandle, label: &str, page: Url) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(page)).inner_size(SIZE.0 as f64, SIZE.1 as f64).position(-2000.0, 0.0).skip_taskbar(true).focused(false).build()
}

fn checks(app: &AppHandle, r: &mut Report, server: &Server, dir: &Path) {
    let close = |w: &WebviewWindow| {
        let label = w.label().to_string();
        let _ = w.destroy();
        wait_until(5.0, 50, || app.get_webview_window(&label).is_none());
    };
    let (w, h) = (SIZE.0 as f64, SIZE.1 as f64);
    let ffmpeg = util::find_exe("", "ffmpeg").filter(|f| recorder::has_wgc(f));
    let raw = dir.join("websrc-frame.raw");
    let shot = |hwnd: u64| ffmpeg.as_ref().and_then(|f| captured(f, hwnd, &raw));

    let mut before = None;
    match websrc::window(app, "websrc-open", WebviewUrl::External(server.page("page", "open")), w, h, CSS) {
        Ok(win) => {
            let told = server.wait("open");
            r.check("without the protection a page reads a file, by fetch and in a frame", told.as_ref().is_some_and(|t| t.fetch == "read" && t.frame == "read"), format!("{told:?}"));
            before = win.hwnd().ok().and_then(|h| shot(h.0 as isize as u64));
            close(&win);
        }
        Err(e) => r.check("the unprotected window opens", false, e),
    }

    match websrc::web_source_open(app.clone(), "sealed".into(), server.page("page", "sealed").to_string(), SIZE.0, SIZE.1, Some(CSS.into())) {
        Ok(hwnd) => {
            let told = server.wait("sealed");
            r.check("Browser source: its page loads, with the player's CSS", told.as_ref().is_some_and(|t| t.css == "rgb(0, 200, 80)"), format!("{told:?}"));
            r.check("Browser source: fetch gets no file", told.as_ref().is_some_and(|t| t.fetch == "refused"), "");
            r.check("Browser source: a frame gets no file", told.as_ref().is_some_and(|t| t.frame == "refused"), "");
            if is_page_colour(before) {
                let now = shot(hwnd);
                r.check("Browser source: its window is still captured", is_page_colour(now), format!("{now:?}"));
            } else {
                r.line(&format!("NOTE the capture was not checked: this PC could not capture the unprotected window either ({before:?})"));
            }
            websrc::close_except(app, &[]);
        }
        Err(e) => r.check("Browser source: its window opens", false, e),
    }

    let local = |u: &Url| u.host_str() == Some("127.0.0.1");
    match inputview::window(app, wvseal::blank(), local, 1.0, 1.0).map_err(|e| e.to_string()).and_then(|win| wvseal::open(&win, server.page("page", "keys")).map(|()| win)) {
        Ok(win) => {
            let told = server.wait("keys");
            r.check("Keystrokes: its page loads", told.is_some(), format!("{told:?}"));
            r.check("Keystrokes: fetch gets no file", told.as_ref().is_some_and(|t| t.fetch == "refused"), "");
            r.check("Keystrokes: a frame gets no file", told.as_ref().is_some_and(|t| t.frame == "refused"), "");
            close(&win);
        }
        Err(e) => r.check("Keystrokes: its window opens", false, e),
    }

    match plain(app, "nest-open", server.page("nest", "nest-open")) {
        Ok(win) => {
            let told = server.wait("nest-open");
            r.check("without the protection a page in a frame reads a file through a frame of its own", told.as_ref().is_some_and(|t| t.inner == "loaded" && t.frame == "read"), format!("{told:?}"));
            close(&win);
        }
        Err(e) => r.check("the unprotected window with frames opens", false, e.to_string()),
    }
    match plain(app, "nest-main", Url::parse("about:blank").unwrap()) {
        Ok(win) => {
            wvseal::no_file_frames(&win);
            let _ = win.navigate(server.page("nest", "nest-main"));
            let told = server.wait("nest-main");
            r.check("Glint's window: a page in a frame loads, and gets no file through a frame of its own", told.as_ref().is_some_and(|t| t.inner == "loaded" && t.frame == "refused"), format!("{told:?}"));
            close(&win);
        }
        Err(e) => r.check("the window with frames opens", false, e.to_string()),
    }
    match plain(app, "main-files", server.page("page", "main-files")) {
        Ok(win) => {
            wvseal::no_file_frames(&win);
            let told = server.wait("main-files");
            r.check("Glint's window: its own page still gets files", told.as_ref().is_some_and(|t| t.fetch == "read"), format!("{told:?}"));
            close(&win);
        }
        Err(e) => r.check("the window that needs files opens", false, e.to_string()),
    }
}

fn told_by_own_page() -> &'static Mutex<Option<serde_json::Value>> {
    static TOLD: Mutex<Option<serde_json::Value>> = Mutex::new(None);
    &TOLD
}

fn with_own_page(app: tauri::Builder<tauri::Wry>, page: String) -> tauri::Builder<tauri::Wry> {
    app.register_uri_scheme_protocol("tauri", move |_, request| {
        if let ("/told", Some(told)) = (request.uri().path(), request.uri().query()) {
            let text = Url::parse(&format!("http://x/?t={told}")).ok().and_then(|u| u.query_pairs().next().map(|(_, v)| v.into_owned()));
            *told_by_own_page().lock().unwrap() = text.and_then(|t| serde_json::from_str(&t).ok());
        }
        Response::builder().header("Content-Type", "text/html; charset=utf-8").body(page.clone().into_bytes()).unwrap()
    })
}

fn own_window(app: &AppHandle, glints: bool) -> Result<serde_json::Value, String> {
    let made = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into())).inner_size(SIZE.0 as f64, SIZE.1 as f64).position(-2000.0, 0.0).skip_taskbar(true).focused(false);
    let made = if glints { made.initialization_script(crate::assets::page_script()) } else { made };
    let win = made.build().map_err(|e| e.to_string())?;
    if glints {
        wvseal::no_file_frames(&win);
    }
    wait_until(150.0, 200, || told_by_own_page().lock().unwrap().is_some());
    let _ = win.destroy();
    told_by_own_page().lock().unwrap().take().ok_or("the page did not report".into())
}

fn attempts(told: &serde_json::Value, who: &str, skip: &str) -> Vec<(String, String)> {
    let all = told["frames"][who].as_object().into_iter().flatten();
    all.filter(|(k, _)| *k != "name" && (skip.is_empty() || !k.starts_with(skip))).map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect()
}

fn tauris_handler(app: &AppHandle, r: &mut Report, unc: bool) {
    let before = OPENED.load(Ordering::SeqCst);
    let told = match own_window(app, false) {
        Ok(t) => t,
        Err(e) => return r.check("Tauri's handler: the page like Glint's own reports", false, e),
    };
    for who in ["outer", "inner"] {
        let got: Vec<String> = attempts(&told, who, "unc").into_iter().filter(|(_, how)| how == "LOADED").map(|(k, _)| k).collect();
        r.check(&format!("Tauri's handler: an outside page in a frame ({who}) gets files, so this test would notice"), ["img", "script", "link", "video0"].iter().all(|k| got.iter().any(|g| g == k)), got.join(" "));
    }
    let opened = OPENED.load(Ordering::SeqCst) - before;
    if unc {
        r.check("Tauri's handler: an outside page makes Windows open \\\\server\\share, so this test would notice", opened > 0, format!("opened {opened} times"));
    }
}

#[derive(Clone)]
struct Asked {
    tag: String,
    line: String,
    status: u16,
}

static ASKED: Mutex<Vec<Asked>> = Mutex::new(Vec::new());

fn note(request: &Request<Vec<u8>>, reply: &Response<Vec<u8>>) {
    let heads: Vec<String> = request.headers().iter().filter(|(k, _)| !matches!(k.as_str(), "user-agent" | "accept" | "accept-language") && !k.as_str().starts_with("sec-ch-")).map(|(k, v)| format!("{k}: {}", v.to_str().unwrap_or("?"))).collect();
    let tag = request.uri().query().unwrap_or_default().to_string();
    let status = reply.status().as_u16();
    let line = format!("{status} {} to {} [{}]", request.method(), request.uri().host().unwrap_or_default(), heads.join(" | "));
    ASKED.lock().unwrap().push(Asked { tag, line, status });
}

fn glints_handler(app: &AppHandle, r: &mut Report, files: &Files, unc: bool) {
    let before = OPENED.load(Ordering::SeqCst);
    let told = own_window(app, true);
    let opened = OPENED.load(Ordering::SeqCst) - before;
    let asked = ASKED.lock().unwrap().clone();
    match &told {
        Ok(told) => {
            let of = |key: &str| told[key].as_str().unwrap_or_default();
            r.check("Glint's page: it is told the address of files", of("name").len() == 38, "");
            r.check("Glint's page: a picture loads", of("img") == "loaded", of("img"));
            let [red, green, blue] = PICTURE;
            r.check("Glint's page: a crossorigin picture loads and its pixels can be read", of("cors") == format!("loaded {red},{green},{blue},255"), of("cors"));
            r.check("Glint's page: a picture of a style loads", asked.iter().any(|a| a.tag == "own-css" && a.status == 200), "");
            for (key, tag) in [("video", "own-video"), ("videoCors", "own-video-cors")] {
                let parts = asked.iter().filter(|a| a.tag == tag && a.status == 206).count();
                let seconds = of(key).strip_prefix("loaded and moved to ").and_then(|s| s.strip_suffix(" s")).and_then(|s| s.parse::<f64>().ok());
                r.check(&format!("Glint's page: a video plays by byte ranges and can be moved in ({key})"), parts > 1 && seconds.is_some_and(|s| s > 10.0), format!("{}, {parts} parts, {}", of(key), files.video.display()));
            }
            r.check("Glint's page: fetch reads a file", of("fetch") == MARK, of("fetch"));
            r.check("Glint's page: fetch in a worker reads a file", of("worker") == MARK, of("worker"));
            let refused = told["unc"].as_array().is_some_and(|a| a.len() == 4 && a.iter().all(|v| v == "refused 403" || v.as_str().is_some_and(|v| v.starts_with("failed"))));
            r.check("Glint's page: a share that is not the player's, and a device, are refused", refused, told["unc"].to_string());
            match &files.own_share {
                Some(path) => r.check("Glint's page: a file on a share a project of the player names is read", of("ownShare") == MARK, format!("{path}: {}", of("ownShare"))),
                None => r.line("NOTE a player's own share was not checked: this PC does not open \\\\127.0.0.1\\C$ for this account"),
            }
            for who in ["outer", "inner"] {
                let all = attempts(told, who, "");
                let wrong: Vec<String> = all.iter().filter(|(_, how)| how != "refused").map(|(k, how)| format!("{k}: {how}")).collect();
                r.check(&format!("an outside page in a frame ({who}) loads, tries everything and gets no file"), all.len() == 26 && wrong.is_empty(), format!("{} tries, {}", all.len(), if wrong.is_empty() { "all refused".into() } else { wrong.join(", ") }));
                r.check(&format!("an outside page in a frame ({who}) is not told the address"), told["frames"][who]["name"] == "", told["frames"][who]["name"].to_string());
            }
            r.check("no frame shows a file", told["framed"].as_array().is_some_and(|a| a.is_empty()), told["framed"].to_string());
        }
        Err(e) => r.check("the page like Glint's own reports", false, e),
    }
    let given: Vec<&str> = asked.iter().filter(|a| !a.tag.starts_with("own-") && a.status != 403).map(|a| a.tag.as_str()).collect();
    let foreign = asked.iter().filter(|a| !a.tag.starts_with("own-")).count();
    r.check("Glint's handler answered no request of an outside page with a file", foreign > 0 && given.is_empty(), format!("{foreign} requests {}", given.join(" ")));
    if unc {
        r.check("no request made Windows open \\\\server\\share or a device", opened == 0, format!("opened {opened} times"));
    }
    r.line("The requests that arrived, one of each kind:");
    let mut seen = std::collections::BTreeSet::new();
    for a in asked.iter().filter(|a| seen.insert((a.tag.clone(), a.status))) {
        r.line(&format!("  {}: {}", a.tag, a.line));
    }
}

const PART: &str = "GLINT_WEBSRC_PART";

fn second_process(r: &mut Report, dir: &Path) {
    let path = dir.join("websrc-glints-handler.txt");
    let _ = std::fs::remove_file(&path);
    let ran = std::env::current_exe().and_then(|exe| util::hidden_cmd(&exe).arg("--websrc-test").arg(&path).env(PART, "2").spawn());
    match ran {
        Ok(mut child) => {
            if !wait_until(240.0, 200, || !matches!(child.try_wait(), Ok(None))) {
                let _ = child.kill();
                r.check("the part with Glint's handler ends", false, "stopped after 240 s");
            }
        }
        Err(e) => return r.check("the part with Glint's handler starts", false, e.to_string()),
    }
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let count = |tag: &str| text.lines().filter(|l| l.starts_with(tag)).count() as u32;
    r.passed += count("PASS ");
    r.failed += count("FAIL ");
    r.line(text.trim_end());
    if !text.lines().any(|l| l.ends_with(" failed")) {
        r.check("the part with Glint's handler reports to its end", false, "");
    }
}

pub fn self_test(report_path: &str) {
    let _ = std::fs::remove_file(report_path);
    let mut r = Report::new(report_path);
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        return r.check("refused", false, "set GLINT_DATA_DIR so the real library and settings are never touched");
    }
    let dir = util::data_dir();
    let file = dir.join("websrc-test.html");
    let glints = std::env::var_os(PART).is_some();
    let made = std::fs::write(&file, format!("{FILE}{MARK}")).and_then(|()| Files::make(&dir, &file)).and_then(|mut files| {
        // The PC's own C$ share, which an administrator can open, is the player's when a project names it.
        let shared = files.text.to_string_lossy().replacen(':', "$", 1);
        let shared = format!(r"\\127.0.0.1\{shared}");
        if glints && std::fs::read(&shared).is_ok_and(|b| b == MARK.as_bytes()) {
            std::fs::create_dir_all(dir.join("projects"))?;
            std::fs::write(dir.join("projects").join("websrc-test.state.json"), serde_json::json!({ "src": shared }).to_string())?;
            files.own_share = Some(shared);
        }
        serve(&file, &files).map(|server| (server, files))
    });
    let (server, files) = match made {
        Ok(m) => m,
        Err(e) => return r.check("the test server starts", false, e.to_string()),
    };
    if !glints {
        second_process(&mut r, &dir);
    }
    let unc = watch_unc();
    if !unc {
        r.line("NOTE whether Windows opens \\\\server\\share was not checked: this PC does not open its own pipe by that way");
    }
    // WebView2 data of its own: the real one may be in use by a running Glint.
    let mut context = crate::app::context();
    context.config_mut().identifier = if glints { "app.glint.clips.selftest2" } else { "app.glint.clips.selftest" }.into();
    let builder = with_own_page(tauri::Builder::default(), OWN_PAGE.replace("(WHERE)", &format!("({})", files.json(&format!("{}/outside", server.base)))));
    let builder = if glints { wvseal::serve_files(builder, note) } else { builder };
    let app = match builder.build(context) {
        Ok(a) => a,
        Err(e) => return r.check("the window system starts", false, e.to_string()),
    };
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        let own = handle.path().app_local_data_dir();
        if glints {
            glints_handler(&handle, &mut r, &files, unc);
        } else {
            checks(&handle, &mut r, &server, &dir);
            tauris_handler(&handle, &mut r, unc);
        }
        r.line(&format!("{} checks, {} failed", r.passed + r.failed, r.failed));
        if let Ok(own) = own {
            wait_until(10.0, 500, || std::fs::remove_dir_all(&own).is_ok() || !own.exists());
        }
        handle.exit(0);
    });
    app.run(|_, event| {
        if let RunEvent::ExitRequested { api, code: None, .. } = event {
            api.prevent_exit();
        }
    });
}
