use crate::rangedl;
use crate::util;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

/// The public repository that holds the releases (no source: see docs/dev.md). Its name must not
/// change, since every installed copy looks here.
pub const REPO: &str = "swamie/glint";
#[cfg(windows)]
pub const ASSET: &str = "Glint-windows-x64.zip";
#[cfg(not(windows))]
pub const ASSET: &str = "Glint-linux-x86_64.AppImage";
#[cfg(windows)]
pub const PLATFORM: &str = "Windows";
#[cfg(not(windows))]
pub const PLATFORM: &str = "Linux";

pub fn own_program(dir: &Path) -> PathBuf {
    #[cfg(windows)]
    return dir.join("Glint.exe");
    #[cfg(not(windows))]
    {
        crate::plat::own_program().unwrap_or_else(|| dir.join("glint"))
    }
}

fn self_updating() -> bool {
    cfg!(windows) || std::env::var_os("APPIMAGE").is_some_and(|p| Path::new(&p).is_file())
}
const CHECK_EVERY: u64 = 20 * 3600;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub available: bool,
    pub notes: String,
    pub url: String,
    pub sha_url: String,
    pub size: u64,
    pub digest: String,
    pub page: String,
    pub checked: u64,
    pub error: String,
    pub blocked: String,
    pub platform: String,
}

fn file() -> PathBuf {
    util::data_dir().join("update.json")
}

pub fn load() -> UpdateInfo {
    let mut info: UpdateInfo = fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    info.current = env!("CARGO_PKG_VERSION").to_string();
    if crate::store::ON {
        info = UpdateInfo { current: info.current, ..Default::default() };
    }
    decide(&mut info);
    info
}

fn decide(info: &mut UpdateInfo) {
    info.platform = PLATFORM.to_string();
    info.blocked = blocked_why(newer(&info.latest, &info.current), !info.url.is_empty(), private_build(), self_updating()).to_string();
    info.available = newer(&info.latest, &info.current) && info.blocked.is_empty();
}

fn blocked_why(is_newer: bool, has_file: bool, private: bool, self_updates: bool) -> &'static str {
    if !is_newer {
        ""
    } else if private {
        "private"
    } else if !self_updates {
        "package"
    } else if !has_file {
        "no-file"
    } else {
        ""
    }
}

fn private_build() -> bool {
    !env!("GLINT_BUILD_TAG").is_empty()
}

fn save(info: &UpdateInfo) {
    if let Ok(t) = serde_json::to_string_pretty(info) {
        let _ = fs::write(file(), t);
    }
}

pub fn due(info: &UpdateInfo) -> bool {
    !crate::store::ON && util::unix_ms() / 1000 >= info.checked + CHECK_EVERY
}

fn parts(version: &str) -> Vec<u64> {
    version
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['.', '-', '+'])
        .take(3)
        .map(|p| p.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0))
        .collect()
}

pub fn newer(a: &str, b: &str) -> bool {
    if a.trim().is_empty() {
        return false;
    }
    let (mut x, mut y) = (parts(a), parts(b));
    x.resize(3, 0);
    y.resize(3, 0);
    x > y
}

pub(crate) fn curl() -> std::process::Command {
    let mut c = util::hidden_cmd(Path::new("curl.exe"));
    // A generic client name: GitHub requires a User-Agent, and nothing here should identify the user.
    c.args(["-sS", "-L", "--fail", "--retry", "2", "-H", "User-Agent: Glint-updater"]);
    c.stdin(Stdio::null());
    c
}

pub fn check() -> UpdateInfo {
    let mut info = load();
    if crate::store::ON {
        return info;
    }
    let out = curl()
        .args(["--max-time", "20", "-H", "Accept: application/vnd.github+json"])
        .arg(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .stderr(Stdio::piped())
        .output();
    let body = match out {
        Ok(o) if o.status.success() => o.stdout,
        Ok(o) => {
            let why = util::last_lines(&o.stderr, 1);
            // 404 = the repository has no release yet: that is "up to date", not a failure.
            if why.contains("404") {
                info.error.clear();
                info.checked = util::unix_ms() / 1000;
                save(&info);
                return info;
            }
            info.error = format!("Could not reach GitHub: {why}");
            return info;
        }
        Err(e) => {
            info.error = format!("Could not run curl.exe: {e}");
            return info;
        }
    };
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&body) else {
        info.error = "GitHub sent an answer Glint could not read".into();
        return info;
    };
    let asset_url = |name: &str| {
        json["assets"]
            .as_array()
            .and_then(|list| list.iter().find(|a| a["name"].as_str() == Some(name)))
            .and_then(|a| a["browser_download_url"].as_str())
            .unwrap_or("")
            .to_string()
    };
    info.latest = json["tag_name"].as_str().unwrap_or("").trim_start_matches(['v', 'V']).to_string();
    info.notes = json["body"].as_str().unwrap_or("").chars().take(4000).collect();
    info.page = json["html_url"].as_str().unwrap_or("").to_string();
    info.url = asset_url(ASSET);
    info.sha_url = asset_url(&format!("{ASSET}.sha256"));
    let zip = json["assets"].as_array().and_then(|list| list.iter().find(|a| a["name"].as_str() == Some(ASSET)));
    info.size = zip.and_then(|a| a["size"].as_u64()).unwrap_or(0);
    info.digest = zip.and_then(|a| a["digest"].as_str()).unwrap_or("").to_string();
    decide(&mut info);
    if info.blocked == "no-file" {
        util::log(&format!("update: Glint {} has no {PLATFORM} download ({ASSET}) yet", info.latest));
    }
    info.checked = util::unix_ms() / 1000;
    info.error.clear();
    save(&info);
    info
}

