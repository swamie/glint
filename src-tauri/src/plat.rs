use std::path::{Path, PathBuf};
use std::process::Command;

pub const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

pub trait CommandExt {
    fn creation_flags(&mut self, flags: u32) -> &mut Command;
    fn raw_arg(&mut self, arg: impl AsRef<std::ffi::OsStr>) -> &mut Command;
}

impl CommandExt for Command {
    fn creation_flags(&mut self, flags: u32) -> &mut Command {
        if flags & BELOW_NORMAL_PRIORITY_CLASS != 0 {
            use std::os::unix::process::CommandExt as _;
            // Only async-signal-safe calls between fork and exec.
            unsafe {
                self.pre_exec(|| {
                    libc::setpriority(libc::PRIO_PROCESS, 0, 10);
                    Ok(())
                });
            }
        }
        self
    }

    fn raw_arg(&mut self, arg: impl AsRef<std::ffi::OsStr>) -> &mut Command {
        self.arg(arg)
    }
}

pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| "/".into()))
}

pub fn xdg(var: &str, fallback: &str) -> PathBuf {
    match std::env::var_os(var).map(PathBuf::from) {
        Some(p) if p.is_absolute() => p,
        _ => home().join(fallback),
    }
}

pub fn user_dir(kind: &str) -> PathBuf {
    let key = format!("XDG_{kind}_DIR");
    if let Ok(txt) = std::fs::read_to_string(xdg("XDG_CONFIG_HOME", ".config").join("user-dirs.dirs")) {
        for line in txt.lines() {
            let Some(v) = line.trim().strip_prefix(&key).and_then(|r| r.trim_start().strip_prefix('=')) else { continue };
            let v = v.trim().trim_matches('"');
            let p = match v.strip_prefix("$HOME") {
                Some(rest) => home().join(rest.trim_start_matches('/')),
                None => PathBuf::from(v),
            };
            if p.is_absolute() && p != home() {
                return p;
            }
        }
    }
    home().join(match kind {
        "VIDEOS" => "Videos",
        "DOCUMENTS" => "Documents",
        "MUSIC" => "Music",
        "PICTURES" => "Pictures",
        "DOWNLOAD" => "Downloads",
        _ => "Desktop",
    })
}

pub fn wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty()) && std::env::var("GLINT_FORCE_X11").map_or(true, |v| v != "1")
}

pub fn x11() -> bool {
    std::env::var_os("DISPLAY").is_some_and(|v| !v.is_empty())
}

pub fn which(names: &[&str]) -> Option<PathBuf> {
    let dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    names.iter().find_map(|n| dirs.iter().map(|d| d.join(n)).find(|p| p.is_file()))
}

pub fn free_space(p: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).ok()?;
    let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statvfs(c.as_ptr(), &mut s) } == 0).then(|| s.f_bavail as u64 * s.f_frsize as u64)
}

pub fn open(target: impl AsRef<std::ffi::OsStr>) -> Result<(), String> {
    let mut c = Command::new("xdg-open");
    c.arg(target).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    clean_env(&mut c);
    c.spawn().map(|_| ()).map_err(|e| format!("xdg-open: {e}"))
}

/// Inside an AppImage the loader variables point into the image: a program of the system started
/// with them can load the wrong libraries. Children that are desktop programs get them removed.
pub fn clean_env(c: &mut Command) {
    for (name, value) in cleaned_env(std::env::vars_os().collect(), image_dir()) {
        match value {
            Some(v) => c.env(name, v),
            None => c.env_remove(name),
        };
    }
}

fn image_dir() -> Option<std::ffi::OsString> {
    if let Some(d) = std::env::var_os("APPDIR").filter(|d| !d.is_empty()) {
        return Some(d);
    }
    let exe = std::env::current_exe().ok()?;
    let root = exe.parent()?.parent()?.parent()?;
    let s = root.to_string_lossy();
    (s.contains("/.mount_") || s.ends_with("squashfs-root")).then(|| root.as_os_str().to_owned())
}

