use crate::rangedl;
use crate::signed;
use crate::trial;
use crate::relname::release_name;
use crate::{util, vername};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

/// The public repository that holds the source and the releases. Its name must not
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
    pub current_name: String,
    pub latest_name: String,
    pub available: bool,
    pub notes: String,
    pub url: String,
    pub sha_url: String,
    pub sig_url: String,
    pub size: u64,
    pub digest: String,
    pub page: String,
    pub checked: u64,
    pub error: String,
    pub blocked: String,
    pub platform: String,
    pub skipped: String,
    pub skipped_name: String,
    pub undone_at: u64,
}

fn file() -> PathBuf {
    util::data_dir().join("update.json")
}

fn saved() -> UpdateInfo {
    fs::read_to_string(file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

pub fn load() -> UpdateInfo {
    let mut info = saved();
    info.current = env!("CARGO_PKG_VERSION").to_string();
    forget_undo_of_older(&mut info);
    if crate::store::ON {
        info = UpdateInfo { current: info.current, ..Default::default() };
    }
    decide(&mut info);
    info
}

/// Glint 2.7.1 does not know `skipped`: it installs what it saved here, and asks GitHub again 20 hours
/// after `checked`. With an empty answer from the future it leaves the undone version alone for a while.
const OLD_VERSIONS_WAIT: u64 = 3 * 24 * 3600;

#[cfg(any(windows, test))]
fn after_undo(was: &UpdateInfo, version: &str, now: u64) -> UpdateInfo {
    let name = if was.latest == version && !was.latest_name.is_empty() { was.latest_name.clone() } else { vername::of(version) };
    UpdateInfo { current: was.current.clone(), skipped: version.into(), skipped_name: name, undone_at: now, checked: now + OLD_VERSIONS_WAIT, ..Default::default() }
}

pub fn wanted_by_itself(info: &UpdateInfo) -> bool {
    info.available && parts(&info.latest) != parts(&info.skipped)
}

fn forget_undo_of_older(info: &mut UpdateInfo) {
    if !newer(&info.skipped, &info.current) {
        info.skipped.clear();
        info.skipped_name.clear();
        info.undone_at = 0;
    }
}

fn name_of(real: &str, title: &str) -> String {
    vername::known(real).map_or_else(|| release_name(title, real), String::from)
}

fn decide(info: &mut UpdateInfo) {
    info.current_name = vername::of(&info.current);
    if info.latest_name.is_empty() {
        info.latest_name = vername::of(&info.latest);
    }
    info.platform = PLATFORM.to_string();
    info.blocked = blocked_why(newer(&info.latest, &info.current), !info.url.is_empty(), private_build(), self_updating()).to_string();
    info.available = newer(&info.latest, &info.current) && info.blocked.is_empty();
}

pub fn why_not_now(now: &UpdateInfo) -> Option<String> {
    if !now.error.is_empty() {
        Some(now.error.clone())
    } else if !wanted_by_itself(now) {
        Some("GitHub has no newer version for this copy any more".into())
    } else {
        None
    }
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
        let _ = util::write_atomic(&file(), t);
    }
}

pub fn due(info: &UpdateInfo) -> bool {
    let now = util::unix_ms() / 1000;
    !crate::store::ON && (now >= info.checked + CHECK_EVERY || info.checked > now)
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

/// `None`: GitHub answers 404 for a repository without a release.
fn ask_github(what: &str) -> Result<Option<Value>, String> {
    let out = curl()
        .args(["--max-time", "20", "-H", "Accept: application/vnd.github+json"])
        .arg(format!("https://api.github.com/repos/{REPO}/{what}"))
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not run curl.exe: {e}"))?;
    if !out.status.success() {
        let why = util::last_lines(&out.stderr, 1);
        return if why.contains("404") { Ok(None) } else { Err(format!("Could not reach GitHub: {why}")) };
    }
    serde_json::from_slice(&out.stdout).map(Some).map_err(|_| "GitHub sent an answer Glint could not read".into())
}

fn asset<'a>(release: &'a Value, name: &str) -> Option<&'a Value> {
    release["assets"].as_array()?.iter().find(|a| a["name"].as_str() == Some(name))
}

fn version_of(release: &Value) -> &str {
    release["tag_name"].as_str().unwrap_or("").trim_start_matches(['v', 'V'])
}

