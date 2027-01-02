#[cfg(not(windows))]
use crate::pulse as cpal;
use crate::audio::AudioRing;
use crate::core::Core;
use crate::ffrun::live_args;
use crate::heard::{Gate, Heard};
use crate::onair::{feeder, hub, rate, retry, rtmp, site, sound, ways};
use crate::plugins::Proc;
use crate::procaudio::Role;
use crate::recend;
use crate::samples::{longer, paced, whole, Limiter, Mono, Resampler, RATE};
use crate::util;
use crate::win::{self, WinInfo};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What the picture is taken from.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Source {
    /// "monitor" (a whole screen), "game" (the game Glint sees, and nothing else), "window" (one window).
    pub kind: String,
    /// "monitor": its index in `win::monitors()`.
    pub monitor: u32,
    /// "window": the window as it was picked, and its program and title to find it again.
    pub hwnd: u64,
    pub exe: String,
    pub title: String,
    pub fps: u32,
    pub cursor: bool,
    /// The size of the picture the feeder's arguments expect.
    pub width: u32,
    pub height: u32,
    /// "nvenc", "amf", "qsv" or "x264": the form the frames have to arrive in.
    pub encoder: String,
    /// The frames go into a filter graph of the plugin's own (a scene): plain BGRA in memory, any size.
    pub raw: bool,
    /// Glint's own: as few pictures as will do (the setting "Lighter capture").
    #[serde(skip)]
    pub light: bool,
    /// Glint's own: the encoder cannot take the pictures from the card they were captured on.
    #[serde(skip)]
    pub memory: bool,
}

/// One part of the sound. `gain`: 1 = as it is, 0 = silent, up to 2.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Tap {
    pub on: bool,
    pub gain: f32,
    /// Silent, but still captured: a device that is opened again misses the first word.
    pub muted: bool,
    /// The microphone, with push to talk on and its key up.
    pub closed: bool,
    /// A device's name; "" = the Windows default. Desktop and microphone only.
    pub device: String,
    /// A program's file name ("Discord.exe"). `apps` only.
    pub exe: String,
    /// Its filters (Glint 2.3).
    pub fx: Fx,
    pub out: bool,
    /// `game` and `apps`: only on a recording's track that names it. Desktop holds its sound already, so it is in no
    /// mix, and it is captured only while such a recording runs.
    pub own: bool,
}

/// The filters on one sound source (Glint 2.3), in this order: noise suppression, gain, noise gate,
/// compressor, limiter, then the source's volume. `delay_ms` holds it back to meet the picture
/// (a camera's lag), or brings it forward (a Bluetooth microphone is late).
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Fx {
    /// Both sides as one, before everything else.
    pub mono: bool,
    pub denoise: bool,
    /// Louder or quieter by this, -30 to 30 dB (Glint 2.7.8).
    pub gain_db: f32,
    /// Silent below this level (dBFS); open again above it.
    pub gate: bool,
    pub gate_db: f32,
    /// Above `comp_db` (dBFS) the level rises only 1/`comp_ratio` as fast.
    pub comp: bool,
    pub comp_db: f32,
    pub comp_ratio: f32,
    /// Never louder than this (dBFS).
    pub limit: bool,
    pub limit_db: f32,
    pub delay_ms: f32,
}

impl Fx {
    fn active(&self) -> bool {
        self.mono || self.denoise || self.gain_db != 0.0 || self.gate || self.comp || self.limit || self.delay_ms.abs() > 0.5
    }
    fn delay(&self) -> f64 {
        whole(self.delay_ms.clamp(-SOONEST_MS, 2000.0) as f64 / 1000.0)
    }
    fn shift(&self) -> f64 {
        (if self.denoise { DN_LAG } else { 0.0 }) - self.delay()
    }
}

impl Tap {
    fn gate(&self) -> Gate {
        // The Audio settings' faders go up to 12 dB, the mixer's to 2.
        let gain = if self.on && !self.muted && self.gain.is_finite() { self.gain.clamp(0.0, if self.own { 4.0 } else { 2.0 }) } else { 0.0 };
        Gate { gain, closed: self.closed }
    }
}

/// What the sound is listened to on (Glint 2.3): the parts (meter names, as in `Track`) played on
/// `device` ("" = the Windows default output), at `gain`.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Monitor {
    pub device: String,
    pub gain: f32,
    pub parts: Vec<String>,
}

/// What the stream's sound is mixed from.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Audio {
    /// Everything an output device plays (which includes the game and every other program).
    pub desktop: Tap,
    pub mic: Tap,
    /// Only the game Glint sees.
    pub game: Tap,
    /// Every program that is in none of the others (`own` only).
    pub rest: Tap,
    /// Only the browser sources, for when `desktop` does not have them already.
    pub web: Tap,
    /// Only these programs.
    pub apps: Vec<Tap>,
    /// More input devices (Glint 2.2): a second microphone, a capture card's sound, a mixer. By `device`.
    pub inputs: Vec<Tap>,
    /// The sound of the video files in the scene that goes out (Glint 2.2), played from their start
    /// whenever a new feeder starts, which is when their pictures start too.
    pub media: Vec<Media>,
    /// Listening to some of it (Glint 2.3).
    pub monitor: Monitor,
}

/// A video file's sound.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Media {
    /// The plugin's source id: its meter is "media:<id>".
    pub id: String,
    pub file: String,
    pub on: bool,
    pub gain: f32,
    pub muted: bool,
    /// Over and over, as its picture.
    #[serde(rename = "loop")]
    pub looped: bool,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Spec {
    /// One place to send to, as in `outs`: from before there were several. One that ends in "null -" sends nowhere.
    pub send: Vec<String>,
    /// The arguments of the ffmpeg that makes the picture. "{kbps@256:6000}" is a bitrate Glint may lower when the
    /// internet is slow, of the picture with that stream id. "{source}" is the capture, as a filter chain that ends in
    /// frames the encoder named in `source.encoder` takes; "{t0}" the stream's start in microseconds (for `setpts`).
    pub feed: Vec<String>,
    /// Like `feed`, for as long as that one fails while platforms take the picture: without a camera, a capture or the
    /// graphics card.
    pub stand_in: Vec<String>,
    /// What takes the place of the graphics card's encoders in `feed` and `spare_feed` where they do not work.
    pub on_cpu: Vec<ways::OnCpu>,
    /// The same picture in a way that works on every PC, for when `feed` with `source` fails twice. Empty: there is no
    /// other way.
    pub spare_feed: Vec<String>,
    pub spare_source: Source,
    /// How long a platform is tried again after its connection broke. 0: until the player ends the stream.
    pub retry_secs: Option<u64>,
    /// No lower bitrate when the internet is slow.
    pub fixed_rate: bool,
    /// A sound when a platform's connection breaks, and when it is back.
    pub drop_sounds: bool,
    /// What the plugin needs to go on with this stream after a crash or a restart (comeback.rs). No stream keys.
    pub session: Value,
    pub source: Source,
    pub audio: Audio,
    /// A recorder's arguments (Glint 2.2): like `send`, with "{file}" for the file Glint names in
    /// the clips folder. It runs beside the sender on the same picture and sound, and comes and goes
    /// while live. Empty: not recording.
    pub record: Vec<String>,
    /// The library folder a recording is filed under ("Stream recordings").
    pub record_folder: String,
    /// The recording's file type (Glint 2.3): "mp4" (default), "mkv" or "mov".
    pub record_ext: String,
    /// The recording's sound tracks (Glint 2.3). Empty: one track, the mix, on the recorder's stdin
    /// as before. Else stdin carries every track side by side, two channels each in this order
    /// ("{audio_channels}" in `record` is how many in all), for the recorder to split with `pan`.
    pub record_tracks: Vec<Track>,
    /// The sender sends nowhere (the run only records). Told back to the plugin as it is.
    pub idle: bool,
    /// The places to send to at once (Glint 2.3), each with its own connection and its own tries to get it back. They
    /// come and go while live. See `outputs`.
    pub outs: Vec<Out>,
    /// Text files the feeder's `drawtext` reads again each frame ("{textdir}/NAME.txt" in `feed`),
    /// by NAME: chat and alerts change on the stream without a new feeder.
    pub texts: std::collections::BTreeMap<String, String>,
    pub images: std::collections::BTreeMap<String, String>,
    /// Clipping pauses while this runs, and resumes when it ends (clippause.rs).
    pub pause_clips: bool,
}

/// One of a recording's sound tracks: the parts of the mix it holds, by their meter names
/// ("desktop", "mic", a program's file name in lower case ("game" for the game), "in:<device>",
/// "media:<id>"), or "*" for all of them (the mix itself) but those with `own`.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Track {
    pub title: String,
    pub parts: Vec<String>,
}
const MAX_TRACKS: usize = 16;
fn valid_tracks(t: Vec<Track>) -> Vec<Track> {
    let mut t: Vec<Track> = t.into_iter().filter(|x| !x.parts.is_empty() && x.parts.len() <= 40).collect();
    t.truncate(MAX_TRACKS);
    t
}
fn record_ext(e: &str) -> &'static str {
    match e.trim().to_ascii_lowercase().as_str() {
        "mkv" => "mkv",
        "mov" => "mov",
        _ => "mp4",
    }
}

/// One more place to send to.
#[derive(Deserialize, Serialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Out {
    /// The plugin's name for it ("twitch"), how it is told back.
    pub id: String,
    /// Arguments of an ffmpeg that sends there, for what Glint's own connection cannot do: "{video}", "{audio_rate}",
    /// "{offset}".
    pub args: Vec<String>,
    /// The server and the key apart from each other. Without them they are taken from the address in `args`.
    pub server: String,
    pub key: String,
    /// Another server of the same platform.
    pub backup: String,
    /// The video stream of the feed it gets, and that one's size and bitrate.
    pub pid: u16,
    pub width: u32,
    pub height: u32,
    pub kbps: u32,
    /// Another number here starts a place again that had given up.
    pub again: u32,
    /// In an update: the place this run already has by that id, as it is.
    #[serde(skip_serializing)]
    pub keep: bool,
}
impl Out {
    fn target(&self) -> Option<rtmp::Target> {
        if !self.server.is_empty() {
            return rtmp::Target::new(&self.server, &self.key);
        }
        let [.., f, flv, url] = &self.args[..] else { return None };
        let (server, key) = url.rsplit_once('/')?;
        if f != "-f" || flv != "flv" { None } else { rtmp::Target::new(server, key) }
    }
    fn picture(&self) -> u16 {
        let named = || self.args.iter().find_map(|a| a.strip_prefix("1:v:")?.parse::<u16>().ok()).map(|n| hub::WIDE + n);
        if self.pid > 0 { self.pid } else { crate::tspeek::wanted_pid(&self.args).or_else(named).unwrap_or(hub::WIDE) }
    }
}
const MAX_OUTS: usize = 8;
fn valid_outs(v: &Value, had: &[Out]) -> Vec<Out> {
    let mut list: Vec<Out> = serde_json::from_value::<Vec<Out>>(v.clone()).unwrap_or_default();
    list.iter_mut().filter(|o| o.keep).for_each(|o| *o = had.iter().find(|h| h.id == o.id).cloned().unwrap_or_default());
    list.retain(|o| {
        !o.id.is_empty() && o.id.len() <= 40 && o.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && o.args.len() <= 400 && (o.args.iter().any(|a| a.contains("{video}")) || o.target().is_some())
    });
    let mut seen = Vec::new();
    list.retain(|o| if seen.contains(&o.id) { false } else { seen.push(o.id.clone()); true });
    list.truncate(MAX_OUTS);
    list
}
const CLEAR_PNG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0B, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x60, 0x00, 0x02, 0x00, 0x00, 0x05, 0x00, 0x01, 0x7A, 0x5E, 0xAB, 0x3F, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82];
/// Every place this run sends to now.
fn places(s: &Spec) -> Vec<Out> {
    let nowhere = s.send.is_empty() || s.send.windows(2).any(|w| w == ["null", "-"]);
    let main = (!nowhere).then(|| Out { id: MAIN.into(), args: s.send.clone(), ..Out::default() });
    main.into_iter().chain(s.outs.iter().cloned()).collect()
}
fn streams_out(s: &Spec) -> bool {
    !s.idle && !places(s).is_empty()
}
fn needs_awake(s: &Spec) -> bool {
    streams_out(s) || !s.record.is_empty()
}
/// The one place of a run that names it as `send`.
const MAIN: &str = "main send";
fn text_name(n: &str) -> bool {
    !n.is_empty() && n.len() <= 24 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn valid_record(a: &[String]) -> bool {
    a.len() <= 400 && a.iter().any(|x| x.contains("{video}")) && a.iter().any(|x| x.contains("{file}"))
}
fn strings(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
}

pub struct Ctl {
    stop: AtomicBool,
    spec: Mutex<Spec>,
    audio: Mutex<Heard<Audio>>,
    /// ("starting" | "live" | "recovering" | "reconnecting", why).
    state: Mutex<(String, String)>,
    restarts: AtomicU32,
    reconnects: AtomicU32,
    showing: Mutex<String>,
    levels: Mutex<Vec<(String, f32)>>,
    hub: Arc<hub::Hub>,
    /// Every platform with a connection of Glint's own.
    sites: Mutex<Vec<(String, Arc<site::Site>)>>,
    /// The player ended the stream: only then do the platforms hear that it is over.
    said_goodbye: AtomicBool,
    sounded: Mutex<Option<(Instant, bool)>>,
    /// Microphones and other inputs that are chosen but not connected.
    missing: Mutex<Vec<String>>,
    /// Programs (meter name, process) whose sound could not be captured on its own.
    unsplit: Mutex<Vec<(String, u32)>>,
    share: Mutex<rate::Share>,
    fps: AtomicU32,
    stands_in: AtomicBool,
    ways: Mutex<ways::Ways>,
    /// The recording as the plugin sees it: { state: "" | "starting" | "on" | "done" | "failed", file, started, note }.
    rec: Mutex<Value>,
    rec_marks: Mutex<(Option<f64>, Vec<f64>)>,
    /// Where the run's time is zero: by Glint's clock, and by Windows' in microseconds, which stamps the pictures.
    clock: (f64, i64),
    media_epoch: Mutex<f64>,
    encoding: Mutex<String>,
    next_sink: AtomicU64,
    /// Each of `outs` as the plugin sees it: id -> `site::Status`.
    outs: Mutex<Vec<(String, Value)>>,
    fatal: Mutex<Option<String>>,
    /// Why the picture ended for good, while a recording still wanted it.
    no_picture: Mutex<String>,
    text_dir: PathBuf,
    texts_written: Mutex<std::collections::BTreeMap<String, String>>,
    images_written: Mutex<std::collections::BTreeMap<String, String>>,
}

impl Ctl {
    fn new(spec: Spec) -> Ctl {
        let clock = (util::now_secs() - AUDIO_DELAY, unix_us() - (AUDIO_DELAY * 1e6) as i64);
        let ms = move || (util::now_secs() - clock.0) * 1000.0;
        Ctl {
            hub: Arc::new(hub::Hub::new(ms, move || (unix_us() - clock.1) as f64 / 1000.0 - ms())),
            sites: Mutex::new(Vec::new()),
            said_goodbye: AtomicBool::new(false),
            sounded: Mutex::new(None),
            missing: Mutex::new(Vec::new()),
            unsplit: Mutex::new(Vec::new()),
            share: Mutex::default(),
            fps: AtomicU32::new(0),
            stands_in: AtomicBool::new(false),
            ways: Mutex::new(ways::Ways::new(&spec.on_cpu)),
            stop: AtomicBool::new(false),
            audio: Mutex::new(Heard::new(spec.audio.clone())),
            spec: Mutex::new(spec),
            state: Mutex::new(("starting".into(), String::new())),
            restarts: AtomicU32::new(0),
            reconnects: AtomicU32::new(0),
            showing: Mutex::new(String::new()),
            levels: Mutex::new(Vec::new()),
            rec: Mutex::new(json!({ "state": "" })),
            rec_marks: Mutex::new((None, Vec::new())),
            clock,
            media_epoch: Mutex::new(0.0),
            encoding: Mutex::new(String::new()),
            next_sink: AtomicU64::new(1),
            outs: Mutex::new(Vec::new()),
            fatal: Mutex::new(None),
            no_picture: Mutex::new(String::new()),
            text_dir: std::env::temp_dir().join(format!("glint-live-{}-{}", std::process::id(), util::unix_ms())),
            texts_written: Mutex::new(std::collections::BTreeMap::new()),
            images_written: Mutex::new(std::collections::BTreeMap::new()),
        }
    }
    /// Write the plugin's text files, each whole at once (drawtext may read it at any moment).
    fn write_texts(&self, texts: &std::collections::BTreeMap<String, String>) {
        let _ = std::fs::create_dir_all(&self.text_dir);
        let mut written = self.texts_written.lock().unwrap();
        for (name, given) in texts.iter().filter(|(n, _)| text_name(n)) {
            if written.get(name) == Some(given) {
                continue;
            }
            let path = self.text_dir.join(format!("{name}.txt"));
            let tmp = self.text_dir.join(format!("{name}.tmp"));
            let text: String = given.chars().take(4000).collect();
            if std::fs::write(&tmp, text.as_bytes()).is_err() {
                continue;
            }
            // drawtext opens the file for a moment each frame: try again when that moment is now.
            let mut moved = false;
            for _ in 0..20 {
                if std::fs::rename(&tmp, &path).is_ok() {
                    moved = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(3));
            }
            if !moved {
                moved = std::fs::write(&path, text.as_bytes()).is_ok();
                let _ = std::fs::remove_file(&tmp);
            }
            if moved {
                written.insert(name.clone(), given.clone());
            } else {
                written.remove(name);
            }
        }
    }
    fn write_images(&self, images: &std::collections::BTreeMap<String, String>) {
        let _ = std::fs::create_dir_all(&self.text_dir);
        let mut written = self.images_written.lock().unwrap();
        for (name, data) in images.iter().filter(|(n, _)| text_name(n)) {
            if written.get(name) == Some(data) {
                continue;
            }
            let Ok(bytes) = crate::screenshot::b64_decode(data) else { continue };
            if bytes.len() > 8 << 20 || !bytes.starts_with(b"\x89PNG") {
                continue;
            }
            let path = self.text_dir.join(format!("{name}.png"));
            let tmp = self.text_dir.join(format!("{name}.pngtmp"));
            if std::fs::write(&tmp, &bytes).is_err() {
                continue;
            }
            let mut moved = false;
            for _ in 0..20 {
                if std::fs::rename(&tmp, &path).is_ok() {
                    moved = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(3));
            }
            if moved {
                written.insert(name.clone(), data.clone());
            } else {
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }
    /// Every "{textdir}/NAME.txt" the feeder reads exists (drawtext fails on a missing file).
    fn make_texts(&self, feed: &[String]) {
        let _ = std::fs::create_dir_all(&self.text_dir);
        for a in feed {
            let mut rest = a.as_str();
            while let Some(i) = rest.find("{textdir}/") {
                rest = &rest[i + 10..];
                let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
                if text_name(&name) && rest[name.len()..].starts_with(".txt") {
                    let path = self.text_dir.join(format!("{name}.txt"));
                    if !path.exists() {
                        let _ = std::fs::write(&path, b"");
                    }
                }
            }
            let mut rest = a.as_str();
            while let Some(i) = rest.find("{textpath}/") {
                rest = &rest[i + 11..];
                let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
                if text_name(&name) && rest[name.len()..].starts_with(".png") {
                    let path = self.text_dir.join(format!("{name}.png"));
                    if !path.exists() {
                        let _ = std::fs::write(&path, CLEAR_PNG);
                    }
                }
            }
        }
    }
    /// "{textdir}" as a drawtext option inside a filter graph: escaped once for the option and once
    /// for the graph, the way the plugin escapes a font's path.
    fn text_dir_arg(&self) -> String {
        let p = self.text_dir.to_string_lossy().replace('\\', "/");
        let opt: String = p.chars().flat_map(|c| if matches!(c, '\\' | '\'' | ':') { vec!['\\', c] } else { vec![c] }).collect();
        opt.chars().flat_map(|c| if matches!(c, '\\' | '\'' | '[' | ']' | ',' | ';') { vec!['\\', c] } else { vec![c] }).collect()
    }
    fn set_out(&self, id: &str, v: Value) {
        let mut outs = self.outs.lock().unwrap();
        if let Some(o) = outs.iter_mut().find(|(k, _)| k == id) {
            o.1 = v;
        } else {
            outs.push((id.to_string(), v));
        }
    }
    /// The run ends, for Glint's own reasons: it closes or starts again. The platforms take it for a drop and hold the
    /// stream for a while.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
    /// The player ends the stream.
    pub fn end(&self) {
        self.said_goodbye.store(true, Ordering::SeqCst);
        self.stop();
    }
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
    /// One of its threads panicked. A stream goes on without its recording, but nothing goes on without the others.
    fn broke(&self, core: &Core, thread: &str) {
        if thread == RECORDER {
            *self.rec.lock().unwrap_or_else(|e| e.into_inner()) = json!({ "state": "failed", "file": "", "ended": util::unix_ms(), "note": recend::BROKE });
            recend::by_itself(&core.settings());
            if self.streamed() {
                return;
            }
        }
        *self.fatal.lock().unwrap_or_else(|e| e.into_inner()) = Some(recend::BROKE.into());
        self.stop();
    }
    fn streamed(&self) -> bool {
        !self.spec.lock().unwrap_or_else(|e| e.into_inner()).idle
    }
    pub fn streams(&self) -> bool {
        !self.stopped() && !self.spec.lock().unwrap().idle
    }
    pub fn records(&self) -> bool {
        !self.stopped() && matches!(self.rec.lock().unwrap()["state"].as_str(), Some("starting" | "on"))
    }
    /// Whether a recording runs that has a track for this part.
    fn on_track(&self, key: &str) -> bool {
        if matches!(self.rec.lock().unwrap()["state"].as_str(), Some("done" | "failed")) {
            return false;
        }
        let s = self.spec.lock().unwrap();
        !s.record.is_empty() && s.record_tracks.iter().any(|t| track_names(t, key))
    }
    /// The recording's tracks that stay silent because their program could not be captured on its own.
    fn unsplit_titles(&self) -> Vec<String> {
        let keys = self.unsplit.lock().unwrap().clone();
        let s = self.spec.lock().unwrap();
        s.record_tracks.iter().filter(|t| keys.iter().any(|(k, _)| track_names(t, k))).map(|t| t.title.clone()).collect()
    }
    pub fn levels_json(&self) -> Value {
        Value::Object(self.levels.lock().unwrap().iter().map(|(k, v)| (k.clone(), json!((*v * 1000.0).round() / 1000.0))).collect())
    }
    pub fn json(&self) -> Value {
        let (state, note) = self.state.lock().unwrap().clone();
        let levels = self.levels_json();
        let idle = self.spec.lock().unwrap().idle;
        let on_cpu = Some(self.ways.lock().unwrap().fell()).filter(|e| !e.is_empty()).map_or("", crate::recorder::enc_label);
        let outs: serde_json::Map<String, Value> = self.outs.lock().unwrap().iter().filter(|(k, _)| k != MAIN).cloned().collect();
        json!({ "state": state, "note": note, "restarts": self.restarts.load(Ordering::Relaxed), "reconnects": self.reconnects.load(Ordering::Relaxed), "showing": *self.showing.lock().unwrap(), "levels": levels, "record": self.rec.lock().unwrap().clone(), "idle": idle, "outs": outs, "percent": self.share.lock().unwrap().lowest(), "stand_in": self.stands_in.load(Ordering::Relaxed), "on_cpu": on_cpu, "missing": *self.missing.lock().unwrap(), "unsplit": self.unsplit_titles(), "fps": self.fps.load(Ordering::Relaxed), "frames": self.hub.pictures() })
    }
    /// A plugin's change while live: `audio` takes effect at once, or from `at` on (the time of the key behind it, as
    /// the action told it), `source` and `feed` with a new feeder.
    pub fn update(self: &Arc<Self>, v: &Value) {
        if let Ok(a) = serde_json::from_value::<Audio>(v["audio"].clone()) {
            if v["audio"].is_object() {
                let now = util::now_secs();
                self.audio.lock().unwrap().change(v["at"].as_f64().map_or(now, |at| at.min(now)), a);
            }
        }
        let mut spec = self.spec.lock().unwrap();
        if v["session"].is_object() {
            spec.session = v["session"].clone();
        }
        if v["source"].is_object() {
            if let Ok(s) = serde_json::from_value::<Source>(v["source"].clone()) {
                spec.source = s;
            }
        }
        if let Some(feed) = v["feed"].as_array().filter(|a| !a.is_empty()) {
            spec.feed = feed.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
            spec.spare_feed = strings(&v["spare_feed"]);
            spec.spare_source = serde_json::from_value(v["spare_source"].clone()).unwrap_or_default();
            spec.on_cpu = serde_json::from_value(v["on_cpu"].clone()).unwrap_or_default();
        }
        if v["stand_in"].is_array() {
            spec.stand_in = strings(&v["stand_in"]);
        }
        if let Some(secs) = v["retry_secs"].as_u64() {
            spec.retry_secs = Some(secs);
        }
        if let Some(fixed) = v["fixed_rate"].as_bool() {
            spec.fixed_rate = fixed;
        }
        if let Some(on) = v["drop_sounds"].as_bool() {
            spec.drop_sounds = on;
        }
        let send = strings(&v["send"]);
        if !send.is_empty() && send.len() <= 400 && send.iter().any(|a| a.contains("{video}")) {
            spec.send = send;
            spec.idle = v["idle"].as_bool().unwrap_or(false);
        }
        if v["record"].is_array() {
            let r = strings(&v["record"]);
            spec.record = if valid_record(&r) { r } else { Vec::new() };
        }
        if let Some(f) = v["record_folder"].as_str() {
            spec.record_folder = f.into();
        }
        if let Some(e) = v["record_ext"].as_str() {
            spec.record_ext = record_ext(e).into();
        }
        if v["record_tracks"].is_array() {
            spec.record_tracks = valid_tracks(serde_json::from_value(v["record_tracks"].clone()).unwrap_or_default());
        }
        if v["outs"].is_array() {
            spec.outs = valid_outs(&v["outs"], &spec.outs);
            if let Some(idle) = v["idle"].as_bool() {
                spec.idle = idle;
            }
        }
        drop(spec);
        if v["marker"] == true {
            let mut m = self.rec_marks.lock().unwrap();
            if let Some(from) = m.0 {
                m.1.push((util::now_secs() - AUDIO_DELAY - from).max(0.0));
                let n = m.1.len();
                drop(m);
                let mut rec = self.rec.lock().unwrap();
                rec["markers"] = json!(n);
                let file = rec["file"].as_str().unwrap_or_default().to_string();
                drop(rec);
                let ctl = self.clone();
                crate::longrec::keep_markers(file.clone(), String::new(), move || {
                    let same = ctl.rec.lock().unwrap()["file"].as_str() == Some(file.as_str());
                    let marks = ctl.rec_marks.lock().unwrap();
                    (same && marks.0.is_some()).then(|| marks.1.clone())
                });
            }
        }
        if let Ok(texts) = serde_json::from_value::<std::collections::BTreeMap<String, String>>(v["texts"].clone()) {
            self.write_texts(&texts);
        }
        if let Ok(images) = serde_json::from_value::<std::collections::BTreeMap<String, String>>(v["images"].clone()) {
            self.write_images(&images);
        }
    }
    /// When the internet goes, every platform goes: one sound is enough.
    fn may_sound(&self, back: bool) -> bool {
        let mut last = self.sounded.lock().unwrap();
        let yes = last.is_none_or(|(at, was)| was != back || at.elapsed() > Duration::from_secs(10));
        if yes {
            *last = Some((Instant::now(), back));
        }
        yes
    }
    fn set_levels(&self, peaks: Vec<(String, f32)>) {
        let mut lv = self.levels.lock().unwrap();
        let old = std::mem::take(&mut *lv);
        for (k, p) in peaks {
            let was = old.iter().find(|(o, _)| *o == k).map(|(_, v)| *v).unwrap_or(0.0);
            lv.push((k, p.max(was - 0.02).clamp(0.0, 1.0)));
        }
    }
}

fn unix_us() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_micros() as i64)
}

/// The mix is made this long after the sound was heard, and later once a piece arrived later (`Mixer::read_to`).
const AUDIO_DELAY: f64 = 0.25;
/// The hub sends pictures without their sound after 0.7 s.
const MOST_DELAY: f64 = 0.6;
/// With noise suppression, which reads 20 ms ahead, this much of `AUDIO_DELAY` can be taken back.
const SOONEST_MS: f32 = 150.0;
/// What the monitor plays on a recorded output is heard there this much before it is mixed, so that it is recorded at
/// its own time: the mix's delay, the monitor's queue and the output's own.
const MONITOR_AHEAD: f64 = AUDIO_DELAY + 0.05;
const RING_SECS: f64 = 10.0;

static LAST_ENCODING: Mutex<String> = Mutex::new(String::new());

/// The thread that writes the recording.
const RECORDER: &str = "live-rec";

static RECORDING: AtomicBool = AtomicBool::new(false);
static KEY_STOP: Mutex<Option<Instant>> = Mutex::new(None);

pub fn recording() -> bool {
    RECORDING.load(Ordering::SeqCst)
}

pub fn stopped_by_key() {
    *KEY_STOP.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
}

struct Recording;

impl Recording {
    fn begins() -> Recording {
        RECORDING.store(true, Ordering::SeqCst);
        Recording
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        RECORDING.store(false, Ordering::SeqCst);
    }
}

fn play_recording_end(s: &crate::settings::Settings, went_wrong: bool) {
    let by_key = KEY_STOP.lock().unwrap_or_else(|e| e.into_inner()).take().is_some_and(|at| at.elapsed() < Duration::from_secs(10));
    if went_wrong {
        recend::by_itself(s);
    } else if by_key {
        crate::sound::play_for(s, crate::sound::Which::RecStop);
    }
}

pub fn last_encoding() -> String {
    LAST_ENCODING.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub fn start(core: &Arc<Core>, plugin: &str, name: &str, spec: Value, quiet: bool) -> Result<Arc<Proc>, String> {
    let spec: Spec = serde_json::from_value(spec).map_err(|e| format!("The plugin's stream is not valid: {e}"))?;
    if spec.feed.is_empty() || spec.send.len() > 400 || spec.feed.len() > 400 {
        return Err("The plugin gave no command to run".into());
    }
    if !spec.send.is_empty() && !spec.send.iter().any(|a| a.contains("{video}")) {
        return Err("The plugin's stream is not valid".into());
    }
    let ffmpeg = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found. Install ffmpeg or set its path in Settings.")?;
    let mut spec = spec;
    if !valid_record(&spec.record) {
        spec.record.clear();
    }
    spec.record_ext = record_ext(&spec.record_ext).into();
    spec.record_tracks = valid_tracks(std::mem::take(&mut spec.record_tracks));
    spec.outs = valid_outs(&serde_json::to_value(&spec.outs).unwrap_or_default(), &[]);
    let texts = std::mem::take(&mut spec.texts);
    let images = std::mem::take(&mut spec.images);
    let pause_clips = spec.pause_clips;
    let ctl = Arc::new(Ctl::new(spec));
    ctl.write_texts(&texts);
    ctl.write_images(&images);
    let p = crate::plugins::proc_new(plugin, name, Some(ctl.clone()))?;
    util::log(&format!("plugins: {plugin} started its stream {name}"));
    if pause_clips {
        core.pause_clips_for(&crate::plugins::proc_key(plugin, name));
    }
    let (core2, p2) = (core.clone(), p.clone());
    let noted = crate::longrec::writing();
    let spawned = std::thread::Builder::new()
        .name("live".into())
        .spawn(move || {
            let _working = crate::update::working();
            let mixer = Mixer::start(&core2, &ctl);
            let done = Arc::new(AtomicBool::new(false));
            let beside = |name: &'static str, f: fn(&Arc<Core>, &Arc<Proc>, &Arc<Ctl>, &Path, &Arc<Mixer>, &Arc<AtomicBool>)| {
                let (core, p, ctl, ffmpeg, mixer, done) = (core2.clone(), p2.clone(), ctl.clone(), ffmpeg.clone(), mixer.clone(), done.clone());
                std::thread::Builder::new().name(name.into()).spawn(move || {
                    if recend::guarded(|| f(&core, &p, &ctl, &ffmpeg, &mixer, &done)).is_err() {
                        ctl.broke(&core, name);
                    }
                }).ok()
            };
            let threads = [beside(RECORDER, recorder), beside("live-outs", outputs), beside("live-sound", sounds)];
            let why = recend::guarded(|| pictures(&core2, &p2, &ctl, &ffmpeg)).unwrap_or_else(Some);
            *ctl.no_picture.lock().unwrap() = why.clone().unwrap_or_default();
            let why = why.or_else(|| ctl.fatal.lock().unwrap().take());
            if why.is_some() || ctl.said_goodbye.load(Ordering::SeqCst) {
                crate::comeback::over();
            } else if crate::comeback::closed() {
                ctl.said_goodbye.store(true, Ordering::SeqCst);
            }
            done.store(true, Ordering::SeqCst);
            for t in threads.into_iter().flatten() {
                let _ = t.join();
            }
            // Before that Glint must not quit: the watcher would start it again, and the platforms would not hear the end.
            drop(noted);
            mixer.stop.store(true, Ordering::SeqCst);
            let _ = std::fs::remove_dir_all(&ctl.text_dir);
            // A run that only records has told it already (`recorder`).
            let told = !ctl.streamed() && ctl.rec.lock().unwrap_or_else(|e| e.into_inner())["state"] == "failed";
            if why.is_some() && !quiet && !told && ctl.may_sound(false) {
                recend::by_itself(&core2.settings());
            }
            crate::plugins::proc_ended(&core2, &p2, quiet, why);
        });
    if let Err(e) = spawned {
        let why = format!("Could not start the stream: {e}");
        crate::plugins::proc_ended(core, &p, quiet, Some(why.clone()));
        return Err(why);
    }
    core.emit("plugin-proc", p.json());
    Ok(p)
}

/// The picture's part of the run, on this thread until it ends.
fn pictures(core: &Arc<Core>, p: &Arc<Proc>, ctl: &Arc<Ctl>, ffmpeg: &Path) -> Option<String> {
    let desk = Desk { core, p, ctl, ffmpeg, refused: Arc::default(), awake: AtomicBool::new(false), counted: Mutex::new((Instant::now(), 0)), taken: Arc::default(), probed: Mutex::default(), captures: Mutex::default(), careful: AtomicBool::new(false), said: Arc::default() };
    *CARDS.lock().unwrap_or_else(|e| e.into_inner()) = None;
    desk.keep_in_mind();
    let end = feeder::run(&desk, &ctl.hub);
    crate::ffrun::keep_awake(false, false);
    match end {
        feeder::End::Stopped => None,
        feeder::End::CannotCapture(why) if why.is_empty() => Some("The screen could not be captured".into()),
        feeder::End::CannotCapture(why) => Some(format!("The screen could not be captured: {why}")),
    }
}

struct Desk<'a> {
    core: &'a Arc<Core>,
    p: &'a Arc<Proc>,
    ctl: &'a Arc<Ctl>,
    ffmpeg: &'a Path,
    /// Game windows that could not be captured.
    refused: Arc<Mutex<Vec<u64>>>,
    awake: AtomicBool,
    /// The pictures at the last count, for the frame rate.
    counted: Mutex<(Instant, u64)>,
    /// When each running ffmpeg's first picture was taken, in seconds of the run, by its process id.
    taken: Arc<Mutex<std::collections::HashMap<u32, f64>>>,
    probed: Mutex<std::collections::HashMap<String, String>>,
    /// The commands that capture the windows of scenes, by the names `steady::source` gave them.
    captures: Mutex<std::collections::BTreeMap<String, (u64, crate::steady::Shape, Vec<String>)>>,
    /// The way past the memory failed on this PC: not for the rest of the run.
    careful: AtomicBool,
    /// The last lines of each running ffmpeg by its process id, and whether it has said its last.
    said: Arc<Mutex<std::collections::HashMap<u32, (Vec<String>, bool)>>>,
}

