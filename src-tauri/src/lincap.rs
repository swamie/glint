use crate::recorder::CaptureCfg;
use crate::util;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

const GST: &str = "@gst";
const GSR: &str = "@gsr";
const FFMPEG: &str = "@ffmpeg";

fn sv(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

pub fn kind() -> &'static str {
    if crate::plat::wayland() {
        "portal"
    } else {
        "x11"
    }
}

pub fn resolve_method(wanted: &str) -> String {
    match wanted {
        "x11" | "portal" => wanted.to_string(),
        "gsr" | "gsr-kms" if gsr().is_none() || gsr_failed() => kind().to_string(),
        "gsr" | "gsr-kms" => wanted.to_string(),
        _ if kind() == "portal" && gsr().is_some() && !gsr_failed() => "gsr".to_string(),
        _ => kind().to_string(),
    }
}

/// GPU Screen Recorder (dec05eba, GPL-3, its own program like ffmpeg): how to start it. The
/// system's `gpu-screen-recorder`, or its Flathub package. None when neither is installed.
/// A found one is kept; a missing one is looked for again after 30 s (installed meanwhile).
static GSR_FOUND: Mutex<Option<(std::time::Instant, Option<Vec<String>>)>> = Mutex::new(None);

pub fn gsr_forget() {
    *GSR_FOUND.lock().unwrap() = None;
    GSR_FAILED.store(false, std::sync::atomic::Ordering::Relaxed);
}

pub fn gsr() -> Option<Vec<String>> {
    let mut g = GSR_FOUND.lock().unwrap();
    if let Some((at, v)) = g.as_ref() {
        if v.is_some() || at.elapsed() < Duration::from_secs(30) {
            return v.clone();
        }
    }
    let v = if let Ok(own) = std::env::var("GLINT_GSR") {
        Some(own.split_whitespace().map(String::from).collect::<Vec<_>>()).filter(|v: &Vec<String>| !v.is_empty())
    } else if let Some(p) = crate::plat::which(&["gpu-screen-recorder"]) {
        Some(vec![p.to_string_lossy().into_owned()])
    } else {
        crate::plat::which(&["flatpak"]).filter(|f| {
            let mut c = Command::new(f);
            c.args(["info", GSR_FLATPAK]);
            runs(c)
        }).map(|f| vec![f.to_string_lossy().into_owned(), "run".into(), "--command=gpu-screen-recorder".into(), GSR_FLATPAK.into()])
    };
    *g = Some((std::time::Instant::now(), v.clone()));
    v
}

const GSR_FLATPAK: &str = "com.dec05eba.gpu_screen_recorder";

static GSR_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn gsr_failed() -> bool {
    GSR_FAILED.load(std::sync::atomic::Ordering::Relaxed)
}

pub fn set_gsr_failed() {
    GSR_FAILED.store(true, std::sync::atomic::Ordering::Relaxed);
}

pub fn gst_launch() -> Option<PathBuf> {
    crate::plat::which(&["gst-launch-1.0"])
}

/// The render node VAAPI encodes on: the first graphics card that is not NVIDIA's (its driver has no VAAPI encoder).
pub fn vaapi_node() -> String {
    let cards = crate::win::drm_cards();
    cards.iter().find(|c| c.1 != "nvidia").or(cards.first()).map(|c| c.0.display().to_string()).unwrap_or_else(|| "/dev/dri/renderD128".into())
}

fn display() -> String {
    std::env::var("DISPLAY").ok().filter(|d| !d.is_empty()).unwrap_or_else(|| ":0".into())
}

/// GStreamer's VAAPI H.264 encoder on this PC: `vah264enc`, or `vah264lpenc` where the driver only
/// has the low-power one (some Intel graphics).
static VA_ENC: Mutex<&'static str> = Mutex::new("vah264enc");

