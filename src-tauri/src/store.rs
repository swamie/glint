//! The Microsoft Store version (`--features store`, store/package.ps1): Windows installs and updates
//! the package, its folder is read-only, and ffmpeg is in it.

pub const ON: bool = cfg!(feature = "store");
pub const NOT_HERE: &str = "This is not available in the Microsoft Store version of Glint.";
#[cfg(all(windows, feature = "store"))]
const TASK: windows::core::PCWSTR = windows::core::w!("GlintStartup");
#[cfg(all(windows, feature = "store"))]
const WEBVIEW2_PAGE: windows::core::PCWSTR = windows::core::w!("https://developer.microsoft.com/microsoft-edge/webview2/");

#[cfg(not(all(windows, feature = "store")))]
mod imp {
    #[cfg(windows)]
    pub fn home() -> Option<std::path::PathBuf> {
        None
    }
    pub fn bring_old_data() -> Result<(), super::OtherGlintRuns> {
        Ok(())
    }
    pub fn already_running() -> bool {
        false
    }
    pub fn startup_state() -> String {
        String::new()
    }
    pub fn started_by_windows() -> bool {
        false
    }
    pub fn webview_ready() -> bool {
        true
    }
}

#[cfg(all(windows, feature = "store"))]
mod imp {
    use super::{FirstStart, OtherGlintRuns, TASK, WEBVIEW2_PAGE};
    use crate::util;
    use std::path::PathBuf;
    use std::sync::OnceLock;
    use windows::Storage::ApplicationData;
    use windows::core::{h, Result, HSTRING, PCWSTR};
    use windows::ApplicationModel::Activation::ActivationKind;
    use windows::ApplicationModel::{AppInstance, StartupTask, StartupTaskState};

    /// The package's own folder (`%LOCALAPPDATA%\Packages\<family>\LocalCache`) by its real path. Windows
    /// redirects what a packaged app writes to AppData into it, but programs the app starts may run outside
    /// that redirection, so ffmpeg, curl and Blur would not find a file Glint names by its AppData path.
    pub fn home() -> Option<PathBuf> {
        static HOME: OnceLock<Option<PathBuf>> = OnceLock::new();
        HOME.get_or_init(|| {
            let read = || ApplicationData::Current()?.LocalCacheFolder()?.Path();
            std::thread::spawn(read).join().ok()?.ok().map(|p| PathBuf::from(p.to_os_string()))
        })
        .clone()
    }

    /// On the first start, copies the settings and clip list of a Glint installed with GlintSetup.exe.
    pub fn bring_old_data() -> std::result::Result<(), OtherGlintRuns> {
        if std::env::var_os("GLINT_DATA_DIR").is_some() {
            return Ok(());
        }
        let (Some(home), Some(roaming)) = (home(), std::env::var_os("APPDATA")) else { return Ok(()) };
        let (old, new) = (PathBuf::from(roaming).join("Glint"), home.join("Glint"));
        let to_copy = !new.exists() && old.join("settings.json").is_file();
        let its_own_test = std::env::args().any(|a| a == "--store-test");
        match super::first_start(to_copy, || already_running() && !its_own_test, started_by_windows) {
            FirstStart::GoOn => return Ok(()),
            FirstStart::Copy => {}
            FirstStart::Leave => return Err(OtherGlintRuns),
            FirstStart::Tell => {
                say(crate::lang::tr(&super::language_in(&old), super::STILL_RUNS));
                return Err(OtherGlintRuns);
            }
        }
        let part = home.join("Glint.part");
        let _ = std::fs::remove_dir_all(&part);
        let missed = super::copy_data(&old, &part, &old, &new);
        let placed = std::fs::rename(&part, &new);
        util::log(&format!("store: brought the data of the earlier Glint: {placed:?}, {} files left out", missed.len()));
        for m in missed {
            util::log(&format!("store: not copied: {m}"));
        }
        Ok(())
    }