fn pick(latest: Option<Value>, all: Option<&Value>) -> Option<Value> {
    let plain = |v: &str| v.split('.').count() == 3 && v.split('.').all(|p| p.parse::<u32>().is_ok());
    let early = all
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|r| r["prerelease"] == true && r["draft"] != true && plain(version_of(r)) && asset(r, ASSET).is_some())
        .max_by_key(|r| parts(version_of(r)));
    match (latest, early) {
        (Some(l), Some(e)) if !newer(version_of(e), version_of(&l)) => Some(l),
        (l, e) => e.cloned().or(l),
    }
}

fn read_release(info: &mut UpdateInfo, json: &Value) {
    let asset_url = |name: &str| asset(json, name).and_then(|a| a["browser_download_url"].as_str()).unwrap_or("").to_string();
    info.latest = version_of(json).to_string();
    info.latest_name = name_of(&info.latest, json["name"].as_str().unwrap_or(""));
    info.notes = json["body"].as_str().unwrap_or("").chars().take(4000).collect();
    info.page = json["html_url"].as_str().unwrap_or("").to_string();
    info.url = asset_url(ASSET);
    info.sha_url = asset_url(&format!("{ASSET}.sha256"));
    info.sig_url = asset_url(&format!("{ASSET}{}", signed::ENDING));
    let zip = asset(json, ASSET);
    info.size = zip.and_then(|a| a["size"].as_u64()).unwrap_or(0);
    info.digest = zip.and_then(|a| a["digest"].as_str()).unwrap_or("").to_string();
}

pub fn check(early: bool) -> UpdateInfo {
    let mut info = load();
    if crate::store::ON {
        return info;
    }
    let answer = ask_github("releases/latest").and_then(|latest| Ok(pick(latest, if early { ask_github("releases?per_page=10")? } else { None }.as_ref())));
    let json = match answer {
        Ok(Some(json)) => json,
        Ok(None) => {
            info = UpdateInfo { current: info.current, skipped: info.skipped, skipped_name: info.skipped_name, undone_at: info.undone_at, checked: util::unix_ms() / 1000, ..Default::default() };
            decide(&mut info);
            save(&info);
            return info;
        }
        Err(e) => {
            info.error = e;
            return info;
        }
    };
    read_release(&mut info, &json);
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

pub(crate) fn fetch_signature(url: &str) -> Result<Option<String>, String> {
    let out = curl().args(["--max-time", "30"]).arg(url).stderr(Stdio::piped()).output().map_err(|e| format!("Could not run curl.exe: {e}"))?;
    if out.status.success() {
        return Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()));
    }
    let why = util::last_lines(&out.stderr, 1);
    if why.contains("404") { Ok(None) } else { Err(why) }
}

fn check_signature(info: &UpdateInfo, zip: &Path) -> Result<(), String> {
    let rules = signed::Rules::built_in();
    let signature = if rules.on() && !info.sig_url.is_empty() {
        let got = if info.sig_url.starts_with("https://github.com/") { fetch_signature(&info.sig_url) } else { Err("its address is not on github.com".into()) };
        let text = got.and_then(|s| s.ok_or("it is not there".into())).map_err(|why| {
            util::log(&format!("update: the signature of Glint {} could not be downloaded: {why}", info.latest));
            signed::E_UPDATE_FETCH
        })?;
        Some(text)
    } else {
        None
    };
    let file = fs::read(zip).map_err(|e| format!("The download could not be read: {e}"))?;
    match rules.update(&file, signature.as_deref(), ASSET, &info.latest) {
        Ok(note) => util::log(&format!("update: {note}")),
        Err(why) => {
            util::log(&format!("update: Glint {} is refused: {why}", info.latest));
            return Err(signed::E_UPDATE.into());
        }
    }
    Ok(())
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
        check_signature(info, &zip)?;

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
            util::log(&format!("update: the zip did not unpack; trying without {}", trial::OPTIONAL.join(" and ")));
            unpacked = work.join("new-needed");
            ok = unpack(&unpacked, &trial::OPTIONAL)?;
        }
        let new_exe = unpacked.join("Glint.exe");
        if !ok || fs::metadata(&new_exe).map(|m| m.len()).unwrap_or(0) < 1_000_000 {
            return Err("The update could not be unpacked".into());
        }
        progress(96.0);

        let files: Vec<PathBuf> = fs::read_dir(&unpacked).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
        let swapped = trial::swap_in(&files, dir, &info.current, &info.latest)?;
        if let Err(e) = start_check(&dir.join("Glint.exe")) {
            util::log(&format!("update: Glint {} does not start here, so it was undone: {e}", info.latest));
            trial::take_back(dir, swapped);
            return Err(E_NO_START.into());
        }
        *SWAPPED.lock().unwrap_or_else(|e| e.into_inner()) = Some((dir.to_path_buf(), swapped));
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

