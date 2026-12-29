use crate::core::Core;
use crate::downloads::{self, BLUR_TAG, FFMPEG, FFMPEG_FILES, FFMPEG_TAG};
use crate::encerr::{Fetch, NvencFix};
use crate::settings::Settings;
use crate::{blur, util};
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

const BLUR_REPO: &str = "f0e/blur";
#[cfg(windows)]
const BLUR_ASSET: &str = downloads::BLUR.name;
#[cfg(not(windows))]
const BLUR_ASSET: &str = "blur-Linux-Release-x64.tar.gz";

pub const E_OFFLINE: &str = "GitHub could not be reached. Check your internet connection and try again.";
pub const E_DOWNLOAD: &str = "The download failed. Check your internet connection and try again.";
pub const E_CANCELLED: &str = "Cancelled.";
pub const E_UNPACK: &str = "The download could not be unpacked.";
pub const E_NO_RUN: &str = "The downloaded ffmpeg does not run on this PC.";
pub const E_PUT: &str = "Glint could not put the files in place. Close any program that is using ffmpeg and try again.";
pub const E_BUSY: &str = "Another install is already running.";
pub const E_NO_CURL: &str = "curl.exe or tar.exe is missing. They are part of Windows 10 version 1803 and newer.";
pub const E_NO_ASSET: &str = "The download was not found on GitHub.";
pub const E_BLUR: &str = "Blur's installer did not finish. Install it yourself from github.com/f0e/blur.";
pub const E_UNKNOWN: &str = "Nothing to install for that.";

pub const E_SYSTEM: &str = "Install ffmpeg with your system's package manager (Bazzite has it already; Fedora: sudo dnf install ffmpeg, Ubuntu: sudo apt install ffmpeg). Glint finds it by itself.";
const N_OLD: &str = "Older than ffmpeg 8, so Glint captures with Desktop Duplication. Reinstall to get a newer one.";
const N_NVENC: &str = "This ffmpeg needs a newer NVIDIA driver than this PC has, so Glint cannot record on the NVIDIA card. Install it again to get one that fits.";
const N_NO_AV1: &str = "This ffmpeg cannot read AV1 video (the NVIDIA app records AV1), so those clips get no thumbnail and may not export. Reinstall to get the full ffmpeg build.";
const N_NO_RUN: &str = "The file is there but does not run.";
const N_FFMPEG: &str = "Records the replay buffer and saves clips. Required.";
const N_FFPROBE: &str = "Reads clip lengths and sizes for the library.";
const N_BLUR: &str = if crate::store::ON { "Optional. Motion blur for clips." } else { "Optional. Motion blur for clips. Windows may ask for permission while it installs." };
#[cfg(windows)]
const N_WINDOWS: &str = "Only needed to install the parts above.";
#[cfg(not(windows))]
const N_WINDOWS: &str = "Comes with Linux (package curl). Used for downloads, updates and share links.";

#[derive(Serialize, Clone, Debug, Default)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub required: bool,
    pub state: String,
    pub path: String,
    pub version: String,
    pub note: String,
    pub installable: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Progress {
    pub id: String,
    pub phase: String,
    pub done: u64,
    pub total: u64,
    pub error: String,
}

static BUSY: Mutex<Option<String>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);

pub fn local_bin_dir() -> PathBuf {
    match std::env::var_os("GLINT_BIN_DIR") {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        #[cfg(windows)]
        _ => util::local_dir().join("bin"),
        #[cfg(not(windows))]
        _ => util::data_dir().join("bin"),
    }
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf))
}

fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".glint-write-{}", std::process::id()));
    let ok = fs::write(&probe, b"").is_ok();
    let _ = fs::remove_file(&probe);
    ok
}

pub fn ffmpeg_target() -> PathBuf {
    match exe_dir() {
        Some(d) if writable(&d) => d,
        _ => local_bin_dir(),
    }
}

#[cfg(not(windows))]
fn system_tool(name: &str) -> Option<PathBuf> {
    crate::plat::which(&[name])
}

#[cfg(windows)]
fn system_tool(name: &str) -> Option<PathBuf> {
    let sys = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into())).join("System32").join(format!("{name}.exe"));
    if sys.is_file() { Some(sys) } else { util::find_exe("", name) }
}

pub fn run_out(exe: &Path, args: &[&str], secs: u64) -> Option<String> {
    // Only a Windows program ("MZ"): starting any other file named .exe makes Windows show an
    // "Unsupported 16-Bit Application" box and blocks until someone closes it.
    #[cfg(windows)]
    {
        let mut head = [0u8; 2];
        if fs::File::open(exe).and_then(|mut f| f.read_exact(&mut head)).is_err() || &head != b"MZ" {
            return None;
        }
    }
    let mut child = util::hidden_cmd(exe).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    util::track_child(&child);
    let mut out = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out.read_to_end(&mut buf);
        buf
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if start.elapsed() < Duration::from_secs(secs) => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let buf = reader.join().unwrap_or_default();
    status.success().then(|| String::from_utf8_lossy(&buf).into_owned())
}

fn version_word(text: &str, after: &str) -> String {
    let line = text.lines().next().unwrap_or("");
    let mut words = line.split_whitespace();
    while let Some(w) = words.next() {
        if w.eq_ignore_ascii_case(after) {
            return words.next().unwrap_or("").to_string();
        }
    }
    String::new()
}

pub fn ffmpeg_item(path: Option<PathBuf>) -> Item {
    let mut it = Item { id: "ffmpeg".into(), name: "ffmpeg".into(), required: true, installable: cfg!(windows) && !crate::store::ON, note: N_FFMPEG.into(), ..Default::default() };
    let Some(p) = path else {
        it.state = "missing".into();
        return it;
    };
    it.path = p.to_string_lossy().into_owned();
    let Some(ver) = run_out(&p, &["-hide_banner", "-version"], 10) else {
        it.state = "missing".into();
        it.note = N_NO_RUN.into();
        return it;
    };
    it.version = version_word(&ver, "version");
    let wgc = cfg!(not(windows)) || run_out(&p, &["-hide_banner", "-filters"], 10).is_some_and(|f| f.contains(" gfxcapture "));
    // A software AV1 decoder that reads every AV1 (dav1d). libaom alone refuses the NVIDIA app's level 23.
    let av1 = cfg!(not(windows)) || run_out(&p, &["-hide_banner", "-decoders"], 10).is_some_and(|d| d.contains(" libdav1d "));
    if wgc && av1 {
        it.state = "ok".into();
    } else {
        it.state = "old".into();
        it.note = if wgc { N_NO_AV1.into() } else { N_OLD.into() };
    }
    it
}

pub fn ffprobe_item(path: Option<PathBuf>) -> Item {
    let mut it = Item { id: "ffprobe".into(), name: "ffprobe".into(), required: true, installable: cfg!(windows) && !crate::store::ON, note: N_FFPROBE.into(), ..Default::default() };
    let Some(p) = path else {
        it.state = "missing".into();
        return it;
    };
    it.path = p.to_string_lossy().into_owned();
    match run_out(&p, &["-hide_banner", "-version"], 10) {
        Some(v) => {
            it.state = "ok".into();
            it.version = version_word(&v, "version");
        }
        None => {
            it.state = "missing".into();
            it.note = N_NO_RUN.into();
        }
    }
    it
}

pub fn blur_item(path: Option<PathBuf>) -> Item {
    let mut it = Item { id: "blur".into(), name: "Blur".into(), required: false, installable: true, note: N_BLUR.into(), ..Default::default() };
    match path {
        Some(p) => {
            it.state = "ok".into();
            it.path = p.to_string_lossy().into_owned();
        }
        None => it.state = "missing".into(),
    }
    it
}

fn tool_item(id: &str, path: Option<PathBuf>, version_after: &str) -> Item {
    let mut it = Item { id: id.into(), name: if cfg!(windows) { format!("{id}.exe") } else { id.to_string() }, required: false, installable: false, note: N_WINDOWS.into(), ..Default::default() };
    match path.as_ref().and_then(|p| run_out(p, &["--version"], 10).map(|v| (p, v))) {
        Some((p, v)) => {
            it.state = "ok".into();
            it.path = p.to_string_lossy().into_owned();
            it.version = version_word(&v, version_after);
        }
        None => {
            it.state = "missing".into();
            it.path = path.map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        }
    }
    it
}

