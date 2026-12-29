//! Options (all optional; with none it opens the wizard):
//!   --dir <folder>     install here instead of %LOCALAPPDATA%\Programs\Glint
//!   --yes              no window at all, take the default for every choice (logs to %TEMP%\GlintSetup.log)
//!   --no-ffmpeg        do not fetch ffmpeg        --force-ffmpeg  fetch it even if one is on PATH
//!   --blur             fetch Blur too (it is optional; Glint offers it under Settings, Components)
//!   --no-shortcuts     no Start menu or desktop shortcut, no entry under "Installed apps"
//!   --no-launch        do not start Glint at the end
//!   --autostart        with --yes: start Glint with Windows (the wizard asks on its last page)
//!   --uninstall        remove Glint (clips and settings are kept unless you say otherwise)
//!   --lang <en|ko|el>  the language of Setup and of Glint (default: Glint's saved one, else Windows')
//!   --defender-exclusion  add the install folder to Microsoft Defender's exclusions (asks for
//!                      administrator permission; off unless given, or ticked on the page that comes
//!                      after a file was blocked, see setup_defender.rs)
#![windows_subsystem = "windows"]

mod downloads;
mod relname;
mod setup_defender;
mod setup_lang;
mod setup_signer;
mod setup_ui;

use downloads::{BLUR, BLUR_TAG, FFMPEG, FFMPEG_FILES, FFMPEG_TAG};
use setup_lang::{tr, trf};

use std::ffi::OsStr;
use std::fs;
use std::io::Write;
use std::os::windows::fs::FileTypeExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const REPO: &str = "swamie/glint";
const ASSET: &str = "Glint-windows-x64.zip";
const WEBVIEW2_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Glint";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const TEST_KEY: &str = r"Software\Glint-setup-test";
const GLINT_FILES: [&str; 5] = ["Glint.exe", "WebView2Loader.dll", "GlintSetup.exe", "THIRD_PARTY_LICENSES.txt", "update-trial.json"];
/// What Glint makes in its data folders. Anything else there is the user's. "plugins" is last: what it holds tells whose "plugin-files" are.
const OWN_FOLDERS: [&str; 12] = ["bin", "blank", "blur", "buffer", "icon", "icons", "plugin-files", "previews", "projects", "thumbs", "tmp", "plugins"];
const OWN_FILES: [&str; 20] = [
    "doctor-used.json", "games.json", "glint.log", "glint.old.log", "gpu-window.try", "imports.json", "library.json", "library.searched", "library.since.json", "plugin-stuck.json", "polls-address.json",
    "polls-id.txt", "probe.json", "projects.json", "recordings.json", "running", "settings.json", "share.json", "thumb-retry.json", "update.json",
];
const VIDEOS: [&str; 14] = ["3gp", "avi", "flv", "m2ts", "m4v", "mkv", "mov", "mp4", "mpeg", "mpg", "mts", "ts", "webm", "wmv"];
const PICTURES: [&str; 12] = ["avif", "bmp", "gif", "heic", "jfif", "jpeg", "jpg", "jxr", "png", "tif", "tiff", "webp"];
pub const CANCELLED: &str = "You cancelled the installation. Nothing was changed.";
/// CREATE_NO_WINDOW: console programs (curl, tar, ffmpeg) get no console window.
const NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Debug)]
pub struct Places {
    pub start_menu_link: PathBuf,
    pub desktop_link: PathBuf,
    pub uninstall_key: String,
    pub run_key: String,
    pub app_data: PathBuf,
    pub local_data: PathBuf,
    pub test: bool,
}

impl Places {
    pub fn real() -> Places {
        use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_Programs};
        Places {
            start_menu_link: known_folder(&FOLDERID_Programs).unwrap_or_else(|| env_dir("APPDATA").join(r"Microsoft\Windows\Start Menu\Programs")).join("Glint.lnk"),
            desktop_link: known_folder(&FOLDERID_Desktop).unwrap_or_else(|| env_dir("USERPROFILE").join("Desktop")).join("Glint.lnk"),
            uninstall_key: UNINSTALL_KEY.into(),
            run_key: RUN_KEY.into(),
            app_data: env_dir("APPDATA").join("Glint"),
            local_data: env_dir("LOCALAPPDATA").join("Glint"),
            test: false,
        }
    }
    pub fn test(root: &Path) -> Places {
        Places {
            start_menu_link: root.join(r"Start menu\Glint.lnk"),
            desktop_link: root.join(r"Desktop\Glint.lnk"),
            uninstall_key: format!(r"{TEST_KEY}\Uninstall\Glint"),
            run_key: format!(r"{TEST_KEY}\Run"),
            app_data: root.join(r"AppData\Glint"),
            local_data: root.join(r"LocalAppData\Glint"),
            test: true,
        }
    }
    pub fn blur_dir(&self) -> PathBuf {
        self.local_data.join("blur")
    }
}

#[derive(Clone, Debug)]
pub struct Opts {
    pub dir: PathBuf,
    pub yes: bool,
    pub ffmpeg: bool,
    pub force_ffmpeg: bool,
    pub blur: bool,
    pub start_menu: bool,
    pub desktop: bool,
    pub register: bool,
    pub launch: bool,
    pub autostart: bool,
    pub purge: bool,
    pub defender: bool,
    pub lang: String,
    pub places: Places,
}

fn env_dir(name: &str) -> PathBuf {
    PathBuf::from(std::env::var_os(name).unwrap_or_default())
}

pub fn known_folder(id: &windows::core::GUID) -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, windows::Win32::Foundation::HANDLE::default()).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s.filter(|s| !s.is_empty()).map(PathBuf::from)
    }
}

static LOG: OnceLock<Mutex<Option<fs::File>>> = OnceLock::new();

pub fn log_path() -> PathBuf {
    std::env::temp_dir().join("GlintSetup.log")
}

fn log_open() {
    let path = log_path();
    if fs::metadata(&path).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = fs::remove_file(&path);
    }
    let f = fs::OpenOptions::new().create(true).append(true).open(&path).ok();
    let _ = LOG.set(Mutex::new(f));
}

pub fn log(text: &str) {
    let _ = writeln!(std::io::stdout(), "{text}");
    if let Some(m) = LOG.get() {
        if let Ok(mut g) = m.lock() {
            if let Some(f) = g.as_mut() {
                let _ = writeln!(f, "{text}");
            }
        }
    }
}

pub fn hidden(program: impl AsRef<OsStr>) -> Command {
    let mut c = Command::new(program);
    c.creation_flags(NO_WINDOW).stdin(Stdio::null());
    c
}

fn curl() -> Command {
    let mut c = hidden("curl.exe");
    c.args(["-sS", "-L", "--fail", "--connect-timeout", "20", "-H", "User-Agent: Glint-setup"]);
    c
}

