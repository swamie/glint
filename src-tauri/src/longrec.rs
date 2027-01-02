use crate::core::Core;
use crate::recorder::{Fresh, Gop};
use crate::recend::{self, Room, Stall, Taken};
use crate::samples::{whole, RATE};
use crate::settings::Settings;
use crate::tracks::{self, Heard, Kind, Source, Track, MIX};
use crate::util;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

/// The recording's clock starts here in the stream (seconds), so that no timestamp is ever negative
/// (a decode time a little before the first picture's); `-output_ts_offset` brings the file to 0.
const BASE: f64 = 10.0;
const AUDIO_DELAY: f64 = 0.3;
/// Once a piece of sound came later than that, the recording reads later too, up to this.
const MOST_DELAY: f64 = 1.0;
/// Each track begins with this much silence (frames), sent as soon as ffmpeg connects: ffmpeg 8 reads from
/// one input before it connects to the next, and there is no sound to send before all are connected.
const LEAD: usize = 4096;
const TS: usize = 188;
const VIDEO_PID: u16 = 0x100;
const WRAP: u64 = 1 << 33;

/// How often a program's output is asked for while it is recorded, and over which time.
const LOOK_EVERY: f64 = 5.0;
const LOOK_BACK: f64 = 15.0;

/// One that the player stops this soon has no picture yet, and that is no failure.
const AT_ONCE: Duration = Duration::from_secs(3);

struct Run {
    stop: AtomicBool,
    /// The player stopped it.
    asked: AtomicBool,
    base: Mutex<Option<f64>>,
    end: Mutex<Option<f64>>,
    markers: Mutex<Vec<f64>>,
    state: Mutex<Value>,
    presses: Arc<Presses>,
    split_at: Mutex<Option<f64>>,
    /// Where the piece of picture being written ends. The sound has to reach it even past a split:
    /// ffmpeg stops reading the picture when the sound falls behind.
    picture_to: Mutex<f64>,
    /// Where the newest piece of picture begins.
    picture_at: Mutex<f64>,
    next: Mutex<Option<Arc<Run>>>,
    resume: Mutex<Option<(u32, f64)>>,
    waiting: AtomicBool,
    /// The one that a split takes over from. It goes on until its picture gets there.
    before: Option<Weak<Run>>,
}

/// A picture that moves begins a new piece within this time (seconds), and one that is known of later is too late.
const MOVES_WITHIN: f64 = 1.5;
const KNOWN_WITHIN: f64 = 2.0;

/// When Pause and Resume were pressed, in turn. A recording and the one that a split began share them:
/// until the picture gets to the split, a press is for both.
#[derive(Default)]
struct Presses(Mutex<Vec<f64>>);

impl Presses {
    /// Whether it is paused now.
    fn press(&self) -> bool {
        let mut all = self.0.lock().unwrap();
        all.push(util::now_secs());
        all.len() % 2 == 1
    }
    fn paused(&self) -> bool {
        self.0.lock().unwrap().len() % 2 == 1
    }
    /// The picture has a piece that begins at `at`, and the one before began at `before`. A recording goes on after
    /// Resume with the first piece, so that no picture stands still under the sound, but at the press on a still screen.
    fn picture(&self, before: f64, at: f64) {
        let now = util::now_secs();
        for resumed in self.0.lock().unwrap().iter_mut().skip(1).step_by(2) {
            if before < *resumed && *resumed < at && at < *resumed + MOVES_WITHIN && now < *resumed + KNOWN_WITHIN {
                *resumed = at;
            }
        }
    }
    /// Where the sound has to wait until it is known with what the recording goes on.
    fn open_until(&self, picture: f64) -> f64 {
        let all = self.0.lock().unwrap();
        all.last().copied().filter(|t| all.len() % 2 == 0 && picture < *t && util::now_secs() < *t + KNOWN_WITHIN).unwrap_or(f64::INFINITY)
    }
    /// What is recorded from `base` on, without the pauses.
    fn spans(&self, base: f64) -> Vec<(f64, f64)> {
        let mut edges = vec![f64::NEG_INFINITY];
        edges.extend(self.0.lock().unwrap().iter());
        edges.push(f64::INFINITY);
        edges.chunks_exact(2).map(|e| (e[0].max(base), e[1])).filter(|(a, b)| a < b).collect()
    }
}

impl Run {
    fn new(before: Option<&Arc<Run>>) -> Run {
        Run {
            stop: AtomicBool::new(false),
            asked: AtomicBool::new(false),
            base: Mutex::new(None),
            end: Mutex::new(None),
            markers: Mutex::new(Vec::new()),
            state: Mutex::new(json!({ "state": "starting", "started": util::unix_ms() })),
            presses: before.map(|b| b.presses.clone()).unwrap_or_default(),
            split_at: Mutex::new(None),
            picture_to: Mutex::new(f64::NEG_INFINITY),
            picture_at: Mutex::new(f64::NEG_INFINITY),
            next: Mutex::new(None),
            resume: Mutex::new(None),
            waiting: AtomicBool::new(before.is_some()),
            before: before.map(Arc::downgrade),
        }
    }
    fn rec_time(&self, t: f64) -> f64 {
        let base = *self.base.lock().unwrap();
        base.map_or(0.0, |base| rec_time(&self.presses.spans(base), t))
    }
}

fn rec_time(spans: &[(f64, f64)], t: f64) -> f64 {
    spans.iter().take_while(|(a, _)| *a < t).map(|(a, b)| t.min(*b) - a).sum()
}

static WRITING: AtomicUsize = AtomicUsize::new(0);

/// Glint waits for a recording that still has to be finished and listed while this is held (`finish`).
pub(crate) struct Writing(());

pub(crate) fn writing() -> Writing {
    WRITING.fetch_add(1, Ordering::SeqCst);
    Writing(())
}

impl Drop for Writing {
    fn drop(&mut self) {
        WRITING.fetch_sub(1, Ordering::SeqCst);
    }
}

fn current() -> &'static Mutex<Option<Arc<Run>>> {
    static R: OnceLock<Mutex<Option<Arc<Run>>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(None))
}
fn last() -> &'static Mutex<Value> {
    static L: OnceLock<Mutex<Value>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(json!({ "state": "" })))
}

pub fn status() -> Value {
    let run = current().lock().unwrap().clone();
    match run {
        Some(r) => {
            let mut v = r.state.lock().unwrap().clone();
            if r.base.lock().unwrap().is_some() {
                v["secs"] = json!(r.rec_time(r.end.lock().unwrap().unwrap_or_else(util::now_secs)).max(0.0));
            }
            v["markers"] = json!(r.markers.lock().unwrap().len());
            v["paused"] = json!(r.presses.paused());
            v
        }
        None => last().lock().unwrap().clone(),
    }
}

pub fn recording() -> bool {
    current().lock().unwrap().is_some()
}

pub fn under_way() -> bool {
    current().lock().unwrap().as_ref().is_some_and(|r| !r.stop.load(Ordering::SeqCst))
}

fn set(core: &Core, run: &Run, v: Value) {
    *run.state.lock().unwrap() = v;
    core.emit("record-changed", status());
}

pub fn toggle(core: &Arc<Core>) -> Result<Value, String> {
    if recording() {
        stop(core);
        Ok(status())
    } else {
        start(core)
    }
}

pub fn stop(core: &Arc<Core>) {
    let r = current().lock().unwrap().clone();
    if let Some(r) = r {
        r.asked.store(true, Ordering::SeqCst);
        end_run(core, &r);
        if let Some(before) = r.before.as_ref().and_then(Weak::upgrade) {
            before.asked.store(true, Ordering::SeqCst);
            before.end.lock().unwrap().get_or_insert_with(util::now_secs);
            before.stop.store(true, Ordering::SeqCst);
        }
    }
}

fn end_run(core: &Core, r: &Run) -> bool {
    if r.stop.swap(true, Ordering::SeqCst) {
        return false;
    }
    *r.end.lock().unwrap() = Some(util::now_secs());
    let mut v = r.state.lock().unwrap().clone();
    v["state"] = json!("stopping");
    set(core, r, v);
    true
}

/// Glint is closing and the copy that adds the markers takes too long: the next start adds them.
static NO_CHAPTERS: AtomicBool = AtomicBool::new(false);