    fn say(text: &str) {
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONINFORMATION, MB_OK, MB_SETFOREGROUND, MB_TOPMOST};
        unsafe { MessageBoxW(None, &HSTRING::from(text), h!("Glint"), MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST) };
    }

    /// Glint from GlintSetup.exe or this one: both hold the same single-instance mutex.
    pub fn already_running() -> bool {
        use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED};
        use windows::Win32::System::Threading::{OpenMutexW, SYNCHRONIZATION_SYNCHRONIZE};
        match unsafe { OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, h!("app.glint.clips-sim")) } {
            Ok(m) => unsafe { CloseHandle(m) }.is_ok(),
            Err(e) => e.code() == ERROR_ACCESS_DENIED.to_hresult(),
        }
    }

    /// `get()` on a WinRT call blocks, so every use is on a thread without a message loop.
    fn task() -> Result<StartupTask> {
        StartupTask::GetAsync(&HSTRING::from_wide(unsafe { TASK.as_wide() })?)?.get()
    }

    pub fn label(state: StartupTaskState) -> &'static str {
        match state {
            StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy => "on",
            StartupTaskState::DisabledByUser | StartupTaskState::DisabledByPolicy => "blocked",
            _ => "off",
        }
    }

    pub fn set_startup_now(on: bool) -> Result<&'static str> {
        let t = task()?;
        if on {
            Ok(label(t.RequestEnableAsync()?.get()?))
        } else {
            t.Disable()?;
            Ok(label(t.State()?))
        }
    }

    static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());

    pub fn set_startup(on: bool) {
        let run = move || {
            let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
            match set_startup_now(on) {
                Ok(now) => util::log(&format!("startup task: asked for {}, now {now}", if on { "on" } else { "off" })),
                Err(e) => util::log(&format!("startup task: {e}")),
            }
        };
        let _ = std::thread::spawn(run).join();
    }

    pub fn startup_state() -> String {
        let read = || task().and_then(|t| t.State()).map(|s| label(s).to_string()).unwrap_or_default();
        std::thread::spawn(read).join().unwrap_or_default()
    }

    pub fn started_by_windows() -> bool {
        let kind = || AppInstance::GetActivatedEventArgs().and_then(|a| a.Kind()).is_ok_and(|k| k == ActivationKind::StartupTask);
        std::thread::spawn(kind).join().unwrap_or(false)
    }

    pub fn webview_ready() -> bool {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDOK, MB_ICONINFORMATION, MB_OKCANCEL, SW_SHOWNORMAL};
        if tauri::webview_version().is_ok() {
            return true;
        }
        util::log("WebView2 is missing");
        let text = h!("Glint needs Microsoft Edge WebView2, which is missing on this PC.\n\nPress OK to open Microsoft's download page. Install the Evergreen Runtime, then start Glint again.");
        unsafe {
            if MessageBoxW(None, text, h!("Glint"), MB_OKCANCEL | MB_ICONINFORMATION) == IDOK {
                ShellExecuteW(None, windows::core::w!("open"), WEBVIEW2_PAGE, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
            }
        }
        false
    }
}

pub use imp::*;

pub struct OtherGlintRuns;

#[cfg(feature = "store")]
#[derive(Debug, PartialEq)]
enum FirstStart {
    GoOn,
    Copy,
    Leave,
    Tell,
}

#[cfg(feature = "store")]
fn first_start(to_copy: bool, running: impl FnOnce() -> bool, by_windows: impl FnOnce() -> bool) -> FirstStart {
    if !to_copy {
        FirstStart::GoOn
    } else if !running() {
        FirstStart::Copy
    } else if by_windows() {
        FirstStart::Leave
    } else {
        FirstStart::Tell
    }
}

#[cfg(feature = "store")]
const STILL_RUNS: &str = "The Glint you already have is still running. Right-click its icon next to the clock (it may be behind the ^ arrow) and choose Quit Glint, then start this Glint again.";