fn api(path: &str) -> Result<serde_json::Value, String> {
    let out = curl()
        .args(["--retry", "2", "--max-time", "30", "-H", "Accept: application/vnd.github+json"])
        .arg(format!("https://api.github.com/repos/{path}"))
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("curl.exe could not be started ({e}). Glint needs Windows 10 version 1803 or newer."))?;
    if !out.status.success() {
        log(&format!("GitHub API {path}: {}", String::from_utf8_lossy(&out.stderr).trim()));
        return Err("GitHub could not be reached. Check your internet connection, then try again.".into());
    }
    serde_json::from_slice(&out.stdout).map_err(|_| format!("GitHub sent an unreadable answer for {path}."))
}

fn asset(release: &serde_json::Value, want: impl Fn(&str) -> bool) -> Option<(String, String, u64)> {
    release["assets"].as_array()?.iter().find_map(|a| {
        let name = a["name"].as_str()?;
        want(name).then(|| (name.to_string(), a["browser_download_url"].as_str().unwrap_or("").to_string(), a["size"].as_u64().unwrap_or(0)))
    })
}

pub fn mb(bytes: u64) -> String {
    let m = bytes as f64 / 1e6;
    if m < 10.0 { format!("{m:.1} MB") } else { format!("{m:.0} MB") }
}

fn sha256(file: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    std::io::copy(&mut fs::File::open(file)?, &mut hash)?;
    Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn check_sha(file: &Path, want: &str) -> bool {
    let got = sha256(file).unwrap_or_else(|e| format!("could not be read: {e}"));
    let ok = got == want;
    log(&if ok { "      checksum ok".to_string() } else { format!("      checksum mismatch: file {got}, wanted {want}") });
    if !ok {
        let _ = fs::remove_file(file);
    }
    ok
}

fn is_sha(text: &str) -> bool {
    text.len() == 64 && text.chars().all(|c| c.is_ascii_hexdigit())
}

fn release_sha(release: &serde_json::Value) -> Result<String, String> {
    let Some((_, url, _)) = asset(release, |n| n == format!("{ASSET}.sha256")) else {
        let digest = release["assets"].as_array().into_iter().flatten().find(|a| a["name"] == ASSET).and_then(|a| a["digest"].as_str());
        let digest = digest.and_then(|d| d.strip_prefix("sha256:")).unwrap_or_default().to_lowercase();
        return if is_sha(&digest) { Ok(digest) } else { Err("This Glint release has no checksum, so nothing was installed. Try again later.".into()) };
    };
    let out = curl().args(["--retry", "2", "--max-time", "30"]).arg(&url).stderr(Stdio::null()).output();
    let text = out.ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).split_whitespace().next().unwrap_or("").to_lowercase());
    text.filter(|t| is_sha(t)).ok_or("Glint's checksum could not be fetched, so nothing was installed. Check your internet connection, then try again.".into())
}

/// Unpack a zip (tar.exe on Windows reads zip files). `only` limits it to matching paths.
fn unzip(zip: &Path, into: &Path, only: &[&str]) -> bool {
    let _ = fs::create_dir_all(into);
    hidden("tar.exe").arg("-xf").arg(zip).arg("-C").arg(into).args(only).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
}

fn same_path(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| p.to_string_lossy().trim_end_matches(['\\', '/']).replace('/', "\\").to_lowercase();
    norm(a) == norm(b)
}

fn run_value_exe(value: &str) -> PathBuf {
    let value = value.trim();
    match value.strip_prefix('"') {
        Some(rest) => PathBuf::from(rest.split('"').next().unwrap_or_default()),
        None => PathBuf::from(value.split(' ').next().unwrap_or_default()),
    }
}

fn inside(path: &Path, dir: &Path) -> bool {
    let d = dir.to_string_lossy().trim_end_matches(['\\', '/']).replace('/', "\\").to_lowercase();
    let p = path.to_string_lossy().replace('/', "\\").to_lowercase();
    p.starts_with(&format!("{d}\\"))
}

pub fn has_webview2() -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    const ID: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let found = |root: RegKey, base: &str| root.open_subkey(format!(r"{base}\{ID}")).and_then(|k| k.get_value::<String, _>("pv")).map(|v| !v.is_empty() && v != "0.0.0.0").unwrap_or(false);
    found(RegKey::predef(HKEY_LOCAL_MACHINE), r"SOFTWARE\WOW6432Node")
        || found(RegKey::predef(HKEY_LOCAL_MACHINE), "SOFTWARE")
        || found(RegKey::predef(HKEY_CURRENT_USER), "Software")
}

/// True if an ffmpeg on PATH has the screen-capture filter Glint uses (ffmpeg 8 or newer).
pub fn path_ffmpeg_ok() -> bool {
    hidden("ffmpeg.exe")
        .args(["-hide_banner", "-filters"])
        .stderr(Stdio::null())
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(" gfxcapture "))
        .unwrap_or(false)
}

pub fn ffmpeg_in(dir: &Path) -> bool {
    dir.join("ffmpeg.exe").is_file()
}

pub fn blur_installed(p: &Places) -> bool {
    p.blur_dir().join("blur-cli.exe").is_file()
}

pub fn free_space(dir: &Path) -> Option<u64> {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut p = dir.to_path_buf();
    while !p.exists() {
        p = p.parent()?.to_path_buf();
    }
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&windows::core::HSTRING::from(p.as_os_str()), Some(&mut free), None, None).ok()? };
    Some(free)
}

pub fn glint_running(dir: &Path) -> bool {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    let want = dir.join("Glint.exe");
    let mut found = false;
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return false };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok && !found {
            let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
            if String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case("glint.exe") {
                if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, e.th32ProcessID) {
                    let mut buf = [0u16; 1024];
                    let mut n = buf.len() as u32;
                    if QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, windows::core::PWSTR(buf.as_mut_ptr()), &mut n).is_ok() {
                        found = same_path(Path::new(&String::from_utf16_lossy(&buf[..n as usize])), &want);
                    }
                    let _ = CloseHandle(h);
                }
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    found
}

fn wait_pid(pid: u32, ms: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) else { return true };
        let r = WaitForSingleObject(h, ms);
        let _ = CloseHandle(h);
        r == WAIT_OBJECT_0
    }
}

fn hs(p: &Path) -> windows::core::HSTRING {
    windows::core::HSTRING::from(p.as_os_str())
}