fn runs(mut c: Command) -> bool {
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    crate::plat::clean_env(&mut c);
    let Ok(mut child) = c.spawn() else { return false };
    for _ in 0..100 {
        match child.try_wait() {
            Ok(Some(s)) => return s.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

fn gst_has(element: &'static str) -> bool {
    static KNOWN: Mutex<Vec<(&'static str, bool)>> = Mutex::new(Vec::new());
    if let Some((_, has)) = KNOWN.lock().unwrap().iter().find(|(e, _)| *e == element) {
        return *has;
    }
    let has = crate::plat::which(&["gst-inspect-1.0"]).is_some_and(|p| {
        let mut c = Command::new(p);
        c.arg("--exists").arg(element);
        runs(c)
    });
    KNOWN.lock().unwrap().push((element, has));
    has
}

fn nv_in_gst() -> bool {
    gst_has("nvh264enc")
}

fn gst_ok(chain: &[&str]) -> bool {
    let Some(gst) = gst_launch() else { return false };
    let mut c = Command::new(gst);
    c.args(["-q", "videotestsrc", "num-buffers=3", "!", "video/x-raw,width=320,height=240,framerate=30/1", "!"]).args(chain).args(["!", "fakesink"]);
    runs(c)
}

fn ffmpeg_ok(ffmpeg: &Path, pre: &[&str], post: &[&str]) -> bool {
    let mut c = util::hidden_cmd(ffmpeg);
    c.args(["-hide_banner", "-loglevel", "error"]).args(pre).args(["-f", "lavfi", "-i", "color=c=black:s=320x240:r=30", "-frames:v", "2"]).args(post).args(["-f", "null", "-"]);
    runs(c)
}

pub fn test_encoders(ffmpeg: &Path) -> String {
    let has = |vendor: &str| crate::win::drm_cards().iter().any(|c| c.1 == vendor);
    if kind() == "portal" {
        if has("nvidia") && ((nv_in_gst() && gst_ok(&["videoconvert", "!", "nvh264enc"])) || ffmpeg_ok(ffmpeg, &[], &["-c:v", "h264_nvenc"])) {
            return "nvenc".into();
        }
        for enc in ["vah264enc", "vah264lpenc"] {
            if gst_ok(&["vapostproc", "!", enc]) {
                *VA_ENC.lock().unwrap() = enc;
                return "vaapi".into();
            }
        }
        return "x264".into();
    }
    if has("nvidia") && ffmpeg_ok(ffmpeg, &[], &["-c:v", "h264_nvenc"]) {
        return "nvenc".into();
    }
    if ffmpeg_ok(ffmpeg, &["-vaapi_device", &vaapi_node()], &["-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi"]) {
        return "vaapi".into();
    }
    "x264".into()
}

pub fn encoder_names(enc: &str) -> &'static [&'static str] {
    match enc {
        "nvenc" => &["h264_nvenc", "nvh264enc", "nvenc"],
        "vaapi" => &["h264_vaapi", "vah264enc", "vah264lpenc", "vapostproc", "vaapi"],
        _ => &["libx264"],
    }
}

fn ffmpeg_encoder(cfg: &CaptureCfg, enc: &str) -> Vec<String> {
    let (w, h) = (cfg.width, cfg.height);
    let rate = cfg.maxrate();
    let mr = rate.to_string();
    let cq = cfg.quality_level().to_string();
    let fixed = cfg.bitrate > 0;
    let buf = if fixed { rate } else { rate * 2 }.to_string();
    let mut a = Vec::new();
    match enc {
        "nvenc" => {
            let load = w as u64 * h as u64 * cfg.fps as u64;
            let preset = if load <= 200_000_000 { "p4" } else if load <= 450_000_000 { "p3" } else if load <= 700_000_000 { "p2" } else { "p1" };
            a.extend(sv(&["-c:v", "h264_nvenc", "-preset", preset, "-tune", "hq", "-bf", "0"]));
            if fixed {
                a.extend(sv(&["-rc", "cbr", "-b:v", &mr, "-maxrate", &mr, "-bufsize", &buf]));
            } else {
                a.extend(sv(&["-rc", "vbr", "-cq", &cq, "-b:v", "0", "-maxrate", &mr, "-bufsize", &buf]));
            }
            a.extend(sv(&["-forced-idr", "1"]));
        }
        "vaapi" => {
            a.extend(sv(&["-c:v", "h264_vaapi", "-bf", "0"]));
            if fixed {
                a.extend(sv(&["-rc_mode", "CBR", "-b:v", &mr, "-maxrate", &mr, "-bufsize", &buf]));
            } else {
                a.extend(sv(&["-rc_mode", "CQP", "-qp", &cq]));
            }
        }
        _ => {
            a.extend(sv(&["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p"]));
            if fixed {
                a.extend(sv(&["-b:v", &mr, "-maxrate", &mr, "-bufsize", &buf]));
            } else {
                a.extend(sv(&["-crf", &cq, "-maxrate", &mr, "-bufsize", &buf]));
            }
        }
    }
    a.extend(sv(&["-force_key_frames", "expr:gte(t,n_forced*1)", "-g", &(cfg.fps.max(1) * 2).to_string()]));
    a
}

const TS_OUT: [&str; 9] = ["-f", "mpegts", "-flush_packets", "1", "-muxdelay", "0", "-muxpreload", "0", "pipe:1"];

fn x11_args(cfg: &CaptureCfg, enc: &str, sw: bool) -> Vec<String> {
    let (w, h) = (cfg.width, cfg.height);
    let mut a = sv(&["-hide_banner", "-loglevel", "level+warning", "-nostats", "-nostdin"]);
    if enc == "vaapi" {
        a.extend(sv(&["-vaapi_device", &vaapi_node()]));
    }
    a.extend(sv(&["-f", "x11grab", "-framerate", &cfg.fps.to_string(), "-draw_mouse", if cfg.cursor { "1" } else { "0" }]));
    if cfg.window != 0 {
        // GAME mode: the window's own picture, whatever lies over it (a compositing desktop).
        a.extend(sv(&["-window_id", &format!("{:#x}", cfg.window), "-i", &display()]));
    } else {
        let mons = crate::win::monitors();
        let (x, y, mw, mh) = mons.iter().find(|m| m.index == cfg.monitor).map_or((0, 0, w, h), |m| (m.x, m.y, m.width, m.height));
        a.extend(sv(&["-video_size", &format!("{mw}x{mh}"), "-i", &format!("{}+{x},{y}", display())]));
    }
    let mut vf: Vec<String> = Vec::new();
    if cfg.scaled || cfg.window != 0 {
        vf.push(format!("scale={w}:{h}:flags=bilinear"));
    }
    match enc {
        "vaapi" => vf.push("format=nv12,hwupload".into()),
        "nvenc" if sw => vf.push("format=nv12".into()),
        _ => {}
    }
    if !vf.is_empty() {
        a.extend(sv(&["-vf", &vf.join(",")]));
    }
    a.extend(ffmpeg_encoder(cfg, enc));
    a.extend(sv(&TS_OUT));
    a
}

fn portal_args(cfg: &CaptureCfg, enc: &str, sw: bool) -> Vec<String> {
    let (w, h) = (cfg.width, cfg.height);
    let fps = cfg.fps.max(1);
    let kbps = (cfg.maxrate() / 1000).max(500).to_string();
    let q = cfg.quality_level().to_string();
    let fixed = cfg.bitrate > 0;
    // The desktop sends a picture only when the screen changed. videorate (below) fills the gaps to
    // the steady rate whenever a picture arrives; on a still screen pipewiresrc sends the last one
    // again every 100 ms so the stream (and its keyframe a second) never stops.
    let keepalive = std::env::var("GLINT_GST_KEEPALIVE").ok().and_then(|v| v.parse::<u32>().ok()).unwrap_or(100);
    let mut a = vec![GST.to_string(), cfg.monitor.to_string(), (cfg.cursor as u8).to_string(), keepalive.to_string()];
    // A steady frame rate: the desktop's pictures come when the screen changed, with a "variable"
    // rate in their caps. Without a rate the encoders pick their H.264 level for the worst case
    // (NVENC wrote level 6.0, which openh264, the window's player on Linux, does not decode: black
    // clips), and the clip's timing jitters. videorate repeats or drops pictures to exactly `fps`.
    let mut g: Vec<String> = sv(&["!", "queue", "max-size-buffers=4", "leaky=downstream", "!", "videorate", &format!("max-rate={fps}"), "!"]);
    let rate = format!("framerate={fps}/1");
    let raw = |format: &str| format!("video/x-raw,format={format},width={w},height={h},{rate}");
    let cpu = |format: &str| sv(&["videoconvert", "n-threads=4", "!", "videoscale", "!", &raw(format), "!"]);
    let gop = format!("key-int-max={fps}");
    match enc {
        "vaapi" => {
            if sw {
                g.extend(cpu("NV12"));
            } else {
                g.extend(sv(&["vapostproc", "!", &format!("video/x-raw(memory:VAMemory),format=NV12,width={w},height={h},{rate}"), "!"]));
            }
            g.extend(sv(&[*VA_ENC.lock().unwrap(), &gop, "b-frames=0"]));
            if fixed {
                g.extend(sv(&["rate-control=cbr", &format!("bitrate={kbps}")]));
            } else {
                g.extend(sv(&["rate-control=cqp", &format!("qpi={q}"), &format!("qpp={q}")]));
            }
        }
        "nvenc" if !nv_in_gst() => g.extend(cpu("NV12")),
        "nvenc" => {
            if !sw && gst_has("glupload") && gst_has("glcolorscale") {
                // The frames stay on the card: imported as textures (DMA-BUF where the driver
                // shares them, an upload otherwise), fitted to the size and turned into NV12 by
                // shaders, encoded there. (glcolorscale works on RGBA: convert, scale, convert.)
                g.extend(sv(&["glupload", "!", "glcolorconvert", "!", "glcolorscale", "!", &format!("video/x-raw(memory:GLMemory),width={w},height={h}"), "!", "glcolorconvert", "!", &format!("video/x-raw(memory:GLMemory),format=NV12,{rate}"), "!"]));
            } else {
                g.extend(cpu("NV12"));
            }
            g.extend(sv(&["nvh264enc", &format!("gop-size={fps}"), "bframes=0", "zerolatency=true"]));
            if fixed {
                g.extend(sv(&["rc-mode=cbr", &format!("bitrate={kbps}")]));
            } else {
                g.extend(sv(&["rc-mode=vbr", &format!("const-quality={q}"), &format!("max-bitrate={kbps}")]));
            }
        }
        _ => g.extend(cpu("I420")),
    }
    let in_gst = enc == "vaapi" || (enc == "nvenc" && nv_in_gst());
    if enc == "nvenc" && in_gst {
        // NVENC picked Constrained Baseline on its own: High looks better for the same bitrate.
        g.extend(sv(&["!", "video/x-h264,profile=high"]));
    }
    if in_gst {
        g.extend(sv(&["!", "h264parse", "config-interval=-1", "!", "matroskamux", "streamable=true", "!", "fdsink", "fd=1"]));
    } else {
        g.extend(sv(&["matroskamux", "streamable=true", "!", "fdsink", "fd=1"]));
    }
    a.extend(g);
    a.push(FFMPEG.to_string());
    a.extend(sv(&["-hide_banner", "-loglevel", "level+warning", "-nostats", "-fflags", "nobuffer", "-analyzeduration", "0", "-f", "matroska", "-i", "pipe:0"]));
    if in_gst {
        a.extend(sv(&["-c:v", "copy"]));
    } else {
        a.extend(sv(&["-fps_mode", "passthrough"]));
        a.extend(ffmpeg_encoder(cfg, if enc == "nvenc" { "nvenc" } else { "x264" }));
    }
    a.extend(sv(&TS_OUT));
    a
}

fn gsr_args(cfg: &CaptureCfg, method: &str) -> Vec<String> {
    let fps = cfg.fps.max(1);
    let mut a = vec![GSR.to_string(), format!("monitor {}", cfg.monitor)];
    if method == "gsr-kms" {
        let mons = crate::win::monitors();
        let name = mons.iter().find(|m| m.index == cfg.monitor).map(|m| m.id.split(':').next().unwrap_or("").to_string()).filter(|n| !n.is_empty());
        a.extend(sv(&["-w", &name.unwrap_or_else(|| "screen".into())]));
    } else {
        let token = util::data_dir().join(format!("gsr-portal-{}.token", cfg.monitor));
        a.extend(sv(&["-w", "portal", "-restore-portal-session", "yes", "-portal-session-token-filepath", &token.to_string_lossy()]));
    }
    a.extend(sv(&["-f", &fps.to_string(), "-fm", "vfr", "-k", "h264", "-c", "mkv", "-keyint", "1", "-cursor", if cfg.cursor { "yes" } else { "no" }, "-v", "yes"]));
    if cfg.scaled {
        a.extend(sv(&["-s", &format!("{}x{}", cfg.width, cfg.height)]));
    }
    if cfg.bitrate > 0 {
        a.extend(sv(&["-bm", "cbr", "-q", &(cfg.maxrate() / 1000).max(500).to_string()]));
    } else {
        let q = match cfg.quality_level() {
            0..=19 => "ultra",
            20..=24 => "very_high",
            25..=28 => "high",
            _ => "medium",
        };
        a.extend(sv(&["-bm", "vbr", "-q", q]));
    }
    a.push(FFMPEG.to_string());
    // Level 5.2 in the stream's header: at 1440p and 240 fps the encoder writes 6.x, which the
    // window's player on Linux (openh264) refuses to decode (black clips). The pictures are the same.
    a.extend(sv(&["-hide_banner", "-loglevel", "level+warning", "-nostats", "-fflags", "nobuffer", "-analyzeduration", "0", "-f", "matroska", "-i", "pipe:0", "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "h264_metadata=level=5.2"]));
    a.extend(sv(&TS_OUT));
    a
}

pub fn capture_args(cfg: &CaptureCfg, enc: &str, method: &str, sw: bool) -> Vec<String> {
    if method == "portal" {
        portal_args(cfg, enc, sw)
    } else if method == "gsr" || method == "gsr-kms" {
        gsr_args(cfg, method)
    } else {
        x11_args(cfg, enc, sw)
    }
}

pub fn capture_source(args: &[String]) -> String {
    if args.first().is_some_and(|a| a == GSR) {
        let w = args.iter().position(|a| a == "-w").and_then(|i| args.get(i + 1)).cloned().unwrap_or_default();
        return if w == "portal" { "GPU Screen Recorder: the screen shared by the desktop".into() } else { format!("GPU Screen Recorder: monitor {w}") };
    }
    if args.first().is_some_and(|a| a == GST) {
        return format!("pipewire: screen {} shared by the desktop", args.get(1).and_then(|m| m.parse::<u32>().ok()).map_or(0, |m| m + 1));
    }
    let at = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();
    match (at("-window_id"), at("-i")) {
        (Some(id), _) => format!("x11grab: window {id}"),
        (None, Some(i)) => format!("x11grab: {i} {}", at("-video_size").unwrap_or_default()),
        _ => String::new(),
    }
}

pub fn spawn(ffmpeg: &Path, args: &[String]) -> Result<(Child, Option<ChildStderr>), String> {
    if args.first().is_some_and(|a| a == GSR) {
        return spawn_gsr(ffmpeg, args);
    }
    if args.first().is_none_or(|a| a != GST) {
        let child = util::hidden_cmd_prio(ffmpeg).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not start ffmpeg: {e}"))?;
        return Ok((child, None));
    }
    let split = args.iter().position(|a| a == FFMPEG).ok_or("the capture's command line is incomplete")?;
    let num = |i: usize| args.get(i).and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
    let (monitor, cursor, keepalive) = (num(1), num(2) != 0, num(3));
    let gst = gst_launch().ok_or("GStreamer was not found (gst-launch-1.0). Install gstreamer1 and its PipeWire plugin.")?;
    let stream = crate::portal::stream(monitor, cursor)?;
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;
    let fd = stream.fd.as_raw_fd();
    let mut g = Command::new(gst);
    g.args(["-q", "pipewiresrc", &format!("fd={fd}"), &format!("path={}", stream.node), "do-timestamp=true"]);
    if keepalive > 0 {
        g.arg(format!("keepalive-time={keepalive}"));
    }
    let fps = args[4..split].iter().find_map(|a| a.strip_prefix("max-rate=")).and_then(|v| v.parse::<u32>().ok());
    if let Some(fps) = fps.filter(|_| std::env::var("GLINT_PW_MAXRATE").is_ok_and(|v| v == "1")) {
        g.args(["!", &format!("video/x-raw(ANY),max-framerate=[1/1,{fps}/1]")]);
    }
    {
        static LAST: Mutex<String> = Mutex::new(String::new());
        let line = format!("capture {monitor}: GStreamer reads PipeWire node {} ({}x{}) {}", stream.node, stream.width, stream.height, args[4..split].join(" "));
        let mut last = LAST.lock().unwrap();
        if *last != line {
            util::log(&line);
            *last = line;
        }
    }
    g.args(&args[4..split]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    crate::plat::clean_env(&mut g);
    if std::env::var_os("GST_DEBUG").is_none() {
        g.env("GST_DEBUG", "videorate:5,pipewiresrc:5").env("GST_DEBUG_NO_COLOR", "1");
    }
    // PipeWire's connection goes to gst-launch under the number it was told.
    unsafe {
        g.pre_exec(move || {
            libc::fcntl(fd, libc::F_SETFD, 0);
            Ok(())
        });
    }
    let mut gchild = g.spawn().map_err(|e| format!("Could not start GStreamer: {e}"))?;
    drop(stream);
    util::track_child(&gchild);
    let gout = gchild.stdout.take().ok_or("GStreamer has no output")?;
    let gerr = gchild.stderr.take();
    let spawned = util::hidden_cmd_prio(ffmpeg).args(&args[split + 1..]).stdin(Stdio::from(gout)).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let child = match spawned {
        Ok(c) => c,
        Err(e) => {
            let _ = gchild.kill();
            let _ = gchild.wait();
            return Err(format!("Could not start ffmpeg: {e}"));
        }
    };
    // gst-launch ends with its ffmpeg: it notices the closed pipe at its next picture, and is ended
    // here if no picture comes.
    let pid = child.id();
    let _ = std::thread::Builder::new().name("gst-reap".into()).spawn(move || loop {
        if matches!(gchild.try_wait(), Ok(Some(_)) | Err(_)) {
            break;
        }
        if !crate::win::process_alive(pid) {
            let _ = gchild.kill();
            let _ = gchild.wait();
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    });
    Ok((child, gerr))
}

static GSR_LIVE: Mutex<Vec<(String, u32)>> = Mutex::new(Vec::new());

/// End a GPU Screen Recorder with everything it started. Under Flatpak the recorder is a
/// grandchild (flatpak -> bwrap -> gpu-screen-recorder) that does not get a signal sent to the
/// first process, and it carries on after its reader has gone: every process of its tree and of
/// its process group is asked to stop (SIGINT closes the screen sharing cleanly), then ended.
fn end_gsr(pid: u32) {
    let tree = || {
        let mut v = crate::win::descendants(pid);
        v.push(pid);
        v.into_iter().filter(|p| crate::win::process_alive(*p)).collect::<Vec<u32>>()
    };
    let signal = |sig: i32| {
        for p in tree() {
            unsafe { libc::kill(p as i32, sig) };
        }
        unsafe { libc::kill(-(pid as i32), sig) };
    };
    signal(libc::SIGINT);
    for _ in 0..20 {
        if tree().is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    signal(libc::SIGKILL);
    GSR_LIVE.lock().unwrap().retain(|(_, p)| *p != pid);
}

pub fn end_all_gsr() {
    let all: Vec<u32> = GSR_LIVE.lock().unwrap().iter().map(|(_, p)| *p).collect();
    for pid in all {
        end_gsr(pid);
    }
}

pub fn gsr_running() -> usize {
    let mut g = GSR_LIVE.lock().unwrap();
    g.retain(|(_, p)| crate::win::process_alive(*p));
    g.len()
}

fn end_stray_gsr() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let mine = std::process::id();
        let mut found: Vec<u32> = Vec::new();
        for e in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
            let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            if pid == mine {
                continue;
            }
            let cmd = std::fs::read(e.path().join("cmdline")).unwrap_or_default();
            let cmd = String::from_utf8_lossy(&cmd).replace('\0', " ");
            if cmd.contains("gpu-screen-recorder") && cmd.contains("-fm vfr -k h264 -c mkv -keyint 1") {
                unsafe { libc::kill(pid as i32, libc::SIGINT) };
                found.push(pid);
            }
        }
        if !found.is_empty() {
            util::log(&format!("capture: ended {} GPU Screen Recorder process(es) left by an earlier Glint", found.len()));
            std::thread::sleep(Duration::from_millis(1500));
            for pid in found {
                if crate::win::process_alive(pid) {
                    unsafe { libc::kill(pid as i32, libc::SIGKILL) };
                }
            }
        }
    });
}

fn spawn_gsr(ffmpeg: &Path, args: &[String]) -> Result<(Child, Option<ChildStderr>), String> {
    use std::os::unix::process::CommandExt;
    let split = args.iter().position(|a| a == FFMPEG).ok_or("the capture's command line is incomplete")?;
    let prog = gsr().ok_or("GPU Screen Recorder is not installed")?;
    end_stray_gsr();
    let what = args.get(1).cloned().unwrap_or_default();
    let before: Vec<u32> = GSR_LIVE.lock().unwrap().iter().filter(|(w, _)| *w == what).map(|(_, p)| *p).collect();
    for pid in before {
        util::log(&format!("capture: ending the GPU Screen Recorder that was still running for {what} (process {pid})"));
        end_gsr(pid);
    }
    let mut g = Command::new(&prog[0]);
    g.args(&prog[1..]).args(&args[2..split]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    g.process_group(0);
    crate::plat::clean_env(&mut g);
    let mut gchild = g.spawn().map_err(|e| format!("Could not start GPU Screen Recorder: {e}"))?;
    let gpid = gchild.id();
    GSR_LIVE.lock().unwrap().push((what.clone(), gpid));
    util::log(&format!("capture: GPU Screen Recorder started for {what} (process {gpid}, {} running): {}", gsr_running(), args[2..split].join(" ")));
    let gout = gchild.stdout.take().ok_or("GPU Screen Recorder has no output")?;
    let gerr = gchild.stderr.take();
    let spawned = util::hidden_cmd_prio(ffmpeg).args(&args[split + 1..]).stdin(Stdio::from(gout)).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let child = match spawned {
        Ok(c) => c,
        Err(e) => {
            end_gsr(gpid);
            let _ = gchild.wait();
            return Err(format!("Could not start ffmpeg: {e}"));
        }
    };
    let pid = child.id();
    let _ = std::thread::Builder::new().name("gsr-reap".into()).spawn(move || loop {
        if matches!(gchild.try_wait(), Ok(Some(_)) | Err(_)) {
            end_gsr(gpid);
            break;
        }
        if !crate::win::process_alive(pid) {
            end_gsr(gpid);
            let _ = gchild.wait();
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    });
    Ok((child, gerr))
}

pub fn log_change(mon: u32, why: &str) {
    static LAST: Mutex<Vec<(u32, String)>> = Mutex::new(Vec::new());
    let mut v = LAST.lock().unwrap();
    if v.iter().any(|(m, w)| *m == mon && w == why) {
        return;
    }
    v.retain(|(m, _)| *m != mon);
    v.push((mon, why.to_string()));
    util::log(&format!("capture {mon}: {why}"));
}

pub fn missing() -> Vec<String> {
    let mut out = Vec::new();
    if kind() == "portal" {
        match gst_launch() {
            None => out.push("GStreamer (gst-launch-1.0), which reads the screen the desktop shares".to_string()),
            Some(_) => {
                let inspect = |el: &str| crate::plat::which(&["gst-inspect-1.0"]).is_none_or(|p| {
                    let mut c = Command::new(p);
                    c.arg("--exists").arg(el);
                    runs(c)
                });
                if !inspect("pipewiresrc") {
                    out.push("GStreamer's PipeWire plugin (pipewiresrc)".to_string());
                }
                if !inspect("matroskamux") {
                    out.push("GStreamer's good plugins (matroskamux)".to_string());
                }
            }
        }
    }
    if crate::plat::which(&["parec"]).is_none() || crate::plat::which(&["pactl"]).is_none() {
        out.push("the PulseAudio tools (pactl, parec: package pulseaudio-utils), which record the sound".to_string());
    }
    out
}

pub fn self_test(report_path: &str) {
    struct Report {
        lines: Vec<String>,
        failed: usize,
    }
    impl Report {
        fn check(&mut self, name: &str, ok: bool, detail: &str) {
            if !ok {
                self.failed += 1;
            }
            self.lines.push(format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!("  [{detail}]") }));
        }
    }
    let mut r = Report { lines: Vec::new(), failed: 0 };
    let cfg = CaptureCfg { ffmpeg: None, monitor: 1, width: 1920, height: 1080, scaled: false, fps: 60, hz: 60, quality: "high".into(), bitrate: 0, encoder: "auto".into(), method: "auto".into(), cursor: true, desktop_audio: true, mic: false, max_secs: 30.0, buffer: "ram".into(), buffer_ram_secs: 30.0, buffer_dir: PathBuf::new(), window: 0, game: false, light: false };
    let x = capture_args(&cfg, "x264", "x11", false);
    r.check("x11: x11grab at the frame rate, x264, MPEG-TS to the pipe", x.windows(2).any(|p| p[0] == "-f" && p[1] == "x11grab") && x.contains(&"libx264".to_string()) && x.last().is_some_and(|l| l == "pipe:1"), &x.join(" "));
    let v = capture_args(&cfg, "vaapi", "x11", false);
    r.check("x11 + vaapi: a device, an upload, h264_vaapi", v.contains(&"-vaapi_device".to_string()) && v.iter().any(|a| a.contains("hwupload")) && v.contains(&"h264_vaapi".to_string()), &v.join(" "));
    let wn = capture_args(&CaptureCfg { window: 0x1c0_0007, ..cfg.clone() }, "nvenc", "x11", false);
    r.check("x11, GAME mode: the window by its id, fitted to the size", wn.contains(&"-window_id".to_string()) && wn.contains(&"0x1c00007".to_string()) && wn.iter().any(|a| a.starts_with("scale=1920:1080")), &capture_source(&wn));
    let p = capture_args(&cfg, "vaapi", "portal", false);
    let split = p.iter().position(|a| a == FFMPEG);
    r.check("portal + vaapi: GStreamer encodes on the card, ffmpeg only repacks", p[0] == GST && p[1] == "1" && p.contains(&"vapostproc".to_string()) && split.is_some_and(|s| p[s..].windows(2).any(|w| w[0] == "-c:v" && w[1] == "copy")) && !p.contains(&"libx264".to_string()), &p.join(" "));
    let ps = capture_args(&cfg, "vaapi", "portal", true);
    r.check("portal + vaapi through system memory: no vapostproc", !ps.contains(&"vapostproc".to_string()) && ps.contains(&"videoconvert".to_string()), "");
    let px = capture_args(&cfg, "x264", "portal", false);
    r.check("portal + x264: GStreamer hands the pictures over, ffmpeg encodes them as they come", px.contains(&"libx264".to_string()) && px.contains(&"passthrough".to_string()) && !px.iter().any(|a| a == "h264parse"), &px.join(" "));
    let pn = capture_args(&cfg, "nvenc", "portal", false);
    let pns = capture_args(&cfg, "nvenc", "portal", true);
    let nv_ok = if nv_in_gst() { pn.contains(&"nvh264enc".to_string()) && pns.contains(&"videoconvert".to_string()) && !pns.contains(&"glupload".to_string()) } else { pn.contains(&"h264_nvenc".to_string()) && !pn.contains(&"libx264".to_string()) };
    r.check("portal + nvenc: GStreamer's encoder (on the card, or through system memory as the retry), else ffmpeg's h264_nvenc", nv_ok, &pn.join(" "));
    let env = |k: &str, v: &str| (std::ffi::OsString::from(k), std::ffi::OsString::from(v));
    let cleaned = crate::plat::cleaned_env(vec![env("LD_LIBRARY_PATH", "/tmp/.mount_Glint-x/usr/lib:/opt/mine"), env("GST_PLUGIN_SYSTEM_PATH_1_0", "/tmp/.mount_Glint-x/usr/lib/gstreamer-1.0"), env("XDG_DATA_DIRS", "/tmp/.mount_Glint-x/usr/share:/usr/share"), env("GDK_PIXBUF_MODULE_FILE", "/tmp/.mount_Glint-x/usr/lib/loaders.cache"), env("HOME", "/home/v"), env("APPDIR", "/tmp/.mount_Glint-x")], Some("/tmp/.mount_Glint-x".into()));
    let got = |k: &str| cleaned.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_ref().map(|v| v.to_string_lossy().into_owned()));
    r.check("AppImage: a system program is started without the image's library and plugin paths, the user's own entries stay", got("LD_LIBRARY_PATH") == Some(Some("/opt/mine".into())) && got("GST_PLUGIN_SYSTEM_PATH_1_0") == Some(None) && got("XDG_DATA_DIRS") == Some(Some("/usr/share".into())) && got("GDK_PIXBUF_MODULE_FILE") == Some(None) && got("HOME").is_none() && got("APPDIR").is_none() && crate::plat::cleaned_env(vec![env("LD_LIBRARY_PATH", "/opt/mine")], None).is_empty(), &format!("{cleaned:?}"));
    r.check("the source is named for the status", capture_source(&p).contains("screen 2") && capture_source(&x).starts_with("x11grab: "), &format!("{} / {}", capture_source(&p), capture_source(&x)));
    r.check("a failure is laid at the encoder's door by its names", encoder_names("vaapi").contains(&"vah264enc") && encoder_names("nvenc").contains(&"h264_nvenc"), "");
    use crate::portal::{pick, Shared};
    let two = [Shared { node: 40, x: 0, y: 0, width: 2560, height: 1440 }, Shared { node: 41, x: 2560, y: 0, width: 1920, height: 1080 }];
    r.check("portal: a monitor takes the shared screen at its place, else the one of its rank, else none", pick(&two, 2560, 0, 1, 2).map(|s| s.node) == Some(41) && pick(&two, 3840, 0, 1, 2).map(|s| s.node) == Some(41) && pick(&two[..1], 2560, 0, 1, 2).is_none() && pick(&two[..1], 5, 5, 0, 1).map(|s| s.node) == Some(40), "");
    r.lines.push(format!("{} failed", r.failed));
    let _ = std::fs::write(report_path, r.lines.join("\n") + "\n");
}

static SOURCE_FPS: Mutex<Vec<(u32, u32)>> = Mutex::new(Vec::new());

pub fn set_source_fps(mon: u32, fps: u32) {
    let mut v = SOURCE_FPS.lock().unwrap();
    v.retain(|(m, _)| *m != mon);
    if fps > 0 {
        v.push((mon, fps));
    }
}

pub fn source_fps(mon: u32) -> u32 {
    SOURCE_FPS.lock().unwrap().iter().find(|(m, _)| *m == mon).map_or(0, |(_, f)| *f)
}