pub fn cleaned_env(vars: Vec<(std::ffi::OsString, std::ffi::OsString)>, appdir: Option<std::ffi::OsString>) -> Vec<(std::ffi::OsString, Option<std::ffi::OsString>)> {
    let Some(appdir) = appdir.map(|a| a.to_string_lossy().trim_end_matches('/').to_string()).filter(|a| !a.is_empty()) else { return Vec::new() };
    let mut out = Vec::new();
    for (name, value) in vars {
        let n = name.to_string_lossy();
        if matches!(n.as_ref(), "APPDIR" | "APPIMAGE" | "OWD" | "ARGV0") {
            continue;
        }
        let v = value.to_string_lossy();
        if matches!(n.as_ref(), "LD_LIBRARY_PATH" | "LD_PRELOAD") || n.starts_with("GST_PLUGIN") || n.starts_with("GST_REGISTRY") || n.starts_with("GST_PTP") {
            let kept: Vec<&str> = v.split(':').filter(|e| !e.is_empty() && !e.starts_with(&appdir) && !e.contains("/.mount_") && !e.contains("/squashfs-root/")).collect();
            out.push((name.clone(), (!kept.is_empty() && n != "LD_PRELOAD" && !n.starts_with("GST_")).then(|| kept.join(":").into())));
        } else if v.contains(&appdir) {
            let kept: Vec<&str> = v.split(':').filter(|e| !e.starts_with(&appdir)).collect();
            out.push((name.clone(), (!kept.is_empty()).then(|| kept.join(":").into())));
        }
    }
    out
}

/// Copy text to the clipboard through the desktop's own tool (it keeps the text after Glint's
/// window loses focus, which a Wayland client cannot do itself).
pub fn set_clipboard(text: &str) -> Result<(), String> {
    use std::io::Write;
    let tools: [(&str, &[&str]); 3] = [("wl-copy", &[]), ("xclip", &["-selection", "clipboard"]), ("xsel", &["--clipboard", "--input"])];
    for (tool, args) in tools {
        if (tool == "wl-copy") != wayland() {
            continue;
        }
        let Some(exe) = which(&[tool]) else { continue };
        let mut c = Command::new(exe);
        c.args(args).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        clean_env(&mut c);
        if let Ok(mut child) = c.spawn() {
            if let Some(mut si) = child.stdin.take() {
                let _ = si.write_all(text.as_bytes());
            }
            // wl-copy and xclip stay in the background to serve the text: not waited for.
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(());
        }
    }
    Err("No clipboard tool was found (wl-clipboard on Wayland, xclip on X11)".into())
}

pub fn set_clipboard_files(paths: &[PathBuf]) -> Result<(), String> {
    use std::io::Write;
    let uris: String = paths.iter().map(|p| format!("file://{}\r\n", uri_path(p))).collect();
    let (exe, args): (PathBuf, Vec<&str>) = if wayland() {
        (which(&["wl-copy"]).ok_or("wl-clipboard is not installed")?, vec!["--type", "text/uri-list"])
    } else {
        (which(&["xclip"]).ok_or("xclip is not installed")?, vec!["-selection", "clipboard", "-t", "text/uri-list"])
    };
    let mut c = Command::new(exe);
    c.args(args).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    clean_env(&mut c);
    let mut child = c.spawn().map_err(|e| e.to_string())?;
    if let Some(mut si) = child.stdin.take() {
        let _ = si.write_all(uris.as_bytes());
    }
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn uri_path(p: &Path) -> String {
    use std::os::unix::ffi::OsStrExt;
    let mut out = String::new();
    for &b in p.as_os_str().as_bytes() {
        if b.is_ascii_alphanumeric() || b"/-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn children_cpu_secs() -> f64 {
    let mut ru: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_CHILDREN, &mut ru) };
    let t = |v: libc::timeval| v.tv_sec as f64 + v.tv_usec as f64 / 1e6;
    t(ru.ru_utime) + t(ru.ru_stime)
}

pub trait MetadataExt {
    fn file_attributes(&self) -> u32;
}

impl MetadataExt for std::fs::Metadata {
    fn file_attributes(&self) -> u32 {
        if self.file_type().is_symlink() { 0x400 } else { 0 }
    }
}

pub trait OpenOptionsExt {
    fn share_mode(&mut self, mode: u32) -> &mut Self;
}

impl OpenOptionsExt for std::fs::OpenOptions {
    fn share_mode(&mut self, _mode: u32) -> &mut Self {
        self
    }
}

pub fn clipboard_text() -> String {
    let (exe, args): (Option<PathBuf>, &[&str]) = if wayland() { (which(&["wl-paste"]), &["--no-newline", "--type", "text"]) } else { (which(&["xclip"]), &["-selection", "clipboard", "-o"]) };
    let Some(exe) = exe else { return String::new() };
    let mut c = Command::new(exe);
    c.args(args).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    clean_env(&mut c);
    c.output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}