pub fn make_link(link: &Path, target: &Path) -> Result<(), String> {
    use windows::core::Interface;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    let e = |e: windows::core::Error| format!("The shortcut {} could not be made ({})", link.display(), e.message());
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let sl: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(e)?;
        sl.SetPath(&hs(target)).map_err(e)?;
        if let Some(d) = target.parent() {
            sl.SetWorkingDirectory(&hs(d)).map_err(e)?;
        }
        sl.SetDescription(windows::core::w!("Glint: instant replays of your games")).map_err(e)?;
        sl.SetIconLocation(&hs(target), 0).map_err(e)?;
        let pf: IPersistFile = sl.cast().map_err(e)?;
        if let Some(p) = link.parent() {
            let _ = fs::create_dir_all(p);
        }
        pf.Save(&hs(link), true).map_err(e)?;
    }
    Ok(())
}

pub fn read_link(link: &Path) -> Option<(PathBuf, PathBuf, String)> {
    use windows::core::Interface;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    let text = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]);
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let sl: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let pf: IPersistFile = sl.cast().ok()?;
        pf.Load(&hs(link), STGM_READ).ok()?;
        let mut path = [0u16; 1024];
        sl.GetPath(&mut path, std::ptr::null_mut(), 0).ok()?;
        let mut dir = [0u16; 1024];
        let _ = sl.GetWorkingDirectory(&mut dir);
        let mut desc = [0u16; 512];
        let _ = sl.GetDescription(&mut desc);
        Some((PathBuf::from(text(&path)), PathBuf::from(text(&dir)), text(&desc)))
    }
}

#[derive(Clone, Debug, Default)]
pub struct Probe {
    pub done: bool,
    pub version: String,
    pub glint_size: u64,
    pub ffmpeg_on_path: bool,
    pub webview2: bool,
    pub blur_installed: bool,
}

fn version_name(release: &serde_json::Value) -> String {
    let text = |key: &str| release[key].as_str().unwrap_or("");
    relname::release_name(text("name"), text("tag_name").trim_start_matches('v'))
}

pub fn probe(o: &Opts) -> Probe {
    let mut p = Probe { ffmpeg_on_path: path_ffmpeg_ok(), webview2: has_webview2(), blur_installed: blur_installed(&o.places), ..Default::default() };
    if let Ok(r) = api(&format!("{REPO}/releases/latest")) {
        p.version = version_name(&r);
        p.glint_size = asset(&r, |n| n == ASSET).map(|a| a.2).unwrap_or(0);
    }
    p.done = true;
    p
}

pub trait Sink: Sync {
    fn step(&self, text: &str, index: usize, total: usize);
    fn bytes(&self, done: u64, total: u64, per_sec: f64);
    fn busy(&self, text: &str);
    fn can_cancel(&self, yes: bool);
    fn cancelled(&self) -> bool;
}