#[cfg(feature = "store")]
fn language_in(data: &std::path::Path) -> String {
    let text = std::fs::read_to_string(data.join("settings.json")).unwrap_or_default();
    serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|s| Some(s["language"].as_str()?.to_string())).unwrap_or_default()
}

/// Copies Glint's data folder without what is made again by itself, and points paths inside its JSON
/// files from `old` to `new`. Returns what could not be copied.
#[cfg(feature = "store")]
fn copy_data(from: &std::path::Path, to: &std::path::Path, old: &std::path::Path, new: &std::path::Path) -> Vec<String> {
    use std::fs;
    const SKIP: [&str; 6] = ["tmp", "buffer", "running", "update.json", "api.json", "dl"];
    let mut missed = Vec::new();
    let list = match fs::create_dir_all(to).and_then(|_| fs::read_dir(from)) {
        Ok(l) => l,
        Err(e) => return vec![format!("{}: {e}", from.display())],
    };
    for e in list.flatten() {
        let (path, name) = (e.path(), e.file_name().to_string_lossy().to_lowercase());
        if SKIP.contains(&name.as_str()) || name.ends_with(".log") {
            continue;
        }
        let dest = to.join(e.file_name());
        if path.is_dir() {
            missed.extend(copy_data(&path, &dest, old, new));
            continue;
        }
        let json = name.ends_with(".json");
        let copy = || {
            if !json {
                return fs::copy(&path, &dest).map(|_| ());
            }
            let inner = |p: &std::path::Path| serde_json::to_string(&format!("{}{}", p.display(), std::path::MAIN_SEPARATOR)).map(|t| t.trim_matches('"').to_string()).unwrap_or_default();
            match String::from_utf8(fs::read(&path)?) {
                Ok(text) => fs::write(&dest, text.replace(&inner(old), &inner(new))),
                Err(raw) => fs::write(&dest, raw.as_bytes()),
            }
        };
        let mut got = copy();
        for _ in 0..5 {
            if got.is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
            got = copy();
        }
        if let Err(e) = got {
            missed.push(format!("{}: {e}", path.display()));
        }
    }
    missed
}

/// Blur's installer adds a Start menu shortcut and an entry under Installed apps, or takes over those of a
/// Blur that is already there. Both would point into the package and stay behind when Glint is removed, so
/// they are put back as they were when this is dropped. reg.exe, because the package sees its own copy of HKCU.
#[cfg(all(windows, feature = "store"))]
pub struct BlurTraces {
    link: std::path::PathBuf,
    link_was: Option<Vec<u8>>,
    reg: std::path::PathBuf,
    had_entry: bool,
}

#[cfg(all(windows, feature = "store"))]
impl BlurTraces {
    const ENTRY: &'static str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{D283CF94-CD1F-432D-B4BE-0516562C258B}_is1";

    fn reg_exe(args: &[&std::ffi::OsStr]) -> bool {
        use std::process::Stdio;
        crate::util::hidden_cmd(std::path::Path::new("reg.exe")).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    }

    pub fn keep(work: &std::path::Path) -> Self {
        let link = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default()).join(r"Microsoft\Windows\Start Menu\Programs\blur.lnk");
        let reg = work.join("blur.reg");
        let had_entry = Self::reg_exe(&["export".as_ref(), Self::ENTRY.as_ref(), reg.as_ref(), "/y".as_ref()]);
        Self { link_was: std::fs::read(&link).ok(), link, reg, had_entry }
    }
}

#[cfg(all(windows, feature = "store"))]
impl Drop for BlurTraces {
    fn drop(&mut self) {
        Self::reg_exe(&["delete".as_ref(), Self::ENTRY.as_ref(), "/f".as_ref()]);
        let entry = !self.had_entry || Self::reg_exe(&["import".as_ref(), self.reg.as_ref()]);
        let link = match &self.link_was {
            Some(was) => std::fs::write(&self.link, was),
            None if self.link.exists() => std::fs::remove_file(&self.link),
            None => Ok(()),
        };
        if !entry || link.is_err() {
            crate::util::log(&format!("store: Blur's entry ({entry}) or shortcut ({link:?}) could not be put back"));
        }
    }
}

