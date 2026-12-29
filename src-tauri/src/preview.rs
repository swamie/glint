use crate::core::Core;
use crate::util;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const MAX_BYTES: u64 = 3 << 30;

static SOFTWARE_PLAYER: AtomicBool = AtomicBool::new(false);

#[cfg_attr(windows, allow(dead_code))]
pub fn set_software_player(on: bool) {
    SOFTWARE_PLAYER.store(on, Ordering::Relaxed);
}

fn enabled() -> bool {
    !std::env::var("GLINT_NO_PREVIEW").is_ok_and(|v| v == "1")
}

fn heavy_copies() -> bool {
    SOFTWARE_PLAYER.load(Ordering::Relaxed) || std::env::var("GLINT_PREVIEW").is_ok_and(|v| v == "1")
}

pub fn dir() -> PathBuf {
    util::data_dir().join("previews")
}

static KNOWN: Mutex<Option<HashMap<String, Option<PathBuf>>>> = Mutex::new(None);
static MAKING: Mutex<Vec<String>> = Mutex::new(Vec::new());
static ONE: Mutex<()> = Mutex::new(());

fn key(path: &Path) -> Option<String> {
    let m = std::fs::metadata(path).ok()?;
    let t = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    Some(format!("{}|{}|{t}", path.display(), m.len()))
}

fn file_for(key: &str) -> PathBuf {
    // FNV-1a, 64 bit: a name that stays the same from one start of Glint to the next.
    let mut h: u64 = 0xcbf29ce484222325;
    for b in key.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    dir().join(format!("{h:016x}-2.mp4"))
}

#[derive(Serialize, Clone)]
pub struct Making {
    pub path: String,
}

#[derive(Serialize, Clone)]
pub struct Ready {
    pub path: String,
    pub preview: String,
}

pub fn get(core: &Arc<Core>, path: &str) -> String {
    if !enabled() {
        return String::new();
    }
    let p = Path::new(path);
    if p.starts_with(dir()) {
        return String::new();
    }
    let Some(k) = key(p) else { return String::new() };
    if let Some(known) = KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).get(&k) {
        return match known {
            Some(f) if f.is_file() => {
                touch(f);
                f.to_string_lossy().into_owned()
            }
            _ => String::new(),
        };
    }
    let file = file_for(&k);
    if std::fs::metadata(&file).is_ok_and(|m| m.len() > 10_000) {
        touch(&file);
        KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).insert(k, Some(file.clone()));
        return file.to_string_lossy().into_owned();
    }
    {
        let mut making = MAKING.lock().unwrap();
        if making.contains(&k) {
            return String::new();
        }
        making.push(k.clone());
    }
    let (core, path) = (core.clone(), path.to_string());
    let _ = std::thread::Builder::new().name("preview".into()).spawn(move || {
        let made = make(&core, Path::new(&path), &file);
        MAKING.lock().unwrap().retain(|m| *m != k);
        match made {
            Ok(true) => {
                KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).insert(k, Some(file.clone()));
                core.emit("preview-ready", Ready { path, preview: file.to_string_lossy().into_owned() });
                prune();
            }
            Ok(false) => {
                KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).insert(k, None);
            }
            Err(e) => {
                util::log(&format!("preview: {path}: {e}"));
                core.emit("preview-failed", Ready { path: path.clone(), preview: String::new() });
                KNOWN.lock().unwrap().get_or_insert_with(HashMap::new).insert(k, None);
            }
        }
    });
    String::new()
}