#[derive(Clone, Debug, Default)]
pub struct Outcome {
    pub version: String,
    pub exe: PathBuf,
    pub notes: Vec<String>,
    pub was_running: bool,
    pub no_ffmpeg: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stop {
    pub text: String,
    pub blocked: bool,
}

impl<T: Into<String>> From<T> for Stop {
    fn from(text: T) -> Stop {
        Stop { text: text.into(), blocked: false }
    }
}

fn blocked(text: String) -> Stop {
    Stop { text, blocked: true }
}

fn download(url: &str, to: &Path, expected: u64, s: &dyn Sink) -> Result<(), String> {
    let start = Instant::now();
    let mut window: Vec<(Instant, u64)> = Vec::new();
    let mut on = |size: u64| {
        let now = Instant::now();
        window.push((now, size));
        window.retain(|(t, _)| now.duration_since(*t) < Duration::from_millis(1500));
        let (t0, b0) = window[0];
        let secs = now.duration_since(t0).as_secs_f64();
        s.bytes(size, expected, if secs > 0.2 { size.saturating_sub(b0) as f64 / secs } else { 0.0 });
    };
    let had = fs::metadata(to).map(|m| m.len()).unwrap_or(0);
    if had > 0 {
        log(&format!("      {} are there from the last try", mb(had)));
    }
    match downloads::fetch(&curl, url, to, expected, &|| s.cancelled(), &mut on) {
        Ok(()) => {
            log(&format!("      downloaded in {:.1} s", start.elapsed().as_secs_f64()));
            Ok(())
        }
        Err(downloads::Why::Cancelled) => Err(CANCELLED.into()),
        Err(downloads::Why::NoCurl(e)) => Err(format!("curl.exe could not be started ({e}). Glint needs Windows 10 version 1803 or newer.")),
        Err(downloads::Why::Failed(e)) => {
            log(&format!("      curl failed for {url}: {e}"));
            Err(format!("The download failed ({e}). Check your internet connection, then try again."))
        }
    }
}

fn fetch_known(file: &downloads::File, tmp: &Path, s: &dyn Sink) -> Result<PathBuf, String> {
    let to = tmp.join(file.name);
    download(file.url, &to, file.size, s)?;
    s.busy("Checking the download");
    if check_sha(&to, file.sha256) { Ok(to) } else { Err(format!("{} does not match its checksum", file.name)) }
}

fn fetch_ffmpeg(tmp: &Path, room: &Path, s: &dyn Sink) -> Result<Vec<(PathBuf, &'static str)>, String> {
    let zip = fetch_known(&FFMPEG, tmp, s)?;
    log(&format!("      ffmpeg {FFMPEG_TAG}"));
    s.busy("Unpacking ffmpeg");
    let into = room.join("ffmpeg");
    let _ = fs::remove_dir_all(&into);
    let wanted = FFMPEG_FILES.map(|f| format!("*/bin/{f}"));
    if !unzip(&zip, &into, &wanted.each_ref().map(String::as_str)) {
        unzip(&zip, &into, &[]);
    }
    FFMPEG_FILES.iter().map(|&f| downloads::find(&into, f, 4).map(|p| (p, f)).ok_or(format!("{f} is not there after unpacking"))).collect()
}

fn fetch_webview2(tmp: &Path, s: &dyn Sink) -> Result<PathBuf, String> {
    let exe = tmp.join("MicrosoftEdgeWebview2Setup.exe");
    download(WEBVIEW2_URL, &exe, 0, s)?;
    setup_signer::by_microsoft(&exe)?;
    log("      signed by Microsoft");
    Ok(exe)
}

struct RoomInExcludedFolder(Option<PathBuf>);

impl Drop for RoomInExcludedFolder {
    fn drop(&mut self) {
        if let Some(dir) = &self.0 {
            let _ = fs::remove_dir_all(dir);
            let _ = dir.parent().map(fs::remove_dir);
        }
    }
}

fn add_exclusion(o: &Opts, notes: &mut Vec<String>) -> bool {
    let names = files_to_remove(o);
    let r = if o.places.test {
        log("      test places: Defender is not changed");
        setup_defender::check_folder(&o.dir, &names, true).map_err(|e| {
            log(&format!("      refused: {e}"));
            setup_defender::Failure::Refused
        })
    } else {
        setup_defender::run_elevated(true, &o.dir, &names)
    };
    match r {
        Ok(()) => {
            setup_defender::record(o);
            notes.push(trf("Microsoft Defender no longer scans the Glint folder ({dir}). Removing Glint takes this exclusion away again.", &[("dir", &o.dir.display().to_string())]));
            true
        }
        Err(f) => {
            notes.push(f.text(true));
            false
        }
    }
}

/// Puts files in place so that a failure can undo all of it: an existing file is renamed to `.old`
/// first (a running exe cannot be overwritten on Windows but can be renamed).
#[derive(Default)]
struct Txn {
    done: Vec<(PathBuf, Option<PathBuf>)>,
}

fn date_as_installed_now(file: &Path) {
    let _ = fs::File::options().write(true).open(file).and_then(|f| f.set_modified(std::time::SystemTime::now()));
}

impl Txn {
    fn put(&mut self, src: &Path, dst: &Path) -> Result<(), Stop> {
        let backup = if dst.exists() {
            let old = PathBuf::from(format!("{}.old", dst.display()));
            let _ = fs::remove_file(&old);
            fs::rename(dst, &old).map_err(|e| blocked(format!("Could not replace {}: {e}", dst.display())))?;
            Some(old)
        } else {
            None
        };
        match fs::copy(src, dst) {
            Ok(_) => {
                date_as_installed_now(dst);
                self.done.push((dst.to_path_buf(), backup));
                Ok(())
            }
            Err(e) => {
                let _ = fs::remove_file(dst);
                if let Some(b) = backup {
                    let _ = fs::rename(b, dst);
                }
                const DISK_FULL: i32 = 112;
                Err(Stop { text: format!("Could not write {}: {e}", dst.display()), blocked: e.raw_os_error() != Some(DISK_FULL) })
            }
        }
    }
    fn put_all_or_none(files: &[(PathBuf, PathBuf)]) -> Result<(), Stop> {
        let mut tx = Txn::default();
        let put = files.iter().try_for_each(|(src, dst)| tx.put(src, dst)).and_then(|_| match files.iter().find(|(_, dst)| !dst.is_file()) {
            Some((_, dst)) => Err(blocked(format!("{} was removed as soon as it was written.", dst.display()))),
            None => Ok(()),
        });
        match put {
            Ok(()) => tx.finish(),
            Err(_) => tx.rollback(),
        }
        put
    }
    fn rollback(&mut self) {
        for (dst, backup) in self.done.drain(..).rev() {
            let _ = fs::remove_file(&dst);
            if let Some(b) = backup {
                let _ = fs::rename(&b, &dst);
            }
        }
    }
    fn finish(self) {
        for (_, backup) in self.done {
            if let Some(b) = backup {
                let _ = fs::remove_file(b); // fails harmlessly while the old file is still running
            }
        }
    }
}

fn writable(dir: &Path) -> std::io::Result<()> {
    let probe = dir.join(format!("glint-write-{}.txt", std::process::id()));
    let r = fs::write(&probe, b"x");
    let _ = fs::remove_file(&probe);
    r
}

pub fn install(o: &Opts, tmp: &Path, s: &dyn Sink) -> Result<Outcome, Stop> {
    let check = || if s.cancelled() { Err(Stop::from(CANCELLED)) } else { Ok(()) };
    fs::create_dir_all(tmp).map_err(|e| format!("Setup could not make a temporary folder: {e}"))?;
    let mut notes = Vec::new();
    s.can_cancel(true);

    s.step("Looking for the latest Glint", 0, 0);
    s.busy("Asking GitHub for the latest release");
    log("[plan]");
    let release = api(&format!("{REPO}/releases/latest"))?;
    check()?;
    let version = version_name(&release);
    let (_, url, size) = asset(&release, |n| n == ASSET).ok_or(format!("Glint {version} on GitHub has no {ASSET}. Try again in a few minutes."))?;
    let has_ffmpeg = ffmpeg_in(&o.dir) || path_ffmpeg_ok();
    let ff_fetch = o.ffmpeg && (o.force_ffmpeg || !has_ffmpeg);
    let wv_fetch = !has_webview2();
    let blur_fetch = o.blur && !blur_installed(&o.places);
    let total = 2 + ff_fetch as usize + wv_fetch as usize + blur_fetch as usize + (o.defender && setup_defender::recorded(o).is_none()) as usize;
    let mut n = 0;
    log(&format!("      Glint {version}; ffmpeg {}; WebView2 {}; Blur {}", if ff_fetch { "download" } else { "no" }, if wv_fetch { "download" } else { "present" }, if blur_fetch { "download" } else { "no" }));

    let make_dir = || fs::create_dir_all(&o.dir).map_err(|e| format!("Setup could not make the folder {} ({e}). Choose another folder.", o.dir.display()));
    let excluded = setup_defender::recorded(o).is_some();
    let room = RoomInExcludedFolder((o.defender || excluded).then(|| o.dir.join("setup")));
    let mut room_dir = tmp.to_path_buf();
    if let Some(dir) = &room.0 {
        make_dir()?;
        if !excluded {
            n += 1;
            s.step(&tr("Microsoft Defender exclusion"), n, total);
            s.busy(&tr("Waiting for administrator permission (Windows asks)"));
            log(&format!("[{n}/{total}] Microsoft Defender exclusion for {}", o.dir.display()));
        }
        if excluded || add_exclusion(o, &mut notes) {
            room_dir = dir.clone();
        }
    }

    n += 1;
    s.step(&format!("Downloading Glint {version}"), n, total);
    log(&format!("[{n}/{total}] Glint {version} ({})", mb(size)));
    let want = release_sha(&release)?;
    let zip = tmp.join(format!("Glint-{version}.zip"));
    download(&url, &zip, size, s)?;
    s.busy("Checking the download");
    if !check_sha(&zip, &want) {
        return Err("Glint's download does not match its checksum, so nothing was installed. Try again.".into());
    }
    check()?;
    s.busy("Unpacking Glint");
    let unpacked = room_dir.join("glint");
    let _ = fs::remove_dir_all(&unpacked);
    if !unzip(&zip, &unpacked, &[]) || !unpacked.join("Glint.exe").is_file() {
        return Err(Stop { text: "Glint's files could not be unpacked.".into(), blocked: free_space(&room_dir).is_none_or(|b| b > 200_000_000) });
    }
    check()?;

    let mut part = |on: bool, name: &str, get: &mut dyn FnMut() -> Result<(), String>, note: &str| -> Result<(), Stop> {
        if !on {
            return Ok(());
        }
        n += 1;
        s.step(&format!("Downloading {name}"), n, total);
        log(&format!("[{n}/{total}] {name}"));
        let got = get();
        check()?;
        if let Err(e) = got {
            log(&format!("      left out: {e}"));
            notes.push(note.to_string());
        }
        Ok(())
    };
    let mut ff_files = Vec::new();
    let ff_name = format!("ffmpeg ({})", mb(FFMPEG.size));
    part(ff_fetch, &ff_name, &mut || fetch_ffmpeg(tmp, &room_dir, s).map(|f| ff_files = f), if has_ffmpeg { KEPT_FFMPEG } else { NO_FFMPEG })?;
    let mut wv_exe = None;
    part(wv_fetch, "the WebView2 runtime", &mut || fetch_webview2(tmp, s).map(|f| wv_exe = Some(f)), NO_WEBVIEW2)?;
    let mut blur_exe = None;
    part(blur_fetch, &format!("Blur {BLUR_TAG}"), &mut || fetch_known(&BLUR, tmp, s).map(|f| blur_exe = Some(f)), NO_BLUR)?;

    n += 1;
    s.can_cancel(false);
    s.step("Installing", n, total);
    s.busy("Copying files");
    log(&format!("[{n}/{total}] install into {}", o.dir.display()));
    make_dir()?;
    writable(&o.dir).map_err(|e| format!("Setup cannot write into {} ({e}). Choose another folder.", o.dir.display()))?;
    let was_running = glint_running(&o.dir);
    let mut glint: Vec<(PathBuf, PathBuf)> = fs::read_dir(&unpacked).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).filter(|p| p.is_file()).map(|p| (p.clone(), o.dir.join(p.file_name().unwrap_or_default()))).collect();
    let copy = o.dir.join("GlintSetup.exe");
    if o.register && !glint.iter().any(|(_, to)| same_path(to, &copy)) {
        let me = std::env::current_exe().map_err(|e| e.to_string())?;
        if !same_path(&me, &copy) {
            glint.push((me, copy.clone()));
        }
    }
    if let Err(e) = Txn::put_all_or_none(&glint) {
        log(&format!("      failed, put the old files back: {}", e.text));
        return Err(e);
    }
    let mut files: Vec<String> = glint.iter().filter_map(|(_, to)| to.file_name()).map(|f| f.to_string_lossy().to_string()).collect();
    if o.register && !files.iter().any(|f| f.eq_ignore_ascii_case("GlintSetup.exe")) {
        files.push("GlintSetup.exe".into());
    }
    let mut no_ffmpeg = ff_fetch && ff_files.is_empty() && !has_ffmpeg;
    match Txn::put_all_or_none(&ff_files.iter().map(|(src, name)| (src.clone(), o.dir.join(name))).collect::<Vec<_>>()) {
        Ok(()) => files.extend(ff_files.iter().map(|(_, name)| name.to_string())),
        Err(e) => {
            log(&format!("      ffmpeg left out: {}", e.text));
            notes.push(if has_ffmpeg { KEPT_FFMPEG } else { FFMPEG_BLOCKED }.into());
            no_ffmpeg = !has_ffmpeg;
        }
    }
    let exe = o.dir.join("Glint.exe");
    if was_running {
        notes.push("Glint was running. Quit it from its tray icon and start it again to use the new version.".into());
    }