impl Desk<'_> {
    /// A crash must find the stream noted down, and one that ended must not be.
    fn keep_in_mind(&self) {
        let (streams, session, keys) = {
            let s = self.ctl.spec.lock().unwrap();
            (!s.idle && !s.outs.is_empty(), s.session.clone(), s.outs.iter().map(|o| o.target().map_or_else(|| o.key.clone(), |t| t.key)).collect::<Vec<_>>())
        };
        if streams {
            crate::comeback::note(&self.p.plugin, &session, &keys);
            crate::comeback::beat();
        } else if session.is_object() {
            crate::comeback::over();
        }
    }

    /// ffprobe's words about a video of the scene, asked once.
    fn probed(&self, file: &str) -> String {
        let mut known = self.probed.lock().unwrap();
        if let Some(said) = known.get(file) {
            return said.clone();
        }
        let ask = |exe: PathBuf| util::hidden_cmd(&exe).args(crate::onair::media::PROBE_ALPHA).arg(file).stdin(Stdio::null()).stderr(Stdio::null()).output().ok();
        let said = crate::library::ffprobe_for(self.ffmpeg).and_then(ask).map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        known.insert(file.to_string(), said.clone());
        said
    }

    /// The feeder's arguments, what they show and where from. `cpu`: with every encoder on the processor.
    fn args(&self, share: rate::Share, stand_in: bool, cpu: bool) -> (Vec<String>, What, Source, Vec<String>) {
        let careful = self.careful.load(Ordering::SeqCst);
        let (feed, source, other, swaps) = {
            let s = self.ctl.spec.lock().unwrap();
            let spare = careful && !s.spare_feed.is_empty();
            (if spare { &s.spare_feed } else { &s.feed }.clone(), if spare { &s.spare_source } else { &s.source }.clone(), s.stand_in.clone(), s.on_cpu.clone())
        };
        let mut source = Source { light: self.core.settings().capture_light, ..source };
        let what = if stand_in { What::Card } else { resolve(self.core, &source, &self.refused.lock().unwrap(), self.ffmpeg) };
        let what = match what {
            // A game gives pictures all the time, so one without a scene stays on the graphics card.
            What::Window(h) if (source.raw || source.kind != "game" || careful) && !crate::recorder::gfx_repeats(self.ffmpeg) => What::Steady(h),
            other => other,
        };
        let feed = {
            let ways = self.ctl.ways.lock().unwrap();
            source.memory = ways.through_memory(&source.encoder) || on_other_card(&source.encoder, &what);
            let on_cpu = |e: &str| cpu || ways.on_cpu(e);
            if on_cpu(&source.encoder) {
                source.encoder = "x264".into();
            }
            ways::swap(feed, &swaps, on_cpu)
        };
        let feed = if stand_in && !other.is_empty() { other } else { crate::onair::media::with_see_through(feed, |file| self.probed(file)) };
        self.ctl.make_texts(&feed);
        let args = feed_args(&feed, &what, &source, self.ctl.clock.1, self.ffmpeg);
        if let (What::Steady(h), Some(name)) = (&what, crate::steady::named(&args)) {
            self.captures.lock().unwrap().insert(name.into(), (*h, shape(&source), live_args(self.ffmpeg, crate::steady::capture(&steady_chain(*h, &source, self.ffmpeg)))));
        }
        let (dir, dir_arg) = (self.ctl.text_dir.to_string_lossy(), self.ctl.text_dir_arg());
        let args = args.into_iter().map(|a| rate::fill(&a, share).replace("{textpath}", &dir).replace("{textdir}", &dir_arg)).collect();
        (live_args(self.ffmpeg, args), what, source, cameras(&feed))
    }

    /// Whether the capture gives a picture when the graphics card's encoder has no part in it. A window that has a
    /// program of its own is not asked.
    fn picture_alone(&self) -> Option<bool> {
        let (args, ..) = self.args(rate::Share::default(), false, true);
        if crate::steady::named(&args).is_some() {
            return None;
        }
        let args = one_picture(&args)?;
        let out = crate::deps::run_out(self.ffmpeg, &args.iter().map(String::as_str).collect::<Vec<_>>(), 6);
        Some(out.is_some_and(|out| out.lines().any(|l| !l.starts_with('#') && l.contains(','))))
    }

    /// Takes another way to encode when the encoder is why this ffmpeg ended.
    fn blame(&self, plan: &feeder::Plan, pid: u32, fails: usize) -> bool {
        let said = |pid: &u32| self.said.lock().unwrap().get(pid).cloned();
        let until = Instant::now() + Duration::from_millis(300);
        while said(&pid).is_some_and(|(_, over)| !over) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        let lines = said(&pid).unwrap_or_default().0;
        let locked = win::screen_taken();
        let capture_alone = if fails >= 3 && !locked && ways::unclear(&plan.args, &lines) { self.picture_alone() } else { None };
        let in_memory = crate::steady::named(&plan.args).is_some() || plan.args.iter().any(|a| a.contains("hwdownload"));
        let swaps = self.ctl.spec.lock().unwrap().on_cpu.clone();
        let step = self.ctl.ways.lock().unwrap().failed(&ways::Failed { args: &plan.args, lines: &lines, in_memory, fails, capture_alone, locked }, &swaps);
        let Some((encoder, step)) = step else { return false };
        let now = if step == crate::encerr::Step::Cpu { "x264 on the processor takes its place, and the card is tested again later" } else { "it gets its pictures through the memory now" };
        util::log(&format!("plugins: {}'s stream: the {encoder} encoder failed ({}); {now}", self.p.plugin, crate::encerr::telling(&lines)));
        true
    }

    /// The processor does the graphics card's work: tests now and then whether the card can again.
    fn try_card(&self) {
        let on_cpu = self.ctl.spec.lock().unwrap().on_cpu.clone();
        let Some(encoder) = self.ctl.ways.lock().unwrap().due(Instant::now(), |e| on_cpu.iter().any(|s| s.encoder == e)) else { return };
        let tests: Vec<Vec<String>> = on_cpu.iter().filter(|s| s.encoder == encoder).map(ways::test).collect();
        let (ctl, ffmpeg) = (self.ctl.clone(), self.ffmpeg.to_path_buf());
        std::thread::spawn(move || {
            let failed = tests.iter().find_map(|t| crate::recorder::ffmpeg_try(&ffmpeg, &t.iter().map(String::as_str).collect::<Vec<_>>()).err());
            util::log(&format!("live: the {encoder} encoder {}", failed.as_ref().map_or("works again and takes over".into(), |e| format!("still does not work: {e}"))));
            ctl.ways.lock().unwrap().tested(&encoder, failed.is_none());
        });
    }

    /// Neither the PC nor its screens may fall asleep under a stream or a recording.
    fn stay_awake(&self) {
        let want = needs_awake(&self.ctl.spec.lock().unwrap());
        if self.awake.swap(want, Ordering::SeqCst) != want {
            crate::ffrun::keep_awake(want, want);
        }
    }
}

use feeder::Director;
impl Director for Desk<'_> {
    fn going(&self) -> bool {
        !self.ctl.stopped()
    }

    fn streaming(&self) -> bool {
        streams_out(&self.ctl.spec.lock().unwrap())
    }

    fn plan(&self, share: rate::Share, stand_in: bool) -> feeder::Plan {
        let (args, what, source, owns) = self.args(share, stand_in, false);
        feeder::Plan {
            args,
            shows: what.name().into(),
            guarded: matches!(what, What::Screen { .. }) || (source.kind == "game" && matches!(what, What::Monitor(_))),
            owns,
            can_be_silent: matches!(what, What::Window(_)) && !crate::recorder::gfx_repeats(self.ffmpeg),
        }
    }

    fn spawn(&self, args: &[String]) -> std::io::Result<Child> {
        crate::pvrun::make_room_for(args);
        let window = crate::steady::named(args).and_then(|name| self.captures.lock().unwrap().get(name).cloned());
        let stdin = if window.is_some() { Stdio::piped() } else { Stdio::null() };
        // As the clip recorder's. One that works on the processor would take the time from the game.
        let cheap = !args.iter().any(|a| a.contains("hwdownload") || a.contains("libx26") || a.contains("scale=")) && window.is_none();
        let mut c = if cheap { util::hidden_cmd_prio(self.ffmpeg) } else { util::hidden_cmd(self.ffmpeg) }.args(args).stdin(stdin).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        util::track_child(&c);
        if let Some((hwnd, shape, window)) = window {
            let (ffmpeg, p) = (self.ffmpeg.to_path_buf(), self.p.clone());
            let capture = move || {
                let mut w = crate::steady::piped(util::hidden_cmd(&ffmpeg).args(&window))?;
                util::track_child(&w);
                if let Some(err) = w.stderr.take() {
                    let p = p.clone();
                    std::thread::spawn(move || crate::plugins::read_lines(err, None, |line| crate::plugins::keep_line(&p.log, line, 40)));
                }
                Ok(w)
            };
            let (refused, game) = (self.refused.clone(), self.ctl.spec.lock().unwrap().source.kind == "game");
            let nothing = move || {
                util::log(&format!("live: window {hwnd:#x} gives no picture{}", if game { "; the game is shown another way" } else { "; it is black until it does" }));
                if game {
                    refused.lock().unwrap().push(hwnd);
                }
            };
            crate::steady::feed(shape, capture, nothing, &mut c)?;
        }
        if let Some(err) = c.stderr.take() {
            let (p, taken, said, pid) = (self.p.clone(), self.taken.clone(), self.said.clone(), c.id());
            said.lock().unwrap().insert(pid, Default::default());
            std::thread::spawn(move || {
                crate::plugins::read_lines(err, None, |line| match crate::onair::media::first_taken(&line) {
                    Some(secs) => {
                        let mut all = taken.lock().unwrap();
                        let first = all.entry(pid).or_insert(secs);
                        *first = first.min(secs);
                    }
                    None => {
                        if let Some((lines, _)) = said.lock().unwrap().get_mut(&pid) {
                            lines.push(line.clone());
                            let over = lines.len().saturating_sub(30);
                            lines.drain(..over);
                        }
                        crate::plugins::keep_line(&p.log, line, 40);
                    }
                });
                if let Some((_, over)) = said.lock().unwrap().get_mut(&pid) {
                    *over = true;
                }
                taken.lock().unwrap().remove(&pid);
            });
        }
        Ok(c)
    }

    fn loads(&self) -> Option<Vec<rate::Taker>> {
        self.stay_awake();
        self.keep_in_mind();
        self.try_card();
        let mut counted = self.counted.lock().unwrap();
        let (past, n) = (counted.0.elapsed().as_secs_f64(), self.ctl.hub.pictures());
        if past >= 2.0 {
            self.ctl.fps.store(((n - counted.1) as f64 / past).round() as u32, Ordering::Relaxed);
            *counted = (Instant::now(), n);
        }
        drop(counted);
        let s = self.ctl.spec.lock().unwrap();
        if s.fixed_rate || s.idle {
            return None;
        }
        let asked = [hub::WIDE, hub::TALL].map(|pid| (pid, rate::asked(&s.feed, pid)));
        drop(s);
        let sites = self.ctl.sites.lock().unwrap();
        let taker = |s: &site::Site| Some(rate::Taker { pid: s.pid, kbps: asked.iter().find(|a| a.0 == s.pid)?.1?, load: *s.load.lock().unwrap() });
        Some(sites.iter().filter_map(|(_, s)| taker(s)).collect())
    }

    fn shown(&self, plan: &feeder::Plan, pid: u32, share: rate::Share, stand_in: bool) {
        let ctl = self.ctl;
        self.p.pid.store(pid, Ordering::SeqCst);
        self.said.lock().unwrap().retain(|p, _| *p == pid);
        ctl.ways.lock().unwrap().worked(&plan.args);
        let taken = self.taken.lock().unwrap().get(&pid).map(|secs| secs - ctl.hub.drifted() / 1000.0);
        *ctl.media_epoch.lock().unwrap() = ctl.clock.0 + taken.unwrap_or_else(|| ctl.hub.feed_from() / 1000.0);
        ctl.stands_in.store(stand_in, Ordering::Relaxed);
        let was = std::mem::replace(&mut *ctl.share.lock().unwrap(), share);
        let before = std::mem::replace(&mut *ctl.showing.lock().unwrap(), plan.shows.clone());
        let encoding = crate::runlog::encoders(&plan.args);
        if std::mem::replace(&mut *ctl.encoding.lock().unwrap(), encoding.clone()) != encoding || before != plan.shows || was != share {
            let s = ctl.spec.lock().unwrap().source.clone();
            let less: String = [(share.wide, ""), (share.tall, "vertical picture's ")].iter().filter(|p| p.0 < 100).map(|(p, whose)| format!(", {p} % of the {whose}bitrate")).collect();
            util::log(&format!("plugins: {}'s stream: {encoding}, {}x{} at {} fps, showing the {}{less}{}", self.p.plugin, s.width, s.height, s.fps, plan.shows, if stand_in { ", because the real picture fails" } else { "" }));
            *LAST_ENCODING.lock().unwrap_or_else(|e| e.into_inner()) = encoding;
        }
        let why = if stand_in { ctl.state.lock().unwrap().1.clone() } else { String::new() };
        set_state(self.core, self.p, ctl, if stand_in { "recovering" } else { "live" }, &why);
        self.stay_awake();
    }

    fn failed(&self, plan: &feeder::Plan, pid: u32, fails: usize, ran: Duration, streaming: bool) -> bool {
        let why = self.why();
        *MONITOR.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *CARDS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.ctl.restarts.fetch_add(1, Ordering::Relaxed);
        let (source, spare) = {
            let s = self.ctl.spec.lock().unwrap();
            (s.source.clone(), !s.spare_feed.is_empty())
        };
        // A game that stands still from the start gives one picture, which the encoder keeps back.
        let quick = !self.careful.load(Ordering::SeqCst) && if plan.can_be_silent { true } else { spare && fails >= 2 };
        let other_way = self.blame(plan, pid, fails);
        if !other_way && quick {
            util::log(&format!("plugins: {}'s stream: the picture failed; from now on it goes the slower, sure way", self.p.plugin));
            self.careful.store(true, Ordering::SeqCst);
        } else if !other_way && fails >= 2 && source.kind == "game" {
            let mut refused = self.refused.lock().unwrap();
            if let What::Window(h) = resolve(self.core, &source, &refused, self.ffmpeg) {
                refused.push(h);
            }
        }
        if fails <= 10 || fails % 20 == 0 {
            util::log(&format!("plugins: {}'s stream: the picture of the {} ended after {:.1} s ({}, {}); starting it again (try {fails}){}", self.p.plugin, plan.shows, ran.as_secs_f64(), self.ctl.encoding.lock().unwrap(), if why.is_empty() { "no reason given" } else { &why }, if streaming { ", the stream stays up" } else { "" }));
        }
        set_state(self.core, self.p, self.ctl, "recovering", &why);
        other_way
    }

    fn why(&self) -> String {
        last_word(&self.p.log)
    }
}

/// The feeder's arguments up to its encoder, for one picture that is only looked at.
fn one_picture(args: &[String]) -> Option<Vec<String>> {
    let mut args = feeder::with_fade(args, None);
    // A see-through video has a `-c:v` too, before its file.
    let graph = args.iter().position(|a| a == "-filter_complex")?;
    let out = graph + args[graph..].iter().position(|a| a.starts_with("-c:v"))?;
    args.truncate(out);
    args.extend(["-frames:v", "1", "-f", "framecrc", "pipe:1"].map(String::from));
    Some(args)
}

/// The cameras a feed opens: another program, a second feed too, may be refused while one has them.
fn cameras(feed: &[String]) -> Vec<String> {
    feed.iter().filter(|a| a.starts_with("video=")).cloned().collect()
}

static IDLE_MIXER: Mutex<Option<(Arc<Ctl>, Instant)>> = Mutex::new(None);
const IDLE_MIXER_FOR: Duration = Duration::from_millis(1500);

/// The mixer's meters while nothing runs, with the devices, volumes and filters a run would have. The devices are
/// opened by the first call and closed when no other comes. As on a stream, no other microphone stands in for one that
/// is not there.
pub fn idle_levels(core: &Arc<Core>, audio: Audio) -> Value {
    let mut idle = IDLE_MIXER.lock().unwrap();
    if let Some((ctl, asked)) = idle.as_mut() {
        *asked = Instant::now();
        *ctl.audio.lock().unwrap() = Heard::new(audio);
        return ctl.levels_json();
    }
    let ctl = Arc::new(Ctl::new(Spec::default()));
    *ctl.audio.lock().unwrap() = Heard::new(audio);
    let (core2, ctl2) = (core.clone(), ctl.clone());
    if std::thread::Builder::new().name("mixer-meters".into()).spawn(move || meter_idle(&core2, &ctl2)).is_ok() {
        *idle = Some((ctl, Instant::now()));
    }
    json!({})
}

fn meter_idle(core: &Arc<Core>, ctl: &Arc<Ctl>) {
    let mixer = Mixer::listen(core, ctl);
    let mut st = FxStates::new();
    let mut from = util::now_secs() - AUDIO_DELAY;
    loop {
        std::thread::sleep(Duration::from_millis(20));
        let to = util::now_secs() - AUDIO_DELAY;
        from = from.max(to - 1.0);
        let frames = (sample(to) - sample(from)).max(0) as usize;
        if frames > 0 {
            let a = ctl.audio.lock().unwrap().clone();
            ctl.set_levels(mixer.mix(&a, from, to, frames, &mut st).1);
            from = to;
        }
        let mut idle = IDLE_MIXER.lock().unwrap();
        if idle.as_ref().is_none_or(|(_, asked)| asked.elapsed() > IDLE_MIXER_FOR) {
            *idle = None;
            break;
        }
    }
    mixer.stop.store(true, Ordering::SeqCst);
}

/// Mixes the sound all the time, for the meters, and encodes it once for all platforms.
fn sounds(_: &Arc<Core>, _: &Arc<Proc>, ctl: &Arc<Ctl>, ffmpeg: &Path, mixer: &Arc<Mixer>, done: &Arc<AtomicBool>) {
    let mut from = whole(ctl.clock.0);
    let mut st = FxStates::new();
    let mut limiter = Limiter::new(FULL);
    let mut encoder: Option<sound::Encoder> = None;
    let mut not_before = Instant::now();
    while !done.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(20));
        let to = mixer.read_to(util::now_secs());
        let goes_on = awake(from, to);
        if goes_on != from {
            (from, encoder) = (goes_on, None);
        }
        let frames = (sample(to) - sample(from)).max(0) as usize;
        if frames == 0 {
            continue;
        }
        let a = ctl.audio.lock().unwrap().clone();
        let (mut mixed, peaks) = mixer.mix(&a, from, to, frames, &mut st);
        limiter.run(&mut mixed);
        ctl.set_levels(peaks);
        if ctl.sites.lock().unwrap().is_empty() {
            encoder = None;
        } else if encoder.is_none() && Instant::now() >= not_before {
            not_before = Instant::now() + Duration::from_secs(1);
            let child = util::hidden_cmd_prio(ffmpeg).args(sound::args(rate::SOUND_KBPS)).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
            let since = (sample(from) - sample(ctl.clock.0)) as f64 * 1000.0 / RATE as f64;
            encoder = child.and_then(|c| {
                util::track_child(&c);
                sound::Encoder::new(c, ctl.hub.clone(), since)
            }).map_err(|e| util::log(&format!("live audio: the sound could not be encoded: {e}"))).ok();
        }
        if encoder.as_mut().is_some_and(|e| !e.write(&pcm(&mixed))) {
            encoder = None;
        }
        from = to;
    }
}

