use crate::util;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Output {
    pub height: u32,
    pub fps: u32,
    pub codec: String,
    pub encoder: String,
    pub rate: String,
    pub quality: String,
    pub kbps: u32,
    pub size_mb: f64,
    pub speed: String,
    pub format: String,
    pub audio: String,
    pub audio_kbps: u32,
    pub name: String,
    pub dir: String,
}

pub const AUDIO_KBPS: u32 = 160;

pub const TOO_LONG_FOR_SIZE: &str = "This clip is too long for the file size in the export settings. Trim it or pick a bigger size.";
const LEAST_VIDEO_KBPS: f64 = 100.0;

#[derive(Debug, PartialEq)]
pub struct SizedSound {
    pub only_the_mix: bool,
    pub kbps_per_track: u32,
}

impl Output {
    pub fn codec(&self) -> &str {
        match self.codec.as_str() {
            "hevc" => "hevc",
            "av1" => "av1",
            _ => "h264",
        }
    }
    pub fn format(&self) -> &str {
        match self.format.as_str() {
            "mkv" => "mkv",
            "mov" => "mov",
            _ => "mp4",
        }
    }
    fn quality(&self) -> &str {
        match self.quality.as_str() {
            "best" | "medium" | "low" => &self.quality,
            _ => "high",
        }
    }
    fn speed(&self) -> &str {
        match self.speed.as_str() {
            "fast" | "slow" => &self.speed,
            _ => "balanced",
        }
    }
    fn rate(&self) -> &str {
        match self.rate.as_str() {
            "bitrate" if self.kbps > 0 => "bitrate",
            "size" if self.size_mb > 0.0 => "size",
            _ => "quality",
        }
    }
    pub fn audio(&self) -> &str {
        match self.audio.as_str() {
            "opus" => "opus",
            "none" => "none",
            _ => "aac",
        }
    }
    pub fn audio_kbps(&self) -> u32 {
        if self.audio_kbps == 0 { AUDIO_KBPS } else { self.audio_kbps.clamp(32, 512) }
    }

    pub fn video_default(&self) -> bool {
        self.codec() == "h264" && self.quality() == "high" && self.speed() == "balanced" && self.rate() == "quality" && self.encoder.is_empty()
    }
    pub fn for_blur(&self) -> Output {
        Output { fps: 0, codec: String::new(), encoder: String::new(), rate: String::new(), quality: String::new(), kbps: 0, size_mb: 0.0, speed: String::new(), ..self.clone() }
    }
    pub fn audio_default(&self) -> bool {
        self.audio() == "aac" && self.audio_kbps() == AUDIO_KBPS
    }
    pub fn content_default(&self) -> bool {
        self.height == 0 && self.fps == 0 && self.format() == "mp4" && self.video_default() && self.audio_default()
    }
    pub fn ext(&self) -> &str {
        self.format()
    }
    pub fn custom_name(&self) -> Option<String> {
        let n = self.name.trim();
        if n.is_empty() {
            return None;
        }
        let n = n.strip_suffix(&format!(".{}", self.ext())).unwrap_or(n);
        let clean = util::sanitize_filename(n.trim());
        (!clean.trim().is_empty()).then(|| clean.trim().to_string())
    }
    pub fn custom_dir(&self) -> Result<Option<PathBuf>, String> {
        let d = self.dir.trim();
        if d.is_empty() {
            return Ok(None);
        }
        let p = PathBuf::from(d);
        if !p.is_absolute() {
            return Err(format!("The export folder is not a full path: {d}"));
        }
        if !p.is_dir() {
            if p.parent().is_some_and(Path::is_dir) {
                std::fs::create_dir(&p).map_err(|e| format!("Could not make the export folder {d}: {e}"))?;
            } else {
                return Err(format!("The export folder was not found: {d}"));
            }
        }
        Ok(Some(p))
    }
    pub fn mux_args(&self) -> Vec<String> {
        util::sv(crate::clip::format_args(self.format()))
    }
    pub fn has_target_size(&self) -> bool {
        self.rate() == "size"
    }
    /// Every sound track costs its bitrate, and players and Discord play the first one alone. So tracks that would
    /// take a good part of the size give way to the Mix, and without one they share a third of it.
    pub fn sound_for_size(&self, secs: f64, audio_tracks: usize, has_mix: bool) -> Result<SizedSound, String> {
        let total = self.size_mb * 8000.0 / secs.max(0.1);
        let wanted = self.audio_kbps();
        let only_the_mix = has_mix && audio_tracks > 1 && (wanted as usize * audio_tracks) as f64 > total * 0.1;
        let tracks = if only_the_mix { 1 } else { audio_tracks };
        let kbps_per_track = (total * 0.3 / tracks.max(1) as f64).min(wanted as f64).max(32.0) as u32;
        if total * 0.97 - (kbps_per_track as usize * tracks) as f64 <= LEAST_VIDEO_KBPS {
            return Err(TOO_LONG_FOR_SIZE.into());
        }
        Ok(SizedSound { only_the_mix, kbps_per_track })
    }
    pub fn target_kbps(&self, secs: f64, audio_tracks: usize) -> u32 {
        match self.rate() {
            "bitrate" => self.kbps.clamp(100, 400_000),
            "size" => {
                let total = self.size_mb * 8000.0 / secs.max(0.1);
                let audio = if self.audio() == "none" { 0.0 } else { (self.audio_kbps() as usize * audio_tracks) as f64 };
                ((total * 0.97 - audio).max(LEAST_VIDEO_KBPS) as u32).min(400_000)
            }
            _ => 0,
        }
    }
    pub fn scale_filter(&self, w: u32, h: u32) -> Option<String> {
        let t = self.height;
        if t == 0 || w == 0 || h == 0 {
            return None;
        }
        let t = t.clamp(144, 4320) & !1;
        if w.min(h) == t {
            return None;
        }
        Some(if w >= h { format!("scale=-2:{t}:flags=lanczos,setsar=1") } else { format!("scale={t}:-2:flags=lanczos,setsar=1") })
    }
}