/// Run inside the installed package (store/test-package.ps1).
#[cfg(all(windows, feature = "store"))]
pub fn self_test(report: &str) {
    use crate::{blur, deps, settings::Settings, util};
    use windows::ApplicationModel::Package;
    use winreg::{enums::*, RegKey};
    let mut lines: Vec<String> = Vec::new();
    let mut check = |name: &str, ok: bool, extra: String| {
        lines.push(format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if extra.is_empty() { extra } else { format!(" ({extra})") }));
        let _ = std::fs::write(report, lines.join("\n"));
    };
    let full = Package::Current().and_then(|p| p.Id()).and_then(|i| i.FullName());
    check("runs with the package's identity", full.is_ok(), full.map(|n| n.to_string()).unwrap_or_else(|e| e.to_string()));

    let beside = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.to_path_buf())).unwrap_or_default();
    let s = Settings::default();
    for name in ["ffmpeg", "ffprobe"] {
        let p = util::find_exe("", name).unwrap_or_default();
        check(&format!("{name} is the package's own"), p.parent() == Some(beside.as_path()), p.display().to_string());
    }
    let items = deps::check(&s);
    for id in ["ffmpeg", "ffprobe"] {
        let it = items.iter().find(|i| i.id == id).cloned().unwrap_or_default();
        check(&format!("{id} runs and has all Glint needs"), it.state == "ok" && !it.installable, format!("{} {}", it.version, it.note));
    }
    let probe = util::data_dir().join("store-test.txt");
    let wrote = std::fs::write(&probe, "x").and_then(|_| std::fs::read_to_string(&probe));
    check("the data folder can be written", wrote.as_ref().is_ok_and(|t| t == "x"), util::data_dir().display().to_string());
    let _ = std::fs::remove_file(&probe);

    check("the data folder is the package's own", home().is_some_and(|h| util::data_dir().starts_with(h)), util::data_dir().display().to_string());
    let (made, by_curl, by_ffmpeg) = (util::tmp_dir().join("store-in.wav"), util::tmp_dir().join("store-curl.json"), util::tmp_dir().join("store-out.wav"));
    let mut wav = b"RIFF\x24\x7d\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data\0\x7d\0\0".to_vec();
    wav.resize(44 + 32000, 0);
    let _ = std::fs::write(&made, wav);
    let ff = util::hidden_cmd(&util::find_exe("", "ffmpeg").unwrap_or_default()).args(["-y", "-v", "error", "-i"]).arg(&made).arg(&by_ffmpeg).output();
    let said = ff.map(|o| String::from_utf8_lossy(&o.stderr).trim().to_string()).unwrap_or_else(|e| e.to_string());
    check("ffmpeg reads a file Glint made, and Glint reads ffmpeg's", std::fs::metadata(&by_ffmpeg).is_ok_and(|m| m.len() > 1000), said);
    let _ = crate::update::curl().args(["--max-time", "30", "-o"]).arg(&by_curl).arg("https://raw.githubusercontent.com/swamie/glint/main/plugins/index.json").status();
    check("Glint reads a file curl downloaded", std::fs::metadata(&by_curl).is_ok_and(|m| m.len() > 10), String::new());
    check("certutil reads a file Glint made", crate::update::sha256(&made).is_some(), String::new());

    let say = |r: windows::core::Result<&'static str>| r.map(str::to_string).unwrap_or_else(|e| e.to_string());
    let on = say(set_startup_now(true));
    check("the startup task turns on", on == "on", on);
    let off = say(set_startup_now(false));
    check("the startup task turns off", off == "off", off);
    crate::core::set_autostart(true);
    let run = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run").and_then(|k| k.get_value::<String, _>("Glint"));
    let me = std::env::current_exe().unwrap_or_default().to_string_lossy().to_lowercase();
    check("Start with Windows uses the task, not a Run key", !run.is_ok_and(|r| r.to_lowercase().contains(&me)) && startup_state() == "on", startup_state());
    crate::core::set_autostart(false);

    let machine = || -> Vec<String> {
        [r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"]
            .iter()
            .filter_map(|p| RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(p).ok())
            .flat_map(|k| k.enum_keys().flatten().collect::<Vec<_>>())
            .collect()
    };
    let before = machine();
    let got = deps::install("blur", &mut |_, _, _| {});
    let log = std::fs::read_to_string(util::data_dir().join("glint.log")).unwrap_or_default();
    let why: Vec<&str> = log.lines().filter(|l| l.contains("deps:")).collect();
    check("Blur installs", got.is_ok(), got.err().map(|e| format!("{e} {}", why[why.len().saturating_sub(3)..].join(" | "))).unwrap_or_default());
    let added: Vec<String> = machine().into_iter().filter(|k| !before.contains(k)).collect();
    check("Blur installs for this user only", added.is_empty(), added.join(", "));
    match blur::find(&s) {
        Some(p) => {
            let (clip, done) = (util::tmp_dir().join("store-clip.mp4"), util::tmp_dir().join("store-blur.mp4"));
            let ff = util::find_exe("", "ffmpeg").unwrap_or_default();
            let _ = util::hidden_cmd(&ff).args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=60:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p"]).arg(&clip).status();
            let cfg = blur::for_this_pc(&s.blur, &[]);
            let r = blur::render(&p, &clip, &done, &cfg, |_| {});
            check("the package's own Blur renders a clip", p.starts_with(home().unwrap_or_default()) && r.is_ok() && std::fs::metadata(&done).is_ok_and(|m| m.len() > 1000), format!("{}: {r:?}", p.display()));
        }
        None => check("blur-cli is found", false, String::new()),
    }
    let market = crate::plugins::market_probe();
    check("a marketplace file downloads and matches its checksum", market.is_ok(), market.unwrap_or_else(|e| e));
    let view = tauri::webview_version();
    check("WebView2 is found", view.is_ok(), view.unwrap_or_else(|e| e.to_string()));
}