#[cfg(not(windows))]
pub fn check_with(find: &dyn Fn(&str) -> Option<PathBuf>, blur: Option<PathBuf>) -> Vec<Item> {
    let mut blur = blur_item(blur);
    blur.note = if crate::util::find_exe("", "vspipe").is_some() {
        "Optional. Motion blur for clips.".into()
    } else {
        blur_vs_note().into()
    };
    let mut items = vec![ffmpeg_item(find("ffmpeg")), ffprobe_item(find("ffprobe")), blur, tool_item("curl", system_tool("curl"), "curl")];
    let missing = crate::lincap::missing();
    let mut cap = Item { id: "capture".into(), name: "Screen and sound capture".into(), required: true, ..Default::default() };
    if missing.is_empty() {
        cap.state = "ok".into();
        cap.version = crate::lincap::kind().into();
        cap.note = if crate::lincap::kind() == "portal" { "The desktop shares the screen through PipeWire; GStreamer reads it." } else { "The screen is read from the X server." }.into();
    } else {
        cap.state = "missing".into();
        cap.note = format!("Missing: {}. Install it with your system's package manager.", missing.join("; "));
    }
    items.push(cap);
    if crate::lincap::kind() == "portal" {
        items.push(gsr_item());
    }
    items
}

#[cfg(not(windows))]
fn gsr_item() -> Item {
    let mut it = Item { id: "gsr".into(), name: "GPU Screen Recorder".into(), required: false, installable: crate::plat::which(&["flatpak"]).is_some(), ..Default::default() };
    match crate::lincap::gsr() {
        Some(p) => {
            it.state = "ok".into();
            it.path = p.join(" ");
            it.note = N_GSR.into();
        }
        None => {
            it.state = "missing".into();
            it.note = N_GSR_MISSING.into();
        }
    }
    it
}

#[cfg(not(windows))]
const N_GSR: &str = "Records games at their full frame rate. Glint uses it by itself when Capture method is Auto.";
#[cfg(not(windows))]
const N_GSR_MISSING: &str = "Optional, recommended for games: records them at their full frame rate, the way OBS does on Wayland. Install adds it from Flathub.";

#[cfg(not(windows))]
fn install_gsr(progress: &mut dyn FnMut(&str, u64, u64)) -> Result<(), String> {
    const APP: &str = "com.dec05eba.gpu_screen_recorder";
    const REPO: &str = "https://dl.flathub.org/repo/flathub.flatpakrepo";
    let flatpak = crate::plat::which(&["flatpak"]).ok_or("Flatpak is not installed.")?;
    progress("download", 0, 0);
    let run = |args: &[&str]| -> Result<String, String> {
        let out = util::hidden_cmd(&flatpak).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).output().map_err(|e| format!("Could not run flatpak: {e}"))?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).lines().filter(|l| !l.trim().is_empty()).last().unwrap_or("").trim().to_string())
        }
    };
    let remotes = run(&["remotes", "--columns=name,url,options"]).unwrap_or_default();
    let flathub = |scope: &str| -> Vec<String> {
        remotes.lines().filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            let (name, url, opts) = (f.first()?.trim(), f.get(1)?.trim(), f.get(2).map_or("", |o| o.trim()));
            (url.contains("flathub.org") && opts.contains(scope) && !opts.contains("disabled")).then(|| name.to_string())
        }).collect()
    };
    let mut errors = Vec::new();
    let mut tries: Vec<(&str, String)> = flathub("system").into_iter().map(|n| ("--system", n)).collect();
    tries.extend(flathub("user").into_iter().map(|n| ("--user", n)));
    for (scope, remote) in &tries {
        match run(&["install", scope, "--noninteractive", "-y", remote, APP]) {
            Ok(_) => {
                util::log(&format!("deps: GPU Screen Recorder installed from {remote} ({scope})"));
                errors.clear();
                break;
            }
            Err(e) => errors.push(format!("{remote} ({}): {e}", &scope[2..])),
        }
    }
    crate::lincap::gsr_forget();
    if crate::lincap::gsr().is_none() {
        let added = run(&["remote-add", "--user", "--if-not-exists", "glint-flathub", REPO]);
        match added.and_then(|_| run(&["install", "--user", "--noninteractive", "-y", "glint-flathub", APP])) {
            Ok(_) => util::log("deps: GPU Screen Recorder installed from Flathub for this user"),
            Err(e) => errors.push(format!("Flathub for this user: {e}")),
        }
        crate::lincap::gsr_forget();
    }
    if crate::lincap::gsr().is_some() {
        return Ok(());
    }
    util::log(&format!("deps: GPU Screen Recorder install failed: {}", errors.join("; ")));
    Err(format!("Flatpak could not install GPU Screen Recorder ({}). In a terminal: flatpak install flathub {APP}", errors.last().map_or("no Flathub found", |e| e.as_str())))
}

#[cfg(windows)]
pub fn check_with(find: &dyn Fn(&str) -> Option<PathBuf>, blur: Option<PathBuf>) -> Vec<Item> {
    vec![
        ffmpeg_item(find("ffmpeg")),
        ffprobe_item(find("ffprobe")),
        blur_item(blur),
        tool_item("curl", system_tool("curl"), "curl"),
        tool_item("tar", system_tool("tar"), "bsdtar"),
    ]
}

pub fn check(s: &Settings) -> Vec<Item> {
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg");
    let ffprobe = ffprobe_path(ffmpeg.as_deref());
    let mut items = check_with(&|name| if name == "ffmpeg" { ffmpeg.clone() } else { ffprobe.clone() }, blur::find(s));
    if let Some(it) = items.iter_mut().find(|i| i.id == "ffmpeg" && i.state == "ok" && i.installable) {
        if ffmpeg.is_some_and(|f| MISFIT.lock().unwrap().as_ref() == Some(&util::exe_key(&f))) {
            it.state = "misfit".into();
            it.note = N_NVENC.into();
        }
    }
    items
}

pub fn ffprobe_path(ffmpeg: Option<&Path>) -> Option<PathBuf> {
    match ffmpeg {
        Some(f) => crate::library::ffprobe_for(f),
        None => util::find_exe("", "ffprobe"),
    }
}

fn curl() -> std::process::Command {
    let exe = system_tool("curl").unwrap_or_else(|| PathBuf::from("curl.exe"));
    let mut c = util::hidden_cmd(&exe);
    c.args(["-sS", "-L", "--fail", "--retry", "2", "--connect-timeout", "20", "-H", "User-Agent: Glint"]);
    c.stdin(Stdio::null());
    c
}