fn touch(f: &Path) {
    if let Ok(file) = std::fs::File::options().append(true).open(f) {
        let _ = file.set_modified(std::time::SystemTime::now());
    }
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Info {
    pub fps: f64,
    pub height: u32,
    pub rate: u64,
    pub codec: String,
    pub pix_fmt: String,
    pub turn: u8,
    pub audio: Vec<String>,
}

fn probe(ffprobe: &Path, clip: &Path) -> Option<Info> {
    let out = util::hidden_cmd(ffprobe)
        .args(["-v", "error", "-show_entries", "stream=codec_type,codec_name,pix_fmt,avg_frame_rate,height,bit_rate:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data=rotation:format=bit_rate", "-of", "json"])
        .arg(clip)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    parse(&serde_json::from_slice(&out.stdout).ok()?)
}

fn parse(j: &serde_json::Value) -> Option<Info> {
    let num = |v: &serde_json::Value| -> Option<f64> { v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())) };
    let streams = j["streams"].as_array()?;
    let v = streams.iter().find(|st| st["codec_type"] == "video" && st["disposition"]["attached_pic"].as_i64() != Some(1))?;
    let fps = v["avg_frame_rate"]
        .as_str()
        .and_then(|r| {
            let (a, b) = r.split_once('/')?;
            let (a, b) = (a.parse::<f64>().ok()?, b.parse::<f64>().ok()?);
            (b > 0.0).then_some(a / b)
        })
        .unwrap_or(0.0);
    let rot = v["side_data_list"].as_array().and_then(|l| l.iter().find_map(|d| num(&d["rotation"]))).or_else(|| num(&v["tags"]["rotate"])).unwrap_or(0.0);
    Some(Info {
        fps,
        height: v["height"].as_u64().unwrap_or(0) as u32,
        rate: num(&v["bit_rate"]).or_else(|| num(&j["format"]["bit_rate"])).unwrap_or(0.0) as u64,
        codec: v["codec_name"].as_str().unwrap_or_default().to_string(),
        pix_fmt: v["pix_fmt"].as_str().unwrap_or_default().to_string(),
        turn: ((rot / 90.0).round() as i64).rem_euclid(4) as u8,
        audio: streams.iter().filter(|st| st["codec_type"] == "audio").map(|st| st["codec_name"].as_str().unwrap_or_default().to_string()).collect(),
    })
}

pub fn needed(fps: f64, height: u32, rate: u64) -> bool {
    fps > 75.0 || height > 1080 || rate > 25_000_000
}

/// True when the window's player can decode this picture. Windows: WebView2 (Chromium) has H.264 in 8 bit,
/// VP8, VP9 and AV1 of its own; HEVC only with a Store extension and a GPU that has it, so it gets a copy.
/// Linux: the AppImage's GStreamer has openh264 for 8 bit H.264 and libvpx for VP8 / VP9 (no FFmpeg-based
/// decoders may be bundled), and a turned picture is turned by ffmpeg in the copy rather than trusted to it.
pub fn playable_video(codec: &str, pix_fmt: &str, turn: u8, windows: bool) -> bool {
    let eight_bit = matches!(pix_fmt, "yuv420p" | "yuvj420p" | "nv12");
    match codec {
        "h264" => eight_bit && (windows || turn == 0),
        "vp8" => windows || turn == 0,
        "vp9" => (windows || (eight_bit && turn == 0)) && !pix_fmt.contains("444"),
        "av1" => windows && !pix_fmt.contains("444") && !pix_fmt.contains("12"),
        _ => false,
    }
}

/// True when the player can play this sound (both windows have AAC, MP3, Opus, Vorbis and FLAC).
pub fn playable_audio(codec: &str) -> bool {
    matches!(codec, "aac" | "mp3" | "opus" | "vorbis" | "flac")
}

pub fn copy_reason(info: &Info, windows: bool, heavy: bool) -> &'static str {
    if !playable_video(&info.codec, &info.pix_fmt, info.turn, windows) {
        "picture"
    } else if info.audio.iter().any(|a| !playable_audio(a)) {
        "sound"
    } else if heavy && needed(info.fps, info.height, info.rate) {
        "heavy"
    } else {
        ""
    }
}