#[cfg(not(windows))]
pub(crate) fn sha256(file: &Path) -> Option<String> {
    let mut c = std::process::Command::new(crate::plat::which(&["sha256sum"])?);
    crate::plat::clean_env(&mut c);
    let out = c.arg(file).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    String::from_utf8_lossy(&out.stdout).split_whitespace().next().map(str::to_lowercase).filter(|l| l.len() == 64 && l.chars().all(|c| c.is_ascii_hexdigit()))
}

#[cfg(windows)]
pub(crate) fn sha256(file: &Path) -> Option<String> {
    let out = util::hidden_cmd(Path::new("certutil.exe")).arg("-hashfile").arg(file).arg("SHA256").stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().replace(' ', "").to_lowercase())
        .find(|l| l.len() == 64 && l.chars().all(|c| c.is_ascii_hexdigit()))
}

fn check_download(want: &str, got: Option<&str>) -> Result<(), String> {
    if want.len() != 64 {
        return Err("The update's checksum could not be fetched, so it was not installed. Try again in a moment.".into());
    }
    match got {
        None => Err("The download could not be checked, so it was not installed".into()),
        Some(g) if g != want => Err("The download does not match its checksum, so it was not installed".into()),
        Some(_) => Ok(()),
    }
}

/// Download the release in `info` and put its files in place of the ones in
/// `dir` (the folder of the running Glint.exe). Files in use cannot be
/// overwritten on Windows but can be renamed, so each old file becomes
/// `<name>.old` (removed at the next start) and the new one takes its name.
/// `progress` gets 0..100 while downloading. Does not restart anything.
pub fn install_into(info: &UpdateInfo, dir: &Path, progress: &mut dyn FnMut(f32)) -> Result<(), String> {
    if crate::store::ON {
        return Err(crate::store::NOT_HERE.into());
    }
    if info.url.is_empty() {
        return Err(format!("This release has no download for {PLATFORM} yet"));
    }
    if !info.url.starts_with("https://github.com/") {
        return Err("The download address is not on github.com".into());
    }
    let _turn = wait_turn(progress);
    // The running program holds the old file, so a second swap would fail.
    if in_place() {
        return Ok(());
    }
    let progress = &mut |pct: f32| {
        *running() = Some(pct);
        progress(pct);
    };
    let work = util::tmp_dir().join(format!("update-{}", util::new_id()));
    fs::create_dir_all(&work).map_err(|e| format!("Cannot create a temporary folder: {e}"))?;
    let result = (|| {
        let zip = work.join(ASSET);
        progress(1.0);
        let started = std::time::Instant::now();
        let mut shown = 1.0f32;
        let parallel = rangedl::fetch(&curl, &info.url, &zip, &work, info.size, &mut |part| {
            shown = shown.max(1.0 + 89.0 * part);
            progress(shown);
        });
        match parallel {
            Ok(bytes) => util::log(&format!("update: downloaded {bytes} bytes in {} pieces, {} at a time, in {} ms", rangedl::pieces(bytes).len(), rangedl::PARALLEL, started.elapsed().as_millis())),
            Err(why) => {
                util::log(&format!("update: downloading in one piece ({why})"));
                let _ = fs::remove_file(&zip);
                let mut child = curl().args(["--max-time", "600", "-o"]).arg(&zip).arg(&info.url).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not run curl.exe: {e}"))?;
                // curl reports nothing useful when silent, and the size may not be known here, so
                // the bar creeps towards 90 % and jumps when the download ends.
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break,
                        Ok(None) => {
                            std::thread::sleep(std::time::Duration::from_millis(250));
                            shown += (90.0 - shown) * 0.08;
                            progress(shown);
                        }
                        Err(e) => return Err(format!("Download failed: {e}")),
                    }
                }
                let out = child.wait_with_output().map_err(|e| format!("Download failed: {e}"))?;
                if !out.status.success() || !zip.is_file() {
                    return Err(format!("Download failed: {}", util::last_lines(&out.stderr, 1)));
                }
            }
        }
        let got = fs::metadata(&zip).map(|m| m.len()).unwrap_or(0);
        if info.size > 0 && got != info.size {
            return Err(format!("The download is incomplete ({got} of {} bytes), so it was not installed", info.size));
        }
        progress(92.0);

        let listed = info.digest.strip_prefix("sha256:").unwrap_or("").to_lowercase();
        let from_file = !info.sha_url.is_empty() && info.sha_url.starts_with("https://github.com/");
        let want = if from_file { curl().args(["--max-time", "30"]).arg(&info.sha_url).stderr(Stdio::null()).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).to_string()).unwrap_or_default() } else { String::new() };
        let want = want.split_whitespace().next().unwrap_or("").to_lowercase();
        let want = if want.len() == 64 { want } else { listed };
        check_download(&want, sha256(&zip).as_deref())?;

        // Linux: the download is the program itself (an AppImage). It takes the running one's
        // place in one step; the running copy keeps its own file until it ends.
        #[cfg(not(windows))]
        {
            use std::os::unix::fs::PermissionsExt;
            let target = own_program(dir);
            if std::env::var_os("APPIMAGE").is_none() {
                return Err("This copy of Glint was installed from a package: update it with your system's package manager".into());
            }
            if got < 1_000_000 {
                return Err("The update could not be read".into());
            }
            let beside = target.with_extension("new");
            fs::copy(&zip, &beside).map_err(|e| format!("Could not write beside {}: {e}", target.display()))?;
            let swap = fs::set_permissions(&beside, fs::Permissions::from_mode(0o755)).and_then(|_| fs::rename(&beside, &target));
            if let Err(e) = swap {
                let _ = fs::remove_file(&beside);
                return Err(format!("Could not replace {}: {e}", target.display()));
            }
            progress(100.0);
            return Ok(());
        }
        #[cfg(windows)]
        {
        let unpack = |into: &Path, skip: &[&str]| -> Result<bool, String> {
            fs::create_dir_all(into).map_err(|e| format!("Cannot unpack the update: {e}"))?;
            let mut tar = util::hidden_cmd(Path::new("tar.exe"));
            for name in skip {
                tar.args(["--exclude", name]);
            }
            Ok(tar.arg("-xf").arg(&zip).arg("-C").arg(into).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false))
        };
        let mut unpacked = work.join("new");
        let mut ok = unpack(&unpacked, &[])?;
        if !ok {
            util::log(&format!("update: the zip did not unpack; trying without {}", OPTIONAL.join(" and ")));
            unpacked = work.join("new-needed");
            ok = unpack(&unpacked, &OPTIONAL)?;
        }
        let new_exe = unpacked.join("Glint.exe");
        if !ok || fs::metadata(&new_exe).map(|m| m.len()).unwrap_or(0) < 1_000_000 {
            return Err("The update could not be unpacked".into());
        }
        progress(96.0);

        let files: Vec<PathBuf> = fs::read_dir(&unpacked).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
        let swapped = swap_in(&files, dir)?;
        if let Err(e) = start_check(&dir.join("Glint.exe")) {
            util::log(&format!("update: Glint {} does not start here, so it was undone: {e}", info.latest));
            put_back(&swapped);
            return Err(E_NO_START.into());
        }
        *SWAPPED.lock().unwrap_or_else(|e| e.into_inner()) = swapped;
        IN_PLACE.store(true, std::sync::atomic::Ordering::SeqCst);
        progress(100.0);
        Ok(())
        }
    })();
    let _ = fs::remove_dir_all(&work);
    result
}