pub fn cpu_encoder(ffmpeg: &Path, codec: &str) -> &'static str {
    match codec {
        "hevc" => "x265",
        "av1" => {
            if has_encoder(ffmpeg, "libsvtav1") {
                "svtav1"
            } else {
                "aom"
            }
        }
        _ => "x264",
    }
}

type OnCpu = Box<dyn Fn(&str) + Send + Sync>;
static ON_CPU: std::sync::OnceLock<OnCpu> = std::sync::OnceLock::new();

pub fn when_on_cpu(tell: impl Fn(&str) + Send + Sync + 'static) {
    let _ = ON_CPU.set(Box::new(tell));
}

pub fn now_on_cpu(card: &str) {
    if let Some(tell) = ON_CPU.get() {
        tell(crate::recorder::enc_label(card));
    }
}

pub fn is_cpu(enc: &str) -> bool {
    matches!(enc, "x264" | "x265" | "svtav1" | "aom")
}

fn ff_name(enc: &str, codec: &str) -> &'static str {
    match (enc, codec) {
        ("nvenc", "hevc") => "hevc_nvenc",
        ("nvenc", "av1") => "av1_nvenc",
        ("nvenc", _) => "h264_nvenc",
        ("amf", "hevc") => "hevc_amf",
        ("amf", "av1") => "av1_amf",
        ("amf", _) => "h264_amf",
        ("qsv", "hevc") => "hevc_qsv",
        ("qsv", "av1") => "av1_qsv",
        ("qsv", _) => "h264_qsv",
        ("x265", _) => "libx265",
        ("svtav1", _) => "libsvtav1",
        ("aom", _) => "libaom-av1",
        _ => "libx264",
    }
}