#[cfg(all(test, feature = "store"))]
mod tests {
    use super::*;
    use crate::{deps, update, util};
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("glint-store-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn no_updates() {
        let dir = scratch("updates");
        let noted = util::data_dir().join("update.json");
        std::fs::write(&noted, r#"{"latest":"99.0.0","url":"https://example.com/x.zip"}"#).unwrap();
        let info = update::load();
        assert!(!info.available && info.latest.is_empty() && info.blocked.is_empty());
        let info = update::check(false);
        assert!(!info.available && info.error.is_empty() && info.checked == 0);
        assert!(!update::due(&update::UpdateInfo::default()));
        assert_eq!(update::install_into(&info, &dir, &mut |_| {}), Err(NOT_HERE.to_string()));
        let _ = (std::fs::remove_file(noted), std::fs::remove_dir_all(dir));
    }

    #[test]
    fn no_ffmpeg_download() {
        for id in ["ffmpeg", "ffprobe"] {
            assert_eq!(deps::install(id, &mut |_, _, _| {}), Err(NOT_HERE.to_string()));
        }
        assert!(!deps::ffmpeg_item(None).installable);
        assert!(!deps::ffprobe_item(None).installable);
        assert!(deps::blur_item(None).installable);
    }

    #[test]
    fn packaged_ffmpeg_wins() {
        let root = scratch("ffmpeg");
        let (pkg, local) = (root.join("pkg"), root.join("local"));
        for d in [&pkg, &local] {
            std::fs::create_dir_all(d).unwrap();
        }
        let file = format!("ffmpeg{}", std::env::consts::EXE_SUFFIX);
        let custom = root.join("mine.exe");
        for p in [pkg.join(&file), local.join(&file), custom.clone()] {
            std::fs::write(p, "x").unwrap();
        }
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(86400);
        std::fs::File::options().write(true).open(pkg.join(&file)).unwrap().set_modified(old).unwrap();
        assert_eq!(util::find_exe_in("", "ffmpeg", Some(&pkg), &local, &[]), Some(pkg.join(&file)));
        assert_eq!(util::find_exe_in(&custom.to_string_lossy(), "ffmpeg", Some(&pkg), &local, &[]), Some(custom));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn old_data_comes_along() {
        let root = scratch("old-data");
        let (old, new) = (root.join("old"), root.join("new"));
        for d in ["thumbs", "tmp", "plugin-files/subtitles/dl", "plugins/stream"] {
            std::fs::create_dir_all(old.join(d)).unwrap();
        }
        let kept = old.join("plugins").join("pic.png");
        std::fs::write(old.join("settings.json"), serde_json::json!({ "pic": kept, "clips_dir": "D:\\Clips" }).to_string()).unwrap();
        std::fs::write(old.join("library.json"), [0xff, 0xfe]).unwrap();
        for f in ["thumbs/a.jpg", "tmp/x", "plugin-files/subtitles/dl/model", "plugins/stream/stream.js", "update.json", "glint.log"] {
            std::fs::write(old.join(f), "x").unwrap();
        }
        assert!(copy_data(&old, &new, &old, &new).is_empty());
        let s: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(new.join("settings.json")).unwrap()).unwrap();
        assert_eq!(s, serde_json::json!({ "pic": new.join("plugins").join("pic.png"), "clips_dir": "D:\\Clips" }));
        assert_eq!(std::fs::read(new.join("library.json")).unwrap(), [0xff, 0xfe]);
        for f in ["thumbs/a.jpg", "plugins/stream/stream.js"] {
            assert!(new.join(f).is_file(), "{f}");
        }
        for f in ["tmp", "plugin-files/subtitles/dl", "update.json", "glint.log"] {
            assert!(!new.join(f).exists() && old.join(f).exists(), "{f}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn nothing_is_copied_while_the_other_glint_runs() {
        let start = |to_copy, running, by_windows| first_start(to_copy, || running, || by_windows);
        assert_eq!(start(true, false, false), FirstStart::Copy);
        assert_eq!(start(true, false, true), FirstStart::Copy);
        assert_eq!(start(true, true, false), FirstStart::Tell);
        assert_eq!(start(true, true, true), FirstStart::Leave, "a start by Windows shows no box");
        for (running, by_windows) in [(false, false), (true, false), (true, true)] {
            assert_eq!(start(false, running, by_windows), FirstStart::GoOn, "copied before, or nothing to copy");
        }
    }

    #[test]
    fn the_box_speaks_the_language_of_the_other_glint() {
        let dir = scratch("language");
        assert_eq!(language_in(&dir), "");
        for (settings, lang) in [(r#"{"language":"ko"}"#, "ko"), (r#"{"language":"el"}"#, "el"), ("{}", ""), ("half {", "")] {
            std::fs::write(dir.join("settings.json"), settings).unwrap();
            assert_eq!(language_in(&dir), lang);
        }
        assert_eq!(crate::lang::tr("", STILL_RUNS), STILL_RUNS);
        for lang in ["ko", "el"] {
            assert_ne!(crate::lang::tr(lang, STILL_RUNS), STILL_RUNS, "{lang}");
            assert!(crate::lang::tr(lang, STILL_RUNS).contains(crate::lang::tr(lang, "Quit Glint")), "{lang}: names the tray menu's own entry");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(windows)]
    #[test]
    fn startup_labels() {
        use windows::ApplicationModel::StartupTaskState as S;
        assert_eq!([S::Enabled, S::EnabledByPolicy, S::Disabled, S::DisabledByUser, S::DisabledByPolicy].map(label), ["on", "on", "off", "blocked", "blocked"]);
    }
}
