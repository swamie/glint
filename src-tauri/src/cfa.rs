use crate::settings::Settings;
use crate::util;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
#[cfg(windows)]
use winreg::RegKey;

const KEYS: [&str; 2] = [
    r"SOFTWARE\Policies\Microsoft\Windows Defender\Windows Defender Exploit Guard\Controlled Folder Access",
    r"SOFTWARE\Microsoft\Windows Defender\Windows Defender Exploit Guard\Controlled Folder Access",
];

pub const BLOCKED: &str = "Windows Security blocked saving to this folder (Controlled folder access). Allow Glint in Windows Security.";
pub const KEPT: &str = "Windows Security blocked the clips folder. The clip is in Glint's own folder.";

static SEEN: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
fn keys(sub: &str) -> Vec<RegKey> {
    KEYS.iter().filter_map(|k| RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey(if sub.is_empty() { k.to_string() } else { format!(r"{k}\{sub}") }).ok()).collect()
}

#[cfg(windows)]
pub fn mode() -> Option<u32> {
    keys("").iter().find_map(|k| k.get_value::<u32, _>("EnableControlledFolderAccess").ok())
}

#[cfg(not(windows))]
pub fn mode() -> Option<u32> {
    Some(0)
}

#[cfg(not(windows))]
fn listed(_sub: &str) -> Option<Vec<String>> {
    Some(Vec::new())
}

pub fn on() -> bool {
    mode() == Some(1)
}

#[cfg(windows)]
fn listed(sub: &str) -> Option<Vec<String>> {
    let found = keys(sub);
    if found.is_empty() {
        return None;
    }
    Some(found.iter().flat_map(|k| k.enum_values().filter_map(Result::ok).map(|(name, _)| name).collect::<Vec<_>>()).collect())
}

fn norm(p: &str) -> String {
    let p = p.trim().replace('/', "\\").to_lowercase();
    p.strip_prefix(r"\\?\").unwrap_or(&p).trim_end_matches('\\').to_string()
}

fn under(path: &str, root: &str) -> bool {
    let (path, root) = (norm(path), norm(root));
    !root.is_empty() && (path == root || path.starts_with(&format!("{root}\\")))
}

fn expand(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(a) = rest.find('%') {
        let Some(b) = rest[a + 1..].find('%') else { break };
        let name = &rest[a + 1..a + 1 + b];
        out.push_str(&rest[..a]);
        match std::env::var(name) {
            Ok(v) if !name.is_empty() => out.push_str(&v),
            _ => out.push_str(&rest[a..a + b + 2]),
        }
        rest = &rest[a + b + 2..];
    }
    out + rest
}

pub fn protected_folders() -> Vec<String> {
    const NAMES: [&str; 6] = ["Documents", "Pictures", "Videos", "Music", "Favorites", "Desktop"];
    let mut out = Vec::new();
    for var in ["USERPROFILE", "PUBLIC"] {
        if let Ok(root) = std::env::var(var) {
            out.extend(NAMES.iter().map(|n| format!("{root}\\{n}")));
        }
    }
    #[cfg(windows)]
    if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") {
        for name in ["Personal", "My Pictures", "My Video", "My Music", "Favorites", "Desktop"] {
            if let Ok(v) = k.get_value::<String, _>(name) {
                out.push(expand(&v));
            }
        }
    }
    out.extend(listed("ProtectedFolders").unwrap_or_default());
    out
}

fn protects_in(path: &Path, folders: &[String]) -> bool {
    let p = path.to_string_lossy();
    folders.iter().any(|f| under(&p, f))
}

pub fn protects(path: &Path) -> bool {
    protects_in(path, &protected_folders())
}

fn stage_dir() -> PathBuf {
    let d = util::tmp_dir().join("stage");
    let _ = fs::create_dir_all(&d);
    d
}

pub fn stage(dest: &Path) -> PathBuf {
    if !on() || !dest.is_absolute() || !protects(dest) {
        return dest.to_path_buf();
    }
    let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "out.mp4".into());
    stage_dir().join(format!("{}-{name}", util::new_id()))
}

pub fn land(staged: &Path, dest: &Path) -> std::io::Result<()> {
    if staged == dest {
        return Ok(());
    }
    util::move_file(staged, dest).inspect_err(|e| {
        SEEN.store(true, Ordering::SeqCst);
        util::log(&format!("controlled folder access: Glint could not move {} to {}: {e}", staged.display(), dest.display()));
    })
}

