use crate::core::Core;
use crate::ffrun::{Stop, DISK_FULL};
use crate::jobs::Job;
use crate::library::{self, ClipMeta};
use crate::util::{self, sv};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_CLIPS: usize = 20;
pub const MAX_TOTAL_SECS: f64 = 1800.0;
pub const MAX_DRIFT: f64 = 0.040;
pub use crate::ffrun::CANCELLED;
const AAC_FRAME: f64 = 1024.0;
const GAP: f64 = 0.0002;
const AUDIO_KBPS: u32 = 160;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct VInfo {
    pub codec: String,
    pub profile: String,
    pub width: u32,
    pub height: u32,
    pub pix_fmt: String,
    pub sar: String,
    pub has_b: i64,
    pub field_order: String,
    /// The concat demuxer does not convert time bases between files, so a copy needs them equal.
    pub time_base: String,
    pub fps: f64,
    pub first: f64,
    pub end: f64,
    /// Quarter turns the picture is shown at (0..=3): a phone video stored on its side carries a rotation.
    /// ffmpeg's filters turn it upright, so an encode sees it shown; a copy keeps the first file's turn.
    pub turn: u8,
    pub decoder_setup_hash: String,
    pub plays_only_in_own_file: bool,
}

#[derive(Debug, Clone, Default)]
pub struct AInfo {
    pub codec: String,
    pub profile: String,
    pub rate: u32,
    pub channels: u32,
    pub time_base: String,
    /// Time of the first packet (AAC priming makes it negative, about -0.021 s).
    pub first: f64,
    pub frames: u64,
    pub title: String,
}

impl AInfo {
    /// How long the stream lasts when its packets are played back to back
    /// (AAC: priming and padding included). None when that cannot be known.
    fn played(&self) -> Option<f64> {
        (self.codec == "aac" && self.frames > 0 && self.rate > 0).then(|| self.frames as f64 * AAC_FRAME / self.rate as f64)
    }
    fn same(&self, o: &AInfo) -> bool {
        self.codec == o.codec && self.profile == o.profile && self.rate == o.rate && self.channels == o.channels && self.time_base == o.time_base
    }
}

#[derive(Debug, Clone, Default)]
pub struct Src {
    pub path: PathBuf,
    pub title: String,
    pub start: f64,
    pub duration: f64,
    pub v: Option<VInfo>,
    pub a: Vec<AInfo>,
}

impl Src {
    fn video(&self) -> &VInfo {
        static NONE: std::sync::OnceLock<VInfo> = std::sync::OnceLock::new();
        self.v.as_ref().unwrap_or_else(|| NONE.get_or_init(VInfo::default))
    }
    fn vspan(&self) -> f64 {
        let v = self.video();
        (v.end - v.first).max(0.0)
    }
}

fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.trim().parse().unwrap_or(0.0),
        _ => 0.0,
    }
}
fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}
fn rate(v: &Value) -> f64 {
    let s = v.as_str().unwrap_or("");
    match s.split_once('/') {
        Some((n, d)) => {
            let (n, d) = (n.parse::<f64>().unwrap_or(0.0), d.parse::<f64>().unwrap_or(0.0));
            if d > 0.0 { n / d } else { 0.0 }
        }
        None => s.parse().unwrap_or(0.0),
    }
}

const NEVER: Stop = &|| false;

fn ffprobe_out(ffprobe: &Path, args: &[&str], file: &Path, stop: Stop) -> Option<String> {
    let (status, said) = crate::ffrun::output(util::hidden_cmd(ffprobe).args(args).arg(file), stop).ok()?;
    status.success().then(|| String::from_utf8_lossy(&said).into_owned())
}

fn probe(ffprobe: &Path, file: &Path, title: &str, stop: Stop) -> Result<Src, String> {
    type Key = (PathBuf, u64, Option<std::time::SystemTime>);
    static SEEN: std::sync::Mutex<Vec<(Key, Src, Instant)>> = std::sync::Mutex::new(Vec::new());
    let stamp = |f: &Path| fs::metadata(f).ok().map(|m| (f.to_path_buf(), m.len(), m.modified().ok()));
    let key: Option<Key> = stamp(file);
    if let Some(key) = &key {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        seen.retain(|(_, _, at)| at.elapsed() < Duration::from_secs(60));
        if let Some((_, src, _)) = seen.iter().find(|(k, _, _)| k == key) {
            return Ok(Src { title: title.to_string(), ..src.clone() });
        }
    }
    let src = probe_now(ffprobe, file, title, stop);
    if stop() {
        return Err(CANCELLED.into());
    }
    let src = src?;
    if let Some(key) = key.filter(|k| stamp(file).as_ref() == Some(k)) {
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        if seen.len() >= 256 {
            seen.remove(0);
        }
        seen.push((key, src.clone(), Instant::now()));
    }
    Ok(src)
}

struct Packet {
    stream: i64,
    at: f64,
    discarded: bool,
}

