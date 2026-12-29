use crate::core::Core;
use crate::jobs::{Job, Runner};
use crate::library::{self, ClipMeta};
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Size of one uploaded piece. R2 wants every piece but the last the same size, at least 5 MiB; the
/// Worker takes request bodies up to 100 MB on the free plan.
pub const PART_BYTES: u64 = 16 * 1024 * 1024;
const PARALLEL_PARTS: u64 = 3;
const PART_TIMEOUT: Duration = Duration::from_secs(600);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

pub const DEFAULT_URL: &str = "https://clips.glintclip.com";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct ShareSettings {
    pub url: String,
    pub token: String,
    pub name: String,
    pub name_secret: String,
    pub copy: bool,
    pub ask_offload: bool,
    pub enabled: bool,
}

impl Default for ShareSettings {
    fn default() -> Self {
        ShareSettings { url: DEFAULT_URL.into(), token: String::new(), name: String::new(), name_secret: String::new(), copy: true, ask_offload: true, enabled: false }
    }
}

impl ShareSettings {
    pub fn base(&self) -> Result<String, String> {
        let u = self.url.trim().trim_end_matches('/').to_string();
        if u.is_empty() {
            return Err("Share links are not set up. Add your Worker's address in Settings → Share links.".into());
        }
        let local = u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost");
        if !u.starts_with("https://") && !local {
            return Err("The share address must start with https://".into());
        }
        if u.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'') {
            return Err("The share address has spaces or quotes in it".into());
        }
        if self.token.trim().is_empty() {
            return Err("Add the upload key in Settings → Share links".into());
        }
        Ok(u)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Shared {
    pub id: String,
    pub url: String,
    pub base: String,
    pub created: u64,
    pub size: u64,
}

static LINKS: Mutex<Option<BTreeMap<String, Shared>>> = Mutex::new(None);

fn links_file() -> PathBuf {
    util::data_dir().join("share.json")
}

/// None while another program holds the file: links that are only not readable now must not be saved over.
pub(crate) fn load_links(file: &Path) -> Option<BTreeMap<String, Shared>> {
    util::read_pair(file).ok().map(|read| read.map(|(map, _, _)| map).unwrap_or_default())
}

fn with_links<R>(f: impl FnOnce(&mut BTreeMap<String, Shared>) -> R) -> Option<R> {
    let mut g = LINKS.lock().unwrap();
    if g.is_none() {
        *g = load_links(&links_file());
    }
    g.as_mut().map(f)
}

/// Changes the links and saves them. False when they could not be saved.
fn change_links(f: impl FnOnce(&mut BTreeMap<String, Shared>)) -> bool {
    let saved = with_links(|m| {
        f(m);
        serde_json::to_string_pretty(m).is_ok_and(|text| util::write_pair(&links_file(), &text))
    });
    if saved != Some(true) {
        util::log("share: the links could not be saved");
    }
    saved == Some(true)
}

pub fn link_of(id: &str, base: &str) -> Option<Shared> {
    with_links(|m| m.get(id).filter(|s| s.base == base).cloned())?
}

struct Answer {
    code: u16,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
    fn why(&self) -> String {
        match self.json().get("error").and_then(Value::as_str) {
            Some(e) => e.to_string(),
            None if self.code == 401 => "The upload key was not accepted. Check it in Settings → Share links.".into(),
            None if self.code == 404 => "The share address did not answer as a Glint share Worker. Check it in Settings → Share links.".into(),
            None => format!("The share server answered {}", self.code),
        }
    }
}

enum Body<'a> {
    None,
    Json(&'a Value),
    File(&'a Path, &'a str),
    Range(&'a Path, u64, u64),
}

fn call(method: &str, url: &str, token: &str, body: Body, limit: Duration, cancel: Option<&AtomicBool>) -> Result<Answer, String> {
    let dir = util::tmp_dir();
    let tag = util::new_id();
    let hdr = dir.join(format!("share-{tag}.hdr"));
    let json_file = dir.join(format!("share-{tag}.json"));
    let result = (|| {
        let mut range = None;
        {
            let mut f = fs::File::create(&hdr).map_err(|e| format!("Could not prepare the upload: {e}"))?;
            writeln!(f, "Authorization: Bearer {}", token.trim()).map_err(|e| e.to_string())?;
        }
        let mut cmd = util::hidden_cmd(Path::new("curl.exe"));
        cmd.current_dir(&dir)
            .args(["-sS", "--max-time", &limit.as_secs().to_string(), "-A", "Glint", "-H", "Expect:", "-o", "-", "-w", "\n%{http_code}", "-X", method])
            .arg("-H")
            .arg(format!("@{}", library::file_name(&hdr)));
        match body {
            Body::None => {}
            Body::Json(v) => {
                fs::write(&json_file, v.to_string()).map_err(|e| format!("Could not prepare the upload: {e}"))?;
                cmd.args(["-H", "Content-Type: application/json", "--data-binary"]).arg(format!("@{}", library::file_name(&json_file)));
            }
            Body::File(p, ctype) => {
                // Named relative to the temp folder (curl's working folder), like the other files,
                // so a profile path with non-English letters never reaches curl's command line.
                let name = if p.parent() == Some(dir.as_path()) { PathBuf::from(library::file_name(p)) } else { p.to_path_buf() };
                cmd.arg("-H").arg(format!("Content-Type: {ctype}")).arg("-T").arg(name);
            }
            Body::Range(p, from, len) => {
                // A body read from stdin has no known size, so curl would send it chunked, and the
                // Worker refuses a piece without Content-Length. An empty Transfer-Encoding turns
                // curl's chunking off.
                cmd.args(["-H", "Content-Type: application/octet-stream", "-H"]).arg(format!("Content-Length: {len}")).args(["-H", "Transfer-Encoding:", "-T", "-"]);
                range = Some((p.to_path_buf(), from, len));
            }
        }
        let stdin = if range.is_some() { Stdio::piped() } else { Stdio::null() };
        let mut child = cmd.arg(url).stdin(stdin).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not run curl.exe: {e}"))?;
        let mut so = child.stdout.take();
        let mut se = child.stderr.take();
        let t_out = std::thread::spawn(move || { let mut b = Vec::new(); if let Some(s) = so.as_mut() { let _ = s.read_to_end(&mut b); } b });
        let t_err = std::thread::spawn(move || { let mut b = Vec::new(); if let Some(s) = se.as_mut() { let _ = s.read_to_end(&mut b); } b });
        let sink = child.stdin.take();
        let mut feeder = range.map(|(path, from, len)| std::thread::spawn(move || send_range(&path, from, len, sink)));
        let failed = |f: std::thread::JoinHandle<Result<(), String>>| f.join().unwrap_or(Ok(())).err();
        let mut unread: Option<String> = None;
        let cancelled = loop {
            if feeder.as_ref().is_some_and(|f| f.is_finished()) {
                unread = unread.or(feeder.take().and_then(failed));
            }
            match child.try_wait() {
                Ok(Some(_)) => break false,
                Ok(None) if unread.is_some() || cancel.is_some_and(|c| c.load(Ordering::SeqCst)) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break true;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                Err(e) => return Err(format!("curl.exe: {e}")),
            }
        };
        unread = unread.or(feeder.take().and_then(failed));
        let stdout = String::from_utf8_lossy(&t_out.join().unwrap_or_default()).to_string();
        let stderr = t_err.join().unwrap_or_default();
        if let Some(e) = unread {
            return Err(e);
        }
        if cancelled {
            return Err("Cancelled".into());
        }
        let (answer, code) = stdout.rsplit_once('\n').unwrap_or(("", stdout.as_str()));
        let code: u16 = code.trim().parse().unwrap_or(0);
        if code == 0 {
            let why = util::last_lines(&stderr, 1);
            return Err(format!("Could not reach the share server. Check the internet connection and the address. ({})", if why.is_empty() { "no answer".into() } else { why }));
        }
        Ok(Answer { code, body: answer.to_string() })
    })();
    let _ = fs::remove_file(&hdr);
    let _ = fs::remove_file(&json_file);
    result
}

fn send_range(path: &Path, from: u64, len: u64, sink: Option<std::process::ChildStdin>) -> Result<(), String> {
    let prepare = |e: std::io::Error| format!("Could not prepare the upload: {e}");
    let mut file = fs::File::open(path).map_err(prepare)?;
    file.seek(SeekFrom::Start(from)).map_err(prepare)?;
    let Some(mut sink) = sink else { return Ok(()) };
    let mut buf = vec![0u8; 1 << 20];
    let mut left = len;
    while left > 0 {
        let want = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let n = match file.read(&mut buf[..want]) {
            Ok(0) => return Err("Could not prepare the upload: the video is shorter than expected".into()),
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(prepare(e)),
        };
        if sink.write_all(&buf[..n]).is_err() {
            return Ok(());
        }
        left -= n as u64;
    }
    Ok(())
}

fn codecs(ffmpeg: &Path, file: &Path) -> (String, String, String) {
    let Some(ffprobe) = library::ffprobe_for(ffmpeg) else { return Default::default() };
    let mut cmd = util::hidden_cmd(&ffprobe);
    cmd.args(["-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt", "-of", "default=nw=1"]).arg(library::long_path(file));
    let out = library::run_limited(&mut cmd, library::PROBE_TIMEOUT);
    let (mut v, mut pix, mut a) = (String::new(), String::new(), String::new());
    let mut kind = String::new();
    let mut name = String::new();
    let mut fmt = String::new();
    let mut flush = |kind: &str, name: &str, fmt: &str| {
        if kind == "video" && v.is_empty() {
            v = name.to_string();
            pix = fmt.to_string();
        } else if kind == "audio" && a.is_empty() {
            a = name.to_string();
        }
    };
    // `default=nw=1` prints each stream's keys in the order asked: codec_name, codec_type, pix_fmt.
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let Some((k, val)) = line.split_once('=') else { continue };
        match k {
            "codec_name" => {
                if !kind.is_empty() {
                    flush(&kind, &name, &fmt);
                }
                name = val.into();
                kind.clear();
                fmt.clear();
            }
            "codec_type" => kind = val.into(),
            "pix_fmt" => fmt = val.into(),
            _ => {}
        }
    }
    if !kind.is_empty() {
        flush(&kind, &name, &fmt);
    }
    (v, pix, a)
}

pub fn prepare_args(src: &Path, out: &Path, vcodec: &str, pix: &str, acodec: &str, fps: u32, beside_game: bool) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-y", "-i"].iter().map(|s| s.to_string()).collect();
    a.push(library::long_path(src).to_string_lossy().into_owned());
    a.extend(["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1"].iter().map(|s| s.to_string()));
    if vcodec == "h264" && (pix.is_empty() || pix == "yuv420p" || pix == "yuvj420p") {
        a.extend(["-c:v", "copy"].iter().map(|s| s.to_string()));
    } else {
        let vf = if fps > 60 { "scale='min(1920,iw)':-2,fps=60" } else { "scale='min(1920,iw)':-2" };
        a.extend(["-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p"].iter().map(|s| s.to_string()));
        a.extend(util::x264_threads(beside_game));
    }
    if acodec == "aac" {
        a.extend(["-c:a", "copy"].iter().map(|s| s.to_string()));
    } else {
        a.extend(["-c:a", "aac", "-b:a", "160k", "-ac", "2"].iter().map(|s| s.to_string()));
    }
    a.extend(["-movflags", "+faststart", "-f", "mp4"].iter().map(|s| s.to_string()));
    a.push(out.to_string_lossy().into_owned());
    a
}