fn has_encoder(ffmpeg: &Path, name: &str) -> bool {
    static CACHE: Mutex<Option<(String, String)>> = Mutex::new(None);
    let key = util::exe_key(ffmpeg);
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if c.as_ref().is_none_or(|(k, _)| *k != key) {
        let text = util::hidden_cmd(ffmpeg)
            .args(["-hide_banner", "-encoders"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        *c = Some((key, text));
    }
    c.as_ref().is_some_and(|(_, t)| t.lines().any(|l| l.split_whitespace().nth(1) == Some(name)))
}

fn works(ffmpeg: &Path, enc: &str, codec: &str) -> bool {
    static CACHE: Mutex<Vec<(String, bool)>> = Mutex::new(Vec::new());
    let key = format!("{enc}/{codec}|{}", util::exe_key(ffmpeg));
    if let Some(v) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, _)| *k == key).map(|x| x.1) {
        return v;
    }
    let name = ff_name(enc, codec);
    // AV1 and HEVC hardware encoders want a picture of a size they take (some refuse very small ones).
    let ok = has_encoder(ffmpeg, name)
        && util::hidden_cmd(ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=30", "-frames:v", "2", "-pix_fmt", "yuv420p", "-c:v", name, "-f", "null", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
    CACHE.lock().unwrap_or_else(|e| e.into_inner()).push((key, ok));
    ok
}

pub fn pick(ffmpeg: &Path, out: &Output, settings_encoder: &str) -> String {
    let codec = out.codec();
    let wanted = if out.encoder.is_empty() { settings_encoder } else { out.encoder.as_str() };
    if codec == "h264" && wanted != "cpu" {
        return crate::editor::pick_encoder(ffmpeg, wanted);
    }
    match wanted {
        "cpu" | "x264" => return cpu_encoder(ffmpeg, codec).to_string(),
        "nvenc" | "amf" | "qsv" if works(ffmpeg, wanted, codec) => return wanted.to_string(),
        "nvenc" | "amf" | "qsv" => util::log(&format!("export: {wanted} cannot encode {codec} here, trying the others")),
        _ => {}
    }
    for hw in ["nvenc", "amf", "qsv"] {
        if works(ffmpeg, hw, codec) {
            return hw.to_string();
        }
    }
    cpu_encoder(ffmpeg, codec).to_string()
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Encoders {
    pub h264: Vec<String>,
    pub hevc: Vec<String>,
    pub av1: Vec<String>,
}

pub fn encoders(ffmpeg: &Path) -> Encoders {
    let list = |codec: &str| -> Vec<String> {
        let mut v: Vec<String> = ["nvenc", "amf", "qsv"].iter().filter(|e| works(ffmpeg, e, codec)).map(|e| e.to_string()).collect();
        let cpu = cpu_encoder(ffmpeg, codec);
        if codec == "h264" || has_encoder(ffmpeg, ff_name(cpu, codec)) {
            v.push("cpu".into());
        }
        v
    };
    Encoders { h264: list("h264"), hevc: list("hevc"), av1: list("av1") }
}

fn cq(enc: &str, codec: &str, q: &str) -> u32 {
    let i = match q {
        "best" => 0,
        "medium" => 2,
        "low" => 3,
        _ => 1,
    };
    let t: [u32; 4] = match (enc, codec) {
        ("nvenc", "h264") => [15, 19, 24, 29],
        ("nvenc", "hevc") => [17, 21, 26, 31],
        ("nvenc", _) => [22, 28, 35, 42], // AV1: 0..63
        ("amf", "h264") => [14, 18, 23, 28],
        ("amf", "hevc") => [16, 20, 25, 30],
        ("amf", _) => [64, 84, 108, 132], // AV1: 0..255
        ("qsv", "h264") => [15, 20, 25, 30],
        ("qsv", _) => [17, 22, 27, 32],
        ("x265", _) => [16, 20, 25, 30],
        ("svtav1", _) | ("aom", _) => [22, 28, 35, 42],
        _ => [14, 18, 23, 28],
    };
    t[i]
}

fn preset<'a>(enc: &str, speed: &str) -> &'a str {
    let i = match speed {
        "fast" => 0,
        "slow" => 2,
        _ => 1,
    };
    let t: [&str; 3] = match enc {
        "nvenc" => ["p3", "p5", "p7"],
        "amf" => ["speed", "quality", "quality"],
        "qsv" => ["faster", "medium", "slower"],
        "x265" => ["superfast", "fast", "medium"],
        "svtav1" => ["10", "8", "6"],
        "aom" => ["8", "6", "5"],
        _ => ["superfast", "veryfast", "medium"],
    };
    t[i]
}

pub fn video_args(enc: &str, out: &Output, max_kbps: u32, secs: f64, tracks: usize) -> Vec<String> {
    let codec = out.codec();
    if out.video_default() && codec == "h264" && matches!(enc, "nvenc" | "amf" | "qsv" | "x264") {
        return crate::editor::video_codec_args_capped(enc, max_kbps);
    }
    let name = ff_name(enc, codec);
    let p = match preset(enc, out.speed()) {
        "p5" if codec == "h264" => crate::editor::NVENC_H264_PRESET,
        p => p,
    };
    let mut target = out.target_kbps(secs, tracks);
    if max_kbps > 0 && target > 0 {
        target = target.min(max_kbps);
    }
    let size = out.rate() == "size";
    let mut a: Vec<String> = vec!["-c:v".into(), name.into()];
    let s = |a: &mut Vec<String>, xs: &[&str]| a.extend(xs.iter().map(|x| x.to_string()));
    match enc {
        "nvenc" => {
            s(&mut a, &["-preset", p, "-tune", "hq"]);
            if target > 0 {
                let (mx, buf) = if size { (target, target * 2) } else { (target * 3 / 2, target * 2) };
                s(&mut a, &["-rc", "vbr", "-b:v", &format!("{target}k"), "-maxrate", &format!("{mx}k"), "-bufsize", &format!("{buf}k")]);
            } else {
                s(&mut a, &["-rc", "vbr", "-cq", &cq(enc, codec, out.quality()).to_string(), "-b:v", "0"]);
                if max_kbps > 0 {
                    s(&mut a, &["-maxrate", &format!("{max_kbps}k"), "-bufsize", &format!("{}k", max_kbps * 2)]);
                }
            }
            s(&mut a, &["-forced-idr", "1"]);
        }
        "amf" => {
            s(&mut a, &["-quality", p]);
            if target > 0 || max_kbps > 0 {
                let t = if target > 0 { target } else { max_kbps * 4 / 5 };
                let mx = if target > 0 && !size { t * 3 / 2 } else if target > 0 { t } else { max_kbps };
                s(&mut a, &["-rc", "vbr_peak", "-b:v", &format!("{t}k"), "-maxrate", &format!("{mx}k"), "-bufsize", &format!("{}k", mx * 2)]);
            } else {
                let q = cq(enc, codec, out.quality());
                s(&mut a, &["-rc", "cqp", "-qp_i", &q.to_string(), "-qp_p", &(q + if codec == "av1" { 8 } else { 2 }).to_string()]);
                if codec == "h264" {
                    s(&mut a, &["-qp_b", &(q + 2).to_string()]);
                }
            }
        }
        "qsv" => {
            s(&mut a, &["-preset", p]);
            if target > 0 || max_kbps > 0 {
                let t = if target > 0 { target } else { max_kbps * 4 / 5 };
                let mx = if target > 0 && !size { t * 3 / 2 } else if target > 0 { t } else { max_kbps };
                s(&mut a, &["-b:v", &format!("{t}k"), "-maxrate", &format!("{mx}k"), "-bufsize", &format!("{}k", mx * 2)]);
            } else {
                s(&mut a, &["-global_quality", &cq(enc, codec, out.quality()).to_string()]);
            }
        }
        _ => {
            match enc {
                "svtav1" => s(&mut a, &["-preset", p]),
                "aom" => s(&mut a, &["-cpu-used", p, "-row-mt", "1"]),
                _ => s(&mut a, &["-preset", p]),
            }
            if target > 0 {
                let mx = if size { target } else { target * 3 / 2 };
                s(&mut a, &["-b:v", &format!("{target}k")]);
                if enc == "svtav1" {
                    // SVT-AV1 has no VBV here; its own rate control keeps the average.
                } else {
                    s(&mut a, &["-maxrate", &format!("{mx}k"), "-bufsize", &format!("{}k", mx * 2)]);
                }
            } else {
                let q = cq(enc, codec, out.quality()).to_string();
                if enc == "aom" {
                    s(&mut a, &["-crf", &q, "-b:v", "0"]);
                } else {
                    s(&mut a, &["-crf", &q]);
                }
                if max_kbps > 0 && enc != "svtav1" {
                    s(&mut a, &["-maxrate", &format!("{max_kbps}k"), "-bufsize", &format!("{}k", max_kbps * 2)]);
                }
            }
            if enc == "x265" {
                s(&mut a, &["-x265-params", "log-level=error"]);
            }
        }
    }
    if codec == "hevc" && out.format() != "mkv" {
        // Windows' Films & TV, Apple players and browsers want HEVC in MP4/MOV tagged hvc1.
        s(&mut a, &["-tag:v", "hvc1"]);
    }
    a
}

pub fn audio_args(out: &Output) -> Vec<String> {
    let k = format!("{}k", out.audio_kbps());
    match out.audio() {
        "opus" => vec!["-c:a".into(), "libopus".into(), "-b:a".into(), k],
        _ => vec!["-c:a".into(), "aac".into(), "-b:a".into(), k],
    }
}

pub fn check(out: &Output) -> Result<(), String> {
    if out.format() == "mov" && out.codec() == "av1" {
        return Err("MOV files cannot hold AV1 video. Pick MP4 or MKV, or another codec.".into());
    }
    if out.format() == "mov" && out.audio() == "opus" {
        return Err("MOV files cannot hold Opus audio. Pick AAC, or MP4 or MKV.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_the_old_export() {
        let o = Output::default();
        assert!(o.content_default() && o.video_default() && o.audio_default());
        assert_eq!(video_args("nvenc", &o, 0, 10.0, 1), crate::editor::video_codec_args_capped("nvenc", 0));
        assert_eq!(video_args("x264", &o, 8000, 10.0, 1), crate::editor::video_codec_args_capped("x264", 8000));
        assert_eq!(audio_args(&o), vec!["-c:a", "aac", "-b:a", "160k"]);
        assert_eq!(o.ext(), "mp4");
        assert!(o.custom_name().is_none());
    }

    #[test]
    fn size_target_leaves_room_for_audio() {
        let o = Output { rate: "size".into(), size_mb: 10.0, ..Default::default() };
        assert_eq!(o.target_kbps(20.0, 1), 3720);
        let a = video_args("x264", &o, 0, 20.0, 1);
        assert!(a.windows(2).any(|w| w[0] == "-b:v" && w[1] == "3720k") && a.windows(2).any(|w| w[0] == "-maxrate" && w[1] == "3720k"), "{a:?}");
    }

    #[test]
    fn sound_never_pushes_a_file_over_its_target_size() {
        let discord = Output { rate: "size".into(), size_mb: 9.5, audio_kbps: 128, ..Default::default() };
        let sound = |secs, tracks, mix| discord.sound_for_size(secs, tracks, mix);
        assert_eq!(sound(150.0, 4, true), Ok(SizedSound { only_the_mix: true, kbps_per_track: 128 }));
        assert_eq!(sound(150.0, 4, false), Ok(SizedSound { only_the_mix: false, kbps_per_track: 38 }));
        assert_eq!(sound(10.0, 4, true), Ok(SizedSound { only_the_mix: false, kbps_per_track: 128 }), "a short clip has room for its tracks");
        assert_eq!(sound(400.0, 1, true), Ok(SizedSound { only_the_mix: false, kbps_per_track: 57 }));
        assert_eq!(sound(600.0, 1, false), Err(TOO_LONG_FOR_SIZE.into()));
        assert_eq!(sound(700.0, 0, false), Ok(SizedSound { only_the_mix: false, kbps_per_track: 32 }), "no sound, more room");
        for secs in [5.0, 30.0, 60.0, 150.0, 300.0, 500.0, 5000.0] {
            for tracks in 0..=6 {
                for mix in [false, true] {
                    let Ok(s) = sound(secs, tracks, mix) else { continue };
                    let n = if s.only_the_mix { 1 } else { tracks };
                    let o = Output { audio_kbps: s.kbps_per_track, ..discord.clone() };
                    let bytes = (o.target_kbps(secs, n) as usize + s.kbps_per_track as usize * n) as f64 * 125.0 * secs;
                    assert!(bytes <= 9.5e6, "{secs} s, {tracks} tracks: {bytes}");
                    assert!(n > 0 || bytes > 9.1e6, "{secs} s without sound leaves {bytes}");
                }
            }
        }
    }

    #[test]
    fn scale_keeps_the_short_side() {
        let o = Output { height: 720, ..Default::default() };
        assert_eq!(o.scale_filter(2560, 1440).as_deref(), Some("scale=-2:720:flags=lanczos,setsar=1"));
        assert_eq!(o.scale_filter(1080, 1920).as_deref(), Some("scale=720:-2:flags=lanczos,setsar=1"));
        assert_eq!(Output { height: 1080, ..Default::default() }.scale_filter(1920, 1080), None);
    }

    #[test]
    fn hevc_mp4_is_tagged() {
        let o = Output { codec: "hevc".into(), ..Default::default() };
        let a = video_args("nvenc", &o, 0, 10.0, 1);
        assert!(a.contains(&"hevc_nvenc".to_string()) && a.contains(&"hvc1".to_string()), "{a:?}");
        assert!(check(&Output { format: "mov".into(), codec: "av1".into(), ..Default::default() }).is_err());
    }

    #[test]
    fn names_are_cleaned() {
        let o = Output { name: "  My clip.mp4 ".into(), ..Default::default() };
        assert_eq!(o.custom_name().as_deref(), Some("My clip"));
        let o = Output { name: "a:b?".into(), ..Default::default() };
        assert!(o.custom_name().is_some_and(|n| !n.contains(':') && !n.contains('?')));
    }

    #[test]
    fn blur_export_is_never_squeezed() {
        let set = Output { height: 720, fps: 60, codec: "hevc".into(), encoder: "cpu".into(), rate: "bitrate".into(), kbps: 12000, quality: "low".into(), speed: "slow".into(), format: "mkv".into(), audio: "opus".into(), audio_kbps: 384, name: "n".into(), dir: "d".into(), size_mb: 10.0 };
        let b = set.for_blur();
        assert!(b.video_default() && b.fps == 0, "{b:?}");
        assert_eq!((b.height, b.format(), b.audio(), b.audio_kbps(), b.name.as_str(), b.dir.as_str()), (720, "mkv", "opus", 384, "n", "d"));
        for (enc, key, level) in [("nvenc", "-cq", "13"), ("amf", "-qp_i", "12"), ("qsv", "-global_quality", "13"), ("x264", "-crf", "12")] {
            let a = crate::editor::mezzanine_quality(video_args(enc, &b, 0, 30.0, 4));
            let at = a.iter().position(|x| x == key).unwrap_or_else(|| panic!("{enc}: {a:?}"));
            assert_eq!(a[at + 1], level, "{enc}: {a:?}");
            let preset = a.iter().position(|x| x == "-preset").map(|at| a[at + 1].as_str());
            assert_eq!(preset, match enc { "nvenc" => Some("p1"), "qsv" => Some("medium"), "x264" => Some("ultrafast"), _ => None }, "{enc}: {a:?}");
            assert!(!a.iter().any(|x| x == "-maxrate" || x == "12000k"), "{enc}: {a:?}");
            let before = crate::editor::mezzanine_quality(video_args(enc, &Output { encoder: String::new(), codec: String::new(), ..set.clone() }, 0, 30.0, 4));
            assert!(before.iter().any(|x| x == "12000k"), "{enc}: {before:?}");
        }
    }

    #[test]
    #[ignore]
    fn real_exports() {
        use crate::editor::{self, ExportOpts, Range};
        let dir = std::env::temp_dir().join(format!("expout-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("GLINT_DATA_DIR", dir.join("data"));
        let ffmpeg = util::find_exe("", "ffmpeg").expect("ffmpeg on PATH");
        let src = dir.join("src.mp4");
        let ok = util::hidden_cmd(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=120:d=8", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8", "-c:v", "libx264", "-preset", "ultrafast", "-g", "120", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k"])
            .arg(&src)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let meta = crate::library::register(&ffmpeg, &src, "src", "Test", "clip");
        let s = crate::settings::Settings { clips_dir: dir.to_string_lossy().into_owned(), encoder: "x264".into(), ..Default::default() };
        let probe = |p: &str, what: &str, stream: &str| -> String {
            let o = std::process::Command::new("ffprobe").args(["-v", "error", "-select_streams", stream, "-show_entries", what, "-of", "default=nw=1:nk=1", p]).output().unwrap();
            String::from_utf8_lossy(&o.stdout).trim().replace('\n', ",")
        };
        let cut = vec![Range { start: 1.0, end: 7.0, ..Default::default() }];
        let run = |out: Output| editor::export(&s, &meta, &ExportOpts { segments: cut.clone(), out, ..Default::default() }, &mut |_| {});

        let other = dir.join("elsewhere");
        let m = run(Output { name: "Named cut".into(), dir: other.to_string_lossy().into_owned(), ..Default::default() }).unwrap();
        assert_eq!(m.kind, "trim", "{m:?}");
        assert!(m.path.ends_with("Named cut.mp4") && m.path.contains("elsewhere") && std::path::Path::new(&m.path).is_file(), "{}", m.path);
        assert_eq!(m.title, "Named cut");

        let m = run(Output { height: 480, fps: 30, codec: "hevc".into(), format: "mkv".into(), audio: "opus".into(), audio_kbps: 96, ..Default::default() }).unwrap();
        assert!(m.path.ends_with(".mkv"), "{}", m.path);
        assert_eq!(probe(&m.path, "stream=codec_name,width,height", "v:0"), "hevc,854,480");
        // MKV states no real average rate (VFR timestamps): count the frames of the 6 s.
        let o = std::process::Command::new("ffprobe").args(["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1", &m.path]).output().unwrap();
        let frames: u32 = String::from_utf8_lossy(&o.stdout).trim().parse().unwrap_or(0);
        assert!((175..=185).contains(&frames), "{frames} frames for 6 s at 30 fps");
        assert_eq!(probe(&m.path, "stream=codec_name", "a:0"), "opus");
        assert_eq!(m.fps, 30);

        let m = editor::export(&s, &meta, &ExportOpts { segments: cut.clone(), mezzanine: true, out: Output { height: 480, fps: 30, ..Default::default() }, ..Default::default() }, &mut |_| {}).unwrap();
        assert_eq!(probe(&m.path, "stream=width,height", "v:0"), "854,480");
        let o = std::process::Command::new("ffprobe").args(["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "default=nw=1:nk=1", &m.path]).output().unwrap();
        let frames: u32 = String::from_utf8_lossy(&o.stdout).trim().parse().unwrap_or(0);
        assert!((710..=730).contains(&frames), "{frames} frames for 6 s at 120 fps");
        assert_eq!(m.fps, 120);

        let starved = Output { codec: "hevc".into(), rate: "bitrate".into(), kbps: 300, speed: "slow".into(), ..Default::default() };
        let plain = run(starved.clone()).unwrap();
        let m = editor::export(&s, &meta, &ExportOpts { segments: cut.clone(), mezzanine: true, out: starved, ..Default::default() }, &mut |_| {}).unwrap();
        assert_eq!(probe(&m.path, "stream=codec_name", "v:0"), "h264");
        assert_eq!(probe(&plain.path, "stream=codec_name", "v:0"), "hevc");
        let (kept, squeezed) = (std::fs::metadata(&m.path).unwrap().len(), std::fs::metadata(&plain.path).unwrap().len());
        assert!(kept > squeezed * 2, "for Blur {kept} bytes, the 300 kbit/s export {squeezed} bytes");

        let count = |p: &str| -> u32 {
            let o = std::process::Command::new("ffprobe").args(["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "default=nw=1:nk=1", p]).output().unwrap();
            String::from_utf8_lossy(&o.stdout).trim().parse().unwrap_or(0)
        };
        let pieces = |src: &crate::library::ClipMeta, a: (f64, f64), b: (f64, f64), out: Output| editor::export(&s, src, &ExportOpts { segments: [a, b].map(|(start, end)| Range { start, end, ..Default::default() }).to_vec(), out, ..Default::default() }, &mut |_| {}).unwrap();
        let noisy = dir.join("noisy.mp4");
        assert!(util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=60:d=6,noise=alls=30:allf=t", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p"]).arg(&noisy).status().unwrap().success());
        let noisy = crate::library::register(&ffmpeg, &noisy, "noisy", "Test", "clip");
        let m = pieces(&noisy, (0.5, 2.5), (3.5, 5.5), Output { codec: "hevc".into(), rate: "bitrate".into(), kbps: 3000, speed: "fast".into(), ..Default::default() });
        let br: f64 = probe(&m.path, "stream=bit_rate", "v:0").parse().unwrap_or(0.0);
        assert!(br > 2.1e6 && br < 3.9e6, "two pieces at 3000 kbit/s have {br} bit/s");
        assert_eq!((count(&m.path), m.fps), (240, 60));

        let still = dir.join("still.mp4");
        assert!(util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=60:d=10,select='lt(t,1.5)+gte(t,8)'", "-fps_mode", "vfr", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]).arg(&still).status().unwrap().success());
        let still = crate::library::ClipMeta { fps: 60, ..crate::library::register(&ffmpeg, &still, "still", "Test", "clip") };
        let m = pieces(&still, (0.5, 7.0), (8.5, 9.5), Output { codec: "hevc".into(), ..Default::default() });
        assert_eq!(count(&m.path), 450, "7.5 s at 60 a second, the still stretch filled up");

        let screen = dir.join("144hz.mp4");
        let recorders_60_of_144 = "testsrc2=s=640x360:r=144:d=6,noise=alls=60:allf=t,select='if(gte(t,ld(0)),st(0,max(ld(0),t-1/60)+1/60)*0+1,0)'";
        assert!(util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", recorders_60_of_144, "-fps_mode", "vfr", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p"]).arg(&screen).status().unwrap().success());
        let screen = crate::library::ClipMeta { fps: 60, ..crate::library::register(&ffmpeg, &screen, "screen", "Test", "clip") };
        for (a, b) in [((1.004, 2.5), (3.109, 5.5)), ((0.51, 2.4), (3.013, 5.013))] {
            let m = pieces(&screen, a, b, Output { rate: "bitrate".into(), kbps: 20000, fps: 60, speed: "fast".into(), ..Default::default() });
            let o = std::process::Command::new("ffmpeg").args(["-v", "error", "-i", &m.path, "-vf", "mpdecimate", "-fps_mode", "passthrough", "-f", "framemd5", "-"]).output().unwrap();
            let different = String::from_utf8_lossy(&o.stdout).lines().filter(|l| !l.starts_with('#')).count() as u32;
            let all = count(&m.path);
            assert!(all.abs_diff(((a.1 - a.0 + b.1 - b.0) * 60.0).round() as u32) <= 1 && different + 1 >= all, "{different} different pictures of {all}");
        }

        let m = run(Output { codec: "av1".into(), rate: "size".into(), size_mb: 1.0, speed: "fast".into(), ..Default::default() }).unwrap();
        assert_eq!(probe(&m.path, "stream=codec_name", "v:0"), "av1");
        let bytes = std::fs::metadata(&m.path).unwrap().len() as f64;
        assert!(bytes < 1.25e6 && bytes > 0.4e6, "{bytes} bytes for a 1 MB target");

        let m = run(Output { format: "mov".into(), rate: "bitrate".into(), kbps: 2000, audio: "none".into(), ..Default::default() }).unwrap();
        assert!(m.path.ends_with(".mov"), "{}", m.path);
        assert_eq!(probe(&m.path, "stream=codec_name", "a"), "");
        let br: f64 = probe(&m.path, "format=bit_rate", "v:0").parse().unwrap_or(0.0);
        assert!(br > 1.2e6 && br < 3.0e6, "{br} bit/s for 2000k");

        let lo = run(Output { quality: "low".into(), ..Default::default() }).unwrap();
        let hi = run(Output { quality: "best".into(), ..Default::default() }).unwrap();
        assert!(std::fs::metadata(&lo.path).unwrap().len() < std::fs::metadata(&hi.path).unwrap().len());

        assert!(run(Output { format: "mov".into(), codec: "av1".into(), ..Default::default() }).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