fn probe_now(ffprobe: &Path, file: &Path, title: &str, stop: Stop) -> Result<Src, String> {
    let entries = "stream=index,codec_type,codec_name,profile,width,height,pix_fmt,sample_aspect_ratio,has_b_frames,field_order,avg_frame_rate,time_base,start_time,duration,nb_frames,sample_rate,channels,extradata_hash:stream_tags=title,name,handler_name,rotate:stream_side_data=rotation:stream_disposition=attached_pic:format=start_time,duration";
    let both = format!("{entries}:packet=stream_index,pts_time,flags");
    let merged = ffprobe_out(ffprobe, &["-v", "error", "-show_data_hash", "crc32", "-read_intervals", "%+3", "-show_entries", &both, "-of", "json"], file, stop).and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let (j, packets): (Value, Option<Vec<Packet>>) = match merged {
        Some(j) => {
            let pk = j["packets"].as_array().map(|a| a.iter().filter_map(|p| Some(Packet { stream: p["stream_index"].as_i64()?, at: p["pts_time"].as_str()?.trim().parse().ok()?, discarded: text(&p["flags"]).contains('D') })).collect());
            (j, pk)
        }
        None => {
            let text_json = ffprobe_out(ffprobe, &["-v", "error", "-show_data_hash", "crc32", "-show_entries", entries, "-of", "json"], file, stop).ok_or_else(|| format!("Could not read \"{title}\""))?;
            let j: Value = serde_json::from_str(&text_json).map_err(|_| format!("Could not read \"{title}\""))?;
            let pk = ffprobe_out(ffprobe, &["-v", "error", "-read_intervals", "%+3", "-show_entries", "packet=stream_index,pts_time,flags", "-of", "csv=p=0"], file, stop).map(|csv| {
                csv.lines()
                    .filter_map(|line| {
                        let mut it = line.split(',');
                        Some(Packet { stream: it.next()?.trim().parse().ok()?, at: it.next()?.trim().parse().ok()?, discarded: it.next().is_some_and(|flags| flags.contains('D')) })
                    })
                    .collect()
            });
            (j, pk)
        }
    };
    let fmt = &j["format"];
    let mut src = Src { path: file.to_path_buf(), title: title.to_string(), start: num(&fmt["start_time"]), duration: num(&fmt["duration"]), ..Default::default() };
    let mut kinds: Vec<(i64, bool, usize)> = Vec::new();
    let mut tags: Vec<[String; 3]> = Vec::new();
    for st in j["streams"].as_array().cloned().unwrap_or_default() {
        let index = st["index"].as_i64().unwrap_or(-1);
        let start = num(&st["start_time"]);
        let dur = if st["duration"].is_null() { src.duration - start } else { num(&st["duration"]) };
        match st["codec_type"].as_str() {
            // A cover picture inside the file (attached_pic) is a still, not the video.
            Some("video") if src.v.is_none() && st["disposition"]["attached_pic"].as_i64() != Some(1) => {
                let sar = text(&st["sample_aspect_ratio"]);
                let rot = st["side_data_list"].as_array().and_then(|l| l.iter().find_map(|d| d["rotation"].as_f64())).unwrap_or_else(|| num(&st["tags"]["rotate"]));
                let turn = ((rot / 90.0).round() as i64).rem_euclid(4) as u8;
                src.v = Some(VInfo {
                    codec: text(&st["codec_name"]),
                    profile: text(&st["profile"]),
                    width: st["width"].as_u64().unwrap_or(0) as u32,
                    height: st["height"].as_u64().unwrap_or(0) as u32,
                    pix_fmt: text(&st["pix_fmt"]),
                    sar: if sar.is_empty() || sar == "0:1" { "1:1".into() } else { sar },
                    has_b: st["has_b_frames"].as_i64().unwrap_or(0),
                    field_order: text(&st["field_order"]),
                    time_base: text(&st["time_base"]),
                    fps: rate(&st["avg_frame_rate"]),
                    first: start,
                    end: start + dur,
                    turn,
                    decoder_setup_hash: text(&st["extradata_hash"]),
                    plays_only_in_own_file: false,
                });
                kinds.push((index, true, 0));
            }
            Some("audio") => {
                kinds.push((index, false, src.a.len()));
                tags.push(["title", "name", "handler_name"].map(|k| text(&st["tags"][k]).trim().to_string()));
                src.a.push(AInfo {
                    codec: text(&st["codec_name"]),
                    profile: text(&st["profile"]),
                    rate: num(&st["sample_rate"]) as u32,
                    channels: st["channels"].as_u64().unwrap_or(0) as u32,
                    time_base: text(&st["time_base"]),
                    first: start,
                    frames: num(&st["nb_frames"]) as u64,
                    title: String::new(),
                });
            }
            _ => {}
        }
    }
    for (a, title) in src.a.iter_mut().zip(crate::clip::own_titles(&tags)) {
        a.title = title;
    }
    // The first packet of each stream: AAC's priming packet starts before the stream's nominal start.
    if let Some(packets) = packets {
        let mut lowest: Vec<(i64, f64)> = Vec::new();
        let mut first_hidden_picture = f64::INFINITY;
        for Packet { stream, at, discarded } in packets {
            let is_picture = kinds.iter().any(|&(idx, video, _)| idx == stream && video);
            if discarded && is_picture {
                first_hidden_picture = first_hidden_picture.min(at);
                continue;
            }
            match lowest.iter_mut().find(|(idx, _)| *idx == stream) {
                Some(e) => e.1 = e.1.min(at),
                None => lowest.push((stream, at)),
            }
        }
        for (i, p) in lowest {
            match kinds.iter().find(|(idx, _, _)| *idx == i) {
                Some(&(_, true, _)) => {
                    if let Some(v) = src.v.as_mut() {
                        v.first = p;
                    }
                }
                Some(&(_, false, k)) => src.a[k].first = p,
                None => {}
            }
        }
        if let Some(v) = src.v.as_mut() {
            // Copied into another file, the pictures an MP4 hides before its start are shown.
            v.plays_only_in_own_file = first_hidden_picture < v.first - 0.0005;
        }
    }
    Ok(src)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Copy,
    CopyVideo,
    Encode,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Copy => "copy",
            Mode::CopyVideo => "copy-video",
            Mode::Encode => "encode",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Tracks {
    pub titles: Vec<String>,
    pub feeds: Vec<Vec<Option<usize>>>,
}

const KNOWN: [&str; 4] = ["Mix", "Desktop", "Microphone", "Game"];

pub fn track_names(a: &[AInfo]) -> Vec<String> {
    let canon = |t: &str| KNOWN.iter().find(|k| k.eq_ignore_ascii_case(t.trim())).map(|k| k.to_string());
    let untitled = a.iter().all(|x| x.title.trim().is_empty());
    let mut out: Vec<String> = Vec::with_capacity(a.len());
    for (k, x) in a.iter().enumerate() {
        let t = x.title.trim();
        let name = if a.len() == 1 {
            canon(t).filter(|n| n != "Mix").unwrap_or_else(|| "Mix".into())
        } else if untitled && a.len() == 3 {
            KNOWN[k].to_string()
        } else if let Some(n) = canon(t) {
            n
        } else if t.is_empty() {
            format!("Track {}", k + 1)
        } else {
            t.to_string()
        };
        let mut unique = name.clone();
        let mut n = 2;
        while out.contains(&unique) {
            unique = format!("{name} ({n})");
            n += 1;
        }
        out.push(unique);
    }
    out
}

impl Tracks {
    pub fn of(srcs: &[Src]) -> Tracks {
        let names: Vec<Vec<String>> = srcs.iter().map(|s| track_names(&s.a)).collect();
        let mut seen: Vec<String> = Vec::new();
        for n in names.iter().flatten() {
            if !seen.contains(n) {
                seen.push(n.clone());
            }
        }
        if seen.is_empty() {
            return Tracks { titles: Vec::new(), feeds: vec![Vec::new(); srcs.len()] };
        }
        let mix_only = |ns: &Vec<String>| ns.iter().any(|n| n == "Mix") && ns.iter().all(|n| n == "Mix" || n == "Game");
        if seen.len() > 1 && !seen.iter().any(|n| n == "Desktop") && names.iter().any(mix_only) {
            seen.push("Desktop".into());
        }
        let mut titles: Vec<String> = KNOWN.iter().map(|k| k.to_string()).filter(|k| seen.contains(k)).collect();
        titles.extend(seen.iter().filter(|n| !KNOWN.contains(&n.as_str())).cloned());
        let feeds = names
            .iter()
            .map(|ns| {
                let at = |t: &str| ns.iter().position(|n| n == t);
                titles
                    .iter()
                    .map(|t| match at(t) {
                        Some(k) => Some(k),
                        None if ns.is_empty() => None,
                        None if t == "Mix" => Some(0),
                        None if t == "Desktop" && mix_only(ns) => at("Mix"),
                        None if t == "Desktop" => at("Game"),
                        None => None,
                    })
                    .collect()
            })
            .collect();
        Tracks { titles, feeds }
    }

    fn identity(&self, i: usize, count: usize) -> bool {
        self.feeds.get(i).is_some_and(|f| f.len() == count && f.iter().enumerate().all(|(k, x)| *x == Some(k)))
    }
}

#[derive(Debug, Clone)]
pub struct Plan {
    pub mode: Mode,
    pub tracks: Tracks,
    pub durs: Vec<f64>,
    pub lens: Vec<f64>,
    pub starts: Vec<f64>,
    pub drift: f64,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub total: f64,
}

/// True when the pictures of `a` and `b` can be copied into one stream. The
/// level is not compared: every clip brings its own parameter
/// sets along (the concat demuxer puts them in front of its keyframes), and a
/// 60 fps and a 120 fps capture of the same size differ in nothing else.
fn same_video(a: &VInfo, b: &VInfo) -> bool {
    if a.plays_only_in_own_file || b.plays_only_in_own_file {
        return false;
    }
    let scan = |f: &str| if matches!(f, "" | "unknown" | "progressive") { "progressive".to_string() } else { f.to_string() };
    a.codec == b.codec && a.profile == b.profile && a.width == b.width && a.height == b.height && a.pix_fmt == b.pix_fmt && a.sar == b.sar && a.has_b == b.has_b && scan(&a.field_order) == scan(&b.field_order) && a.time_base == b.time_base && a.turn == b.turn
}

const H264_IDR_UNIT: u8 = 5;

/// The concat demuxer repeats a clip's parameter sets only before IDR pictures: a seek to another keyframe decodes with those of the clip before.
fn has_keyframes_that_are_not_idr(ffmpeg: &Path, file: &Path, stop: Stop) -> bool {
    let mut cmd = util::hidden_cmd(ffmpeg);
    let only_idr = format!("filter_units=pass_types={H264_IDR_UNIT}");
    cmd.args(["-hide_banner", "-nostdin", "-v", "error", "-discard", "nokey", "-t", "30", "-i"])
        .arg(file)
        .args(["-map", "0:V:0", "-map", "0:V:0", "-c", "copy", "-bsf:v:1", &only_idr, "-f", "framecrc", "-"]);
    let said = crate::ffrun::output(&mut cmd, stop).map(|(_, said)| String::from_utf8_lossy(&said).into_owned()).unwrap_or_default();
    let packets = |stream: &str| said.lines().filter(|l| l.starts_with(stream)).count();
    let (keyframes, idr_pictures) = (packets("0,"), packets("1,"));
    keyframes > idr_pictures
}

fn mark_clips_that_cannot_follow_the_first(ffmpeg: &Path, srcs: &[Src], stop: Stop) -> Result<Vec<Src>, String> {
    let mut srcs = srcs.to_vec();
    if srcs.iter().any(|s| s.v.is_none()) {
        return Ok(srcs);
    }
    let Some((first, rest)) = srcs.split_first_mut() else { return Ok(srcs) };
    let first = first.video();
    let same_decoder_setup = |v: &VInfo| !v.decoder_setup_hash.is_empty() && v.decoder_setup_hash == first.decoder_setup_hash;
    // The concat demuxer repeats no parameter sets for H.265: every clip would be decoded with those of the first.
    for v in rest.iter_mut().filter_map(|s| s.v.as_mut()).filter(|v| v.codec == "hevc" && !same_decoder_setup(v)) {
        v.plays_only_in_own_file = true;
    }
    let needs_a_look = |v: &VInfo| v.codec == "h264" && !v.plays_only_in_own_file && !(same_decoder_setup(v) && same_video(v, first));
    let mut unsure: Vec<&mut Src> = rest.iter_mut().filter(|s| needs_a_look(s.video())).collect();
    for batch in unsure.chunks_mut(8) {
        thread::scope(|sc| {
            for s in batch {
                sc.spawn(|| {
                    if has_keyframes_that_are_not_idr(ffmpeg, &s.path, stop) {
                        if let Some(v) = s.v.as_mut() {
                            v.plays_only_in_own_file = true;
                        }
                    }
                });
            }
        });
        if stop() {
            return Err(CANCELLED.into());
        }
    }
    Ok(srcs)
}

fn sar_value(sar: &str) -> f64 {
    match sar.split_once(':') {
        Some((n, d)) => {
            let (n, d) = (n.parse::<f64>().unwrap_or(1.0), d.parse::<f64>().unwrap_or(1.0));
            if n > 0.0 && d > 0.0 { n / d } else { 1.0 }
        }
        None => 1.0,
    }
}

pub fn plan(srcs: &[Src], fps_hint: &[u32]) -> Result<Plan, String> {
    plan_in(srcs, fps_hint, None)
}

fn frame_shape(v: &VInfo, frame: Option<(u32, u32)>) -> bool {
    let Some((fw, fh)) = frame.filter(|(w, h)| *w > 0 && *h > 0) else { return true };
    let (w, h) = shown_size(v);
    let (a, f) = (w as f64 / h.max(1) as f64, fw as f64 / fh as f64);
    (a - f).abs() <= f * 0.01
}

fn joined_size(srcs: &[Src], frame: Option<(u32, u32)>) -> (u32, u32) {
    let (mut width, mut height) = (0u32, 0u32);
    for s in srcs.iter().filter(|s| frame_shape(s.video(), frame)) {
        let (w, h) = shown_size(s.video());
        if (w as u64) * (h as u64) > (width as u64) * (height as u64) {
            (width, height) = (w, h);
        }
    }
    if width == 0 {
        if let Some((fw, fh)) = frame {
            let even = |x: u32| ((x / 2) * 2).max(2);
            (width, height) = (even(fw), even(fh));
        }
    }
    (width, height)
}

fn known_rate(srcs: &[Src], fps_hint: &[u32], i: usize) -> Option<u32> {
    let probed = srcs[i].video().fps.round() as u32;
    fps_hint.get(i).copied().filter(|&h| h > 0).or(Some(probed).filter(|&r| r > 0))
}

fn joined_rate(srcs: &[Src], fps_hint: &[u32]) -> u32 {
    (0..srcs.len()).filter_map(|i| known_rate(srcs, fps_hint, i)).max().unwrap_or(60).min(240)
}

fn plan_in(srcs: &[Src], fps_hint: &[u32], frame: Option<(u32, u32)>) -> Result<Plan, String> {
    if srcs.len() < 2 {
        return Err("Pick at least two clips to edit together".into());
    }
    for s in srcs {
        let ok = s.v.as_ref().is_some_and(|v| v.width > 0 && v.height > 0 && v.end > v.first);
        if !ok {
            return Err(format!("\"{}\" has no picture", s.title));
        }
    }
    let n = srcs.len();
    let counts: Vec<usize> = srcs.iter().map(|s| s.a.len()).collect();
    let tracks = Tracks::of(srcs);
    let video_same = srcs.iter().all(|s| same_video(s.video(), srcs[0].video()));
    let audio_same = counts.iter().all(|&c| c == counts[0])
        && (0..srcs.len()).all(|i| tracks.identity(i, counts[0]))
        && (0..counts[0]).all(|k| srcs.iter().all(|s| s.a[k].same(&srcs[0].a[k])));
    let lens: Vec<f64> = srcs.iter().map(Src::vspan).collect();

    let mut drift = 0.0f64;
    if video_same && audio_same && srcs.iter().all(|s| s.a.iter().all(|a| a.played().is_some())) {
        let tracks_n = counts[0];
        let mut e = vec![0.0f64; tracks_n];
        let mut durs = Vec::with_capacity(n - 1);
        for i in 0..n - 1 {
            let (s, nx) = (&srcs[i], &srcs[i + 1]);
            let shift = nx.start - s.start;
            let mut d = (s.video().end - s.start) - (nx.video().first - nx.start);
            for k in 0..tracks_n {
                d = d.max(s.a[k].played().unwrap_or(0.0) + s.a[k].first - nx.a[k].first + shift);
            }
            d += GAP;
            for k in 0..tracks_n {
                e[k] += s.a[k].played().unwrap_or(0.0) - d + s.a[k].first - nx.a[k].first + shift;
                if e[k].abs() > drift.abs() {
                    drift = e[k];
                }
            }
            durs.push(d);
        }
        if drift.abs() <= MAX_DRIFT {
            let lift = lift(&srcs[0]);
            let mut starts = Vec::with_capacity(n);
            let mut at = 0.0;
            for (i, s) in srcs.iter().enumerate() {
                starts.push(at + s.video().first - s.start + lift);
                if i < n - 1 {
                    at += durs[i];
                }
            }
            let total = starts[n - 1] + lens[n - 1];
            return Ok(Plan { mode: Mode::Copy, tracks, durs, lens, starts, drift, width: 0, height: 0, fps: 0, total });
        }
    }
    if video_same {
        return Ok(plan_copy_video(srcs, &Plan { mode: Mode::CopyVideo, tracks, durs: Vec::new(), lens, starts: Vec::new(), drift, width: 0, height: 0, fps: 0, total: 0.0 }));
    }
    let (width, height) = joined_size(srcs, frame);
    let fps = joined_rate(srcs, fps_hint);
    let f = fps as f64;
    let mut starts = Vec::with_capacity(n);
    let mut at = 0.0;
    for &l in &lens {
        starts.push(at);
        at += l.max((l * f).round() / f);
    }
    let total = starts[n - 1] + lens[n - 1];
    Ok(Plan { mode: Mode::Encode, tracks, durs: Vec::new(), lens, starts, drift, width, height, fps, total })
}

fn concat_list(srcs: &[Src], durs: &[f64]) -> String {
    let mut s = String::from("ffconcat version 1.0\n");
    for (i, src) in srcs.iter().enumerate() {
        let p = src.path.to_string_lossy().replace('\'', "'\\''");
        s.push_str(&format!("file '{p}'\n"));
        if let Some(d) = durs.get(i) {
            s.push_str(&format!("duration {d:.6}\n"));
        }
    }
    s
}

fn f6(x: f64) -> String {
    format!("{:.6}", x.max(0.0))
}

fn audio_chain(src: &Src, input: usize, track: Option<usize>, len: f64, label: &str) -> String {
    match track {
        Some(k) => {
            // Decoded audio starts at 0 (the priming is skipped); the picture at `first - start`.
            let from = (src.video().first - src.start).max(0.0);
            format!(
                "[{input}:a:{k}]aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=start={}:end={},asetpts=PTS-STARTPTS,apad=whole_dur={},atrim=end={}[{label}]",
                f6(from), f6(from + len), f6(len), f6(len)
            )
        }
        None => format!("anullsrc=r=48000:cl=stereo,atrim=end={}[{label}]", f6(len)),
    }
}

fn source_track(tracks: &Tracks, src: &Src, i: usize, k: usize) -> Option<usize> {
    tracks.feeds.get(i).and_then(|f| f.get(k).copied().flatten()).filter(|&t| t < src.a.len())
}

fn head() -> Vec<String> {
    sv(&["-hide_banner", "-nostdin", "-loglevel", "warning", "-nostats", "-progress", "pipe:1", "-y"])
}

fn tail(a: &mut Vec<String>, tracks: &Tracks, title: &str, out: &Path) {
    for (k, name) in tracks.titles.iter().enumerate() {
        a.extend(crate::clip::title_args(k, name));
        a.push(format!("-disposition:a:{k}"));
        a.push(if k == 0 { "default".into() } else { "0".into() });
    }
    a.extend(sv(&["-map_chapters", "-1", "-map_metadata", "-1"]));
    a.push("-metadata".into());
    a.push(format!("title={title}"));
    a.extend(sv(&["-sn", "-dn", "-movflags", "+faststart", "-f", "mp4"]));
    a.push(out.to_string_lossy().into_owned());
}

fn audio_codec(a: &mut Vec<String>) {
    a.extend(sv(&["-c:a", "aac", "-b:a"]));
    a.push(format!("{AUDIO_KBPS}k"));
    a.extend(sv(&["-ar", "48000", "-ac", "2"]));
}

fn copy_args(srcs: &[Src], plan: &Plan, list: &Path, title: &str, out: &Path) -> Vec<String> {
    let mut a = head();
    // A clip whose picture changes its colour tags part way must not rebuild the graph: ffmpeg hangs.
    a.extend(sv(&["-reinit_filter", "0", "-f", "concat", "-safe", "0", "-i"]));
    a.push(list.to_string_lossy().into_owned());
    let outs = plan.tracks.titles.len();
    if plan.mode == Mode::CopyVideo && outs > 0 {
        for s in srcs {
            a.extend(sv(&["-reinit_filter", "0"]));
            a.push("-i".into());
            a.push(s.path.to_string_lossy().into_owned());
        }
        let mut g = Vec::new();
        let mut cat = String::new();
        for (i, s) in srcs.iter().enumerate() {
            for k in 0..outs {
                let label = format!("a{i}_{k}");
                g.push(audio_chain(s, i + 1, source_track(&plan.tracks, s, i, k), plan.lens[i], &label));
                cat.push_str(&format!("[{label}]"));
            }
        }
        let lift = plan.starts[0];
        let outs_l: String = (0..outs).map(|k| format!("[c{k}]")).collect();
        g.push(format!("{cat}concat=n={}:v=0:a={outs}{outs_l}", srcs.len()));
        for k in 0..outs {
            g.push(format!("[c{k}]asetpts=PTS-STARTPTS+{}/TB[ao{k}]", f6(lift)));
        }
        a.push("-filter_complex".into());
        a.push(g.join(";"));
        a.extend(sv(&["-map", "0:V:0"]));
        for k in 0..outs {
            a.push("-map".into());
            a.push(format!("[ao{k}]"));
        }
        a.extend(sv(&["-c:v", "copy"]));
        audio_codec(&mut a);
    } else {
        a.extend(sv(&["-map", "0:V:0"]));
        if plan.mode == Mode::Copy {
            for k in 0..outs {
                a.push("-map".into());
                a.push(format!("0:a:{k}"));
            }
        }
        a.extend(sv(&["-c", "copy"]));
    }
    tail(&mut a, &plan.tracks, title, out);
    a
}

fn draft_quality(args: Vec<String>) -> Vec<String> {
    let mut out = args;
    for i in 1..out.len() {
        let better = match out[i - 1].as_str() {
            "-crf" => "14",
            "-cq" => "15",
            "-qp_i" => "14",
            "-qp_p" | "-qp_b" => "16",
            "-global_quality" => "16",
            _ => continue,
        };
        if out[i].parse::<u32>().is_ok_and(|v| v > better.parse::<u32>().unwrap_or(0)) {
            out[i] = better.into();
        }
    }
    out
}

const TO_709: &str = ":out_color_matrix=bt709:out_range=tv";
const IS_709: &str = ",setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";

fn encode_args(srcs: &[Src], plan: &Plan, enc: &str, title: &str, out: &Path) -> Vec<String> {
    let mut a = head();
    for s in srcs {
        a.extend(sv(&["-reinit_filter", "0"]));
        a.push("-i".into());
        a.push(s.path.to_string_lossy().into_owned());
    }
    let (w, h, fps) = (plan.width, plan.height, plan.fps);
    let outs = plan.tracks.titles.len();
    let mut g = Vec::new();
    let mut cat = String::new();
    for (i, s) in srcs.iter().enumerate() {
        let sar = if sar_value(&s.video().sar) != 1.0 { ",scale=w='trunc(iw*sar/2)*2':h=ih,setsar=1" } else { "" };
        g.push(format!(
            "[{i}:V:0]setpts=PTS-STARTPTS{sar},scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic{TO_709},pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps={fps},format=yuv420p{IS_709}[v{i}]"
        ));
        cat.push_str(&format!("[v{i}]"));
        for k in 0..outs {
            let label = format!("a{i}_{k}");
            g.push(audio_chain(s, i, source_track(&plan.tracks, s, i, k), plan.lens[i], &label));
            cat.push_str(&format!("[{label}]"));
        }
    }
    let outs_l: String = (0..outs).map(|k| format!("[ao{k}]")).collect();
    g.push(format!("{cat}concat=n={}:v=1:a={outs}[vo]{outs_l}", srcs.len()));
    a.push("-filter_complex".into());
    a.push(g.join(";"));
    a.extend(sv(&["-map", "[vo]"]));
    for k in 0..outs {
        a.push("-map".into());
        a.push(format!("[ao{k}]"));
    }
    a.extend(draft_quality(crate::editor::video_codec_args(enc)));
    a.extend(sv(&["-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]));
    let keys: Vec<String> = plan.starts.iter().skip(1).map(|t| format!("{t:.3}")).collect();
    if !keys.is_empty() {
        a.push("-force_key_frames".into());
        a.push(keys.join(","));
    }
    if outs > 0 {
        audio_codec(&mut a);
    }
    tail(&mut a, &plan.tracks, title, out);
    a
}

const MATCH_SHARE: f32 = 59.0;

fn timescale(tb: &str) -> Option<u32> {
    let (n, d) = tb.split_once('/')?;
    if n.trim() != "1" {
        return None;
    }
    d.trim().parse::<u32>().ok().filter(|&d| d > 0 && d <= 100_000_000)
}

fn profile_arg(profile: &str) -> Option<&'static str> {
    match profile {
        "High" => Some("high"),
        "Main" => Some("main"),
        "Constrained Baseline" | "Baseline" => Some("baseline"),
        _ => None,
    }
}

fn shown_size(v: &VInfo) -> (u32, u32) {
    let even = |x: f64| (((x / 2.0).round() as u32) * 2).max(2);
    let (w, h) = (even(v.width as f64 * sar_value(&v.sar)), even(v.height as f64));
    if v.turn % 2 == 1 { (h, w) } else { (w, h) }
}

fn can_match(t: &VInfo) -> bool {
    t.turn == 0
        && t.codec == "h264"
        && t.pix_fmt == "yuv420p"
        && sar_value(&t.sar) == 1.0
        && matches!(t.field_order.as_str(), "" | "unknown" | "progressive")
        && (0..=2).contains(&t.has_b)
        && timescale(&t.time_base).is_some()
        && profile_arg(&t.profile).is_some()
        && t.width >= 16
        && t.height >= 16
        && t.width % 2 == 0
        && t.height % 2 == 0
}

fn match_target(srcs: &[Src], keep_first: bool) -> Option<usize> {
    match_target_in(srcs, keep_first, None, &[])
}

fn match_target_in(srcs: &[Src], keep_first: bool, frame: Option<(u32, u32)>, windows: &[Window]) -> Option<usize> {
    let area = |s: &Src| {
        let (w, h) = shown_size(s.video());
        w as u64 * h as u64
    };
    let largest = srcs.iter().filter(|s| frame_shape(s.video(), frame)).map(area).max()?;
    let fits = |i: usize| can_match(srcs[i].video()) && frame_shape(srcs[i].video(), frame) && area(&srcs[i]) == largest;
    if keep_first {
        return fits(0).then_some(0);
    }
    let mut best: Option<(usize, f64)> = None;
    for i in 0..srcs.len() {
        if !fits(i) {
            continue;
        }
        let secs: f64 = (0..srcs.len()).filter(|&j| same_video(srcs[j].video(), srcs[i].video())).map(|j| kept_span(&srcs[j], windows.get(j).copied().flatten())).sum();
        if best.is_none_or(|(_, b)| secs > b + 1e-6) {
            best = Some((i, secs));
        }
    }
    best.map(|(i, _)| i)
}

/// The encoder that gives picture `t`'s frame order, and its arguments for that.
/// Without B-frames any encoder does; with them only libx264 is predictable
/// (its SPS says how far frames are reordered, which is what ffprobe reads).
fn match_encoder(t: &VInfo, wanted: &str) -> (String, Vec<String>) {
    match t.has_b {
        0 => (wanted.to_string(), sv(&["-bf", "0"])),
        1 => ("x264".into(), sv(&["-bf", "2", "-b-pyramid", "none"])),
        _ => ("x264".into(), sv(&["-bf", "3", "-b-pyramid", "normal"])),
    }
}

type SecsAfterFirstPicture = f64;
pub type Window = Option<(SecsAfterFirstPicture, SecsAfterFirstPicture)>;
const WHOLE_CLIP: Window = None;

fn kept_span(src: &Src, window: Window) -> f64 {
    window.map_or(src.vspan(), |(from, to)| (to - from).max(0.0))
}

#[derive(Clone, Copy, PartialEq)]
enum JoinedFile {
    Kept,
    ReencodedLater { has_copied_clips: bool },
}

impl JoinedFile {
    fn is_reencoded_without_copied_clips(self) -> bool {
        self == JoinedFile::ReencodedLater { has_copied_clips: false }
    }
}

fn plain_h264_target(srcs: &[Src], frame: Option<(u32, u32)>) -> Option<VInfo> {
    let (width, height) = joined_size(srcs, frame);
    let t = VInfo { codec: "h264".into(), profile: "High".into(), width, height, pix_fmt: "yuv420p".into(), sar: "1:1".into(), time_base: "1/90000".into(), ..Default::default() };
    can_match(&t).then_some(t)
}

fn match_args(src: &Src, t: &VInfo, fps: u32, enc: &str, order: &[String], window: Window, joined: JoinedFile, out: &Path) -> Vec<String> {
    let mut a = head();
    a.extend(sv(&["-reinit_filter", "0"]));
    let mut decode_lead = 0.0;
    if let Some((from, _)) = window {
        // The accurate seek drops the picture on screen at `from` when it began earlier, and a still screen records no new ones.
        a.extend(sv(&["-noaccurate_seek", "-ss"]));
        let at = (src.video().first - src.start).max(0.0) + from;
        if src.video().has_b > 0 {
            // ffmpeg seeks an MP4 by decode time, which for a keyframe can lie several pictures before its own.
            decode_lead = at.min((0.5 * fps as f64).max(16.0).ceil() / fps as f64);
        }
        a.push(f6(at - decode_lead));
    }
    let (shift_picture, shift_sound) = if decode_lead > 0.0 { (format!("setpts=PTS-{decode_lead:.6}/TB,"), format!("asetpts=PTS-{decode_lead:.6}/TB,")) } else { Default::default() };
    a.push("-i".into());
    a.push(src.path.to_string_lossy().into_owned());
    let (w, h) = (t.width, t.height);
    let sar = if sar_value(&src.video().sar) != 1.0 { "scale=w='trunc(iw*sar/2)*2':h=ih,setsar=1," } else { "" };
    let hold_last_picture = if window.is_some() { ",tpad=stop=-1:stop_mode=clone,trim=start=0" } else { "" };
    let (to, is) = if joined.is_reencoded_without_copied_clips() { (TO_709, IS_709) } else { ("", "") };
    a.extend(sv(&["-map", "0:V:0", "-map", "0:a?", "-vf"]));
    a.push(format!("{shift_picture}{sar}scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bicubic{to},pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps={fps}{hold_last_picture},format=yuv420p{is}"));
    let mut codec = draft_quality(crate::editor::video_codec_args(enc));
    if joined != JoinedFile::Kept {
        let fast_preset = match enc {
            "nvenc" => Some("p1"),
            "x264" => Some("superfast"),
            _ => None,
        };
        if let (Some(fast), Some(i)) = (fast_preset, codec.iter().position(|a| a == "-preset")) {
            codec[i + 1] = fast.into();
        }
    }
    a.extend(codec);
    a.extend(sv(&["-profile:v", profile_arg(&t.profile).unwrap_or("high")]));
    a.extend(order.iter().cloned());
    a.extend(sv(&["-pix_fmt", "yuv420p", "-g"]));
    a.push((fps * 2).to_string());
    a.push("-video_track_timescale".into());
    a.push(timescale(&t.time_base).unwrap_or(90000).to_string());
    if window.is_some() {
        // ffmpeg starts copied sound up to a second early, and leaves out a track with nothing in the window unless it is padded.
        a.push("-af".into());
        a.push(format!("{shift_sound}aresample=async=1:first_pts=0,apad"));
        a.extend(sv(&["-c:a", "aac", "-b:a", "256k", "-t"]));
        a.push(f6(kept_span(src, window) + 0.5 / fps as f64));
    } else {
        a.extend(sv(&["-c:a", "copy"]));
    }
    // A track's title is read back as "name" by newer ffmpeg builds and then not written again: say it.
    for (k, au) in src.a.iter().enumerate() {
        if !au.title.trim().is_empty() {
            a.extend(crate::clip::title_args(k, &au.title));
        }
    }
    a.extend(sv(&["-sn", "-dn", "-map_chapters", "-1", "-f", "mp4"]));
    a.push(out.to_string_lossy().into_owned());
    a
}

struct FrameOrder {
    encoder: String,
    args: Vec<String>,
    may_differ_from_target: bool,
}

struct FrameOrders {
    first: FrameOrder,
    rest: FrameOrder,
}

/// ffmpeg takes the frame reordering of a whole file from its first clip; with too little of it a seek lands on the wrong picture.
fn match_orders(t: &VInfo, wanted: &str, joined: JoinedFile) -> FrameOrders {
    let like_target = || {
        let (encoder, args) = match_encoder(t, wanted);
        FrameOrder { encoder, args, may_differ_from_target: false }
    };
    let without_b_frames = || FrameOrder { encoder: wanted.to_string(), args: sv(&["-bf", "0"]), may_differ_from_target: true };
    FrameOrders { first: like_target(), rest: if joined == JoinedFile::Kept { like_target() } else { without_b_frames() } }
}

#[derive(Clone, Copy, PartialEq)]
struct Attempt<'a> {
    window: Window,
    encoder: &'a str,
}

#[allow(clippy::too_many_arguments)]
fn match_one(ffmpeg: &Path, ffprobe: &Path, src: &Src, t: &VInfo, fps: u32, attempt: Attempt, order: &FrameOrder, joined: JoinedFile, file: &Path, stop: Stop, on_frac: &mut dyn FnMut(f64)) -> Result<Src, String> {
    let Attempt { window, encoder } = attempt;
    let _ = fs::remove_file(file);
    run_ffmpeg(ffmpeg, &match_args(src, t, fps, encoder, &order.args, window, joined, file), kept_span(src, window), stop, on_frac)?;
    let mut p = probe(ffprobe, file, &src.title, stop)?;
    let start = p.start;
    if let Some(v) = p.v.as_mut().filter(|_| order.may_differ_from_target) {
        v.has_b = t.has_b;
    }
    match &p.v {
        Some(v) if !same_video(v, t) => Err(format!("the matched copy came out different: {v:?}")),
        Some(v) if window.is_some() && (v.first - start > 0.5 / fps as f64 || p.a.len() != src.a.len()) => Err(format!("the cut copy came out different: its picture starts at {:.3} s, {} of {} tracks", v.first - start, p.a.len(), src.a.len())),
        Some(_) => Ok(p),
        None => Err("the matched copy has no picture".into()),
    }
}

/// libx264 takes every core; the encoder on a graphics card idles while an ffmpeg starts, probes and ends.
fn match_workers(enc: &str) -> usize {
    if enc == "x264" { 1 } else { 2 }
}

type Task<'a, T> = &'a (dyn Fn(usize, Stop, &mut dyn FnMut(f64)) -> Result<T, String> + Sync);

#[derive(Debug, PartialEq)]
struct Cancelled;

impl From<Cancelled> for String {
    fn from(_: Cancelled) -> String {
        CANCELLED.into()
    }
}

#[derive(Debug, PartialEq)]
enum Outcome<T> {
    Done(Vec<T>),
    Failed { task: usize, error: String },
}

fn run_tasks<T: Send>(workers: usize, count: usize, cancel: &AtomicBool, run: Task<T>, on_frac: &mut dyn FnMut(usize, f64)) -> Result<Outcome<T>, Cancelled> {
    enum Event<T> {
        Progress(f64),
        Ended(Result<T, String>),
    }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let failed = AtomicBool::new(false);
    let stop = || cancel.load(Ordering::SeqCst) || failed.load(Ordering::SeqCst);
    let (tx, rx) = std::sync::mpsc::channel::<(usize, Event<T>)>();
    let mut results: Vec<Option<T>> = (0..count).map(|_| None).collect();
    let mut first_failure: Option<Outcome<T>> = None;
    thread::scope(|sc| {
        for _ in 0..workers.min(count) {
            let (tx, next, failed, stop) = (tx.clone(), &next, &failed, &stop);
            sc.spawn(move || {
                while !stop() {
                    let task = next.fetch_add(1, Ordering::SeqCst);
                    if task >= count {
                        break;
                    }
                    let result = run(task, stop, &mut |f| drop(tx.send((task, Event::Progress(f)))));
                    if result.is_err() {
                        failed.store(true, Ordering::SeqCst);
                    }
                    let _ = tx.send((task, Event::Ended(result)));
                }
            });
        }
        drop(tx);
        for (task, event) in rx {
            match event {
                Event::Progress(f) => on_frac(task, f),
                Event::Ended(Ok(result)) => {
                    results[task] = Some(result);
                    on_frac(task, 1.0);
                }
                Event::Ended(Err(error)) => {
                    if error != CANCELLED {
                        first_failure.get_or_insert(Outcome::Failed { task, error });
                    }
                }
            }
        }
    });
    if cancel.load(Ordering::SeqCst) {
        return Err(Cancelled);
    }
    Ok(first_failure.unwrap_or_else(|| Outcome::Done(results.into_iter().flatten().collect())))
}

struct MatchedClip {
    src: Src,
    kept: Window,
}

struct Matched {
    srcs: Vec<Src>,
    kept: Vec<Window>,
}

#[allow(clippy::too_many_arguments)]
fn match_clips(ffmpeg: &Path, ffprobe: &Path, srcs: &[Src], fps_hint: &[u32], keep_first: bool, frame: Option<(u32, u32)>, windows: &[Window], reencoded_later: bool, encoder: &str, cancel: &AtomicBool, report: &mut dyn FnMut(f32), keep: &mut Vec<Partial>) -> Result<Option<Matched>, String> {
    let target_clip = match_target_in(srcs, keep_first, frame, windows);
    let like_clip = target_clip.map(|i| VInfo { plays_only_in_own_file: false, ..srcs[i].video().clone() });
    let Some(mut t) = like_clip.or_else(|| plain_h264_target(srcs, frame).filter(|_| reencoded_later)) else { return Ok(None) };
    let odd: Vec<usize> = (0..srcs.len()).filter(|&i| !same_video(srcs[i].video(), &t)).collect();
    if odd.is_empty() {
        return Ok(None);
    }
    let joined = if reencoded_later { JoinedFile::ReencodedLater { has_copied_clips: odd.len() < srcs.len() } } else { JoinedFile::Kept };
    if joined.is_reencoded_without_copied_clips() {
        t.has_b = 0;
    }
    let window = |i: usize| windows.get(i).copied().flatten();
    let whole: f64 = odd.iter().map(|&i| srcs[i].vspan()).sum();
    let total: f64 = odd.iter().map(|&i| kept_span(&srcs[i], window(i))).sum::<f64>().max(0.001);
    let orders = match_orders(&t, &crate::editor::pick_encoder(ffmpeg, encoder), joined);
    let only_the_first = odd == [0];
    let enc = if only_the_first { &orders.first } else { &orders.rest }.encoder.as_str();
    util::log(&format!("join: matching {} of {} clips ({total:.1} s of their {whole:.1} s) to {} ({}x{} {} b{} {}), encoder {enc}", odd.len(), srcs.len(), target_clip.map_or("plain H.264".into(), |i| format!("clip {}", i + 1)), t.width, t.height, t.profile, t.has_b, t.time_base));
    let started = std::time::Instant::now();
    let files: Vec<PathBuf> = odd.iter().map(|_| util::tmp_dir().join(format!("match-{}.mp4", util::new_id()))).collect();
    keep.extend(files.iter().map(|f| Partial(Some(f.clone()))));
    let match_clip = |n: usize, stop: Stop, frac: &mut dyn FnMut(f64)| -> Result<MatchedClip, String> {
        let (i, file) = (odd[n], &files[n]);
        let s = &srcs[i];
        // ffprobe's rate of a clip with uneven frame times is an average, too low where the picture moves.
        let own_rate = known_rate(srcs, fps_hint, i).filter(|_| !joined.is_reencoded_without_copied_clips());
        let fps = own_rate.map_or_else(|| joined_rate(srcs, fps_hint), |r| r.min(240));
        let order = if i == 0 { &orders.first } else { &orders.rest };
        let mut attempts: Vec<Attempt> = Vec::new();
        for window in [window(i), WHOLE_CLIP] {
            for encoder in [order.encoder.as_str(), "x264"] {
                let attempt = Attempt { window, encoder };
                if !attempts.contains(&attempt) {
                    attempts.push(attempt);
                }
            }
        }
        let mut last = String::new();
        for attempt in attempts {
            match match_one(ffmpeg, ffprobe, s, &t, fps, attempt, order, joined, file, stop, frac) {
                Ok(src) => return Ok(MatchedClip { src, kept: attempt.window }),
                Err(e) if e == CANCELLED || e == DISK_FULL => return Err(e),
                Err(e) => {
                    util::log(&format!("join: matching \"{}\" with {}{} failed ({e})", s.title, attempt.encoder, if attempt.window.is_some() { ", its used part," } else { "" }));
                    last = e;
                }
            }
        }
        Err(last)
    };
    let mut at = vec![0.0f64; odd.len()];
    let outcome = run_tasks(match_workers(enc), odd.len(), cancel, &match_clip, &mut |n, f| {
        at[n] = f;
        let done: f64 = odd.iter().zip(&at).map(|(&i, f)| kept_span(&srcs[i], window(i)) * f).sum();
        report(1.0 + MATCH_SHARE * (done / total) as f32);
    })?;
    let clips = match outcome {
        Outcome::Done(clips) => clips,
        Outcome::Failed { error, .. } if error == DISK_FULL => return Err(error),
        Outcome::Failed { task, error } => {
            util::log(&format!("join: \"{}\" could not be matched ({error}); encoding every clip instead", srcs[odd[task]].title));
            return Ok(None);
        }
    };
    let mut all = Matched { srcs: srcs.to_vec(), kept: vec![WHOLE_CLIP; srcs.len()] };
    for (&i, clip) in odd.iter().zip(clips) {
        (all.srcs[i], all.kept[i]) = (clip.src, clip.kept);
    }
    util::log(&format!("join: matched {} clips in {:.1} s", odd.len(), started.elapsed().as_secs_f64()));
    Ok(Some(all))
}

fn run_ffmpeg(ffmpeg: &Path, args: &[String], expected: f64, stop: Stop, on_frac: &mut dyn FnMut(f64)) -> Result<String, String> {
    let (args, _graph) = crate::ffrun::graph_off_the_line(ffmpeg, args.to_vec()).map_err(|e| format!("Could not write the join's filter list: {e}"))?;
    crate::ffrun::run_until(ffmpeg, &args, expected, stop, on_frac)
}

struct Partial(Option<PathBuf>);
impl Drop for Partial {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(p);
        }
    }
}

