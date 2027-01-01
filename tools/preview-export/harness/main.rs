#![allow(dead_code, unused_imports, unused_variables)]

#[path = "../../../src-tauri/src/edcache.rs"]
mod edcache;
#[path = "../../../src-tauri/src/editor.rs"]
mod editor;
#[path = "../../../src-tauri/src/expout.rs"]
mod expout;
#[path = "../../../src-tauri/src/ffrun.rs"]
mod ffrun;
#[path = "../../../src-tauri/src/ovcrop.rs"]
mod ovcrop;
#[path = "../../../src-tauri/src/selftest.rs"]
mod selftest;

mod cfa {
    use std::path::*;
    pub const BLOCKED: &str = "blocked";
    pub fn explain(e: String, _: &Path) -> String { e }
    pub fn stage(d: &Path) -> PathBuf { d.to_path_buf() }
    pub fn land(_: &Path, _: &Path) -> std::io::Result<()> { Ok(()) }
}

mod naming {
    pub const TAG_EDITED: &str = "edited";
    pub fn derived_title(t: &str, tag: &str) -> String { format!("{t} ({tag})") }
}

mod plat {
    pub fn home() -> std::path::PathBuf { "/home".into() }
}

mod recorder {
    pub fn enc_label(_: &str) -> &'static str { "x264" }
}

mod rules {
    pub fn look_color(_: &crate::settings::Settings, _: &str) -> Option<crate::editor::Color> { None }
}

mod settings {
    #[derive(Clone, Default)]
    pub struct Settings { pub clips_dir: String, pub ffmpeg_path: String, pub encoder: String, pub hw_decode: String }
}

mod projexport {
    pub struct TmpFile(pub std::path::PathBuf);
    pub fn seeks_exactly(_: &str) -> bool { true }
    pub fn sweep_tmp() -> usize { 0 }
}

mod clip {
    use crate::{library::ClipMeta, settings::Settings, util};
    use std::path::*;
    pub const MIN_TRIM: f64 = 0.5;
    pub fn output_dir(_: &Settings, _: &ClipMeta) -> (PathBuf, String) { (util::data_dir(), String::new()) }
    pub fn reserve_path(d: &Path, _: &str, ext: &str) -> PathBuf { d.join(format!("out-{}.{ext}", util::new_id())) }
    pub fn streams_once(t: &str) -> Vec<&str> { t.lines().collect() }
    pub fn format_args(ext: &str) -> &'static [&'static str] {
        match ext {
            "mkv" => &["-bsf:a", r"noise=drop=lte(pts+d\,0)", "-f", "matroska"],
            _ => &["-movflags", "+faststart"],
        }
    }
    pub const TITLE_TAGS: &str = "title,name,handler_name";
    pub fn titles_in(t: &str) -> Vec<String> { t.lines().filter(|l| l.starts_with("index=")).map(|_| String::new()).collect() }
    pub fn title_args(i: usize, title: &str) -> [String; 4] { [format!("-metadata:s:a:{i}"), format!("title={title}"), format!("-metadata:s:a:{i}"), format!("handler_name={title}")] }
    pub fn trim(_: &Settings, _: &ClipMeta, _: f64, _: f64, _: bool) -> Result<ClipMeta, String> { Err("no lossless cut in the harness".into()) }
}

mod library {
    use serde::{Deserialize, Serialize};
    use std::path::*;
    #[derive(Clone, Debug, Default, Serialize, Deserialize)]
    pub struct ClipMeta { pub id: String, pub path: String, pub title: String, pub game: String, pub created: u64, pub duration: f64, pub size: u64, pub width: u32, pub height: u32, pub fps: u32, pub kind: String, pub folder: String, pub made: Vec<String>, pub draft: bool, pub audio_tracks: u32, pub joins: Vec<f64>, pub join_names: Vec<String> }
    #[derive(Clone, Debug, Default)]
    pub struct Probe { pub duration: f64, pub width: u32, pub height: u32, pub fps: u32, pub full_fps: u32, pub frames: u64, pub video_streams: u32, pub audio_streams: u32, pub vcodec: String }
    pub fn ffprobe_for(_: &Path) -> Option<PathBuf> { crate::util::find_exe("", "ffprobe") }
    pub fn made_from(_: &ClipMeta, _: &[&str]) -> Vec<String> { vec![] }
    pub fn moving_fps(_: &Path, _: &Path, _: f64) -> Option<u32> { None }
    pub fn on_its_side(_: &serde_json::Value) -> bool { false }
    pub fn probe(ffmpeg: &Path, f: &Path, _: bool) -> Option<Probe> {
        let o = std::process::Command::new(ffprobe_for(ffmpeg)?).args(["-v", "error", "-show_entries", "stream=codec_type,width,height,avg_frame_rate:format=duration", "-of", "json"]).arg(f).output().ok()?;
        let j: serde_json::Value = serde_json::from_slice(&o.stdout).ok()?;
        let streams = j["streams"].as_array()?;
        let v = streams.iter().find(|s| s["codec_type"] == "video")?;
        let (n, d) = v["avg_frame_rate"].as_str()?.split_once('/')?;
        let fps = (n.parse::<f64>().ok()? / d.parse::<f64>().ok()?).round() as u32;
        let count = |kind: &str| streams.iter().filter(|s| s["codec_type"] == kind).count() as u32;
        Some(Probe { duration: j["format"]["duration"].as_str()?.parse().ok()?, width: v["width"].as_u64()? as u32, height: v["height"].as_u64()? as u32, fps, full_fps: fps, video_streams: count("video"), audio_streams: count("audio"), ..Default::default() })
    }
    pub fn register(ffmpeg: &Path, file: &Path, title: &str, game: &str, kind: &str) -> ClipMeta {
        let p = probe(ffmpeg, file, false).unwrap_or_default();
        ClipMeta { id: "c".into(), path: file.to_string_lossy().into(), title: title.into(), game: game.into(), kind: kind.into(), duration: p.duration, width: p.width, height: p.height, fps: p.fps, ..Default::default() }
    }
}