fn make(core: &Arc<Core>, clip: &Path, out: &Path) -> Result<bool, String> {
    let ffmpeg = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").ok_or("ffmpeg was not found")?;
    let ffprobe = crate::deps::ffprobe_path(Some(&ffmpeg)).ok_or("ffprobe was not found")?;
    let info = probe(&ffprobe, clip).ok_or("the clip could not be read")?;
    let why = copy_reason(&info, cfg!(windows), heavy_copies());
    if why.is_empty() {
        return Ok(false);
    }
    core.emit("preview-making", Making { path: clip.to_string_lossy().into_owned() });
    let Info { fps, height, rate, .. } = info.clone();
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::create_dir_all(dir()).map_err(|e| e.to_string())?;
    let tmp = out.with_extension("part.mp4");
    let started = std::time::Instant::now();
    let nvenc: &[&str] = &["-c:v", "h264_nvenc", "-preset", "p3", "-rc", "vbr", "-cq", "26", "-b:v", "0", "-maxrate", "8M", "-bufsize", "16M"];
    let x264: &[&str] = &["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-maxrate", "8M", "-bufsize", "16M"];
    // A distribution's "free" ffmpeg has no x264: OpenH264 then (Linux).
    let openh264: &[&str] = &["-c:v", "libopenh264", "-b:v", "8M"];
    let cuda: &[&str] = &["-hwaccel", "cuda"];
    let sound: &[&str] = if info.audio.iter().all(|a| playable_audio(a)) { &["-c:a", "copy"] } else { &["-c:a", "aac", "-b:a", "192k"] };
    // A seek decodes from the key picture before it. One every 15 pictures keeps that under a quarter second with
    // openh264 on one core; the copy is somewhat larger.
    let vf = if why == "heavy" || fps > 60.5 || fps <= 0.0 { "fps=60,scale=-2:'trunc(min(1080,ih)/2)*2'" } else { "scale=-2:'trunc(min(1080,ih)/2)*2'" };
    let mut last = String::new();
    for (input, enc) in [(cuda, nvenc), (&[][..], nvenc), (&[][..], x264), (&[][..], openh264)] {
        let mut cmd = util::hidden_cmd_export(&ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"])
            .args(input)
            .arg("-i")
            .arg(clip)
            // V: the video, never a cover picture stored with it.
            .args(["-map", "0:V:0", "-map", "0:a?", "-vf", vf])
            .args(enc)
            .args(["-profile:v", "high", "-bf", "0", "-g", "15", "-pix_fmt", "yuv420p"])
            .args(sound)
            .args(["-sn", "-dn", "-movflags", "+faststart"])
            .arg(&tmp);
        let run = util::output_tracked(&mut cmd).map_err(|e| format!("could not start ffmpeg: {e}"))?;
        if run.status.success() && std::fs::metadata(&tmp).is_ok_and(|m| m.len() > 10_000) {
            std::fs::rename(&tmp, out).map_err(|e| e.to_string())?;
            let size = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
            util::log(&format!(
                "preview: {} ({}, {}, {fps:.0} fps, {height} lines, {:.0} Mbit/s, sound {:?}; reason: {why}) -> {:.1} MB, with {}{} in {:.1} s",
                clip.display(),
                info.codec,
                info.pix_fmt,
                rate as f64 / 1e6,
                info.audio,
                size as f64 / 1e6,
                enc[1],
                if input.is_empty() { "" } else { " (NVDEC)" },
                started.elapsed().as_secs_f64()
            ));
            return Ok(true);
        }
        last = util::last_lines(&run.stderr, 1);
        let _ = std::fs::remove_file(&tmp);
    }
    Err(format!("ffmpeg could not make the preview: {last}"))
}

#[cfg_attr(windows, allow(dead_code))]
pub fn sound(core: &Arc<Core>, path: &str) -> Result<String, String> {
    let clip = Path::new(path);
    let k = key(clip).ok_or("the clip is gone")?;
    let out = file_for(&k).with_extension("sound.m4a");
    if out.is_file() {
        touch(&out);
        return Ok(out.to_string_lossy().into_owned());
    }
    let ffmpeg = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").ok_or("ffmpeg was not found")?;
    std::fs::create_dir_all(dir()).map_err(|e| e.to_string())?;
    let tmp = out.with_extension("part.m4a");
    let run = util::hidden_cmd_export(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(clip)
        .args(["-map", "0:a", "-vn", "-c", "copy", "-movflags", "+faststart"])
        .arg(&tmp)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("could not start ffmpeg: {e}"))?;
    if !run.status.success() || !tmp.is_file() {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("no sound copy: {}", util::last_lines(&run.stderr, 1)));
    }
    std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().into_owned())
}