fn measure_starts(ffprobe: &Path, file: &Path, planned: &[f64], within: f64, stop: Stop) -> Vec<f64> {
    if !planned.is_empty() {
        let windows = crate::editor::snapwin::merge_windows(planned.iter().map(|&t| ((t - 2.0).max(0.0), (t + 2.0).max(0.0))).collect());
        let mut keys: Vec<f64> = Vec::new();
        let mut start: Option<f64> = None;
        let mut ok = true;
        for iv in crate::editor::snapwin::intervals(&windows, 0.0, 200) {
            let Some(out) = ffprobe_out(ffprobe, &["-v", "error", "-select_streams", "v:0", "-read_intervals", &iv, "-show_entries", "packet=pts_time,flags:format=start_time", "-of", "csv=p=0"], file, stop) else {
                ok = false;
                break;
            };
            for l in out.lines() {
                match l.split_once(',') {
                    Some((p, f)) => {
                        if f.contains('K') {
                            keys.extend(p.trim().parse::<f64>().ok());
                        }
                    }
                    None => {
                        if start.is_none() {
                            start = l.trim().parse::<f64>().ok();
                        }
                    }
                }
            }
        }
        if ok {
            let (keys, start) = (crate::editor::snapwin::sorted(keys), start.unwrap_or(0.0));
            return planned.iter().map(|&t| crate::editor::snapwin::nearest_key(&keys, t, within).unwrap_or(t) - start).collect();
        }
    }
    let start = ffprobe_out(ffprobe, &["-v", "error", "-show_entries", "format=start_time", "-of", "default=nw=1:nk=1"], file, stop).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0);
    let one = |t: f64| {
        let iv = format!("{}%{}", f6(t - 2.0), f6(t + 2.0));
        let keys: Vec<f64> = ffprobe_out(ffprobe, &["-v", "error", "-select_streams", "v:0", "-read_intervals", &iv, "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0"], file, stop)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| {
                let (p, f) = l.split_once(',')?;
                f.contains('K').then(|| p.trim().parse::<f64>().ok()).flatten()
            })
            .collect();
        let best = keys.into_iter().min_by(|a, b| (a - t).abs().total_cmp(&(b - t).abs())).filter(|k| (k - t).abs() <= within);
        best.unwrap_or(t) - start
    };
    const WORKERS: usize = 8;
    let next = std::sync::atomic::AtomicUsize::new(0);
    let found: Vec<std::sync::Mutex<Option<f64>>> = planned.iter().map(|_| std::sync::Mutex::new(None)).collect();
    thread::scope(|sc| {
        let hs: Vec<_> = (0..planned.len().min(WORKERS))
            .map(|_| {
                sc.spawn(|| loop {
                    let i = next.fetch_add(1, Ordering::SeqCst);
                    let Some(&t) = planned.get(i) else { break };
                    let k = one(t);
                    *found[i].lock().unwrap_or_else(|e| e.into_inner()) = Some(k);
                })
            })
            .collect();
        for h in hs {
            let _ = h.join();
        }
    });
    found.into_iter().zip(planned).map(|(slot, &t)| slot.into_inner().unwrap_or_else(|e| e.into_inner()).unwrap_or(t - start)).collect()
}