fn run_ffmpeg(ffmpeg: &Path, args: &[String], cancel: &AtomicBool) -> Result<(), String> {
    let mut child = util::hidden_cmd_export(ffmpeg).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not run ffmpeg: {e}"))?;
    let mut se = child.stderr.take();
    let t_err = std::thread::spawn(move || { let mut b = Vec::new(); if let Some(s) = se.as_mut() { let _ = s.read_to_end(&mut b); } b });
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if cancel.load(Ordering::SeqCst) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Cancelled".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let err = t_err.join().unwrap_or_default();
    if !status.success() {
        return Err(format!("ffmpeg could not prepare the clip: {}", util::last_lines(&err, 2)));
    }
    Ok(())
}

fn make_poster(ffmpeg: &Path, video: &Path, at: f64, out: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let args: Vec<String> = vec![
        "-hide_banner".into(), "-loglevel".into(), "error".into(), "-y".into(),
        "-ss".into(), format!("{at:.2}"), "-i".into(), video.to_string_lossy().into_owned(),
        "-frames:v".into(), "1".into(),
        "-vf".into(), "scale='min(1280,iw)':-2".into(),
        "-q:v".into(), "3".into(), out.to_string_lossy().into_owned(),
    ];
    run_ffmpeg(ffmpeg, &args, cancel)
}