static RUNNING: Mutex<Option<f32>> = Mutex::new(None);

fn running() -> MutexGuard<'static, Option<f32>> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

struct Turn;

impl Drop for Turn {
    fn drop(&mut self) {
        *running() = None;
    }
}

fn wait_turn(progress: &mut dyn FnMut(f32)) -> Turn {
    loop {
        let other = {
            let mut now = running();
            let other = *now;
            if other.is_none() {
                *now = Some(0.0);
            }
            other
        };
        let Some(pct) = other else { return Turn };
        progress(pct);
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Files of the zip that Glint runs without: an antivirus program that blocks one of these does not
/// stop the update.
#[cfg(any(windows, test))]
const OPTIONAL: [&str; 2] = ["GlintSetup.exe", "THIRD_PARTY_LICENSES.txt"];

/// Tries for a while: an antivirus program that is still reading a new file keeps its name taken.
fn put_back(swapped: &[(PathBuf, PathBuf)]) {
    for (target, old) in swapped.iter().rev() {
        let mut tries = 0;
        while let Err(e) = fs::rename(old, target) {
            tries += 1;
            if tries == 10 {
                util::log(&format!("update: could not put {} back: {e}", target.display()));
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }
}

/// Like `fs::copy`, but the file is on the disk when it returns, so a power cut right after an
/// update does not leave a damaged Glint.exe.
#[cfg(any(windows, test))]
fn copy_flushed(from: &Path, to: &Path) -> std::io::Result<()> {
    let (mut from, mut to) = (fs::File::open(from)?, fs::File::create(to)?);
    std::io::copy(&mut from, &mut to)?;
    to.sync_all()
}

/// `Glint.exe --start-check` ends at once. Keep it in every release: the version before runs the
/// new one with it, and a Glint without it would open its window during an automatic update.
pub const START_CHECK: &str = "--start-check";
pub const E_NO_START: &str = "The new version could not be started, so Glint was not updated. An antivirus program may have blocked it.";

/// Runs a new Glint.exe once, from its final place: antivirus rules and exclusions go by folder.
/// Refuses it only when Windows does not start it or it ends with an error, three times in a row
/// (a scanner can hold a new file for a moment). A wrong refusal would stop every later update, so
/// no answer in time counts as started: that is a slow PC, or a Glint without this argument.
#[cfg(any(windows, test))]
fn start_check(exe: &Path) -> Result<(), String> {
    let mut last = start_once(exe, Duration::from_secs(15));
    for _ in 0..2 {
        if last.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_secs(1));
        last = start_once(exe, Duration::from_secs(15));
    }
    last
}

#[cfg(any(windows, test))]
fn start_once(exe: &Path, wait: Duration) -> Result<(), String> {
    let mut child = std::process::Command::new(exe).arg(START_CHECK).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => return Ok(()),
            Ok(Some(s)) => return Err(format!("it ended with {s}")),
            Ok(None) if started.elapsed() < wait => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                util::log(&format!("update: the new Glint started but gave no answer in {} s; going on", wait.as_secs()));
                let _ = child.kill();
                return Ok(());
            }
        }
    }
}