pub fn probe_all(ffprobe: &Path, files: &[(&Path, &str)], cancel: &AtomicBool) -> Result<Vec<Src>, String> {
    let stop = || cancel.load(Ordering::SeqCst);
    const WORKERS: usize = 8;
    let next = std::sync::atomic::AtomicUsize::new(0);
    let found: Vec<std::sync::Mutex<Option<Result<Src, String>>>> = files.iter().map(|_| std::sync::Mutex::new(None)).collect();
    thread::scope(|sc| {
        for _ in 0..files.len().min(WORKERS) {
            sc.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::SeqCst);
                let Some(&(file, title)) = files.get(i) else { break };
                let r = probe(ffprobe, file, title, &stop);
                *found[i].lock().unwrap_or_else(|e| e.into_inner()) = Some(r);
            });
        }
    });
    if stop() {
        return Err(CANCELLED.into());
    }
    found
        .into_iter()
        .zip(files)
        .map(|(slot, (_, title))| slot.into_inner().unwrap_or_else(|e| e.into_inner()).unwrap_or_else(|| Err(format!("Could not read \"{title}\""))))
        .collect()
}

#[derive(Debug)]
pub struct Done {
    pub file: PathBuf,
    pub mode: Mode,
    pub starts: Vec<f64>,
    pub kept: Vec<Window>,
    pub plan: Plan,
    pub duration: f64,
}

#[allow(clippy::too_many_arguments)]
pub fn join(ffmpeg: &Path, srcs: &[Src], fps_hint: &[u32], keep_first: bool, out: &Path, title: &str, encoder: &str, cancel: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<Done, String> {
    join_as(ffmpeg, srcs, fps_hint, keep_first, true, None, &[], false, out, title, encoder, cancel, progress)
}

pub fn src_frame(src: &Src) -> Option<(u32, u32)> {
    src.v.as_ref().filter(|v| v.width > 0 && v.height > 0).map(shown_size)
}

#[allow(clippy::too_many_arguments)]
pub fn join_framed(ffmpeg: &Path, srcs: &[Src], fps_hint: &[u32], keep_first: bool, frame: Option<(u32, u32)>, out: &Path, title: &str, encoder: &str, cancel: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<Done, String> {
    join_as(ffmpeg, srcs, fps_hint, keep_first, true, frame, &[], false, out, title, encoder, cancel, progress)
}

#[allow(clippy::too_many_arguments)]
pub fn join_windows(ffmpeg: &Path, srcs: &[Src], fps_hint: &[u32], windows: &[Window], reencoded_later: bool, frame: Option<(u32, u32)>, out: &Path, title: &str, encoder: &str, cancel: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<Done, String> {
    join_as(ffmpeg, srcs, fps_hint, false, true, frame, windows, reencoded_later, out, title, encoder, cancel, progress)
}

#[allow(clippy::too_many_arguments)]
fn join_as(ffmpeg: &Path, srcs: &[Src], fps_hint: &[u32], keep_first: bool, matching: bool, frame: Option<(u32, u32)>, windows: &[Window], reencoded_later: bool, out: &Path, title: &str, encoder: &str, cancel: &AtomicBool, progress: &mut dyn FnMut(f32)) -> Result<Done, String> {
    let ffprobe = library::ffprobe_for(ffmpeg).ok_or("Could not read the clip (ffprobe.exe was not found)")?;
    let stop: Stop = &|| cancel.load(Ordering::SeqCst);
    let srcs: &[Src] = &mark_clips_that_cannot_follow_the_first(ffmpeg, srcs, stop)?;
    let mut plan = plan_in(srcs, fps_hint, frame)?;
    let mut top = 0f32;
    let mut report = |p: f32| {
        if p > top {
            top = p;
            progress(p);
        }
    };
    let mut matched_files: Vec<Partial> = Vec::new();
    let mut matched: Option<Vec<Src>> = None;
    let mut kept: Vec<Window> = vec![WHOLE_CLIP; srcs.len()];
    if plan.mode == Mode::Encode && matching {
        if let Some(all) = match_clips(ffmpeg, &ffprobe, srcs, fps_hint, keep_first, frame, windows, reencoded_later, encoder, cancel, &mut report, &mut matched_files)? {
            match self::plan_in(&all.srcs, fps_hint, frame) {
                Ok(p) if p.mode != Mode::Encode => {
                    plan = p;
                    matched = Some(all.srcs);
                    kept = all.kept;
                }
                other => util::log(&format!("join: the matched clips still cannot be copied ({:?}); encoding every clip instead", other.map(|p| p.mode))),
            }
        }
    }
    let lo: f32 = if matched.is_some() { 1.0 + MATCH_SHARE } else { 1.0 };
    let srcs: &[Src] = matched.as_deref().unwrap_or(srcs);
    let dir = out.parent().map(Path::to_path_buf).unwrap_or_default();
    let name = out.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "joined.mp4".into());
    let part = dir.join(format!(".{name}.joining"));
    let mut guard = Partial(Some(part.clone()));
    let list = util::tmp_dir().join(format!("join-{}.txt", util::new_id()));
    let _list_guard = Partial(Some(list.clone()));
    util::log(&format!(
        "join: {} clips -> {}: mode {}, drift {:.1} ms, {:.1} s, tracks {:?}",
        srcs.len(), out.display(), plan.mode.name(), plan.drift * 1000.0, plan.total, plan.tracks
    ));
    let ran = |plan: &Plan, report: &mut dyn FnMut(f32)| -> Result<String, String> {
        let _ = fs::remove_file(&part);
        match plan.mode {
            Mode::Copy | Mode::CopyVideo => {
                fs::write(&list, concat_list(srcs, &plan.durs)).map_err(|e| format!("Could not write the join list: {e}"))?;
                run_ffmpeg(ffmpeg, &copy_args(srcs, plan, &list, title, &part), plan.total, stop, &mut |f| report(lo + (96.0 - lo) * f as f32))
            }
            Mode::Encode => {
                let enc = crate::editor::pick_encoder(ffmpeg, encoder);
                let r = run_ffmpeg(ffmpeg, &encode_args(srcs, plan, &enc, title, &part), plan.total, stop, &mut |f| report(lo + (96.0 - lo) * f as f32));
                match r {
                    Err(e) if e != CANCELLED && e != DISK_FULL && enc != "x264" => {
                        util::log(&format!("join: {enc} failed ({e}), retrying with libx264"));
                        crate::expout::now_on_cpu(&enc);
                        let _ = fs::remove_file(&part);
                        run_ffmpeg(ffmpeg, &encode_args(srcs, plan, "x264", title, &part), plan.total, stop, &mut |f| report(lo + (96.0 - lo) * f as f32))
                    }
                    r => r,
                }
            }
        }
    };
    let mut warnings = ran(&plan, &mut report)?;
    let disordered = |w: &str| {
        let w = w.to_ascii_lowercase();
        // ffmpeg also warns about the picture ("[vost#0:0/copy ...") where clips with and without B-frames meet; its times stay right.
        w.lines().any(|l| !l.contains("[vost#") && (l.contains("non-monotonic") || l.contains("non monotonically") || l.contains("non-monotonous")))
    };
    if plan.mode == Mode::Copy && disordered(&warnings) {
        util::log(&format!("join: copy gave out-of-order timestamps ({}), copying the picture only", warnings.lines().next().unwrap_or("")));
        plan.mode = Mode::CopyVideo;
        let p2 = self::plan_copy_video(srcs, &plan);
        plan = p2;
        warnings = ran(&plan, &mut report)?;
    }
    if !warnings.trim().is_empty() {
        util::log(&format!("join: ffmpeg said: {}", util::last_lines(warnings.as_bytes(), 3)));
    }
    if !part.is_file() {
        return Err("ffmpeg wrote no file".into());
    }
    let within = if plan.mode == Mode::Encode { 0.1 } else { 0.25 };
    let starts = measure_starts(&ffprobe, &part, &plan.starts, within, stop);
    if stop() {
        return Err(CANCELLED.into());
    }
    let duration = library::probe(ffmpeg, &part, false).map(|p| p.duration).unwrap_or(0.0);
    if fs::rename(&part, out).is_err() {
        return Err("Could not save the joined clip".into());
    }
    guard.0 = None;
    report(100.0);
    Ok(Done { file: out.to_path_buf(), mode: plan.mode, starts, kept, plan, duration })
}

/// How far ffmpeg moves a result read through the concat demuxer so that no
/// timestamp is negative: the first file's earliest packet (AAC priming, about
/// -21 ms) becomes 0, even when only the picture is taken from it.
fn lift(s0: &Src) -> f64 {
    let lowest = s0.a.iter().map(|a| a.first).fold(s0.video().first, f64::min) - s0.start;
    (-lowest).max(0.0)
}

fn plan_copy_video(srcs: &[Src], p: &Plan) -> Plan {
    let n = srcs.len();
    let mut durs = Vec::with_capacity(n - 1);
    for i in 0..n - 1 {
        let (s, nx) = (&srcs[i], &srcs[i + 1]);
        durs.push((s.video().end - s.start) - (nx.video().first - nx.start) + GAP);
    }
    let lift = lift(&srcs[0]);
    let mut starts = Vec::with_capacity(n);
    let mut at = 0.0;
    for (i, s) in srcs.iter().enumerate() {
        starts.push(at + s.video().first - s.start + lift);
        if i < n - 1 {
            at += durs[i];
        }
    }
    let total = starts[n - 1] + p.lens[n - 1];
    Plan { mode: Mode::CopyVideo, durs, starts, total, ..p.clone() }
}

pub fn joined_title(first: &str, more: usize) -> String {
    let head: String = first.trim().chars().take(48).collect();
    format!("{} + {more} more", head.trim_end())
}

pub fn pick(core: &Core, ids: &[String]) -> Result<Vec<ClipMeta>, String> {
    let mut uniq: Vec<&String> = Vec::new();
    for id in ids {
        if !uniq.contains(&id) {
            uniq.push(id);
        }
    }
    if uniq.len() < 2 {
        return Err("Pick at least two clips to edit together".into());
    }
    if uniq.len() > MAX_CLIPS {
        return Err(format!("Edit together takes at most {MAX_CLIPS} clips"));
    }
    let lib = core.lib.lock().unwrap();
    let mut clips: Vec<ClipMeta> = Vec::with_capacity(uniq.len());
    for id in uniq {
        clips.push(lib.get(id).filter(|c| !c.draft).ok_or("Clip not found")?);
    }
    drop(lib);
    let total: f64 = clips.iter().map(|c| c.duration.max(0.0)).sum();
    if total > MAX_TOTAL_SECS {
        return Err(format!("Edit together takes at most {} minutes of clips", (MAX_TOTAL_SECS / 60.0).round()));
    }
    for c in &clips {
        if !Path::new(&c.path).is_file() {
            return Err(format!("The video file of \"{}\" is missing", c.title));
        }
    }
    Ok(clips)
}

pub fn enqueue(core: &Arc<Core>, ids: Vec<String>) -> Result<Job, String> {
    crate::projects::join_clips_legacy(core, ids)
}

pub fn clean_parts(starts: &[f64], names: &[String], duration: f64) -> (Vec<f64>, Vec<String>) {
    let name = |i: usize| names.get(i).filter(|n| !n.trim().is_empty()).cloned().unwrap_or_else(|| format!("Clip {}", i + 1));
    let mut joins: Vec<f64> = Vec::new();
    let mut kept: Vec<String> = vec![name(0)];
    for (i, &t) in starts.iter().enumerate().skip(1) {
        let t = (t * 1000.0).round() / 1000.0;
        if duration > 0.0 && t >= duration - 0.1 {
            continue;
        }
        if t > 0.1 && joins.last().is_none_or(|&l| t > l + 0.1) {
            joins.push(t);
            kept.push(name(i));
        } else if let Some(last) = kept.last_mut() {
            *last = name(i);
        }
    }
    (joins, kept)
}

pub fn discard_draft(core: &Core, id: &str) -> bool {
    if crate::projects::exists(id) {
        return crate::projects::delete(core, id);
    }
    if core.jobs.busy(id) {
        return false;
    }
    let meta = {
        let mut lib = core.lib.lock().unwrap();
        if !lib.get(id).is_some_and(|c| c.draft) {
            return false;
        }
        lib.remove(id)
    };
    if let Some(m) = meta {
        library::remove_draft_files(&m);
        util::log(&format!("join: draft {id} discarded"));
    }
    true
}

use crate::selftest::Report;

fn build(ffmpeg: &Path, args: &[String]) -> Result<(), String> {
    let out = util::hidden_cmd(ffmpeg).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(util::last_lines(&out.stderr, 2)) }
}

pub(crate) struct Spec<'a> {
    pub(crate) w: u32,
    pub(crate) h: u32,
    pub(crate) fps: u32,
    pub(crate) secs: f64,
    pub(crate) audio_extra: f64,
    pub(crate) tracks: u32,
    pub(crate) vfr: bool,
    pub(crate) sar: &'a str,
    pub(crate) flash: f64,
    pub(crate) names: &'a [&'a str],
}