#[derive(Serialize)]
pub struct Started {
    pub url: String,
    pub copied: bool,
    pub job: Option<Job>,
}

#[cfg(not(windows))]
fn copy_text(text: &str) -> bool {
    crate::plat::set_clipboard(text).is_ok()
}

#[cfg(windows)]
fn copy_text(text: &str) -> bool {
    use clipboard_win::{formats, Clipboard, Setter};
    let Ok(_clip) = Clipboard::new_attempts(10) else { return false };
    formats::Unicode.write_clipboard(&text).is_ok()
}

pub fn enqueue(core: &Arc<Core>, clip_id: String) -> Result<Started, String> {
    let s = core.settings();
    let base = s.share.base()?;
    let meta = core.lib.lock().unwrap().get_saved(&clip_id)?;
    crate::library::refuse_gif(&meta)?;
    if let Some(old) = link_of(&clip_id, &base) {
        let copied = copy_text(&old.url);
        return Ok(Started { url: old.url, copied, job: None });
    }
    if !Path::new(&meta.path).is_file() {
        return Err("The clip's video file is missing".into());
    }
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    core.jobs.connect(core);
    let weak = Arc::downgrade(core);
    let settings = s.share.clone();
    let run: Runner = Box::new(move |cancel, progress| {
        let core = weak.upgrade().ok_or("Glint is closing")?;
        let link = upload(&ffmpeg, &meta, &settings, &base, core.game_running().is_some(), cancel, &mut |p| progress(p))?;
        change_links(|m| {
            m.insert(meta.id.clone(), link.clone());
        });
        let copied = settings.copy && copy_text(&link.url);
        core.emit("clip-shared", json!({ "clip": meta.id, "url": link.url, "copied": copied }));
        Ok(meta.id.clone())
    });
    let job = core.jobs.enqueue(&clip_id, &meta_title(core, &clip_id), "share", run)?;
    Ok(Started { url: String::new(), copied: false, job: Some(job) })
}