/// Where the sound goes on from: the time that the PC slept, or stood still, has none.
fn awake(from: f64, to: f64) -> f64 {
    if to - from > 1.0 { whole(to - 0.02) } else { from }
}

fn sample(t: f64) -> i64 {
    (t * RATE as f64).round() as i64
}
/// Full scale of the mix, whose samples are as loud as 16-bit ones.
const FULL: f32 = 32767.0;
fn pcm(mixed: &[f32]) -> Vec<u8> {
    mixed.iter().flat_map(|s| (s.clamp(-32768.0, 32767.0) as i16).to_le_bytes()).collect()
}

fn set_state(core: &Core, p: &Proc, ctl: &Ctl, state: &str, note: &str) {
    {
        let mut s = ctl.state.lock().unwrap();
        if s.0 == state && s.1 == note {
            return;
        }
        *s = (state.into(), note.into());
    }
    core.emit("plugin-proc", p.json());
}

fn end_child(c: &mut Child) {
    let _ = c.kill();
    let _ = c.wait();
}

fn last_word(log: &Mutex<VecDeque<String>>) -> String {
    log.lock().unwrap().iter().rev().find(|l| !l.starts_with("frame=") && !l.starts_with("size=")).cloned().unwrap_or_default()
}

/// A sender's or recorder's argument with Glint's parts filled in: where the video comes from, the
/// sound's rate, and where its sound starts on the run's clock ("-itsoffset {offset}" puts it there,
/// "-output_ts_offset -{offset}" brings the file or stream back to 0).
fn fill(a: &str, port: u16, offset: f64) -> String {
    a.replace("{video}", &format!("tcp://127.0.0.1:{port}")).replace("{audio_rate}", &RATE.to_string()).replace("{offset}", &format!("{:.3}", offset.max(0.0)))
}

fn own_sink(ctl: &Ctl) -> std::io::Result<(u64, TcpStream)> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let reads = TcpStream::connect(listener.local_addr()?)?;
    let (gets, _) = listener.accept()?;
    gets.set_nodelay(true)?;
    gets.set_write_timeout(Some(Duration::from_secs(2)))?;
    reads.set_read_timeout(Some(Duration::from_millis(100)))?;
    let id = ctl.next_sink.fetch_add(1, Ordering::SeqCst);
    ctl.hub.join_raw(id, gets);
    Ok((id, reads))
}

fn first_picture(from: &mut TcpStream, pid: Option<u16>, going: &impl Fn() -> bool) -> Option<(Vec<u8>, f64)> {
    let mut head = Vec::new();
    let mut buf = vec![0u8; 64 * 1024];
    while going() {
        match from.read(&mut buf) {
            Ok(0) => return None,
            Ok(n) => {
                head.extend_from_slice(&buf[..n]);
                if let Some(at) = crate::tspeek::first_picture(&head, pid) {
                    return Some((head, at));
                }
            }
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(_) => return None,
        }
    }
    None
}

fn recording_starts_at(picture: f64, now: f64) -> f64 {
    let sound_is_still_there = (now - RING_SECS..=now + 1.0).contains(&picture);
    (if sound_is_still_there { (picture * 1000.0).floor() / 1000.0 } else { now }).max(0.0)
}

const MOST_KEPT: usize = 128 << 20;

struct Kept {
    blocks: Receiver<Vec<u8>>,
    bytes: Arc<AtomicUsize>,
}

fn keep_reading(head: Vec<u8>, mut from: TcpStream) -> Kept {
    let _ = from.set_read_timeout(None);
    let (send, blocks) = std::sync::mpsc::channel();
    let bytes = Arc::new(AtomicUsize::new(head.len()));
    let kept = bytes.clone();
    std::thread::spawn(move || {
        let mut next = head;
        while send.send(next).is_ok() {
            while kept.load(Ordering::SeqCst) > MOST_KEPT && Arc::strong_count(&kept) > 1 {
                std::thread::sleep(Duration::from_millis(5));
            }
            next = vec![0u8; 64 * 1024];
            match from.read(&mut next) {
                Ok(n) if n > 0 => next.truncate(n),
                _ => break,
            }
            kept.fetch_add(next.len(), Ordering::SeqCst);
        }
    });
    Kept { blocks, bytes }
}

fn pass_on(kept: Kept, mut to: TcpStream) {
    for block in &kept.blocks {
        if to.write_all(&block).is_err() {
            return;
        }
        kept.bytes.fetch_sub(block.len(), Ordering::SeqCst);
    }
}

fn recorder(core: &Arc<Core>, p: &Arc<Proc>, ctl: &Arc<Ctl>, ffmpeg: &Path, mixer: &Arc<Mixer>, done: &Arc<AtomicBool>) {
    let _writing = crate::longrec::writing();
    let ended = || done.load(Ordering::SeqCst) || ctl.stopped();
    let lost = || if done.load(Ordering::SeqCst) && !ctl.stopped() { ctl.no_picture.lock().unwrap().clone() } else { String::new() };
    let mut failed: Vec<String> = Vec::new();
    while !ended() {
        let (want, folder, ext, tracks) = {
            let s = ctl.spec.lock().unwrap();
            (s.record.clone(), s.record_folder.clone(), record_ext(&s.record_ext), s.record_tracks.clone())
        };
        if !want.is_empty() && want == failed && ctl.spec.lock().unwrap().idle {
            *ctl.fatal.lock().unwrap() = ctl.rec.lock().unwrap()["note"].as_str().map(str::to_string);
            ctl.stop();
            break;
        }
        if want.is_empty() || want == failed {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        }
        failed.clear();
        let set = |v: Value| {
            *ctl.rec.lock().unwrap() = v;
            core.emit("plugin-proc", p.json());
        };
        let cannot_begin = |note: String| {
            set(json!({ "state": "failed", "file": "", "ended": util::unix_ms(), "note": note }));
            recend::by_itself(&core.settings());
        };
        let folder = util::sanitize_filename(if folder.trim().is_empty() { "Stream recordings" } else { folder.trim() });
        let dir = PathBuf::from(&core.settings().clips_dir).join(&folder);
        if let Err(e) = std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the folder {}: {e}", dir.display())).and_then(|_| recend::room_in(&dir)) {
            cannot_begin(e);
            failed = want;
            continue;
        }
        let file = util::unique_path(&dir, &format!("Recording {}", chrono::Local::now().format("%Y-%m-%d %H-%M-%S")), ext);
        let file_s = file.to_string_lossy().into_owned();
        let opened = TcpListener::bind("127.0.0.1:0").and_then(|l| own_sink(ctl).map(|own| (l, own)));
        let (listener, (next_id, mut reads)) = match opened {
            Ok(v) => v,
            Err(e) => {
                cannot_begin(format!("Glint could not open a local port for the recording: {e}"));
                failed = want;
                continue;
            }
        };
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let _ = listener.set_nonblocking(true);
        set(json!({ "state": "starting", "file": file_s, "started": util::unix_ms() }));
        let _recording = Recording::begins();
        let run_base = ctl.clock.0;
        let going = || !ended() && ctl.spec.lock().unwrap().record == want;
        let Some((head, picture_at)) = first_picture(&mut reads, crate::tspeek::wanted_pid(&want), &going) else {
            ctl.hub.leave_raw(next_id);
            let why = lost();
            if !why.is_empty() {
                cannot_begin(why);
            } else if !going() {
                set(json!({ "state": "done", "file": "", "started": 0, "ended": util::unix_ms(), "markers": 0 }));
            }
            continue;
        };
        let mut pictures = Some(keep_reading(head, reads));
        let offset = recording_starts_at(picture_at, util::now_secs() - AUDIO_DELAY - run_base);
        let from = run_base + offset;
        let own = own_keys(&ctl.audio.lock().unwrap());
        let missed = mixer.rest.lost.so_far();
        let channels = (tracks.len().max(1) * 2).to_string();
        let args = live_args(ffmpeg, want.iter().map(|a| fill(a, port, offset).replace("{file}", &file_s).replace("{audio_channels}", &channels)).collect());
        let mut child = match util::hidden_cmd(ffmpeg).args(&args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn() {
            Ok(c) => c,
            Err(e) => {
                ctl.hub.leave_raw(next_id);
                cannot_begin(format!("Could not start ffmpeg: {e}"));
                failed = want;
                continue;
            }
        };
        util::track_child(&child);
        util::log(&format!("plugins: {}'s stream: recording to {file_s}; {}", p.plugin, ctl.encoding.lock().unwrap()));
        let started = util::unix_ms().saturating_sub(((util::now_secs() - from).max(0.0) * 1000.0) as u64);
        set(json!({ "state": "starting", "file": file_s, "started": started }));
        let said: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
        if let Some(err) = child.stderr.take() {
            let said = said.clone();
            std::thread::spawn(move || crate::plugins::read_log(err, &said, &[], 12));
        }
        let alive = Arc::new(AtomicBool::new(true));
        let sound = child.stdin.take().map(|stdin| {
            let (mixer, ctl, alive, tracks) = (mixer.clone(), ctl.clone(), alive.clone(), tracks.clone());
            std::thread::spawn(move || mixer.feed(&ctl, stdin, from, &alive, &tracks))
        });
        let waited = Instant::now();
        let mut why = String::new();
        let mut joined = false;
        while going() {
            if child.try_wait().ok().flatten().is_some() {
                why = "ffmpeg ended".into();
                break;
            }
            match listener.accept() {
                Ok((c, _)) => {
                    let _ = c.set_nonblocking(false);
                    let _ = c.set_nodelay(true);
                    let _ = c.set_write_timeout(Some(Duration::from_secs(2)));
                    if let Some(kept) = pictures.take() {
                        std::thread::spawn(move || pass_on(kept, c));
                    }
                    joined = true;
                    break;
                }
                Err(_) if waited.elapsed() > Duration::from_secs(20) => {
                    why = "ffmpeg did not ask for the picture".into();
                    break;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(30)),
            }
        }
        let mut unsplit: Vec<String> = Vec::new();
        let room = recend::Room::watch(&dir);
        if joined {
            *ctl.rec_marks.lock().unwrap() = (Some(from), Vec::new());
            set(json!({ "state": "on", "file": file_s, "started": started, "markers": 0 }));
            while going() && !room.low() {
                std::thread::sleep(Duration::from_millis(100));
                for title in ctl.unsplit_titles() {
                    if !unsplit.contains(&title) {
                        unsplit.push(title);
                    }
                }
                if child.try_wait().ok().flatten().is_some() {
                    why = "ffmpeg ended".into();
                    break;
                }
                if !ctl.hub.has_raw(next_id) {
                    why = "the recording stopped taking the picture".into();
                    break;
                }
            }
        }
        ctl.hub.leave_raw(next_id);
        alive.store(false, Ordering::SeqCst);
        let no_more = if why.is_empty() && room.low() { recend::LOW.into() } else { lost() };
        play_recording_end(&core.settings(), !why.is_empty() || !no_more.is_empty());
        let until = Instant::now() + Duration::from_secs(10);
        while child.try_wait().ok().flatten().is_none() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        end_child(&mut child);
        let fed = sound.and_then(|t| t.join().ok()).unwrap_or_default();
        let held = Held::of(&tracks, &own, &fed, &unsplit, crate::split::whole(mixer.rest.lost.so_far() - missed, util::now_secs() - from));
        if !tracks.is_empty() {
            util::log(&format!("recording: sound: {}", sound_note(&tracks, &fed, &unsplit, |pid| fed.exes.get(&pid).cloned())));
        }
        if !no_more.is_empty() {
            why = no_more;
        } else if !why.is_empty() {
            let last = last_word(&said);
            let all: Vec<String> = said.lock().unwrap().iter().cloned().collect();
            why = recend::reason(if last.is_empty() { why } else { last }, &all.join("\n"));
        }
        let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        let kept = size > 0;
        let marks = std::mem::take(&mut *ctl.rec_marks.lock().unwrap()).1;
        if kept {
            let secs = util::unix_ms().saturating_sub(started) as f64 / 1000.0;
            crate::longrec::finish_tracks(&file_s, held.never.iter().map(|(_, t)| t.clone()).chain(held.spare.iter().cloned()).collect(), held.in_desktop.clone());
            crate::longrec::list(core, ffmpeg, &file, &folder, "", secs, &marks);
        }
        util::log(&format!("plugins: {}'s recording ended ({} MB){}", p.plugin, size / 1_000_000, if why.is_empty() { String::new() } else { format!(": {why}") }));
        if why.is_empty() {
            set(json!({ "state": "done", "file": if kept { file_s } else { String::new() }, "started": started, "ended": util::unix_ms(), "markers": marks.len(), "never": held.never.iter().map(|(_, t)| t).collect::<Vec<_>>() }));
        } else {
            set(json!({ "state": "failed", "file": if kept { file_s } else { String::new() }, "started": started, "ended": util::unix_ms(), "note": why }));
            failed = want;
        }
    }
}

/// How a place gets the stream: Glint's own connection, or an ffmpeg for what that cannot do.
enum Way {
    Own(Arc<site::Site>),
    Ffmpeg(Arc<AtomicBool>),
}

struct Running {
    out: Out,
    way: Way,
    handle: std::thread::JoinHandle<()>,
}

impl Running {
    fn serves(&self, o: &Out) -> bool {
        match &self.way {
            Way::Own(s) => self.out.id == o.id && self.out.again == o.again && s.pid == o.picture() && o.target().as_ref() == Some(&s.target),
            Way::Ffmpeg(_) => self.out == *o,
        }
    }
    fn end(&self, order: u8) {
        match &self.way {
            Way::Own(s) => s.order.store(order, Ordering::SeqCst),
            Way::Ffmpeg(cancel) => cancel.store(true, Ordering::SeqCst),
        }
    }
}