pub(crate) fn make_clip(ffmpeg: &Path, out: &Path, sp: &Spec) -> Result<(), String> {
    let frame = 1.0 / sp.fps as f64;
    let mut vf = format!("color=c=black:s={}x{}:r={}:d={},drawbox=c=white:t=fill:enable='between(t,{},{})',setsar={}", sp.w, sp.h, sp.fps, sp.secs, sp.flash - frame * 0.25, sp.flash + frame * 0.6, sp.sar);
    if sp.vfr {
        vf.push_str(&format!(",settb=1/90000,setpts='(N/{}+0.003*sin(N*1.7))/TB'", sp.fps));
    }
    let asecs = sp.secs + sp.audio_extra;
    let mut a: Vec<String> = sv(&["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"]);
    a.push(vf);
    for k in 0..sp.tracks {
        let f = 1000 + 300 * k;
        a.extend(sv(&["-f", "lavfi", "-i"]));
        a.push(format!("aevalsrc='if(between(t,{},{}),0.8*sin(2*PI*{f}*t),0)|if(between(t,{},{}),0.8*sin(2*PI*{f}*t),0)':s=48000:d={asecs}", sp.flash, sp.flash + 0.06, sp.flash, sp.flash + 0.06));
    }
    a.extend(sv(&["-map", "0:v"]));
    for k in 0..sp.tracks {
        a.push("-map".into());
        a.push(format!("{}:a", k + 1));
    }
    a.extend(sv(&["-c:v", "libx264", "-preset", "ultrafast", "-bf", "0", "-level", "4.0", "-pix_fmt", "yuv420p", "-g"]));
    a.push(sp.fps.to_string());
    a.extend(sv(&["-video_track_timescale", "90000"]));
    if sp.vfr {
        a.extend(sv(&["-fps_mode", "passthrough"]));
    }
    if sp.tracks > 0 {
        a.extend(sv(&["-c:a", "aac", "-b:a", "128k", "-ac", "2"]));
        let names: &[&str] = if sp.names.is_empty() { &["Mix", "Desktop", "Microphone"] } else { sp.names };
        for k in 0..sp.tracks as usize {
            let name = names.get(k).copied().unwrap_or("Extra");
            if !name.is_empty() {
                a.push(format!("-metadata:s:a:{k}"));
                a.push(format!("title={name}"));
            }
        }
    }
    a.push(out.to_string_lossy().into_owned());
    build(ffmpeg, &a)
}

fn flashes(ffmpeg: &Path, file: &Path) -> Vec<f64> {
    let Ok(out) = util::hidden_cmd(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(file)
        .args(["-map", "0:v:0", "-vf", "scale=16:16,format=gray,showinfo", "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
    else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stderr);
    let mut found = Vec::new();
    let mut prev = 0u32;
    for line in text.lines() {
        let (Some(p), Some(m)) = (line.find("pts_time:"), line.find("mean:[")) else { continue };
        let pts: f64 = line[p + 9..].split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(-1.0);
        let y: u32 = line[m + 6..].split(|c: char| !c.is_ascii_digit()).next().and_then(|s| s.parse().ok()).unwrap_or(0);
        if y > 128 && prev <= 128 {
            found.push(pts);
        }
        prev = y;
    }
    found
}

fn beeps(ffmpeg: &Path, ffprobe: &Path, file: &Path, k: usize) -> Vec<f64> {
    beeps_f(ffmpeg, ffprobe, file, k).into_iter().map(|(t, _)| t).collect()
}

pub(crate) fn beeps_f(ffmpeg: &Path, ffprobe: &Path, file: &Path, k: usize) -> Vec<(f64, f64)> {
    let Ok(out) = util::hidden_cmd(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"])
        .arg(file)
        .args(["-map", &format!("0:a:{k}"), "-ac", "1", "-ar", "48000", "-f", "s16le", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    else {
        return Vec::new();
    };
    let start = ffprobe_out(ffprobe, &["-v", "error", "-select_streams", &format!("a:{k}"), "-show_entries", "stream=start_time", "-of", "default=nw=1:nk=1"], file, NEVER).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0);
    let pcm: Vec<i16> = out.stdout.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    let mut found = Vec::new();
    let mut quiet = 48_000usize;
    for (i, &v) in pcm.iter().enumerate() {
        if v.unsigned_abs() > 3000 {
            if quiet > 4800 {
                let win = &pcm[i..(i + 1920).min(pcm.len())];
                let crossings = win.windows(2).filter(|w| (w[0] < 0) != (w[1] < 0)).count();
                let secs = win.len() as f64 / 48_000.0;
                found.push((start + i as f64 / 48_000.0, if secs > 0.0 { crossings as f64 / 2.0 / secs } else { 0.0 }));
            }
            quiet = 0;
        } else {
            quiet += 1;
        }
    }
    found
}

fn offsets(fl: &[f64], be: &[f64]) -> Vec<Option<f64>> {
    fl.iter().map(|&f| be.iter().map(|&b| b - f).filter(|d| d.abs() < 0.3).min_by(|a, b| a.abs().total_cmp(&b.abs()))).collect()
}

fn fingerprint(file: &Path) -> (u64, Option<std::time::SystemTime>, u64) {
    let m = fs::metadata(file).ok();
    let data = fs::read(file).unwrap_or_default();
    let mut h: u64 = 0xcbf29ce484222325;
    for b in data {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    (m.as_ref().map(|m| m.len()).unwrap_or(0), m.and_then(|m| m.modified().ok()), h)
}

fn stream_titles(ffprobe: &Path, file: &Path) -> Vec<String> {
    let Some(text_json) = ffprobe_out(ffprobe, &["-v", "error", "-select_streams", "a", "-show_entries", "stream_tags=title,name", "-of", "json"], file, NEVER) else { return Vec::new() };
    let j: Value = serde_json::from_str(&text_json).unwrap_or(Value::Null);
    j["streams"].as_array().cloned().unwrap_or_default().iter().map(|s| [text(&s["tags"]["title"]), text(&s["tags"]["name"])].into_iter().find(|x| !x.is_empty()).unwrap_or_default()).collect()
}

use crate::selftest::wait_until;

pub fn self_test(report_path: &str) {
    let mut r = Report::new(report_path);
    let _ = fs::remove_file(&r.path);
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        r.check("refused", false, "set GLINT_DATA_DIR so the real library and settings are never touched");
        return;
    }
    run_self_test(&mut r);
    let (passed, failed) = (r.passed, r.failed);
    r.line(&format!("DONE passed={passed} failed={failed}"));
}

struct Case<'a> {
    name: &'a str,
    files: Vec<(&'a str, Spec<'a>)>,
    mode: Mode,
    tracks: usize,
    titles: Vec<&'a str>,
    size: Option<(u32, u32, u32)>,
    keep_first: bool,
    encode_all: bool,
    redo: Vec<usize>,
    loose: bool,
    feeds: Vec<Vec<Option<usize>>>,
}

fn cancelled_probes(r: &mut Report, ffmpeg: &Path, ffprobe: &Path) {
    let Ok(server) = std::net::TcpListener::bind("127.0.0.1:0") else { return r.check("cancel while the clips are read: the test's server started", false, "") };
    let silent_server = PathBuf::from(format!("tcp://{}", server.local_addr().map(|a| a.to_string()).unwrap_or_default()));
    thread::spawn(move || {
        for connection in server.incoming().flatten() {
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(20));
                drop(connection);
            });
        }
    });
    let picture = VInfo { codec: "h264".into(), width: 1280, height: 720, sar: "1:1".into(), time_base: "1/90000".into(), fps: 60.0, end: 4.0, ..Default::default() };
    let srcs = vec![Src { path: silent_server.clone(), duration: 4.0, v: Some(picture), ..Default::default() }; 12];
    let files = vec![(silent_server.as_path(), "silent"); 12];
    let out = util::tmp_dir().join("cancelled-probes.mp4");
    let mut ends_at_once = |what: &str, work: &dyn Fn(&AtomicBool) -> Result<(), String>| {
        let cancel = AtomicBool::new(false);
        let (res, took) = thread::scope(|sc| {
            let user = sc.spawn(|| {
                thread::sleep(Duration::from_secs(1));
                cancel.store(true, Ordering::SeqCst);
                Instant::now()
            });
            let (res, ended) = (work(&cancel), Instant::now());
            (res, user.join().map_or(Duration::MAX, |at| ended.saturating_duration_since(at)))
        });
        r.check(&format!("cancel while {what} ends it within a second"), res.as_ref().err().map(String::as_str) == Some(CANCELLED) && took < Duration::from_secs(1), &format!("{res:?} after {took:.2?}"));
    };
    ends_at_once("the clips are read", &|cancel| probe_all(ffprobe, &files, cancel).map(drop));
    ends_at_once("a join looks for open groups of pictures", &|cancel| join(ffmpeg, &srcs, &[], false, &out, "cancel", "x264", cancel, &mut |_| {}).map(drop));
    ends_at_once("the joined file's keyframes are read", &|cancel| {
        let stop = || cancel.load(Ordering::SeqCst);
        measure_starts(ffprobe, &silent_server, &[0.0, 4.0, 60.0], 0.25, &stop);
        if stop() { Err(CANCELLED.into()) } else { Ok(()) }
    });
}