fn api(path: &str) -> Result<serde_json::Value, String> {
    let out = curl()
        .args(["--max-time", "30", "-H", "Accept: application/vnd.github+json"])
        .arg(format!("https://api.github.com/repos/{path}"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| {
            util::log(&format!("deps: curl.exe did not start: {e}"));
            E_NO_CURL.to_string()
        })?;
    if !out.status.success() {
        util::log(&format!("deps: GitHub {path}: {}", util::last_lines(&out.stderr, 1)));
        return Err(E_OFFLINE.into());
    }
    serde_json::from_slice(&out.stdout).map_err(|_| E_OFFLINE.to_string())
}

pub struct Asset {
    pub name: String,
    pub url: String,
    pub size: u64,
    /// GitHub's SHA-256 of the file; empty for a release from before GitHub listed them.
    pub sha256: String,
}

fn asset(release: &serde_json::Value, want: impl Fn(&str) -> bool) -> Option<Asset> {
    release["assets"].as_array()?.iter().find_map(|a| {
        let name = a["name"].as_str()?;
        let url = a["browser_download_url"].as_str()?;
        let sha256 = a["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).unwrap_or("").to_lowercase();
        want(name).then(|| Asset { name: name.to_string(), url: url.to_string(), size: a["size"].as_u64().unwrap_or(0), sha256 })
    })
}

fn verify(a: &Asset, file: &Path) -> Result<(), String> {
    if a.sha256.is_empty() {
        util::log(&format!("deps: GitHub lists no checksum for {} (got {}, {} bytes)", a.name, crate::update::sha256(file).unwrap_or_default(), fs::metadata(file).map(|m| m.len()).unwrap_or(0)));
        if crate::store::ON {
            let _ = fs::remove_file(file);
            return Err(E_DOWNLOAD.into());
        }
        return Ok(());
    }
    let got = crate::update::sha256(file).unwrap_or_default();
    if got == a.sha256 {
        return Ok(());
    }
    util::log(&format!("deps: {} does not match its checksum (got {got})", a.name));
    let _ = fs::remove_file(file);
    Err(E_DOWNLOAD.into())
}

pub fn ffmpeg_asset() -> Asset {
    Asset { name: FFMPEG.name.into(), url: FFMPEG.url.into(), size: FFMPEG.size, sha256: FFMPEG.sha256.into() }
}

pub fn blur_asset() -> Result<Asset, String> {
    let release = api(&format!("{BLUR_REPO}/releases/tags/{BLUR_TAG}"))?;
    #[allow(unused_mut)]
    let mut file = asset(&release, |n| n == BLUR_ASSET).ok_or_else(|| E_NO_ASSET.to_string())?;
    #[cfg(windows)]
    {
        file.sha256 = downloads::BLUR.sha256.into();
    }
    Ok(file)
}

fn kill(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

pub fn download(url: &str, to: &Path, total: u64, cancel: &AtomicBool, progress: &mut dyn FnMut(u64, u64)) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err(E_DOWNLOAD.into());
    }
    let done = downloads::fetch(&curl, url, to, total, &|| cancel.load(Ordering::Relaxed), &mut |got| progress(got, total.max(got)));
    done.map_err(|why| match why {
        downloads::Why::Cancelled => E_CANCELLED.to_string(),
        downloads::Why::NoCurl(e) => {
            util::log(&format!("deps: curl.exe did not start: {e}"));
            E_NO_CURL.to_string()
        }
        downloads::Why::Failed(e) => {
            util::log(&format!("deps: download {url} failed ({} of {total} bytes): {e}", fs::metadata(to).map(|m| m.len()).unwrap_or(0)));
            E_DOWNLOAD.to_string()
        }
    })
}

fn unzip(zip: &Path, into: &Path, only: &[&str]) -> bool {
    let _ = fs::create_dir_all(into);
    let Some(tar) = system_tool("tar") else { return false };
    util::hidden_cmd(&tar).arg("-xf").arg(zip).arg("-C").arg(into).args(only).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
}

fn side_name(dst: &Path, what: &str, id: &str) -> PathBuf {
    PathBuf::from(format!("{}.{what}.{id}", dst.display()))
}

pub fn clean_asides(dir: &Path) -> usize {
    let mut left = 0;
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name();
        let ours = FFMPEG_FILES.iter().any(|f| downloads::is_aside(&name.to_string_lossy(), f));
        if ours && e.path().is_file() && fs::remove_file(e.path()).is_err() {
            left += 1;
        }
    }
    left
}

pub fn clean_up_at_start() {
    for dir in exe_dir().into_iter().chain([local_bin_dir()]) {
        clean_asides(&dir);
    }
}

/// Put every `(src, dst)` in place, all or nothing. A file in use cannot be overwritten on Windows
/// but can be renamed.
pub fn put_all(pairs: &[(PathBuf, PathBuf)]) -> Result<(), String> {
    put_all_with(pairs, &util::new_id(), &|a, b| fs::rename(a, b))
}

fn put_all_with(pairs: &[(PathBuf, PathBuf)], id: &str, rename: &dyn Fn(&Path, &Path) -> std::io::Result<()>) -> Result<(), String> {
    let mut staged: Vec<PathBuf> = Vec::new();
    let drop_staged = |staged: &[PathBuf]| {
        for s in staged {
            let _ = fs::remove_file(s);
        }
    };
    for (src, dst) in pairs {
        let tmp = side_name(dst, "new", id);
        let copied = fs::copy(src, &tmp).and_then(|_| fs::File::options().write(true).open(&tmp)?.set_modified(std::time::SystemTime::now()));
        if let Err(e) = copied {
            let _ = fs::remove_file(&tmp);
            drop_staged(&staged);
            return Err(format!("Could not write {}: {e}", tmp.display()));
        }
        staged.push(tmp);
    }
    let mut swapped: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let undo = |swapped: &[(PathBuf, Option<PathBuf>)]| {
        for (dst, aside) in swapped.iter().rev() {
            let _ = fs::remove_file(dst);
            if let Some(a) = aside {
                if let Err(e) = rename(a, dst) {
                    util::log(&format!("deps: could not restore {}: {e}", dst.display()));
                }
            }
        }
    };
    for ((_, dst), tmp) in pairs.iter().zip(&staged) {
        let aside = if dst.exists() {
            let a = side_name(dst, "old", id);
            if let Err(e) = rename(dst, &a) {
                undo(&swapped);
                drop_staged(&staged);
                return Err(format!("Could not replace {}: {e}", dst.display()));
            }
            Some(a)
        } else {
            None
        };
        if let Err(e) = rename(tmp, dst) {
            if let Some(a) = &aside {
                let _ = rename(a, dst);
            }
            undo(&swapped);
            drop_staged(&staged);
            return Err(format!("Could not put {} in place: {e}", dst.display()));
        }
        swapped.push((dst.clone(), aside));
    }
    for (_, aside) in &swapped {
        if let Some(a) = aside {
            let _ = fs::remove_file(a);
        }
    }
    Ok(())
}

type Files = Vec<(PathBuf, &'static str)>;

fn fetch_ffmpeg(work: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(&str, u64, u64)) -> Result<Files, String> {
    fs::create_dir_all(work).map_err(|_| E_PUT.to_string())?;
    let file = ffmpeg_asset();
    let size = file.size;
    util::log(&format!("deps: downloading {} ({size} bytes)", file.name));
    let zip = work.join(&file.name);
    download(&file.url, &zip, size, cancel, &mut |d, t| progress("download", d, t))?;
    verify(&file, &zip)?;
    if cancel.load(Ordering::Relaxed) {
        return Err(E_CANCELLED.into());
    }
    progress("unpack", size, size);
    let unpacked = work.join("unpacked");
    let wanted = FFMPEG_FILES.map(|f| format!("*/bin/{f}"));
    if !unzip(&zip, &unpacked, &wanted.each_ref().map(String::as_str)) {
        unzip(&zip, &unpacked, &[]);
    }
    let _ = fs::remove_file(&zip);
    let mut found = Files::new();
    for name in FFMPEG_FILES {
        found.push((downloads::find(&unpacked, name, 4).ok_or_else(|| E_UNPACK.to_string())?, name));
    }
    if found.iter().any(|(p, name)| name.ends_with(".exe") && run_out(p, &["-hide_banner", "-version"], 20).is_none()) {
        return Err(E_NO_RUN.into());
    }
    Ok(found)
}

fn put_ffmpeg(files: &Files, dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|_| E_PUT.to_string())?;
    clean_asides(dir);
    let pairs: Vec<(PathBuf, PathBuf)> = files.iter().map(|(src, name)| (src.clone(), dir.join(name))).collect();
    put_all(&pairs).map_err(|e| {
        util::log(&format!("deps: {e}"));
        E_PUT.to_string()
    })?;
    util::log(&format!("deps: ffmpeg and ffprobe {FFMPEG_TAG} installed into {}", dir.display()));
    Ok(())
}

pub fn install_ffmpeg_into(dir: &Path, work: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(&str, u64, u64)) -> Result<(), String> {
    let files = fetch_ffmpeg(work, cancel, progress)?;
    progress("install", FFMPEG.size, FFMPEG.size);
    put_ffmpeg(&files, dir)
}

#[cfg(not(windows))]
pub fn blur_vs_note() -> &'static str {
    "Blur needs VapourSynth, which is not installed. On Bazzite open a terminal and run: brew install vapoursynth vapoursynth-bestsource vapoursynth-mvtools, then vapoursynth config (if vspipe says the Python path could not be determined, run it again from /var/home). Elsewhere install vapoursynth from your package manager. Blur also needs SVPflow's plugins from SVP."
}