    if let Some(wv) = wv_exe {
        s.busy("Installing the WebView2 runtime (Microsoft's installer downloads the rest)");
        let ok = hidden(&wv).args(["/silent", "/install"]).status().map(|s| s.success()).unwrap_or(false);
        log(&format!("      WebView2: {}", if ok { "installed" } else { "failed" }));
        if !ok {
            notes.push(NO_WEBVIEW2.into());
        }
    }
    if let Some(blur) = blur_exe {
        s.busy("Installing Blur (Windows may ask for permission)");
        let dir = o.places.blur_dir();
        // Blur ships as an Inno Setup installer: these are Inno's standard unattended switches.
        let _ = hidden(&blur).args(["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CURRENTUSER"]).arg(format!("/DIR={}", dir.display())).status();
        let ok = dir.join("blur-cli.exe").is_file();
        log(&format!("      Blur: {}", if ok { "installed" } else { "not found after its installer" }));
        if !ok {
            notes.push("Blur did not end up where Glint looks for it. Add it later in Glint under Settings, Components. Everything else works without it.".into());
        }
    }

    if o.start_menu || o.desktop {
        s.busy("Adding shortcuts");
    }
    for (want, link, what) in [(o.start_menu, &o.places.start_menu_link, "Start menu"), (o.desktop, &o.places.desktop_link, "desktop")] {
        if want {
            match make_link(link, &exe) {
                Ok(()) => log(&format!("      {what} shortcut: {}", link.display())),
                Err(e) => {
                    log(&format!("      {e}"));
                    notes.push(format!("The {what} shortcut could not be made."));
                }
            }
        }
    }
    if o.register {
        register(o, &version, &files);
    }
    if let Err(e) = setup_lang::save(&o.places.app_data, "language", o.lang.as_str().into()) {
        log(&format!("      language not saved: {e}"));
    }
    log("Done.");
    Ok(Outcome { version, exe, notes, was_running, no_ffmpeg })
}

const NO_FFMPEG: &str = "ffmpeg could not be downloaded, so Glint cannot record yet. Start Glint and choose Install ffmpeg at the bottom of its window.";
const FFMPEG_BLOCKED: &str = "ffmpeg could not be put in place, so Glint cannot record yet. An antivirus program may have blocked it. Start Glint and choose Install ffmpeg at the bottom of its window.";
const KEPT_FFMPEG: &str = "The new ffmpeg could not be installed. Glint goes on with the one you have.";
const NO_WEBVIEW2: &str = "The WebView2 runtime did not install. Get \"WebView2 Runtime\" from microsoft.com, then start Glint.";
const NO_BLUR: &str = "Blur could not be downloaded. You can add it later in Glint under Settings, Components.";

pub fn set_autostart(o: &Opts, on: bool) {
    use winreg::enums::HKEY_CURRENT_USER;
    if let Err(e) = setup_lang::save(&o.places.app_data, "autostart", on.into()) {
        log(&format!("      start with Windows not saved: {e}"));
        return;
    }
    let r = winreg::RegKey::predef(HKEY_CURRENT_USER).create_subkey(&o.places.run_key).and_then(|(key, _)| {
        if on { key.set_value("Glint", &format!("\"{}\" --minimized", o.dir.join("Glint.exe").display())) } else { key.delete_value("Glint").or(Ok(())) }
    });
    log(&format!("      start with Windows: {} {}", if on { "on" } else { "off" }, r.err().map(|e| e.to_string()).unwrap_or_default()));
}