pub fn prune() {
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = std::fs::read_dir(dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            m.is_file().then(|| (m.modified().unwrap_or(std::time::UNIX_EPOCH), m.len(), e.path()))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let mut total = 0u64;
    for (_, len, path) in files {
        total += len;
        if total > MAX_BYTES || (path.to_string_lossy().ends_with(".part.mp4") || path.to_string_lossy().ends_with(".part.m4a")) && MAKING.lock().unwrap().is_empty() {
            let _ = std::fs::remove_file(&path);
            if let Some(known) = KNOWN.lock().unwrap().as_mut() {
                known.retain(|_, f| f.as_deref() != Some(path.as_path()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(codec: &str, pix: &str, audio: &[&str]) -> Info {
        Info { fps: 60.0, height: 1080, rate: 10_000_000, codec: codec.into(), pix_fmt: pix.into(), turn: 0, audio: audio.iter().map(|a| a.to_string()).collect() }
    }

    #[test]
    fn files_the_player_cannot_decode_get_a_copy() {
        assert_eq!(copy_reason(&info("h264", "yuv420p", &["aac", "aac"]), true, false), "");
        assert_eq!(copy_reason(&info("h264", "yuv420p", &["aac"]), false, false), "");
        for (c, p) in [("hevc", "yuv420p"), ("hevc", "yuv420p10le"), ("h264", "yuv420p10le"), ("mpeg4", "yuv420p"), ("prores", "yuv422p10le"), ("wmv3", "yuv420p")] {
            assert_eq!(copy_reason(&info(c, p, &["aac"]), true, false), "picture", "{c} {p}");
            assert_eq!(copy_reason(&info(c, p, &["aac"]), false, false), "picture", "{c} {p}");
        }
        assert_eq!(copy_reason(&info("av1", "yuv420p", &[]), true, false), "");
        assert_eq!(copy_reason(&info("av1", "yuv420p", &[]), false, false), "picture");
        assert_eq!(copy_reason(&info("h264", "yuv420p", &["ac3"]), true, false), "sound");
        assert_eq!(copy_reason(&info("h264", "yuv420p", &["pcm_s16le"]), false, false), "sound");
        let mut turned = info("h264", "yuv420p", &["aac"]);
        turned.turn = 1;
        assert_eq!(copy_reason(&turned, true, false), "");
        assert_eq!(copy_reason(&turned, false, false), "picture");
        let mut heavy = info("h264", "yuv420p", &["aac"]);
        heavy.fps = 180.0;
        assert_eq!(copy_reason(&heavy, false, false), "");
        assert_eq!(copy_reason(&heavy, false, true), "heavy");
    }

    #[test]
    fn probe_json_is_read() {
        let j: serde_json::Value = serde_json::from_str(r#"{"streams":[{"codec_type":"video","codec_name":"png","pix_fmt":"rgb24","height":200,"avg_frame_rate":"0/0","disposition":{"attached_pic":1}},{"codec_type":"video","codec_name":"hevc","pix_fmt":"yuv420p10le","height":1080,"avg_frame_rate":"30000/1001","bit_rate":"9000000","disposition":{"attached_pic":0},"side_data_list":[{"rotation":-90}]},{"codec_type":"audio","codec_name":"aac","disposition":{"attached_pic":0}}],"format":{"bit_rate":"9500000"}}"#).unwrap();
        let i = parse(&j).unwrap();
        assert_eq!((i.codec.as_str(), i.pix_fmt.as_str(), i.height, i.turn, i.rate), ("hevc", "yuv420p10le", 1080, 3, 9_000_000));
        assert!((i.fps - 29.97).abs() < 0.01);
        assert_eq!(i.audio, vec!["aac".to_string()]);
    }

    #[test]
    fn only_heavy_clips_get_a_preview() {
        assert!(super::needed(180.0, 1080, 40_000_000));
        assert!(super::needed(60.0, 1440, 20_000_000));
        assert!(super::needed(60.0, 1080, 50_000_000));
        assert!(!super::needed(60.0, 1080, 15_000_000));
        assert!(!super::needed(30.0, 720, 0));
    }
}