#[cfg(not(windows))]
fn install_blur(work: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(&str, u64, u64)) -> Result<(), String> {
    fs::create_dir_all(work).map_err(|_| E_PUT.to_string())?;
    let file = blur_asset()?;
    let size = file.size;
    let tgz = work.join(&file.name);
    download(&file.url, &tgz, size, cancel, &mut |d, t| progress("download", d, t))?;
    verify(&file, &tgz)?;
    progress("install", size, size);
    let dir = util::data_dir().join("blur");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|_| E_PUT.to_string())?;
    let ok = util::hidden_cmd(Path::new("tar")).arg("-xzf").arg(&tgz).arg("-C").arg(&dir).status().map(|s| s.success()).unwrap_or(false);
    if ok && crate::blur::bundled().is_some() {
        util::log(&format!("deps: Blur unpacked into {}", dir.display()));
        Ok(())
    } else {
        util::log("deps: Blur's download could not be unpacked");
        Err(E_BLUR.into())
    }
}

/// Windows may show a permission prompt: only ever run this from a click.
#[cfg(windows)]
fn install_blur(work: &Path, cancel: &AtomicBool, progress: &mut dyn FnMut(&str, u64, u64)) -> Result<(), String> {
    fs::create_dir_all(work).map_err(|_| E_PUT.to_string())?;
    let file = blur_asset()?;
    let size = file.size;
    let exe = work.join(&file.name);
    download(&file.url, &exe, size, cancel, &mut |d, t| progress("download", d, t))?;
    verify(&file, &exe)?;
    progress("install", size, size);
    let dir = util::local_dir().join("blur");
    #[cfg(feature = "store")]
    let _before = crate::store::BlurTraces::keep(work);
    let mut child = util::hidden_cmd(&exe)
        .args(["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CURRENTUSER"])
        .arg(format!("/DIR={}", dir.display()))
        .spawn()
        .map_err(|e| {
            util::log(&format!("deps: Blur's installer did not start: {e}"));
            E_BLUR.to_string()
        })?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < Duration::from_secs(900) => std::thread::sleep(Duration::from_millis(300)),
            _ => {
                kill(&mut child);
                return Err(E_BLUR.into());
            }
        }
    }
    if dir.join("blur-cli.exe").is_file() { Ok(()) } else { Err(E_BLUR.into()) }
}

pub fn install(id: &str, progress: &mut dyn FnMut(&str, u64, u64)) -> Result<(), String> {
    if crate::store::ON && matches!(id, "ffmpeg" | "ffprobe") {
        return Err(crate::store::NOT_HERE.into());
    }
    alone(id, |work| match id {
        "blur" => install_blur(work, &CANCEL, progress),
        #[cfg(not(windows))]
        "gsr" => install_gsr(progress),
        _ if cfg!(not(windows)) => Err(E_SYSTEM.into()),
        "ffmpeg" | "ffprobe" => install_ffmpeg_into(&ffmpeg_target(), work, &CANCEL, progress),
        _ => Err(E_UNKNOWN.into()),
    })
}

fn alone(id: &str, run: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    {
        let mut busy = BUSY.lock().unwrap();
        if busy.is_some() {
            return Err(E_BUSY.into());
        }
        *busy = Some(id.to_string());
    }
    CANCEL.store(false, Ordering::SeqCst);
    let work = util::tmp_dir().join(format!("deps-{}", util::new_id()));
    let result = run(&work);
    let _ = fs::remove_dir_all(&work);
    *BUSY.lock().unwrap() = None;
    if let Err(e) = &result {
        util::log(&format!("deps: install {id}: {e}"));
    }
    result
}

pub fn cancel() -> bool {
    CANCEL.store(true, Ordering::SeqCst);
    BUSY.lock().unwrap().is_some()
}

pub fn installing() -> String {
    BUSY.lock().unwrap().clone().unwrap_or_default()
}

fn has_gfxcapture(ffmpeg: &Path) -> bool {
    run_out(ffmpeg, &["-hide_banner", "-filters"], 10).is_some_and(|f| f.contains(" gfxcapture "))
}

pub fn restart_needed(wanted: &str, old_wgc: Option<bool>, running_method: &str, new_wgc: bool, build: u32, failing: bool) -> bool {
    use crate::polish::pick_method;
    if failing {
        return true;
    }
    let new = pick_method(wanted, new_wgc, build);
    match old_wgc {
        Some(old) => pick_method(wanted, old, build) != new,
        None => running_method != new,
    }
}

pub fn use_new_ffmpeg(core: &Core, old_wgc: Option<bool>) {
    util::forget_exes();
    *MISFIT.lock().unwrap() = None;
    let mut s = core.settings();
    let mine = ffmpeg_target().join("ffmpeg.exe");
    if mine.is_file() && util::find_exe(&s.ffmpeg_path, "ffmpeg").as_deref() != Some(mine.as_path()) {
        s.ffmpeg_path = if util::find_exe("", "ffmpeg").as_deref() == Some(mine.as_path()) { String::new() } else { mine.to_string_lossy().into_owned() };
        util::log(&format!("deps: ffmpeg path set to {:?}", s.ffmpeg_path));
        core.apply_settings(s);
        core.emit("settings-changed", ());
    }
    let s = core.settings();
    let st = core.rec.stats();
    if let Some(ffmpeg) = util::find_exe(&s.ffmpeg_path, "ffmpeg") {
        crate::recorder::ffmpeg_changed(&ffmpeg, &s.encoder, &core.rec.encoders());
    }
    if core.rec.is_running() {
        let cfgs = crate::core::capture_cfgs(&s);
        if core.rec.current_cfgs() != cfgs {
            core.rec.start(cfgs);
        } else {
            let new_wgc = util::find_exe(&s.ffmpeg_path, "ffmpeg").is_some_and(|p| has_gfxcapture(&p));
            if restart_needed(&s.method, old_wgc, &st.status.method, new_wgc, crate::win::windows_build(), !st.status.error.is_empty()) {
                core.rec.stop();
                core.start_recording();
            }
        }
    }
    core.emit("status-changed", ());
}