fn register(o: &Opts, version: &str, files: &[String]) {
    use winreg::enums::HKEY_CURRENT_USER;
    let copy = o.dir.join("GlintSetup.exe");
    let kb: u64 = files.iter().filter_map(|f| fs::metadata(o.dir.join(f)).ok()).map(|m| m.len()).sum::<u64>() / 1024;
    match winreg::RegKey::predef(HKEY_CURRENT_USER).create_subkey(&o.places.uninstall_key) {
        Ok((key, _)) => {
            let _ = key.set_value("DisplayName", &"Glint");
            let _ = key.set_value("DisplayVersion", &version);
            let _ = key.set_value("Publisher", &"Glint");
            let _ = key.set_value("DisplayIcon", &o.dir.join("Glint.exe").to_string_lossy().to_string());
            let _ = key.set_value("InstallLocation", &o.dir.to_string_lossy().to_string());
            let _ = key.set_value("UninstallString", &format!("\"{}\" --uninstall", copy.display()));
            let _ = key.set_value("QuietUninstallString", &format!("\"{}\" --uninstall --yes", copy.display()));
            let _ = key.set_value("URLInfoAbout", &format!("https://github.com/{REPO}"));
            let _ = key.set_value("EstimatedSize", &(kb.min(u32::MAX as u64) as u32));
            let _ = key.set_value("NoModify", &1u32);
            let _ = key.set_value("NoRepair", &1u32);
            let _ = key.set_value("GlintFiles", &files.join("|"));
            log(&format!("      registered under HKCU\\{}", o.places.uninstall_key));
        }
        Err(e) => log(&format!("      could not write HKCU\\{}: {e}", o.places.uninstall_key)),
    }
}

pub fn launch(exe: &Path) -> Result<(), Stop> {
    let r = Command::new(exe).current_dir(exe.parent().unwrap_or(Path::new("."))).spawn();
    log(&format!("Start Glint: {}", match &r { Ok(_) => "started".into(), Err(e) => format!("failed: {e}") }));
    r.map(|_| ()).map_err(|e| refused(&e))
}

fn refused(e: &std::io::Error) -> Stop {
    const BLOCKED_BY_POLICY: [i32; 2] = [1260, 4551];
    match e.raw_os_error() {
        Some(c) if BLOCKED_BY_POLICY.contains(&c) => "Smart App Control or another Windows rule blocked Glint, because Glint is not signed yet. Windows has no button to allow a single app.".into(),
        _ => blocked(format!("Windows did not start Glint: {e}")),
    }
}

#[derive(Clone, Debug, Default)]
pub struct Removal {
    pub done: Vec<String>,
    pub problems: Vec<String>,
    pub files_later: bool,
    pub files: Vec<String>,
}

fn known_files() -> Vec<String> {
    GLINT_FILES.iter().chain(&FFMPEG_FILES).map(|s| s.to_string()).collect()
}

fn files_to_remove(o: &Opts) -> Vec<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    let mut names = known_files();
    if let Ok(key) = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(&o.places.uninstall_key) {
        let loc: String = key.get_value("InstallLocation").unwrap_or_default();
        if same_path(Path::new(&loc), &o.dir) {
            let recorded: String = key.get_value("GlintFiles").unwrap_or_default();
            for f in recorded.split('|').map(str::trim).filter(|f| !f.is_empty() && !f.contains(['\\', '/', ':']) && f != &".." && f != &".") {
                if !names.iter().any(|n| n.eq_ignore_ascii_case(f)) {
                    names.push(f.to_string());
                }
            }
        }
    }
    names
}

pub fn uninstall(o: &Opts) -> Removal {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
    log(&format!("[uninstall] {}", o.dir.display()));
    let mut r = Removal { files: files_to_remove(o), ..Default::default() };
    let hkcu = winreg::RegKey::predef(HKEY_CURRENT_USER);
    for (link, what) in [(&o.places.start_menu_link, "the Start menu shortcut"), (&o.places.desktop_link, "the desktop shortcut")] {
        if link.is_file() {
            let ours = read_link(link).map(|(t, _, _)| inside(&t, &o.dir)).unwrap_or(false);
            if !ours {
                log(&format!("      kept {} (it points somewhere else)", link.display()));
            } else if fs::remove_file(link).is_ok() {
                r.done.push(tr(&format!("Removed {what}.")));
            } else {
                r.problems.push(tr(&format!("Could not remove {what}.")));
            }
        }
    }
    if let Ok(run) = hkcu.open_subkey_with_flags(&o.places.run_key, KEY_READ | KEY_SET_VALUE) {
        let v: String = run.get_value("Glint").unwrap_or_default();
        if inside(&run_value_exe(&v), &o.dir) && run.delete_value("Glint").is_ok() {
            r.done.push(tr("Glint no longer starts with Windows."));
        }
    }
    if let Some(dir) = setup_defender::recorded(o) {
        let r2 = if o.places.test {
            log("      test places: Defender is not changed");
            Ok(())
        } else {
            setup_defender::run_elevated(false, &dir, &[])
        };
        match r2 {
            Ok(()) => r.done.push(tr("Removed the Glint folder from Microsoft Defender's exclusions.")),
            Err(f) => r.problems.push(f.text(false)),
        }
    }
    if let Ok(key) = hkcu.open_subkey(&o.places.uninstall_key) {
        let loc: String = key.get_value("InstallLocation").unwrap_or_default();
        drop(key);
        if loc.is_empty() || same_path(Path::new(&loc), &o.dir) {
            if hkcu.delete_subkey_all(&o.places.uninstall_key).is_ok() {
                r.done.push(tr("Removed Glint from Installed apps."));
            }
        }
    }
    if o.purge {
        let named = named_places(&o.places.app_data);
        for d in [&o.places.app_data, &o.places.local_data] {
            if d.exists() {
                let dir = d.display().to_string();
                match remove_data(d, &named) {
                    Ok(()) if d.exists() => r.done.push(trf("Removed Glint's own files from {dir}. Everything else there stays, such as your clips.", &[("dir", &dir)])),
                    Ok(()) => r.done.push(trf("Removed {dir}.", &[("dir", &dir)])),
                    Err(e) => r.problems.push(trf("Could not remove all of {dir} ({e}).", &[("dir", &dir), ("e", &e.to_string())])),
                }
            }
        }
    }
    let me = std::env::current_exe().unwrap_or_default();
    if inside(&me, &o.dir) {
        r.files_later = true;
        r.done.push(trf("Glint's files in {dir} go as soon as this window closes.", &[("dir", &o.dir.display().to_string())]));
    } else {
        let left = remove_files(&o.dir, &r.files);
        if left.is_empty() {
            r.done.push(trf("Removed Glint from {dir}.", &[("dir", &o.dir.display().to_string())]));
        } else {
            r.problems.push(trf("Could not remove {files} (is Glint still running?).", &[("files", &left.join(", "))]));
        }
    }
    for line in r.done.iter().chain(r.problems.iter()) {
        log(&format!("      {line}"));
    }
    r
}