fn run_self_test(r: &mut Report) {
    r.check("title: \"<first> + 2 more\"", joined_title("Valorant 2026-11-12 20-01-02", 2) == "Valorant 2026-11-12 20-01-02 + 2 more", &joined_title("Valorant 2026-11-12 20-01-02", 2));
    r.check("joins kept in order, inside the clip, rounded", clean_parts(&[0.02, 3.00049, 3.05, 7.5, 9.95], &[], 10.0).0 == vec![3.0, 7.5], &format!("{:?}", clean_parts(&[0.02, 3.00049, 3.05, 7.5, 9.95], &[], 10.0).0));
    let list = concat_list(&[Src { path: PathBuf::from(r"C:\a b\it's.mp4"), ..Default::default() }, Src { path: PathBuf::from(r"C:\x.mp4"), ..Default::default() }], &[3.5]);
    r.check("concat list quotes a ' in a path and sets the duration", list.contains(r"file 'C:\a b\it'\''s.mp4'") && list.contains("duration 3.500000") && list.matches("duration").count() == 1, &list.replace('\n', " / "));

    let mk = |tb: &str, frames: u64, w: u32| Src {
        title: "x".into(),
        duration: 4.0,
        v: Some(VInfo { codec: "h264".into(), width: w, height: 720, sar: "1:1".into(), time_base: tb.into(), fps: 60.0, first: 0.0, end: 4.0, ..Default::default() }),
        a: vec![AInfo { codec: "aac".into(), rate: 48000, channels: 2, time_base: "1/48000".into(), first: -1024.0 / 48000.0, frames, title: "Mix".into(), ..Default::default() }],
        ..Default::default()
    };
    let p = plan(&[mk("1/90000", 189, 1280), mk("1/90000", 189, 1280)], &[]);
    r.check("plan: same clips are copied, no drift, the second starts where the first's sound ends", p.as_ref().is_ok_and(|p| p.mode == Mode::Copy && p.drift.abs() <= GAP + 1e-9 && (p.starts[1] - (189.0 * 1024.0 / 48000.0 + GAP + 1024.0 / 48000.0)).abs() < 1e-6), &format!("{:?}", p.as_ref().map(|p| (p.mode, p.drift, p.starts.clone()))));
    let p = plan(&[mk("1/90000", 180, 1280), mk("1/90000", 180, 1280), mk("1/90000", 180, 1280)], &[]);
    r.check("plan: sound 160 ms shorter than the picture drifts, so only the picture is copied", p.as_ref().is_ok_and(|p| p.mode == Mode::CopyVideo && p.drift < -MAX_DRIFT), &format!("{:?}", p.as_ref().map(|p| (p.mode, p.drift))));
    let p = plan(&[mk("1/90000", 189, 1280), mk("1/15360", 189, 1280)], &[60, 60]);
    r.check("plan: a different picture time base is not copied as it is (the concat demuxer would scramble it)", p.as_ref().is_ok_and(|p| p.mode == Mode::Encode), &format!("{:?}", p.as_ref().map(|p| p.mode)));
    let pic = |w: u32, h: u32, profile: &str, has_b: i64, tb: &str, secs: f64| Src {
        duration: secs,
        v: Some(VInfo { codec: "h264".into(), profile: profile.into(), width: w, height: h, pix_fmt: "yuv420p".into(), sar: "1:1".into(), has_b, time_base: tb.into(), fps: 60.0, first: 0.0, end: secs, ..Default::default() }),
        ..Default::default()
    };
    let (cap, exp) = (pic(2560, 1440, "High", 0, "1/90000", 30.0), pic(2560, 1440, "High", 2, "1/15360", 14.0));
    r.check("match: the picture most seconds have is kept (two captures, one export)", match_target(&[exp.clone(), cap.clone(), cap.clone()], false) == Some(1), "");
    r.check("match: a project's draft is kept, whatever is added", match_target(&[exp.clone(), cap.clone(), cap.clone()], true) == Some(0), "");
    r.check("match: no clip is made smaller (a 1080p draft, a 1440p clip added)", match_target(&[pic(1920, 1080, "High", 0, "1/90000", 60.0), cap.clone()], true).is_none() && match_target(&[pic(1920, 1080, "High", 0, "1/90000", 60.0), cap.clone()], false) == Some(1), "");
    let mut hevc = cap.clone();
    hevc.v.as_mut().unwrap().codec = "hevc".into();
    {
        let land = pic(1920, 1080, "High", 0, "1/90000", 5.0);
        let tall = pic(1080, 1920, "High", 0, "1/90000", 30.0);
        let three = [land.clone(), tall.clone(), land.clone()];
        r.check("match: a project's shape decides, a tall phone video is fitted inside it", match_target(&three, false) == Some(1) && match_target_in(&three, false, Some((1920, 1080)), &[]).is_some_and(|i| i != 1), "");
        r.check("match: a project of only another shape: nothing to match to", match_target_in(&[tall.clone(), tall.clone()], false, Some((1920, 1080)), &[]).is_none(), "");
        let p = plan_in(&[pic(1280, 720, "High 10", 0, "1/90000", 5.0), tall.clone()], &[], Some((1920, 1080)));
        r.check("plan: a project's encode size is its shape (the largest clip of it, else the frame)", p.as_ref().is_ok_and(|p| (p.width, p.height) == (1280, 720)), &format!("{:?}", p.as_ref().map(|p| (p.width, p.height))));
        let p = plan_in(&[tall.clone(), pic(720, 1280, "High 10", 0, "1/90000", 5.0)], &[], Some((1920, 1080)));
        r.check("plan: no clip of the project's shape: the frame's size", p.as_ref().is_ok_and(|p| (p.width, p.height) == (1920, 1080)), &format!("{:?}", p.as_ref().map(|p| (p.width, p.height))));
    }
    r.check("match: only H.264 4:2:0 with square pixels is matched to", match_target(&[hevc.clone(), hevc], false).is_none() && !can_match(pic(1280, 720, "High 10", 0, "1/90000", 1.0).video()) && can_match(cap.video()), "");
    let ma = match_args(&exp, cap.video(), 60, "x264", &match_encoder(cap.video(), "x264").1, WHOLE_CLIP, JoinedFile::Kept, Path::new("o.mp4")).join(" ");
    r.check("match: arguments keep the clip's timing and sound, and give the target's time base, profile and frame order", ma.contains("-video_track_timescale 90000") && ma.contains("-profile:v high") && ma.contains("-bf 0") && ma.contains("-c:a copy") && ma.contains("fps=60") && !ma.contains("setpts") && ma.contains("scale=2560:1440"), &ma);
    let mut named_src = exp.clone();
    named_src.a = vec![AInfo { title: "Mix".into(), ..Default::default() }, AInfo::default(), AInfo { title: "Game".into(), ..Default::default() }];
    let ma = match_args(&named_src, cap.video(), 60, "x264", &[], WHOLE_CLIP, JoinedFile::Kept, Path::new("o.mp4")).join(" ");
    r.check("match: the copy keeps each track's title", ma.contains("-metadata:s:a:0 title=Mix") && ma.contains("-metadata:s:a:2 title=Game") && !ma.contains("-metadata:s:a:1"), &ma);
    r.check("match: B-frames are matched with libx264 only", match_encoder(exp.video(), "nvenc").0 == "x264" && match_encoder(cap.video(), "nvenc").0 == "nvenc", "");
    let p = plan(&[mk("1/90000", 189, 1280), mk("1/90000", 189, 1920)], &[60, 120]);
    r.check("plan: different sizes: encode at the largest size and highest rate", p.as_ref().is_ok_and(|p| p.mode == Mode::Encode && (p.width, p.height, p.fps) == (1920, 720, 120)), &format!("{:?}", p.as_ref().map(|p| (p.mode, p.width, p.height, p.fps))));
    let mut silent = mk("1/90000", 189, 1280);
    silent.a.clear();
    let p = plan(&[mk("1/90000", 189, 1280), silent], &[]);
    r.check("plan: a clip without audio: picture copied, one track, silence for that clip", p.as_ref().is_ok_and(|p| p.mode == Mode::CopyVideo && p.tracks.titles == ["Mix"] && p.tracks.feeds == vec![vec![Some(0)], vec![None]]), &format!("{:?}", p.as_ref().map(|p| (p.mode, p.tracks.clone()))));
    let mut desk = mk("1/90000", 189, 1280);
    desk.a[0].title = "Desktop".into();
    let p = plan(&[mk("1/90000", 189, 1280), desk], &[]);
    r.check("plan: same picture, different track titles: the sound is laid out again, by title", p.as_ref().is_ok_and(|p| p.mode == Mode::CopyVideo && p.tracks.titles == ["Mix", "Desktop"] && p.tracks.feeds == vec![vec![Some(0), Some(0)], vec![Some(0), Some(0)]]), &format!("{:?}", p.as_ref().map(|p| (p.mode, p.tracks.clone()))));

    let au = |titles: &[&str]| titles.iter().map(|t| AInfo { title: t.to_string(), ..Default::default() }).collect::<Vec<_>>();
    let src_of = |titles: &[&str]| Src { a: au(titles), ..Default::default() };
    let names_ok = [
        (vec![""], vec!["Mix"]),
        (vec!["Audio"], vec!["Mix"]),
        (vec!["Desktop"], vec!["Desktop"]),
        (vec!["", "", ""], vec!["Mix", "Desktop", "Microphone"]),
        (vec!["", ""], vec!["Track 1", "Track 2"]),
        (vec!["mix", "DESKTOP", "Voice", "Voice"], vec!["Mix", "Desktop", "Voice", "Voice (2)"]),
    ]
    .iter()
    .all(|(i, o)| track_names(&au(i)) == *o);
    r.check("track names: one track is the mix, old untitled 3-track clips, letter case, repeats", names_ok, "");
    let t = Tracks::of(&[src_of(&["Mix", "Desktop", "Microphone", "Game"]), src_of(&["Mix", "Desktop", "Microphone"]), src_of(&[""]), Src::default()]);
    r.check(
        "tracks: different track sets keep every title apart; a one-track clip is heard on Mix and Desktop, silence elsewhere",
        t.titles == ["Mix", "Desktop", "Microphone", "Game"]
            && t.feeds == vec![vec![Some(0), Some(1), Some(2), Some(3)], vec![Some(0), Some(1), Some(2), None], vec![Some(0), Some(0), None, None], vec![None, None, None, None]],
        &format!("{t:?}"),
    );
    let t = Tracks::of(&[src_of(&["Microphone"]), src_of(&[""])]);
    r.check("tracks: a mix-only clip beside a microphone-only clip adds Desktop so the editor hears it", t.titles == ["Mix", "Desktop", "Microphone"] && t.feeds == vec![vec![Some(0), None, Some(0)], vec![Some(0), Some(0), None]], &format!("{t:?}"));
    let t = Tracks::of(&[src_of(&["Desktop", "Game"]), src_of(&["Mix", "Desktop", "Microphone"])]);
    r.check("tracks: a clip without Mix gives its first track on Mix", t.titles == ["Mix", "Desktop", "Microphone", "Game"] && t.feeds[0] == vec![Some(0), Some(0), None, Some(1)], &format!("{t:?}"));
    let t = Tracks::of(&[src_of(&["", ""]), src_of(&["", ""])]);
    r.check("tracks: same untitled tracks stay as they are (a copy can take them)", t.titles == ["Track 1", "Track 2"] && t.identity(0, 2) && t.identity(1, 2), &format!("{t:?}"));
    let x = draft_quality(crate::editor::video_codec_args("x264"));
    let nv = draft_quality(crate::editor::video_codec_args("nvenc"));
    r.check("draft encode: lower quantizer, same speed preset", x.windows(2).any(|w| w[0] == "-crf" && w[1] == "14") && x.windows(2).any(|w| w[0] == "-preset" && w[1] == "veryfast") && nv.windows(2).any(|w| w[0] == "-cq" && w[1] == "15"), &format!("{x:?} {nv:?}"));
    let nm: Vec<String> = ["A", "B", "C", "D", "E"].iter().map(|s| s.to_string()).collect();
    let (j, n) = clean_parts(&[0.0, 3.00049, 3.05, 7.5, 9.95], &nm, 10.0);
    r.check("join names stay aligned when a join is dropped (the shorter part loses its name)", j == vec![3.0, 7.5] && n == ["A", "C", "D"], &format!("{j:?} {n:?}"));
    let (j, n) = clean_parts(&[0.0, 0.05, 4.0], &nm[..2], 8.0);
    r.check("join names: a part too short at the start gives way; a missing name is \"Clip <n>\"", j == vec![4.0] && n == ["B", "Clip 3"], &format!("{j:?} {n:?}"));
    let jb = Job { clip_id: "join:a1,b2".into(), ..Default::default() };
    r.check("a join job uses each of its clips", jb.uses("a1") && jb.uses("b2") && !jb.uses("a") && !jb.uses("c3") && !Job { clip_id: "a1b2".into(), ..Default::default() }.uses("a1"), "");
    let mut blind = mk("1/90000", 189, 1280);
    blind.v = None;
    blind.title = "Audio only".into();
    let p = plan(&[mk("1/90000", 189, 1280), blind], &[]);
    r.check("plan: a clip without a picture is refused by name", p.as_ref().err().is_some_and(|e| e == "\"Audio only\" has no picture"), &format!("{:?}", p.err()));

    let Some(ffmpeg) = util::find_exe("", "ffmpeg") else {
        r.check("ffmpeg found", false, "");
        return;
    };
    let Some(ffprobe) = library::ffprobe_for(&ffmpeg) else {
        r.check("ffprobe found", false, "");
        return;
    };
    let root = util::data_dir().join("clips");
    let _ = fs::remove_dir_all(&root);
    let dir = root.join("Test Game");
    let _ = fs::create_dir_all(&dir);

    let sp = |w, h, fps, secs, audio_extra, tracks, vfr, sar, flash| Spec { w, h, fps, secs, audio_extra, tracks, vfr, sar, flash, names: &[] };
    let named = |s: Spec<'static>, names: &'static [&'static str]| Spec { names, ..s };
    let (n0, n1, n2, n3) = (Some(0), Some(1), Some(2), Some(3));
    let cases = vec![
        Case {
            name: "same format (one VFR, 3 tracks)",
            files: vec![("a1", sp(320, 240, 60, 4.0, -0.012, 3, false, "1", 1.0)), ("a2", sp(320, 240, 60, 5.0, 0.02, 3, true, "1", 2.5))],
            mode: Mode::Copy,
            tracks: 3,
            titles: vec!["Mix", "Desktop", "Microphone"],
            size: None,
            keep_first: false,
            encode_all: false,
            redo: vec![],
            loose: false,
            feeds: vec![vec![n0, n1, n2], vec![n0, n1, n2]],
        },
        Case {
            name: "same format, sound 90 ms short in each (would drift)",
            files: vec![("d1", sp(320, 240, 60, 3.0, -0.09, 1, false, "1", 1.0)), ("d2", sp(320, 240, 60, 3.0, -0.09, 1, false, "1", 1.5)), ("d3", sp(320, 240, 60, 3.0, -0.09, 1, false, "1", 2.0))],
            mode: Mode::CopyVideo,
            tracks: 1,
            titles: vec!["Mix"],
            size: None,
            keep_first: false,
            encode_all: false,
            redo: vec![],
            loose: false,
            feeds: vec![vec![n0], vec![n0], vec![n0]],
        },
        Case {
            name: "one clip without audio",
            files: vec![("s1", sp(320, 240, 60, 3.0, 0.0, 0, false, "1", 1.0)), ("s2", sp(320, 240, 60, 3.0, 0.0, 2, false, "1", 1.2))],
            mode: Mode::CopyVideo,
            tracks: 2,
            titles: vec!["Mix", "Desktop"],
            size: None,
            keep_first: false,
            encode_all: false,
            redo: vec![],
            loose: false,
            feeds: vec![vec![None, None], vec![n0, n1]],
        },
        Case {
            name: "different track sets (Mix/Desktop/Microphone/Game, Mix/Desktop/Microphone, one untitled track)",
            files: vec![
                ("f1", named(sp(320, 240, 60, 3.0, 0.0, 4, false, "1", 1.0), &["Mix", "Desktop", "Microphone", "Game"])),
                ("f2", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.4)),
                ("f3", named(sp(320, 240, 60, 3.0, 0.0, 1, false, "1", 0.7), &[""])),
            ],
            mode: Mode::CopyVideo,
            tracks: 4,
            titles: vec!["Mix", "Desktop", "Microphone", "Game"],
            size: None,
            keep_first: false,
            encode_all: false,
            redo: vec![],
            loose: false,
            feeds: vec![vec![n0, n1, n2, n3], vec![n0, n1, n2, None], vec![n0, n0, None, None]],
        },
        Case {
            name: "different sizes, rates and track counts",
            files: vec![
                ("e1", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.0)),
                ("e2", sp(240, 240, 30, 3.0, 0.0, 1, false, "4/3", 1.5)),
                ("e3", sp(160, 200, 30, 2.5, 0.0, 2, true, "1", 0.8)),
            ],
            mode: Mode::CopyVideo,
            tracks: 3,
            titles: vec!["Mix", "Desktop", "Microphone"],
            size: Some((320, 240, 0)),
            keep_first: false,
            encode_all: false,
            redo: vec![],
            loose: false,
            feeds: vec![vec![n0, n1, n2], vec![n0, n0, None], vec![n0, n1, None]],
        },
        Case {
            name: "different sizes, every clip encoded (the fallback)",
            files: vec![
                ("e1", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.0)),
                ("e2", sp(240, 240, 30, 3.0, 0.0, 1, false, "4/3", 1.5)),
                ("e3", sp(160, 200, 30, 2.5, 0.0, 2, true, "1", 0.8)),
            ],
            mode: Mode::Encode,
            tracks: 3,
            titles: vec!["Mix", "Desktop", "Microphone"],
            size: Some((320, 240, 60)),
            keep_first: false,
            encode_all: true,
            redo: vec![],
            loose: false,
            feeds: vec![vec![n0, n1, n2], vec![n0, n0, None], vec![n0, n1, None]],
        },
        Case {
            name: "an export among captures (only the export is re-encoded)",
            files: vec![("m1", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.0)), ("m2", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.4)), ("m3", sp(320, 240, 60, 2.5, 0.0, 3, true, "1", 0.8))],
            mode: Mode::CopyVideo,
            tracks: 3,
            titles: vec!["Mix", "Desktop", "Microphone"],
            size: Some((320, 240, 0)),
            keep_first: false,
            encode_all: false,
            redo: vec![1],
            loose: true,
            feeds: vec![vec![n0, n1, n2], vec![n0, n1, n2], vec![n0, n1, n2]],
        },
        Case {
            name: "a draft with B-frames stays as it is; the capture added to it is matched",
            files: vec![("k1", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.0)), ("k2", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.4))],
            mode: Mode::CopyVideo,
            tracks: 3,
            titles: vec!["Mix", "Desktop", "Microphone"],
            size: Some((320, 240, 0)),
            keep_first: true,
            encode_all: false,
            redo: vec![0],
            loose: true,
            feeds: vec![vec![n0, n1, n2], vec![n0, n1, n2]],
        },
        Case {
            name: "a larger clip added to a draft: nothing is made smaller, every clip is encoded",
            files: vec![("g1", sp(240, 240, 60, 3.0, 0.0, 3, false, "1", 1.0)), ("g2", sp(320, 240, 60, 3.0, 0.0, 3, false, "1", 1.4))],
            mode: Mode::Encode,
            tracks: 3,
            titles: vec!["Mix", "Desktop", "Microphone"],
            size: Some((320, 240, 60)),
            keep_first: true,
            encode_all: false,
            redo: vec![],
            loose: false,
            feeds: vec![vec![n0, n1, n2], vec![n0, n1, n2]],
        },
    ];

    let mut encode_srcs: Vec<Src> = Vec::new();
    for case in &cases {
        let mut paths = Vec::new();
        let mut built = true;
        for (name, spec) in &case.files {
            let p = dir.join(format!("{name}.mp4"));
            if let Err(e) = make_clip(&ffmpeg, &p, spec) {
                r.check(&format!("{}: build {name}", case.name), false, &e);
                built = false;
            }
            paths.push(p);
        }
        for &i in &case.redo {
            let tmp = paths[i].with_extension("redo.mp4");
            let mut a = sv(&["-hide_banner", "-loglevel", "error", "-y", "-i"]);
            a.push(paths[i].to_string_lossy().into_owned());
            a.extend(sv(&["-map", "0", "-c:v", "libx264", "-preset", "veryfast", "-bf", "3", "-pix_fmt", "yuv420p", "-video_track_timescale", "15360", "-c:a", "copy"]));
            a.push(tmp.to_string_lossy().into_owned());
            if let Err(e) = build(&ffmpeg, &a).and_then(|_| fs::rename(&tmp, &paths[i]).map_err(|e| e.to_string())) {
                r.check(&format!("{}: re-encode clip {} like an export", case.name, i + 1), false, &e);
                built = false;
            }
        }
        if !built {
            continue;
        }
        let before: Vec<_> = paths.iter().map(|p| fingerprint(p)).collect();
        let srcs: Vec<Src> = paths.iter().zip(&case.files).filter_map(|(p, (n, _))| probe(&ffprobe, p, n, NEVER).ok()).collect();
        if srcs.len() != paths.len() {
            r.check(&format!("{}: probe the clips", case.name), false, "");
            continue;
        }
        let src_flash: Vec<f64> = paths.iter().map(|p| flashes(&ffmpeg, p).first().copied().unwrap_or(-1.0)).collect();
        let src_off: Vec<Option<f64>> = paths
            .iter()
            .zip(&case.files)
            .map(|(p, (_, s))| if s.tracks > 0 { offsets(&flashes(&ffmpeg, p), &beeps(&ffmpeg, &ffprobe, p, 0)).first().copied().flatten() } else { None })
            .collect();
        let out = dir.join(format!("{} joined.mp4", case.files[0].0));
        let t0 = Instant::now();
        let mut pcts = Vec::new();
        let res = join_as(&ffmpeg, &srcs, &[], case.keep_first, !case.encode_all, None, &[], false, &out, "test join", "x264", &AtomicBool::new(false), &mut |p| pcts.push(p));
        let took = t0.elapsed().as_secs_f64();
        let Ok(done) = res else {
            r.check(&format!("{}: join succeeds", case.name), false, res.err().as_deref().unwrap_or(""));
            continue;
        };
        r.check(&format!("{}: join succeeds", case.name), true, "");
        r.line(&format!("INFO {}: mode {}, planned drift of a copy {:.1} ms, {took:.2} s, starts {:?} (planned {:?})", case.name, done.mode.name(), done.plan.drift * 1000.0, done.starts, done.plan.starts));
        r.check(&format!("{}: way taken is {}{}", case.name, case.mode.name(), if case.loose { " or copy" } else { "" }), done.mode == case.mode || (case.loose && done.mode == Mode::Copy), done.mode.name());
        if !case.redo.is_empty() {
            let v: Vec<String> = srcs.iter().map(|s| format!("{} b{} {}", s.video().profile, s.video().has_b, s.video().time_base)).collect();
            r.check(&format!("{}: the re-encoded clip really differs from the others", case.name), srcs.iter().any(|s| !same_video(s.video(), srcs[0].video())), &format!("{v:?}"));
            if case.keep_first {
                let kept = probe(&ffprobe, &out, "out", NEVER).ok().and_then(|p| p.v).is_some_and(|v| same_video(&v, srcs[0].video()));
                r.check(&format!("{}: the result has the first clip's picture format", case.name), kept, "");
            }
        }
        let sum: f64 = srcs.iter().map(|s| s.duration).sum();
        let p = library::probe(&ffmpeg, &out, false).unwrap_or_default();
        let slack = if done.mode == Mode::Copy { 0.035 * srcs.len() as f64 } else { 0.05 };
        r.check(&format!("{}: length = sum of the clips within {:.0} ms", case.name, slack * 1000.0), (p.duration - sum).abs() <= slack, &format!("{:.3} vs {:.3}", p.duration, sum));
        r.check(&format!("{}: one video and {} audio streams", case.name, case.tracks), p.video_streams == 1 && p.audio_streams as usize == case.tracks, &format!("{} video, {} audio", p.video_streams, p.audio_streams));
        let titles = stream_titles(&ffprobe, &out);
        r.check(&format!("{}: track titles {:?}", case.name, case.titles), titles == case.titles, &format!("{titles:?}"));
        let errs = decode_errors(&ffmpeg, &out);
        r.check(&format!("{}: result decodes without errors", case.name), errs.is_empty(), &errs);
        if let Some((w, h, fps)) = case.size {
            r.check(&format!("{}: picture {w}x{h}{}", case.name, if fps > 0 { format!(" at {fps} fps") } else { String::new() }), p.width == w && p.height == h && (fps == 0 || p.fps == fps), &format!("{}x{}@{}", p.width, p.height, p.fps));
        }
        let fl = flashes(&ffmpeg, &out);
        let first_starts = srcs.iter().map(|s| s.video().first - s.start).collect::<Vec<_>>();
        let mut worst = 0.0f64;
        let mut ok = fl.len() == srcs.len() && done.starts.len() == srcs.len();
        if ok {
            for i in 0..srcs.len() {
                let want = done.starts[i] + (src_flash[i] - first_starts[i]);
                worst = worst.max((fl[i] - want).abs());
            }
            ok = worst <= 0.05;
        }
        r.check(&format!("{}: every clip starts where the join point says (within 50 ms)", case.name), ok, &format!("worst {:.1} ms, flashes {fl:?}", worst * 1000.0));
        for k in 0..case.tracks {
            let be = beeps_f(&ffmpeg, &ffprobe, &out, k);
            let near: Vec<Option<(f64, f64)>> = fl.iter().map(|&f| be.iter().map(|&(b, hz)| (b - f, hz)).filter(|(d, _)| d.abs() < 0.3).min_by(|a, b| a.0.abs().total_cmp(&b.0.abs()))).collect();
            let mut worst = 0.0f64;
            let mut good = near.len() == srcs.len();
            let mut why = String::new();
            for i in 0..srcs.len() {
                if !good {
                    break;
                }
                let want = case.feeds.get(i).and_then(|f| f.get(k).copied()).flatten();
                match (want, near[i], src_off[i]) {
                    (Some(t), Some((o, hz)), Some(so)) => {
                        worst = worst.max((o - so).abs());
                        let pitch = 1000.0 + 300.0 * t as f64;
                        if (hz - pitch).abs() > 100.0 {
                            good = false;
                            why = format!("clip {} beeps at {hz:.0} Hz, its track {} is {pitch:.0} Hz", i + 1, t + 1);
                        }
                    }
                    (None, None, _) => {}
                    (w, n, _) => {
                        good = false;
                        why = format!("clip {}: wanted {w:?}, heard {n:?}", i + 1);
                    }
                }
            }
            r.check(
                &format!("{}: track {} ({}) carries the right clip tracks, in sync at every join (within 40 ms), silence where a clip has none", case.name, k + 1, case.titles.get(k).copied().unwrap_or("?")),
                good && worst <= 0.04,
                &format!("worst {:.1} ms {why}, heard {near:?}, sources {src_off:?}", worst * 1000.0),
            );
        }
        r.check(&format!("{}: source files untouched", case.name), paths.iter().map(|p| fingerprint(p)).collect::<Vec<_>>() == before, "");
        r.check(&format!("{}: progress reached 100 and never went back", case.name), pcts.last() == Some(&100.0) && pcts.windows(2).all(|w| w[1] >= w[0]), &format!("{} updates", pcts.len()));
        let left: Vec<_> = fs::read_dir(&dir).map(|rd| rd.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".joining")).collect()).unwrap_or_default();
        r.check(&format!("{}: no partial file left", case.name), left.is_empty(), &format!("{left:?}"));
        let left: Vec<_> = fs::read_dir(util::tmp_dir()).map(|rd| rd.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("match-")).collect()).unwrap_or_default();
        r.check(&format!("{}: no matched copy left in the temp folder", case.name), left.is_empty(), &format!("{left:?}"));
        let _ = fs::remove_file(&out);
        if case.mode == Mode::Encode {
            encode_srcs = srcs;
        }
    }

    if !encode_srcs.is_empty() {
        let cancel = Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        let out = dir.join("cancelled.mp4");
        let t0 = Instant::now();
        let mut set_at: Option<Instant> = None;
        let res = join(&ffmpeg, &encode_srcs, &[], false, &out, "cancel", "x264", &cancel, &mut |p| {
            if p > 20.0 && !c.swap(true, Ordering::SeqCst) {
                set_at = Some(Instant::now());
            }
        });
        let _ = t0;
        r.check("cancel returns \"Cancelled\"", res.as_ref().err().map(String::as_str) == Some(CANCELLED), &format!("{:?}", res.as_ref().map(|d| d.file.clone())));
        r.check("cancel stops within a second", set_at.is_some_and(|t| t.elapsed() < Duration::from_secs(1)), "");
        let left: Vec<_> = fs::read_dir(&dir).map(|rd| rd.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.contains("cancelled")).collect()).unwrap_or_default();
        r.check("cancel removes the partial file", left.is_empty() && !out.exists(), &format!("{left:?}"));
        let lists: Vec<_> = fs::read_dir(util::tmp_dir()).map(|rd| rd.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("join-") || n.starts_with("graph-")).collect()).unwrap_or_default();
        r.check("no join lists left in the temp folder", lists.is_empty(), &format!("{lists:?}"));
    }

    cancelled_probes(r, &ffmpeg, &ffprobe);

    let core = Core::new();
    {
        let mut s = core.settings.lock().unwrap();
        s.clips_dir = root.to_string_lossy().into_owned();
        s.encoder = "x264".into();
    }
    core.jobs.connect(&core);
    let mut ids = Vec::new();
    for (n, (name, created)) in [("a2", 2_000u64), ("a1", 1_000u64)].iter().enumerate() {
        let p = dir.join(format!("{name}.mp4"));
        let mut m = library::register(&ffmpeg, &p, &format!("Test {name}"), "Test Game", "clip");
        m.created = *created;
        m.folder = "Test Game".into();
        m.fps = 60;
        let _ = n;
        ids.push(m.id.clone());
        core.lib.lock().unwrap().add(m);
    }
    r.check("one clip is refused", enqueue(&core, vec![ids[0].clone()]).is_err_and(|e| e == "Pick at least two clips to edit together"), "");
    r.check("the same clip twice counts once (refused)", enqueue(&core, vec![ids[0].clone(), ids[0].clone()]).is_err(), "");
    let many: Vec<String> = (0..21).map(|i| format!("x{i}")).collect();
    r.check("21 clips are refused", enqueue(&core, many).is_err_and(|e| e == "Edit together takes at most 20 clips"), "");
    {
        let mut lib = core.lib.lock().unwrap();
        for (id, dur) in [("long1", 1000.0), ("long2", 900.0)] {
            lib.add(ClipMeta { id: id.into(), path: dir.join("a1.mp4").to_string_lossy().into_owned(), title: id.into(), duration: dur, ..Default::default() });
        }
        lib.add(ClipMeta { id: "gone".into(), path: dir.join("gone.mp4").to_string_lossy().into_owned(), title: "Gone clip".into(), duration: 5.0, created: 5, ..Default::default() });
    }
    r.check("over 30 minutes is refused", enqueue(&core, vec!["long1".into(), "long2".into()]).is_err_and(|e| e == "Edit together takes at most 30 minutes of clips"), "");
    let gone = enqueue(&core, vec![ids[0].clone(), "gone".into()]);
    r.check("a missing file is refused, naming the clip", gone.as_ref().is_err_and(|e| e == "The video file of \"Gone clip\" is missing"), &format!("{:?}", gone.err()));
    r.check("nothing was queued by the refusals", core.jobs.list().is_empty(), "");

    let job = enqueue(&core, ids.clone());
    r.check("join queued as a job of kind \"join\", titled after the first clip SELECTED", job.as_ref().is_ok_and(|j| j.kind == "join" && j.title == "Test a2 + 1 more"), &format!("{:?}", job.as_ref().map(|j| (&j.kind, &j.title)).map_err(|e| e.clone())));
    r.check("the job key lists the clips in the order given", job.as_ref().is_ok_and(|j| j.clip_id == format!("join:{},{}", ids[0], ids[1])), &format!("{:?}", job.as_ref().map(|j| j.clip_id.clone())));
    let dup = enqueue(&core, ids.clone());
    r.check("the same selection twice is refused while it runs", dup.as_ref().is_err_and(|e| e == "Those clips are already being joined"), &format!("{:?}", dup.err()));
    let state = |jid: &str| core.jobs.list().into_iter().find(|j| j.id == jid).unwrap_or_default();
    let hold = |key: &str, kind: &str| core.jobs.enqueue(key, "hold", kind, Box::new(|cancel, _| {
        while !cancel.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(20));
        }
        Err(CANCELLED.into())
    }));
    let release = |job: Result<Job, String>| {
        if let Ok(j) = job {
            core.jobs.cancel(&j.id);
            wait_until(10.0, 50, || !matches!(state(&j.id).state.as_str(), "queued" | "running"));
        }
    };
    let mut draft: Option<ClipMeta> = None;
    if let Ok(job) = job {
        let ended = wait_until(120.0, 50, || !matches!(state(&job.id).state.as_str(), "queued" | "running"));
        let j = state(&job.id);
        r.check("the join job finishes", ended && j.state == "done", &format!("{} {}", j.state, j.message));
        match core.lib.lock().unwrap().get(&j.result_id) {
            Some(n) => {
                let p = Path::new(&n.path);
                r.check("draft: kind \"joined\", marked draft", n.kind == "joined" && n.draft, &format!("{} {}", n.kind, n.draft));
                r.check("draft: title is the first selected clip's + 1 more", n.title == "Test a2 + 1 more", &n.title);
                r.check("draft: file is <clips>\\.drafts\\<id>.mp4", p == root.join(".drafts").join(format!("{}.mp4", n.id)) && p.is_file(), &n.path);
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    r.check("draft: the .drafts folder is hidden", fs::metadata(root.join(".drafts")).is_ok_and(|m| m.file_attributes() & 0x2 != 0), "");
                }
                r.check("draft: game and folder of the first clip", n.game == "Test Game" && n.folder == "Test Game", &format!("{} / {}", n.game, n.folder));
                r.check("draft: in the order given: one join point where the second clip starts (5.0 to 5.1 s)", n.joins.len() == 1 && (5.0..5.1).contains(&n.joins[0]), &format!("{:?}", n.joins));
                r.check("draft: join names are the clips' titles in that order, one more than the joins", n.join_names == ["Test a2", "Test a1"] && n.join_names.len() == n.joins.len() + 1, &format!("{:?}", n.join_names));
                r.check("draft: thumbnail made", !n.thumb.is_empty() && Path::new(&n.thumb).is_file(), &n.thumb);
                r.check("draft: length about 9 s, 3 tracks", (n.duration - 9.0).abs() < 0.1 && n.audio_tracks == 3, &format!("{:.3} s, {} tracks", n.duration, n.audio_tracks));
                let saved = fs::read_to_string(util::data_dir().join("library.json")).unwrap_or_default();
                r.check("library.json keeps the join points, names and the draft mark", saved.contains("\"joins\":[") && saved.contains("\"join_names\":[") && saved.contains("\"draft\":true"), "");
                draft = Some(n);
            }
            None => r.check("result registered in the library", false, &j.result_id),
        }
    }
    let plain = core.lib.lock().unwrap().get(&ids[0]).map(|c| serde_json::to_string(&c).unwrap_or_default()).unwrap_or_default();
    r.check("a plain clip's entry has no \"joins\", \"join_names\" or \"draft\" key", !plain.is_empty() && !plain.contains("joins") && !plain.contains("join_names") && !plain.contains("draft"), "");

    if let Some(d) = draft.clone() {
        let visible = core.lib.lock().unwrap().visible();
        r.check("list_clips leaves the draft out (and keeps the clips)", !visible.iter().any(|c| c.id == d.id) && ids.iter().all(|id| visible.iter().any(|c| &c.id == id)), "");
        r.check("the folder list does not show .drafts", core.folders() == ["Test Game"], &format!("{:?}", core.folders()));
        core.rescan();
        let after = core.lib.lock().unwrap().get(&d.id).unwrap_or_default();
        let stray = core.lib.lock().unwrap().clips.iter().filter(|c| !c.draft && library::in_drafts_dir(Path::new(&c.path))).count();
        r.check("rescan neither adds the draft's file as a clip nor moves the draft out of its first clip's folder", after.draft && after.folder == "Test Game" && stray == 0, &format!("{} / {stray}", after.folder));
        r.check("a draft cannot be renamed, favourited, copied or deleted", core.rename_clip(&d.id, "x").is_err_and(|e| e == library::DRAFT_ERR) && core.lib.lock().unwrap().get_saved(&d.id).is_err_and(|e| e == library::DRAFT_ERR), "");
        let moved = core.move_clips(&[d.id.clone()], "");
        r.check("moving clips skips a draft (its file stays in .drafts)", moved == Ok(0) && Path::new(&d.path).is_file(), &format!("{moved:?}"));
        r.check("a draft cannot be the source of Edit together", enqueue(&core, vec![d.id.clone(), ids[0].clone()]).is_err_and(|e| e == "Clip not found"), "");
        r.check("discard_draft refuses a clip that is not a draft", !discard_draft(&core, &ids[0]) && core.lib.lock().unwrap().get(&ids[0]).is_some(), "");
        let busy = hold(&d.id, "blur");
        r.check("discard_draft refuses while a job uses the draft", busy.is_ok() && !discard_draft(&core, &d.id) && Path::new(&d.path).is_file() && core.lib.lock().unwrap().get(&d.id).is_some(), &format!("{:?}", busy.as_ref().err()));
        release(busy);
        let gone = discard_draft(&core, &d.id);
        r.check("discard_draft deletes the entry, the file and the thumbnail", gone && core.lib.lock().unwrap().get(&d.id).is_none() && !Path::new(&d.path).exists() && !Path::new(&d.thumb).exists(), "");
        r.check("discard_draft of a draft already gone is false", !discard_draft(&core, &d.id), "");
    }

    let other = ids[1].clone();
    let busy = hold(&format!("join:zz,{other}"), "join");
    r.check("rename is refused while a join job uses the clip", busy.is_ok() && core.rename_clip(&other, "Renamed").is_err_and(|e| e.contains("being rendered")), "");
    let moved = core.move_clips(&[other.clone()], "Elsewhere");
    r.check("move is refused while a join job uses the clip", moved.as_ref().is_err_and(|e| e.contains("being rendered")) && core.lib.lock().unwrap().get(&other).is_some_and(|c| c.folder == "Test Game"), &format!("{moved:?}"));
    release(busy);
    let renamed = core.rename_clip(&other, "Test a1 renamed");
    r.check("rename works again once the join job has ended", renamed.as_ref().is_ok_and(|c| c.path.ends_with("Test a1 renamed.mp4")), &format!("{:?}", renamed.err()));
    core.jobs.shutdown();

    {
        let drafts = root.join(".drafts");
        let old_root = util::data_dir().join("old clips");
        let old_drafts = old_root.join(".drafts");
        let _ = fs::create_dir_all(drafts.join("sub"));
        let _ = fs::create_dir_all(&old_drafts);
        let w = |p: &Path| {
            let _ = fs::write(p, b"x");
            p.to_string_lossy().into_owned()
        };
        let thumb = w(&library::thumbs_dir().join("sweep-test.jpg"));
        let entry = |id: &str, path: String, thumb: &str| ClipMeta { id: id.into(), path, title: id.into(), kind: "joined".into(), draft: true, thumb: thumb.into(), ..Default::default() };
        let kept_in_sub = w(&drafts.join("sub").join("keep.mp4"));
        let not_in_drafts = w(&dir.join("not a draft.mp4"));
        {
            let mut lib = core.lib.lock().unwrap();
            lib.add(entry("sw1", w(&drafts.join("sw1.mp4")), &thumb));
            lib.add(entry("sw2", w(&old_drafts.join("sw2.mp4")), ""));
            lib.add(entry("sw3", not_in_drafts.clone(), ""));
        }
        let joining = w(&drafts.join(".x.mp4.joining"));
        let before = core.lib.lock().unwrap().visible().len();
        let n = library::sweep_drafts(&mut core.lib.lock().unwrap(), &root, &[]);
        let lib = core.lib.lock().unwrap();
        r.check("sweep: every draft entry is dropped, the clips stay", !lib.clips.iter().any(|c| c.draft) && lib.visible().len() == before && ids.iter().all(|id| lib.get(id).is_some()), "");
        r.check("sweep: files in .drafts are deleted, also in a former clips folder's .drafts", n == 3 && !drafts.join("sw1.mp4").exists() && !old_drafts.join("sw2.mp4").exists() && !Path::new(&joining).exists(), &format!("{n} deleted"));
        r.check("sweep: nothing outside a .drafts folder, and no subfolder, is touched", Path::new(&kept_in_sub).is_file() && Path::new(&not_in_drafts).is_file() && dir.join("a2.mp4").is_file(), "");
        r.check("sweep: a draft's thumbnail is deleted", !Path::new(&thumb).exists(), "");
        let saved = fs::read_to_string(util::data_dir().join("library.json")).unwrap_or_default();
        r.check("sweep: library.json has no draft left", !saved.contains("\"draft\":true"), "");
        let _ = fs::remove_dir_all(&old_root);
    }

    if let Some(list) = std::env::var_os("GLINT_JOIN_FILES") {
        let paths: Vec<PathBuf> = list.to_string_lossy().split('|').filter(|s| !s.trim().is_empty()).map(|s| PathBuf::from(s.trim())).collect();
        let srcs: Vec<Src> = paths.iter().filter_map(|p| probe(&ffprobe, p, &p.to_string_lossy(), NEVER).ok()).collect();
        let out = dir.join("real join.mp4");
        let t0 = Instant::now();
        match join(&ffmpeg, &srcs, &[], false, &out, "real join", "auto", &AtomicBool::new(false), &mut |_| {}) {
            Ok(d) => {
                let sum: f64 = srcs.iter().map(|s| s.duration).sum();
                r.line(&format!("INFO real clips: {} files, mode {}, drift of a copy {:.1} ms, {:.1} s, length {:.3} vs sum {sum:.3}, starts {:?} (planned {:?})", srcs.len(), d.mode.name(), d.plan.drift * 1000.0, t0.elapsed().as_secs_f64(), d.duration, d.starts, d.plan.starts));
                r.check("real clips: the result decodes without errors", decode_errors(&ffmpeg, &out).is_empty(), &decode_errors(&ffmpeg, &out));
                r.check("real clips: length = sum within 50 ms (+ AAC priming per join)", (d.duration - sum).abs() <= 0.05 + 0.045 * (srcs.len() - 1) as f64, &format!("{:.3} vs {sum:.3}", d.duration));
                if let Some(keep) = std::env::var_os("GLINT_JOIN_KEEP") {
                    let _ = fs::copy(&out, PathBuf::from(keep));
                }
                let _ = fs::remove_file(&out);
            }
            Err(e) => r.check("real clips: join", false, &e),
        }
    }
}