pub fn install_for_ui(core: &Core, id: &str) -> Result<Vec<Item>, String> {
    let emit = |p: Progress| core.emit("deps-progress", p);
    let mut last = Instant::now() - Duration::from_secs(1);
    let mut on = |phase: &str, done: u64, total: u64| {
        if phase != "download" || last.elapsed() >= Duration::from_millis(120) || (total > 0 && done >= total) {
            last = Instant::now();
            emit(Progress { id: id.into(), phase: phase.into(), done, total, error: String::new() });
        }
    };
    let is_ffmpeg = id == "ffmpeg" || id == "ffprobe";
    let old_wgc = if is_ffmpeg { util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").map(|p| has_gfxcapture(&p)) } else { None };
    let result = install(id, &mut on);
    util::forget_exes();
    match &result {
        Ok(()) => {
            if is_ffmpeg {
                use_new_ffmpeg(core, old_wgc);
            }
            #[cfg(not(windows))]
            if id == "gsr" && core.rec.is_running() && crate::lincap::resolve_method(&core.settings().method).starts_with("gsr") {
                core.rec.stop();
                core.start_recording();
            }
            emit(Progress { id: id.into(), phase: "done".into(), ..Default::default() });
        }
        Err(e) => emit(Progress { id: id.into(), phase: "error".into(), error: e.clone(), ..Default::default() }),
    }
    result.map(|_| check(&core.settings()))
}

static CORE: OnceLock<Weak<Core>> = OnceLock::new();
static MISFIT: Mutex<Option<String>> = Mutex::new(None);
static REPLACING: AtomicBool = AtomicBool::new(false);
const TRIES: u32 = 3;

pub fn know(core: &Arc<Core>) {
    let _ = CORE.set(Arc::downgrade(core));
}

fn installed_by_glint(ffmpeg: &Path, version: &str, folders: &[PathBuf]) -> bool {
    version.ends_with("_build-www.gyan.dev") && folders.iter().any(|d| ffmpeg == d.join("ffmpeg.exe"))
}

fn how_to_fetch(installable: bool, by_glint: bool, updates_itself: bool, tries: u32) -> Fetch {
    match installable {
        false => Fetch::Never,
        true if by_glint && updates_itself && tries < TRIES => Fetch::ByItself,
        true => Fetch::ByHand,
    }
}

fn tries_file() -> PathBuf {
    local_bin_dir().join("ffmpeg-tries.txt")
}

fn tries() -> u32 {
    let text = fs::read_to_string(tries_file()).unwrap_or_default();
    text.trim().strip_prefix(FFMPEG_TAG).and_then(|n| n.trim().parse().ok()).unwrap_or(0)
}

fn keep_tries(n: u32) {
    let _ = fs::create_dir_all(local_bin_dir());
    let _ = util::write_atomic(&tries_file(), format!("{FFMPEG_TAG} {n}"));
}

pub fn nvenc_refused(ffmpeg: &Path, text: &str) -> Fetch {
    let installable = cfg!(windows) && !crate::store::ON;
    if crate::encerr::nvenc_fix(text, Fetch::ByHand) != NvencFix::OurFfmpeg {
        return how_to_fetch(installable, false, false, 0);
    }
    if installable {
        *MISFIT.lock().unwrap() = Some(util::exe_key(ffmpeg));
    }
    let core = CORE.get().and_then(Weak::upgrade);
    let folders: Vec<PathBuf> = exe_dir().into_iter().chain([local_bin_dir()]).collect();
    let version = run_out(ffmpeg, &["-hide_banner", "-version"], 10).map(|v| version_word(&v, "version")).unwrap_or_default();
    let by_glint = core.is_some() && installed_by_glint(ffmpeg, &version, &folders);
    let fetch = how_to_fetch(installable, by_glint, core.as_ref().is_some_and(|c| c.settings().update_auto), tries());
    if let (Fetch::ByItself, Some(core)) = (fetch, core) {
        if !REPLACING.swap(true, Ordering::SeqCst) {
            util::log(&format!("deps: ffmpeg {version} asks for a newer NVIDIA driver than this PC has; {FFMPEG_TAG} fits and takes its place as soon as nothing is running"));
            let ffmpeg = ffmpeg.to_path_buf();
            let _ = std::thread::Builder::new().name("ffmpeg-fit".into()).spawn(move || replace_ffmpeg(&core, &ffmpeg));
        }
    }
    fetch
}

fn in_the_way(core: &Core, download: bool) -> Option<String> {
    let u = crate::quit::under_way(core);
    if u.stream || u.recording {
        return Some("a stream or recording is running".into());
    }
    if download && !installing().is_empty() {
        return Some("another install is running".into());
    }
    crate::update::auto_blocker(&crate::update::AutoState {
        enabled: true,
        available: true,
        window_open: false,
        game: core.game_running().filter(|_| download),
        connected: download && crate::music::keep_open(),
        jobs: u.renders,
        working: crate::update::working_now(),
    })
}

fn wait_for_calm(core: &Core, download: bool, cancel: &AtomicBool) -> Result<(), String> {
    let mut said = String::new();
    loop {
        if cancel.load(Ordering::Relaxed) || crate::session::ending() {
            return Err(E_CANCELLED.into());
        }
        let Some(why) = in_the_way(core, download) else { return Ok(()) };
        if why != said {
            util::log(&format!("deps: ffmpeg {FFMPEG_TAG} waits: {why}"));
            said = why;
        }
        std::thread::sleep(Duration::from_secs(20));
    }
}

fn tries_after(before: u32, got: u64, error: &str) -> u32 {
    match error {
        E_DOWNLOAD if got == 0 => before,
        E_DOWNLOAD if got < FFMPEG.size => before + 1,
        _ => TRIES,
    }
}

fn still_in_use(custom: &str, ffmpeg: &Path, key: &str) -> bool {
    util::forget_exes();
    util::find_exe(custom, "ffmpeg").as_deref() == Some(ffmpeg) && util::exe_key(ffmpeg) == key
}

fn replace_ffmpeg(core: &Arc<Core>, old: &Path) {
    std::thread::sleep(Duration::from_secs(60));
    let _ = wait_for_calm(core, true, &AtomicBool::new(false));
    let key = util::exe_key(old);
    if MISFIT.lock().unwrap().as_ref() != Some(&key) || !still_in_use(&core.settings().ffmpeg_path, old, &key) || crate::session::ending() {
        return;
    }
    if !core.settings().update_auto {
        return crate::recorder::note_by_hand();
    }
    let old_wgc = has_gfxcapture(old);
    let before = tries();
    let mut got = 0;
    let mut last = Instant::now();
    let mut put = false;
    let result = alone("ffmpeg", |work| {
        let files = fetch_ffmpeg(work, &CANCEL, &mut |phase, done, total| {
            if got == 0 && done > 0 {
                keep_tries(before + 1);
            }
            got = got.max(done);
            if phase != "download" || last.elapsed() >= Duration::from_millis(500) {
                last = Instant::now();
                core.emit("deps-progress", Progress { id: "ffmpeg".into(), phase: phase.into(), done, total, error: String::new() });
            }
        })?;
        let tell = |phase: &str| core.emit("deps-progress", Progress { id: "ffmpeg".into(), phase: phase.into(), done: FFMPEG.size, total: FFMPEG.size, error: String::new() });
        tell("download");
        wait_for_calm(core, false, &CANCEL)?;
        if still_in_use(&core.settings().ffmpeg_path, old, &key) {
            tell("install");
            put_ffmpeg(&files, &ffmpeg_target())?;
            put = true;
        }
        Ok(())
    });
    if crate::session::ending() {
        return;
    }
    match &result {
        Ok(()) => {
            let _ = fs::remove_file(tries_file());
            if put {
                use_new_ffmpeg(core, Some(old_wgc));
            }
        }
        Err(e) if e == E_BUSY => {}
        Err(e) => {
            keep_tries(tries_after(before, got, e));
            crate::recorder::note_by_hand();
        }
    }
    let (phase, error) = match result {
        Ok(()) => ("done", String::new()),
        Err(e) => ("error", e),
    };
    core.emit("deps-progress", Progress { id: "ffmpeg".into(), phase: phase.into(), error, ..Default::default() });
}

fn err_is(r: &Result<(), String>, e: &str) -> bool {
    r.as_ref().err().map(String::as_str) == Some(e)
}

pub fn fake_ffmpeg() -> bool {
    let me = std::env::current_exe().ok().and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_lowercase()));
    let kind = std::env::var("GLINT_FAKE_FFMPEG").unwrap_or_default();
    if me.as_deref() != Some("ffmpeg") || !(kind == "1" || kind == "2") {
        return false;
    }
    let nine = kind == "2";
    use std::io::Write;
    let args: Vec<String> = std::env::args().collect();
    let mut out = std::io::stdout();
    if args.iter().any(|a| a == "-version") {
        let v = if nine { "9.0.2-essentials-fake" } else { "6.1-fake" };
        let _ = writeln!(out, "ffmpeg version {v} Copyright (c) 2000-2026 the FFmpeg developers");
    } else if args.iter().any(|a| a == "-filters") {
        let _ = writeln!(out, "Filters:\n ... ddagrab           |->V       Grab Windows Desktop images using Desktop Duplication API\n ... scale             V->V       Scale the input video size");
        if nine {
            let _ = writeln!(out, " ... gfxcapture        |->V       Capture with Windows Graphics Capture");
        }
    } else if args.iter().any(|a| a == "-decoders") {
        let _ = writeln!(out, "Decoders:\n V....D h264                 H.264 / AVC\n V....D libaom-av1           libaom AV1 (codec av1)\n V....D av1                  Alliance for Open Media AV1");
    }
    let _ = out.flush();
    if args.iter().any(|a| a == "--deps-test-hold") {
        std::thread::sleep(Duration::from_secs(120));
    }
    true
}