/// The clips whose file is read right now to add its markers, each with what ends that copy.
static COPIES: Mutex<Vec<(String, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

struct Copying(String, Arc<AtomicBool>);

impl Copying {
    fn of(id: &str) -> Copying {
        let copy = Copying(id.to_string(), Arc::new(AtomicBool::new(false)));
        copies().push((copy.0.clone(), copy.1.clone()));
        copy
    }
}

impl Drop for Copying {
    fn drop(&mut self) {
        copies().retain(|(_, stop)| !Arc::ptr_eq(stop, &self.1));
    }
}

fn copies() -> std::sync::MutexGuard<'static, Vec<(String, Arc<AtomicBool>)>> {
    COPIES.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn copying(id: &str) -> bool {
    copies().iter().any(|(c, _)| c == id)
}

/// To be called with `library::moving` held, before the files of these clips are renamed, moved or
/// deleted: Windows refuses that while the copy with the markers reads them. It begins again afterwards.
pub(crate) fn let_go(ids: &[&str]) {
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        let reading = copies().iter().filter(|(id, _)| ids.contains(&id.as_str())).map(|(_, stop)| stop.store(true, Ordering::SeqCst)).count();
        if reading == 0 || Instant::now() > until {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub(crate) fn at_work() -> bool {
    WRITING.load(Ordering::SeqCst) > 0
}

fn closing() -> bool {
    NO_CHAPTERS.load(Ordering::SeqCst) || crate::session::ending()
}

/// Glint is quitting: stops every recording, also a plugin's, and gives it up to `secs` to finish its
/// file (a fragmented MP4 cut off still plays, but its end and its markers would be missing).
pub fn finish(core: &Arc<Core>, secs: u64) {
    core.forget_clip_pause();
    end_all(core, secs);
}

pub fn end_all(core: &Arc<Core>, secs: u64) {
    if !recording() && WRITING.load(Ordering::SeqCst) == 0 {
        return;
    }
    stop(core);
    crate::plugins::proc_stop_all(None);
    let started = Instant::now();
    let limit = Duration::from_secs(secs);
    while (recording() || WRITING.load(Ordering::SeqCst) > 0) && started.elapsed() < limit {
        if started.elapsed() > limit / 2 {
            NO_CHAPTERS.store(true, Ordering::SeqCst);
            copies().iter().for_each(|(_, stop)| stop.store(true, Ordering::SeqCst));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

pub fn marker(core: &Arc<Core>) -> Result<usize, String> {
    let r = current().lock().unwrap().clone().ok_or("Nothing is being recorded")?;
    if r.base.lock().unwrap().is_none() {
        return Err("The recording is starting".into());
    }
    let at = r.rec_time(util::now_secs()).max(0.0);
    let n = {
        let mut m = r.markers.lock().unwrap();
        m.push(at);
        m.len()
    };
    let (file, game) = {
        let v = r.state.lock().unwrap();
        let text = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        (text("file"), text("game"))
    };
    keep_markers(file, game, move || (!r.stop.load(Ordering::SeqCst)).then(|| r.markers.lock().unwrap().clone()));
    core.emit("record-changed", status());
    Ok(n)
}

pub fn pause(core: &Arc<Core>) -> Result<Value, String> {
    let r = current().lock().unwrap().clone().ok_or("Nothing is being recorded")?;
    let paused = r.presses.press();
    util::log(&format!("recording: {}", if paused { "paused" } else { "resumed" }));
    core.emit("record-changed", status());
    Ok(status())
}

pub fn split(core: &Arc<Core>) -> Result<Value, String> {
    let mut cur = current().lock().unwrap();
    let old = cur.clone().ok_or("Nothing is being recorded")?;
    if old.stop.load(Ordering::SeqCst) || old.split_at.lock().unwrap().is_some() {
        return Ok(json!({}));
    }
    if old.base.lock().unwrap().is_none() {
        return Err("The recording is starting".into());
    }
    if old.presses.paused() {
        return Err("The recording is paused".into());
    }
    let s = core.settings();
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    let run = Arc::new(Run::new(Some(&old)));
    *old.next.lock().unwrap() = Some(run.clone());
    *old.split_at.lock().unwrap() = Some(util::now_secs());
    *cur = Some(run.clone());
    drop(cur);
    util::log("recording: split");
    spawn(core, run, ffmpeg)?;
    Ok(status())
}

/// What a recording takes its sound from: what is turned on, whether it plays already or not. A program can start later.
fn sources(s: &Settings) -> Vec<Source> {
    let game_mode = crate::capmode::game_mode(s);
    let desktop = if game_mode { s.game_desktop_audio || crate::procaudio::global().sound_blocked() } else { s.desktop_audio };
    let alone = crate::procaudio::supported();
    let mut out = Vec::new();
    if desktop {
        out.push(Source::new(Kind::Desktop, ""));
    }
    if s.mic {
        out.push(Source::new(Kind::Mic, ""));
    }
    let split = desktop && s.record_tracks && crate::split::on(s);
    if alone && (s.game_audio || split || game_mode) {
        out.push(Source::new(Kind::Game, ""));
    }
    if alone && cfg!(windows) {
        out.extend(crate::appaudio::wanted(s).into_iter().map(|a| Source::new(Kind::App(a.id), &a.name)));
    }
    if split {
        out.push(Source::new(Kind::Rest, ""));
    }
    let now = util::now_secs();
    look(&mut out, &mut Vec::new(), now - LOOK_BACK, now);
    out
}

/// Asks where the programs played in that time, and which ones they were.
fn look(sources: &mut [Source], heard: &mut Vec<Heard>, a: f64, b: f64) {
    heard.resize(sources.len(), Heard::default());
    let apps = if sources.iter().any(|x| matches!(x.kind, Kind::App(_))) { crate::appaudio::plans(&[(a, b)]) } else { Vec::new() };
    for (x, h) in sources.iter_mut().zip(heard) {
        let (other_output, who) = match &x.kind {
            Kind::Game => (crate::procaudio::global().on_other_output(&[(a, b)]), crate::procaudio::global().who(&[(a, b)])),
            Kind::App(id) => apps.iter().find(|p| p.id == *id).map_or((false, Vec::new()), |p| (p.other_output, p.who.clone())),
            _ => continue,
        };
        x.other_output = other_output;
        for w in who {
            if !h.who.contains(&w) {
                h.who.push(w);
            }
        }
    }
}

pub fn start(core: &Arc<Core>) -> Result<Value, String> {
    let mut cur = current().lock().unwrap();
    if cur.is_some() {
        drop(cur);
        return Ok(status());
    }
    if !core.rec.is_running() {
        return Err("Clipping is paused. Recording uses the replay buffer's capture: resume clipping first".into());
    }
    let s = core.settings();
    let ffmpeg = util::find_exe(&s.ffmpeg_path, "ffmpeg").ok_or("ffmpeg.exe was not found")?;
    let run = Arc::new(Run::new(None));
    *cur = Some(run.clone());
    drop(cur);
    spawn(core, run, ffmpeg)?;
    core.emit("record-changed", status());
    Ok(status())
}

fn spawn(core: &Arc<Core>, run: Arc<Run>, ffmpeg: PathBuf) -> Result<(), String> {
    let core2 = core.clone();
    let writing = writing();
    let made = std::thread::Builder::new().name("longrec".into()).spawn(move || {
        let _working = crate::update::working();
        let began = Instant::now();
        let v = match recend::guarded(|| record(&core2, &run, &ffmpeg)).unwrap_or_else(Err) {
            Ok(v) => v,
            // Stopped before the picture got to the split: all of it is in the one before.
            Err(_) if run.before.is_some() && run.asked.load(Ordering::SeqCst) && run.base.lock().unwrap().is_none() => json!({ "state": "" }),
            Err(e) if run.asked.load(Ordering::SeqCst) && began.elapsed() < AT_ONCE => {
                util::log(&format!("recording: stopped at once: {e}"));
                json!({ "state": "" })
            }
            Err(e) => {
                util::log(&format!("recording: {e}"));
                json!({ "state": "failed", "note": e, "ended": util::unix_ms() })
            }
        };
        if let Some(n) = run.next.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            n.waiting.store(false, Ordering::SeqCst);
        }
        {
            let mut cur = current().lock().unwrap();
            if cur.as_ref().is_some_and(|c| Arc::ptr_eq(c, &run)) {
                *cur = None;
            }
        }
        *last().lock().unwrap() = v.clone();
        if v["state"] == "failed" && !closing() {
            recend::by_itself(&core2.settings());
        }
        drop(writing);
        core2.emit("record-saved", v);
        core2.emit("record-changed", status());
        core2.emit("clips-changed", String::new());
    });
    if let Err(e) = made {
        let mut cur = current().lock().unwrap();
        *cur = None;
        return Err(format!("Could not start the recording: {e}"));
    }
    Ok(())
}

/// A time in the stream, which counts in 33 bits, on the endless clock that `near` (seconds) is on.
fn counted_on(raw: u64, near: f64) -> i64 {
    let near_t = (near * 90_000.0).round() as i64;
    let k = ((near_t - raw as i64) as f64 / WRAP as f64).round() as i64;
    raw as i64 + k * WRAP as i64
}

fn moved(raw: u64, near: f64, by: f64) -> u64 {
    let out = counted_on(raw, near) + (by * 90_000.0).round() as i64;
    out.rem_euclid(WRAP as i64) as u64
}
fn read_ts33(p: &[u8]) -> u64 {
    (((p[0] as u64 >> 1) & 7) << 30) | ((p[1] as u64) << 22) | ((p[2] as u64 >> 1) << 15) | ((p[3] as u64) << 7) | (p[4] as u64 >> 1)
}
fn write_ts33(p: &mut [u8], v: u64) {
    let marker = p[0] & 0xf1; // the 4-bit prefix and the marker bit stay
    p[0] = marker & 0xf0 | (((v >> 30) & 7) as u8) << 1 | 1;
    p[1] = (v >> 22) as u8;
    p[2] = (((v >> 15) & 0x7f) as u8) << 1 | 1;
    p[3] = (v >> 7) as u8;
    p[4] = ((v & 0x7f) as u8) << 1 | 1;
}

/// Takes the pictures from `end` on out of a group of them. Its first one stays.
fn cut_ts(data: &mut Vec<u8>, near: f64, end: f64) {
    let later = |pkt: &[u8]| {
        let video = pkt[0] == 0x47 && ((pkt[1] as u16 & 0x1f) << 8) | pkt[2] as u16 == VIDEO_PID && pkt[1] & 0x40 != 0;
        let off = if pkt[3] & 0x20 != 0 { 5 + pkt[4] as usize } else { 4 };
        video && off + 14 <= TS && pkt[off..off + 3] == [0, 0, 1] && pkt[off + 7] & 0x80 != 0 && counted_on(read_ts33(&pkt[off + 9..off + 14]), near) as f64 / 90_000.0 >= end
    };
    if let Some(i) = data.chunks_exact(TS).position(later) {
        data.truncate(i * TS);
    }
}

pub(crate) fn shift_ts(data: &mut [u8], near: f64, by: f64) {
    for pkt in data.chunks_exact_mut(TS) {
        if pkt[0] != 0x47 {
            continue;
        }
        let pid = ((pkt[1] as u16 & 0x1f) << 8) | pkt[2] as u16;
        if pid != VIDEO_PID {
            continue;
        }
        let afc = (pkt[3] >> 4) & 3;
        let mut off = 4;
        if afc & 2 != 0 {
            let al = pkt[4] as usize;
            if al > 0 && 5 + al <= TS && pkt[5] & 0x10 != 0 && al >= 7 {
                // PCR: 33 bits of 90 kHz, 6 reserved, 9 bits of 27 MHz.
                let b = &pkt[6..12];
                let base = ((b[0] as u64) << 25) | ((b[1] as u64) << 17) | ((b[2] as u64) << 9) | ((b[3] as u64) << 1) | (b[4] as u64 >> 7);
                let nb = moved(base, near, by);
                pkt[6] = (nb >> 25) as u8;
                pkt[7] = (nb >> 17) as u8;
                pkt[8] = (nb >> 9) as u8;
                pkt[9] = (nb >> 1) as u8;
                pkt[10] = (pkt[10] & 0x7f) | (((nb & 1) as u8) << 7);
            }
            off = 5 + al;
        }
        if pkt[1] & 0x40 == 0 || afc & 1 == 0 || off + 14 > TS || pkt[off..off + 3] != [0, 0, 1] {
            continue;
        }
        let flags = pkt[off + 7];
        if flags & 0x80 != 0 {
            let v = read_ts33(&pkt[off + 9..off + 14]);
            write_ts33(&mut pkt[off + 9..off + 14], moved(v, near, by));
        }
        if flags & 0xc0 == 0xc0 && off + 19 <= TS {
            let v = read_ts33(&pkt[off + 14..off + 19]);
            write_ts33(&mut pkt[off + 14..off + 19], moved(v, near, by));
        }
    }
}

fn as_mixed(pcm: &crate::audio::Pcm) -> Vec<f32> {
    pcm.data.iter().map(|v| *v as f32).collect()
}

/// The microphone without its noise, as clips have it. The filter answers late, so it is given the sound that early.
#[derive(Default)]
struct CleanMic(Option<(crate::denoise::Stream, f64)>);

impl CleanMic {
    fn read(&mut self, core: &Core, a: f64, b: f64) -> Option<Vec<f32>> {
        const LAG: f64 = crate::denoise::Stream::LAG;
        const LEARN: f64 = 1.0;
        let sound = |a: f64, b: f64| core.rec.audio_parts(a, b).1.map(|p| as_mixed(&p));
        if !self.0.as_ref().is_some_and(|(_, to)| (to - a).abs() < 0.001) {
            let mut fresh = crate::denoise::Stream::new();
            let frames = ((LEARN + LAG) * RATE as f64).round() as usize;
            fresh.run(&mut sound(a - LEARN, a + LAG).unwrap_or_else(|| vec![0.0; frames * 2]));
            self.0 = Some((fresh, a));
        }
        let (filter, to) = self.0.as_mut()?;
        *to = b;
        let mut out = sound(a + LAG, b + LAG)?;
        filter.run(&mut out);
        Some(out)
    }
}

/// The sound of each source that has some between `a` and `b`.
fn sound_of(core: &Core, sources: &[Source], clean: Option<&mut CleanMic>, a: f64, b: f64) -> Vec<(usize, Vec<f32>)> {
    let at = |kind: Kind| sources.iter().position(|x| x.kind == kind);
    let (desk_at, mic_at) = (at(Kind::Desktop), at(Kind::Mic));
    let (desk, mic) = if desk_at.is_some() || (mic_at.is_some() && clean.is_none()) { core.rec.audio_parts(a, b) } else { (None, None) };
    let mic = match clean {
        Some(clean) if mic_at.is_some() => clean.read(core, a, b),
        _ => mic.map(|p| as_mixed(&p)),
    };
    let mut out: Vec<(usize, Vec<f32>)> = Vec::new();
    out.extend(desk_at.zip(desk.map(|p| as_mixed(&p))));
    out.extend(mic_at.zip(mic));
    if let Some(i) = at(Kind::Game) {
        out.extend(crate::procaudio::global().plan(&[(a, b)]).map(|p| (i, as_mixed(&p.read()))));
    }
    if sources.iter().any(|x| matches!(x.kind, Kind::App(_))) {
        out.extend(crate::appaudio::plans(&[(a, b)]).into_iter().filter_map(|p| Some((at(Kind::App(p.id))?, as_mixed(&p.pcm)))));
    }
    if let Some(i) = at(Kind::Rest) {
        out.extend(crate::split::part(&[(a, b)]).map(|p| (i, as_mixed(&p))));
    }
    out
}

const WAITING_MOST: usize = 256 << 20;

/// Sound on its way to ffmpeg. Most of the tracks of single programs are silent most of the time: that waits as a
/// length, so more tracks do not fill `WAITING_MOST` sooner.
#[derive(Debug, PartialEq)]
enum Piece {
    Sound(Vec<u8>),
    Silence(usize),
}

impl Piece {
    fn of(bytes: Vec<u8>) -> Piece {
        if bytes.iter().all(|b| *b == 0) { Piece::Silence(bytes.len()) } else { Piece::Sound(bytes) }
    }

    /// What it takes of the memory while it waits.
    fn held(&self) -> usize {
        match self {
            Piece::Sound(b) => b.len(),
            Piece::Silence(_) => 0,
        }
    }

    fn write(&self, to: &mut impl Write) -> std::io::Result<()> {
        match self {
            Piece::Sound(b) => to.write_all(b),
            Piece::Silence(n) => std::io::copy(&mut std::io::Read::take(std::io::repeat(0), *n as u64), to).map(|_| ()),
        }
    }
}

/// Writes one track's sound whenever ffmpeg takes it. ffmpeg takes none that is ahead of the picture, and a
/// still screen gives no picture for minutes: the sound waits here, and no track waits for another one.
fn track_writer(mut sock: TcpStream, waiting: Arc<AtomicUsize>) -> mpsc::Sender<Piece> {
    let (tx, rx) = mpsc::channel::<Piece>();
    std::thread::spawn(move || {
        let mut gone = false;
        for piece in rx {
            gone = gone || piece.write(&mut sock).is_err();
            waiting.fetch_sub(piece.held(), Ordering::SeqCst);
        }
        let _ = sock.shutdown(std::net::Shutdown::Write);
    });
    tx
}

/// The sound of one recording: its sources and tracks, and what was heard until now.
struct Sound {
    file: String,
    sources: Vec<Source>,
    tracks: Vec<Track>,
    heard: Vec<Heard>,
    /// Per source: frames in which it was captured, and in how many of those it played on another output than Desktop's.
    frames: Vec<(u64, u64)>,
    mix: f64,
    clean: Option<CleanMic>,
    /// What could not be captured on its own before the recording began.
    lost: f64,
}

impl Sound {
    fn new(s: &Settings, file: &str) -> Sound {
        let sources = sources(s);
        let sound = Sound {
            file: file.into(),
            tracks: tracks::layout(&sources, s.record_tracks),
            heard: vec![Heard::default(); sources.len()],
            frames: vec![(0, 0); sources.len()],
            mix: 0.0,
            clean: s.mic_denoise.then(CleanMic::default),
            lost: crate::split::lost_so_far(),
            sources,
        };
        sound.tell(false);
        sound
    }

    fn loud(&self, i: usize) -> bool {
        self.heard[i].peak.is_some_and(|p| p > tracks::SILENT_DB)
    }

    /// With Other, a silent track says nothing and goes too.
    fn left_out(&self, apart: bool) -> Vec<String> {
        let split = tracks::has_rest(&self.sources);
        let heard: Vec<bool> = self.frames.iter().enumerate().map(|(i, f)| f.0 > 0 && (!split || self.loud(i))).collect();
        tracks::never_heard(&self.sources, &self.tracks, &heard, apart)
    }

    /// Do the other tracks hold all that Desktop does? Only known at the end.
    fn apart(&self) -> bool {
        let Some(rest) = self.sources.iter().position(|x| x.kind == Kind::Rest) else { return false };
        let secs = |f: u64| f as f64 / RATE as f64;
        let all = self.frames.iter().map(|f| f.0).max().unwrap_or(0);
        let program = |i: usize| matches!(self.sources[i].kind, Kind::Game | Kind::App(_)) && self.loud(i);
        secs(all - self.frames[rest].0) < 1.5 && crate::split::whole(crate::split::lost_so_far() - self.lost, secs(all)) && (0..self.sources.len()).any(program)
    }

    fn tell(&self, apart: bool) {
        finish_tracks(&self.file, self.left_out(apart), if apart { Vec::new() } else { tracks::in_desktop(&self.sources, &self.tracks) });
    }

    /// The bytes of each track for `frames` frames from `a` to `b`.
    fn next(&mut self, core: &Core, a: f64, b: f64, frames: usize) -> Vec<Vec<u8>> {
        let got = sound_of(core, &self.sources, self.clean.as_mut(), a, b);
        let mut first = false;
        for (i, sound) in &got {
            let was = (self.frames[*i].0 > 0, self.loud(*i));
            self.frames[*i].0 += frames as u64;
            self.frames[*i].1 += if self.sources[*i].other_output { frames as u64 } else { 0 };
            let peak = tracks::db(loudest(sound));
            let h = &mut self.heard[*i];
            h.peak = Some(h.peak.map_or(peak, |p| p.max(peak)));
            first |= was != (true, self.loud(*i));
        }
        if first {
            self.tell(false);
        }
        let desktop = tracks::has_desktop(&self.sources);
        let mut mix = 0f64;
        let out = self
            .tracks
            .iter()
            .map(|t| {
                let in_it = |i: usize| if t.title == MIX { tracks::in_mix(&self.sources[i], desktop) } else { t.parts.contains(&i) };
                let mut sum = vec![0f32; frames * 2];
                for (_, sound) in got.iter().filter(|(i, _)| in_it(*i)) {
                    sum.iter_mut().zip(sound).for_each(|(o, s)| *o += s);
                }
                if t.title == MIX {
                    mix = loudest(&sum);
                    sum.iter().flat_map(|v| (v / 32768.0).to_le_bytes()).collect()
                } else {
                    sum.iter().flat_map(|v| (v.clamp(-32768.0, 32767.0) as i16).to_le_bytes()).collect()
                }
            })
            .collect();
        self.mix = self.mix.max(mix);
        out
    }

    /// The recording ended: what is known of its tracks goes to `list`, and to the log.
    fn end(&mut self) {
        for (x, (all, apart)) in self.sources.iter_mut().zip(&self.frames) {
            x.other_output = apart * 2 > *all;
        }
        let apart = self.apart();
        self.tell(apart);
        let mix = self.tracks.iter().any(|t| t.title == MIX).then(|| tracks::mix_db(self.mix));
        let out = self.left_out(apart);
        let left = if out.is_empty() { String::new() } else { format!("; left out: {}", out.join(", ")) };
        util::log(&format!("recording audio: {}{left}{}", tracks::note(&self.sources, &self.heard, &self.tracks, mix), crate::clip::trouble_note()));
    }
}

fn loudest(sound: &[f32]) -> f64 {
    sound.iter().fold(0f32, |m, v| m.max(v.abs())) as f64 / 32768.0
}

/// What is recorded between `from` and `to`: from when to when, and in how many samples.
fn pieces(spans: &[(f64, f64)], from: f64, to: f64) -> Vec<(f64, f64, usize)> {
    let spans: Vec<(f64, f64)> = spans.iter().map(|(s, e)| (whole(*s), whole(*e))).collect();
    let frame = |t: f64| (rec_time(&spans, t) * RATE as f64).round() as i64;
    let piece = |(s, e): &(f64, f64)| {
        let (a, b) = (from.max(*s), to.min(*e));
        (a, b, (frame(b) - frame(a)).max(0) as usize)
    };
    spans.iter().map(piece).filter(|(a, b, frames)| b > a && *frames > 0).collect()
}

/// `gave_up`: asked all the time, and true when nobody takes the sound any more.
fn feed_audio(core: &Core, run: &Run, sound: &mut Sound, socks: Vec<TcpStream>, gave_up: &mut dyn FnMut() -> bool) {
    let waiting = Arc::new(AtomicUsize::new(0));
    let writers: Vec<mpsc::Sender<Piece>> = socks.into_iter().map(|s| track_writer(s, waiting.clone())).collect();
    let base = loop {
        if let Some(b) = *run.base.lock().unwrap() {
            break b;
        }
        if run.stop.load(Ordering::SeqCst) || gave_up() {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let mut from = whole(base) + LEAD as f64 / RATE as f64;
    let mut looked = f64::NEG_INFINITY;
    loop {
        std::thread::sleep(Duration::from_millis(40));
        if gave_up() {
            return;
        }
        let end = *run.end.lock().unwrap();
        let limit = end.unwrap_or_else(|| {
            let split = run.split_at.lock().unwrap().unwrap_or(f64::INFINITY);
            split.max(*run.picture_to.lock().unwrap())
        });
        let limit = limit.min(run.presses.open_until(*run.picture_at.lock().unwrap()));
        let delay = (core.rec.latest_sound() + 0.05).clamp(AUDIO_DELAY, MOST_DELAY);
        let to = whole((util::now_secs() - delay).min(limit).min(from + 10.0));
        if to > from && waiting.load(Ordering::SeqCst) < WAITING_MOST {
            if to >= looked + LOOK_EVERY || end.is_some() {
                looked = to;
                if crate::split::unaligned() {
                    if let (Some(desk), _) = core.rec.audio_parts(to - LOOK_BACK, to) {
                        crate::split::align(&desk, &[(to - LOOK_BACK, to)]);
                    }
                }
                look(&mut sound.sources, &mut sound.heard, (to - LOOK_BACK).max(base), to);
            }
            for (a, b, frames) in pieces(&run.presses.spans(base), from, to) {
                for (bytes, writer) in sound.next(core, a, b, frames).into_iter().zip(&writers) {
                    let piece = Piece::of(bytes);
                    waiting.fetch_add(piece.held(), Ordering::SeqCst);
                    let _ = writer.send(piece);
                }
            }
            from = to;
        }
        if let Some(e) = end {
            if from >= e - 0.001 {
                break;
            }
        }
    }
}

fn feed_video(core: &Core, run: &Run, mut stdin: ChildStdin, taken: &Taken, wrote_any: &AtomicBool) -> Result<(), String> {
    let started = util::now_secs();
    let mut cursor: Option<(u32, f64)> = None;
    if run.waiting.load(Ordering::SeqCst) {
        while run.waiting.load(Ordering::SeqCst) {
            if run.stop.load(Ordering::SeqCst) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        cursor = *run.resume.lock().unwrap();
    }
    let mut pipe_id = 0u64;
    let mut offsets: BTreeMap<(u64, u32), f64> = BTreeMap::new();
    let mut last_out = f64::NEG_INFINITY;
    let mut from = started;
    let mut waited = Instant::now();
    let done = |run: &Run| {
        run.end.lock().unwrap().get_or_insert_with(util::now_secs);
    };
    loop {
        let stopping = run.stop.load(Ordering::SeqCst);
        let got = core.rec.gops_since(cursor, from, stopping);
        if let Some(Fresh { pipe: id, header, gops, next }) = got {
            let starts: Vec<Option<(u32, f64, f64)>> = gops.iter().skip(1).map(|(g, off)| Some((g.epoch, g.pts, *off))).chain([next]).collect();
            if id != pipe_id {
                if pipe_id != 0 {
                    cursor = None;
                    from = last_out.max(from);
                    pipe_id = id;
                    continue;
                }
                pipe_id = id;
                if !taken.give(&mut stdin, &header) {
                    done(run);
                    return Err("ffmpeg stopped taking the picture".into());
                }
            }
            for (epoch, pts, off) in gops.iter().map(|(g, off)| (g.epoch, g.pts, *off)).chain(next) {
                let at = pts + offsets.get(&(id, epoch)).copied().unwrap_or(off);
                let mut newest = run.picture_at.lock().unwrap();
                if at > *newest {
                    run.presses.picture(*newest, at);
                    *newest = at;
                }
            }
            // On a screen that stands still the picture it begins with may not be complete before the end. The sound
            // has to know when that is.
            if let (None, true, Some((epoch, pts, off))) = (cursor, gops.is_empty(), next) {
                let at = pts + *offsets.entry((id, epoch)).or_insert(off);
                let mut base = run.base.lock().unwrap();
                if base.is_none() && run.presses.spans(at).iter().any(|(a, b)| *a <= at && at < *b) {
                    *base = Some(at);
                }
            }
            for ((g, off), after) in gops.into_iter().zip(starts) {
                let off = *offsets.entry((id, g.epoch)).or_insert(off);
                let at = g.pts + off;
                let before = cursor;
                cursor = Some((g.epoch, g.pts));
                if at <= last_out {
                    continue;
                }
                let split = *run.split_at.lock().unwrap();
                if split.is_some_and(|t| at >= t) && run.base.lock().unwrap().is_some() {
                    *run.end.lock().unwrap() = Some(at);
                    if let Some(n) = run.next.lock().unwrap().clone() {
                        *n.resume.lock().unwrap() = before;
                        n.waiting.store(false, Ordering::SeqCst);
                    }
                    run.stop.store(true, Ordering::SeqCst);
                    done(run);
                    return Ok(());
                }
                last_out = at;
                from = at;
                let spans = run.presses.spans(run.base.lock().unwrap().unwrap_or(at));
                // One that begins in a pause shows what was not to be recorded, and what comes after Resume needs it.
                let Some(&(start, end)) = spans.iter().find(|(a, b)| *a <= at && at < *b) else { continue };
                run.base.lock().unwrap().get_or_insert(at);
                let mut data: Vec<u8> = Vec::with_capacity(g.len());
                if Gop::write_to(&g, &mut data).is_err() {
                    continue;
                }
                cut_ts(&mut data, g.pts, end - off);
                shift_ts(&mut data, g.pts, off - start + rec_time(&spans, start) + BASE);
                if let Some((epoch, pts, off)) = after {
                    *run.picture_to.lock().unwrap() = pts + offsets.get(&(id, epoch)).copied().unwrap_or(off);
                }
                if !taken.give(&mut stdin, &data) {
                    done(run);
                    return Err("ffmpeg stopped taking the picture".into());
                }
                wrote_any.store(true, Ordering::SeqCst);
            }
        }
        if stopping {
            break;
        }
        if run.presses.paused() {
            waited = Instant::now();
        }
        if run.base.lock().unwrap().is_none() && waited.elapsed() > Duration::from_secs(15) {
            done(run);
            return Err("The capture gave no picture to record".into());
        }
        if !core.rec.is_running() {
            done(run);
            return Err("Clipping was paused, which ends the recording".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    done(run);
    Ok(())
}

fn folder_name(s: &crate::settings::Settings) -> String {
    util::sanitize_filename(if s.record_folder.trim().is_empty() { "Recordings" } else { s.record_folder.trim() })
}

/// The free bytes of the disk that recordings go to.
pub fn space(core: &Core) -> Option<u64> {
    let s = core.settings();
    crate::spill::free_space(&Path::new(&s.clips_dir).join(folder_name(&s)))
}

fn record(core: &Arc<Core>, run: &Arc<Run>, ffmpeg: &Path) -> Result<Value, String> {
    let s = core.settings();
    let ext = if s.record_format == "mkv" { "mkv" } else { "mp4" };
    let folder = folder_name(&s);
    let dir = PathBuf::from(&s.clips_dir).join(&folder);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not make the folder {}: {e}", dir.display()))?;
    recend::room_in(&dir)?;
    let _awake = crate::ffrun::StayAwake::with_the_screen();
    let game = core.game_now();
    let game = if game.eq_ignore_ascii_case("Desktop") { String::new() } else { game };
    let name = format!("{}Recording {}", if game.is_empty() { String::new() } else { format!("{game} ") }, chrono::Local::now().format("%Y-%m-%d %H-%M-%S"));
    let file = crate::clip::reserve_path(&dir, &util::sanitize_filename(&name), ext);
    let file_s = file.to_string_lossy().into_owned();
    let mut sound = Sound::new(&s, &file_s);
    let titles: Vec<String> = sound.tracks.iter().map(|t| t.title.clone()).collect();
    let listeners: Vec<TcpListener> = titles.iter().map(|_| TcpListener::bind("127.0.0.1:0")).collect::<Result<_, _>>().map_err(|e| format!("Glint could not open a local port for the recording: {e}"))?;
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y"]);
    // The sound first: ffmpeg opens one input after the other, and it takes several pictures to open the picture. A
    // screen on which nothing moves gives one and then none, and the sound was never asked for.
    for (l, title) in listeners.iter().zip(&titles) {
        let port = l.local_addr().map(|a| a.port()).unwrap_or(0);
        // The Mix is louder than 16 bits can hold until ffmpeg's limiter had it.
        let format = if title == MIX { "f32le" } else { "s16le" };
        cmd.args(crate::ffrun::live_args(ffmpeg, util::sv(&["-thread_queue_size", "4096", "-probesize", "32", "-f", format, "-ar", &RATE.to_string(), "-ac", "2", "-i", &format!("tcp://127.0.0.1:{port}")])));
    }
    cmd.args(crate::ffrun::live_args(ffmpeg, util::sv(&["-copyts", "-dts_delta_threshold", "1000000", "-probesize", "1000000", "-analyzeduration", "1000000", "-thread_queue_size", "1024", "-f", "mpegts", "-i", "pipe:0"])));
    cmd.args(["-map", &format!("{}:v:0", titles.len())]);
    for (i, title) in titles.iter().enumerate() {
        let later = crate::ffrun::sound_later(&BASE.to_string());
        cmd.arg("-map").arg(format!("{i}:a"));
        cmd.arg(format!("-filter:a:{i}")).arg(if title == MIX { format!("{},{later}", tracks::LIMITER) } else { later });
    }
    cmd.args(crate::clip::name_args(&titles));
    cmd.args(["-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-output_ts_offset", &format!("-{BASE}")]);
    cmd.arg("-metadata").arg(format!("title={name}"));
    if ext == "mkv" {
        cmd.args(["-f", "matroska"]);
    } else {
        cmd.args(["-f", "mp4", "-movflags", "+frag_keyframe+empty_moov+default_base_moof"]);
    }
    cmd.arg(&file);
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not start ffmpeg: {e}"))?;
    util::track_child(&child);
    let said = child.stderr.take().map(|mut e| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = std::io::Read::read_to_end(&mut e, &mut buf);
            buf
        })
    });
    let started = util::unix_ms();
    util::log(&format!("recording: to {file_s}, {} track(s): {}; the picture of the capture ({})", titles.len(), titles.join(", "), core.rec.stats().status.encoding));
    set(core, run, json!({ "state": "starting", "file": file_s, "game": game, "started": started }));
    if !game.is_empty() {
        let r = run.clone();
        keep_markers(file_s.clone(), game.clone(), move || (!r.stop.load(Ordering::SeqCst)).then(|| r.markers.lock().unwrap().clone()));
    }
    let (wrote_any, taken) = (Arc::new(AtomicBool::new(false)), Arc::new(Taken::default()));
    let video = {
        let (core, run, wrote, taken) = (core.clone(), run.clone(), wrote_any.clone(), taken.clone());
        let stdin = child.stdin.take().ok_or("ffmpeg has no input")?;
        std::thread::spawn(move || {
            recend::guarded(|| feed_video(&core, &run, stdin, &taken, &wrote)).unwrap_or_else(|e| {
                // The sound goes on until there is an end.
                run.end.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(util::now_secs);
                Err(e)
            })
        })
    };
    let mut stall = Stall::of(taken);
    // ffmpeg connects to each socket in turn.
    let mut socks = Vec::new();
    let waited = Instant::now();
    let mut why = String::new();
    for (l, title) in listeners.iter().zip(&titles) {
        let _ = l.set_nonblocking(true);
        loop {
            match l.accept() {
                Ok((mut c, _)) => {
                    let _ = c.set_nonblocking(false);
                    let _ = c.write_all(&vec![0; LEAD * if title == MIX { 8 } else { 4 }]);
                    socks.push(c);
                    break;
                }
                Err(_) if child.try_wait().ok().flatten().is_some() => {
                    why = "ffmpeg ended".into();
                    break;
                }
                Err(_) if video.is_finished() || waited.elapsed() > Duration::from_secs(30) => {
                    why = "ffmpeg did not ask for the sound".into();
                    break;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
        if !why.is_empty() {
            break;
        }
    }
    if why.is_empty() {
        let mut v = run.state.lock().unwrap().clone();
        v["state"] = json!("on");
        set(core, run, v);
        let room = Room::watch(&dir);
        feed_audio(core, run, &mut sound, socks, &mut || {
            if room.low() && end_run(core, run) {
                why = recend::LOW.into();
            }
            stall.over(run.end.lock().unwrap().is_some())
        });
    } else {
        run.stop.store(true, Ordering::SeqCst);
        drop(socks);
    }
    if stall.kills(&mut child, &video, || run.end.lock().unwrap_or_else(|e| e.into_inner()).is_some()) && why.is_empty() {
        why = recend::STALLED.into();
    }
    let video_end = video.join().unwrap_or_else(|_| Err(recend::BROKE.into()));
    let _ = child.wait();
    let stderr = said.and_then(|h| h.join().ok()).unwrap_or_default();
    if let Err(e) = &video_end {
        if why.is_empty() {
            why = recend::reason(e.clone(), &String::from_utf8_lossy(&stderr));
        }
    }
    let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    if size == 0 || !wrote_any.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(&file);
        if crate::ffrun::disk_full(&String::from_utf8_lossy(&stderr)) {
            return Err(crate::ffrun::DISK_FULL.into());
        }
        let said = util::last_lines(&stderr, 2);
        return Err(if why.is_empty() { format!("ffmpeg could not write the recording: {said}") } else if said.is_empty() { why } else { format!("{why}: {said}") });
    }
    run.stop.store(true, Ordering::SeqCst);
    sound.end();
    let markers = run.markers.lock().unwrap().clone();
    let secs = run.rec_time(run.end.lock().unwrap().unwrap_or_else(util::now_secs));
    list(core, ffmpeg, &file, &folder, &game, secs, &markers);
    util::log(&format!("recording: ended, {:.0} s, {} MB, {} marker(s){}", secs, size / 1_000_000, markers.len(), if why.is_empty() { String::new() } else { format!(" ({why}; ffmpeg said: {})", util::last_lines(&stderr, 1)) }));
    let state = if why.is_empty() { "done" } else { "failed" };
    Ok(json!({ "state": state, "file": file_s, "started": started, "ended": util::unix_ms(), "secs": secs, "markers": markers.len(), "note": why, "folder": folder }))
}

/// What `finish_tracks` was told of recordings that are not listed yet.
static TOLD: Mutex<Vec<(String, Told)>> = Mutex::new(Vec::new());

#[derive(Clone, Debug, Default, PartialEq)]
struct Told {
    left_out: Vec<String>,
    in_desktop: Vec<String>,
}

fn told(file: &str) -> Option<Told> {
    TOLD.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(f, _)| f.eq_ignore_ascii_case(file)).map(|(_, t)| t.clone())
}

/// What is to be done with the sound tracks of a recording once it is finished. `left_out`: the titles of those whose
/// program was not heard until now; they are taken out of the file. `in_desktop`: the titles of the apps that Desktop
/// holds too. To be called for every kind of recording when it starts, whenever that changes, and before `list`.
/// It is kept in recordings.json, so the next start does it after a crash.
pub(crate) fn finish_tracks(file: &str, left_out: Vec<String>, in_desktop: Vec<String>) {
    let new = Told { in_desktop: in_desktop.into_iter().filter(|t| !left_out.contains(t)).collect(), left_out };
    {
        let mut all = TOLD.lock().unwrap_or_else(|e| e.into_inner());
        if all.iter().any(|(f, t)| f.eq_ignore_ascii_case(file) && *t == new) {
            return;
        }
        all.retain(|(f, _)| !f.eq_ignore_ascii_case(file));
        all.push((file.into(), new));
    }
    let file = file.to_string();
    let _ = std::thread::Builder::new().name("tracks".into()).spawn(move || {
        change_owed(|all| {
            let Some(told) = told(&file) else { return };
            let old = all.iter().find(|o| o.file.eq_ignore_ascii_case(&file)).cloned();
            owe(all, Owed { left_out: told.left_out, in_desktop: told.in_desktop, ..old.unwrap_or_else(|| Owed { file, ..Default::default() }) });
        })
    });
}

/// Puts a finished recording in the library. Its markers are added and its silent tracks left out on a thread
/// of their own: that copy takes minutes for a long recording, and the next one can start meanwhile.
pub(crate) fn list(core: &Arc<Core>, ffmpeg: &Path, file: &Path, folder: &str, game: &str, secs: f64, markers: &[f64]) {
    let path = file.to_string_lossy().into_owned();
    let read = if crate::session::ending() {
        Err("Windows is closing".to_string())
    } else {
        crate::import::import_files(core, vec![path.clone()], false, folder, game).and_then(|d| match d.into_iter().next().unwrap_or_default() {
            crate::import::Dropped { clip: Some(clip), known, .. } => Ok((clip.id, known)),
            d => Err(d.error),
        })
    };
    let told = told(&path).unwrap_or_default();
    TOLD.lock().unwrap_or_else(|e| e.into_inner()).retain(|(f, _)| !f.eq_ignore_ascii_case(&path));
    let nothing_owed = || change_owed(|all| all.retain(|o| !o.file.eq_ignore_ascii_case(&path)));
    let id = match read {
        // A rescan can have listed it half written.
        Ok((id, known)) => {
            if !told.in_desktop.is_empty() {
                core.lib.lock().unwrap().update(&id, |c| c.in_desktop = told.in_desktop.clone());
            }
            if !known && markers.is_empty() && told.left_out.is_empty() && is_mkv(file) {
                return nothing_owed();
            }
            id
        }
        Err(e) => {
            util::log(&format!("recording: {path} could not be read: {e}"));
            // One that was stopped at once has nothing but the start of a file.
            if markers.is_empty() && secs < 3.0 && !crate::session::ending() {
                return nothing_owed();
            }
            list_unread(core, &path, folder, game, secs)
        }
    };
    let owed = Owed { id, file: path, game: game.into(), markers: markers.to_vec(), left_out: told.left_out, in_desktop: told.in_desktop };
    change_owed(|all| owe(all, owed.clone()));
    if crate::session::ending() {
        return;
    }
    let (core, ffmpeg, busy) = (core.clone(), ffmpeg.to_path_buf(), (writing(), crate::update::working()));
    let made = std::thread::Builder::new().name("markers".into()).spawn(move || {
        let _busy = busy;
        if !finish_whole(&core, &ffmpeg, &owed) {
            util::log(&format!("recording: {}: the rest is done at the next start", owed.file));
        }
        core.emit("clips-changed", String::new());
    });
    if let Err(e) = made {
        util::log(&format!("recording: it is finished at the next start: {e}"));
    }
}

/// What is still to be done for a recording: by this Glint, or by the next start (`finish_owed`).
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct Owed {
    /// Empty while it is recorded. A start after a crash finds the clip by its file.
    id: String,
    file: String,
    game: String,
    markers: Vec<f64>,
    /// The titles of the tracks to take out: naming them, the same work done twice does no harm.
    left_out: Vec<String>,
    in_desktop: Vec<String>,
}

fn owed_file() -> PathBuf {
    util::data_dir().join("recordings.json")
}

fn change_owed(f: impl FnOnce(&mut Vec<Owed>)) {
    static FILE: Mutex<()> = Mutex::new(());
    let _file = FILE.lock().unwrap_or_else(|e| e.into_inner());
    let until = Instant::now() + Duration::from_secs(10);
    let mut owed: Vec<Owed> = loop {
        match util::read_kept(&owed_file()) {
            Ok(read) => break read.unwrap_or_default(),
            Err(util::Held) if Instant::now() > until || closing() => {
                util::log("recording: recordings.json is in use, it stays as it is");
                return;
            }
            Err(util::Held) => std::thread::sleep(Duration::from_millis(200)),
        }
    };
    f(&mut owed);
    if owed.is_empty() {
        let _ = std::fs::remove_file(owed_file());
    } else if let Ok(text) = serde_json::to_string(&owed) {
        let _ = util::write_atomic(&owed_file(), text);
    }
}

fn owe(all: &mut Vec<Owed>, owed: Owed) {
    all.retain(|o| !o.file.eq_ignore_ascii_case(&owed.file));
    all.push(owed);
}

/// Saves the game and the markers of a recording that still runs, for the start after a crash. `markers` is asked
/// when they are written, and gives none once the recording has ended (`list`).
pub(crate) fn keep_markers(file: String, game: String, markers: impl FnOnce() -> Option<Vec<f64>> + Send + 'static) {
    let _ = std::thread::Builder::new().name("markers".into()).spawn(move || {
        change_owed(|all| {
            if let Some(markers) = markers() {
                let told = told(&file).unwrap_or_default();
                owe(all, Owed { id: String::new(), file, game, markers, left_out: told.left_out, in_desktop: told.in_desktop });
            }
        })
    });
}

/// The clip gets what can be known without ffmpeg, which could not read the file or cannot be started
/// any more because Windows is closing.
fn list_unread(core: &Core, path: &str, folder: &str, game: &str, secs: f64) -> String {
    let mut lib = core.lib.lock().unwrap();
    if let Some(c) = lib.clips.iter().find(|c| !c.draft && c.path.eq_ignore_ascii_case(path)) {
        return c.id.clone();
    }
    let file = Path::new(path);
    let meta = crate::library::ClipMeta {
        id: util::new_id(),
        path: path.into(),
        title: file.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        game: if game.is_empty() { crate::import::UNKNOWN.into() } else { game.into() },
        created: util::unix_ms(),
        duration: secs,
        size: std::fs::metadata(file).map(|m| m.len()).unwrap_or(0),
        kind: "import".into(),
        folder: folder.into(),
        ..Default::default()
    };
    let id = meta.id.clone();
    lib.add(meta);
    lib.save_due(true);
    id
}

/// A crash left only the file of a recording. Once the search has listed it, it can be renamed before
/// its markers are in, so what is owed goes with the clip from here on.
fn name_owed(core: &Core) {
    change_owed(|all| {
        for o in all.iter_mut() {
            let mut lib = core.lib.lock().unwrap();
            if lib.all_mut().any(|c| c.id == o.id) {
                continue;
            }
            let Some(id) = lib.clips.iter().find(|c| !c.draft && c.kind == "import" && c.path.eq_ignore_ascii_case(&o.file)).map(|c| c.id.clone()) else { continue };
            lib.update(&id, |c| take_game(c, &o.game));
            o.id = id;
        }
    });
}

/// The search does not know the game. One that the user picked since stays.
fn take_game(clip: &mut crate::library::ClipMeta, game: &str) {
    if clip.game == crate::import::UNKNOWN && !game.is_empty() {
        clip.game = game.into();
    }
}

pub fn finish_owed(core: &Core) {
    if owed_file().exists() {
        name_owed(core);
    }
    let Some(owed) = util::read_json_kept::<Vec<Owed>>(&owed_file()) else { return };
    let Some(ffmpeg) = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg") else { return };
    for o in &owed {
        // One that ended since has a newer note or none left, and a thread of its own (`list`).
        let now = util::read_json_kept::<Vec<Owed>>(&owed_file()).unwrap_or_default();
        if now.iter().any(|n| n.id == o.id && n.file == o.file && n.markers.len() == o.markers.len()) {
            finish_whole(core, &ffmpeg, o);
        }
    }
}

/// False when the rest has to wait for a later start.
fn finish_whole(core: &Core, ffmpeg: &Path, owed: &Owed) -> bool {
    loop {
        match finish_one(core, ffmpeg, owed) {
            Left::Nothing => {
                change_owed(|all| all.retain(|o| !o.file.eq_ignore_ascii_case(&owed.file) || o.markers.len() > owed.markers.len()));
                return true;
            }
            Left::Later => return false,
            // Whatever renames or moves the clip has it until then.
            Left::Again => while !closing() && crate::library::moving().is_err() {},
        }
        if closing() {
            return false;
        }
    }
}

fn is_mkv(file: &Path) -> bool {
    file.extension().is_some_and(|e| e.eq_ignore_ascii_case("mkv"))
}

const COPY_MARGIN: u64 = 256 << 20;

enum Left {
    Nothing,
    Later,
    Again,
}

fn finish_one(core: &Core, ffmpeg: &Path, owed: &Owed) -> Left {
    // An edit that replaced the recording has its name and path. Recordings are listed as imports.
    let same = |c: &crate::library::ClipMeta| c.kind == "import" && c.path.eq_ignore_ascii_case(&owed.file);
    let listed = || {
        let lib = core.lib.lock().unwrap();
        lib.get(&owed.id).or_else(|| lib.clips.iter().find(|c| !c.draft && same(c)).cloned())
    };
    let Some(clip) = listed() else {
        let mut lib = core.lib.lock().unwrap();
        let known = lib.unread || lib.all_mut().any(|c| c.id == owed.id || same(c));
        let not_listed_yet = Path::new(&owed.file).is_file() && !lib.lists(&owed.file);
        return if known || not_listed_yet { Left::Later } else { Left::Nothing };
    };
    let file = PathBuf::from(&clip.path);
    if !file.is_file() {
        return Left::Later;
    }
    let mut left_out = Vec::new();
    let in_place = !is_mkv(&file) && {
        let copy = Copying::of(&clip.id);
        let stop = || copy.1.load(Ordering::SeqCst) || closing();
        // Another program can hold the file for a moment.
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            match crate::mp4end::finish(&file, &owed.markers, &owed.left_out, &stop) {
                Ok(done) => break done.map(|names| left_out = names).is_some(),
                Err(_) if stop() => return Left::Again,
                Err(e) if Instant::now() > until || e.kind() == std::io::ErrorKind::StorageFull => {
                    util::log(&format!("recording: {} is finished later: {e}", file.display()));
                    return Left::Later;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(200)),
            }
        }
    };
    let stamp = || std::fs::metadata(&file).ok().map(|m| (m.len(), m.modified().ok()));
    if !in_place && !owed.left_out.is_empty() {
        left_out = track_names(ffmpeg, &file).into_iter().filter(|t| owed.left_out.contains(t)).collect();
    }
    if !in_place && (!owed.markers.is_empty() || !left_out.is_empty()) {
        let before = stamp();
        let copy = Copying::of(&clip.id);
        let stop = copy.1.clone();
        let part = match finished_copy(ffmpeg, &file, &owed.markers, &owed.left_out, copy) {
            Ok(part) => part,
            Err(_) if stop.load(Ordering::SeqCst) => return Left::Again,
            Err(e) => {
                util::log(&format!("recording: {} could not be finished: {e}", file.display()));
                return Left::Later;
            }
        };
        // The clip is in the library, so its picture can be made or it can be played right now.
        let until = Instant::now() + Duration::from_secs(10);
        let left = loop {
            {
                let moving = crate::library::moving();
                if listed().map_or(true, |c| Path::new(&c.path) != file) {
                    break Left::Again;
                }
                if stamp() != before {
                    break Left::Later;
                }
                if !left_out.is_empty() {
                    // The editor keeps the tracks it read, by their number, until the file is newer.
                    let _ = std::fs::File::options().write(true).open(&part).and_then(|f| f.set_modified(std::time::SystemTime::now()));
                }
                if moving.is_ok() && std::fs::rename(&part, &file).is_ok() {
                    break Left::Nothing;
                }
            }
            if Instant::now() > until || closing() {
                util::log(&format!("recording: {} is in use, it is finished later", file.display()));
                break Left::Later;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        if !matches!(left, Left::Nothing) {
            let _ = std::fs::remove_file(&part);
            return left;
        }
    }
    let Some(p) = crate::library::probe(ffmpeg, &file, false).filter(|p| p.width > 0) else { return Left::Later };
    core.lib.lock().unwrap().update(&clip.id, |c| {
        c.size = std::fs::metadata(&c.path).map(|m| m.len()).unwrap_or(c.size);
        (c.duration, c.width, c.height, c.fps, c.audio_tracks) = (p.duration, p.width, p.height, p.fps, p.audio_streams);
        take_game(c, &owed.game);
        if !owed.in_desktop.is_empty() {
            c.in_desktop = owed.in_desktop.clone();
        }
    });
    if !left_out.is_empty() {
        util::log(&format!("recording: left out of the file: {}", left_out.join(", ")));
    }
    Left::Nothing
}

/// The names of a recording's tracks. ffmpeg 8.0 reads no title back from an MP4, and there gives the handler's name.
fn track_names(ffmpeg: &Path, file: &Path) -> Vec<String> {
    let titles = crate::clip::audio_titles(ffmpeg, file);
    if titles.iter().any(|t| !t.is_empty()) {
        return titles;
    }
    let Some(ffprobe) = crate::library::ffprobe_for(ffmpeg) else { return titles };
    let said = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "a", "-show_entries", "stream=index:stream_tags=handler_name", "-of", "json"]).arg(file).stdin(Stdio::null()).stderr(Stdio::null()).output();
    let said: Value = said.ok().and_then(|o| serde_json::from_slice(&o.stdout).ok()).unwrap_or_default();
    let name = |s: &Value| s["tags"]["handler_name"].as_str().filter(|n| *n != "SoundHandler").unwrap_or_default().to_string();
    said["streams"].as_array().map(|all| all.iter().map(name).collect()).unwrap_or(titles)
}

/// The streams of a finished recording: all but the tracks to leave out, each with its name.
/// ffmpeg's MP4 reader hands a name back under another key, so a copy would lose it.
fn kept_streams(titles: &[String], left_out: &[String]) -> Vec<String> {
    let mut args = util::sv(&["-map", "0:v"]);
    if titles.is_empty() {
        args.extend(util::sv(&["-map", "0:a?"]));
        return args;
    }
    let kept: Vec<(usize, &String)> = titles.iter().enumerate().filter(|(_, t)| !left_out.contains(t)).collect();
    for (i, _) in &kept {
        args.extend(["-map".into(), format!("0:a:{i}")]);
    }
    args.extend(crate::clip::name_args(&kept.into_iter().map(|(_, t)| t.clone()).collect::<Vec<_>>()));
    args
}

/// A copy of the recording with its markers and without the tracks to leave out, on the disk and ready to
/// take the recording's place.
fn finished_copy(ffmpeg: &Path, file: &Path, markers: &[f64], left_out: &[String], copy: Copying) -> Result<PathBuf, String> {
    let tmp = util::part_beside(file);
    let size = std::fs::metadata(file).map_or(0, |m| m.len());
    let too_full = |p: &Path| p.parent().and_then(crate::spill::free_space).is_some_and(|free| free < size + COPY_MARGIN);
    if too_full(&tmp) || too_full(&crate::cfa::stage(&tmp)) {
        return Err("the drive has no room for a second copy".into());
    }
    let dur = crate::library::probe(ffmpeg, file, false).map(|p| p.duration).filter(|d| *d > 0.0).unwrap_or(markers.last().copied().unwrap_or(0.0) + 1.0);
    let mut meta = String::from(";FFMETADATA1\n");
    let at = crate::mp4end::chapters(markers, !is_mkv(file));
    for (i, (t, name)) in at.iter().enumerate() {
        let end = at.get(i + 1).map_or((dur * 1000.0) as u32, |next| next.0).max(t + 1);
        meta.push_str(&format!("[CHAPTER]\nTIMEBASE=1/1000\nSTART={t}\nEND={end}\ntitle={name}\n"));
    }
    let meta_file = util::tmp_dir().join(format!("{}_chapters.txt", util::new_id()));
    std::fs::write(&meta_file, meta).map_err(|e| e.to_string())?;
    let ext = file.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|| "mp4".into());
    let format = match ext.to_lowercase().as_str() {
        "mkv" => "matroska",
        "mov" => "mov",
        _ => "mp4",
    };
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let (source, chapters) = (text(file), text(&meta_file));
    let streams = kept_streams(&track_names(ffmpeg, file), left_out);
    let mut args = vec!["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", &source];
    if !markers.is_empty() {
        args.extend(["-i", &chapters, "-map_chapters", "1"]);
    }
    args.extend(streams.iter().map(String::as_str));
    args.extend(["-map_metadata", "0", "-c", "copy", "-progress", "pipe:1"]);
    // An ordinary MP4 with its index at the end: +faststart makes ffmpeg write the whole file a second time.
    args.extend(["-f", format]);
    let mut args: Vec<String> = args.into_iter().map(String::from).collect();
    args.push(text(&tmp));
    let copied = crate::ffrun::run(ffmpeg, &args, dur, &copy.1, &mut |_| {});
    let _ = std::fs::remove_file(&meta_file);
    if copied.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    // The recording is not read any more, and getting the copy on the disk can take long.
    drop(copy);
    match copied.and_then(|_| util::flush_file(&tmp).map_err(|e| e.to_string())) {
        Ok(()) => Ok(tmp),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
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
    let mut p = [0u8; 5];
    p[0] = 0x21;
    write_ts33(&mut p, 123_456_789);
    check("ts: a time is written and read back, marker bits kept", read_ts33(&p) == 123_456_789 && p[0] & 0xf1 == 0x21 && p[2] & 1 == 1 && p[4] & 1 == 1, format!("{p:?}"));
    check("ts: moved across the 33-bit wrap and back", moved(WRAP - 90_000, (WRAP - 90_000) as f64 / 90_000.0, 2.0) == 90_000 && moved(90_000, (WRAP + 90_000) as f64 / 90_000.0, -2.0) == WRAP - 90_000, String::new());

    let presses = Presses(Mutex::new(vec![1.0, 3.0, 5.0]));
    let spans = [0.5, 2.0, 5.5].map(|base| presses.spans(base));
    check("pause: what is recorded is what lies between the presses", spans == [vec![(0.5, 1.0), (3.0, 5.0)], vec![(3.0, 5.0)], vec![]], format!("{spans:?}"));
    let now = util::now_secs();
    let resumed = |at: f64| {
        let presses = Presses(Mutex::new(vec![now - 5.0, now - 0.5]));
        let waits = presses.open_until(now - 3.0);
        presses.picture(now - 3.0, at);
        (waits < now, presses.spans(now - 9.0)[1].0)
    };
    check("pause: a moving picture goes on with its next piece, a still one at the press", resumed(now) == (true, now) && resumed(now + 1.4) == (true, now - 0.5), format!("{:?}", (now, resumed(now), resumed(now + 1.4))));
    check("pause: the time in a recording leaves the pauses out", [0.75, 2.0, 4.0, 9.0].map(|t| rec_time(&spans[0], t)) == [0.25, 0.5, 1.5, 2.5], String::new());

    let core = Core::new();
    let clips = util::data_dir().join("longrec-test-clips");
    let _ = std::fs::remove_dir_all(&clips);
    let _ = std::fs::create_dir_all(&clips);
    {
        let mut s = core.settings.lock().unwrap();
        s.clips_dir = clips.to_string_lossy().into_owned();
        s.desktop_audio = false;
        s.mic = true;
        s.game_audio = false;
        s.record_tracks = true;
        s.record_format = "mp4".into();
        s.sound_volume = 0;
    }
    let Some(ffmpeg) = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg") else {
        check("ffmpeg is there", false, String::new());
        return;
    };
    let ffprobe = ffmpeg.with_file_name(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" });
    let src = util::data_dir().join("longrec-test.ts");
    let made = util::hidden_cmd(&ffmpeg)
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=8", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "8M", "-maxrate", "8M", "-bufsize", "8M", "-x264-params", "nal-hrd=cbr", "-g", "30", "-bf", "0", "-f", "mpegts", "-mpegts_pmt_start_pid", "4096", "-mpegts_start_pid", "256"])
        .arg(&src)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    let ts = std::fs::read(&src).unwrap_or_default();
    check("a test capture is made", made && ts.len() > TS * 100, String::new());
    let begins = |data: &[u8]| -> Vec<f64> {
        let first = |p: &&[u8]| ((p[1] as u16 & 0x1f) << 8) | p[2] as u16 == VIDEO_PID && p[1] & 0x40 != 0;
        data.chunks_exact(TS).filter(first).map(|p| read_ts33(&p[4 + if p[3] & 0x20 != 0 { 1 + p[4] as usize } else { 0 } + 9..]) as f64 / 90_000.0).collect()
    };
    let (all, mut cut) = (begins(&ts), ts.clone());
    cut_ts(&mut cut, all[0], all[50] - 0.001);
    let mut whole = ts.clone();
    cut_ts(&mut whole, all[0], f64::INFINITY);
    check("pause: the pictures after the press are taken out of their group", begins(&cut) == all[..50] && whole.len() == ts.len(), format!("{} of {}", begins(&cut).len(), all.len()));
    crate::mp4end::test(&ffmpeg, &util::data_dir().join("longrec-test-mp4"), &mut check);
    let dir = util::data_dir().join("longrec-test-buf");
    let _ = std::fs::create_dir_all(&dir);
    let cfg = crate::recorder::CaptureCfg { ffmpeg: None, monitor: 0, width: 320, height: 180, scaled: false, fps: 30, hz: 60, quality: "high".into(), bitrate: 0, encoder: "x264".into(), method: "wgc".into(), cursor: true, desktop_audio: false, mic: false, max_secs: 35.0, buffer: "ram".into(), buffer_ram_secs: 30.0, buffer_dir: dir.clone(), window: 0, game: false, light: false };
    core.rec.test_no_devices();
    core.rec.start(vec![cfg.clone()]);
    let pace = |began: Instant, pushed: u32| std::thread::sleep((Duration::from_millis(100) * pushed).saturating_sub(began.elapsed()));
    // A busy machine feeds the picture late, and the sound runs on until then.
    let lateness = |began: Instant, pushed: u32| began.elapsed().saturating_sub(Duration::from_millis(100) * pushed).as_secs_f64();
    let feeder = {
        let core = core.clone();
        let ts = ts.clone();
        std::thread::spawn(move || {
            let (began, mut pushed) = (Instant::now(), 0);
            let per = (ts.len() / TS) / 80;
            let tone = |n: usize, k: &mut u64| -> Vec<i16> {
                (0..n).flat_map(|_| {
                    *k += 1;
                    let v = ((*k as f64 / 48_000.0 * 440.0 * std::f64::consts::TAU).sin() * 9000.0) as i16;
                    [v, v]
                }).collect()
            };
            let mut k = 0u64;
            for run in 0..2 {
                let half = ts.len() / TS / 2;
                let pkts: Vec<&[u8]> = ts.chunks_exact(TS).take(half).collect();
                for (i, chunk) in pkts.chunks(per.max(1)).enumerate() {
                    let bytes: Vec<u8> = chunk.concat();
                    let now = util::now_secs();
                    core.rec.test_push(&bytes, now, i == 0, &tone(4800, &mut k));
                    pushed += 1;
                    pace(began, pushed);
                }
                let _ = run;
            }
            lateness(began, pushed)
        })
    };
    std::thread::sleep(Duration::from_millis(600));
    let st = start(&core);
    check("record: it starts", st.is_ok(), format!("{st:?}"));
    let wait = |state: &str, secs: u64| {
        let until = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < until && status()["state"] != state {
            std::thread::sleep(Duration::from_millis(50));
        }
        status()["state"] == state
    };
    check("record: it records", wait("on", 15), status().to_string());
    std::thread::sleep(Duration::from_millis(2500));
    let m = marker(&core);
    check("record: a marker is taken", m == Ok(1), format!("{m:?}"));
    let late = feeder.join().unwrap_or(0.0);
    std::thread::sleep(Duration::from_millis(500));
    stop(&core);
    let until = Instant::now() + Duration::from_secs(60);
    while (recording() || at_work()) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    let v = status();
    let file = v["file"].as_str().unwrap_or("").to_string();
    check("record: it is done with a file in Recordings", v["state"] == "done" && file.contains("Recordings") && file.ends_with(".mp4"), v.to_string());
    let probe = |entries: &str| -> String {
        util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", entries, "-of", "csv=p=0"]).arg(&file).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
    };
    let streams = probe("stream=codec_type,start_time,duration");
    let dur: f64 = probe("format=duration").trim().parse().unwrap_or(0.0);
    let video: Vec<f64> = streams.lines().find(|l| l.starts_with("video")).map(|l| l.split(',').skip(1).filter_map(|x| x.parse().ok()).collect()).unwrap_or_default();
    let audio: Vec<f64> = streams.lines().find(|l| l.starts_with("audio")).map(|l| l.split(',').skip(1).filter_map(|x| x.parse().ok()).collect()).unwrap_or_default();
    check("record: picture and sound start at 0", video.first().is_some_and(|v| *v < 0.3) && audio.first().is_some_and(|a| *a < 0.3), streams.replace('\n', " | "));
    check("record: it spans the time recorded, across the capture's new start", dur > 4.0 && dur < 9.0 + late, format!("{dur} s, fed {late:.2} s late"));
    check("record: the sound is as long as the picture", video.get(1).zip(audio.get(1)).is_some_and(|(v, a)| (v - a).abs() < 0.8 + late), format!("{}, fed {late:.2} s late", streams.replace(['\r', '\n'], " ")));
    let frames: u64 = util::hidden_cmd(&ffprobe).args(["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0"]).arg(&file).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().parse().unwrap_or(0)).unwrap_or(0);
    check("record: the pictures of both capture runs are in it", frames as f64 > dur * 30.0 * 0.7, format!("{frames} frames in {dur} s"));
    let pts = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(&file).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let times: Vec<f64> = pts.lines().filter_map(|l| l.trim().parse().ok()).collect();
    let rising = times.windows(2).filter(|w| w[1] <= w[0]).count();
    check("record: one timeline (the second run does not go back to 0)", !times.is_empty() && rising == 0 && times.last().is_some_and(|t| *t > 3.5), format!("{} back steps, last {:?}", rising, times.last()));
    let chapters = probe("chapter=start_time");
    check("record: the marker is a chapter", chapters.lines().filter_map(|l| l.trim_end_matches(',').parse::<f64>().ok()).collect::<Vec<_>>().as_slice().split_first().is_some_and(|(start, marks)| *start == 0.0 && marks.len() == 1 && marks[0] > 2.0), chapters.replace('\n', " | "));
    let tracks = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "a", "-show_entries", "stream=index:stream_tags", "-of", "csv=p=0"]).arg(&file).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    check("record: the microphone alone is one track, named", tracks.lines().count() == 1 && tracks.contains("Microphone"), tracks.replace('\n', " | "));
    let loud = util::hidden_cmd(&ffmpeg).args(["-hide_banner", "-nostats", "-i"]).arg(&file).args(["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"]).output().map(|o| String::from_utf8_lossy(&o.stderr).into_owned()).unwrap_or_default();
    let max_db = loud.lines().find_map(|l| l.split("max_volume:").nth(1)).and_then(|v| v.trim().trim_end_matches(" dB").parse::<f64>().ok()).unwrap_or(-99.0);
    check("record: the microphone's sound is in it", max_db > -20.0, format!("max {max_db} dB"));
    let listed = core.lib.lock().unwrap().clips.iter().any(|c| c.path.eq_ignore_ascii_case(&file) && c.folder == "Recordings");
    check("record: the file is in the library under Recordings", listed, String::new());
    core.rec.stop();
    let cfg2 = crate::recorder::CaptureCfg { buffer_dir: dir.clone(), ..cfg };
    core.rec.test_no_devices();
    core.rec.start(vec![cfg2.clone()]);
    let feeder = {
        let core = core.clone();
        let ts = ts.clone();
        std::thread::spawn(move || {
            let (began, mut pushed, mut late) = (Instant::now(), 0, 0f64);
            let per = (ts.len() / TS) / 80;
            let mut k = 0u64;
            let pkts: Vec<&[u8]> = ts.chunks_exact(TS).collect();
            for (i, chunk) in pkts.chunks(per.max(1)).enumerate().chain(pkts.chunks(per.max(1)).enumerate()) {
                let tone: Vec<i16> = (0..4800).flat_map(|_| {
                    k += 1;
                    let v = ((k as f64 / 48_000.0 * 440.0 * std::f64::consts::TAU).sin() * 9000.0) as i16;
                    [v, v]
                }).collect();
                core.rec.test_push(&chunk.concat(), util::now_secs(), i == 0, &tone);
                pushed += 1;
                late = late.max(lateness(began, pushed));
                pace(began, pushed);
            }
            late
        })
    };
    std::thread::sleep(Duration::from_millis(600));
    let t0 = Instant::now();
    let st = start(&core);
    check("pause: a recording starts", st.is_ok() && wait("on", 15), format!("{st:?}"));
    std::thread::sleep(Duration::from_millis(1500));
    let p = pause(&core);
    check("pause: it says paused", p.as_ref().is_ok_and(|v| v["paused"] == true), format!("{p:?}"));
    std::thread::sleep(Duration::from_millis(2500));
    let p = pause(&core);
    check("pause: and resumed", p.as_ref().is_ok_and(|v| v["paused"] == false), format!("{p:?}"));
    std::thread::sleep(Duration::from_millis(1200));
    let sp = split(&core);
    check("split: a new recording takes over", sp.is_ok() && recording(), format!("{sp:?}"));
    std::thread::sleep(Duration::from_millis(2500));
    stop(&core);
    let until = Instant::now() + Duration::from_secs(60);
    while (recording() || WRITING.load(Ordering::SeqCst) > 0) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    check("split: both recordings finish once stopped", !recording() && WRITING.load(Ordering::SeqCst) == 0, format!("{} still being written", WRITING.load(Ordering::SeqCst)));
    let elapsed = t0.elapsed().as_secs_f64();
    let late = feeder.join().unwrap_or(0.0);
    let mut files: Vec<PathBuf> = std::fs::read_dir(clips.join("Recordings")).map(|d| d.flatten().map(|e| e.path()).filter(|p| p.to_string_lossy() != file).collect()).unwrap_or_default();
    files.sort_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
    check("split: two files", files.len() == 2, format!("{files:?}"));
    let info = |f: &Path| -> (f64, f64, f64, usize) {
        let out = util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "csv=p=0"]).arg(f).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let get = |k: &str| out.lines().find(|l| l.starts_with(k)).and_then(|l| l.split(',').nth(1)).and_then(|x| x.trim().parse().ok()).unwrap_or(0.0);
        let pts = util::hidden_cmd(&ffprobe).args(["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0"]).arg(f).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let t: Vec<f64> = pts.lines().filter_map(|l| l.trim().parse().ok()).collect();
        let back = t.windows(2).filter(|w| w[1] <= w[0]).count();
        let big = t.windows(2).map(|w| w[1] - w[0]).fold(0f64, f64::max);
        (get("video"), get("audio"), big, back + t.is_empty() as usize)
    };
    if files.len() == 2 {
        let (v1, a1, gap1, back1) = info(&files[0]);
        let (v2, a2, gap2, back2) = info(&files[1]);
        check("pause: the paused time is left out", v1 > 1.0 && v1 + v2 < elapsed - 1.0, format!("{v1:.2} + {v2:.2} s of {elapsed:.2} s"));
        check("pause: no gap in the picture where it paused", gap1 < 0.2 && back1 == 0, format!("biggest step {gap1:.3} s, {back1} back"));
        check("pause: sound as long as the picture", (v1 - a1).abs() < 0.5, format!("{v1:.2} / {a1:.2}"));
        check("split: the second file starts at its own 0 and runs on", v2 > 1.5 && gap2 < 0.2 && back2 == 0 && (v2 - a2).abs() < 0.5 + late, format!("{v2:.2} / {a2:.2} s, step {gap2:.3}, fed {late:.2} s late"));
    }
    test_pause(&core, &ffmpeg, &ts, cfg2.clone(), &mut check);
    test_tracks(&core, &ffmpeg, &ts, cfg2.clone(), &mut check);
    core.rec.stop();
    core.rec.test_no_devices();
    core.rec.start(vec![cfg2]);
    let before = crate::sound::failed_plays();
    let mut begun = Ok(json!({}));
    for (i, chunk) in ts.chunks_exact(TS).collect::<Vec<_>>().chunks((ts.len() / TS / 80).max(1)).enumerate().take(50) {
        core.rec.test_push(&chunk.concat(), util::now_secs(), i == 0, &tone(440.0, i * 4800, 4800));
        std::thread::sleep(Duration::from_millis(100));
        if i == 6 {
            begun = start(&core);
        }
    }
    let on = status()["state"] == "on";
    core.rec.stop();
    let until = Instant::now() + Duration::from_secs(20);
    while recording() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    let heard = crate::sound::failed_plays() - before;
    check("record: one that ends by itself is heard once", on && !recording() && status()["state"] == "failed" && heard == 1, format!("{begun:?}, heard {heard}, {}", status()));
    check("record: with clipping paused it says why", start(&core).is_err_and(|e| e.contains("paused")), String::new());
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(&src);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{passed} passed, {failed} failed");
    }
}

fn tone(hz: f64, from: usize, frames: usize) -> Vec<i16> {
    (from..from + frames).flat_map(|k| [((k as f64 / RATE as f64 * hz * std::f64::consts::TAU).sin() * 6000.0) as i16; 2]).collect()
}

/// The level in dB of one tone in one track, for each piece of that many frames at 16 kHz.
fn levels_of(ffmpeg: &Path, file: &str, track: usize, hz: u32, piece: usize) -> Vec<f64> {
    let args = ["-v", "error", "-nostdin", "-i", file, "-map", &format!("0:a:{track}"), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"].map(String::from);
    let pcm: Vec<f64> = util::hidden_cmd(ffmpeg).args(args).output().map(|o| o.stdout).unwrap_or_default().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64 / 32768.0).collect();
    let at = |part: &[f64], f: fn(f64) -> f64| part.iter().enumerate().map(|(i, x)| x * f(i as f64 / 16_000.0 * hz as f64 * std::f64::consts::TAU)).sum::<f64>() / part.len() as f64 * 2.0;
    pcm.chunks_exact(piece).map(|part| tracks::db(at(part, f64::sin).hypot(at(part, f64::cos)))).collect()
}

/// The microphone hears 440 Hz while it records, 1500 Hz from the press of Pause on, and 700 Hz from Resume on.
fn test_pause(core: &Arc<Core>, ffmpeg: &Path, ts: &[u8], cfg: crate::recorder::CaptureCfg, check: &mut dyn FnMut(&str, bool, String)) {
    let pieces: Vec<Vec<u8>> = ts.chunks_exact(TS).collect::<Vec<_>>().chunks((ts.len() / TS / 80).max(1)).map(|c| c.concat()).collect();
    let split_first = std::cell::Cell::new(false);
    // The picture moves for `moves` tenths of a second, the pause is pressed after 2.4 s and lasts 3 s.
    let recorded = |moves: usize, resume: bool, denoise: bool| -> (String, f64) {
        core.settings.lock().unwrap().mic_denoise = denoise;
        core.rec.stop();
        core.rec.test_no_devices();
        core.rec.start(vec![cfg.clone()]);
        let (mut hz, mut begun, mut kept) = (440.0, Instant::now(), 0.0);
        let began = Instant::now();
        for i in 0..if resume { 78 } else { 54 } {
            match i {
                4 => {
                    let _ = start(core);
                    begun = Instant::now();
                }
                23 if split_first.get() => drop(split(core)),
                24 => {
                    let _ = pause(core);
                    kept += begun.elapsed().as_secs_f64();
                    hz = 1500.0;
                }
                54 => {
                    let _ = pause(core);
                    begun = Instant::now();
                    hz = 700.0;
                }
                _ => {}
            }
            std::thread::sleep(Duration::from_millis(100 * (i as u64 + 1)).saturating_sub(began.elapsed()));
            let picture: &[u8] = if i < moves { &pieces[i % pieces.len()] } else { &[] };
            core.rec.test_push(picture, util::now_secs(), i == 0, &tone(hz, i * 4800, 4800));
        }
        stop(core);
        if resume {
            kept += begun.elapsed().as_secs_f64();
        }
        let until = Instant::now() + Duration::from_secs(60);
        while (recording() || at_work()) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        core.settings.lock().unwrap().mic_denoise = false;
        (status()["file"].as_str().unwrap_or("").to_string(), kept)
    };
    let top = |v: &[f64]| v.iter().copied().fold(-120.0, f64::max);
    // What is pressed right after a split is for the recording that still waits for its end too.
    let _ = std::fs::remove_dir_all(PathBuf::from(&core.settings().clips_dir).join("Split"));
    core.settings.lock().unwrap().record_folder = "Split".into();
    split_first.set(true);
    recorded(20, false, false);
    split_first.set(false);
    core.settings.lock().unwrap().record_folder = "Recordings".into();
    let parts: Vec<String> = std::fs::read_dir(PathBuf::from(&core.settings().clips_dir).join("Split")).into_iter().flatten().flatten().map(|e| e.path().to_string_lossy().into_owned()).collect();
    let loud: Vec<(f64, f64)> = parts.iter().map(|f| (top(&levels_of(ffmpeg, f, 0, 440, 1600)), top(&levels_of(ffmpeg, f, 0, 1500, 1600)))).collect();
    check("split of a still picture, then stop: one file with all of it, and no failure", parts.len() == 1 && status()["state"] != "failed", format!("{parts:?}, {}", status()));
    check("pause, right after a split: nothing said in the pause is in either file", loud.iter().any(|l| l.0 > -20.0) && loud.iter().all(|l| l.1 < -40.0), format!("440 and 1500 Hz {loud:.0?} dB, {}", status()));
    let (file, _) = recorded(3, false, false);
    let said = top(&levels_of(ffmpeg, &file, 0, 440, 1600));
    check("a picture that stood still before the recording began: the sound is recorded all the same", status()["state"] == "done" && said > -20.0, format!("440 Hz {said:.0} dB, {}", status()));
    for (name, moves, resume, denoise) in [("a still picture, then stop", 20, false, false), ("a still picture, then resume", 20, true, false), ("a still picture and noise suppression", 20, true, true), ("a moving picture", 78, true, false)] {
        let (file, kept) = recorded(moves, resume, denoise);
        let heard = |hz: u32| levels_of(ffmpeg, &file, 0, hz, 1600);
        let (before, during, after) = (heard(440), heard(1500), heard(700));
        check(&format!("pause, {name}: nothing said in the pause is in the file"), !during.is_empty() && top(&during) < -40.0, format!("1500 Hz {during:.0?} dB"));
        check(&format!("pause, {name}: what was said before it is there"), denoise || top(&before) > -20.0, format!("440 Hz {before:.0?} dB"));
        if resume {
            // 0.1 s at each end can be cut in the middle.
            let there = after.iter().filter(|l| **l > -25.0).count();
            check(&format!("pause, {name}: all that is said from Resume on is there"), denoise || there >= if moves < 78 { 21 } else { 12 }, format!("700 Hz {after:.0?} dB"));
        }
        let long = before.len() as f64 / 10.0;
        check(&format!("pause, {name}: as long as what was recorded"), long > kept - 1.3 && long < kept + 1.2, format!("{long:.1} s of {kept:.1} s"));
        let pictures: usize = util::hidden_cmd(ffmpeg).args(["-v", "error", "-i", &file, "-map", "0:v", "-c", "copy", "-f", "framecrc", "-"]).output().map_or(0, |o| String::from_utf8_lossy(&o.stdout).lines().filter(|l| l.starts_with("0,")).count());
        check(&format!("pause, {name}: it has its pictures"), pictures > 40, format!("{pictures}"));
    }
}

/// The microphone is on in all of these and hears 440 Hz, the game plays 900 Hz, and Discord never runs.
fn test_tracks(core: &Arc<Core>, ffmpeg: &Path, ts: &[u8], cfg: crate::recorder::CaptureCfg, check: &mut dyn FnMut(&str, bool, String)) {
    let wait = |what: &dyn Fn() -> bool, secs: u64| {
        let until = Instant::now() + Duration::from_secs(secs);
        while !what() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        what()
    };
    let levels = |file: &str, track: usize, hz: u32| levels_of(ffmpeg, file, track, hz, 16_000);
    let top = |v: &[f64]| v.iter().copied().fold(-120.0, f64::max);
    let lengths = |file: &str| -> Vec<f64> { (0..track_names(ffmpeg, Path::new(file)).len()).map(|i| {
        let args = ["-v", "error", "-nostdin", "-i", file, "-map", &format!("0:a:{i}"), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"].map(String::from);
        util::hidden_cmd(ffmpeg).args(args).output().map_or(0.0, |o| o.stdout.len() as f64 / 32_000.0)
    }).collect() };
    let game = crate::procaudio::global();
    // The microphone hears something from `mic_at` seconds on, and the game plays from `game_at` on.
    let mut recorded = |change: &dyn Fn(&mut Settings), mic_at: f64, game_at: Option<f64>, mark: bool| -> String {
        change(&mut core.settings.lock().unwrap());
        core.rec.stop();
        core.rec.test_no_devices();
        core.rec.start(vec![cfg.clone()]);
        game.off();
        game.sync(None, crate::procaudio::RingCfg { max_secs: 60.0, window: None, dir: cfg.buffer_dir.clone() });
        let stopped = Arc::new(AtomicBool::new(false));
        let feeder = {
            let (core, ts, stopped) = (core.clone(), ts.to_vec(), stopped.clone());
            std::thread::spawn(move || {
                let began = Instant::now();
                let pieces: Vec<&[u8]> = ts.chunks_exact(TS).collect::<Vec<_>>().chunks((ts.len() / TS / 80).max(1)).map(|c| &ts[(c[0].as_ptr() as usize - ts.as_ptr() as usize)..][..c.len() * TS]).collect();
                for (i, piece) in pieces.iter().enumerate() {
                    if stopped.load(Ordering::SeqCst) {
                        return;
                    }
                    let heard = if i as f64 * 0.1 >= mic_at { tone(440.0, i * 4800, 4800) } else { vec![0; 9600] };
                    let now = util::now_secs();
                    core.rec.test_push(piece, now, i == 0, &heard);
                    if game_at.is_some_and(|at| i as f64 * 0.1 >= at) {
                        crate::procaudio::global().feed(&tone(900.0, i * 4800, 4800), now - 0.1);
                    }
                    std::thread::sleep(Duration::from_millis(100 * (i as u64 + 1)).saturating_sub(began.elapsed()));
                }
            })
        };
        std::thread::sleep(Duration::from_millis(600));
        let started = start(core);
        let on = wait(&|| status()["state"] == "on", 15);
        std::thread::sleep(Duration::from_millis(2500));
        if mark {
            let _ = marker(core);
        }
        std::thread::sleep(Duration::from_millis(2500));
        stop(core);
        let ended = wait(&|| !recording() && !at_work(), 60);
        stopped.store(true, Ordering::SeqCst);
        let _ = feeder.join();
        check("tracks: a recording is made", started.is_ok() && on && ended && status()["state"] == "done", status().to_string());
        status()["file"].as_str().unwrap_or("").to_string()
    };
    let base = |s: &mut Settings, format: &str| {
        (s.capture_mode, s.record_format) = ("desktop".into(), format.into());
        (s.desktop_audio, s.mic, s.game_audio, s.discord_audio, s.record_tracks, s.mic_denoise) = (false, true, true, true, true, false);
        s.split_audio = false;
    };
    let alone = crate::procaudio::supported();
    let clip = |file: &str| core.lib.lock().unwrap().clips.iter().find(|c| c.path.eq_ignore_ascii_case(file)).cloned().unwrap_or_default();
    let mut results = Vec::new();
    for format in ["mp4", "mkv"] {
        let late = recorded(&|s| base(s, format), 0.0, Some(3.0), true);
        let never = recorded(&|s| base(s, format), 0.0, None, false);
        results.push((format, late, never));
    }
    let single = recorded(&|s| { base(s, "mp4"); s.record_tracks = false; }, 0.0, Some(0.0), false);
    let quiet = recorded(&|s| { base(s, "mp4"); s.mic_denoise = true; }, 3.0, Some(3.0), false);
    let with_desktop = recorded(&|s| { base(s, "mp4"); s.desktop_audio = true; }, 0.0, Some(0.0), false);
    let names = |file: &str| track_names(ffmpeg, Path::new(file));
    for (format, late, never) in &results {
        let got = names(late);
        if alone {
            check(&format!("tracks, {format}: a game heard late has its track, Discord that never ran has none"), got == [MIX, "Microphone", "Game"] && clip(late).audio_tracks == 3, format!("{got:?}, listed with {}", clip(late).audio_tracks));
            let (g, m, mix_g, mix_m) = (levels(late, 2, 900), levels(late, 2, 440), levels(late, 0, 900), levels(late, 0, 440));
            check(&format!("tracks, {format}: the Game track is silent until the game is heard"), g.first().is_some_and(|x| *x < -70.0) && top(&g) > -20.0 && top(&m) < -60.0, format!("900 Hz {g:.0?}, 440 Hz {m:.0?} dB"));
            check(&format!("tracks, {format}: without Desktop the Mix has the microphone and the game, each once"), (top(&mix_g) - top(&g)).abs() < 1.0 && (top(&mix_m) - top(&levels(late, 1, 440))).abs() < 1.0, format!("900 Hz {mix_g:.0?}, 440 Hz {mix_m:.0?} dB"));
        }
        let long = lengths(late);
        check(&format!("tracks, {format}: all of one length"), !long.is_empty() && long.iter().all(|l| (l - long[0]).abs() < 0.03 && *l > 4.0), format!("{long:.2?} s"));
        let chapters = chapters_of(ffmpeg, late);
        check(&format!("tracks, {format}: the marker is still there"), chapters == if format == &"mp4" { 2 } else { 1 }, format!("{chapters}"));
        check(&format!("tracks, {format}: a game that never was heard leaves the microphone alone, and no copy of it"), names(never) == ["Microphone"] && top(&levels(never, 0, 440)) > -20.0, format!("{:?}", names(never)));
    }
    check("tracks: separate tracks off gives one mix", names(&single) == [MIX] && top(&levels(&single, 0, 440)) > -20.0, format!("{:?}", names(&single)));
    if alone {
        check("tracks: that mix has the game too when Desktop is off", top(&levels(&single, 0, 900)) > -20.0, String::new());
        let (mix, own) = (top(&levels(&with_desktop, 0, 900)), top(&levels(&with_desktop, 3, 900)));
        check("tracks: with Desktop on the game is not added to the Mix, which Desktop brings it to", names(&with_desktop) == [MIX, "Desktop", "Microphone", "Game"] && mix < -60.0 && own > -20.0, format!("{:?}, Mix {mix:.0}, Game {own:.0} dB", names(&with_desktop)));
    }
    if alone {
        let begins = |track: usize| -> f64 {
            let args = ["-v", "error", "-nostdin", "-i", &quiet, "-map", &format!("0:a:{track}"), "-ac", "1", "-ar", "16000", "-f", "s16le", "-"].map(String::from);
            let pcm = util::hidden_cmd(ffmpeg).args(args).output().map(|o| o.stdout).unwrap_or_default();
            pcm.chunks_exact(2).position(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs() > 1500).map_or(-1.0, |n| n as f64 / 16_000.0)
        };
        let (mic, game) = (begins(1), begins(2));
        check("tracks: with noise suppression the microphone is still in time with the game", mic > 0.5 && (mic - game).abs() < 0.03, format!("the microphone begins at {mic:.3} s, the game at {game:.3} s"));
    }
    game.off();
    {
        let mut s = core.settings.lock().unwrap();
        base(&mut s, "mp4");
        (s.game_audio, s.discord_audio) = (false, false);
    }
    // Glint closed or crashed before the file was finished.
    for format in ["mp4", "mkv"] {
        let file = PathBuf::from(&core.settings().clips_dir).join("Recordings").join(format!("Cut off {format}.{format}"));
        let text = file.to_string_lossy().into_owned();
        let all: Vec<String> = [MIX, "Desktop", "Microphone", "Game", "Discord"].map(String::from).to_vec();
        let mut cmd = util::hidden_cmd(ffmpeg);
        cmd.args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2"]);
        all.iter().enumerate().for_each(|(i, _)| { cmd.args(["-f", "lavfi", "-i", &format!("sine=f={}:d=2", 300 * (i + 1))]); });
        cmd.args(["-map", "0:v"]);
        (1..=all.len()).for_each(|i| { cmd.args(["-map", &format!("{i}:a")]); });
        let made = cmd.args(crate::clip::name_args(&all)).args(["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"]).arg(&file).status().is_ok_and(|s| s.success());
        finish_tracks(&text, vec!["Game".into()], vec!["Discord".into(), "Game".into()]);
        let noted = || util::read_json_kept::<Vec<Owed>>(&owed_file()).unwrap_or_default().into_iter().find(|o| o.file == text);
        let kept = wait(&|| noted().is_some(), 10);
        let note = noted();
        TOLD.lock().unwrap().clear();
        let _ = crate::import::import_files(core, vec![text.clone()], false, "Recordings", "");
        finish_owed(core);
        let (got, c) = (names(&text), clip(&text));
        check(&format!("tracks, {format}: the next start finishes a recording that was cut off"), made && kept && got == [MIX, "Desktop", "Microphone", "Discord"] && c.audio_tracks == 4 && c.in_desktop == ["Discord"] && noted().is_none(), format!("{got:?}, {:?}, note {note:?}", c.in_desktop));
        let discord = levels(&text, 3, 1500);
        check(&format!("tracks, {format}: each name is still on its own sound"), top(&discord) > -30.0, format!("{discord:.0?} dB"));
        // The crash came after the file was replaced and before that was written down.
        change_owed(|all| all.extend(note.clone()));
        finish_owed(core);
        check(&format!("tracks, {format}: done twice it takes nothing else out"), names(&text) == got && noted().is_none(), format!("{:?}", names(&text)));
    }
}

fn chapters_of(ffmpeg: &Path, file: &str) -> usize {
    let Some(ffprobe) = crate::library::ffprobe_for(ffmpeg) else { return 0 };
    util::hidden_cmd(&ffprobe).args(["-v", "error", "-show_entries", "chapter=start_time", "-of", "csv=p=0", file]).output().map_or(0, |o| String::from_utf8_lossy(&o.stdout).lines().filter(|l| !l.trim().is_empty()).count())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn a_track_that_ffmpeg_leaves_waiting_loses_nothing_and_holds_up_no_other() {
        let waiting = Arc::new(AtomicUsize::new(0));
        let (mut readers, mut writers) = (Vec::new(), Vec::new());
        for _ in 0..2 {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            readers.push(TcpStream::connect(l.local_addr().unwrap()).unwrap());
            writers.push(track_writer(l.accept().unwrap().0, waiting.clone()));
        }
        // Every third stretch is silence, which takes no memory while it waits.
        let sound: Vec<u8> = (0..32 << 20).map(|i: usize| if i / 100_003 % 3 == 2 { 0 } else { (i % 251) as u8 }).collect();
        let mut loud = 0;
        for bytes in sound.chunks(100_003) {
            for w in &writers {
                let piece = Piece::of(bytes.to_vec());
                loud += piece.held();
                waiting.fetch_add(piece.held(), Ordering::SeqCst);
                w.send(piece).unwrap();
            }
        }
        assert!(loud < sound.len() * 2 * 7 / 10, "{loud}");
        drop(writers);
        for r in readers.iter_mut().rev() {
            let mut got = Vec::new();
            r.read_to_end(&mut got).unwrap();
            assert!(got == sound);
        }
        assert_eq!(waiting.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_track_that_ffmpeg_closed_keeps_no_sound() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        drop(TcpStream::connect(l.local_addr().unwrap()).unwrap());
        let waiting = Arc::new(AtomicUsize::new(0));
        let w = track_writer(l.accept().unwrap().0, waiting.clone());
        for _ in 0..200 {
            waiting.fetch_add(1 << 20, Ordering::SeqCst);
            w.send(Piece::Sound(vec![1; 1 << 20])).unwrap();
        }
        let until = Instant::now() + Duration::from_secs(10);
        while waiting.load(Ordering::SeqCst) > 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(waiting.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn each_piece_has_as_many_samples_as_are_kept_for_its_time() {
        let mut ring = crate::audio::AudioRing::new();
        ring.configure(RATE, 60.0);
        (1..=4_000).for_each(|k| ring.push(&[7; 960], 100.004_321_7 + k as f64 / 100.0));
        // Three pauses, at the times of pictures.
        let spans = [(101.012_345_6, 107.000_010_3), (109.3, 109.300_01), (110.033_333_3, 118.516_674_9), (120.500_005_2, f64::INFINITY)];
        let (mut from, mut all) = (101.012_345_6, 0);
        for block in [0.040_1, 0.041_333_3, 0.052_7].iter().cycle() {
            let to = whole(from + block);
            for (a, b, frames) in pieces(&spans, from, to) {
                assert_eq!(ring.slices(&[(a, b)]).unwrap().data.len(), frames * 2, "{a} to {b}");
                all += frames;
            }
            from = to;
            if from > 139.0 {
                break;
            }
        }
        let off = all as f64 - rec_time(&spans, from) * RATE as f64;
        assert!(off.abs() < 3.0, "{off} samples off after three pauses");
    }
}