/// What ffmpeg complains about while decoding the whole file ("" = nothing). Frames keep
/// their own times (a recorded clip is variable frame rate; forcing a constant rate on the
/// null output makes ffmpeg complain about its own rounding, for the source clips too).
fn decode_errors(ffmpeg: &Path, file: &Path) -> String {
    util::hidden_cmd(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-v", "error", "-i"])
        .arg(file)
        .args(["-fps_mode", "passthrough", "-enc_time_base:v", "demux", "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map(|o| util::last_lines(&o.stderr, 3))
        .unwrap_or_else(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const REENCODED_LATER: JoinedFile = JoinedFile::ReencodedLater { has_copied_clips: true };

    fn clip(path: &str, has_b: i64, secs: f64) -> Src {
        Src {
            path: path.into(),
            title: path.into(),
            duration: secs,
            v: Some(VInfo { codec: "h264".into(), profile: "High".into(), width: 1920, height: 1080, pix_fmt: "yuv420p".into(), sar: "1:1".into(), has_b, time_base: "1/15360".into(), fps: 240.0, end: secs, ..Default::default() }),
            a: (0..9).map(|k| AInfo { codec: "aac".into(), rate: 48000, channels: 2, title: format!("Track {k}"), ..Default::default() }).collect(),
            ..Default::default()
        }
    }

    fn beside_one_that_never_ends(cancel: &AtomicBool, first: &(dyn Fn() -> Result<(), String> + Sync)) -> Result<Outcome<()>, Cancelled> {
        let began = Instant::now();
        let running = AtomicBool::new(false);
        let done = run_tasks(2, 3, cancel, &|n, stop, _| {
            if n == 0 {
                while !running.load(Ordering::SeqCst) {
                    thread::yield_now();
                }
                return first();
            }
            assert_eq!(n, 1, "nothing is started after a failure or a cancel");
            running.store(true, Ordering::SeqCst);
            while !stop() && began.elapsed() < Duration::from_secs(10) {
                thread::sleep(Duration::from_millis(1));
            }
            Err(if stop() { CANCELLED } else { "it was never stopped" }.into())
        }, &mut |_, _| {});
        assert!(began.elapsed() < Duration::from_secs(5), "{:?}", began.elapsed());
        done
    }

    #[test]
    fn a_clip_that_cannot_be_matched_stops_the_other_worker() {
        let done = beside_one_that_never_ends(&AtomicBool::new(false), &|| Err("no encoder".into()));
        assert_eq!(done, Ok(Outcome::Failed { task: 0, error: "no encoder".into() }), "the join goes on without matching: this is no cancel");
    }

    #[test]
    fn a_cancel_by_the_user_is_not_a_failed_match() {
        let cancel = AtomicBool::new(false);
        let user = || {
            cancel.store(true, Ordering::SeqCst);
            Err(CANCELLED.into())
        };
        assert_eq!(beside_one_that_never_ends(&cancel, &user), Err(Cancelled));
        let cancel = AtomicBool::new(false);
        let failed_too = || {
            cancel.store(true, Ordering::SeqCst);
            Err("no encoder".into())
        };
        assert_eq!(beside_one_that_never_ends(&cancel, &failed_too), Err(Cancelled));
    }

    #[test]
    fn finished_tasks_come_back_in_their_order() {
        let mut ended = Vec::new();
        let done = run_tasks(2, 5, &AtomicBool::new(false), &|n, _, frac| {
            frac(0.5);
            thread::sleep(Duration::from_millis(if n == 0 { 50 } else { 1 }));
            Ok(n * 10)
        }, &mut |n, f| ended.extend((f == 1.0).then_some(n)));
        assert_eq!(done, Ok(Outcome::Done(vec![0, 10, 20, 30, 40])));
        ended.sort();
        assert_eq!(ended, [0, 1, 2, 3, 4]);
    }

    #[test]
    fn a_large_montage_fits_on_a_windows_command_line() {
        let srcs: Vec<Src> = (0..52).map(|i| clip(&format!("C:\\Users\\someone\\Videos\\Glint\\Overwatch 2026-12-23 16-53-{i:02} (edited, blur).mp4"), 0, 18.0)).collect();
        let plan = plan(&srcs, &[]).unwrap();
        let program = Path::new("C:\\Program Files\\Glint\\bin\\ffmpeg.exe");
        for args in [copy_args(&srcs, &plan_copy_video(&srcs, &plan), Path::new("list.txt"), "t", Path::new("o.mp4")), encode_args(&srcs, &plan, "x264", "t", Path::new("o.mp4"))] {
            assert!(crate::ffrun::line_len(program, &args) > 32_767, "the case no longer needs a file");
            let (short, _graph) = crate::ffrun::graph_off_the_line(program, args.clone()).unwrap();
            if cfg!(windows) {
                assert!(crate::ffrun::line_len(program, &short) < 32_767);
                let i = args.iter().position(|a| a == "-filter_complex").unwrap();
                assert_eq!((short[i].as_str(), std::fs::read_to_string(&short[i + 1]).unwrap()), ("-/filter_complex", args[i + 1].clone()));
            }
        }
    }

    #[test]
    fn a_window_reads_and_encodes_only_that_part() {
        let s = clip("a.mp4", 0, 60.0);
        let args = match_args(&s, s.video(), 240, "nvenc", &[], Some((10.0, 12.5)), REENCODED_LATER, Path::new("o.mp4"));
        let at = |x: &str| args.iter().position(|a| a == x).unwrap();
        assert!(at("-noaccurate_seek") < at("-ss") && at("-ss") < at("-i") && at("-t") > at("-i"));
        let num = |x: &str| args[at(x) + 1].parse::<f64>().unwrap();
        assert!(num("-ss") == 10.0 && (2.5..2.51).contains(&num("-t")));
        let reordered = match_args(&clip("b.mp4", 2, 60.0), s.video(), 240, "nvenc", &[], Some((10.0, 12.5)), REENCODED_LATER, Path::new("o.mp4")).join(" ");
        assert!(reordered.contains("-ss 9.500000 ") && reordered.contains(" setpts=PTS-0.500000/TB,scale") && reordered.contains(" asetpts=PTS-0.500000/TB,aresample"), "{reordered}");
        assert_eq!((args[at("-c:a") + 1].as_str(), args[at("-preset") + 1].as_str()), ("aac", "p1"));
        let whole = match_args(&s, s.video(), 240, "nvenc", &[], WHOLE_CLIP, JoinedFile::Kept, Path::new("o.mp4"));
        assert!(!whole.contains(&"-ss".to_string()) && whole[whole.iter().position(|a| a == "-c:a").unwrap() + 1] == "copy");
        assert_eq!(whole[whole.iter().position(|a| a == "-preset").unwrap() + 1], "p4", "a combined clip is kept, so it is not made with the fastest preset");
    }

    #[test]
    fn only_the_first_clip_needs_the_targets_frame_order() {
        let t = clip("a.mp4", 2, 10.0).v.unwrap();
        let FrameOrders { first, rest } = match_orders(&t, "nvenc", REENCODED_LATER);
        assert_eq!((first.encoder.as_str(), first.may_differ_from_target, rest.encoder.as_str(), rest.may_differ_from_target), ("x264", false, "nvenc", true));
        let FrameOrders { first, rest } = match_orders(&t, "nvenc", JoinedFile::Kept);
        assert!([first, rest].iter().all(|o| o.encoder == "x264" && !o.may_differ_from_target), "a combined clip has one frame order throughout");
        let plain = clip("a.mp4", 0, 10.0).v.unwrap();
        let FrameOrders { first, rest } = match_orders(&plain, "nvenc", REENCODED_LATER);
        assert!([first, rest].iter().all(|o| o.encoder == "nvenc"));
    }

    #[test]
    fn a_clip_whose_pictures_are_right_only_in_its_own_file_is_never_copied() {
        let mut cut = clip("cut.mp4", 0, 10.0);
        cut.v.as_mut().unwrap().plays_only_in_own_file = true;
        let srcs = [cut, clip("b.mp4", 0, 10.0)];
        assert!(!same_video(srcs[0].video(), srcs[1].video()) && !same_video(srcs[0].video(), srcs[0].video()));
        assert_eq!(plan(&srcs, &[]).unwrap().mode, Mode::Encode);
        assert_eq!(match_target_in(&srcs, false, None, &[]), Some(1));
    }

    #[test]
    fn h265_clips_are_copied_together_only_with_one_decoder_setup() {
        let h265 = |path: &str, setup: &str| {
            let mut c = clip(path, 2, 10.0);
            let v = c.v.as_mut().unwrap();
            (v.codec, v.profile, v.decoder_setup_hash) = ("hevc".into(), "Main".into(), setup.into());
            c
        };
        let copied = |setups: [&str; 3]| {
            let srcs = setups.map(|s| h265(s, s));
            let marked = mark_clips_that_cannot_follow_the_first(Path::new("no-ffmpeg-needed"), &srcs, NEVER).unwrap();
            plan(&marked, &[]).unwrap().mode != Mode::Encode
        };
        assert!(copied(["CRC32:a", "CRC32:a", "CRC32:a"]));
        assert!(!copied(["CRC32:a", "CRC32:a", "CRC32:b"]));
        assert!(!copied(["", "", ""]), "an unknown setup is not trusted");
    }

    #[test]
    fn clips_none_of_which_can_be_the_target_become_plain_h264() {
        let mut h265 = clip("a.mp4", 2, 10.0);
        h265.v.as_mut().unwrap().codec = "hevc".into();
        let mut small = clip("small.mp4", 0, 10.0);
        (small.v.as_mut().unwrap().width, small.v.as_mut().unwrap().height) = (960, 540);
        let srcs = [h265, small];
        assert_eq!(match_target_in(&srcs, false, None, &[]), None);
        let t = plain_h264_target(&srcs, None).unwrap();
        assert_eq!((t.codec.as_str(), t.width, t.height, t.has_b), ("h264", 1920, 1080, 0));
        assert!(srcs.iter().all(|s| !same_video(s.video(), &t)));
    }

    #[test]
    fn a_clip_of_unknown_rate_gets_the_highest_one() {
        let mut unknown = clip("a.webm", 0, 10.0);
        unknown.v.as_mut().unwrap().fps = 0.0;
        let srcs = [unknown.clone(), clip("b.mp4", 0, 10.0)];
        assert_eq!((known_rate(&srcs, &[0, 60], 0), joined_rate(&srcs, &[0, 60]), joined_rate(&srcs, &[])), (None, 60, 240));
        assert_eq!(joined_rate(&[unknown], &[0]), 60);
    }

    #[test]
    fn the_target_is_what_most_of_the_edit_uses() {
        let mut long = clip("long.mp4", 0, 60.0);
        long.v.as_mut().unwrap().profile = "Main".into();
        let srcs = [long, clip("short.mp4", 0, 10.0)];
        assert_eq!(match_target_in(&srcs, false, None, &[]), Some(0));
        assert_eq!(match_target_in(&srcs, false, None, &[Some((5.0, 7.0)), None]), Some(1));
    }
}