fn outputs(core: &Arc<Core>, p: &Arc<Proc>, ctl: &Arc<Ctl>, ffmpeg: &Path, mixer: &Arc<Mixer>, done: &Arc<AtomicBool>) {
    let ended = || done.load(Ordering::SeqCst) || ctl.stopped();
    let mut running: Vec<Running> = Vec::new();
    let mut ending: Vec<std::thread::JoinHandle<()>> = Vec::new();
    let mut gave_up: Vec<Out> = Vec::new();
    while !ended() {
        let (want, idle, recording) = {
            let s = ctl.spec.lock().unwrap();
            (places(&s), s.idle, !s.record.is_empty() && ctl.rec.lock().unwrap()["state"] != "failed")
        };
        let mut i = 0;
        while i < running.len() {
            let wanted = want.iter().any(|o| running[i].serves(o));
            if wanted && !running[i].handle.is_finished() {
                i += 1;
                continue;
            }
            let r = running.remove(i);
            // Left out or changed by the player: the platform hears that this stream is over.
            r.end(site::END);
            if let Way::Own(s) = &r.way {
                ctl.sites.lock().unwrap().retain(|(_, o)| !Arc::ptr_eq(s, o));
            }
            if wanted {
                gave_up.push(r.out);
            } else {
                ending.push(r.handle);
            }
        }
        gave_up.retain(|o| want.contains(o));
        ctl.outs.lock().unwrap().retain(|(k, _)| want.iter().any(|o| o.id == *k));
        for out in &want {
            if running.iter().any(|r| r.serves(out)) || gave_up.contains(out) {
                continue;
            }
            let started = match out.target() {
                Some(t) => {
                    let s = Arc::new(site::Site::new(ctl.hub.clone(), t, rtmp::Target::new(&out.backup, &out.key), out.picture()));
                    ctl.sites.lock().unwrap().push((out.id.clone(), s.clone()));
                    let (core, p, ctl, out, s2) = (core.clone(), p.clone(), ctl.clone(), out.clone(), s.clone());
                    std::thread::Builder::new().name("live-out".into()).spawn(move || own_sender(&core, &p, &ctl, &out, &s2)).map(|h| (Way::Own(s), h))
                }
                None => {
                    let cancel = Arc::new(AtomicBool::new(false));
                    let (core, p, ctl, ffmpeg, mixer, done, out, cancel2) = (core.clone(), p.clone(), ctl.clone(), ffmpeg.to_path_buf(), mixer.clone(), done.clone(), out.clone(), cancel.clone());
                    std::thread::Builder::new().name("live-out".into()).spawn(move || out_sender(&core, &p, &ctl, &ffmpeg, &mixer, &done, &out, &cancel2)).map(|h| (Way::Ffmpeg(cancel), h))
                }
            };
            if let Ok((way, handle)) = started {
                running.push(Running { out: out.clone(), way, handle });
            }
        }
        if !want.is_empty() && !idle && !recording && running.is_empty() && gave_up.len() == want.len() {
            let why = ctl.outs.lock().unwrap().iter().map(|(_, v)| v["note"].as_str().unwrap_or("").to_string()).find(|n| !n.is_empty()).unwrap_or_else(|| "The stream could not reach any server".into());
            *ctl.fatal.lock().unwrap() = Some(why);
            ctl.stop();
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    // Whether the stream is over or only cut off is known when the picture's thread has ended.
    let until = Instant::now() + Duration::from_secs(3);
    while !ctl.said_goodbye.load(Ordering::SeqCst) && !done.load(Ordering::SeqCst) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
    let order = if ctl.said_goodbye.load(Ordering::SeqCst) { site::END } else { site::TEAR };
    ending.extend(running.into_iter().map(|r| {
        r.end(order);
        r.handle
    }));
    // One that is just connecting may take longer: it has nothing to say goodbye to.
    let until = Instant::now() + Duration::from_secs(5);
    while ending.iter().any(|h| !h.is_finished()) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn retry_limit(ctl: &Ctl) -> Option<Duration> {
    let secs = ctl.spec.lock().unwrap().retry_secs.unwrap_or(300);
    (secs > 0).then(|| Duration::from_secs(secs))
}

fn own_sender(core: &Arc<Core>, p: &Arc<Proc>, ctl: &Arc<Ctl>, out: &Out, s: &site::Site) {
    let about = || {
        let src = ctl.spec.lock().unwrap().source.clone();
        let or = |a: u32, b: u32| if a > 0 { a } else { b };
        rtmp::About { width: or(out.width, src.width), height: or(out.height, src.height), fps: src.fps, kbps: or(out.kbps, 6000), program: format!("Glint {}", env!("CARGO_PKG_VERSION")) }
    };
    let before = std::cell::RefCell::new(site::Status::default());
    let tell = |st: &site::Status| {
        // Another one may have taken this one's place.
        if s.order.load(Ordering::SeqCst) != site::RUN {
            return;
        }
        ctl.set_out(&out.id, st.json());
        let was = before.replace(st.clone());
        if (was.state, was.code, was.next_at) == (st.state, st.code, st.next_at) {
            return;
        }
        if was.state != st.state || was.code != st.code {
            util::log(&format!("plugins: {}'s stream to {}: {}{}", p.plugin, out.id, st.state, if st.note.is_empty() { String::new() } else { format!(" ({}: {})", st.code, st.note) }));
        }
        let (lost, back) = (was.state == "live" && st.state != "live", st.state == "live" && was.lost_at > 0);
        if lost {
            ctl.reconnects.fetch_add(1, Ordering::Relaxed);
        }
        if (lost || back) && ctl.spec.lock().unwrap().drop_sounds && ctl.may_sound(back) {
            crate::sound::play_line(&core.settings(), back);
        }
        core.emit("plugin-proc", p.json());
    };
    s.run(&about, &|| retry_limit(ctl), &tell);
}

fn out_sender(core: &Arc<Core>, p: &Arc<Proc>, ctl: &Arc<Ctl>, ffmpeg: &Path, mixer: &Arc<Mixer>, done: &AtomicBool, out: &Out, cancel: &AtomicBool) {
    let ended = || done.load(Ordering::SeqCst) || ctl.stopped() || cancel.load(Ordering::SeqCst);
    let (mut fails, mut tries) = (0usize, retry::Tries::default());
    let mut gone = Instant::now();
    let mut lost_at = 0u64;
    let mut started_at = 0u64;
    let emit = || core.emit("plugin-proc", p.json());
    loop {
        if ended() {
            break;
        }
        ctl.set_out(&out.id, json!({ "state": if fails == 0 { "starting" } else { "reconnecting" }, "note": "", "started": started_at }));
        emit();
        let mut live_since: Option<Instant> = None;
        let why = 'run: {
            let listener = match TcpListener::bind("127.0.0.1:0") {
                Ok(l) => l,
                Err(e) => break 'run format!("Glint could not open a local port for the stream: {e}"),
            };
            let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
            let _ = listener.set_nonblocking(true);
            let from = util::now_secs() - AUDIO_DELAY;
            let offset = from - ctl.clock.0;
            let args = live_args(ffmpeg, out.args.iter().map(|a| fill(a, port, offset)).collect());
            let mut child = match util::hidden_cmd(ffmpeg).args(&args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn() {
                Ok(c) => c,
                Err(e) => break 'run format!("Could not start ffmpeg: {e}"),
            };
            util::track_child(&child);
            let log: Arc<Mutex<VecDeque<String>>> = Arc::new(Mutex::new(VecDeque::new()));
            let secrets: Vec<(String, String)> = args.iter().filter(|a| a.contains("://")).map(|a| (a.clone(), crate::plugins::redact(a))).collect();
            if let Some(err) = child.stderr.take() {
                let log = log.clone();
                std::thread::spawn(move || crate::plugins::read_log(err, &log, &secrets, 12));
            }
            let alive = Arc::new(AtomicBool::new(true));
            if let Some(stdin) = child.stdin.take() {
                let (mixer, ctl, alive) = (mixer.clone(), ctl.clone(), alive.clone());
                std::thread::spawn(move || mixer.feed(&ctl, stdin, from, &alive, &[]));
            }
            let sid = ctl.next_sink.fetch_add(1, Ordering::SeqCst);
            let waited = Instant::now();
            let mut why = String::new();
            let mut joined = false;
            while !ended() {
                if child.try_wait().ok().flatten().is_some() {
                    why = "ffmpeg ended".into();
                    break;
                }
                match listener.accept() {
                    Ok((c, _)) => {
                        let _ = c.set_nonblocking(false);
                        let _ = c.set_nodelay(true);
                        let _ = c.set_write_timeout(Some(Duration::from_secs(2)));
                        ctl.hub.join_raw(sid, c);
                        joined = true;
                        break;
                    }
                    Err(_) if waited.elapsed() > Duration::from_secs(20) => {
                        why = "ffmpeg did not ask for the picture".into();
                        break;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(30)),
                }
            }
            if joined {
                while !ended() {
                    std::thread::sleep(Duration::from_millis(100));
                    if child.try_wait().ok().flatten().is_some() {
                        why = "ffmpeg ended".into();
                        break;
                    }
                    if !ctl.hub.has_raw(sid) {
                        why = "the server stopped taking the stream".into();
                        break;
                    }
                    let line = log.lock().unwrap().iter().rev().find(|l| l.starts_with("frame=") || l.starts_with("size=")).cloned();
                    if let Some(line) = line {
                        if live_since.is_none() {
                            live_since = Some(Instant::now());
                            lost_at = 0;
                            if started_at == 0 {
                                started_at = util::unix_ms();
                            }
                        }
                        let kbps = line.split("bitrate=").nth(1).and_then(|r| r.trim_start().split("kbits").next()).and_then(|n| n.trim().parse::<f64>().ok()).map(|v| v.round()).unwrap_or(0.0);
                        let v = json!({ "state": "live", "note": "", "started": started_at, "kbps": kbps });
                        let changed = ctl.outs.lock().unwrap().iter().find(|(k, _)| *k == out.id).map(|(_, o)| o["state"] != "live").unwrap_or(true);
                        ctl.set_out(&out.id, v);
                        if changed {
                            emit();
                        }
                    }
                }
            }
            ctl.hub.leave_raw(sid);
            alive.store(false, Ordering::SeqCst);
            end_child(&mut child);
            if !why.is_empty() {
                let said = last_word(&log);
                if !said.is_empty() {
                    why = said;
                }
            }
            why
        };
        if ended() {
            break;
        }
        let held = live_since.map_or(Duration::ZERO, |t| t.elapsed());
        if held >= retry::STEADY {
            gone = Instant::now();
        }
        if started_at > 0 && lost_at == 0 {
            lost_at = util::unix_ms();
        }
        // This ffmpeg does not say why: only whether it ever got through.
        let kind = if held.is_zero() && started_at == 0 { retry::Why::HungUp } else { retry::Why::Closed };
        let retry::Next::After(wait) = tries.next(kind, held, gone.elapsed(), retry_limit(ctl), 0.5) else {
            util::log(&format!("plugins: {}'s stream to {} gave up: {why}", p.plugin, out.id));
            ctl.set_out(&out.id, json!({ "state": "failed", "code": "closed", "note": why, "started": started_at, "lost_at": lost_at }));
            emit();
            return;
        };
        fails += 1;
        ctl.reconnects.fetch_add(1, Ordering::Relaxed);
        util::log(&format!("plugins: {}'s stream to {} lost its connection ({why}); connecting again in {:.0} s (try {fails})", p.plugin, out.id, wait.as_secs_f64()));
        ctl.set_out(&out.id, json!({ "state": "reconnecting", "code": "closed", "note": why, "started": started_at, "lost_at": lost_at, "next_at": util::unix_ms() + wait.as_millis() as u64 }));
        emit();
        let until = Instant::now() + wait;
        while Instant::now() < until && !ended() {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum What {
    Monitor(u32),
    Screen { index: u32, width: u32, height: u32, hz: u32 },
    Window(u64),
    /// A window through a program of its own that never stops giving pictures (steady.rs).
    Steady(u64),
    Card,
}

impl What {
    fn name(&self) -> &'static str {
        match self {
            What::Monitor(_) | What::Screen { .. } => "monitor",
            What::Window(_) | What::Steady(_) => "window",
            What::Card => "card",
        }
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

fn find_window<'a>(wins: &'a [WinInfo], s: &Source) -> Option<&'a WinInfo> {
    let same_exe = |w: &&WinInfo| s.exe.is_empty() || file_name(&w.exe).eq_ignore_ascii_case(file_name(&s.exe));
    wins.iter().find(|w| w.hwnd == s.hwnd && s.hwnd != 0 && same_exe(w)).or_else(|| {
        if s.exe.is_empty() {
            return None;
        }
        let of: Vec<&WinInfo> = wins.iter().filter(same_exe).collect();
        of.iter().find(|w| !s.title.is_empty() && w.title == s.title).copied().or_else(|| of.into_iter().max_by_key(|w| (!w.minimized, w.width as u64 * w.height as u64)))
    })
}

#[cfg(windows)]
fn root_pids_of(names: &[String]) -> Vec<Vec<u32>> {
    if names.is_empty() {
        return Vec::new();
    }
    let all = win::process_names();
    names
        .iter()
        .map(|name| roots_among(&all, name))
        .collect()
}
/// The program's processes that are in no tree of another one of them. A capture hears a whole tree, so one further
/// down (app, helper, app) would be heard twice.
fn roots_among(all: &[(u32, u32, String)], name: &str) -> Vec<u32> {
    let is = |p: &&(u32, u32, String)| p.2.eq_ignore_ascii_case(name);
    let inside = |pid: u32| {
        let mut at = pid;
        for _ in 0..64 {
            let Some(up) = all.iter().find(|p| p.0 == at).and_then(|p| all.iter().find(|q| q.0 == p.1 && q.0 != at && q.0 != pid)) else { return false };
            if is(&up) {
                return true;
            }
            at = up.0;
        }
        false
    };
    all.iter().filter(is).map(|p| p.0).filter(|pid| !inside(*pid)).collect()
}
#[cfg(not(windows))]
fn root_pids_of(names: &[String]) -> Vec<Vec<u32>> {
    names.iter().map(|name| win::root_pids(name)).collect()
}

fn game_window(core: &Core, wins: impl FnOnce() -> Vec<WinInfo>) -> Option<WinInfo> {
    let target = if crate::capmode::game_mode(&core.settings()) { crate::capmode::watch_view().target } else { None };
    let pid = core.playing_pid();
    if target.is_none() && pid.is_none() {
        return None;
    }
    let wins = wins();
    if let Some(w) = target.and_then(|t| wins.iter().find(|w| w.hwnd == t.hwnd)) {
        return Some(w.clone());
    }
    let pid = pid?;
    if let Some(w) = wins.iter().find(|w| w.foreground && w.pid == pid) {
        return Some(w.clone());
    }
    let mut pids = win::descendants(pid);
    pids.push(pid);
    wins.iter().filter(|w| pids.contains(&w.pid)).max_by_key(|w| (w.foreground, !w.minimized, w.width as u64 * w.height as u64)).cloned()
}

fn resolve(core: &Core, s: &Source, refused: &[u64], ffmpeg: &Path) -> What {
    match s.kind.as_str() {
        "window" => match find_window(&win::windows(), s) {
            Some(w) if !w.minimized && !w.cloaked => What::Window(w.hwnd),
            _ => What::Card,
        },
        "game" => match game_window(core, win::windows) {
            Some(w) if w.minimized || w.cloaked => What::Card,
            // Exclusive fullscreen has no window to capture: its screen, while the game is in front.
            Some(w) if w.fullscreen && w.foreground && win::d3d_fullscreen() => What::Monitor(w.monitor),
            Some(w) if refused.contains(&w.hwnd) || !crate::recorder::has_wgc(ffmpeg) => {
                if w.foreground && w.fullscreen {
                    What::Monitor(w.monitor)
                } else {
                    What::Card
                }
            }
            Some(w) => What::Window(w.hwnd),
            None => What::Card,
        },
        _ => {
            let i = s.monitor;
            // Graphics Capture only where Windows draws no border around the screen, as for clips.
            let gpu = !s.raw && crate::recorder::gfx_repeats(ffmpeg) && crate::recorder::resolve_method(ffmpeg, "auto") == "wgc";
            let mons = if gpu { win::monitors_recent() } else { Vec::new() };
            match mons.get(i as usize) {
                // Graphics Capture reads the compositor, which a game in exclusive fullscreen goes around: Desktop Duplication then.
                Some(m) if (m.width, m.height) != (s.width.max(2), s.height.max(2)) && !win::d3d_fullscreen() => What::Screen { index: i, width: m.width, height: m.height, hz: m.hz },
                _ => What::Monitor(i),
            }
        }
    }
}

/// A `sw`x`sh` screen in a `w`x`h` picture, kept in shape and centred: (width, height, x, y), rounded
/// as ffmpeg's scale=force_original_aspect_ratio=decrease and pad=(ow-iw)/2:(oh-ih)/2 round it.
fn fit(sw: u32, sh: u32, w: u32, h: u32) -> (u32, u32, u32, u32) {
    let near = |a: u32, b: u32, c: u32| ((a as u64 * b as u64 + c as u64 / 2) / c.max(1) as u64) as u32;
    let (fw, fh) = (near(h, sw, sh).min(w).max(1), near(w, sh, sw).min(h).max(1));
    (fw, fh, (w - fw) / 2, (h - fh) / 2)
}

/// A scene stretches the capture over its source's box. A game in exclusive full screen can turn the screen into
/// another shape than that. The canvas is rounded to even pixels, so nearly the same shape is the same.
fn other_shape(sw: u32, sh: u32, w: u32, h: u32) -> bool {
    let (a, b) = (sw as f64 * h as f64, w as f64 * sh as f64);
    (a - b).abs() > a.max(b) * 0.01
}

/// How a window is asked for `fps` pictures a second: by the refreshes of the monitor it is on.
fn window_pace(hwnd: u64, s: &Source) -> crate::pace::Refreshes {
    let (fps, on) = (s.fps.clamp(1, 240), win::monitor_under(hwnd));
    let hz = win::monitors_recent().iter().find(|m| on.as_deref() == Some(m.name.as_str())).map_or(0, |m| m.hz).max(fps);
    crate::pace::Refreshes::new(hz, fps, crate::pace::divisor(hz, fps, s.light))
}

/// The capture behind `What::Steady`, for a scene of `s`.
fn steady_chain(hwnd: u64, s: &Source, ffmpeg: &Path) -> String {
    let crate::steady::Shape { width, height, .. } = shape(s);
    chain(&What::Window(hwnd), &Source { raw: false, encoder: "x264".into(), width, height, ..s.clone() }, ffmpeg)
}

/// Frames of half the colour in memory need even sides.
fn shape(s: &Source) -> crate::steady::Shape {
    crate::steady::Shape { width: s.width.max(2) & !1, height: s.height.max(2) & !1, fps: s.fps.clamp(1, 240) }
}

static CARDS: Mutex<Option<Vec<u32>>> = Mutex::new(None);

/// The pictures lie on another graphics card than the encoder's, as in most laptops with an NVIDIA card: the screen
/// hangs on the processor's graphics. An encoder takes no pictures from there.
fn on_other_card(encoder: &str, what: &What) -> bool {
    let card = match what {
        What::Monitor(i) => monitor_source(*i).and_then(|m| m.dxgi_adapter).unwrap_or(0),
        What::Screen { .. } | What::Window(_) => 0,
        What::Steady(_) | What::Card => return false,
    };
    let mut cards = CARDS.lock().unwrap_or_else(|e| e.into_inner());
    made_by_another(encoder, cards.get_or_insert_with(win::card_makers).get(card as usize))
}
fn made_by_another(encoder: &str, card: Option<&u32>) -> bool {
    let makers: &[u32] = match encoder {
        "nvenc" => &[0x10de],
        "amf" => &[0x1002, 0x1022],
        "qsv" => &[0x8086],
        _ => return false,
    };
    card.is_some_and(|m| !makers.contains(m))
}

fn chain(what: &What, s: &Source, ffmpeg: &Path) -> String {
    let (w, h) = (s.width.max(2), s.height.max(2));
    let fps = s.fps.clamp(1, 240);
    let enc = s.encoder.as_str();
    // Named as in the recorder: left to itself ffmpeg takes BT.601 and says nothing, and players expect BT.709.
    let yuv = format!("scale=out_color_matrix=bt709:out_range=tv,format={},setparams=color_primaries=bt709:color_trc=bt709", if enc == "x264" { "yuv420p" } else { "nv12" });
    match what {
        What::Monitor(i) => {
            let mut c = crate::pace::duplication(*i, fps, s.cursor, s.light);
            let size = win::monitors_recent().get(*i as usize).map(|m| (m.width, m.height));
            let fitted = format!("scale={w}:{h}:flags=bilinear:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2");
            if s.raw {
                c += ",hwdownload,format=bgra";
                if size.is_some_and(|(mw, mh)| other_shape(mw, mh, w, h)) {
                    c += &format!(",{fitted}");
                }
            } else if size.is_some_and(|size| size != (w, h)) {
                c += &format!(",hwdownload,format=bgra,{fitted},{yuv}");
            } else if enc == "x264" || s.memory {
                c += &format!(",hwdownload,format=bgra,{yuv}");
            } else if enc == "qsv" {
                c += ",hwmap=derive_device=qsv,format=qsv";
            }
            c
        }
        What::Screen { index, width, height, hz } => {
            let (fw, fh, x, y) = fit(*width, *height, w, h);
            // Graphics Capture hands out frames on display refreshes only: as in the recorder, it runs at a
            // refresh divisor with 5 % headroom, and `fps` brings that to the stream's rate, which the encoder spends its bits by.
            let hz = (*hz).max(fps);
            let k = crate::pace::divisor(hz, fps, s.light);
            let mut c = format!("gfxcapture=monitor_idx={index}:max_framerate={}/{}:capture_cursor={}", hz as u64 * 21, k as u64 * 20, s.cursor as u8);
            if crate::recorder::gfx_caps(ffmpeg).1 {
                c += ":display_border=0";
            }
            c += &format!(":width={fw}:height={fh}:resize_mode=scale:scale_mode=bicubic,fps={fps}");
            if (fw, fh) != (w, h) {
                c += &format!(",hwdownload,format=bgra,pad={w}:{h}:{x}:{y},{yuv}");
            } else if enc == "x264" || s.memory {
                c += &format!(",hwdownload,format=bgra,{yuv}");
            } else if enc == "qsv" {
                c += ",hwmap=derive_device=qsv,format=qsv";
            }
            c
        }
        What::Window(hwnd) => {
            let even = window_pace(*hwnd, s);
            // A scene hands the rate its bottom picture names on to the encoders, so there it is the rate itself.
            let (limit, thin) = if s.raw { (fps.to_string(), String::new()) } else { (even.limit(), even.thin()) };
            let mut c = format!("gfxcapture=hwnd={hwnd}:max_framerate={limit}:capture_cursor={}", s.cursor as u8);
            if crate::recorder::gfx_caps(ffmpeg).1 {
                c += ":display_border=0";
            }
            c += &format!(":width={w}:height={h}:resize_mode=scale_aspect:scale_mode=bicubic{thin}");
            if s.raw {
                c += ",hwdownload,format=bgra";
            } else if enc == "x264" || s.memory {
                c += &format!(",hwdownload,format=bgra,{yuv}");
            } else if enc == "qsv" {
                c += ",hwmap=derive_device=qsv,format=qsv";
            }
            c
        }
        What::Steady(hwnd) => {
            let c = crate::steady::source(&format!("{hwnd}x{}c{}", window_pace(*hwnd, s).limit().replace('/', "x"), s.cursor as u8), shape(s));
            if s.raw || enc != "x264" { c } else { c + ",format=yuv420p" }
        }
        // `realtime`: a made-up picture comes as fast as it is asked for, not at its frame rate.
        What::Card => format!("color=c=black:s={w}x{h}:r={fps},realtime,format={}", if s.raw { "bgra" } else if enc == "x264" { "yuv420p" } else { "nv12" }),
    }
}

type KeptMonitor = (Vec<win::Monitor>, u32, Option<win::MonitorSource>);
static MONITOR: Mutex<Option<KeptMonitor>> = Mutex::new(None);

/// `win::monitor_source`, asked again only when the list of monitors changes or a capture ended: a screen that was
/// unplugged and plugged in again can have a new handle in the same list.
fn monitor_source(i: u32) -> Option<win::MonitorSource> {
    let mons = win::monitors_recent();
    let mut kept = MONITOR.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, _, src)) = kept.as_ref().filter(|(m, n, src)| *n == i && *m == mons && src.is_some()) {
        return src.clone();
    }
    let src = win::monitor_source(i);
    *kept = Some((mons, i, src.clone()));
    src
}

fn feed_args(feed: &[String], what: &What, s: &Source, t0_us: i64, ffmpeg: &Path) -> Vec<String> {
    let screen = match what {
        What::Monitor(i) | What::Screen { index: i, .. } => Some((*i, monitor_source(*i))),
        _ => None,
    };
    // Graphics Capture counts screens in another order than Glint does: without the screen's handle, Desktop Duplication.
    let what = match (what, &screen) {
        (What::Screen { index, .. }, Some((_, src))) if !src.as_ref().is_some_and(|m| m.hmonitor != 0) => What::Monitor(*index),
        _ => what.clone(),
    };
    let c = chain(&what, s, ffmpeg);
    let args: Vec<String> = feed.iter().map(|a| a.replace("{source}", &c).replace("{t0}", &t0_us.to_string())).collect();
    let args = match &what {
        // Its one encoder is told a higher rate than the pictures come at.
        What::Window(hwnd) if !s.raw => {
            let fps = s.fps.clamp(1, 240);
            let mut args = crate::pace::spend(args, window_pace(*hwnd, s).over());
            if let Some(at) = args.iter().position(|a| a == "-map") {
                args.splice(at..at, ["-enc_time_base".to_string(), format!("1/{fps}")]);
            }
            args
        }
        _ => args,
    };
    match screen {
        Some((i, src)) => crate::recorder::retarget(args, i, src.as_ref()),
        None => args,
    }
}

/// The windows a stream can show, for a plugin's picker: [{ hwnd, title, exe (file name), minimized }].
pub fn windows_json() -> Vec<Value> {
    win::windows()
        .into_iter()
        .filter(|w| !w.cloaked && !w.title.trim().is_empty() && !w.exe.is_empty())
        .map(|w| json!({ "hwnd": w.hwnd, "title": w.title, "exe": file_name(&w.exe), "minimized": w.minimized, "excluded": w.excluded }))
        .collect()
}

struct ProcTap {
    key: String,
    pid: u32,
    ring: Arc<Mutex<AudioRing>>,
    stop: Arc<AtomicBool>,
    done: Arc<AtomicBool>,
    failed: Arc<AtomicBool>,
    /// How far it is behind Desktop, and whether that was measured. Only for one beside Desktop.
    lag: Arc<Mutex<(f64, bool)>>,
    /// The processes it really listened to: a game's sound can come from another one than the game's own.
    from: Arc<Mutex<Vec<u32>>>,
}

/// What `procaudio::capture_scene` says in its notes: this when a program cannot be captured on its own, and
/// "capturing process 12 (game.exe), started by ..." once it is captured.
const UNSPLIT: &str = "couldn't be separated";
fn captured_pids(line: &str) -> Vec<u32> {
    let Some(what) = line.strip_prefix("capturing ") else { return Vec::new() };
    let what = what.split(", started by").next().unwrap_or(what);
    what.split("process ").skip(1).filter_map(|x| x.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()).collect()
}

/// A process whose capture ended while it still runs.
struct Refused {
    key: String,
    pid: u32,
    fails: u32,
    at: Instant,
}
const REFUSED_AGAIN: Duration = Duration::from_secs(30);
const MOST_FAILS: u32 = 3;
impl Refused {
    fn waits(&self) -> bool {
        self.fails >= MOST_FAILS || self.at.elapsed() < REFUSED_AGAIN
    }
}

/// One part of the sound in a stretch of time.
struct Part {
    key: String,
    pcm: Vec<f32>,
    peak: f32,
    own: bool,
    /// An output's sound that holds what is monitored, because the monitor plays on that output.
    holds: bool,
    /// Monitored on such an output: it is in that part's sound already.
    held: bool,
    /// The processes it was captured from.
    pids: Vec<u32>,
}

/// What went into a recording's tracks: each program that was captured with its processes, and each track's peak.
#[derive(Default)]
struct Fed {
    programs: std::collections::BTreeMap<String, Vec<u32>>,
    /// Asked for while they run: a program can be gone at the end.
    exes: std::collections::BTreeMap<u32, String>,
    peaks: Vec<f32>,
}
impl Fed {
    fn note(&mut self, parts: &[Part], mixes: &[Vec<f32>]) {
        for p in parts.iter().filter(|p| !p.pids.is_empty()) {
            let had = self.programs.entry(p.key.clone()).or_default();
            for pid in &p.pids {
                if !had.contains(pid) {
                    had.push(*pid);
                    self.exes.extend(win::exe_of(*pid).map(|exe| (*pid, exe)));
                }
            }
        }
        self.peaks.resize(mixes.len(), 0.0);
        for (peak, m) in self.peaks.iter_mut().zip(mixes) {
            *peak = m.iter().fold(*peak, |a, v| a.max(v.abs()));
        }
    }
}

/// What the end of a recording has to know about its sound tracks (`longrec::finish_tracks`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Held {
    /// The tracks (place among the file's sound tracks from 0, title) whose program was never captured.
    pub never: Vec<(usize, String)>,
    /// The programs' tracks whose sound is in Desktop too, as `Clip::in_desktop`: without the game's.
    pub in_desktop: Vec<String>,
    /// The tracks that go because others hold their sound: Desktop, or Other when something is missing in it.
    pub spare: Vec<String>,
}
impl Held {
    /// `whole`: nothing that played is missing in the programs' tracks.
    fn of(tracks: &[Track], own: &[String], fed: &Fed, unsplit: &[String], whole: bool) -> Held {
        let mut held = Held::default();
        if let Some(rest) = tracks.iter().find(|t| track_names(t, REST)) {
            let loud = |i: usize| crate::tracks::db(fed.peaks.get(i).copied().unwrap_or(0.0) as f64 / 32768.0) > crate::tracks::SILENT_DB;
            let program = |t: &Track| own.iter().any(|k| k != REST && track_names(t, k));
            let apart = whole && fed.programs.contains_key(REST) && !unsplit.iter().any(|u| *u != rest.title) && tracks.iter().enumerate().any(|(i, t)| program(t) && loud(i));
            for (i, t) in tracks.iter().enumerate() {
                if if track_names(t, REST) { !apart || !loud(i) } else if track_names(t, "desktop") { apart } else { program(t) && !loud(i) } {
                    held.spare.push(t.title.clone());
                } else if !apart && program(t) && !track_names(t, "game") {
                    held.in_desktop.push(t.title.clone());
                }
            }
            return held;
        }
        for (i, t) in tracks.iter().enumerate().filter(|(_, t)| own.iter().any(|k| track_names(t, k))) {
            if !fed.programs.keys().any(|k| track_names(t, k)) {
                // One that ran and was refused keeps its track, silent.
                if !unsplit.contains(&t.title) {
                    held.never.push((i, t.title.clone()));
                }
            } else if !track_names(t, "game") {
                held.in_desktop.push(t.title.clone());
            }
        }
        held
    }
}

/// The name of the part that holds every program without a track of its own.
const REST: &str = "rest";

fn app_key(t: &Tap) -> String {
    file_name(&t.exe).to_lowercase()
}
fn own_keys(a: &Audio) -> Vec<String> {
    let game = (a.game.on && a.game.own).then(|| "game".to_string());
    let rest = (a.rest.on && a.rest.own).then(|| REST.to_string());
    game.into_iter().chain(rest).chain(a.apps.iter().filter(|t| t.on && t.own && !t.exe.is_empty()).map(app_key)).collect()
}
/// Each track with the programs behind it, its loudest level, and whether one could not be captured on its own.
fn sound_note(tracks: &[Track], fed: &Fed, unsplit: &[String], exe: impl Fn(u32) -> Option<String>) -> String {
    let one = |(i, t): (usize, &Track)| {
        let from: Vec<String> = fed.programs.iter().filter(|(k, _)| track_names(t, k)).flat_map(|(k, pids)| pids.iter().filter(|p| **p != 0).map(|p| format!("{} {p}", exe(*p).map_or_else(|| k.clone(), |x| file_name(&x).to_string())))).collect();
        let peak = fed.peaks.get(i).copied().unwrap_or(0.0) / 32768.0;
        let level = if peak > 0.0 { format!("{:.1} dB", 20.0 * peak.log10()) } else { "silent".into() };
        let trouble = if unsplit.contains(&t.title) { ", could not be separated" } else { "" };
        format!("{}{} {level}{trouble}", t.title, if from.is_empty() { String::new() } else { format!(" ({})", from.join(", ")) })
    };
    tracks.iter().enumerate().map(one).collect::<Vec<_>>().join("; ")
}

#[derive(Clone, PartialEq)]
struct Device {
    /// "desktop", "mic", or "in" for one of the other inputs.
    part: &'static str,
    name: String,
    out: bool,
}

struct Line {
    device: Device,
    /// The name of the device that was opened, empty while there is none.
    found: String,
    ring: Arc<Mutex<AudioRing>>,
    failed: Arc<AtomicBool>,
    _stream: Option<cpal::Stream>,
}

struct MediaRun {
    media: Media,
    ring: Arc<Mutex<AudioRing>>,
    stop: Arc<AtomicBool>,
}

/// The output the monitor plays on, and since what time of the sound.
struct Playing {
    device: String,
    since: f64,
}

struct Mixer {
    /// The outputs that are recorded: (part, name).
    outs: Mutex<Vec<(String, String)>>,
    playing: Mutex<Option<Playing>>,
    /// In milliseconds. See `read_to`.
    delay: AtomicU32,
    desk: Arc<Mutex<AudioRing>>,
    mic: Arc<Mutex<AudioRing>>,
    procs: Mutex<Vec<ProcTap>>,
    inputs: Mutex<Vec<(String, Arc<Mutex<AudioRing>>)>>,
    media: Mutex<Vec<MediaRun>>,
    /// The programs with a part of their own, for the one with all others.
    rest: Arc<crate::procaudio::RestTap>,
    stop: Arc<AtomicBool>,
}

impl Default for Mixer {
    fn default() -> Mixer {
        let ring = || Arc::new(Mutex::new(AudioRing::new()));
        Mixer { outs: Default::default(), playing: Default::default(), delay: AtomicU32::new((AUDIO_DELAY * 1000.0) as u32), desk: ring(), mic: ring(), procs: Default::default(), inputs: Default::default(), media: Default::default(), rest: Default::default(), stop: Default::default() }
    }
}

impl Mixer {
    fn start(core: &Arc<Core>, ctl: &Arc<Ctl>) -> Arc<Mixer> {
        let m = Mixer::listen(core, ctl);
        if let Some(ffmpeg) = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg") {
            let (m2, ctl2) = (m.clone(), ctl.clone());
            let _ = std::thread::Builder::new().name("live-audio-media".into()).spawn(move || m2.media_files(&ctl2, &ffmpeg));
        }
        let (m2, ctl2) = (m.clone(), ctl.clone());
        let _ = std::thread::Builder::new().name("live-audio-monitor".into()).spawn(move || m2.monitor(&ctl2));
        m
    }

    /// The devices and programs alone: no video files, and nothing is played.
    fn listen(core: &Arc<Core>, ctl: &Arc<Ctl>) -> Arc<Mixer> {
        let m = Arc::new(Mixer::default());
        let (m2, ctl2) = (m.clone(), ctl.clone());
        let _ = std::thread::Builder::new().name("live-audio".into()).spawn(move || m2.devices(&ctl2));
        let (m2, ctl2, core2) = (m.clone(), ctl.clone(), core.clone());
        let _ = std::thread::Builder::new().name("live-audio-apps".into()).spawn(move || m2.programs(&core2, &ctl2));
        m
    }

    /// Up to when the sound is mixed now. It waits longer once a piece arrived too late, as OBS adds buffering.
    fn read_to(&self, now: f64) -> f64 {
        let late = |ring: &Mutex<AudioRing>| ring.lock().unwrap().latest();
        let mut latest = late(&self.desk).max(late(&self.mic));
        self.inputs.lock().unwrap().iter().for_each(|(_, r)| latest = latest.max(late(r)));
        self.procs.lock().unwrap().iter().for_each(|t| latest = latest.max(late(&t.ring)));
        let want = ((latest + 0.05).min(MOST_DELAY) * 1000.0) as u32;
        let had = self.delay.fetch_max(want, Ordering::Relaxed);
        if want > had {
            util::log(&format!("live audio: a piece of sound came {:.0} ms late; mixing {want} ms behind from now on", latest * 1000.0));
        }
        whole(now - had.max(want) as f64 / 1000.0)
    }

    /// The parts in which an output is recorded that the monitor plays on.
    fn holding(&self, a: &Audio, to: f64) -> Vec<String> {
        let playing = self.playing.lock().unwrap();
        let Some(p) = playing.as_ref().filter(|p| to > p.since && a.monitor.gain > 0.0) else { return Vec::new() };
        let heard = |key: &str| if key == "desktop" { a.desktop.gate().gain > 0.0 } else { a.inputs.iter().any(|t| t.gate().gain > 0.0 && key.strip_prefix("in:") == Some(&t.device)) };
        self.outs.lock().unwrap().iter().filter(|(key, name)| *name == p.device && heard(key)).map(|(key, _)| key.clone()).collect()
    }

    /// On an output that is recorded, videos and alerts are the only ones to be heard, and they take that way into the
    /// mix (`Part::held`). Desktop would feed itself, and a voice would be late: the monitor plays it after the mix.
    fn monitor_mix(&self, a: &Heard<Audio>, from: f64, to: f64, frames: usize, st: &mut FxStates) -> Vec<f32> {
        let m = &a.monitor;
        let pick = Track { title: String::new(), parts: m.parts.clone() };
        let g = if m.gain.is_finite() { m.gain.clamp(0.0, 2.0) } else { 1.0 };
        let recorded = !self.holding(a, to).is_empty();
        let ahead = if recorded { MONITOR_AHEAD } else { 0.0 };
        let parts = self.parts(a, from + ahead, to + ahead, frames, st);
        let mut acc = sum_parts(&parts, frames, |p| !p.own && track_has(&pick, p) && (!recorded || p.held));
        for v in acc.iter_mut() {
            *v *= g;
        }
        acc
    }

    fn monitor(&self, ctl: &Ctl) {
        let mut told = false;
        while !self.stopped() {
            let a = ctl.audio.lock().unwrap().clone();
            if a.monitor.parts.is_empty() {
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }
            let device = a.monitor.device.clone();
            let queue: Arc<Mutex<VecDeque<i16>>> = Arc::new(Mutex::new(VecDeque::new()));
            let failed = Arc::new(AtomicBool::new(false));
            let opened = play_out(&device, queue.clone(), failed.clone());
            if opened.is_none() && !std::mem::replace(&mut told, true) {
                util::log(&format!("live audio: the monitor could not open \"{}\"", if device.is_empty() { "the default output" } else { &device }));
            }
            told &= opened.is_none();
            let mut to_device = opened.as_ref().and_then(|o| Resampler::new(RATE, o.2));
            let mut news = crate::audio::device_news();
            let mut st = FxStates::new();
            let mut from = whole(util::now_secs() - AUDIO_DELAY);
            *self.playing.lock().unwrap() = opened.as_ref().map(|(_, name, _)| Playing { device: name.clone(), since: from });
            for tick in 1u32.. {
                std::thread::sleep(Duration::from_millis(20));
                if self.stopped() {
                    return;
                }
                let a2 = ctl.audio.lock().unwrap().clone();
                if a2.monitor.parts.is_empty() || a2.monitor.device != device || failed.load(Ordering::Relaxed) {
                    break;
                }
                let now = crate::audio::device_news();
                if std::mem::replace(&mut news, now) != now || tick % 200 == 0 {
                    let there = crate::audio::device_name(&crate::audio::open_device(&cpal::default_host(), true, &device));
                    if opened.as_ref().map_or(!there.is_empty(), |(_, name, _)| there != *name) {
                        break;
                    }
                }
                let to = whole(util::now_secs() - AUDIO_DELAY);
                from = awake(from, to);
                let frames = (sample(to) - sample(from)).max(0) as usize;
                if frames == 0 {
                    continue;
                }
                let mut out = self.monitor_mix(&a2, from, to, frames, &mut st);
                from = to;
                if let Some((_, _, rate)) = &opened {
                    if let Some(r) = &mut to_device {
                        let mixed = std::mem::take(&mut out);
                        r.run(&mixed, &mut out);
                    }
                    let block: Vec<i16> = out.iter().map(|v| v.clamp(-32768.0, 32767.0) as i16).collect();
                    let mut q = queue.lock().unwrap();
                    let waiting = (q.len() / 2) as f64 / *rate as f64;
                    q.extend(longer(&block, paced(block.len() / 2, waiting)));
                    let over = q.len().saturating_sub(*rate as usize);
                    q.drain(..over - over % 2);
                }
            }
            *self.playing.lock().unwrap() = None;
            drop(opened);
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// The output device's sound, the microphone and the other inputs, as chosen. Each is opened again when it fails or
    /// changes, or its own choice does, without a gap in the others. The streams live on this thread (cpal's are tied to one).
    fn devices(&self, ctl: &Ctl) {
        let mut logged = (String::new(), String::new());
        let mut lines: Vec<Line> = Vec::new();
        let mut news = crate::audio::device_news();
        for tick in 0u64.. {
            if self.stopped() {
                for l in lines.iter().filter(|l| l._stream.is_some()) {
                    util::log(&format!("live audio: \"{}\": {}", l.found, l.ring.lock().unwrap().story()));
                }
                return;
            }
            let want = wanted_devices(&ctl.audio.lock().unwrap());
            // On a stream another microphone than the chosen one is never taken: viewers would hear a room they should not.
            let find = |host: &cpal::Host, w: &Device| match w.part {
                "in" => crate::audio::open_named(host, w.out, &w.name),
                "mic" if !w.name.trim().is_empty() && ctl.streams() => crate::audio::open_named(host, false, &w.name),
                _ => crate::audio::open_device(host, w.out, &w.name),
            };
            let had = lines.len();
            lines.retain(|l| want.contains(&l.device) && !l.failed.load(Ordering::Relaxed));
            let broke = lines.len() < had;
            let now = crate::audio::device_news();
            if std::mem::replace(&mut news, now) != now || tick % 16 == 0 {
                let host = cpal::default_host();
                lines.retain(|l| (l._stream.is_some() || l.found.is_empty()) && crate::audio::device_name(&find(&host, &l.device)) == l.found);
            }
            let dropped = lines.len() < had;
            if broke {
                std::thread::sleep(Duration::from_millis(300));
            }
            if dropped || lines.len() < want.len() {
                let host = cpal::default_host();
                for device in want {
                    if lines.iter().any(|l| l.device == device) {
                        continue;
                    }
                    let ring = match device.part {
                        "desktop" => self.desk.clone(),
                        "mic" => self.mic.clone(),
                        _ => Arc::new(Mutex::new(AudioRing::new())),
                    };
                    let failed = Arc::new(AtomicBool::new(false));
                    let there = find(&host, &device);
                    let stream = there.as_ref().and_then(|d| crate::audio::build_tap(d, device.out, ring.clone(), RING_SECS, failed.clone()));
                    if there.is_none() && device.part == "in" {
                        util::log(&format!("live audio: the input \"{}\" is not there", device.name));
                    }
                    lines.push(Line { device, found: crate::audio::device_name(&there), ring, failed, _stream: stream });
                }
                let found = |part: &str| lines.iter().find(|l| l.device.part == part).map(|l| l.found.clone()).unwrap_or_default();
                let names = (found("desktop"), found("mic"));
                if names != logged {
                    util::log(&format!("live audio: desktop \"{}\", microphone \"{}\"", names.0, names.1));
                    logged = names;
                }
                let part = |d: &Device| if d.part == "in" { format!("in:{}", d.name) } else { d.part.to_string() };
                *self.outs.lock().unwrap() = lines.iter().filter(|l| l.device.out && l._stream.is_some()).map(|l| (part(&l.device), l.found.clone())).collect();
                *self.inputs.lock().unwrap() = lines.iter().filter(|l| l.device.part == "in").map(|l| (l.device.name.clone(), l.ring.clone())).collect();
                *ctl.missing.lock().unwrap() = lines.iter().filter(|l| l.device.part != "desktop" && l.found.is_empty()).map(|l| l.device.name.clone()).collect();
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }

    fn programs(&self, core: &Core, ctl: &Arc<Ctl>) {
        let mut refused: Vec<Refused> = Vec::new();
        while !self.stopped() {
            let a = ctl.audio.lock().unwrap().clone();
            let wanted = |t: &Tap, key: &str| t.on && (!t.own || ctl.on_track(key));
            let own_on = || own_keys(&a).iter().any(|k| ctl.on_track(k));
            let own_was_on = own_on();
            let mut want: Vec<(String, u32)> = Vec::new();
            if wanted(&a.game, "game") {
                if let Some(pid) = core.playing_pid() {
                    want.push(("game".into(), pid));
                }
            }
            if wanted(&a.rest, REST) {
                let apps = a.apps.iter().filter(|t| wanted(t, &app_key(t))).map(|t| vec![crate::appaudio::exe_key(&t.exe)]).collect();
                self.rest.set(wanted(&a.game, "game").then(|| core.playing_pid()).flatten(), apps);
                want.push((REST.into(), 0));
            }
            if a.web.on {
                if let Some(pid) = core.app.get().and_then(crate::websrc::sound_pid) {
                    want.push(("web".into(), pid));
                }
            }
            let mut names: Vec<String> = Vec::new();
            for t in a.apps.iter().filter(|t| !t.exe.is_empty()) {
                let key = app_key(t);
                if wanted(t, &key) && !names.contains(&key) {
                    names.push(key);
                }
            }
            for (name, pids) in names.iter().zip(root_pids_of(&names)) {
                for pid in pids {
                    want.push((name.clone(), pid));
                }
            }
            refused.retain(|r| win::process_alive(r.pid));
            ctl.unsplit.lock().unwrap().retain(|u| want.contains(u));
            let mut procs = self.procs.lock().unwrap();
            procs.retain(|t| {
                let done = t.done.load(Ordering::SeqCst);
                let keep = want.contains(&(t.key.clone(), t.pid)) && !done;
                if !keep {
                    t.stop.store(true, Ordering::SeqCst);
                    if done && win::process_alive(t.pid) {
                        // `capture_scene` tries a game three times itself.
                        let fails = if !t.failed.load(Ordering::SeqCst) { 0 } else if t.key == "game" { MOST_FAILS } else { 1 };
                        match refused.iter_mut().find(|r| r.key == t.key && r.pid == t.pid) {
                            Some(r) => (r.fails, r.at) = (r.fails + fails, Instant::now()),
                            None => refused.push(Refused { key: t.key.clone(), pid: t.pid, fails, at: Instant::now() }),
                        }
                    }
                }
                keep
            });
            for (key, pid) in want {
                if procs.iter().any(|t| t.key == key && t.pid == pid) || refused.iter().any(|r| r.key == key && r.pid == pid && r.waits()) {
                    continue;
                }
                let tap = ProcTap { key: key.clone(), pid, ring: Arc::new(Mutex::new(AudioRing::new())), stop: Default::default(), done: Default::default(), failed: Default::default(), from: Default::default(), lag: Arc::new(Mutex::new((if own_keys(&a).contains(&key) { crate::lag::usual() } else { 0.0 }, false))) };
                tap.ring.lock().unwrap().configure(RATE, RING_SECS);
                let (ring, stop, done, failed, ctl) = (tap.ring.clone(), tap.stop.clone(), tap.done.clone(), tap.failed.clone(), ctl.clone());
                let (from, rest) = (tap.from.clone(), self.rest.clone());
                let started = std::thread::Builder::new().name("live-audio-app".into()).spawn(move || {
                    let role = match key.as_str() {
                        "game" => Role::SceneGame,
                        REST => Role::SceneRest(rest),
                        _ => Role::SceneApp,
                    };
                    let trouble = || {
                        let mut all = ctl.unsplit.lock().unwrap();
                        if !all.contains(&(key.clone(), pid)) {
                            all.push((key.clone(), pid));
                        }
                    };
                    let note = |line: &str| {
                        util::log(&format!("live audio: {key}: {line}"));
                        let mut from = from.lock().unwrap();
                        for pid in captured_pids(line) {
                            if !from.contains(&pid) {
                                from.push(pid);
                            }
                        }
                        // What is missing in the others' part is counted (`RestTap::lost`): one program of many.
                        if line.contains(UNSPLIT) && key != REST {
                            trouble();
                        }
                    };
                    if let Err(e) = crate::procaudio::capture_scene(role, pid, &ring, &stop, &note) {
                        util::log(&format!("live audio: the sound of {key} (process {pid}) {UNSPLIT}: {e}"));
                        trouble();
                        failed.store(true, Ordering::SeqCst);
                    }
                    done.store(true, Ordering::SeqCst);
                });
                if started.is_ok() {
                    util::log(&format!("live audio: capturing {} (process {pid})", tap.key));
                    procs.push(tap);
                }
            }
            drop(procs);
            self.align();
            for _ in 0..10 {
                if self.stopped() || own_on() != own_was_on {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        for t in self.procs.lock().unwrap().drain(..) {
            t.stop.store(true, Ordering::SeqCst);
        }
    }

    /// Measures how far the programs beside Desktop are behind it.
    fn align(&self) {
        let now = util::now_secs();
        let near = [(now - 3.5, now - 0.5)];
        let todo: Vec<(String, Arc<Mutex<AudioRing>>, Arc<Mutex<(f64, bool)>>)> = self.procs.lock().unwrap().iter().filter(|t| matches!(*t.lag.lock().unwrap(), (secs, false) if secs > 0.0)).map(|t| (t.key.clone(), t.ring.clone(), t.lag.clone())).collect();
        if todo.is_empty() {
            return;
        }
        let read = |ring: &Mutex<AudioRing>| ring.lock().unwrap().plan(&near).map(crate::audio::Plan::read);
        let Some(desk) = read(&self.desk) else { return };
        for (key, ring, lag) in todo {
            if let Some(secs) = read(&ring).and_then(|part| crate::lag::measure(&desk, &part)) {
                *lag.lock().unwrap() = (secs.max(0.001), true);
                util::log(&format!("live audio: {key}: {:.0} ms behind Desktop, taken into account", secs * 1000.0));
            }
        }
    }

    fn media_files(&self, ctl: &Ctl, ffmpeg: &Path) {
        let mut epoch_seen = 0.0f64;
        while !self.stopped() {
            std::thread::sleep(Duration::from_millis(50));
            let want: Vec<Media> = ctl.audio.lock().unwrap().media.iter().filter(|m| m.on && !m.file.is_empty()).cloned().collect();
            let epoch = *ctl.media_epoch.lock().unwrap();
            let mut runs = self.media.lock().unwrap();
            let fresh = epoch != epoch_seen;
            runs.retain(|r| {
                let keep = !fresh && want.iter().any(|m| m.id == r.media.id && m.file == r.media.file && m.looped == r.media.looped);
                if !keep {
                    r.stop.store(true, Ordering::SeqCst);
                }
                keep
            });
            if epoch <= 0.0 {
                continue;
            }
            epoch_seen = epoch;
            for m in want {
                if runs.iter().any(|r| r.media.id == m.id) {
                    continue;
                }
                let now = util::now_secs();
                // Heard on a recorded output it is read ahead of its time, and its ffmpeg takes a moment to start.
                let ahead = {
                    let a = ctl.audio.lock().unwrap();
                    a.monitor.parts.iter().any(|p| p.strip_prefix("media:") == Some(&m.id)) && !self.holding(&a, now).is_empty()
                };
                let start = if now - epoch < 3.0 { epoch } else if ahead { now + MONITOR_AHEAD } else { now };
                let ring = Arc::new(Mutex::new(AudioRing::new()));
                ring.lock().unwrap().configure(RATE, RING_SECS);
                let stop = Arc::new(AtomicBool::new(false));
                let (ring2, stop2, ffmpeg, m2) = (ring.clone(), stop.clone(), ffmpeg.to_path_buf(), m.clone());
                std::thread::spawn(move || {
                    let open = || {
                        let mut cmd = util::hidden_cmd(&ffmpeg);
                        cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"]).arg(&m2.file).args(["-vn", "-sn", "-f", "s16le", "-ar", &RATE.to_string(), "-ac", "2", "pipe:1"]);
                        let child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
                        util::track_child(&child);
                        Ok(child)
                    };
                    let probe = || -> std::io::Result<Child> {
                        let ffprobe = crate::library::ffprobe_for(&ffmpeg).ok_or(std::io::ErrorKind::NotFound)?;
                        let child = util::hidden_cmd(&ffprobe).args(crate::onair::media::PROBE).arg(&m2.file).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
                        util::track_child(&child);
                        Ok(child)
                    };
                    if crate::onair::media::play(open, m2.looped.then_some(probe), start, util::now_secs, &stop2, |pcm, at| ring2.lock().unwrap().push(pcm, at)).is_err() {
                        util::log(&format!("live audio: could not start ffmpeg for {}", m2.file));
                    }
                });
                runs.push(MediaRun { media: m, ring, stop });
            }
        }
        for r in self.media.lock().unwrap().drain(..) {
            r.stop.store(true, Ordering::SeqCst);
        }
    }

    fn parts(&self, a: &Heard<Audio>, from: f64, to: f64, frames: usize, st: &mut FxStates) -> Vec<Part> {
        let mut out: Vec<Part> = Vec::new();
        let mut put = |key: String, rings: &[(&Mutex<AudioRing>, f64)], gate: &dyn Fn(&Audio) -> Gate, fx: Option<&Fx>| {
            let i = match out.iter().position(|p| p.key == key) {
                Some(i) => i,
                None => {
                    out.push(Part { key: key.clone(), pcm: vec![0f32; frames * 2], peak: 0.0, own: false, holds: false, held: false, pids: Vec::new() });
                    out.len() - 1
                }
            };
            let fx = fx.filter(|f| f.active());
            // What was said while muted stays unheard, also when it is played later.
            let gains = a.gains(from - fx.map_or(0.0, Fx::delay), frames, RATE as f64, gate);
            let p = if let (None, [(_, g)]) = (fx, &gains[..]) {
                st.remove(&key);
                let peak = rings.iter().map(|(ring, lag)| add(ring, *g, from + lag, to + lag, &mut out[i].pcm)).fold(0f32, f32::max);
                if rings.len() > 1 { out[i].pcm.iter().fold(0f32, |m, v| m.max(v.abs())) / 32768.0 } else { peak }
            } else {
                let sh = fx.map_or(0.0, Fx::shift);
                let mut buf = vec![0f32; frames * 2];
                for (ring, lag) in rings {
                    add(ring, 1.0, from + sh + lag, to + sh + lag, &mut buf);
                }
                match fx {
                    Some(fx) => st.entry(key).or_default().run(fx, &mut buf),
                    None => drop(st.remove(&key)),
                }
                let mut peak = 0f32;
                for (n, (first, g)) in gains.iter().enumerate() {
                    let stretch = first * 2..gains.get(n + 1).map_or(frames, |next| next.0) * 2;
                    for (o, s) in out[i].pcm[stretch.clone()].iter_mut().zip(&buf[stretch]) {
                        let v = s * g;
                        *o += v;
                        peak = peak.max(v.abs());
                    }
                }
                peak / 32768.0
            };
            out[i].peak = out[i].peak.max(p);
        };
        put("desktop".into(), &[(&self.desk, 0.0)], &|a| a.desktop.gate(), Some(&a.desktop.fx));
        put("mic".into(), &[(&self.mic, 0.0)], &|a| a.mic.gate(), Some(&a.mic.fx));
        let mut programs: Vec<(String, Vec<u32>, u32, bool)> = Vec::new();
        let procs = self.procs.lock().unwrap();
        for (i, t) in procs.iter().enumerate().filter(|(i, t)| !procs[..*i].iter().any(|o| o.key == t.key)) {
            let of = |a: &Audio| if t.key == "game" { Some(a.game.clone()) } else if t.key == REST { Some(a.rest.clone()) } else if t.key == "web" { Some(a.web.clone()) } else { a.apps.iter().find(|x| file_name(&x.exe).eq_ignore_ascii_case(&t.key)).cloned() };
            let tap = of(a);
            let all: Vec<&ProcTap> = procs[i..].iter().filter(|o| o.key == t.key).collect();
            put(t.key.clone(), &all.iter().map(|o| (&*o.ring, o.lag.lock().unwrap().0)).collect::<Vec<_>>(), &|a| of(a).map(|x| x.gate()).unwrap_or_default(), tap.as_ref().map(|x| &x.fx));
            let from = all.iter().flat_map(|o| o.from.lock().unwrap().clone()).collect();
            programs.push((t.key.clone(), from, t.pid, tap.is_some_and(|x| x.own)));
        }
        drop(procs);
        for (name, ring) in self.inputs.lock().unwrap().iter() {
            fn of<'a>(a: &'a Audio, name: &str) -> Option<&'a Tap> {
                a.inputs.iter().find(|t| t.on && t.device == name)
            }
            put(format!("in:{name}"), &[(ring, 0.0)], &|a| of(a, name).map(Tap::gate).unwrap_or_default(), of(a, name).map(|x| &x.fx));
        }
        for r in self.media.lock().unwrap().iter() {
            let gate = |a: &Audio| a.media.iter().find(|m| m.id == r.media.id && m.on && !m.muted && m.gain.is_finite()).map(|m| Gate { gain: m.gain.clamp(0.0, 2.0), closed: false }).unwrap_or_default();
            put(format!("media:{}", r.media.id), &[(&r.ring, 0.0)], &gate, None);
        }
        let holding = self.holding(a, to);
        if !holding.is_empty() {
            for p in out.iter_mut() {
                p.holds = holding.contains(&p.key);
                p.held = p.key.starts_with("media:") && a.monitor.parts.contains(&p.key);
            }
        }
        for (key, from, pid, own) in programs {
            if let Some(p) = out.iter_mut().find(|p| p.key == key) {
                p.own |= own;
                // Listened to is enough: nobody else playing is known, and not a failure.
                p.pids = if from.is_empty() && (p.peak > 0.0 || key == REST) { vec![pid] } else { from };
            }
        }
        out
    }

    fn mix(&self, a: &Heard<Audio>, from: f64, to: f64, frames: usize, st: &mut FxStates) -> (Vec<f32>, Vec<(String, f32)>) {
        let parts = self.parts(a, from, to, frames, st);
        let acc = sum_parts(&parts, frames, |p| !p.own && !p.held);
        let mut peaks: Vec<(String, f32)> = parts.iter().map(|p| (p.key.clone(), p.peak)).collect();
        peaks.push(("master".into(), acc.iter().fold(0f32, |m, v| m.max(v.abs())) / 32768.0));
        (acc, peaks)
    }

    fn feed(&self, ctl: &Ctl, mut stdin: ChildStdin, base: f64, alive: &AtomicBool, tracks: &[Track]) -> Fed {
        let mut fed = Fed::default();
        let mut from = whole(base);
        let mut st = FxStates::new();
        let mut limiters: Vec<Limiter> = (0..tracks.len().max(1)).map(|_| Limiter::new(FULL)).collect();
        while alive.load(Ordering::SeqCst) && !self.stopped() {
            std::thread::sleep(Duration::from_millis(20));
            // After the PC slept there can be hours to fill: a second at a time.
            let to = self.read_to(util::now_secs()).min(from + 1.0);
            let frames = (sample(to) - sample(from)).max(0) as usize;
            if frames == 0 {
                continue;
            }
            let a = ctl.audio.lock().unwrap().clone();
            let bytes: Vec<u8> = if tracks.is_empty() {
                let mut mixed = self.mix(&a, from, to, frames, &mut st).0;
                limiters[0].run(&mut mixed);
                pcm(&mixed)
            } else {
                let parts = self.parts(&a, from, to, frames, &mut st);
                let mut mixes = track_mixes(&parts, frames, tracks);
                fed.note(&parts, &mixes);
                limiters.iter_mut().zip(&mut mixes).for_each(|(l, m)| l.run(m));
                interleave(&mixes, frames)
            };
            if stdin.write_all(&bytes).is_err() {
                break;
            }
            from = to;
        }
        fed
    }
}

/// The devices to open, each input once however many rows name it. A muted one stays open.
fn wanted_devices(a: &Audio) -> Vec<Device> {
    let own = [("desktop", &a.desktop, true), ("mic", &a.mic, false)].into_iter().filter(|(_, t, _)| t.on);
    let mut out: Vec<Device> = own.map(|(part, t, out)| Device { part, name: t.device.clone(), out }).collect();
    for t in a.inputs.iter().filter(|t| t.on && !t.device.trim().is_empty()) {
        let d = Device { part: "in", name: t.device.clone(), out: t.out };
        if !out.contains(&d) {
            out.push(d);
        }
    }
    out
}

/// The output that was opened, its name and its sample rate. It empties `queue`, which holds sound at that rate.
#[cfg(windows)]
fn play_out(device: &str, queue: Arc<Mutex<VecDeque<i16>>>, failed: Arc<AtomicBool>) -> Option<(cpal::Stream, String, u32)> {
    use cpal::traits::{DeviceTrait, StreamTrait};
    let host = cpal::default_host();
    let dev = crate::audio::open_device(&host, true, device)?;
    let cfg = dev.default_output_config().ok()?;
    let (rate, ch, fmt) = (cfg.sample_rate().0, cfg.channels() as usize, cfg.sample_format());
    let scfg: cpal::StreamConfig = cfg.into();
    let mut primed = false;
    let mut next = move || {
        let mut q = queue.lock().unwrap();
        primed = if primed { q.len() >= 2 } else { q.len() >= rate as usize / 25 * 2 };
        let mut side = || if primed { q.pop_front().unwrap_or(0) as f32 / 32768.0 } else { 0.0 };
        [side(), side()]
    };
    let err = move |_e| failed.store(true, Ordering::Relaxed);
    macro_rules! stream {
        ($t:ty, $conv:expr) => {
            dev.build_output_stream(
                &scfg,
                move |data: &mut [$t], _: &cpal::OutputCallbackInfo| {
                    for f in data.chunks_exact_mut(ch.max(1)) {
                        let lr = next();
                        for (i, s) in f.iter_mut().enumerate() {
                            *s = $conv(if ch == 1 { (lr[0] + lr[1]) * 0.5 } else if i % 2 == 0 { lr[0] } else { lr[1] });
                        }
                    }
                },
                err,
                None,
            )
        };
    }
    let stream = match fmt {
        cpal::SampleFormat::F32 => stream!(f32, |v: f32| v),
        cpal::SampleFormat::I16 => stream!(i16, |v: f32| (v * 32767.0) as i16),
        cpal::SampleFormat::I32 => stream!(i32, |v: f32| (v as f64 * 2_147_483_647.0) as i32),
        _ => return None,
    }
    .ok()?;
    stream.play().ok()?;
    Some((stream, dev.name().unwrap_or_default(), rate))
}
#[cfg(not(windows))]
fn play_out(_device: &str, _queue: Arc<Mutex<VecDeque<i16>>>, _failed: Arc<AtomicBool>) -> Option<((), String, u32)> {
    None
}

fn sum_parts(parts: &[Part], frames: usize, pick: impl Fn(&Part) -> bool) -> Vec<f32> {
    let mut acc = vec![0f32; frames * 2];
    for p in parts.iter().filter(|p| pick(p)) {
        for (o, s) in acc.iter_mut().zip(p.pcm.iter()) {
            *o += *s;
        }
    }
    acc
}

fn track_names(t: &Track, key: &str) -> bool {
    t.parts.iter().any(|p| p.eq_ignore_ascii_case(key) || p.strip_prefix("app:").is_some_and(|x| x.eq_ignore_ascii_case(key)))
}
fn track_has(t: &Track, p: &Part) -> bool {
    track_names(t, &p.key) || (!p.own && t.parts.iter().any(|x| x == "*"))
}

/// Each track's sound. What no track has (a microphone switched on after the recording began, in a file without a
/// mix) goes into the first one, so that it is not lost.
fn track_mixes(parts: &[Part], frames: usize, tracks: &[Track]) -> Vec<Vec<f32>> {
    let loose = |p: &Part| !p.own && !tracks.iter().any(|t| track_has(t, p));
    let twice = |t: &Track, p: &Part| p.held && parts.iter().any(|d| d.holds && track_has(t, d));
    tracks.iter().enumerate().map(|(i, t)| sum_parts(parts, frames, |p| (track_has(t, p) || (i == 0 && loose(p))) && !twice(t, p))).collect()
}

fn interleave(mixes: &[Vec<f32>], frames: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(frames * mixes.len() * 4);
    for f in 0..frames {
        for m in mixes {
            for ch in 0..2 {
                bytes.extend_from_slice(&(m[f * 2 + ch].clamp(-32768.0, 32767.0) as i16).to_le_bytes());
            }
        }
    }
    bytes
}

/// RNNoise's frame: 10 ms of 48 kHz mono.
const DN_FRAME: usize = 480;
/// What the noise suppression holds back: RNNoise answers a frame late, and one frame waits here.
const DN_LAG: f64 = 2.0 * DN_FRAME as f64 / RATE as f64;

#[derive(Default)]
struct FxState {
    mono: Option<Mono>,
    dn: Option<Denoiser>,
    gate_env: f32,
    gate_gain: f32,
    gate_hold: u32,
    comp_env: f32,
    comp_gain: f32,
    lim_gain: f32,
}
type FxStates = std::collections::HashMap<String, FxState>;

struct Denoiser {
    st: Box<nnnoiseless::DenoiseState<'static>>,
    mono: Mono,
    inp: Vec<f32>,
    out: VecDeque<f32>,
}
impl Denoiser {
    fn new() -> Denoiser {
        Denoiser { st: nnnoiseless::DenoiseState::new(), mono: Mono::new(), inp: Vec::with_capacity(DN_FRAME * 2), out: std::iter::repeat_n(0.0, DN_FRAME).collect() }
    }
    fn run(&mut self, buf: &mut [f32]) {
        let mut frame = [0f32; DN_FRAME];
        let mut clean = [0f32; DN_FRAME];
        for f in buf.chunks_exact(2) {
            self.inp.push(self.mono.one(f[0], f[1]));
            if self.inp.len() == DN_FRAME {
                frame.copy_from_slice(&self.inp);
                self.inp.clear();
                self.st.process_frame(&mut clean, &frame);
                self.out.extend(clean.iter().copied());
            }
        }
        for f in buf.chunks_exact_mut(2) {
            let v = self.out.pop_front().unwrap_or(0.0);
            f[0] = v;
            f[1] = v;
        }
    }
}

fn coef(ms: f32) -> f32 {
    (-1.0 / (ms.max(0.01) * RATE as f32 / 1000.0)).exp()
}
fn db_to_amp(db: f32) -> f32 {
    32768.0 * 10f32.powf(db / 20.0)
}

impl FxState {
    fn run(&mut self, fx: &Fx, buf: &mut [f32]) {
        if fx.mono {
            self.mono.get_or_insert_with(Mono::new).run(buf);
        } else {
            self.mono = None;
        }
        if fx.denoise {
            self.dn.get_or_insert_with(Denoiser::new).run(buf);
        } else {
            self.dn = None;
        }
        if fx.gain_db != 0.0 {
            let g = 10f32.powf(fx.gain_db.clamp(-30.0, 30.0) / 20.0);
            buf.iter_mut().for_each(|v| *v *= g);
        }
        if fx.gate {
            let open = db_to_amp(fx.gate_db.clamp(-90.0, 0.0));
            let close = open * 0.5;
            let (fall, up, down) = (coef(50.0), coef(3.0), coef(80.0));
            for f in buf.chunks_exact_mut(2) {
                let x = f[0].abs().max(f[1].abs());
                self.gate_env = x.max(self.gate_env * fall);
                if self.gate_env >= open {
                    self.gate_hold = RATE / 5;
                } else if self.gate_env < close && self.gate_hold > 0 {
                    self.gate_hold -= 1;
                }
                let want = if self.gate_hold > 0 || self.gate_env >= open { 1.0 } else { 0.0 };
                let k = if want > self.gate_gain { up } else { down };
                self.gate_gain = want + (self.gate_gain - want) * k;
                f[0] *= self.gate_gain;
                f[1] *= self.gate_gain;
            }
        }
        if fx.comp {
            let thr = fx.comp_db.clamp(-60.0, 0.0);
            let ratio = fx.comp_ratio.clamp(1.0, 20.0);
            let (att, rel) = (coef(5.0), coef(120.0));
            if self.comp_gain == 0.0 {
                self.comp_gain = 1.0;
            }
            for f in buf.chunks_exact_mut(2) {
                let x = f[0].abs().max(f[1].abs());
                let k = if x > self.comp_env { att } else { rel };
                self.comp_env = x + (self.comp_env - x) * k;
                let level = 20.0 * (self.comp_env.max(1.0) / 32768.0).log10();
                let over = level - thr;
                let want = if over > 0.0 { 10f32.powf(-over * (1.0 - 1.0 / ratio) / 20.0) } else { 1.0 };
                self.comp_gain = want + (self.comp_gain - want) * coef(2.0);
                f[0] *= self.comp_gain;
                f[1] *= self.comp_gain;
            }
        }
        if fx.limit {
            let ceil = db_to_amp(fx.limit_db.clamp(-30.0, 0.0));
            let rel = coef(60.0);
            if self.lim_gain == 0.0 {
                self.lim_gain = 1.0;
            }
            for f in buf.chunks_exact_mut(2) {
                let x = f[0].abs().max(f[1].abs());
                if x * self.lim_gain > ceil {
                    self.lim_gain = ceil / x;
                } else {
                    self.lim_gain = 1.0 + (self.lim_gain - 1.0) * rel;
                }
                f[0] = (f[0] * self.lim_gain).clamp(-ceil, ceil);
                f[1] = (f[1] * self.lim_gain).clamp(-ceil, ceil);
            }
        }
    }
}

fn add(ring: &Mutex<AudioRing>, gain: f32, from: f64, to: f64, acc: &mut [f32]) -> f32 {
    if gain <= 0.0 {
        return 0.0;
    }
    let Some(plan) = ring.lock().unwrap().plan(&[(from, to)]) else { return 0.0 };
    let pcm = plan.read();
    for (o, s) in acc.iter_mut().zip(pcm.data.iter()) {
        *o += *s as f32 * gain;
    }
    pcm.data.iter().fold(0i32, |m, s| m.max((*s as i32).abs())) as f32 * gain / 32768.0
}

pub fn self_test(report_path: &str) {
    let path = PathBuf::from(report_path);
    let _ = std::fs::remove_file(&path);
    let (mut passed, mut failed) = (0u32, 0u32);
    let mut check = |name: &str, ok: bool, detail: String| {
        if ok {
            passed += 1;
        } else {
            failed += 1;
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") });
        }
    };
    let ffmpeg = PathBuf::from("ffmpeg.exe");
    let src = |kind: &str, enc: &str, raw: bool| Source { kind: kind.into(), monitor: 0, fps: 60, cursor: true, width: 1280, height: 720, encoder: enc.into(), raw, ..Default::default() };

    let card = chain(&What::Card, &src("game", "nvenc", false), &ffmpeg);
    check("card: a black picture at the stream's size, paced by the clock", card == "color=c=black:s=1280x720:r=60,realtime,format=nv12", card.clone());
    let card = chain(&What::Card, &src("game", "x264", true), &ffmpeg);
    check("card: plain frames for a scene", card.ends_with("format=bgra"), card.clone());
    let mon = chain(&What::Monitor(7), &src("monitor", "x264", false), &ffmpeg);
    check("monitor: Desktop Duplication, downloaded for x264", mon.starts_with("ddagrab=output_idx=7:framerate=660:draw_mouse=1,fps=60,") && mon.contains("hwdownload"), mon.clone());
    let fits = [fit(2560, 1440, 1920, 1080), fit(3440, 1440, 1920, 1080), fit(1280, 1024, 1920, 1080), fit(1366, 768, 1280, 720), fit(1920, 1080, 1080, 1920)];
    check("screen: kept in shape and centred, as ffmpeg's scale and pad put it", fits == [(1920, 1080, 0, 0), (1920, 804, 0, 138), (1350, 1080, 285, 0), (1280, 720, 0, 0), (1080, 608, 0, 656)], format!("{fits:?}"));
    let scr = |width: u32, height: u32, enc: &str| chain(&What::Screen { index: 1, width, height, hz: 144 }, &src("monitor", enc, false), &ffmpeg);
    let (same, wide, soft) = (scr(2560, 1440, "nvenc"), scr(3440, 1440, "nvenc"), scr(2560, 1440, "x264"));
    check("screen: scaled by Graphics Capture at a refresh divisor, then to the stream's rate", same.starts_with("gfxcapture=monitor_idx=1:max_framerate=3024/20:capture_cursor=1") && same.ends_with(":width=1280:height=720:resize_mode=scale:scale_mode=bicubic,fps=60"), same.clone());
    check("screen: another shape is padded to the stream's size, centred", wide.contains(":width=1280:height=536:") && wide.ends_with(",fps=60,hwdownload,format=bgra,pad=1280:720:0:92,scale=out_color_matrix=bt709:out_range=tv,format=nv12,setparams=color_primaries=bt709:color_trc=bt709"), wide.clone());
    check("screen: downloaded for x264, as BT.709", soft.ends_with(",fps=60,hwdownload,format=bgra,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709"), soft.clone());
    let args = feed_args(&["-filter_complex".into(), "{source},setpts=(RTCTIME-{t0})/(TB*1000000)[v]".into()], &What::Card, &src("game", "nvenc", false), 1_234_567, &ffmpeg);
    check("feeder: the capture and the stream's start are filled in", args[1] == "color=c=black:s=1280x720:r=60,realtime,format=nv12,setpts=(RTCTIME-1234567)/(TB*1000000)[v]", args[1].clone());

    let w = |hwnd: u64, exe: &str, title: &str, minimized: bool, area: u32| WinInfo { hwnd, exe: exe.into(), title: title.into(), minimized, width: area, height: 1, ..Default::default() };
    let wins = vec![w(1, r"C:\a\Notes.exe", "One", false, 10), w(2, r"C:\a\Notes.exe", "Two", false, 99), w(3, r"C:\b\Other.exe", "Two", false, 500)];
    let pick = |hwnd: u64, exe: &str, title: &str| find_window(&wins, &Source { hwnd, exe: exe.into(), title: title.into(), ..Default::default() }).map(|w| w.hwnd);
    check("window: the very window while it is there", pick(1, "notes.exe", "x") == Some(1), String::new());
    check("window: a handle now used by another program is not taken", pick(3, "Notes.exe", "Two") == Some(2), String::new());
    check("window: else the same program's window of that title, else its largest", pick(9, "Notes.exe", "One") == Some(1) && pick(9, "Notes.exe", "") == Some(2), String::new());
    check("window: a program that is not running has none", pick(9, "Gone.exe", "One").is_none(), String::new());

    let ring = |rate: u32, value: i16| {
        let r = Arc::new(Mutex::new(AudioRing::new()));
        r.lock().unwrap().configure(rate, RING_SECS);
        r.lock().unwrap().push(&vec![value; rate as usize * 2], 100.0);
        r
    };
    let (a, b) = (ring(48_000, 1000), ring(48_000, 500));
    let mut acc = vec![0f32; 960 * 2];
    let pa = add(&a, 0.5, 99.5, 99.52, &mut acc);
    add(&b, 2.0, 99.5, 99.52, &mut acc);
    check("meters: a part's peak is after its volume", (pa - 500.0 / 32768.0).abs() < 1e-4, format!("{pa}"));
    check("mix: each part at its own volume", acc.iter().all(|v| (*v - 1500.0).abs() < 1.0), format!("{:?}", &acc[..4]));
    let muted = add(&a, 0.0, 99.5, 99.52, &mut acc);
    let empty = add(&Arc::new(Mutex::new(AudioRing::new())), 1.0, 99.5, 99.52, &mut acc);
    check("meters: a muted or empty part reads 0", muted == 0.0 && empty == 0.0, String::new());
    check("mix: a part at zero, or with nothing captured, adds nothing", acc.iter().all(|v| (*v - 1500.0).abs() < 1.0), String::new());
    let mixer = Mixer {
        desk: Arc::new(Mutex::new(AudioRing::new())),
        mic: Arc::new(Mutex::new(AudioRing::new())),
        procs: Mutex::new(Vec::new()),
        inputs: Mutex::new(vec![("USB Mic".into(), ring(48_000, 800)), ("Gone".into(), ring(48_000, 999))]),
        media: Mutex::new(vec![MediaRun { media: Media { id: "vid-1".into(), file: "a.mp4".into(), on: true, gain: 1.0, looped: true, ..Default::default() }, ring: ring(48_000, 400), stop: Arc::new(AtomicBool::new(false)) }]),
        ..Default::default()
    };
    let a = Audio { inputs: vec![Tap { on: true, gain: 0.5, device: "USB Mic".into(), ..Default::default() }], media: vec![Media { id: "vid-1".into(), on: true, gain: 1.0, ..Default::default() }], ..Default::default() };
    let (mixed, peaks) = mixer.mix(&(&a).into(), 99.5, 99.52, 960, &mut FxStates::new());
    let peak = |k: &str| peaks.iter().find(|(n, _)| n == k).map(|(_, v)| *v).unwrap_or(-1.0);
    check("mix: another input at its volume, and a video file's sound", mixed.iter().all(|v| (*v - 800.0).abs() < 1.0), format!("{:?}", &mixed[..2]));
    check("meters: an input's and a video's own meter", (peak("in:USB Mic") - 400.0 / 32768.0).abs() < 1e-4 && (peak("media:vid-1") - 400.0 / 32768.0).abs() < 1e-4 && peak("in:Gone") == 0.0, format!("{peaks:?}"));
    let parts = mixer.parts(&(&a).into(), 99.5, 99.52, 960, &mut FxStates::new());
    let tr = |t: &str, p: &[&str]| Track { title: t.into(), parts: p.iter().map(|x| x.to_string()).collect() };
    let bytes = interleave(&track_mixes(&parts, 960, &[tr("Mix", &["*"]), tr("USB", &["in:USB Mic"]), tr("Video", &["media:vid-1"]), tr("None", &["app:discord.exe"])]), 960);
    let sample = |i: usize| i16::from_le_bytes([bytes[i * 2], bytes[i * 2 + 1]]);
    check("tracks: each track its own mix, two channels each, side by side", bytes.len() == 960 * 8 * 2 && sample(0) == 800 && sample(1) == 800 && sample(2) == 400 && sample(4) == 400 && sample(6) == 0 && sample(8) == 800, format!("{:?}", (0..8).map(sample).collect::<Vec<_>>()));
    check("tracks: a program by its meter name, with or without app:", track_names(&tr("D", &["app:Discord.exe"]), "discord.exe") && track_names(&tr("D", &["discord.exe"]), "discord.exe") && !track_names(&tr("D", &["mic"]), "desktop"), String::new());
    check("tracks: empty ones are dropped, at most 16", valid_tracks(vec![tr("a", &[]), tr("b", &["mic"])]).len() == 1 && valid_tracks((0..20).map(|_| tr("x", &["*"])).collect()).len() == 16, String::new());
    let program = |key: &str, pid: u32, value: i16| ProcTap { key: key.into(), pid, ring: if value > 0 { ring(48_000, value) } else { Arc::new(Mutex::new(AudioRing::new())) }, stop: Default::default(), done: Default::default(), failed: Default::default(), from: Default::default(), lag: Default::default() };
    let apart = Mixer {
        desk: ring(48_000, 1000),
        mic: ring(48_000, 200),
        procs: Mutex::new(vec![program("game", 7, 300), program("discord.exe", 8, 40), program("discord.exe", 9, 60), program("spotify.exe", 10, 0)]),
        inputs: Mutex::new(Vec::new()),
        media: Mutex::new(Vec::new()),
        ..Default::default()
    };
    let own = |exe: &str, gain: f32| Tap { on: true, gain, exe: exe.into(), own: true, ..Default::default() };
    let on = Tap { on: true, gain: 1.0, ..Default::default() };
    let mut a3 = Audio { desktop: on.clone(), mic: on.clone(), game: own("", 3.0), apps: vec![own("Discord.exe", 1.0), own("Spotify.exe", 1.0)], monitor: Monitor { parts: ["desktop", "game", "discord.exe"].map(String::from).to_vec(), gain: 1.0, device: String::new() }, ..Default::default() };
    let tracks = [tr("Mix", &["*"]), tr("Desktop", &["desktop"]), tr("Microphone", &["mic"]), tr("Game", &["game"]), tr("Discord", &["discord.exe", "discordptb.exe"]), tr("Spotify", &["spotify.exe"])];
    let each = |a: &Audio, tracks: &[Track]| -> Vec<f32> { track_mixes(&apart.parts(&a.into(), 99.5, 99.52, 960, &mut FxStates::new()), 960, tracks).iter().map(|m| m[0].round()).collect() };
    let (stream, meters) = apart.mix(&(&a3).into(), 99.5, 99.52, 960, &mut FxStates::new());
    let master = meters.iter().find(|m| m.0 == "master").map_or(0.0, |m| m.1 * 32768.0);
    check("own: not in the stream's sound, the output's meter or what is listened to", (stream[0] - 1200.0).abs() < 1.0 && (master - 1200.0).abs() < 1.0 && (apart.monitor_mix(&(&a3).into(), 99.5, 99.52, 960, &mut FxStates::new())[0] - 1000.0).abs() < 1.0, format!("{} {master}", stream[0]));
    check("own: each program on its own track at its volume, up to 12 dB, and never in the mix", each(&a3, &tracks) == [1200.0, 1000.0, 200.0, 900.0, 100.0, 0.0], format!("{:?}", each(&a3, &tracks)));
    let mut fed = Fed::default();
    let ps = apart.parts(&(&a3).into(), 99.5, 99.52, 960, &mut FxStates::new());
    fed.note(&ps, &track_mixes(&ps, 960, &tracks));
    let held = Held::of(&tracks, &own_keys(&a3), &fed, &[], true);
    check("own: a program that was refused keeps its track, silent", Held::of(&tracks, &own_keys(&a3), &fed, &["Spotify".into()], true).never.is_empty(), String::new());
    check("own: the end hears which track never got its program, and which are in Desktop too", held == Held { never: vec![(5, "Spotify".into())], in_desktop: vec!["Discord".into()], spare: Vec::new() }, format!("{held:?}"));
    let split = [tr("Mix", &["*"]), tr("Desktop", &["desktop"]), tr("Microphone", &["mic"]), tr("Game", &["game"]), tr("Discord", &["discord.exe"]), tr("Other", &["rest"])];
    let keys: Vec<String> = ["game", "rest", "discord.exe"].map(String::from).to_vec();
    let fed_with = |peaks: &[f32], rest: bool| Fed { programs: [("game", 7), ("discord.exe", 8), ("rest", 0)].into_iter().filter(|p| rest || p.0 != "rest").map(|(k, p)| (k.to_string(), vec![p])).collect(), peaks: peaks.to_vec(), ..Default::default() };
    let ends = |peaks: &[f32], rest: bool, unsplit: &[String], whole: bool| {
        let h = Held::of(&split, &keys, &fed_with(peaks, rest), unsplit, whole);
        (h.spare.join(" "), h.in_desktop.join(" "))
    };
    let (all, game) = ([900.0, 900.0, 0.0, 800.0, 200.0, 300.0], [900.0, 900.0, 0.0, 800.0, 0.0, 0.0]);
    let s = |a: &str, b: &str| (a.to_string(), b.to_string());
    check("separate tracks: Desktop goes when the others hold all of it, silent ones go too", ends(&all, true, &[], true) == s("Desktop", "") && ends(&game, true, &[], true) == s("Desktop Discord Other", ""), format!("{:?} {:?}", ends(&all, true, &[], true), ends(&game, true, &[], true)));
    check("separate tracks: Desktop stays and Other goes when a sound is missing in them", [ends(&all, true, &[], false), ends(&all, true, &["Game".into()], true), ends(&all, false, &[], true)].iter().all(|e| *e == s("Other", "Discord")) && ends(&[900.0, 900.0, 0.0, 0.0, 0.0, 300.0], true, &[], true) == s("Game Discord Other", ""), format!("{:?}", ends(&all, true, &[], false)));
    let note = sound_note(&tracks, &fed, &["Spotify".into()], |pid| (pid == 7).then(|| r"C:\Games\X\game.exe".into()));
    let two = Mixer { desk: ring(48_000, 0), mic: ring(48_000, 0), procs: Mutex::new(vec![program("app.exe", 8, 800), program("app.exe", 9, 800)]), inputs: Mutex::new(Vec::new()), media: Mutex::new(Vec::new()), stop: Arc::new(AtomicBool::new(false)), ..Default::default() };
    let limited = Audio { apps: vec![Tap { exe: "app.exe".into(), fx: Fx { limit: true, limit_db: -30.0, ..Default::default() }, ..on.clone() }], ..Default::default() };
    let loudest = two.mix(&(&limited).into(), 99.5, 99.52, 960, &mut FxStates::new()).0.iter().fold(0f32, |m, v| m.max(*v));
    check("filters: a program's processes are summed first, then filtered once", (loudest - db_to_amp(-30.0)).abs() < 1.0, format!("{loudest}, limit {}", db_to_amp(-30.0)));
    let line = "capturing process 7 (game.exe), process 12 (sound.exe), started by process 3 (steam.exe) after 1 failed attempts";
    check("programs: the processes a capture says it listens to", captured_pids(line) == [7, 12] && captured_pids("process 7 ended").is_empty(), format!("{:?}", captured_pids(line)));
    let quiet = Mixer { desk: ring(48_000, 0), mic: ring(48_000, 0), procs: Mutex::new(vec![program("game", 7, 0)]), inputs: Mutex::new(Vec::new()), media: Mutex::new(Vec::new()), stop: Arc::new(AtomicBool::new(false)), ..Default::default() };
    let never = |m: &Mixer| {
        let mut fed = Fed::default();
        fed.note(&m.parts(&(&a3).into(), 99.5, 99.52, 960, &mut FxStates::new()), &[]);
        !Held::of(&tracks[3..4], &own_keys(&a3), &fed, &[], true).never.is_empty()
    };
    let before = never(&quiet);
    quiet.procs.lock().unwrap()[0].from.lock().unwrap().push(7);
    check("own: a muted game that is captured keeps its track, one that never was does not", before && !never(&quiet), String::new());
    let table: Vec<(u32, u32, String)> = [(1, 0, "explorer.exe"), (10, 1, "App.exe"), (11, 10, "helper.exe"), (12, 11, "app.exe"), (13, 10, "app.exe"), (20, 1, "app.exe"), (30, 31, "app.exe"), (31, 30, "loop.exe")].map(|(a, b, c)| (a, b, c.to_string())).to_vec();
    check("programs: one inside another's tree is not captured a second time", roots_among(&table, "app.exe") == [10, 20, 30], format!("{:?}", roots_among(&table, "app.exe")));
    check("own: the log names each track's program, process and level", note.contains("Game (game.exe 7) -31.2 dB") && note.contains("Discord (discord.exe 8)") && note.ends_with("Spotify silent, could not be separated"), note.clone());
    let alone = [tr("Desktop", &["desktop"]), tr("Game", &["game"])];
    check("tracks: without a mix, what is switched on later goes into the first track, a program of its own does not", each(&a3, &alone) == [1200.0, 900.0], format!("{:?}", each(&a3, &alone)));
    (a3.desktop.on, a3.game.own) = (false, false);
    a3.apps.iter_mut().for_each(|t| t.own = false);
    check("without desktop audio, the game and the programs are in the mix", each(&a3, &tracks)[0] == 200.0 + 2.0 * 300.0 + 100.0, format!("{:?}", each(&a3, &tracks)));
    let twice = Audio { inputs: ["USB Mic", "USB Mic", "Line"].iter().map(|d| Tap { device: d.to_string(), ..on.clone() }).chain([Tap { device: "Off".into(), ..Default::default() }]).collect(), ..Default::default() };
    check("inputs: a device in two rows is opened once", wanted_devices(&twice).iter().map(|d| d.name.as_str()).collect::<Vec<_>>() == ["USB Mic", "Line"], String::new());
    let run_fx = |fx: Fx, value: f32, n: usize| -> Vec<f32> {
        let mut st = FxState::default();
        let mut buf = vec![value; n * 2];
        for c in buf.chunks_mut(1920) {
            st.run(&fx, c);
        }
        buf
    };
    let gate = Fx { gate: true, gate_db: -40.0, ..Default::default() };
    let quiet = run_fx(gate.clone(), 100.0, 48_000);
    let loud = run_fx(gate, 8000.0, 48_000);
    check("filters: the gate shuts out what is quieter than its level, lets louder through", quiet.last().is_some_and(|v| v.abs() < 1.0) && loud.last().is_some_and(|v| (v - 8000.0).abs() < 1.0), format!("{:?} {:?}", quiet.last(), loud.last()));
    let last = |fx: Fx| run_fx(fx, 100.0, 48_000).last().copied().unwrap_or(-1.0);
    let gains = [last(Fx { gain_db: 20.0, ..Default::default() }), last(Fx { gain_db: 90.0, ..Default::default() }), last(Fx { gain_db: -20.0, ..Default::default() }), last(Fx { gain_db: 20.0, gate: true, gate_db: -40.0, ..Default::default() })];
    check("filters: gain makes it louder or quieter, 30 dB at most, before the gate listens", gains.iter().zip([1000.0, 3162.3, 10.0, 1000.0]).all(|(v, want)| (v - want).abs() < 1.0) && Fx { gain_db: -3.0, ..Default::default() }.active(), format!("{gains:?}"));
    let comp = run_fx(Fx { comp: true, comp_db: -18.0, comp_ratio: 4.0, ..Default::default() }, 16384.0, 48_000);
    let want = 16384.0 * 10f32.powf(-(20.0 * 0.5f32.log10() + 18.0) * 0.75 / 20.0);
    check("filters: the compressor takes 3 of every 4 dB over its level", comp.last().is_some_and(|v| (v - want).abs() / want < 0.05), format!("{:?} want {want}", comp.last()));
    let lim = run_fx(Fx { limit: true, limit_db: -6.0, ..Default::default() }, 30000.0, 4800);
    check("filters: the limiter never goes above its level", lim.iter().all(|v| *v <= db_to_amp(-6.0) + 0.5), format!("{:?}", lim.iter().fold(0f32, |m, v| m.max(*v))));
    let mut seed = 1u32;
    let mut noise: Vec<f32> = (0..48_000 * 2).map(|_| {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        ((seed >> 16) as f32 / 32768.0 - 1.0) * 3000.0
    }).collect();
    let rms = |b: &[f32]| (b.iter().map(|v| v * v).sum::<f32>() / b.len().max(1) as f32).sqrt();
    let before = rms(&noise[48_000..]);
    let orig = noise.clone();
    let mut dn = Denoiser::new();
    let len = noise.len();
    for c in noise.chunks_mut(1764) {
        dn.run(c);
    }
    let after = rms(&noise[48_000..]);
    let mut pcm = crate::audio::Pcm { rate: 48_000, data: orig.iter().map(|v| *v as i16).collect() };
    crate::denoise::process(&mut pcm);
    let lag = (DN_LAG * RATE as f64) as usize * 2;
    let diff = rms(&noise[48_000..].iter().zip(pcm.data[48_000 - lag..].iter()).map(|(a, b)| a - *b as f32).collect::<Vec<_>>());
    check("filters: noise suppression as a clip's, same length out, in step", after < before && diff < before / 20.0 && noise.len() == len, format!("{before:.0} -> {after:.0}, off by {diff:.0}"));
    let step = Arc::new(Mutex::new(AudioRing::new()));
    step.lock().unwrap().configure(48_000, RING_SECS);
    step.lock().unwrap().push(&vec![0i16; 48_000], 99.5);
    step.lock().unwrap().push(&vec![1000i16; 48_000], 100.0);
    let dmix = Mixer { desk: Arc::new(Mutex::new(AudioRing::new())), mic: step, procs: Mutex::new(Vec::new()), inputs: Mutex::new(Vec::new()), media: Mutex::new(Vec::new()), stop: Arc::new(AtomicBool::new(false)), ..Default::default() };
    let with_delay = |ms: f32| {
        let a = Audio { mic: Tap { on: true, gain: 1.0, fx: Fx { delay_ms: ms, ..Default::default() }, ..Default::default() }, ..Default::default() };
        dmix.mix(&(&a).into(), 99.6, 99.62, 960, &mut FxStates::new()).0[0]
    };
    check("filters: a delay holds the sound back", (with_delay(0.0) - 1000.0).abs() < 1.0 && with_delay(200.0).abs() < 1.0, format!("{} {}", with_delay(0.0), with_delay(200.0)));
    let a2 = Audio { inputs: vec![Tap { on: true, gain: 1.0, device: "USB Mic".into(), ..Default::default() }], media: vec![Media { id: "vid-1".into(), on: true, gain: 1.0, ..Default::default() }], monitor: Monitor { parts: vec!["in:USB Mic".into()], gain: 0.5, device: String::new() }, ..Default::default() };
    let mon = mixer.monitor_mix(&(&a2).into(), 99.5, 99.52, 960, &mut FxStates::new());
    check("monitor: only the parts it picks, at its volume", mon.iter().all(|v| (*v - 400.0).abs() < 1.0), format!("{:?}", &mon[..2]));
    check("filters: a plugin's filter settings read", serde_json::from_value::<Audio>(json!({ "mic": { "on": true, "gain": 1, "fx": { "denoise": true, "gate": true, "gate_db": -45 } }, "monitor": { "parts": ["mic"], "gain": 1 } })).map(|a| a.mic.fx.denoise && a.mic.fx.gate_db == -45.0 && a.monitor.parts == ["mic"]).unwrap_or(false), String::new());
    check("audio: a plugin's media list reads", serde_json::from_value::<Audio>(json!({ "media": [{ "id": "v", "file": "f.mp4", "on": true, "gain": 1, "loop": true }] })).map(|a| a.media[0].looped).unwrap_or(false), String::new());

    let ctl = Arc::new(Ctl::new(Spec::default()));
    ctl.set_levels(vec![("mic".into(), 0.8)]);
    ctl.set_levels(vec![("mic".into(), 0.1)]);
    check("meters: a quieter peak falls slowly", (ctl.json()["levels"]["mic"].as_f64().unwrap_or(0.0) - 0.78).abs() < 1e-3, ctl.json()["levels"].to_string());
    ctl.update(&json!({ "audio": { "mic": { "on": true, "gain": 0.4 } }, "source": { "kind": "window", "hwnd": 5 } }));
    check("update: the sound and the picture's source change while live", ctl.audio.lock().unwrap().mic.gain == 0.4 && ctl.spec.lock().unwrap().source.hwnd == 5, String::new());
    ctl.update(&json!({ "audio": { "mic": { "on": false } } }));
    check("update: what is not named stays", ctl.spec.lock().unwrap().source.kind == "window" && !ctl.audio.lock().unwrap().mic.on, String::new());
    ctl.update(&json!({ "record": ["-i", "{video}", "out.mp4"] }));
    check("record: arguments that do not name {file} are refused", ctl.spec.lock().unwrap().record.is_empty(), String::new());
    ctl.update(&json!({ "record": ["-i", "{video}", "{file}"], "send": ["-i", "{video}", "-f", "null", "-"], "idle": true }));
    check("record: a recorder and another sender while live", ctl.spec.lock().unwrap().record.len() == 3 && ctl.json()["idle"] == true, ctl.json()["idle"].to_string());
    ctl.update(&json!({ "send": ["no video"] }));
    check("record: a sender that reads no video is refused", ctl.spec.lock().unwrap().send[1] == "{video}", String::new());
    ctl.update(&json!({ "record_ext": "MKV", "record_tracks": [{ "title": "Mix", "parts": ["*"] }, { "title": "x", "parts": [] }] }));
    check("record: its file type and its tracks", ctl.spec.lock().unwrap().record_ext == "mkv" && ctl.spec.lock().unwrap().record_tracks.len() == 1, String::new());
    ctl.update(&json!({ "record": ["-i", "{video}", "{file}"], "record_tracks": [{ "title": "Game", "parts": ["game"] }] }));
    ctl.unsplit.lock().unwrap().extend([("game".to_string(), 7), ("spotify.exe".to_string(), 8)]);
    check("own: open while a recording has a track for it", ctl.on_track("game") && !ctl.on_track("spotify.exe"), String::new());
    check("own: a program that could not be separated is told by its track", ctl.json()["unsplit"] == json!(["Game"]), ctl.json()["unsplit"].to_string());
    ctl.rec.lock().unwrap()["state"] = json!("failed");
    check("own: closed after the recording", !ctl.on_track("game"), String::new());
    *ctl.rec.lock().unwrap() = json!({ "state": "" });
    ctl.update(&json!({ "record_ext": "exe" }));
    check("record: an unknown file type is mp4", ctl.spec.lock().unwrap().record_ext == "mp4", String::new());
    ctl.update(&json!({ "record": [] }));
    check("record: an empty one ends it", ctl.spec.lock().unwrap().record.is_empty() && ctl.json()["record"]["state"] == "", String::new());
    ctl.update(&json!({ "outs": [{ "id": "twitch", "args": ["-i", "{video}", "x"] }, { "id": "twitch", "args": ["-i", "{video}", "y"] }, { "id": "bad id!", "args": ["-i", "{video}"] }, { "id": "kick", "args": ["no video"] }, { "id": "tiktok", "args": ["-i", "{video}"] }], "idle": false }));
    let ids: Vec<String> = ctl.spec.lock().unwrap().outs.iter().map(|o| o.id.clone()).collect();
    check("outs: only usable places, each once", ids == ["twitch", "tiktok"], format!("{ids:?}"));
    ctl.update(&json!({ "texts": { "chat": "hi", "../x": "no" } }));
    check("texts: written by plain names only", std::fs::read_to_string(ctl.text_dir.join("chat.txt")).unwrap_or_default() == "hi" && !ctl.text_dir.join("../x.txt").exists(), String::new());
    ctl.make_texts(&["drawtext=textfile={textdir}/alert.txt:reload=1".to_string()]);
    check("texts: one the feeder reads is made empty", ctl.text_dir.join("alert.txt").exists(), String::new());
    ctl.make_texts(&["-stream_loop".to_string(), "{textpath}/alertimg.png".to_string()]);
    check("images: one the feeder reads starts see-through", std::fs::read(ctl.text_dir.join("alertimg.png")).map(|b| b == CLEAR_PNG).unwrap_or(false), String::new());
    ctl.update(&json!({ "images": { "alertimg": format!("data:image/png;base64,{}", crate::monprev::base64(&CLEAR_PNG[..CLEAR_PNG.len() - 1])), "../y": "iVBORw0KGgo=", "bad": "aGVsbG8=" } }));
    ctl.update(&json!({ "images": { "alertimg": crate::monprev::base64(CLEAR_PNG) } }));
    check("images: written by plain names, PNG only", std::fs::read(ctl.text_dir.join("alertimg.png")).map(|b| b == CLEAR_PNG).unwrap_or(false) && !ctl.text_dir.join("bad.png").exists() && !ctl.text_dir.join("../y.png").exists(), String::new());
    let _ = std::fs::remove_dir_all(&ctl.text_dir);
    check("record: the sound's start on the run's clock", fill("-itsoffset {offset}", 9, 12.3456) == "-itsoffset 12.346" && fill("-{offset}", 9, -1.0) == "-0.000" && fill("{video}", 9, 0.0) == "tcp://127.0.0.1:9", String::new());

    for server in ["rtmps://ingest.global-contribute.live-video.net/app", "rtmps://a.rtmps.youtube.com/live2", "rtmps://fa723fc1b171.global-contribute.live-video.net/app"] {
        let began = Instant::now();
        let met = rtmp::Target::new(server, "no-key").ok_or("no target".to_string()).and_then(|t| rtmp::Conn::dial(&t, &rtmp::About::default(), &|| true).map(|c| c.tear()).map_err(|(why, said)| format!("{}: {said}", why.code())));
        check(&format!("platforms: an encrypted connection to {server}, without going live"), met.is_ok(), format!("{met:?} after {} ms", began.elapsed().as_millis()));
    }

    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{passed} passed, {failed} failed");
    }
}

pub fn rec_test(report_path: &str) {
    let path = PathBuf::from(report_path);
    let _ = std::fs::remove_file(&path);
    let (mut passed, mut failed) = (0u32, 0u32);
    let mut check = |name: &str, ok: bool, detail: String| {
        if ok {
            passed += 1;
        } else {
            failed += 1;
        }
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") });
        }
    };
    let finish = |passed: u32, failed: u32| {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{passed} passed, {failed} failed");
        }
    };
    let pdir = crate::plugins::plugins_dir().join("livetest");
    let _ = std::fs::create_dir_all(&pdir);
    let _ = std::fs::write(pdir.join("plugin.json"), r#"{ "id": "livetest", "name": "Live test", "version": "1.0.0", "description": "", "author": "Glint" }"#);
    let core = Core::new();
    let clips = util::data_dir().join("rec-test-clips");
    let _ = std::fs::remove_dir_all(&clips);
    let _ = std::fs::create_dir_all(&clips);
    {
        let mut s = core.settings.lock().unwrap();
        s.clips_dir = clips.to_string_lossy().into_owned();
        s.sound_volume = 0;
    }
    let Some(ffmpeg) = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg") else {
        check("ffmpeg is there", false, String::new());
        return finish(passed, failed);
    };
    let ffprobe = ffmpeg.with_file_name(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" });
    let ins = |out: &[&str]| -> Vec<String> {
        let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-stats", "-stats_period", "1", "-nostdin", "-copyts", "-f", "s16le", "-ar", "{audio_rate}", "-ac", "2", "-thread_queue_size", "1024", "-itsoffset", "{offset}", "-i", "pipe:0", "-fflags", "+discardcorrupt", "-probesize", "500000", "-analyzeduration", "500000", "-thread_queue_size", "1024", "-f", "mpegts", "-i", "{video}", "-map", "1:v", "-map", "0:a", "-c:v", "copy"]
            .iter()
            .map(|x| x.to_string())
            .collect();
        a.extend(out.iter().map(|x| x.to_string()));
        a
    };
    let stream_file = util::data_dir().join("rec-test-stream.flv");
    let _ = std::fs::remove_file(&stream_file);
    let stream_s = stream_file.to_string_lossy().into_owned();
    let idle = ins(&["-c:a", "copy", "-f", "null", "-"]);
    let live = ins(&["-c:a", "aac", "-b:a", "128k", "-output_ts_offset", "-{offset}", "-flush_packets", "1", "-f", "flv", "-y", &stream_s]);
    let record = ins(&["-c:a", "aac", "-b:a", "128k", "-output_ts_offset", "-{offset}", "-f", "mp4", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-n", "{file}"]);
    let feed: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-filter_complex", "{source},settb=1/90000,setpts=(RTCTIME-{t0})/(TB*1000000)[v]", "-map", "[v]", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "60", "-fps_mode", "vfr", "-f", "mpegts", "-flush_packets", "1", "-muxdelay", "0", "-muxpreload", "0", "pipe:1"]
        .iter()
        .map(|x| x.to_string())
        .collect();
    let media = util::data_dir().join("rec-test-media.mp4");
    let made = util::hidden_cmd(&ffmpeg).args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=15:d=2", "-f", "lavfi", "-i", "sine=f=440:d=2", "-c:v", "libx264", "-c:a", "aac", "-shortest"]).arg(&media).status().map(|s| s.success()).unwrap_or(false);
    check("a test video with sound is made", made, String::new());
    let media_s = media.to_string_lossy().into_owned();
    let spec = json!({ "send": idle, "idle": true, "idle_send": idle, "record": record, "record_folder": "Stream recordings", "feed": feed,
        "source": { "kind": "window", "hwnd": 0, "fps": 30, "width": 320, "height": 180, "encoder": "x264" },
        "audio": { "media": [{ "id": "vid-1", "file": media_s, "on": true, "gain": 1.0, "loop": true }] } });
    let p = match start(&core, "livetest", "rec", spec, true) {
        Ok(p) => p,
        Err(e) => {
            check("the run starts", false, e);
            return finish(passed, failed);
        }
    };
    let ctl = p.live.clone().unwrap();
    let rec = || ctl.rec.lock().unwrap().clone();
    let wait_for = |state: &str, secs: u64| {
        let until = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < until && ctl.rec.lock().unwrap()["state"] != state {
            std::thread::sleep(Duration::from_millis(50));
        }
        ctl.rec.lock().unwrap()["state"] == state
    };
    check("recording only: the recorder takes the picture", wait_for("on", 15), rec().to_string());
    let first = rec()["file"].as_str().unwrap_or("").to_string();
    std::thread::sleep(Duration::from_millis(1500));
    let lv = ctl.json()["levels"]["media:vid-1"].as_f64().unwrap_or(0.0);
    check("a video file's sound is in the mix, with its meter", lv > 0.05, ctl.json()["levels"].to_string());
    check("its file is in the clips folder's Stream recordings", first.contains("Stream recordings") && first.ends_with(".mp4"), first.clone());
    std::thread::sleep(Duration::from_secs(3));
    ctl.update(&json!({ "send": live, "idle": false }));
    std::thread::sleep(Duration::from_secs(4));
    check("going live while recording keeps the same file", rec()["state"] == "on" && rec()["file"] == first.as_str(), rec().to_string());
    check("the stream says it is not idle", !ctl.json()["idle"].as_bool().unwrap_or(true), String::new());
    ctl.update(&json!({ "record": [] }));
    check("an empty record ends the recording", wait_for("done", 15), rec().to_string());
    let probe = |file: &str| -> Vec<(String, f64, f64)> {
        let out = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "stream=codec_type,start_time,duration", "-of", "csv=p=0", file]).output();
        out.map(|o| String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| {
            let f: Vec<&str> = l.split(',').collect();
            Some((f.first()?.to_string(), f.get(1)?.parse().unwrap_or(0.0), f.get(2)?.parse().unwrap_or(0.0)))
        }).collect()).unwrap_or_default()
    };
    let in_step = |s: &[(String, f64, f64)]| {
        let v = s.iter().find(|x| x.0 == "video");
        let a = s.iter().find(|x| x.0 == "audio");
        matches!((v, a), (Some(v), Some(a)) if v.1.abs() < 0.1 && a.1.abs() < 0.1 && (v.2 - a.2).abs() < 0.6 && v.2 > 6.0)
    };
    let s1 = probe(&first);
    let loud = util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-nostats", "-i", &first, "-map", "0:a", "-af", "volumedetect", "-f", "null", "-"]).output().map(|o| String::from_utf8_lossy(&o.stderr).into_owned()).unwrap_or_default();
    let max_db = loud.lines().find_map(|l| l.split("max_volume:").nth(1)).and_then(|v| v.trim().trim_end_matches(" dB").parse::<f64>().ok()).unwrap_or(-99.0);
    check("the recording has the video file's sound", max_db > -30.0, format!("max {max_db} dB"));
    let second_picture = |file: &str| -> f64 {
        let out = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+2", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file]).output();
        out.ok().and_then(|o| String::from_utf8_lossy(&o.stdout).lines().filter_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok()).nth(1)).unwrap_or(99.0)
    };
    check("the first file does not begin with a still picture", second_picture(&first) < 0.15, format!("the second picture comes at {} s", second_picture(&first)));
    check("the first file has picture and sound from 0, in step, across going live", in_step(&s1), format!("{s1:?}"));
    let lib = |file: &str| core.lib.lock().unwrap().clips.iter().find(|c| c.path.eq_ignore_ascii_case(file)).map(|c| (c.folder.clone(), c.duration));
    check("the first file is in the library under Stream recordings", lib(&first).is_some_and(|c| c.0 == "Stream recordings" && c.1 > 5.0), format!("{:?}", lib(&first)));
    ctl.update(&json!({ "record": record.iter().chain(["-metadata".to_string(), "title=two".to_string()].iter()).cloned().collect::<Vec<_>>() }));
    let ok = wait_for("on", 15);
    let second = rec()["file"].as_str().unwrap_or("").to_string();
    check("a new record while live is a new file", ok && second != first && !second.is_empty(), rec().to_string());
    std::thread::sleep(Duration::from_secs(3));
    ctl.update(&json!({ "marker": true }));
    crate::longrec::finish(&core, 15);
    let chapters = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "chapter=id", "-of", "csv=p=0", &second]).output().map_or(0, |o| String::from_utf8_lossy(&o.stdout).lines().filter(|l| !l.trim().is_empty()).count());
    check("quitting Glint finishes and lists the recording, with its marker", lib(&second).is_some() && chapters == 2, format!("{chapters} chapters, {}", rec()));
    let until = Instant::now() + Duration::from_secs(20);
    while p.running.load(Ordering::SeqCst) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    check("stopping the run finishes the recording first", !p.running.load(Ordering::SeqCst) && rec()["state"] == "done", rec().to_string());
    let s2 = probe(&second);
    let v2 = s2.iter().find(|x| x.0 == "video").map(|x| x.2).unwrap_or(0.0);
    let a2 = s2.iter().find(|x| x.0 == "audio").map(|x| x.2).unwrap_or(0.0);
    check("the second file is whole and in step", v2 > 2.0 && (v2 - a2).abs() < 0.6, format!("{s2:?}"));
    check("a file that begins while live does not begin with a still picture", second_picture(&second) < 0.15, format!("the second picture comes at {} s", second_picture(&second)));
    check("the second file is in the library", lib(&second).is_some(), String::new());
    let st = probe(&stream_s);
    check("the stream got picture and sound", st.iter().any(|x| x.0 == "video") && st.iter().any(|x| x.0 == "audio"), format!("{st:?}"));

    let ids = |extra: &str| -> Vec<String> {
        let (graph, maps): (String, Vec<&str>) = if extra.is_empty() {
            ("{source},settb=1/90000,setpts=(RTCTIME-{t0})/(TB*1000000)[v]".into(), vec!["-map", "[v]", "-streamid", "0:256"])
        } else {
            (format!("{{source}},settb=1/90000,setpts=(RTCTIME-{{t0}})/(TB*1000000),split[v][r];[r]{extra}[vr]"), vec!["-map", "[v]", "-map", "[vr]", "-streamid", "0:256", "-streamid", "1:258"])
        };
        let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-filter_complex"].iter().map(|x| x.to_string()).collect();
        a.push(graph);
        a.extend(maps.iter().map(|x| x.to_string()));
        a.extend(["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "60", "-fps_mode", "vfr", "-f", "mpegts", "-flush_packets", "1", "-muxdelay", "0", "-muxpreload", "0", "pipe:1"].iter().map(|x| x.to_string()));
        a
    };
    let by_id = |id: &str, out: &[&str]| -> Vec<String> { ins(out).into_iter().map(|a| if a == "1:v" { format!("1:i:{id}") } else { a }).collect() };
    let fs3 = util::data_dir().join("rec-test-own.flv");
    let _ = std::fs::remove_file(&fs3);
    let fs3_s = fs3.to_string_lossy().into_owned();
    let live3 = by_id("256", &["-c:a", "aac", "-b:a", "128k", "-output_ts_offset", "-{offset}", "-flush_packets", "1", "-f", "flv", "-y", &fs3_s]);
    let idle3 = by_id("256", &["-c:a", "copy", "-f", "null", "-"]);
    let rec3: Vec<String> = {
        let r = by_id("258", &["-filter_complex", "[0:a]asplit=2[s0][s1];[s0]pan=stereo|c0=c0|c1=c1[a0];[s1]pan=stereo|c0=c2|c1=c3[a1]", "-map", "[a0]", "-map", "[a1]", "-c:a", "aac", "-b:a", "128k", "-metadata:s:a:0", "title=Mix", "-metadata:s:a:1", "title=Video", "-output_ts_offset", "-{offset}", "-f", "matroska", "-n", "{file}"]);
        let mut out: Vec<String> = Vec::new();
        let mut i = 0;
        while i < r.len() {
            if r[i] == "-map" && r.get(i + 1).is_some_and(|x| x == "0:a") {
                i += 2;
                continue;
            }
            if r[i] == "-ac" {
                out.push("-ac".into());
                out.push("{audio_channels}".into());
                i += 2;
                continue;
            }
            out.push(r[i].clone());
            i += 1;
        }
        out
    };
    let spec = json!({ "send": idle3, "idle": false, "idle_send": idle3, "feed": ids(""),
        "source": { "kind": "window", "hwnd": 0, "fps": 30, "width": 320, "height": 180, "encoder": "x264" },
        "outs": [{ "id": "wide", "args": live3 }],
        "audio": { "media": [{ "id": "vid-1", "file": media_s, "on": true, "gain": 1.0, "loop": true }] } });
    match start(&core, "livetest", "own", spec, true) {
        Err(e) => check("own picture: the run starts", false, e),
        Ok(p) => {
            let ctl = p.live.clone().unwrap();
            let rec = || ctl.rec.lock().unwrap().clone();
            let wait_for = |state: &str, secs: u64| {
                let until = Instant::now() + Duration::from_secs(secs);
                while Instant::now() < until && ctl.rec.lock().unwrap()["state"] != state {
                    std::thread::sleep(Duration::from_millis(50));
                }
                ctl.rec.lock().unwrap()["state"] == state
            };
            std::thread::sleep(Duration::from_secs(3));
            ctl.update(&json!({ "record": rec3, "record_ext": "mkv", "feed": ids("scale=640:360"),
                "record_tracks": [{ "title": "Mix", "parts": ["*"] }, { "title": "Video", "parts": ["media:vid-1"] }] }));
            check("own picture: the recording starts while live", wait_for("on", 15), rec().to_string());
            let file = rec()["file"].as_str().unwrap_or("").to_string();
            std::thread::sleep(Duration::from_secs(2));
            ctl.update(&json!({ "marker": true }));
            std::thread::sleep(Duration::from_secs(1));
            ctl.update(&json!({ "marker": true }));
            check("markers: counted while it records", rec()["markers"] == 2, rec().to_string());
            std::thread::sleep(Duration::from_secs(2));
            ctl.update(&json!({ "record": [], "feed": ids("") }));
            check("own picture: the recording ends", wait_for("done", 15), rec().to_string());
            let mut rec4: Vec<String> = Vec::new();
            for a in &rec3 {
                rec4.push(a.replace("asplit=2[s0][s1];", "asplit=3[s0][s1][s2];[s2]pan=stereo|c0=c4|c1=c5[a2];"));
                if a == "[a1]" {
                    rec4.extend(["-map", "[a2]", "-metadata:s:a:2", "title=Game"].map(String::from));
                }
            }
            ctl.update(&json!({ "audio": { "desktop": {}, "game": { "on": true, "own": true, "gain": 1 }, "media": [{ "id": "vid-1", "file": media_s, "on": true, "gain": 1.0, "loop": true }] },
                "record": rec4, "record_ext": "mkv", "feed": ids("scale=640:360"), "record_tracks": [{ "title": "Mix", "parts": ["*"] }, { "title": "Video", "parts": ["media:vid-1"] }, { "title": "Game", "parts": ["game"] }] }));
            check("own tracks: a recording with one for the game starts", wait_for("on", 15), rec().to_string());
            std::thread::sleep(Duration::from_secs(2));
            ctl.update(&json!({ "record": [], "feed": ids("") }));
            let ended = wait_for("done", 15);
            check("own tracks: without a game, the end hears that its track is empty", ended && rec()["never"] == json!(["Game"]), rec().to_string());
            std::thread::sleep(Duration::from_secs(2));
            ctl.stop();
            let until = Instant::now() + Duration::from_secs(20);
            while (p.running.load(Ordering::SeqCst) || crate::longrec::at_work()) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(50));
            }
            check("own picture: the file is MKV", file.ends_with(".mkv"), file.clone());
            let ch = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "chapter=start_time:chapter_tags=title", "-of", "csv=p=0", &file]).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
            let starts: Vec<f64> = ch.lines().filter_map(|l| l.split(',').next()?.trim().parse().ok()).collect();
            check("markers: two chapters, about 1 s apart", starts.len() == 2 && (starts[1] - starts[0] - 1.0).abs() < 0.3 && starts[0] > 0.5 && ch.contains("Marker 1"), ch.replace('\n', " | "));
            let info = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "stream=codec_type,width,height,channels:stream_tags=title", "-of", "csv=p=0", &file]).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
            check("own picture: its own size, and two sound tracks with their names", info.contains("video,640,360") && info.matches("audio").count() == 2 && info.contains("Mix") && info.contains("Video"), info.replace('\n', " | "));
            let dur = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", &file]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().unwrap_or(0.0)).unwrap_or(0.0);
            check("own picture: the file is about as long as the recording", dur > 3.5 && dur < 8.0, format!("{dur}"));
            let loud = |m: &str| -> f64 {
                let o = util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-nostats", "-i", &file, "-map", m, "-af", "volumedetect", "-f", "null", "-"]).output().map(|o| String::from_utf8_lossy(&o.stderr).into_owned()).unwrap_or_default();
                o.lines().find_map(|l| l.split("max_volume:").nth(1)).and_then(|v| v.trim().trim_end_matches(" dB").parse::<f64>().ok()).unwrap_or(-99.0)
            };
            check("own picture: both tracks have the video's sound", loud("0:a:0") > -30.0 && loud("0:a:1") > -30.0, format!("{} {}", loud("0:a:0"), loud("0:a:1")));
            let st = probe(&fs3_s);
            let sv = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", &fs3_s]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().unwrap_or(0.0)).unwrap_or(0.0);
            let size3 = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", &fs3_s]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
            check("own picture: the stream went on at its own size the whole time", size3 == "320,180" && sv > 9.0 && st.iter().any(|x| x.0 == "audio"), format!("{st:?} {size3} {sv} s"));
            check("own picture: the file is in the library", lib(&file).is_some(), String::new());
        }
    }

    let font = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf"].into_iter().find(|f| Path::new(f).exists());
    let text = font.map(|f| format!(",drawtext=fontfile={}:textfile={{textdir}}/chat.txt:reload=1:fontsize=14:fontcolor=white:x=4:y=4", f.replace(':', "\\\\:"))).unwrap_or_default();
    let feed2: Vec<String> = vec![
        "-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-filter_complex",
        &format!("{{source}},split[a][b];[a]scale=320:180{text},format=yuv420p,settb=1/90000,setpts=(RTCTIME-{{t0}})/(TB*1000000)[v];[b]scale=180:100,pad=180:320:0:110,format=yuv420p,settb=1/90000,setpts=(RTCTIME-{{t0}})/(TB*1000000)[vv]"),
        "-map", "[v]", "-map", "[vv]", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "30", "-fps_mode", "vfr", "-f", "mpegts", "-flush_packets", "1", "-muxdelay", "0", "-muxpreload", "0", "pipe:1",
    ].into_iter().map(String::from).collect();
    let pick = |n: &str, out: &[&str]| -> Vec<String> { ins(out).into_iter().map(|a| if a == "1:v" { format!("1:v:{n}") } else { a }).collect() };
    let fa = util::data_dir().join("rec-test-a.flv");
    let fb = util::data_dir().join("rec-test-b.flv");
    let _ = std::fs::remove_file(&fa);
    let _ = std::fs::remove_file(&fb);
    let (fa_s, fb_s) = (fa.to_string_lossy().into_owned(), fb.to_string_lossy().into_owned());
    let to = |file: &str, n: &str| pick(n, &["-c:a", "aac", "-b:a", "128k", "-output_ts_offset", "-{offset}", "-flush_packets", "1", "-f", "flv", "-y", file]);
    let bad = to("rtmp://127.0.0.1:9/app/key", "0");
    let idle2 = pick("0", &["-c:a", "copy", "-f", "null", "-"]);
    let spec = json!({ "send": idle2, "idle": false, "idle_send": idle2, "feed": feed2,
        "source": { "kind": "window", "hwnd": 0, "fps": 30, "width": 320, "height": 180, "encoder": "x264", "raw": true },
        "outs": [{ "id": "wide", "args": to(&fa_s, "0") }, { "id": "tall", "args": to(&fb_s, "1") }, { "id": "nowhere", "args": bad }], "retry_secs": 4,
        "texts": { "chat": "first line" }, "audio": {} });
    match start(&core, "livetest", "multi", spec, true) {
        Err(e) => check("several places: the run starts", false, e),
        Ok(p) => {
            let ctl = p.live.clone().unwrap();
            let out_state = |id: &str| ctl.json()["outs"][id]["state"].as_str().unwrap_or("").to_string();
            let wait_out = |id: &str, state: &str, secs: u64| {
                let until = Instant::now() + Duration::from_secs(secs);
                while Instant::now() < until && out_state(id) != state {
                    std::thread::sleep(Duration::from_millis(50));
                }
                out_state(id) == state
            };
            check("several places: the widescreen one goes live", wait_out("wide", "live", 20), ctl.json()["outs"].to_string());
            check("several places: the tall one goes live", wait_out("tall", "live", 10), ctl.json()["outs"].to_string());
            check("several places: one that never gets through gives up, the others go on", wait_out("nowhere", "failed", 20) && out_state("wide") == "live" && out_state("tall") == "live", ctl.json()["outs"].to_string());
            let chat = ctl.text_dir.join("chat.txt");
            check("text files are written for the feeder", std::fs::read_to_string(&chat).unwrap_or_default() == "first line", chat.display().to_string());
            ctl.update(&json!({ "texts": { "chat": "second line\nthird" } }));
            check("a text changes while live", std::fs::read_to_string(&chat).unwrap_or_default() == "second line\nthird", String::new());
            let restarts = ctl.restarts.load(Ordering::Relaxed);
            std::thread::sleep(Duration::from_secs(3));
            ctl.update(&json!({ "outs": [{ "id": "wide", "args": to(&fa_s, "0") }] }));
            std::thread::sleep(Duration::from_secs(2));
            check("a place left out ends and is no longer told", ctl.json()["outs"].get("tall").is_none() && out_state("wide") == "live", ctl.json()["outs"].to_string());
            std::thread::sleep(Duration::from_secs(2));
            check("the picture was not started again by the places", ctl.restarts.load(Ordering::Relaxed) == restarts, String::new());
            ctl.stop();
            let until = Instant::now() + Duration::from_secs(20);
            while p.running.load(Ordering::SeqCst) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(50));
            }
            let size = |file: &str| -> String {
                let out = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file]).output();
                out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
            };
            let (pa, pb) = (probe(&fa_s), probe(&fb_s));
            let has_both = |s: &[(String, f64, f64)]| s.iter().any(|x| x.0 == "video") && s.iter().any(|x| x.0 == "audio");
            check("the widescreen place got the wide picture with sound", has_both(&pa) && size(&fa_s) == "320,180", format!("{pa:?} {}", size(&fa_s)));
            check("the tall place got the tall picture with sound", has_both(&pb) && size(&fb_s) == "180,320", format!("{pb:?} {}", size(&fb_s)));
            check("the text folder is cleaned up", !ctl.text_dir.exists(), String::new());
        }
    }
    let spec = json!({ "send": idle, "idle": false, "idle_send": idle, "feed": feed,
        "source": { "kind": "window", "hwnd": 0, "fps": 30, "width": 320, "height": 180, "encoder": "x264" },
        "outs": [{ "id": "nowhere", "args": ins(&["-c:a", "aac", "-output_ts_offset", "-{offset}", "-f", "flv", "rtmp://127.0.0.1:9/app/key"]) }], "retry_secs": 4, "audio": {} });
    match start(&core, "livetest", "dead", spec, true) {
        Err(e) => check("nowhere to send: the run starts", false, e),
        Ok(p) => {
            let until = Instant::now() + Duration::from_secs(25);
            while p.running.load(Ordering::SeqCst) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(50));
            }
            check("nowhere to send: the run ends by itself", !p.running.load(Ordering::SeqCst), String::new());
        }
    }
    // Nobody ends these, and no window need be open.
    let _ = std::fs::write(clips.join("No folder"), "");
    let nothing = util::sv(&["-hide_banner", "-f", "lavfi", "-i", "no-such-picture", "-f", "mpegts", "pipe:1"]);
    for (name, folder, feed, why) in [("the folder cannot be made", "No folder", &feed, "Could not make the folder"), ("there is never a picture", "Stream recordings", &nothing, "The screen could not be captured")] {
        let spec = json!({ "send": idle, "idle": true, "record": record, "record_folder": folder, "feed": feed,
            "source": { "kind": "window", "hwnd": 0, "fps": 30, "width": 320, "height": 180, "encoder": "x264" }, "audio": {} });
        let before = crate::sound::failed_plays();
        match start(&core, "livetest", "alone", spec, false) {
            Err(e) => check(&format!("by itself: {name}: the run starts"), false, e),
            Ok(p) => {
                let until = Instant::now() + Duration::from_secs(60);
                while p.running.load(Ordering::SeqCst) && Instant::now() < until {
                    std::thread::sleep(Duration::from_millis(50));
                }
                let rec = p.live.as_ref().unwrap().rec.lock().unwrap().clone();
                let heard = crate::sound::failed_plays() - before;
                check(&format!("by itself: {name}: heard once, with the reason"), heard == 1 && rec["state"] == "failed" && rec["note"].as_str().is_some_and(|n| n.starts_with(why)), format!("{heard}, {rec}"));
            }
        }
    }
    let _ = std::fs::remove_dir_all(&pdir);
    finish(passed, failed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sleep_of_the_pc_is_not_made_up_for() {
        assert_eq!(awake(100.0, 100.02), 100.0);
        let from = awake(100.0, 3700.0);
        assert!((3699.97..3700.0).contains(&from), "{from}");
    }

    #[test]
    fn a_look_at_one_picture_has_neither_fades_nor_an_encoder() {
        let args = |fade: &str| ["-c:v", "libvpx-vp9", "-i", "a.webm", "-filter_complex", &format!("[0:v]{fade}scale=2:2[v]"), "-map", "[v]", "-c:v:0", "libx264", "-f", "mpegts", "pipe:1"].map(String::from);
        let one = one_picture(&args("{fade:18:main}")).unwrap().join(" ");
        assert_eq!(one, "-c:v libvpx-vp9 -i a.webm -filter_complex [0:v]scale=2:2[v] -map [v] -frames:v 1 -f framecrc pipe:1");
        assert_eq!(one_picture(&args("")).unwrap().join(" "), one);
        assert_eq!(one_picture(&["-i".into(), "x".into()]), None);
    }

    #[test]
    fn the_picture_is_taken_while_the_recorder_still_starts() {
        let pair = || {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let a = TcpStream::connect(l.local_addr().unwrap()).unwrap();
            (a, l.accept().unwrap().0)
        };
        let (mut feeder, reads) = pair();
        feeder.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
        let kept = keep_reading(vec![7; 10], reads);
        let block: Vec<u8> = (0..1 << 20).map(|i| (i % 251) as u8).collect();
        for _ in 0..40 {
            feeder.write_all(&block).unwrap();
        }
        let (to, mut recorder) = pair();
        let passing = std::thread::spawn(move || pass_on(kept, to));
        drop(feeder);
        let mut got = Vec::new();
        recorder.read_to_end(&mut got).unwrap();
        passing.join().unwrap();
        assert_eq!(got.len(), 10 + 40 * block.len());
        assert!(got[..10] == [7; 10] && got[10..].chunks(block.len()).all(|c| c == block));
    }

    #[test]
    fn a_recording_begins_at_its_first_picture() {
        assert_eq!(recording_starts_at(1.2349, 2.0), 1.234);
        assert_eq!(recording_starts_at(0.0, 0.4), 0.0);
        for lost in [0.5, 90.0] {
            assert_eq!(recording_starts_at(lost, 40.0), 40.0, "the sound of that time is gone, or its clock is another");
        }
    }

    #[test]
    fn a_recorder_gets_every_byte_from_the_first_on() {
        let packet = |fill: u8| {
            let mut p = vec![0x47, 0x41, 0, 0x10, 0, 0, 1, 0xE0, 0, 0, 0x80, 0x80, 5, 0x21, 0, 1, 0x02, 0xBF];
            p.resize(188, fill);
            p
        };
        let pair = || {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            let a = TcpStream::connect(l.local_addr().unwrap()).unwrap();
            (a, l.accept().unwrap().0)
        };
        let ((mut feeder, mut own), (to, mut recorder)) = (pair(), pair());
        own.set_read_timeout(Some(Duration::from_millis(20))).unwrap();
        feeder.write_all(&packet(1)[..100]).unwrap();
        let first = std::thread::spawn(move || first_picture(&mut own, Some(256), &|| true).map(|(head, at)| (head, at, own)));
        std::thread::sleep(Duration::from_millis(60));
        feeder.write_all(&packet(1)[100..]).unwrap();
        let (head, at, own) = first.join().unwrap().unwrap();
        assert!((at - 351.0 / 90_000.0).abs() < 1e-9, "{at}");
        let relay = std::thread::spawn(move || pass_on(keep_reading(head, own), to));
        feeder.write_all(&packet(2)).unwrap();
        drop(feeder);
        relay.join().unwrap();
        let mut got = Vec::new();
        recorder.read_to_end(&mut got).unwrap();
        assert_eq!(got, [packet(1), packet(2)].concat());
        let (_quiet, mut own) = pair();
        assert!(first_picture(&mut own, None, &|| false).is_none(), "stopped before a picture came");
    }

    #[test]
    fn a_run_that_only_records_is_not_a_stream() {
        let recording = Ctl::new(Spec { idle: true, ..Default::default() });
        *recording.rec.lock().unwrap() = json!({ "state": "on" });
        assert!(!recording.streams() && recording.records());
        let live = Ctl::new(Spec::default());
        assert!(live.streams() && !live.records());
        live.stop();
        recording.stop();
        assert!(!live.streams() && !recording.records(), "one that is ending is nothing to ask about");
    }

    #[test]
    fn a_place_is_taken_apart_or_left_to_ffmpeg() {
        let out = |url: &str, map: &str| Out { id: "x".into(), args: ["-map", map, "-f", "flv", url].map(String::from).to_vec(), ..Out::default() };
        let t = out("rtmps://a.example/live2/key?x=1", "1:i:257");
        assert!(t.target().is_some_and(|t| t.tls && t.app == "live2" && t.key == "key?x=1") && t.picture() == 257);
        assert!(out("stream.flv", "1:v:1").target().is_none() && out("rtmp://me:pw@a/app/key", "1:v").target().is_none());
        assert_eq!((out("x", "1:v:1").picture(), out("x", "1:v").picture()), (257, 256));
        let own = Out { server: "rtmp://b/app".into(), key: "k".into(), pid: 257, ..Out::default() };
        assert!(own.target().is_some_and(|t| t.host == "b") && own.picture() == 257);
    }

    #[test]
    fn an_update_keeps_a_place_without_telling_its_key_again() {
        let ctl = Ctl::new(Spec { outs: vec![Out { id: "a".into(), server: "rtmp://b/app".into(), key: "k".into(), ..Out::default() }], ..Spec::default() });
        let ids = |ctl: &Ctl| ctl.spec.lock().unwrap().outs.iter().map(|o| (o.id.clone(), o.key.clone())).collect::<Vec<_>>();
        let ctl = Arc::new(ctl);
        ctl.update(&json!({ "outs": [{ "id": "a", "keep": true }, { "id": "gone", "keep": true }, { "id": "c", "server": "rtmp://c/app", "key": "x" }] }));
        assert_eq!(ids(&ctl), [("a".into(), "k".into()), ("c".into(), "x".into())]);
        assert!(!ctl.json().to_string().contains("rtmp"));
    }

    #[test]
    fn one_sound_for_all_platforms() {
        let ctl = Ctl::new(Spec::default());
        assert_eq!([ctl.may_sound(false), ctl.may_sound(false), ctl.may_sound(true), ctl.may_sound(true)], [true, false, true, false]);
    }

    /// The picture of a chain from where it is in memory, with colour patches for the capture, as a player shows it.
    #[test]
    fn an_encoder_of_another_card_gets_the_pictures_through_the_memory() {
        let (intel, nvidia, amd) = (0x8086, 0x10de, 0x1002);
        for (encoder, card, other) in [("nvenc", nvidia, false), ("nvenc", intel, true), ("nvenc", amd, true), ("amf", nvidia, true), ("amf", amd, false), ("qsv", intel, false), ("qsv", nvidia, true), ("x264", intel, false)] {
            assert_eq!(made_by_another(encoder, Some(&card)), other, "{encoder} {card:x}");
        }
        assert!(!made_by_another("nvenc", None), "a card nobody knows is tried as it is");
        let ffmpeg = Path::new("ffmpeg");
        let (width, height) = win::monitors_recent().first().map_or((1920, 1080), |m| (m.width, m.height));
        let s = Source { fps: 60, width, height, encoder: "nvenc".into(), ..Default::default() };
        for what in [What::Monitor(0), What::Window(7), What::Screen { index: 0, width: width * 2, height: height * 2, hz: 60 }] {
            assert!(!chain(&what, &s, ffmpeg).contains("hwdownload"));
            let through = chain(&what, &Source { memory: true, ..s.clone() }, ffmpeg);
            assert!(through.contains(",hwdownload,format=bgra,scale=out_color_matrix=bt709:out_range=tv,format=nv12,"), "{through}");
        }
        assert!(!chain(&What::Monitor(0), &Source { memory: true, encoder: "qsv".into(), ..s }, ffmpeg).contains("hwmap"));
    }

    fn patches(chain: &str) -> Option<(Vec<[u8; 3]>, String)> {
        let (_, tail) = chain.split_once("hwdownload,")?;
        let file = std::env::temp_dir().join(format!("glint-colours-{}-{}.ts", std::process::id(), tail.len()));
        let graph = format!("color=c=0xff0000:s=640x360:r=30:d=0.2,format=bgra,drawbox=x=160:y=0:w=160:h=360:color=0x00c800:t=fill,drawbox=x=320:y=0:w=160:h=360:color=0x0000ff:t=fill,drawbox=x=480:y=0:w=160:h=360:color=0x567d46:t=fill,{tail}[v]");
        let ok = |c: &mut std::process::Command| c.stdin(Stdio::null()).output().ok().filter(|o| o.status.success());
        ok(std::process::Command::new("ffmpeg").args(["-v", "error", "-y", "-filter_complex", &graph, "-map", "[v]", "-c:v", "libx264", "-crf", "4", "-pix_fmt", "yuv420p"]).arg(&file))?;
        let tags = ok(std::process::Command::new("ffprobe").args(["-v", "error", "-select_streams", "v", "-show_entries", "stream=color_range,color_space,color_primaries,color_transfer", "-of", "default=nk=1:nw=1"]).arg(&file))?;
        let shown = ok(std::process::Command::new("ffmpeg").args(["-v", "error", "-i"]).arg(&file).args(["-frames:v", "1", "-vf", "scale=in_color_matrix=bt709:in_range=tv,format=rgb24", "-f", "rawvideo", "-"]))?;
        let _ = std::fs::remove_file(&file);
        Some(((0..4).map(|i| (180 * 640 + 80 + i * 160) * 3).map(|at| [shown.stdout[at], shown.stdout[at + 1], shown.stdout[at + 2]]).collect(), String::from_utf8_lossy(&tags.stdout).split_whitespace().take(4).collect::<Vec<_>>().join(" ")))
    }

    #[test]
    fn a_plain_screen_has_the_colours_players_expect() {
        for enc in ["x264", "nvenc", "amf", "qsv"] {
            let s = Source { fps: 30, width: 640, height: 360, encoder: enc.into(), ..Source::default() };
            let all = [What::Window(5), What::Screen { index: 0, width: 640, height: 360, hz: 60 }, What::Screen { index: 0, width: 640, height: 340, hz: 60 }];
            for (what, c) in all.iter().map(|w| (w, chain(w, &s, Path::new("ffmpeg")))).filter(|(_, c)| c.contains("hwdownload")) {
                let Some((got, tags)) = patches(&c.replace("pad=640:360:0:10", "crop=640:340:0:0,pad=640:360:0:10")) else { return eprintln!("no ffmpeg here") };
                let right = [[255u8, 0, 0], [0, 200, 0], [0, 0, 255], [86, 125, 70]];
                assert!(got.iter().zip(right).all(|(a, b)| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 4)), "{enc} {what:?}: {got:?}");
                assert_eq!(tags, "tv bt709 bt709 bt709", "{enc} {what:?}");
            }
        }
    }

    #[test]
    fn a_screen_of_another_shape_is_told_from_a_rounded_canvas() {
        assert!(other_shape(1280, 960, 1920, 1080) && other_shape(3440, 1440, 1920, 1080) && other_shape(1080, 1920, 1920, 1080));
        assert!(!other_shape(2560, 1440, 1920, 1080) && !other_shape(1366, 768, 1280, 720) && !other_shape(1366, 768, 852, 480) && !other_shape(1920, 1080, 1920, 1080));
    }

    #[test]
    fn a_recording_keeps_the_pc_awake_as_a_stream_does() {
        let out = Out { id: "a".into(), ..Out::default() };
        let awake = |idle: bool, outs: &[Out], record: &[&str]| needs_awake(&Spec { idle, outs: outs.to_vec(), record: util::sv(record), ..Spec::default() });
        assert!(awake(true, &[], &["{file}"]) && awake(false, &[out.clone()], &[]));
        assert!(!awake(true, &[out], &[]) && !awake(false, &[], &[]));
    }

    #[test]
    fn only_a_send_that_goes_somewhere_is_a_place() {
        let s = |send: &[&str]| Spec { send: send.iter().map(|x| x.to_string()).collect(), outs: vec![Out { id: "a".into(), ..Out::default() }], ..Spec::default() };
        assert_eq!(places(&s(&["-f", "null", "-"])).len(), 1);
        assert_eq!(places(&s(&["{video}", "-f", "flv", "x"])).len(), 2);
    }
    #[test]
    fn a_mute_and_push_to_talk_act_on_the_sound_of_their_own_time() {
        let ring = |level: i16| {
            let r = Arc::new(Mutex::new(AudioRing::new()));
            r.lock().unwrap().configure(RATE, RING_SECS);
            r.lock().unwrap().push(&vec![level; 4 * RATE as usize * 2], 104.0);
            r
        };
        let mixer = Mixer { desk: ring(100), mic: ring(1000), procs: Mutex::new(Vec::new()), inputs: Mutex::new(Vec::new()), media: Mutex::new(Vec::new()), stop: Arc::new(AtomicBool::new(false)), ..Default::default() };
        let tap = Tap { on: true, gain: 1.0, ..Default::default() };
        let mix = |mic: Tap, muted: bool| Audio { desktop: Tap { muted, ..tap.clone() }, mic, ..Default::default() };
        // The level of each hundredth of a second between 101 and 103, mixed in blocks as `sounds` does.
        let levels = |a: &Heard<Audio>| -> Vec<i32> {
            let mut st = FxStates::new();
            (0..100).flat_map(|i| {
                let from = 101.0 + i as f64 * 0.02;
                let m = mixer.mix(a, from, from + 0.02, 960, &mut st).0;
                [m[480].round() as i32, m[1440].round() as i32]
            }).collect()
        };
        let runs = |l: Vec<i32>| l.iter().enumerate().filter(|(i, v)| *i == 0 || l[i - 1] != **v).map(|(i, v)| (i, *v)).collect::<Vec<_>>();

        let up = Tap { closed: true, ..tap.clone() };
        let mut talk = Heard::new(mix(up.clone(), false));
        talk.change(101.5, mix(tap.clone(), false));
        talk.change(102.0, mix(up.clone(), false));
        assert_eq!(runs(levels(&talk)), [(0, 100), (50, 1100), (120, 100)], "the key, its last word, and an even desktop");
        assert!(wanted_devices(&talk) == wanted_devices(&mix(tap.clone(), true)), "no key opens or closes a device");

        let mut muted = Heard::new(mix(tap.clone(), false));
        muted.change(101.25, mix(tap.clone(), true));
        muted.change(102.25, mix(Tap { muted: true, ..tap.clone() }, false));
        assert_eq!(runs(levels(&muted)), [(0, 1100), (25, 1000), (125, 100)]);

        let late = |t: Tap| Tap { fx: Fx { delay_ms: 500.0, ..Default::default() }, ..t };
        let mut held_back = Heard::new(mix(late(tap.clone()), true));
        held_back.change(101.0, mix(late(Tap { muted: true, ..tap.clone() }), true));
        held_back.change(101.5, mix(late(tap.clone()), true));
        assert_eq!(runs(levels(&held_back)), [(0, 1000), (50, 0), (100, 1000)], "a delayed microphone is muted for what was said then");
    }

    #[test]
    fn a_window_is_asked_for_more_than_it_needs() {
        let s = Source { kind: "window".into(), fps: 60, width: 1280, height: 720, encoder: "nvenc".into(), ..Source::default() };
        let feed: Vec<String> = ["-filter_complex", "{source},settb=1/90000[v]", "-map", "[v]", "-c:v", "h264_nvenc", "-b:v", "{kbps:6000}k", "pipe:1"].map(String::from).to_vec();
        // No such window: 60 Hz is taken for its monitor.
        let args = feed_args(&feed, &What::Window(5), &s, 0, Path::new("ffmpeg"));
        assert!(args[1].starts_with("gfxcapture=hwnd=5:max_framerate=1260/20:"), "{args:?}");
        assert_eq!(args[2..], ["-enc_time_base", "1/60", "-map", "[v]", "-c:v", "h264_nvenc", "-b:v", "{kbps:6300}k", "pipe:1"].map(String::from));
    }

    #[test]
    fn a_window_in_a_scene_is_captured_by_a_program_of_its_own() {
        let s = Source { kind: "window".into(), fps: 60, width: 1280, height: 721, encoder: "nvenc".into(), raw: true, ..Source::default() };
        let args = feed_args(&["-filter_complex".into(), "{source},scale=1280:720[v]".into(), "-b:v".into(), "{kbps:6000}k".into()], &What::Steady(5), &s, 0, Path::new("ffmpeg"));
        assert_eq!((crate::steady::named(&args), args[3].as_str()), (Some("5x1260x20c0"), "{kbps:6000}k"));
        assert!(args[1].contains("video_size=1280x720"), "{args:?}");
        let capture = steady_chain(5, &s, Path::new("ffmpeg"));
        assert!(capture.starts_with("gfxcapture=hwnd=5:max_framerate=1260/20:") && capture.contains(":width=1280:height=720:") && capture.contains("hwdownload,format=bgra"), "{capture}");
        // For an ffmpeg whose Graphics Capture repeats a still picture by itself.
        assert!(chain(&What::Window(5), &s, Path::new("ffmpeg")).starts_with("gfxcapture=hwnd=5:max_framerate=60:"));
        let alone = |encoder: &str| chain(&What::Steady(5), &Source { raw: false, encoder: encoder.into(), ..s.clone() }, Path::new("ffmpeg"));
        assert!(alone("x264").ends_with(",format=yuv420p") && alone("nvenc").ends_with(":color_trc=bt709"), "{}", alone("x264"));
    }

    #[test]
    fn sound_leaves_the_mix_as_it_was_heard() {
        use crate::samples::tests::{heard, tone};
        let left = |m: &[f32]| m.chunks_exact(2).map(|f| f[0] as f64).collect::<Vec<_>>();
        for freq in [100.0, 1_000.0, 10_000.0, 18_000.0] {
            let sound = tone(freq, RATE, 16_000.0);
            let mixer = Mixer::default();
            for ring in [&mixer.desk, &mixer.mic] {
                let mut ring = ring.lock().unwrap();
                ring.configure(RATE, RING_SECS);
                (0..500).for_each(|k| ring.push(&(k * 480..(k + 1) * 480).flat_map(|i| [sound(i).round() as i16; 2]).collect::<Vec<_>>(), 100.123_456 + k as f64 / 100.0));
            }
            let tap = Tap { on: true, gain: 0.5, ..Default::default() };
            let late = Tap { fx: Fx { delay_ms: 50.0, ..Default::default() }, ..tap.clone() };
            let a = Audio { desktop: tap, mic: late, ..Default::default() };
            let (mut st, mut from, mut out) = (FxStates::new(), whole(100.5), Vec::new());
            for block in [0.020_01, 0.021_3, 0.020_7, 0.033_333].iter().cycle().take(150) {
                let to = whole(from + block);
                out.extend(left(&mixer.mix(&(&a).into(), from, to, (sample(to) - sample(from)) as usize, &mut st).0));
                from = to;
            }
            let (level, clean) = heard(&out, freq);
            assert!((level / 16_000.0 - 1.0).abs() < 0.001 && clean > 80.0, "{freq} Hz: level {level}, everything else only {clean:.0} dB lower");
        }
    }

    #[test]
    fn monitored_sound_is_in_the_mix_once() {
        let ring = |level: i16| {
            let r = Arc::new(Mutex::new(AudioRing::new()));
            r.lock().unwrap().configure(RATE, RING_SECS);
            r.lock().unwrap().push(&vec![level; 5 * RATE as usize * 2], 105.0);
            r
        };
        let run = |id: &str, level: i16| MediaRun { media: Media { id: id.into(), ..Default::default() }, ring: ring(level), stop: Default::default() };
        let mixer = Mixer { desk: ring(1000), mic: ring(100), media: Mutex::new(vec![run("alert", 10), run("video", 1)]), ..Default::default() };
        *mixer.outs.lock().unwrap() = vec![("desktop".into(), "Speakers".into())];
        let on = Tap { on: true, gain: 1.0, ..Default::default() };
        let media = |id: &str| Media { id: id.into(), on: true, gain: 1.0, ..Default::default() };
        let a = Audio {
            desktop: on.clone(),
            mic: on.clone(),
            media: vec![media("alert"), media("video")],
            monitor: Monitor { parts: ["desktop", "mic", "media:alert"].map(String::from).to_vec(), gain: 1.0, device: String::new() },
            ..Default::default()
        };
        let at = |a: &Audio, from: f64| {
            let (a, to) = (a.into(), from + 0.02);
            let tr = |p: &[&str]| Track { title: String::new(), parts: p.iter().map(|x| x.to_string()).collect() };
            let tracks = [tr(&["*"]), tr(&["desktop"]), tr(&["mic"]), tr(&["media:alert"])];
            let mixes = track_mixes(&mixer.parts(&a, from, to, 960, &mut FxStates::new()), 960, &tracks);
            (mixer.mix(&a, from, to, 960, &mut FxStates::new()).0[0], mixer.monitor_mix(&a, from, to, 960, &mut FxStates::new())[0], mixes.iter().map(|m| m[0]).collect::<Vec<_>>())
        };
        let plays = |device: &str| *mixer.playing.lock().unwrap() = Some(Playing { device: device.into(), since: 102.0 });

        assert_eq!(at(&a, 101.0), (1111.0, 1110.0, vec![1111.0, 1000.0, 100.0, 10.0]), "nothing is played yet");
        plays("Headphones");
        assert_eq!(at(&a, 103.0), (1111.0, 1110.0, vec![1111.0, 1000.0, 100.0, 10.0]), "another output than Desktop's: all of it is heard");
        plays("Speakers");
        assert_eq!(at(&a, 101.0).0, 1111.0, "from before the monitor played");
        assert_eq!(at(&a, 103.0), (1101.0, 10.0, vec![1101.0, 1000.0, 100.0, 10.0]), "the alert comes with Desktop, and Desktop and the voice are not played into it");
        let muted = Audio { desktop: Tap { muted: true, ..on.clone() }, ..a.clone() };
        assert_eq!((at(&muted, 103.0).0, at(&muted, 103.0).1), (111.0, 110.0), "Desktop is muted: nothing comes with it");
        let silent = Audio { monitor: Monitor { gain: 0.0, ..a.monitor.clone() }, ..a.clone() };
        assert_eq!(at(&silent, 103.0).0, 1111.0, "the monitor is turned down");

        *mixer.outs.lock().unwrap() = vec![("in:Speakers".into(), "Speakers".into())];
        *mixer.inputs.lock().unwrap() = vec![("Speakers".into(), ring(5000))];
        let split = Audio { desktop: Tap::default(), inputs: vec![Tap { device: "Speakers".into(), out: true, ..on }], ..a };
        assert_eq!((at(&split, 103.0).0, at(&split, 103.0).1), (5101.0, 10.0), "an output added as an input is the same");
    }

    #[test]
    fn monitored_sound_is_played_at_its_own_time_where_it_is_recorded() {
        let mixer = Mixer { media: Mutex::new(vec![MediaRun { media: Media { id: "v".into(), ..Default::default() }, ring: Arc::new(Mutex::new(AudioRing::new())), stop: Default::default() }]), ..Default::default() };
        {
            let ring = mixer.media.lock().unwrap()[0].ring.clone();
            let mut ring = ring.lock().unwrap();
            ring.configure(RATE, RING_SECS);
            ring.push(&vec![0; RATE as usize * 2], 101.0);
            ring.push(&vec![700; RATE as usize * 2], 102.0);
        }
        *mixer.outs.lock().unwrap() = vec![("desktop".into(), "Speakers".into())];
        *mixer.playing.lock().unwrap() = Some(Playing { device: "Speakers".into(), since: 0.0 });
        let a = Audio { desktop: Tap { on: true, gain: 1.0, ..Default::default() }, media: vec![Media { id: "v".into(), on: true, gain: 1.0, ..Default::default() }], monitor: Monitor { parts: vec!["media:v".into()], gain: 1.0, ..Default::default() }, ..Default::default() };
        // The monitor's block that begins 0.3 s before the sound is heard 0.3 s after it: at the sound's own time.
        let from = 101.0 - MONITOR_AHEAD;
        assert_eq!(mixer.monitor_mix(&(&a).into(), from - 0.02, from, 960, &mut FxStates::new())[1919], 0.0);
        assert_eq!(mixer.monitor_mix(&(&a).into(), from, from + 0.02, 960, &mut FxStates::new())[0], 700.0);
    }

    #[test]
    fn a_late_piece_makes_the_mix_wait_longer_and_loses_nothing_after_that() {
        let mixer = Mixer::default();
        let near = |now: f64, behind: f64| assert!((now - mixer.read_to(now) - behind).abs() < 0.0011, "{}", now - mixer.read_to(now));
        near(100.0, 0.25);
        mixer.mic.lock().unwrap().came(0.12);
        near(100.0, 0.25);
        mixer.mic.lock().unwrap().came(0.4);
        near(100.0, 0.45);
        *mixer.mic.lock().unwrap() = AudioRing::new();
        near(200.0, 0.45);
        mixer.desk.lock().unwrap().came(1.5);
        near(300.0, 0.6);
    }

    #[test]
    fn mono_and_a_microphone_brought_forward() {
        let mixer = Mixer::default();
        {
            let mut mic = mixer.mic.lock().unwrap();
            mic.configure(RATE, RING_SECS);
            mic.push(&vec![0; RATE as usize * 2], 101.0);
            mic.push(&[1000, 0].repeat(RATE as usize), 102.0);
        }
        let mix = |fx: Fx, from: f64| {
            let a = Audio { mic: Tap { on: true, gain: 1.0, fx, ..Default::default() }, ..Default::default() };
            let (mut st, mut m) = (FxStates::new(), Vec::new());
            (0..10).for_each(|i| m = mixer.mix(&(&a).into(), from + i as f64 / 50.0, from + (i + 1) as f64 / 50.0, 960, &mut st).0);
            (m[1918].round(), m[1919].round())
        };
        assert_eq!(mix(Fx::default(), 101.2), (1000.0, 0.0));
        assert_eq!(mix(Fx { mono: true, ..Default::default() }, 101.2), (1000.0, 1000.0));
        let click = |delay_ms: f32, from: f64| mix(Fx { delay_ms, ..Default::default() }, from - 0.18).0;
        assert_eq!((click(-150.0, 100.83), click(-150.0, 100.85)), (0.0, 1000.0));
        assert_eq!((click(-900.0, 100.83), click(-900.0, 100.85)), (0.0, 1000.0), "never more than the mix waits");
    }
}