pub fn os_version() -> String {
    let rel = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
    let name = rel.lines().find_map(|l| l.strip_prefix("PRETTY_NAME=")).map(|v| v.trim_matches('"').to_string()).unwrap_or_else(|| "Linux".into());
    let kernel = std::fs::read_to_string("/proc/sys/kernel/osrelease").map(|s| s.trim().to_string()).unwrap_or_default();
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    format!("{name} (kernel {kernel}, {}{}{})", if wayland() { "Wayland" } else { "X11" }, if desktop.is_empty() { "" } else { ", " }, desktop)
}

pub fn ram_bytes() -> u64 {
    std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|t| t.lines().find_map(|l| l.strip_prefix("MemTotal:")).and_then(|v| v.trim().trim_end_matches("kB").trim().parse::<u64>().ok()))
        .map_or(0, |kb| kb * 1024)
}

pub fn set_autostart(on: bool) {
    let file = xdg("XDG_CONFIG_HOME", ".config").join("autostart").join("glint.desktop");
    if !on {
        let _ = std::fs::remove_file(file);
        return;
    }
    let Some(exe) = own_program() else { return };
    let _ = std::fs::create_dir_all(file.parent().unwrap_or(Path::new("/")));
    let exec = exe.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    let text = format!("[Desktop Entry]\nType=Application\nName=Glint\nComment=Instant-replay clipper\nExec=\"{exec}\" --minimized\nIcon=glint\nTerminal=false\nX-GNOME-Autostart-enabled=true\n");
    let _ = std::fs::write(file, text);
}

pub fn integrate_desktop() {
    let Some(image) = std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|p| p.is_file()) else { return };
    let data = xdg("XDG_DATA_HOME", ".local/share");
    let icon = data.join("icons/hicolor/256x256/apps/glint.png");
    if !icon.is_file() {
        let _ = std::fs::create_dir_all(icon.parent().unwrap_or(Path::new("/")));
        let _ = std::fs::write(&icon, include_bytes!("../icons/256x256.png"));
    }
    let file = data.join("applications").join("glint.desktop");
    let exec = image.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    let text = format!("[Desktop Entry]\nType=Application\nName=Glint\nGenericName=Instant replay\nComment=Instant-replay clipper\nExec=\"{exec}\"\nIcon=glint\nTerminal=false\nCategories=AudioVideo;Video;Recorder;\nStartupWMClass=glint\n");
    if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
        let _ = std::fs::create_dir_all(file.parent().unwrap_or(Path::new("/")));
        if std::fs::write(&file, &text).is_ok() {
            crate::util::log(&format!("desktop: Glint is in the app menu ({})", file.display()));
        }
    }
}

pub fn own_program() -> Option<PathBuf> {
    std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|p| p.is_file()).or_else(|| std::env::current_exe().ok())
}

/// Before the window exists: WebKitGTK's DMA-BUF renderer shows an empty window or ends the program
/// with a Wayland protocol error on NVIDIA's driver. With an NVIDIA card it is turned off (the page
/// is then drawn the older way); a value set by the user is left alone.
pub fn webview_env() {
    // Programs installed with Homebrew (Bazzite's way to add tools, e.g. `brew install vapoursynth`
    // for Blur) are on the login shell's PATH but not always on a desktop launcher's.
    let brew = std::path::Path::new("/home/linuxbrew/.linuxbrew/bin");
    let path = std::env::var_os("PATH").unwrap_or_default();
    if brew.is_dir() && !std::env::split_paths(&path).any(|p| p == brew) {
        let mut all: Vec<std::path::PathBuf> = std::env::split_paths(&path).collect();
        all.push(brew.to_path_buf());
        if let Ok(joined) = std::env::join_paths(all) {
            std::env::set_var("PATH", joined);
        }
    }
    // WebKitGTK 2.50+ plays media only from http(s), file, blob and data addresses unless told
    // otherwise; clips are shown through Tauri's asset:// addresses (read by the AppImage's
    // tauriasset GStreamer source). Without this every clip stays black at 0:00.
    let allowed = std::env::var("WEBKIT_GST_ALLOWED_URI_PROTOCOLS").unwrap_or_default();
    if !allowed.split(',').any(|p| p.trim().eq_ignore_ascii_case("asset")) {
        let v = if allowed.trim().is_empty() { "asset".to_string() } else { format!("{allowed},asset") };
        std::env::set_var("WEBKIT_GST_ALLOWED_URI_PROTOCOLS", v);
    }
    let nvidia = std::path::Path::new("/sys/module/nvidia").exists() || crate::win::drm_cards().iter().any(|c| c.1 == "nvidia");
    if nvidia && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() && !gpu_window_wanted() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    // Clip playback in the window: WebKitGTK picks the GPU's video decoder (NVDEC, or VA-API through
    // nvidia-vaapi-driver) and then hands its pictures to its own GL drawing; on NVIDIA that left the
    // picture black at 0:00 and made the window answer a click after a minute or two. The window's
    // player decodes on the CPU there instead (openh264), which a preview manages easily.
    // GLINT_WEBVIEW_HWDEC=1 keeps the GPU decoders; a GST_PLUGIN_FEATURE_RANK set by the user is left alone.
    let ranks = webview_decoder_ranks();
    let inherited = std::env::var_os("GST_PLUGIN_FEATURE_RANK");
    if nvidia && std::env::var_os("GLINT_WEBVIEW_HWDEC").is_none() && (inherited.is_none() || inherited.as_deref() == Some(std::ffi::OsStr::new(&ranks))) {
        std::env::set_var("GST_PLUGIN_FEATURE_RANK", &ranks);
        crate::preview::set_software_player(true);
    }
}