mod util {
    use std::path::*;
    use std::process::{Child, Command};
    pub fn exe_key(exe: &Path) -> String { exe.display().to_string() }
    pub fn new_id() -> String {
        use std::sync::atomic::*;
        static N: AtomicU64 = AtomicU64::new(0);
        format!("{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst))
    }
    pub fn data_dir() -> PathBuf {
        let d = PathBuf::from(std::env::var("GLINT_DATA_DIR").expect("GLINT_DATA_DIR names the folder for the exports"));
        let _ = std::fs::create_dir_all(&d);
        d
    }
    pub fn tmp_dir() -> PathBuf {
        let d = data_dir().join("tmp");
        let _ = std::fs::create_dir_all(&d);
        d
    }
    pub fn log(m: &str) { if std::env::var("VERBOSE").is_ok() { eprintln!("log: {m}") } }
    pub fn hidden_cmd(p: &Path) -> Command { Command::new(p) }
    pub fn hidden_cmd_low(p: &Path) -> Command { Command::new(p) }
    pub fn hidden_cmd_export(p: &Path) -> Command { Command::new(p) }
    pub fn track_child(_: &Child) {}
    pub fn child_is_tracked(_: &Child) -> bool { true }
    pub fn find_exe(_: &str, name: &str) -> Option<PathBuf> { std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))).find(|p| p.is_file()) }
    pub fn sanitize_filename(s: &str) -> String { s.replace('/', "_") }
    pub fn sv(a: &[&str]) -> Vec<String> { a.iter().map(|s| s.to_string()).collect() }
    pub fn last_lines(b: &[u8], n: usize) -> String {
        let s = String::from_utf8_lossy(b).into_owned();
        let v: Vec<&str> = s.lines().collect();
        v[v.len().saturating_sub(n)..].join("\n")
    }
    pub fn move_file(a: &Path, b: &Path) -> std::io::Result<()> { std::fs::rename(a, b) }
    pub fn unix_ms() -> u64 { 0 }
    pub fn x264_threads(_: bool) -> Vec<String> { vec![] }
}

fn run() -> Result<String, String> {
    let a: Vec<String> = std::env::args().collect();
    let [_, what, clip, json] = a.as_slice() else { return Err("usage: export-harness export|args <clip> <json>".into()) };
    let ffmpeg = util::find_exe("", "ffmpeg").ok_or("ffmpeg is not on the PATH")?;
    let src = library::register(&ffmpeg, std::path::Path::new(clip), "src", "", "clip");
    let s = settings::Settings { encoder: "x264".into(), hw_decode: "off".into(), ..Default::default() };
    let text = std::fs::read_to_string(json).map_err(|e| format!("{json}: {e}"))?;
    let bad = |e: serde_json::Error| format!("{json}: {e}");
    match what.as_str() {
        "export" => editor::export(&s, &src, &serde_json::from_str(&text).map_err(bad)?, &mut |_| {}).map(|m| m.path),
        "args" => {
            let edits: std::collections::BTreeMap<String, editor::ExportOpts> = serde_json::from_str(&text).map_err(bad)?;
            let all: Result<std::collections::BTreeMap<_, _>, String> = edits.iter().map(|(name, o)| Ok((name, editor::export_args(&s, &src, o).map_err(|e| format!("{name}: {e}"))?))).collect();
            serde_json::to_string(&all?).map_err(|e| e.to_string())
        }
        _ => Err(format!("{what}? export or args")),
    }
}

fn main() {
    match run() {
        Ok(out) => println!("{out}"),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1)
        }
    }
}