#[cfg_attr(not(windows), allow(dead_code))]
enum Trial {
    Watched(PathBuf),
    LeftAlone,
}

static TRIAL: std::sync::OnceLock<Trial> = std::sync::OnceLock::new();

fn watched() -> Option<&'static Path> {
    match TRIAL.get() {
        Some(Trial::Watched(dir)) => Some(dir),
        _ => None,
    }
}

#[cfg(any(windows, test))]
fn real_start(args: &[String]) -> bool {
    use crate::comeback::{AFTER_WINDOWS, BACK};
    args.iter().filter(|a| a.starts_with("--")).all(|a| [AFTER_UPDATE, "--minimized", "--clip", REC_ON, REC_OFF, BACK, AFTER_WINDOWS].contains(&a.as_str()))
}

#[cfg(windows)]
pub fn start_trial(args: &[String]) -> bool {
    if crate::store::ON || !real_start(args) {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    if !exe.file_name().is_some_and(|n| n.eq_ignore_ascii_case("Glint.exe")) {
        return false;
    }
    let Some(dir) = exe.parent().filter(|d| d.join("Glint.exe.old").is_file() || d.join(trial::STATE).is_file()) else { return false };
    let me = env!("CARGO_PKG_VERSION");
    let was = saved();
    let expected = was.latest == me && newer(me, &was.current);
    let start = trial::Start {
        me: me.into(),
        pid: std::process::id(),
        boot: (util::unix_ms() - crate::win::ms_since_boot()) / 1000,
        second_copy: crate::win::mutex_exists(concat!(env!("GLINT_IDENTIFIER"), "-sim")) || trial::run_of(dir).is_some_and(|pid| pid != std::process::id() && crate::win::process_alive(pid) && crate::win::exe_of(pid).is_some_and(|p| util::same_path(Path::new(&p), &exe))),
        updated: expected || args.iter().any(|a| a == AFTER_UPDATE),
        from: if expected { was.current.clone() } else { String::new() },
    };
    let mut skip = |version: Option<&str>| save(&version.map_or_else(|| was.clone(), |v| after_undo(&was, v, util::unix_ms() / 1000)));
    let mut start_old = || relaunch(&own_program(dir), args.iter().any(|a| a == "--minimized"), rec_override(args));
    let mine = match trial::start(dir, &start, &mut skip, &mut start_old) {
        trial::Started::WentBack => return true,
        trial::Started::Watched => Trial::Watched(dir.to_path_buf()),
        trial::Started::LeftAlone => Trial::LeftAlone,
        trial::Started::Normal(undone) => {
            if let Some(v) = undone.filter(|v| *v != was.skipped) {
                skip(Some(&v));
            }
            return false;
        }
    };
    let _ = TRIAL.set(mine);
    false
}

#[cfg(not(windows))]
pub fn start_trial(_args: &[String]) -> bool {
    false
}

#[cfg(windows)]
pub fn name_in_installed_apps() {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    if crate::store::ON || private_build() {
        return;
    }
    let Ok(key) = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Glint", KEY_READ | KEY_WRITE) else { return };
    let text = |name: &str| key.get_value::<String, _>(name).unwrap_or_default();
    let here = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    let name = vername::of(vername::REAL);
    if here.is_some_and(|d| util::same_path(&d, Path::new(&text("InstallLocation")))) && text("DisplayVersion") != name {
        let _ = key.set_value("DisplayVersion", &name);
    }
}

pub fn on_trial() -> bool {
    watched().is_some()
}

pub fn trial_over(up_secs: u64, page: trial::Page) -> bool {
    watched().is_none_or(|dir| trial::look(dir, std::process::id(), up_secs, page))
}

pub fn closed(by_windows: bool) {
    if let Some(dir) = watched() {
        trial::closed(dir, std::process::id(), by_windows);
    }
}

pub fn crashed() {
    if let Some(dir) = watched() {
        trial::crashed(dir, std::process::id());
    }
}

pub fn cleanup() {
    if crate::store::ON || TRIAL.get().is_some() {
        return;
    }
    let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) else { return };
    trial::tidy(&dir);
}

pub const AFTER_UPDATE: &str = "--after-update";
/// Longer than all that a Glint which quits still finishes (`RunEvent::Exit`).
const OLD_COPY_MAX_MS: u32 = 60_000;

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

static SWAPPED: Mutex<Option<(PathBuf, trial::Swapped)>> = Mutex::new(None);