fn meta_title(core: &Arc<Core>, id: &str) -> String {
    core.lib.lock().unwrap().get(id).map(|m| m.title).unwrap_or_default()
}

fn upload(ffmpeg: &Path, meta: &ClipMeta, cfg: &ShareSettings, base: &str, beside_game: bool, cancel: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<Shared, String> {
    let started = Instant::now();
    let tmp = util::tmp_dir();
    let tag = format!("share-{}", util::new_id());
    let video = tmp.join(format!("{tag}.mp4"));
    let poster = tmp.join(format!("{tag}.jpg"));
    let result = (|| {
        let src = Path::new(&meta.path);
        let (v, pix, a) = codecs(ffmpeg, src);
        progress(1.0);
        run_ffmpeg(ffmpeg, &prepare_args(src, &video, &v, &pix, &a, meta.fps, beside_game), cancel)?;
        progress(12.0);
        let probe = library::probe(ffmpeg, &video, false).unwrap_or_default();
        let duration = if probe.duration > 0.0 { probe.duration } else { meta.duration };
        make_poster(ffmpeg, &video, library::thumb_at(duration), &poster, cancel)?;
        progress(15.0);
        let size = fs::metadata(&video).map(|m| m.len()).map_err(|e| e.to_string())?;
        let token = cfg.token.as_str();

        let info = json!({
            "title": meta.title, "uploader": cfg.name.trim(), "nameSecret": cfg.name_secret, "game": meta.game,
            "width": if probe.width > 0 { probe.width } else { meta.width },
            "height": if probe.height > 0 { probe.height } else { meta.height },
            "duration": (duration * 100.0).round() / 100.0, "size": size,
        });
        let ans = call("POST", &format!("{base}/api/uploads"), token, Body::Json(&info), CALL_TIMEOUT, Some(cancel))?;
        if ans.code != 200 {
            return Err(ans.why());
        }
        let j = ans.json();
        let id = j.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let upload_id = j.get("uploadId").and_then(Value::as_str).unwrap_or_default().to_string();
        if id.is_empty() || upload_id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err("The share server gave an answer Glint does not understand. Is the Worker up to date?".into());
        }
        let abort = || {
            let _ = call("DELETE", &format!("{base}/api/uploads/{id}?uploadId={}", enc(&upload_id)), token, Body::None, CALL_TIMEOUT, None);
        };

        let accepted = |ans: Result<Answer, String>| {
            let ans = ans.and_then(|a| if a.code == 200 { Ok(a) } else { Err(a.why()) });
            if ans.is_err() {
                abort();
            }
            ans
        };

        let pieces = size.div_ceil(PART_BYTES).max(1);
        let next = AtomicU64::new(1);
        let done = AtomicU64::new(0);
        let stop = AtomicBool::new(false);
        let etags: Mutex<Vec<(u64, String)>> = Mutex::new(Vec::new());
        let failed: Mutex<Option<String>> = Mutex::new(None);
        let send_piece = |n: u64| -> Result<String, String> {
            let from = (n - 1) * PART_BYTES;
            let len = PART_BYTES.min(size - from);
            let url = format!("{base}/api/uploads/{id}/parts/{n}?uploadId={}", enc(&upload_id));
            let mut ans = call("PUT", &url, token, Body::Range(&video, from, len), PART_TIMEOUT, Some(&stop));
            if ans.as_ref().is_err_and(|e| e != "Cancelled") && !stop.load(Ordering::SeqCst) {
                ans = call("PUT", &url, token, Body::Range(&video, from, len), PART_TIMEOUT, Some(&stop));
            }
            let ans = ans?;
            if ans.code != 200 {
                return Err(ans.why());
            }
            ans.json().get("etag").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "The share server did not confirm a piece of the upload".to_string())
        };
        let workers = pieces.min(PARALLEL_PARTS) as usize;
        std::thread::scope(|sc| {
            let handles: Vec<_> = (0..workers)
                .map(|_| {
                    sc.spawn(|| loop {
                        let n = next.fetch_add(1, Ordering::SeqCst);
                        if n > pieces || stop.load(Ordering::SeqCst) {
                            return;
                        }
                        match send_piece(n) {
                            Ok(etag) => {
                                etags.lock().unwrap_or_else(|e| e.into_inner()).push((n, etag));
                                done.fetch_add(1, Ordering::SeqCst);
                            }
                            Err(e) => {
                                let mut f = failed.lock().unwrap_or_else(|e| e.into_inner());
                                if f.is_none() {
                                    *f = Some(e);
                                }
                                stop.store(true, Ordering::SeqCst);
                                return;
                            }
                        }
                    })
                })
                .collect();
            let mut shown = 0;
            while !handles.iter().all(|h| h.is_finished()) {
                if cancel.load(Ordering::SeqCst) {
                    stop.store(true, Ordering::SeqCst);
                }
                let d = done.load(Ordering::SeqCst);
                if d != shown {
                    shown = d;
                    progress(15.0 + 80.0 * (d as f32 / pieces as f32));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        if cancel.load(Ordering::SeqCst) {
            abort();
            return Err("Cancelled".into());
        }
        if let Some(e) = failed.into_inner().unwrap_or_else(|e| e.into_inner()) {
            abort();
            return Err(e);
        }
        let mut etags = etags.into_inner().unwrap_or_else(|e| e.into_inner());
        etags.sort_by_key(|(n, _)| *n);
        if etags.len() as u64 != pieces {
            abort();
            return Err("The share server did not confirm a piece of the upload".into());
        }
        let parts: Vec<Value> = etags.into_iter().map(|(n, etag)| json!({ "partNumber": n, "etag": etag })).collect();
        progress(95.0);

        accepted(call("PUT", &format!("{base}/api/uploads/{id}/poster?uploadId={}", enc(&upload_id)), token, Body::File(&poster, "image/jpeg"), CALL_TIMEOUT, Some(cancel)))?;
        let ans = accepted(call("POST", &format!("{base}/api/uploads/{id}/complete?uploadId={}", enc(&upload_id)), token, Body::Json(&json!({ "parts": parts })), CALL_TIMEOUT, Some(cancel)))?;
        let url = ans.json().get("url").and_then(Value::as_str).unwrap_or_default().to_string();
        if !url.starts_with("http") {
            return Err("The share server did not send the link back".into());
        }
        progress(100.0);
        util::log(&format!("share: clip {} uploaded ({} bytes, {} pieces) in {:.1} s", meta.id, size, pieces, started.elapsed().as_secs_f32()));
        Ok(Shared { id, url, base: base.to_string(), created: util::unix_ms(), size })
    })();
    let _ = fs::remove_file(&video);
    let _ = fs::remove_file(&poster);
    result
}

fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

type St<'a> = tauri::State<'a, Arc<Core>>;

#[tauri::command(async)]
pub fn share_clip(core: St, id: String) -> Result<Started, String> {
    enqueue(core.inner(), id)
}

#[tauri::command(async)]
pub fn share_links(core: St) -> BTreeMap<String, String> {
    let Ok(base) = core.settings().share.base() else { return BTreeMap::new() };
    with_links(|m| m.iter().filter(|(_, s)| s.base == base).map(|(k, s)| (k.clone(), s.url.clone())).collect()).unwrap_or_default()
}

#[tauri::command(async)]
pub fn share_open(core: St, id: String) -> Result<(), String> {
    let base = core.settings().share.base()?;
    let link = link_of(&id, &base).ok_or("That clip has no share link")?;
    if !link.url.starts_with(&base) || !link.url.chars().all(|c| c.is_ascii_alphanumeric() || "/:.-_".contains(c)) {
        return Err("That share link looks wrong".into());
    }
    #[cfg(windows)]
    return util::hidden_cmd(Path::new("explorer.exe")).arg(&link.url).spawn().map(|_| ()).map_err(|e| e.to_string());
    #[cfg(not(windows))]
    return crate::plat::open(&link.url);
}

#[tauri::command(async)]
pub fn share_delete(core: St, id: String) -> Result<(), String> {
    let s = core.settings().share;
    let base = s.base()?;
    let Some(link) = link_of(&id, &base) else { return Ok(()) };
    let ans = call("DELETE", &format!("{base}/api/clips/{}", link.id), &s.token, Body::None, CALL_TIMEOUT, None)?;
    if ans.code != 200 && ans.code != 404 {
        return Err(ans.why());
    }
    change_links(|m| {
        m.remove(&id);
    });
    let gone = {
        let mut lib = core.lib.lock().unwrap();
        if lib.get(&id).is_some_and(|c| c.cloud_only) { let m = lib.remove(&id); lib.save(); m } else { None }
    };
    if let Some(m) = gone {
        if !m.thumb.is_empty() {
            let _ = fs::remove_file(&m.thumb);
        }
        core.emit("clips-changed", id);
    }
    Ok(())
}

pub fn name_ok(name: &str) -> bool {
    let n = name.trim().chars().count();
    (2..=16).contains(&n) && name.trim().chars().all(|c| c.is_alphanumeric() || " _.-".contains(c))
}

#[tauri::command(async)]
pub fn share_claim_name(core: St, name: String) -> Result<Value, String> {
    let s = core.settings().share;
    let base = s.base()?;
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if !name_ok(&name) {
        return Err("A publisher name is 2 to 16 characters: letters, numbers, spaces, dots, dashes or underscores.".into());
    }
    let secret = if s.name_secret.len() >= 32 { s.name_secret.clone() } else { crate::plugins::token() };
    let body = json!({ "name": name, "secret": secret, "release": s.name });
    let ans = call("POST", &format!("{base}/api/names"), &s.token, Body::Json(&body), CALL_TIMEOUT, None)?;
    if ans.code == 404 {
        return Err("Your share server is older than this Glint and cannot hold publisher names yet. Update the Worker (server/share), then try again.".into());
    }
    if ans.code != 200 {
        return Err(ans.why());
    }
    let name = ans.json().get("name").and_then(Value::as_str).unwrap_or(&name).to_string();
    Ok(json!({ "name": name, "secret": secret }))
}

fn head_len(url: &str) -> Result<(u16, u64), String> {
    let out = util::hidden_cmd(Path::new("curl.exe"))
        .args(["-sS", "-I", "--max-time", "30", "-A", "Glint"])
        .arg(url)
        .stdin(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not run curl.exe: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    let code = text.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|c| c.parse().ok()).unwrap_or(0);
    if code == 0 {
        return Err(format!("Could not reach the share server. ({})", util::last_lines(&out.stderr, 1)));
    }
    let len = text.lines().filter_map(|l| l.split_once(':')).find(|(k, _)| k.trim().eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.trim().parse().ok()).unwrap_or(0);
    Ok((code, len))
}

fn video_url(base: &str, link: &Shared) -> String {
    format!("{base}/v/{}.mp4", link.id)
}

#[tauri::command(async)]
pub fn share_offload(core: St, id: String) -> Result<ClipMeta, String> {
    let base = core.settings().share.base()?;
    let meta = core.lib.lock().unwrap().get_saved(&id)?;
    let link = link_of(&id, &base).ok_or("Upload the clip first: it has no share link")?;
    if meta.cloud_only {
        return Ok(meta);
    }
    if core.jobs.busy(&id) {
        return Err("That clip is being worked on. Try again when it is done.".into());
    }
    let (code, len) = head_len(&video_url(&base, &link))?;
    if code != 200 || len == 0 || len != link.size {
        return Err("The cloud copy could not be confirmed, so the clip stays on this PC.".into());
    }
    let _moving = library::moving()?;
    crate::longrec::let_go(&[&id]);
    let meta = core.lib.lock().unwrap().get_saved(&id)?;
    // The link is the only way back to the clip once its file is gone.
    if !change_links(|_| {}) {
        return Err("The share link could not be saved, so the clip stays on this PC. Is the disk full?".into());
    }
    let mark = |on: bool| core.lib.lock().unwrap().update(&id, |c| c.cloud_only = on);
    // Saved before the file goes: a clip without a file would leave the list.
    mark(true).ok_or("Clip not found")?;
    if !core.lib.lock().unwrap().save_now() {
        mark(false);
        return Err(library::NOT_SAVED.into());
    }
    if Path::new(&meta.path).exists() && !core.lib.lock().unwrap().shares_file(&id) {
        if let Err(e) = trash::delete(&meta.path) {
            mark(false);
            return Err(format!("Could not move the clip to the Recycle Bin: {e}"));
        }
    }
    let out = mark(true).ok_or("Clip not found")?;
    util::log(&format!("share: clip {id} deleted from this PC (cloud copy {len} bytes confirmed)"));
    core.emit("clips-changed", id);
    Ok(out)
}

#[tauri::command(async)]
pub fn share_redownload(core: St, id: String) -> Result<Job, String> {
    let core = core.inner();
    let s = core.settings();
    let base = s.share.base()?;
    let meta = core.lib.lock().unwrap().get_saved(&id)?;
    let link = link_of(&id, &base).ok_or("That clip has no share link")?;
    if !meta.cloud_only {
        return Err("That clip is already on this PC".into());
    }
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg");
    let clips_dir = PathBuf::from(&s.clips_dir);
    core.jobs.connect(core);
    let weak = Arc::downgrade(core);
    let title = meta.title.clone();
    let run: Runner = Box::new(move |cancel, progress| {
        let core = weak.upgrade().ok_or("Glint is closing")?;
        let tmp = util::tmp_dir().join(format!("share-dl-{}.mp4", util::new_id()));
        let res = (|| {
            let mut child = util::hidden_cmd(Path::new("curl.exe"))
                .current_dir(util::tmp_dir())
                .args(["-sS", "-f", "--max-time", "3600", "-A", "Glint", "-o"])
                .arg(library::file_name(&tmp))
                .arg(video_url(&base, &link))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("Could not run curl.exe: {e}"))?;
            let status = loop {
                match child.try_wait() {
                    Ok(Some(st)) => break st,
                    Ok(None) if cancel.load(Ordering::SeqCst) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err("Cancelled".to_string());
                    }
                    Ok(None) => {
                        let got = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
                        progress((got as f32 / link.size.max(1) as f32 * 100.0).min(99.0));
                        std::thread::sleep(Duration::from_millis(200));
                    }
                    Err(e) => return Err(e.to_string()),
                }
            };
            if !status.success() {
                let mut err = Vec::new();
                if let Some(mut s) = child.stderr.take() {
                    let _ = s.read_to_end(&mut err);
                }
                return Err(format!("The download failed. Was the clip deleted from the cloud? ({})", util::last_lines(&err, 1)));
            }
            let got = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
            if got == 0 || got != link.size {
                return Err("The download came back incomplete. Try again.".into());
            }
            let old = PathBuf::from(&meta.path);
            let dir = old.parent().map(Path::to_path_buf).filter(|d| fs::create_dir_all(d).is_ok()).unwrap_or_else(|| clips_dir.clone());
            let _ = fs::create_dir_all(&dir);
            let stem = old.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| util::sanitize_filename(&meta.title));
            let dest = crate::clip::reserve_path(&dir, &stem, "mp4");
            util::move_file(&tmp, &dest).and_then(|_| util::flush_file(&dest)).map_err(|e| {
                let _ = fs::remove_file(&dest);
                format!("Could not save the clip: {e}")
            })?;
            let probe = ffmpeg.as_ref().and_then(|f| library::probe(f, &dest, false));
            core.lib.lock().unwrap().update(&meta.id, |c| {
                c.cloud_only = false;
                c.path = dest.to_string_lossy().into_owned();
                c.size = got;
                if let Some(p) = &probe {
                    if p.width > 0 {
                        c.width = p.width;
                        c.height = p.height;
                    }
                    if p.fps > 0 {
                        c.fps = p.fps;
                    }
                    c.audio_tracks = p.audio_streams;
                }
            });
            Ok(())
        })();
        let _ = fs::remove_file(&tmp);
        res?;
        progress(100.0);
        core.emit("clips-changed", meta.id.clone());
        core.emit("clip-redownloaded", json!({ "clip": meta.id }));
        Ok(meta.id.clone())
    });
    core.jobs.enqueue(&id, &title, "share", run)
}

#[tauri::command(async)]
pub fn share_test(core: St) -> Result<Value, String> {
    let s = core.settings().share;
    let base = s.base()?;
    let ans = call("GET", &format!("{base}/api/usage"), &s.token, Body::None, CALL_TIMEOUT, None)?;
    if ans.code != 200 {
        return Err(ans.why());
    }
    Ok(ans.json())
}