fn gpu_window_mark() -> PathBuf {
    crate::util::data_dir().join("gpu-window.try")
}

fn gpu_window_wanted() -> bool {
    match std::env::var("GLINT_GPU_WINDOW").ok().as_deref() {
        Some("1") => return true,
        Some("0") => return false,
        _ => {}
    }
    let mut s = crate::settings::Settings::load();
    if std::env::args().any(|a| a.ends_with("-test")) {
        return s.gpu_window;
    }
    if !s.gpu_window_set {
        s.gpu_window_set = true;
        if !s.gpu_window {
            s.gpu_window = true;
            crate::util::log("window: drawing the window with the graphics card is now on by default");
        }
        s.save();
    }
    let mark = gpu_window_mark();
    if !s.gpu_window {
        let _ = std::fs::remove_file(&mark);
        return false;
    }
    if let Ok(text) = std::fs::read_to_string(&mark) {
        let alive = text.trim().parse::<u32>().ok().is_some_and(|pid| pid != std::process::id() && Path::new(&format!("/proc/{pid}")).exists());
        if alive {
            return true;
        }
        s.gpu_window = false;
        s.save();
        let _ = std::fs::remove_file(&mark);
        crate::util::log("window: the last start with the graphics card drawing the window never showed it; the setting is off again");
        return false;
    }
    let _ = std::fs::create_dir_all(crate::util::data_dir());
    let _ = std::fs::write(&mark, std::process::id().to_string());
    true
}

#[tauri::command(async)]
pub fn window_ok() {
    let _ = std::fs::remove_file(gpu_window_mark());
}

pub fn webview_decoder_ranks() -> String {
    const GPU_DECODERS: &[&str] = &[
        "nvh264dec", "nvh265dec", "nvh264sldec", "nvh265sldec", "nvav1dec", "nvvp8dec", "nvvp9dec", "nvjpegdec",
        "nvmpegvideodec", "nvmpeg2videodec", "nvmpeg4videodec", "nvh264devdec", "nvh265devdec",
        "vah264dec", "vah265dec", "vaav1dec", "vavp8dec", "vavp9dec", "vampeg2dec", "vajpegdec",
        "vaapih264dec", "vaapih265dec", "vaapiav1dec", "vaapivp8dec", "vaapivp9dec", "vaapidecodebin",
        "v4l2slh264dec", "v4l2slh265dec", "qsvh264dec", "qsvh265dec", "msdkh264dec", "msdkh265dec",
        "vulkanh264dec", "vulkanh265dec",
    ];
    let mut out: Vec<String> = GPU_DECODERS.iter().map(|d| format!("{d}:NONE")).collect();
    out.push("openh264dec:PRIMARY".into());
    out.join(",")
}

#[cfg(test)]
mod env_tests {
    #[test]
    fn an_older_images_libraries_go_too() {
        let v = |s: &str| std::ffi::OsString::from(s);
        let out = super::cleaned_env(vec![(v("LD_LIBRARY_PATH"), v("/tmp/.mount_Glint-new/usr/lib/:/tmp/.mount_Glint-old/usr/lib:/opt/mine:"))], Some(v("/tmp/.mount_Glint-new")));
        assert_eq!(out, vec![(v("LD_LIBRARY_PATH"), Some(v("/opt/mine")))]);
    }
}