#[cfg(any(windows, test))]
fn swap_in(files: &[PathBuf], dir: &Path) -> Result<Vec<(PathBuf, PathBuf)>, String> {
    let mut swapped: Vec<(PathBuf, PathBuf)> = Vec::new();
    for src in files {
        let Some(name) = src.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
        let pair = (dir.join(&name), dir.join(format!("{name}.old")));
        let had = pair.0.exists();
        let mut moved = false;
        let step = (|| -> std::io::Result<()> {
            if had {
                let _ = fs::remove_file(&pair.1);
                fs::rename(&pair.0, &pair.1)?;
                moved = true;
            }
            copy_flushed(src, &pair.0)
        })();
        let Err(e) = step else {
            if had {
                swapped.push(pair);
            }
            continue;
        };
        if moved {
            put_back(&[pair]);
        } else if !had {
            let _ = fs::remove_file(&pair.0);
        }
        if OPTIONAL.contains(&name.as_str()) {
            util::log(&format!("update: goes on without the new {name}: {e}"));
            continue;
        }
        put_back(&swapped);
        return Err(format!("Could not replace {name}: {e}"));
    }
    Ok(swapped)
}

pub fn cleanup() {
    if crate::store::ON {
        return;
    }
    let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) else { return };
    tidy_old(&dir);
}

/// Every file of the release zip (release.ps1). A name missing here leaves its `.old` file behind.
const SHIPPED: [&str; 4] = ["Glint.exe", "WebView2Loader.dll", "GlintSetup.exe", "THIRD_PARTY_LICENSES.txt"];

/// Removes the replaced files of the last update, or puts one back whose new file is gone (an
/// antivirus program took it). Any other `.old` file in the folder is the player's.
fn tidy_old(dir: &Path) {
    for name in SHIPPED {
        let old = dir.join(format!("{name}.old"));
        if !old.is_file() {
            continue;
        }
        let target = dir.join(name);
        let _ = if target.exists() { fs::remove_file(&old) } else { fs::rename(&old, &target) };
    }
}

pub const AFTER_UPDATE: &str = "--after-update";
const OLD_COPY_MAX_MS: u32 = 20_000;

fn relaunch_cmd(exe: &Path, minimized: bool, recording: Option<bool>) -> std::process::Command {
    let mut c = std::process::Command::new(exe);
    c.arg(AFTER_UPDATE).arg(std::process::id().to_string());
    if minimized {
        c.arg("--minimized");
    }
    match recording {
        Some(true) => {
            c.arg(REC_ON);
        }
        Some(false) => {
            c.arg(REC_OFF);
        }
        None => {}
    }
    if let Some(dir) = exe.parent() {
        c.current_dir(dir);
    }
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(not(windows))]
    crate::plat::clean_env(&mut c);
    c
}

pub fn relaunch(exe: &Path, minimized: bool, recording: Option<bool>) -> std::io::Result<()> {
    relaunch_cmd(exe, minimized, recording).spawn().map(|_| ()).inspect_err(|e| util::log(&format!("update: could not start {}: {e}", exe.display())))
}

pub const REC_ON: &str = "--rec-on";
pub const REC_OFF: &str = "--rec-off";

pub fn rec_override(args: &[String]) -> Option<bool> {
    if args.iter().any(|a| a == REC_ON) {
        Some(true)
    } else if args.iter().any(|a| a == REC_OFF) {
        Some(false)
    } else {
        None
    }
}