/// Outside Glint's data folders: up to 2.6.0, removing Glint deletes those whole.
pub fn kept_dir() -> PathBuf {
    match std::env::var_os("USERPROFILE") {
        Some(d) if std::env::var_os("GLINT_DATA_DIR").is_none() => PathBuf::from(d).join("Glint Clips"),
        _ => util::data_dir().join("clips"),
    }
}

/// Where the kept clips were up to Glint 2.5.
pub fn old_kept_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").filter(|_| std::env::var_os("GLINT_DATA_DIR").is_none()).map(|d| PathBuf::from(d).join("Glint").join("clips"))
}

/// In one of Glint's data folders.
pub fn goes_with_glint(path: &str) -> bool {
    let local = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Glint"));
    #[cfg(windows)]
    let package = crate::store::home();
    #[cfg(not(windows))]
    let package = None;
    [Some(util::data_dir()), local, package].into_iter().flatten().any(|d| under(path, &d.to_string_lossy()))
}

pub fn is_kept(path: &str) -> bool {
    under(path, &kept_dir().to_string_lossy())
}

pub fn keep(staged: &Path, base: &str, ext: &str) -> Result<PathBuf, String> {
    let dir = kept_dir();
    let moved = fs::create_dir_all(&dir).and_then(|_| {
        let to = crate::clip::reserve_path(&dir, base, ext);
        util::move_file(staged, &to).map(|_| to)
    });
    match moved {
        Ok(to) => {
            util::log(&format!("controlled folder access: the clip was kept in {}", to.display()));
            Ok(to)
        }
        Err(e) => {
            util::log(&format!("controlled folder access: the clip could not be kept either, it is still at {}: {e}", staged.display()));
            Err(BLOCKED.into())
        }
    }
}

fn explain_with(err: String, dest: &Path, mode: Option<u32>, folders: &[String]) -> String {
    let denied = err.to_lowercase().contains("denied");
    if denied && mode.map_or(true, |m| m == 1) && protects_in(dest, folders) {
        BLOCKED.into()
    } else {
        err
    }
}

pub fn explain(err: String, dest: &Path) -> String {
    let out = explain_with(err, dest, mode(), &protected_folders());
    if out == BLOCKED {
        SEEN.store(true, Ordering::SeqCst);
        util::log(&format!("controlled folder access: writing {} was refused", dest.display()));
    }
    out
}

#[derive(serde::Serialize, Default, Clone, Debug)]
pub struct Status {
    pub glint: String,
    pub ffmpeg: String,
    pub glint_allowed: bool,
    pub ffmpeg_allowed: bool,
    pub seen: bool,
    pub needed: bool,
}

fn status_with(mode: Option<u32>, folders: &[String], allowed: Option<&[String]>, clips_dir: &str, glint: &str, ffmpeg: &str, seen: bool) -> Status {
    let is_allowed = |exe: &str| !exe.is_empty() && allowed.is_some_and(|a| a.iter().any(|x| norm(x) == norm(exe)));
    let on = mode == Some(1);
    let protected = protects_in(Path::new(clips_dir), folders);
    let mut st = Status {
        glint: glint.to_string(),
        ffmpeg: ffmpeg.to_string(),
        glint_allowed: is_allowed(glint),
        ffmpeg_allowed: is_allowed(ffmpeg),
        seen,
        ..Default::default()
    };
    let all = st.glint_allowed && (ffmpeg.is_empty() || st.ffmpeg_allowed);
    st.needed = !all && ((on && protected && allowed.is_some()) || seen);
    st
}

pub fn status(s: &Settings) -> Status {
    let glint = std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let allowed = listed("AllowedApplications");
    status_with(mode(), &protected_folders(), allowed.as_deref(), &s.clips_dir, &glint, &ffmpeg, SEEN.load(Ordering::SeqCst))
}

pub fn open_settings() -> Result<(), String> {
    #[cfg(windows)]
    return std::process::Command::new("explorer").arg("windowsdefender://ransomwareprotection").spawn().map(|_| ()).map_err(|e| e.to_string());
    #[cfg(not(windows))]
    return Err("Linux has no Controlled folder access".into());
}