fn plain(p: &str) -> String {
    p.trim_start_matches(r"\\?\").replace('/', "\\").to_lowercase()
}

fn named_places(app_data: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for name in ["settings.json", "settings.json.bak", "library.json", "library.json.bak", "library.since.json"] {
        let Some(v) = fs::read(app_data.join(name)).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()) else { continue };
        let clips = v.as_array().into_iter().flatten().flat_map(|c| c["also"].as_array().into_iter().flatten().chain([&c["path"]]));
        out.extend(clips.chain([&v["clips_dir"]]).filter_map(|p| p.as_str()).map(plain));
    }
    out
}

/// Glint's ids are the time and its hashes 64 bits, both in hex.
fn has_id(name: &str) -> bool {
    let is_id = |p: &str| p.len() >= 11 && p.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) && p.contains(|c: char| c.is_ascii_digit()) && p.contains(|c: char| c.is_ascii_lowercase());
    name.split(|c: char| !c.is_ascii_alphanumeric()).any(is_id)
}

fn is_type(path: &Path, types: &[&str]) -> bool {
    path.extension().is_some_and(|x| types.iter().any(|t| x.eq_ignore_ascii_case(t)))
}

fn has_clips(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::read_dir(path).map_or(true, |all| all.into_iter().any(|e| e.map_or(true, |e| has_clips(&e.path())))),
        Ok(m) => m.is_file() && m.len() > 0 && (is_type(path, &VIDEOS) || is_type(path, &PICTURES)),
        Err(_) => true,
    }
}

/// `remove_dir_all` takes only the link of a linked folder.
fn remove_whole(path: &Path) -> std::io::Result<()> {
    let kind = fs::symlink_metadata(path)?.file_type();
    if kind.is_dir() || kind.is_symlink_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }
}

fn remove_if_empty(dir: &Path) -> std::io::Result<()> {
    if fs::read_dir(dir)?.next().is_none() { fs::remove_dir(dir) } else { Ok(()) }
}

/// A file or folder in one of Glint's own folders goes whole or stays whole.
fn remove_data(data: &Path, named: &[String]) -> std::io::Result<()> {
    let root = format!("{}\\", plain(&data.to_string_lossy()));
    let named: std::collections::HashSet<String> = named.iter().filter_map(|p| p.strip_prefix(&root)).map(|p| p.split('\\').filter(|x| !x.is_empty()).take(2).collect::<Vec<_>>().join("\\")).collect();
    let is_plugin = |id: &str| id == "recording" || data.join("plugins").join(id).join("plugin.json").is_file();
    let stays = |folder: &str, path: &Path| {
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        let glints = match folder {
            "blank" => name.starts_with("black-"),
            "icons" => path.is_file() && is_type(path, &PICTURES),
            "plugin-files" | "plugins" => is_plugin(&name),
            "previews" | "thumbs" => has_id(&name),
            "tmp" => has_id(&name) || name == "overlays" || name == "shot-copy",
            _ => false,
        };
        named.contains(folder) || named.contains(&format!("{folder}\\{}", name.to_lowercase())) || (!glints && has_clips(path))
    };
    let mut all = Ok(());
    for folder in OWN_FOLDERS {
        let dir = data.join(folder);
        let Ok(kind) = fs::symlink_metadata(&dir).map(|m| m.file_type()) else { continue };
        if !kind.is_dir() {
            all = all.and(if kind.is_symlink_dir() { remove_whole(&dir) } else { Ok(()) });
            continue;
        }
        let gone = fs::read_dir(&dir).and_then(|inside| {
            let each = inside.flatten().filter(|e| !stays(folder, &e.path())).map(|e| remove_whole(&e.path()));
            each.fold(Ok(()), |all: std::io::Result<()>, one| all.and(one)).and_then(|_| remove_if_empty(&dir))
        });
        all = all.and(gone);
    }
    for e in fs::read_dir(data)?.flatten().filter(|e| e.path().is_file()) {
        let name = e.file_name().to_string_lossy().to_lowercase();
        let mut base = name.as_str();
        while let Some(shorter) = [".bad", ".bak", ".ahead", ".old", ".setup", ".tmp"].iter().find_map(|x| base.strip_suffix(x)) {
            base = shorter;
        }
        if OWN_FILES.contains(&base) {
            all = all.and(fs::remove_file(e.path()));
        }
    }
    all.and_then(|_| remove_if_empty(data))
}

fn is_or_was_one_of(file: &str, names: &[String]) -> bool {
    names.iter().any(|n| file.eq_ignore_ascii_case(n) || downloads::is_aside(file, n))
}

pub fn remove_files(dir: &Path, names: &[String]) -> Vec<String> {
    let mut left = Vec::new();
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let file = e.file_name().to_string_lossy().to_string();
        if !is_or_was_one_of(&file, names) || e.path().is_dir() {
            continue;
        }
        let gone = (0..10).any(|_| {
            fs::remove_file(e.path()).is_ok() || {
                std::thread::sleep(Duration::from_millis(300));
                false
            }
        });
        if !gone {
            left.push(file);
        }
    }
    if fs::read_dir(dir).map(|mut d| d.next().is_none()).unwrap_or(false) {
        let _ = fs::remove_dir(dir);
    }
    left
}

/// The uninstaller runs from the folder it removes, and a running program cannot delete itself. So it
/// copies itself to %TEMP%, starts that copy (directly, no shell) and exits; the copy waits for it to
/// end, removes the files, and is left in %TEMP% (the next Setup run clears old copies).
pub fn spawn_remover(dir: &Path, files: &[String]) -> bool {
    let Ok(me) = std::env::current_exe() else { return false };
    let copy = std::env::temp_dir().join(format!("GlintSetup-remove-{}.exe", std::process::id()));
    if fs::copy(&me, &copy).is_err() {
        log("      could not copy the uninstaller to %TEMP%");
        return false;
    }
    let r = Command::new(&copy)
        .arg("--remove-files")
        .arg(dir)
        .arg("--wait")
        .arg(std::process::id().to_string())
        .arg("--files")
        .arg(files.join("|"))
        .current_dir(std::env::temp_dir())
        .creation_flags(NO_WINDOW)
        .spawn();
    log(&format!("      file removal handed to {}: {}", copy.display(), if r.is_ok() { "started" } else { "failed" }));
    r.is_ok()
}

fn clear_old_files() {
    let me = std::env::current_exe().unwrap_or_default();
    if let Ok(rd) = fs::read_dir(std::env::temp_dir()) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with("GlintSetup-remove-") && n.ends_with(".exe") && !same_path(&e.path(), &me) {
                let _ = fs::remove_file(e.path());
            }
            if n.strip_prefix(WORK_DIR).and_then(|pid| pid.parse().ok()).is_some_and(|pid| wait_pid(pid, 0)) {
                let _ = fs::remove_dir_all(e.path());
            }
        }
    }
}