static WORKING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
pub struct Working;
pub fn working() -> Working {
    WORKING.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    Working
}
impl Drop for Working {
    fn drop(&mut self) {
        WORKING.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}
/// An update this run has put in place; it takes effect at the next start.
static IN_PLACE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

static SWAPPED: std::sync::Mutex<Vec<(PathBuf, PathBuf)>> = std::sync::Mutex::new(Vec::new());

pub fn undo_swap() {
    put_back(&std::mem::take(&mut *SWAPPED.lock().unwrap_or_else(|e| e.into_inner())));
    IN_PLACE.store(false, std::sync::atomic::Ordering::SeqCst);
}

pub fn in_place() -> bool {
    IN_PLACE.load(std::sync::atomic::Ordering::SeqCst)
}

pub fn working_now() -> usize {
    WORKING.load(std::sync::atomic::Ordering::SeqCst)
}

pub const AUTO_CALM_MINUTES: u32 = 3;

#[derive(Clone, Debug, Default)]
pub struct AutoState {
    pub enabled: bool,
    pub available: bool,
    pub window_open: bool,
    pub game: Option<String>,
    pub connected: bool,
    pub jobs: usize,
    pub working: usize,
}

pub fn auto_blocker(s: &AutoState) -> Option<String> {
    if !s.enabled {
        return Some("automatic updates are off".into());
    }
    if !s.available {
        return Some("no update is waiting".into());
    }
    if let Some(game) = &s.game {
        return Some(format!("a game is running ({game})"));
    }
    if s.window_open {
        return Some("Glint's window is open".into());
    }
    if s.connected {
        return Some("a jam, a stream or the studio runs in the window".into());
    }
    if s.jobs > 0 {
        return Some(format!("{} job(s) in the renders list", s.jobs));
    }
    if s.working > 0 {
        return Some("an export, import or install is running".into());
    }
    None
}

pub fn wait_for_old_copy(args: &[String]) {
    let Some(pid) = args.iter().position(|a| a == AFTER_UPDATE).and_then(|i| args.get(i + 1)).and_then(|p| p.parse::<u32>().ok()) else { return };
    if pid == 0 || pid == std::process::id() {
        return;
    }
    if !crate::win::wait_for_exit(pid, OLD_COPY_MAX_MS) {
        util::log(&format!("update: the old copy (process {pid}) did not end in {} s; starting anyway", OLD_COPY_MAX_MS / 1000));
    }
    std::thread::sleep(std::time::Duration::from_millis(150));
}

pub fn self_test(report_path: &str) {
    let mut lines: Vec<String> = Vec::new();
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        let _ = fs::write(report_path, "FAIL GLINT_DATA_DIR is not set\n");
        return;
    }
    let game_note;
    {
        let mut check = |name: &str, ok: bool| lines.push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));
        check("version order", newer("0.2.0", "0.1.9") && newer("2.0.0", "0.1.79") && newer("v2.0.0", "0.1.9") && newer("v1.0.0", "0.9.9") && newer("0.1.10", "0.1.9") && !newer("0.1.0", "0.1.0") && !newer("0.1", "0.1.0") && !newer("", "0.1.0") && newer("1.2.3-beta", "1.2.2"));
        check("a download is installed only when it was checked against the release's checksum", {
            let h = "a".repeat(64);
            check_download(&h, Some(&h)).is_ok() && check_download(&h, Some(&"b".repeat(64))).is_err() && check_download(&h, None).is_err() && check_download("", Some(&h)).is_err()
        });
        check("a newer release without this system's file is not offered", blocked_why(true, false, false, true) == "no-file" && blocked_why(true, true, false, true).is_empty() && blocked_why(false, false, false, true).is_empty() && blocked_why(true, true, false, false) == "package" && blocked_why(true, true, true, true) == "private");
        check("a saved check of a release without this file is not offered after a restart", {
            let mut i = UpdateInfo { latest: "999.0.0".into(), current: "0.1.0".into(), ..Default::default() };
            decide(&mut i);
            !i.available && !i.blocked.is_empty()
        });
        check("nothing is due right after a check", !due(&UpdateInfo { checked: util::unix_ms() / 1000, ..Default::default() }) && due(&UpdateInfo::default()));

        let ranged = "HTTP/1.1 302 Found\r\nLocation: x\r\n\r\nHTTP/1.1 206 Partial Content\r\ncontent-range: bytes 0-0/9000000\r\n\r\n";
        check("a ranged answer gives the file's length", rangedl::total_from_headers(ranged) == Some(9_000_000));
        check("an answer without ranges gives none", rangedl::total_from_headers("HTTP/1.1 200 OK\r\nContent-Length: 9000000\r\n\r\n").is_none() && rangedl::total_from_headers("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-0/*\r\n\r\n").is_none() && rangedl::total_from_headers("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-0/5\r\n\r\nHTTP/1.1 200 OK\r\n\r\n").is_none());
        let cut = rangedl::pieces(9_000_000);
        check("the pieces cover the file once, in order", cut.len() == 3 && cut[0] == (0, rangedl::PIECE_BYTES - 1) && cut[2] == (2 * rangedl::PIECE_BYTES, 8_999_999) && cut.windows(2).all(|w| w[0].1 + 1 == w[1].0) && rangedl::pieces(rangedl::PIECE_BYTES).len() == 1);

        let me = std::env::current_exe().unwrap_or_default();
        let cmd = relaunch_cmd(&me, false, None);
        let args_of = |c: &std::process::Command| c.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<String>>();
        let cmd_args = args_of(&cmd);
        check("the restart starts Glint.exe itself, with this process's id", cmd.get_program() == me.as_os_str() && cmd_args == [AFTER_UPDATE.to_string(), std::process::id().to_string()]);
        let pid = std::process::id().to_string();
        check("an automatic restart stays in the tray and keeps clipping on", args_of(&relaunch_cmd(&me, true, Some(true))) == [AFTER_UPDATE, pid.as_str(), "--minimized", REC_ON]);
        check("a restart while clipping was paused keeps it paused", args_of(&relaunch_cmd(&me, false, Some(false))) == [AFTER_UPDATE, pid.as_str(), REC_OFF]);
        let a = |list: &[&str]| list.iter().map(|x| x.to_string()).collect::<Vec<String>>();
        check("the new copy reads whether clipping was on", rec_override(&a(&[AFTER_UPDATE, "1", REC_ON])) == Some(true) && rec_override(&a(&["--minimized", REC_OFF])) == Some(false) && rec_override(&a(&["--minimized"])).is_none());

        let ready = AutoState { enabled: true, available: true, ..Default::default() };
        check("automatic install: goes ahead when nothing is in the way", auto_blocker(&ready).is_none());
        check("automatic install: not with the setting off", auto_blocker(&AutoState { enabled: false, ..ready.clone() }).is_some());
        check("automatic install: not without an update", auto_blocker(&AutoState { available: false, ..ready.clone() }).is_some());
        let in_game = auto_blocker(&AutoState { game: Some("Overwatch".into()), ..ready.clone() });
        check("automatic install: never while a game is running", in_game.as_deref().is_some_and(|w| w.contains("Overwatch")));
        check("automatic install: a game wins over everything else", auto_blocker(&AutoState { game: Some("osu!".into()), window_open: true, jobs: 2, working: 1, ..ready.clone() }).is_some_and(|w| w.contains("osu!")));
        check("automatic install: not while the window is open", auto_blocker(&AutoState { window_open: true, ..ready.clone() }).is_some());
        check("automatic install: not while a jam, a stream or the studio needs the hidden window", auto_blocker(&AutoState { connected: true, ..ready.clone() }).is_some());
        check("automatic install: not while a render or compression is queued", auto_blocker(&AutoState { jobs: 1, ..ready.clone() }).is_some());
        check("automatic install: not during an export or import", auto_blocker(&AutoState { working: 1, ..ready.clone() }).is_some());
        {
            let before = working_now();
            let w = working();
            let during = working_now();
            drop(w);
            check("work under way is counted and released", during == before + 1 && working_now() == before);
        }
        let seen = [crate::games::Game { name: "My Indie Game".into(), exe: r"D:\Stuff\indie\Game.exe".into(), ..Default::default() }];
        let g = |paths: &[&str]| crate::games::game_among(&a(paths), &seen);
        check("a game from the table is found among the running programs", g(&[r"C:\Windows\explorer.exe", r"C:\Riot Games\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe"]).as_deref() == Some("Valorant"));
        check("a game Glint has seen being played is found by its program", g(&[r"d:\stuff\indie\game.exe"]).as_deref() == Some("My Indie Game"));
        check("a program inside a game store's folder counts as a game", g(&[r"E:\SteamLibrary\steamapps\common\Some New Game\SomeNewGame.exe"]).is_some());
        check("launchers, helpers and everyday programs are not games", g(&[r"C:\Program Files (x86)\Steam\steam.exe", r"C:\Program Files\Epic Games\Launcher\Engine\Binaries\Win64\EpicWebHelper.exe", r"C:\Program Files\Epic Games\Launcher\Portal\Binaries\Win64\EpicGamesLauncher.exe", r"C:\Users\x\AppData\Local\Discord\app-1.0\Discord.exe", r"C:\Program Files\Mozilla Firefox\firefox.exe", r"E:\SteamLibrary\steamapps\common\Some New Game\UnityCrashHandler64.exe", r"C:\Program Files\Java\bin\javaw.exe"]).is_none());
        check("Minecraft in Java is found by its folder", g(&[r"C:\Users\x\AppData\Roaming\.minecraft\runtime\java-runtime\bin\javaw.exe"]).as_deref() == Some("Minecraft"));
        check("no programs, no game", g(&[]).is_none());
        check("a Linux path: a Proton game in a Steam folder is a game, by its name", g(&["/usr/bin/plasmashell", "/home/u/.local/share/Steam/steamapps/common/Some New Game/SomeNewGame.exe"]).as_deref() == Some("SomeNewGame"));
        check("a Linux path: Minecraft in Java is found by its folder", g(&["/home/u/.minecraft/runtime/java-runtime/bin/java"]).as_deref() == Some("Minecraft"));
        check("a Linux path: Steam's own helpers are not games", g(&["/home/u/.local/share/Steam/ubuntu12_64/steamwebhelper", "/home/u/.local/share/Steam/steamapps/common/Proton 9.0 (Beta)/files/bin/wineserver"]).is_none());
        let started = std::time::Instant::now();
        let procs = crate::win::process_paths();
        let now = crate::games::game_among(&procs, &[]);
        check(&format!("the running programs can be listed ({} programs in {} ms)", procs.len(), started.elapsed().as_millis()), procs.len() > 10 && (cfg!(not(windows)) || procs.iter().any(|p| p.to_lowercase().ends_with("explorer.exe"))));
        game_note = format!("INFO a game running on this PC now: {}", now.as_deref().unwrap_or("none"));
        #[cfg(windows)]
        {
            check("the start check: this Glint.exe answers", start_check(&me).is_ok());
            let broken = PathBuf::from(format!("{report_path}.not-a-program.exe"));
            let _ = fs::write(&broken, b"not a program");
            check("the start check: a file that is not a program is refused", start_check(&broken).is_err());
            let _ = fs::remove_file(&broken);
        }
        check("the restart runs in Glint's folder", cmd.get_current_dir() == me.parent());
        #[cfg(windows)]
        let sleeper = || util::hidden_cmd(Path::new("cmd.exe")).args(["/c", "ping -n 3 127.0.0.1 >nul"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        #[cfg(not(windows))]
        let sleeper = || util::hidden_cmd(Path::new("sleep")).arg("2").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
        match sleeper() {
            Ok(mut old) => {
                check("a running process is not reported as ended", !crate::win::wait_for_exit(old.id(), 100) && crate::win::process_alive(old.id()));
                let probe = PathBuf::from(format!("{report_path}.after-update.txt"));
                let _ = fs::remove_file(&probe);
                let started = std::time::Instant::now();
                let ran = std::process::Command::new(&me).arg(AFTER_UPDATE).arg(old.id().to_string()).arg("--memory-test").arg(&probe).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false);
                let waited = started.elapsed().as_millis();
                let old_gone = !crate::win::process_alive(old.id());
                check(&format!("the new copy started only after the old one ended (waited {waited} ms)"), ran && old_gone && probe.is_file() && waited >= 1000);
                let _ = old.kill();
                let _ = old.wait();
                let _ = fs::remove_file(&probe);
            }
            Err(e) => check(&format!("a stand-in process could be started ({e})"), false),
        }
        let started = std::time::Instant::now();
        wait_for_old_copy(&[AFTER_UPDATE.to_string(), "4294967290".to_string()]);
        wait_for_old_copy(&[AFTER_UPDATE.to_string(), std::process::id().to_string()]);
        wait_for_old_copy(&[AFTER_UPDATE.to_string()]);
        wait_for_old_copy(&["--minimized".to_string()]);
        check("no wait for a process that is gone, for itself, or without an id", started.elapsed().as_millis() < 2000);
    }
    lines.push(game_note);
    let info = check();
    lines.push(format!("INFO check: current={} latest={:?} available={} url={} sha={} error={:?}", info.current, info.latest, info.available, !info.url.is_empty(), !info.sha_url.is_empty(), info.error));
    lines.push(format!("{} the check reached GitHub", if info.error.is_empty() { "PASS" } else { "FAIL" }));
    lines.push(format!("{} the state was saved", if load().checked == info.checked && info.checked > 0 { "PASS" } else { "FAIL" }));
    if !info.url.is_empty() && std::env::var_os("GLINT_UPDATE_TEST_INSTALL").is_some() {
        let exe = std::env::current_exe().unwrap_or_default();
        let dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
        let before = fs::metadata(&exe).map(|m| m.len()).unwrap_or(0);
        let mut last = 0f32;
        let mut steady = true;
        let res = install_into(&info, &dir, &mut |p| {
            steady &= p >= last;
            last = p;
        });
        lines.push(format!("{} install: {res:?}", if res.is_ok() { "PASS" } else { "FAIL" }));
        lines.push(format!("{} progress rose to 100", if steady && last >= 100.0 { "PASS" } else { "FAIL" }));
        let old = dir.join(format!("{}.old", exe.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
        lines.push(format!("{} the running exe was kept as .old ({} bytes)", if fs::metadata(&old).map(|m| m.len()).unwrap_or(0) == before && before > 0 { "PASS" } else { "FAIL" }, before));
        lines.push(format!("{} a new Glint.exe is in place", if fs::metadata(dir.join("Glint.exe")).map(|m| m.len() > 1_000_000).unwrap_or(false) { "PASS" } else { "FAIL" }));
        lines.push(format!("{} WebView2Loader.dll is in place", if dir.join("WebView2Loader.dll").is_file() { "PASS" } else { "FAIL" }));
    }
    let _ = fs::write(report_path, lines.join("\n") + "\n");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("glint-update-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(dir: &Path, name: &str) -> String {
        fs::read_to_string(dir.join(name)).unwrap_or_default()
    }

    fn update_with(name: &str, missing: &str) -> (PathBuf, Vec<PathBuf>) {
        let dir = folder(name);
        fs::create_dir_all(dir.join("new")).unwrap();
        for file in SHIPPED {
            fs::write(dir.join(file), "old").unwrap();
            if file != missing {
                fs::write(dir.join("new").join(file), "new").unwrap();
            }
        }
        let files = SHIPPED.iter().map(|n| dir.join("new").join(n)).collect();
        (dir, files)
    }

    #[test]
    fn an_automatic_update_waits_only_for_what_is_going_on() {
        let ready = AutoState { enabled: true, available: true, ..Default::default() };
        assert_eq!(auto_blocker(&ready), None);
        for held in [
            AutoState { window_open: true, ..ready.clone() },
            AutoState { game: Some("osu!".into()), ..ready.clone() },
            AutoState { connected: true, ..ready.clone() },
            AutoState { jobs: 1, ..ready.clone() },
            AutoState { working: 1, ..ready.clone() },
        ] {
            assert!(auto_blocker(&held).is_some(), "{held:?}");
        }
    }

    #[test]
    fn a_blocked_installer_does_not_stop_the_update() {
        let (dir, files) = update_with("optional", "GlintSetup.exe");
        let swapped = swap_in(&files, &dir).unwrap();
        assert_eq!(swapped.len(), 3);
        assert_eq!(["Glint.exe", "WebView2Loader.dll", "GlintSetup.exe", "Glint.exe.old"].map(|n| read(&dir, n)), ["new", "new", "old", "old"]);
        assert!(!dir.join("GlintSetup.exe.old").exists());
        put_back(&swapped);
        assert!(SHIPPED.iter().all(|n| read(&dir, n) == "old" && !dir.join(format!("{n}.old")).exists()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_blocked_program_file_puts_everything_back() {
        let (dir, files) = update_with("needed", "WebView2Loader.dll");
        assert!(swap_in(&files, &dir).is_err_and(|e| e.contains("WebView2Loader.dll")));
        assert!(SHIPPED.iter().all(|n| read(&dir, n) == "old" && !dir.join(format!("{n}.old")).exists()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_was_not_there_before_leaves_no_half_copy() {
        let (dir, files) = update_with("fresh", "GlintSetup.exe");
        fs::remove_file(dir.join("GlintSetup.exe")).unwrap();
        assert!(swap_in(&files, &dir).is_ok());
        assert!(!dir.join("GlintSetup.exe").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_program_is_refused_only_when_it_does_not_start() {
        let dir = folder("start");
        let broken = dir.join("broken.exe");
        fs::write(&broken, "not a program").unwrap();
        assert!(start_check(&broken).is_err());
        assert!(start_check(&dir.join("gone.exe")).is_err());
        #[cfg(unix)]
        {
            assert!(start_check(Path::new("/bin/true")).is_ok());
            assert!(start_check(Path::new("/bin/false")).is_err());
            use std::os::unix::fs::PermissionsExt;
            let open = dir.join("open");
            fs::write(&open, "#!/bin/sh\nexec sleep 5\n").unwrap();
            fs::set_permissions(&open, fs::Permissions::from_mode(0o755)).unwrap();
            let started = std::time::Instant::now();
            assert!(start_once(&open, Duration::from_millis(300)).is_ok());
            assert!(started.elapsed() >= Duration::from_millis(300));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_second_install_waits_and_shows_the_first_ones_progress() {
        let first = wait_turn(&mut |_| panic!("nothing runs yet"));
        *running() = Some(40.0);
        let second = std::thread::spawn(|| {
            let mut shown = Vec::new();
            let _turn = wait_turn(&mut |pct| shown.push(pct));
            shown
        });
        std::thread::sleep(Duration::from_millis(400));
        assert!(!second.is_finished());
        drop(first);
        let shown = second.join().unwrap();
        assert!(!shown.is_empty() && shown.iter().all(|p| *p == 40.0));
        assert!(running().is_none());
    }

    #[test]
    fn cleanup_leaves_the_players_own_files() {
        let dir = folder("tidy");
        for name in ["Glint.exe", "Glint.exe.old", "config.old", "save.dat.old", "GlintSetup.exe.old"] {
            fs::write(dir.join(name), name).unwrap();
        }
        tidy_old(&dir);
        assert_eq!(read(&dir, "Glint.exe"), "Glint.exe");
        assert!(!dir.join("Glint.exe.old").exists());
        assert!(dir.join("config.old").exists() && dir.join("save.dat.old").exists());
        assert_eq!(read(&dir, "GlintSetup.exe"), "GlintSetup.exe.old");
        assert!(!dir.join("GlintSetup.exe.old").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