/// Whole files that an earlier run of Glint finished here but did not get to move go to `kept_dir`,
/// unless `placed` knows a clip with that name and size. Half-made ones go to the Recycle Bin after a day.
pub fn rescue_staged(ffmpeg: &Path, started: u64, placed: &dyn Fn(&str, u64) -> bool) {
    for e in fs::read_dir(stage_dir()).into_iter().flatten().flatten() {
        let Ok(md) = e.metadata() else { continue };
        let Some(written) = crate::library::modified_ms(&md).filter(|at| *at < started) else { continue };
        let path = e.path();
        let staged = e.file_name().to_string_lossy().into_owned();
        let name = Path::new(staged.split_once('-').map_or(staged.as_str(), |(_, name)| name));
        if md.len() > 0 && placed(&name.to_string_lossy(), md.len()) {
            let _ = fs::remove_file(path);
            continue;
        }
        let half = md.len() == 0 || path.extension().is_some_and(|x| x == "part");
        // Without an answer from ffprobe nothing is known about the file.
        let Some(whole) = (if half { Some(false) } else { crate::library::probe(ffmpeg, &path, false).map(|p| p.width > 0) }) else { continue };
        if whole {
            let [stem, ext] = [name.file_stem(), name.extension()].map(|n| n.map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
            let _ = keep(&path, &stem, &ext);
        } else if started - written > 86_400_000 {
            util::log(&format!("controlled folder access: {} was never finished and goes to the Recycle Bin", path.display()));
            let _ = trash::delete(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders() -> Vec<String> {
        vec![r"C:\Users\v\Videos".into(), r"C:\Users\v\Documents\".into()]
    }

    #[test]
    fn protected_paths() {
        let f = folders();
        assert!(protects_in(Path::new(r"C:\Users\v\Videos\Glint\Overwatch\a.mp4"), &f));
        assert!(protects_in(Path::new(r"c:/users/V/videos"), &f));
        assert!(protects_in(Path::new(r"\\?\C:\Users\v\Documents\x.mp4"), &f));
        assert!(!protects_in(Path::new(r"C:\Users\v\Videos2\a.mp4"), &f));
        assert!(!protects_in(Path::new(r"D:\Clips\a.mp4"), &f));
        assert!(!protects_in(Path::new("NUL"), &f));
    }

    #[test]
    fn explains_only_a_refused_write_into_a_protected_folder() {
        let f = folders();
        let denied = || "Error opening output files: Permission denied".to_string();
        let video = Path::new(r"C:\Users\v\Videos\Glint\a.mp4");
        assert_eq!(explain_with(denied(), video, Some(1), &f), BLOCKED);
        assert_eq!(explain_with(denied(), video, None, &f), BLOCKED);
        assert_eq!(explain_with(denied(), video, Some(0), &f), denied());
        assert_eq!(explain_with(denied(), video, Some(2), &f), denied());
        assert_eq!(explain_with(denied(), Path::new(r"D:\Clips\a.mp4"), Some(1), &f), denied());
        assert_eq!(explain_with("Cancelled".into(), video, Some(1), &f), "Cancelled");
    }

    #[test]
    fn status_asks_only_when_something_is_missing() {
        let f = folders();
        let (glint, ffmpeg, clips) = (r"C:\Users\v\AppData\Local\Programs\Glint\Glint.exe", r"C:\Users\v\AppData\Local\Programs\Glint\ffmpeg.exe", r"C:\Users\v\Videos\Glint");
        let none: Vec<String> = Vec::new();
        let both = vec![glint.to_uppercase(), ffmpeg.to_string()];
        assert!(status_with(Some(1), &f, Some(&none), clips, glint, ffmpeg, false).needed);
        assert!(!status_with(Some(1), &f, Some(&both), clips, glint, ffmpeg, false).needed);
        assert!(status_with(Some(1), &f, Some(&both[..1]), clips, glint, ffmpeg, false).needed);
        assert!(!status_with(Some(0), &f, Some(&none), clips, glint, ffmpeg, false).needed);
        assert!(!status_with(Some(1), &f, Some(&none), r"D:\Clips", glint, ffmpeg, false).needed);
        assert!(!status_with(Some(1), &f, None, clips, glint, ffmpeg, false).needed);
        assert!(status_with(None, &f, None, clips, glint, ffmpeg, true).needed);
    }

    #[test]
    fn expands_environment_names() {
        std::env::set_var("GLINT_CFA_TEST", r"C:\Users\v");
        assert_eq!(expand(r"%GLINT_CFA_TEST%\Videos"), r"C:\Users\v\Videos");
        assert_eq!(expand(r"C:\plain"), r"C:\plain");
        assert_eq!(expand(r"%GLINT_CFA_NOT_SET%\x"), r"%GLINT_CFA_NOT_SET%\x");
        assert_eq!(expand("50% done"), "50% done");
    }
}