struct LogSink;

impl Sink for LogSink {
    fn step(&self, text: &str, index: usize, total: usize) {
        if total > 0 {
            log(&format!("      step {index} of {total}: {text}"));
        }
    }
    fn bytes(&self, _: u64, _: u64, _: f64) {}
    fn busy(&self, text: &str) {
        log(&format!("      {text}"));
    }
    fn can_cancel(&self, _: bool) {}
    fn cancelled(&self) -> bool {
        false
    }
}

const WORK_DIR: &str = "glint-setup-";

pub fn temp_work_dir() -> PathBuf {
    std::env::temp_dir().join(format!("{WORK_DIR}{}", std::process::id()))
}

fn quiet_install(o: &Opts) -> i32 {
    let tmp = temp_work_dir();
    let result = install(o, &tmp, &LogSink);
    let _ = fs::remove_dir_all(&tmp);
    match result {
        Ok(out) => {
            for n in &out.notes {
                log(&format!("Note: {n}"));
            }
            if o.autostart {
                set_autostart(o, true);
            }
            if o.launch {
                let _ = launch(&out.exe);
            }
            0
        }
        Err(e) => {
            log(&format!("Setup stopped: {}", e.text));
            1
        }
    }
}

fn quiet_uninstall(o: &Opts) -> i32 {
    let r = uninstall(o);
    if r.files_later && !spawn_remover(&o.dir, &r.files) {
        return 1;
    }
    if r.problems.is_empty() { 0 } else { 1 }
}

fn cancel_test(folder: &Path, mut o: Opts) -> i32 {
    struct CancelAt(std::sync::atomic::AtomicBool);
    impl Sink for CancelAt {
        fn step(&self, _: &str, _: usize, _: usize) {}
        fn bytes(&self, done: u64, _: u64, _: f64) {
            if done > 1_000_000 {
                self.0.store(true, std::sync::atomic::Ordering::Release);
            }
        }
        fn busy(&self, _: &str) {}
        fn can_cancel(&self, _: bool) {}
        fn cancelled(&self) -> bool {
            self.0.load(std::sync::atomic::Ordering::Acquire)
        }
    }
    o.dir = folder.join("Glint");
    o.places = Places::test(&folder.join("places"));
    (o.ffmpeg, o.blur, o.start_menu, o.desktop, o.register, o.launch) = (false, false, false, false, false, false);
    let tmp = folder.join("work");
    let sink = CancelAt(std::sync::atomic::AtomicBool::new(false));
    let t = Instant::now();
    let r = install(&o, &tmp, &sink);
    let leftovers: Vec<String> = fs::read_dir(&tmp).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default();
    let _ = fs::remove_dir_all(&tmp);
    let ok = r.as_ref().err().map(|e| e.text.as_str()) == Some(CANCELLED) && !o.dir.exists() && !leftovers.iter().any(|n| n.ends_with(".zip"));
    log(&format!("cancel-test: {} after {:.1} s ({:?}; program folder made: {}; left in the work folder: {:?})", if ok { "PASS" } else { "FAIL" }, t.elapsed().as_secs_f64(), r.err(), o.dir.exists(), leftovers));
    if ok { 0 } else { 1 }
}

pub fn parse(args: &[String]) -> Opts {
    let has = |f: &str| args.iter().any(|a| a == f);
    let value = |f: &str| args.iter().position(|a| a == f).and_then(|i| args.get(i + 1)).map(PathBuf::from);
    let places = match value("--test-root") {
        Some(root) => Places::test(&root),
        None => Places::real(),
    };
    let shortcuts = !has("--no-shortcuts");
    Opts {
        dir: value("--dir").unwrap_or_else(|| match std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
            Some(d) if has("--uninstall") && d.join("Glint.exe").is_file() => d,
            _ => env_dir("LOCALAPPDATA").join("Programs").join("Glint"),
        }),
        yes: has("--yes"),
        ffmpeg: !has("--no-ffmpeg"),
        force_ffmpeg: has("--force-ffmpeg"),
        blur: has("--blur"),
        start_menu: shortcuts,
        desktop: false,
        register: shortcuts,
        launch: !has("--no-launch"),
        autostart: has("--autostart"),
        purge: false,
        defender: has("--defender-exclusion"),
        lang: value("--lang").map(|l| l.to_string_lossy().to_lowercase()).filter(|l| setup_lang::known(l)).unwrap_or_else(|| setup_lang::detect(&places.app_data)),
        places,
    }
}

#[link(name = "kernel32")]
extern "system" {
    fn SetErrorMode(mode: u32) -> u32;
}

fn main() {
    unsafe { SetErrorMode(0x0001 | 0x0002 | 0x8000) };
    let args: Vec<String> = std::env::args().skip(1).collect();
    log_open();
    log(&format!("Glint setup ({}), {}", env!("CARGO_PKG_VERSION"), args.join(" ")));
    let value = |f: &str| args.iter().position(|a| a == f).and_then(|i| args.get(i + 1)).cloned();

    if let Some(dir) = value("--remove-files") {
        if let Some(pid) = value("--wait").and_then(|p| p.parse::<u32>().ok()) {
            wait_pid(pid, 30_000);
        }
        let files: Vec<String> = value("--files").map(|f| f.split('|').filter(|s| !s.is_empty()).map(String::from).collect()).unwrap_or_else(known_files);
        let left = remove_files(Path::new(&dir), &files);
        log(&if left.is_empty() { format!("Removed the files in {dir}.") } else { format!("Left in {dir}: {}", left.join(", ")) });
        std::process::exit(if left.is_empty() { 0 } else { 1 });
    }
    for (flag, adding) in [(setup_defender::ADD_FLAG, true), (setup_defender::REMOVE_FLAG, false)] {
        if let Some(dir) = value(flag) {
            let allowed: Vec<String> = value("--files").map(|f| f.split('|').filter(|s| !s.is_empty()).map(String::from).collect()).unwrap_or_default();
            std::process::exit(setup_defender::elevated_main(adding, Path::new(&dir), &allowed));
        }
    }
    let o = parse(&args);
    setup_lang::set(&o.lang);
    if let Some(folder) = value("--cancel-test") {
        std::process::exit(cancel_test(Path::new(&folder), o));
    }
    if let Some(folder) = value("--ui-test") {
        std::process::exit(setup_ui::ui_test(Path::new(&folder), o));
    }
    clear_old_files();
    let code = match (args.iter().any(|a| a == "--uninstall"), o.yes) {
        (true, true) => quiet_uninstall(&o),
        (true, false) => setup_ui::run_remove(o),
        (false, true) => quiet_install(&o),
        (false, false) => setup_ui::run_wizard(o),
    };
    std::process::exit(code);
}