pub fn self_test(report_path: &str) {
    let mut lines: Vec<String> = Vec::new();
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        let _ = fs::write(report_path, "FAIL GLINT_DATA_DIR is not set\n");
        return;
    }
    let check = |lines: &mut Vec<String>, name: &str, ok: bool| lines.push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));
    let root = util::tmp_dir().join(format!("deps-test-{}", util::new_id()));
    let _ = fs::create_dir_all(&root);
    let in_dir = |dir: PathBuf| move |name: &str| Some(dir.join(format!("{name}.exe"))).filter(|p| p.is_file());

    let empty = root.join("empty");
    let _ = fs::create_dir_all(&empty);
    let items = check_with(&in_dir(empty.clone()), None);
    let state = |items: &[Item], id: &str| items.iter().find(|i| i.id == id).map(|i| i.state.clone()).unwrap_or_default();
    check(&mut lines, "empty folder: ffmpeg missing", state(&items, "ffmpeg") == "missing");
    check(&mut lines, "empty folder: ffprobe missing", state(&items, "ffprobe") == "missing");
    check(&mut lines, "empty folder: Blur missing and optional", state(&items, "blur") == "missing" && items.iter().any(|i| i.id == "blur" && !i.required && i.installable));
    check(&mut lines, "curl.exe found and runs", state(&items, "curl") == "ok");
    check(&mut lines, "tar.exe found and runs", state(&items, "tar") == "ok");
    for i in &items {
        lines.push(format!("INFO {} state={} version={:?} path={:?}", i.id, i.state, i.version, i.path));
    }
    check(&mut lines, "five items, ffmpeg and ffprobe required", items.len() == 5 && items.iter().filter(|i| i.required).count() == 2);

    let broken = root.join("broken");
    let _ = fs::create_dir_all(&broken);
    let _ = fs::write(broken.join("ffmpeg.exe"), b"not a program");
    let it = ffmpeg_item(in_dir(broken.clone())("ffmpeg"));
    check(&mut lines, "a file that does not run counts as missing", it.state == "missing" && it.note == N_NO_RUN && !it.path.is_empty());

    // The DLLs beside this program go too: a copy that cannot load WebView2Loader.dll would make
    // Windows show an error box.
    let fake_into = |dir: &Path| -> bool {
        let _ = fs::create_dir_all(dir);
        let Ok(me) = std::env::current_exe() else { return false };
        for e in me.parent().and_then(|d| fs::read_dir(d).ok()).into_iter().flatten().flatten() {
            if e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("dll")) {
                let _ = fs::copy(e.path(), dir.join(e.file_name()));
            }
        }
        fs::copy(&me, dir.join("ffmpeg.exe")).is_ok()
    };
    let old = root.join("old");
    let _ = fake_into(&old);

    {
        let again = root.join("again");
        let _ = fake_into(&again);
        let mut hold = util::hidden_cmd(&again.join("ffmpeg.exe")).arg("--deps-test-hold").env("GLINT_FAKE_FFMPEG", "1").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
        std::thread::sleep(Duration::from_millis(500));
        let running = hold.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)));
        let new = root.join("again-src.exe");
        let _ = fs::write(&new, b"NEW");
        let pair = vec![(new.clone(), again.join("ffmpeg.exe"))];
        let first = put_all(&pair);
        let asides = || fs::read_dir(&again).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("ffmpeg.exe.")).count();
        let kept = asides();
        let second = put_all(&pair);
        lines.push(format!("INFO reinstall twice: running={running} first={first:?} second={second:?} asides in use={kept}"));
        check(&mut lines, "a second reinstall works while the first one's old ffmpeg still runs", running && first.is_ok() && second.is_ok() && kept == 1 && fs::read(again.join("ffmpeg.exe")).unwrap_or_default() == b"NEW");
        if let Some(mut c) = hold {
            kill(&mut c);
        }
        std::thread::sleep(Duration::from_millis(300));
        check(&mut lines, "the old file is removed once it no longer runs (next install, next start)", clean_asides(&again) == 0 && asides() == 0);
    }
    std::env::set_var("GLINT_FAKE_FFMPEG", "1");
    let it = ffmpeg_item(in_dir(old.clone())("ffmpeg"));
    std::env::remove_var("GLINT_FAKE_FFMPEG");
    lines.push(format!("INFO old ffmpeg: state={} version={:?}", it.state, it.version));
    check(&mut lines, "an ffmpeg without gfxcapture is \"old\", with the fallback in its note", it.state == "old" && it.version == "6.1-fake" && it.note.contains("Desktop Duplication"));
    std::env::set_var("GLINT_FAKE_FFMPEG", "2");
    let it9 = ffmpeg_item(in_dir(old.clone())("ffmpeg"));
    std::env::remove_var("GLINT_FAKE_FFMPEG");
    lines.push(format!("INFO essentials-like ffmpeg: state={} version={:?}", it9.state, it9.version));
    check(&mut lines, "an ffmpeg with gfxcapture but no dav1d (essentials) is \"old\", its note says AV1", !cfg!(windows) || (it9.state == "old" && it9.note == N_NO_AV1));

    let real = util::find_exe("", "ffmpeg");
    let it = ffmpeg_item(real.clone());
    lines.push(format!("INFO this PC's ffmpeg: {:?} state={} version={:?}", real, it.state, it.version));
    check(&mut lines, "this PC's ffmpeg is ok (8+, gfxcapture, dav1d)", it.state == "ok" && !it.version.is_empty());

    let default_bin = {
        let saved = std::env::var_os("GLINT_BIN_DIR");
        std::env::remove_var("GLINT_BIN_DIR");
        let d = local_bin_dir();
        if let Some(v) = saved {
            std::env::set_var("GLINT_BIN_DIR", v);
        }
        d
    };
    check(&mut lines, "the per-user folder is %LOCALAPPDATA%\\Glint\\bin", default_bin.ends_with("Glint\\bin") && default_bin.starts_with(std::env::var_os("LOCALAPPDATA").unwrap_or_default()));
    let bin = root.join("bin");
    let _ = fs::create_dir_all(&bin);
    let probe = bin.join("glintdepsprobe.exe");
    let _ = fs::write(&probe, b"x");
    std::env::set_var("GLINT_BIN_DIR", &bin);
    check(&mut lines, "find_exe finds a program in the per-user folder", util::find_exe("", "glintdepsprobe").as_deref() == Some(probe.as_path()));
    check(&mut lines, "local_bin_dir follows GLINT_BIN_DIR", local_bin_dir() == bin);
    std::env::remove_var("GLINT_BIN_DIR");
    util::forget_exes();
    check(&mut lines, "find_exe without it does not find that program", util::find_exe("", "glintdepsprobe").is_none());
    check(&mut lines, "a folder can be told writable", writable(&root) && !writable(&probe.join("sub")));

    {
        let app = root.join("fx-app");
        let local = root.join("fx-local");
        let on_path = root.join("fx-path");
        let custom = root.join("fx-custom");
        for d in [&app, &local, &on_path, &custom] {
            let _ = fs::create_dir_all(d);
            let _ = fs::write(d.join("ffmpeg.exe"), b"x");
        }
        let now = std::time::SystemTime::now();
        let age = |p: &Path, days: u64| fs::File::options().write(true).open(p).and_then(|f| f.set_modified(now - Duration::from_secs(days * 86_400))).is_ok();
        let aged = age(&app.join("ffmpeg.exe"), 30) && age(&local.join("ffmpeg.exe"), 1);
        let paths = [on_path.clone()];
        let found = |custom: &str| util::find_exe_in(custom, "ffmpeg", Some(&app), &local, &paths);
        check(&mut lines, "find_exe: a newer ffmpeg in the per-user folder wins over an old one beside the exe", aged && found("") == Some(local.join("ffmpeg.exe")));
        let reaged = age(&app.join("ffmpeg.exe"), 0) && age(&local.join("ffmpeg.exe"), 30);
        check(&mut lines, "find_exe: a newer ffmpeg beside the exe wins over an old per-user one", reaged && found("") == Some(app.join("ffmpeg.exe")));
        let mine = custom.join("ffmpeg.exe");
        check(&mut lines, "find_exe: a path set by hand still wins", found(&mine.to_string_lossy()) == Some(mine.clone()));
        let _ = fs::remove_file(app.join("ffmpeg.exe"));
        let _ = fs::remove_file(local.join("ffmpeg.exe"));
        check(&mut lines, "find_exe: then PATH", found("") == Some(on_path.join("ffmpeg.exe")));
    }

    {
        let custom = root.join("probe-custom");
        let _ = fs::create_dir_all(&custom);
        let _ = fs::write(custom.join("ffmpeg.exe"), b"x");
        let _ = fs::write(custom.join("ffprobe.exe"), b"x");
        let s = Settings { ffmpeg_path: custom.join("ffmpeg.exe").to_string_lossy().into_owned(), ..Settings::default() };
        let items = self::check(&s);
        let path_of = |id: &str| items.iter().find(|i| i.id == id).map(|i| PathBuf::from(&i.path));
        check(&mut lines, "ffprobe is looked up beside a hand-set ffmpeg", ffprobe_path(Some(&custom.join("ffmpeg.exe"))) == Some(custom.join("ffprobe.exe")) && path_of("ffprobe") == Some(custom.join("ffprobe.exe")) && path_of("ffmpeg") == Some(custom.join("ffmpeg.exe")));
    }

    {
        let (w10, w11) = (19045, 26100);
        check(&mut lines, "restart: Windows 10, auto, old ffmpeg replaced by one with Graphics Capture: no (stays Desktop Duplication)", !restart_needed("auto", Some(false), "dda", true, w10, false));
        check(&mut lines, "restart: Windows 11, auto, old ffmpeg replaced: yes (Graphics Capture now)", restart_needed("auto", Some(false), "dda", true, w11, false));
        check(&mut lines, "restart: dda chosen, plain reinstall: no", !restart_needed("dda", Some(true), "dda", true, w11, false));
        check(&mut lines, "restart: Windows 11, auto, plain reinstall: no", !restart_needed("auto", Some(true), "wgc", true, w11, false));
        check(&mut lines, "restart: auto fell back to dda at run time, plain reinstall: no", !restart_needed("auto", Some(true), "dda", true, w11, false));
        check(&mut lines, "restart: a failing capture: yes", restart_needed("dda", Some(true), "dda", true, w10, true));
        check(&mut lines, "restart: old ffmpeg unknown, method would change: yes", restart_needed("auto", None, "dda", true, w11, false) && !restart_needed("auto", None, "dda", true, w10, false));
    }

    {
        let dir = root.join("put");
        let src = root.join("put-src");
        let _ = fs::create_dir_all(&dir);
        let _ = fs::create_dir_all(&src);
        let reset = || {
            let _ = fs::write(dir.join("ffmpeg.exe"), b"OLD1");
            let _ = fs::write(dir.join("ffprobe.exe"), b"OLD2");
        };
        let names = || -> Vec<String> {
            let mut v: Vec<String> = fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            v.sort();
            v
        };
        let content = |n: &str| fs::read(dir.join(n)).unwrap_or_default();
        let untouched = || names() == ["ffmpeg.exe", "ffprobe.exe"] && content("ffmpeg.exe") == b"OLD1" && content("ffprobe.exe") == b"OLD2";
        let pairs = vec![(src.join("ffmpeg.exe"), dir.join("ffmpeg.exe")), (src.join("ffprobe.exe"), dir.join("ffprobe.exe"))];
        reset();
        let _ = fs::write(src.join("ffmpeg.exe"), b"NEW1");
        let r = put_all(&pairs);
        check(&mut lines, "put: a copy that fails (ffprobe missing) leaves both old files in place", r.is_err() && untouched());
        let _ = fs::write(src.join("ffprobe.exe"), b"NEW2");
        let failing = |a: &Path, b: &Path| {
            if a.to_string_lossy().contains(".new.") && b.ends_with("ffprobe.exe") {
                Err(std::io::Error::other("test"))
            } else {
                fs::rename(a, b)
            }
        };
        let r = put_all_with(&pairs, "t1", &failing);
        check(&mut lines, "put: a swap that fails on ffprobe puts the old ffmpeg back too", r.is_err() && untouched());
        let made = |file: PathBuf, days_ago: u64| {
            let _ = fs::File::options().write(true).open(file).and_then(|f| f.set_modified(std::time::SystemTime::now() - Duration::from_secs(days_ago * 86_400)));
        };
        made(dir.join("ffmpeg.exe"), 1);
        made(src.join("ffmpeg.exe"), 90);
        let before = util::exe_key(&dir.join("ffmpeg.exe"));
        let r = put_all(&pairs);
        let fresh = fs::metadata(dir.join("ffmpeg.exe")).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e.as_secs() < 60));
        check(&mut lines, "put: an older build counts as the newest install, and its encoders are tested afresh", fresh && util::exe_key(&dir.join("ffmpeg.exe")) != before);
        check(&mut lines, "put: both new files in place, nothing else left", r.is_ok() && names() == ["ffmpeg.exe", "ffprobe.exe"] && content("ffmpeg.exe") == b"NEW1" && content("ffprobe.exe") == b"NEW2");
    }

    let never = AtomicBool::new(false);
    let r = download("https://127.0.0.1:9/nothing.zip", &root.join("x.zip"), 0, &never, &mut |_, _| {});
    check(&mut lines, "a download that cannot connect fails with a plain message", err_is(&r, E_DOWNLOAD) && !root.join("x.zip").exists());
    let r = download("http://example.com/x.zip", &root.join("x.zip"), 0, &never, &mut |_, _| {});
    check(&mut lines, "only https addresses are fetched", r.is_err());
    *BUSY.lock().unwrap() = Some("ffmpeg".into());
    let r = install("blur", &mut |_, _, _| {});
    check(&mut lines, "a second install is refused while one runs", err_is(&r, E_BUSY));
    check(&mut lines, "cancel reports a running install", cancel() && installing() == "ffmpeg");
    *BUSY.lock().unwrap() = None;
    check(&mut lines, "an unknown item is refused", err_is(&install("nothing", &mut |_, _, _| {}), E_UNKNOWN) && installing().is_empty());

    match blur_asset() {
        Ok(Asset { name, url, size, .. }) => {
            lines.push(format!("INFO Blur asset {name} {size} bytes"));
            check(&mut lines, "Blur v2.23's installer is on GitHub", name == BLUR_ASSET && url.starts_with("https://github.com/") && size > 1_000_000);
        }
        Err(e) => check(&mut lines, &format!("Blur v2.23's installer is on GitHub ({e})"), false),
    }

    {
        let Asset { name, url, size, .. } = ffmpeg_asset();
        lines.push(format!("INFO ffmpeg asset {name} {size} bytes"));
        let stop = AtomicBool::new(false);
        let part = root.join("cancel.zip");
        let started = Instant::now();
        let r = download(&url, &part, size, &stop, &mut |d, _| {
            if d > 0 || started.elapsed() > Duration::from_secs(20) {
                stop.store(true, Ordering::Relaxed);
            }
        });
        check(&mut lines, &format!("cancelling a download stops it ({:.1} s) and removes the file", started.elapsed().as_secs_f64()), err_is(&r, E_CANCELLED) && !part.exists());
    }

    {
        let s = Settings { ffmpeg_path: real.as_ref().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(), ..Settings::default() };
        let item = || self::check(&s).into_iter().find(|i| i.id == "ffmpeg").unwrap_or_default();
        let line = |found: &str| format!("[h264_nvenc @ 00000214d005c5c0] Driver does not support the required nvenc API version. Required: 13.1 Found: {found}");
        let ffmpeg = real.clone().unwrap_or_default();
        let fetch = nvenc_refused(&ffmpeg, &line("12.2"));
        check(&mut lines, "NVENC refused, driver too old for any ffmpeg: Components leaves ffmpeg as it is", fetch == Fetch::ByHand && item().state == "ok");
        let fetch = nvenc_refused(&ffmpeg, &line("13.0"));
        let it = item();
        check(&mut lines, "NVENC refused, only another ffmpeg helps: Components offers it, nothing is downloaded over the player's own", fetch == Fetch::ByHand && it.state == "misfit" && it.note == N_NVENC && installing().is_empty());
        *MISFIT.lock().unwrap() = Some("another ffmpeg".into());
        check(&mut lines, "an ffmpeg that NVENC works with stays as it is", item().state == "ok");
    }
    let dest = root.join("install");
    let _ = fake_into(&dest);
    let mut running = util::hidden_cmd(&dest.join("ffmpeg.exe")).arg("--deps-test-hold").env("GLINT_FAKE_FFMPEG", "1").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok();
    std::thread::sleep(Duration::from_millis(500));
    let in_use = running.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)));
    check(&mut lines, "the old ffmpeg in the target folder is running (a file in use)", in_use);
    let mut steps: Vec<(String, u64, u64)> = Vec::new();
    let started = Instant::now();
    let r = install_ffmpeg_into(&dest, &root.join("work"), &AtomicBool::new(false), &mut |ph, d, t| steps.push((ph.to_string(), d, t)));
    let secs = started.elapsed().as_secs_f64();
    if let Some(mut c) = running {
        kill(&mut c);
    }
    lines.push(format!("INFO install took {secs:.1} s, {} progress reports", steps.len()));
    check(&mut lines, &format!("ffmpeg installs into a scratch folder ({r:?})"), r.is_ok());
    let downloads: Vec<&(String, u64, u64)> = steps.iter().filter(|s| s.0 == "download").collect();
    let rising = downloads.windows(2).all(|w| w[1].1 >= w[0].1);
    let full = downloads.last().is_some_and(|s| s.1 == s.2 && s.2 > 0);
    check(&mut lines, "progress rises to the asset's full size", rising && full && downloads.len() > 2);
    check(&mut lines, "then unpack and install steps", steps.iter().any(|s| s.0 == "unpack") && steps.last().is_some_and(|s| s.0 == "install"));
    let it = ffmpeg_item(Some(dest.join("ffmpeg.exe")));
    lines.push(format!("INFO installed ffmpeg: state={} version={:?}", it.state, it.version));
    check(&mut lines, "the installed ffmpeg runs, has gfxcapture and is the version Glint names", it.state == "ok" && it.version.starts_with(FFMPEG_TAG));
    check(&mut lines, "Glint knows the ffmpeg it installed as its own", installed_by_glint(&dest.join("ffmpeg.exe"), &it.version, &[dest.clone()]));
    check(&mut lines, "the installed ffprobe runs", ffprobe_item(Some(dest.join("ffprobe.exe"))).state == "ok");
    std::thread::sleep(Duration::from_millis(300));
    check(&mut lines, "after the install ffmpeg is there with all its files, and no staged or old copies", {
        clean_asides(&dest);
        let names: Vec<String> = fs::read_dir(&dest).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_lowercase()).collect();
        FFMPEG_FILES.iter().all(|f| names.iter().any(|n| n == f)) && !names.iter().any(|n| n.contains(".exe.") || n.contains(".dll."))
    });
    check(&mut lines, "the scratch download folder is left clean of the zip", fs::read_dir(root.join("work")).map(|d| d.flatten().all(|e| e.path().is_dir())).unwrap_or(true));

    let _ = fs::remove_dir_all(&root);
    let pass = lines.iter().filter(|l| l.starts_with("PASS")).count();
    let fail = lines.iter().filter(|l| l.starts_with("FAIL")).count();
    lines.push(format!("{pass} pass, {fail} fail"));
    let _ = fs::write(report_path, lines.join("\n") + "\n");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_ffmpeg_that_glint_installed_is_its_own() {
        let bin = PathBuf::from("Glint").join("bin");
        let folders = [PathBuf::from("Programs"), bin.clone()];
        let ours = |path: PathBuf, version: &str| installed_by_glint(&path, version, &folders);
        assert!(ours(bin.join("ffmpeg.exe"), "9.1-full_build-www.gyan.dev"));
        assert!(ours(PathBuf::from("Programs").join("ffmpeg.exe"), "9.0.1-essentials_build-www.gyan.dev"));
        assert!(!ours(bin.join("ffmpeg.exe"), "n9.1-12-g0123456789"));
        assert!(!ours(PathBuf::from("Tools").join("ffmpeg.exe"), "9.1-full_build-www.gyan.dev"));
        assert!(!ours(PathBuf::from("Programs").join("bin").join("ffmpeg.exe"), "9.1-full_build-www.gyan.dev"));
    }

    #[test]
    fn an_ffmpeg_that_the_player_replaced_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("glint-in-use-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (old, own) = (dir.join("old.exe"), dir.join("own.exe"));
        fs::write(&old, "old").unwrap();
        fs::write(&own, "own ffmpeg").unwrap();
        let key = util::exe_key(&old);
        assert!(still_in_use(&old.to_string_lossy(), &old, &key));
        assert!(!still_in_use(&own.to_string_lossy(), &old, &key));
        fs::write(&old, "another build").unwrap();
        assert!(!still_in_use(&old.to_string_lossy(), &old, &key));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn who_fetches_the_ffmpeg_that_fits() {
        assert_eq!(how_to_fetch(true, true, true, 0), Fetch::ByItself);
        assert_eq!(how_to_fetch(true, true, true, TRIES - 1), Fetch::ByItself);
        assert_eq!(how_to_fetch(true, true, true, TRIES), Fetch::ByHand);
        assert_eq!(how_to_fetch(true, false, true, 0), Fetch::ByHand);
        assert_eq!(how_to_fetch(true, true, false, 0), Fetch::ByHand);
        assert_eq!(how_to_fetch(false, true, true, 0), Fetch::Never);
    }

    #[test]
    fn failed_tries_come_to_an_end() {
        assert_eq!(tries_after(0, 0, E_DOWNLOAD), 0, "offline");
        assert_eq!(tries_after(1, FFMPEG.size / 2, E_DOWNLOAD), 2, "the connection broke");
        for (got, error) in [(FFMPEG.size, E_DOWNLOAD), (FFMPEG.size, E_NO_RUN), (FFMPEG.size, E_PUT), (9, E_CANCELLED), (0, E_NO_CURL)] {
            assert_eq!(tries_after(0, got, error), TRIES, "{error}");
        }
    }

    #[test]
    fn the_download_is_one_fixed_file() {
        let a = ffmpeg_asset();
        assert_eq!(a.url, format!("https://github.com/GyanD/codexffmpeg/releases/download/{FFMPEG_TAG}/{}", a.name));
        assert!(a.name.contains(FFMPEG_TAG) && a.sha256.len() == 64 && a.size > 30_000_000);
    }

    #[test]
    fn ffmpeg_and_its_dlls_change_together_or_not_at_all() {
        let root = std::env::temp_dir().join(format!("glint-ffmpeg-files-{}", std::process::id()));
        let (src, dir) = (root.join("src"), root.join("dir"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dir).unwrap();
        let mut pairs = Vec::new();
        for f in FFMPEG_FILES {
            fs::write(src.join(f), "new").unwrap();
            pairs.push((src.join(f), dir.join(f)));
        }
        let before = ["ffmpeg.exe", "ffprobe.exe", "avutil-60.dll"];
        before.iter().for_each(|f| fs::write(dir.join(f), "old").unwrap());
        let now = || -> Vec<(String, String)> {
            let mut all: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read_to_string(e.path()).unwrap())).collect();
            all.sort();
            all
        };
        let untouched = now();
        for stuck in FFMPEG_FILES {
            let r = put_all_with(&pairs, "t", &|a, b| if a.ends_with(format!("{stuck}.new.t")) { Err(std::io::Error::other("blocked")) } else { fs::rename(a, b) });
            assert!(r.is_err());
            assert_eq!(now(), untouched, "{stuck}");
        }
        put_all_with(&pairs, "t", &|a, b| fs::rename(a, b)).unwrap();
        let mut all: Vec<_> = FFMPEG_FILES.iter().map(|f| (f.to_string(), "new".to_string())).collect();
        all.sort();
        assert_eq!(now(), all);
        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(all(test, not(windows)))]
mod linux_tests {
    #[test]
    fn a_linux_program_runs() {
        let curl = crate::plat::which(&["curl"]).expect("curl on the test machine");
        let it = super::tool_item("curl", Some(curl), "curl");
        assert_eq!(it.state, "ok", "{it:?}");
        assert_eq!(it.name, "curl");
        assert!(!it.version.is_empty());
    }
}