pub fn undo_swap() {
    if let Some((dir, swapped)) = SWAPPED.lock().unwrap_or_else(|e| e.into_inner()).take() {
        trial::take_back(&dir, swapped);
    }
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
            check("the time since the PC started can be read, and a mutex that nobody made is not found", crate::win::ms_since_boot() > 0 && !crate::win::mutex_exists("glint-no-such-mutex"));
            check("the start check: this Glint.exe answers", start_check(&me).is_ok());
            let broken = PathBuf::from(format!("{report_path}.not-a-program.exe"));
            let _ = fs::write(&broken, b"not a program");
            check("the start check: a file that is not a program is refused", start_check(&broken).is_err());
            let _ = fs::remove_file(&broken);
        }
        for (name, ok) in trial::check::cases(&util::tmp_dir().join("update-trial")) {
            check(&format!("trial: {name}"), ok);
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
    let early = check(true);
    lines.push(format!("{} the check for new versions early reached GitHub: latest={:?}", if early.error.is_empty() { "PASS" } else { "FAIL" }, early.latest));
    let info = check(false);
    lines.push(format!("INFO check: current={} latest={:?} available={} url={} sha={} signature={} error={:?}", info.current, info.latest, info.available, !info.url.is_empty(), !info.sha_url.is_empty(), !info.sig_url.is_empty(), info.error));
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

    #[test]
    fn a_start_that_goes_on_with_a_stream_counts_for_the_trial() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        assert!(real_start(&args(&["--minimized", crate::comeback::BACK])) && real_start(&args(&[crate::comeback::AFTER_WINDOWS])));
        assert!(!real_start(&args(&["--naming-test", "out.txt"])));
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
    fn a_new_program_is_refused_only_when_it_does_not_start() {
        // As in Glint: without it Windows shows a box about the broken program and waits for a click.
        crate::session::quiet_errors();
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
    fn the_undo_message_ends_with_a_newer_version() {
        let after = |current: &str| {
            let mut info = UpdateInfo { current: current.into(), skipped: "2.8.0".into(), undone_at: 7, ..Default::default() };
            forget_undo_of_older(&mut info);
            (info.skipped, info.undone_at)
        };
        assert_eq!(after("2.7.2"), ("2.8.0".to_string(), 7));
        assert_eq!(after("2.8.0"), (String::new(), 0));
        assert_eq!(after("2.8.1"), (String::new(), 0));
    }

    #[test]
    fn an_undone_version_is_skipped_and_a_higher_one_is_not() {
        let info = |latest: &str| UpdateInfo { current: "2.7.2".into(), latest: latest.into(), skipped: "2.8.0".into(), available: newer(latest, "2.7.2"), ..Default::default() };
        assert!(!wanted_by_itself(&info("2.8.0")));
        assert!(!wanted_by_itself(&info("2.7.2")));
        assert!(wanted_by_itself(&info("2.8.1")));
        assert!(wanted_by_itself(&info("2.7.3")), "the fix after 2.8.0 was withdrawn can have a lower number");
        assert!(wanted_by_itself(&UpdateInfo { skipped: String::new(), ..info("2.8.0") }));
    }

    #[test]
    fn only_testers_get_pre_releases() {
        let release = |tag: &str, pre: bool, file: &str| serde_json::json!({ "tag_name": tag, "prerelease": pre, "draft": false, "assets": [{ "name": file }] });
        let normal = |tag: &str| release(tag, false, ASSET);
        let pre = |tag: &str| release(tag, true, ASSET);
        let got = |latest: Option<Value>, list: &[Value]| pick(latest, Some(&Value::from(list.to_vec()))).map(|r| r["tag_name"].as_str().unwrap().to_string()).unwrap_or_default();
        let now = || Some(normal("v2.7.2"));

        assert_eq!(pick(now(), None).unwrap()["tag_name"], "v2.7.2", "everybody else");
        assert_eq!(got(now(), &[pre("v2.8.0"), normal("v2.7.2")]), "v2.8.0");
        assert_eq!(got(now(), &[pre("v2.7.9"), pre("v2.7.10"), normal("v2.7.2")]), "v2.7.10");
        assert_eq!(got(now(), &[pre("v2.7.0"), normal("v2.7.2")]), "v2.7.2");
        assert_eq!(got(now(), &[pre("v2.8.0-beta.1"), pre("nightly"), pre("v2.8")]), "v2.7.2", "a suffix would leave testers behind when 2.8.0 comes");
        assert_eq!(got(now(), &[release("v2.8.0", true, "GlintSetup.exe"), pre("v2.7.3")]), "v2.7.3", "2.8.0 is still being uploaded");
        assert_eq!(got(now(), &[normal("v2.8.0"), normal("v2.7.2")]), "v2.7.2", "2.8.0 was withdrawn by making 2.7.2 the latest again");
        assert_eq!(got(Some(normal("v2.8.0")), &[normal("v2.8.0")]), "v2.8.0", "made the normal release: the same number, so a tester has it already");
        assert_eq!(got(None, &[pre("v2.8.0")]), "v2.8.0");
        assert_eq!(got(None, &[]), "");
        assert_eq!(got(now(), &[]), "v2.7.2");
        assert!(!newer("2.7.2", "2.8.0"), "with the setting off again, a tester stays until something higher is out");
    }

    fn release_files(names: &[&str]) -> Value {
        let files: Vec<Value> = names.iter().map(|n| serde_json::json!({ "name": n, "size": 1000 + n.len(), "digest": format!("sha256:{n}"), "browser_download_url": format!("https://github.com/x/{n}") })).collect();
        serde_json::json!({ "tag_name": "v2.8.0", "body": "Notes", "html_url": "https://github.com/x", "assets": files })
    }

    #[test]
    fn the_signature_is_found_by_its_exact_name() {
        let signature = format!("{ASSET}.minisig");
        let read = |names: &[&str]| {
            let mut info = UpdateInfo::default();
            read_release(&mut info, &release_files(names));
            info
        };
        let info = read(&["GlintSetup.exe.minisig", &signature, ASSET]);
        assert_eq!((info.url, info.sig_url), (format!("https://github.com/x/{ASSET}"), format!("https://github.com/x/{signature}")));
        assert_eq!(read(&["GlintSetup.exe.minisig", ASSET]).sig_url, "");
    }

    #[test]
    fn a_release_that_is_gone_is_not_installed() {
        let answer = |latest: &str, url: &str| {
            let mut i = UpdateInfo { current: "2.7.2".into(), latest: latest.into(), url: url.into(), ..Default::default() };
            decide(&mut i);
            if cfg!(not(windows)) && i.blocked == "package" {
                (i.blocked, i.available) = (String::new(), true);
            }
            i
        };
        let found = answer("2.8.0", "https://github.com/x");
        assert_eq!(why_not_now(&found), None);
        for gone in [
            answer("2.7.1", "https://github.com/x"),
            answer("2.7.2", "https://github.com/x"),
            answer("", ""),
            UpdateInfo { error: "Could not reach GitHub".into(), ..found.clone() },
            UpdateInfo { skipped: "2.8.0".into(), ..found.clone() },
        ] {
            assert!(why_not_now(&gone).is_some(), "{gone:?}");
        }
    }

    #[test]
    fn a_new_version_has_the_name_of_its_release() {
        assert_eq!(name_of("99.0.0", "Glint 3.0.0"), "3.0.0", "this copy cannot know it");
        assert_eq!(name_of("99.0.0", "Big release"), "99.0.0");
        assert_eq!(name_of("2.7.1", "Glint 2.7.1"), "2.1.0", "a release from before the names");
        let mut old = UpdateInfo { current: "2.7.1".into(), latest: "2.7.1".into(), ..Default::default() };
        decide(&mut old);
        assert_eq!((old.current_name.as_str(), old.latest_name.as_str()), ("2.1.0", "2.1.0"), "what 2.7.1 saved holds no names");
        let was = UpdateInfo { current: "2.7.2".into(), latest: "99.0.0".into(), latest_name: "3.0.0".into(), ..Default::default() };
        assert_eq!(after_undo(&was, "99.0.0", 5).skipped_name, "3.0.0");
        assert_eq!(after_undo(&was, "2.7.1", 5).skipped_name, "2.1.0");
    }

    #[test]
    #[cfg(not(feature = "store"))]
    fn an_older_glint_finds_no_update_in_what_an_undo_leaves() {
        let now = util::unix_ms() / 1000;
        let was = UpdateInfo { current: "2.7.1".into(), latest: "2.8.0".into(), url: "https://github.com/x".into(), checked: now, available: true, ..Default::default() };
        let left = after_undo(&was, "2.8.0", now);
        assert!(left.latest.is_empty() && left.url.is_empty() && !left.available);
        assert!(now < left.checked + CHECK_EVERY, "2.7.1 does not ask GitHub at once");
        assert!(due(&left), "a Glint that knows what to skip does");
    }
}
