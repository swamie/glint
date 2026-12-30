use crate::settings::Settings;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
#[cfg(windows)]
use windows::core::PCWSTR;
#[cfg(windows)]
use windows::Win32::Foundation::HMODULE;
#[cfg(windows)]
use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_MEMORY, SND_NODEFAULT};

const RATE: u32 = 44_100;

pub const SOUNDS: [(&str, &str); 16] = [
    ("chirp", "Chirp"),
    ("blip", "Blip"),
    ("double", "Double blip"),
    ("ding", "Ding"),
    ("chime", "Chime"),
    ("glass", "Glass"),
    ("pop", "Pop"),
    ("bubble", "Bubble"),
    ("click", "Click"),
    ("tick", "Tick"),
    ("shutter", "Camera shutter"),
    ("arcade", "Arcade"),
    ("levelup", "Level up"),
    ("laser", "Laser"),
    ("drop", "Drop"),
    ("knock", "Knock"),
];

const FAILED: &str = "failed";
const REC_START: &str = "rec-start";
const REC_STOP: &str = "rec-stop";
const OWN: [&str; 3] = [FAILED, REC_START, REC_STOP];

pub const REC_START_HEARD: std::time::Duration = std::time::Duration::from_millis(450);

#[derive(Clone, Copy)]
enum Wave {
    Sine,
    Square,
    Saw,
    Tri,
}

fn tone(b: &mut Vec<f32>, at: f32, dur: f32, f0: f32, f1: f32, wave: Wave, amp: f32, shape: f32) {
    let start = (at * RATE as f32) as usize;
    let n = (dur * RATE as f32) as usize;
    if b.len() < start + n {
        b.resize(start + n, 0.0);
    }
    let mut phase = 0f32;
    for i in 0..n {
        let t = i as f32 / n as f32;
        phase += (f0 + (f1 - f0) * t) / RATE as f32;
        let p = phase.fract();
        let v = match wave {
            Wave::Sine => (p * std::f32::consts::TAU).sin(),
            Wave::Square => if p < 0.5 { 0.6 } else { -0.6 },
            Wave::Saw => (2.0 * p - 1.0) * 0.7,
            Wave::Tri => 4.0 * (p - 0.5).abs() - 1.0,
        };
        let env = (i as f32 / (0.003 * RATE as f32)).min(1.0) * (1.0 - t).powf(shape);
        b[start + i] += v * env * amp;
    }
}

fn noise(b: &mut Vec<f32>, at: f32, dur: f32, amp: f32, shape: f32, smooth: f32) {
    let start = (at * RATE as f32) as usize;
    let n = (dur * RATE as f32) as usize;
    if b.len() < start + n {
        b.resize(start + n, 0.0);
    }
    let mut seed = 0x2545_F491u32;
    let mut low = 0f32;
    for i in 0..n {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let white = (seed >> 8) as f32 / 8_388_608.0 - 1.0;
        low += (white - low) * (1.0 - smooth);
        let t = i as f32 / n as f32;
        let env = (i as f32 / (0.002 * RATE as f32)).min(1.0) * (1.0 - t).powf(shape);
        b[start + i] += low * env * amp;
    }
}

fn synth(id: &str) -> Vec<f32> {
    use Wave::*;
    let mut b = Vec::new();
    match id {
        "blip" => tone(&mut b, 0.0, 0.08, 1245.0, 1245.0, Sine, 1.0, 2.0),
        "double" => {
            tone(&mut b, 0.0, 0.07, 880.0, 880.0, Sine, 1.0, 1.5);
            tone(&mut b, 0.1, 0.1, 1320.0, 1320.0, Sine, 1.0, 2.0);
        }
        "ding" => {
            tone(&mut b, 0.0, 0.7, 1568.0, 1568.0, Sine, 1.0, 3.0);
            tone(&mut b, 0.0, 0.6, 3136.0, 3136.0, Sine, 0.35, 4.0);
            tone(&mut b, 0.0, 0.4, 4704.0, 4704.0, Sine, 0.15, 5.0);
        }
        "chime" => {
            for (i, f) in [1046.5, 1318.5, 1568.0].into_iter().enumerate() {
                tone(&mut b, i as f32 * 0.09, 0.5, f, f, Sine, 1.0, 3.0);
                tone(&mut b, i as f32 * 0.09, 0.3, f * 2.0, f * 2.0, Sine, 0.2, 4.0);
            }
        }
        "glass" => {
            tone(&mut b, 0.0, 0.55, 2637.0, 2637.0, Sine, 1.0, 4.0);
            tone(&mut b, 0.0, 0.5, 3951.0, 3951.0, Sine, 0.5, 5.0);
            tone(&mut b, 0.0, 0.3, 5274.0, 5274.0, Sine, 0.25, 6.0);
        }
        "pop" => tone(&mut b, 0.0, 0.07, 520.0, 140.0, Sine, 1.0, 1.5),
        "bubble" => tone(&mut b, 0.0, 0.12, 280.0, 980.0, Sine, 1.0, 1.2),
        "click" => {
            noise(&mut b, 0.0, 0.016, 1.0, 2.0, 0.2);
            tone(&mut b, 0.0, 0.02, 2400.0, 1800.0, Sine, 0.5, 2.0);
        }
        "tick" => tone(&mut b, 0.0, 0.035, 2000.0, 2000.0, Tri, 1.0, 2.0),
        "shutter" => {
            noise(&mut b, 0.0, 0.03, 1.0, 1.5, 0.35);
            tone(&mut b, 0.0, 0.02, 1700.0, 1200.0, Sine, 0.4, 2.0);
            noise(&mut b, 0.075, 0.055, 0.8, 2.0, 0.55);
        }
        "arcade" => {
            tone(&mut b, 0.0, 0.07, 988.0, 988.0, Square, 1.0, 0.6);
            tone(&mut b, 0.07, 0.32, 1319.0, 1319.0, Square, 1.0, 2.5);
        }
        "levelup" => {
            for (i, f) in [523.3, 659.3, 784.0, 1046.5].into_iter().enumerate() {
                tone(&mut b, i as f32 * 0.065, if i == 3 { 0.34 } else { 0.11 }, f, f, Tri, 1.0, if i == 3 { 2.5 } else { 1.0 });
            }
        }
        "laser" => tone(&mut b, 0.0, 0.17, 1900.0, 260.0, Saw, 1.0, 1.3),
        "drop" => {
            tone(&mut b, 0.0, 0.08, 1175.0, 1175.0, Sine, 1.0, 1.5);
            tone(&mut b, 0.09, 0.16, 784.0, 784.0, Sine, 1.0, 2.0);
        }
        REC_START => {
            tone(&mut b, 0.0, 0.05, 587.3, 587.3, Tri, 0.9, 0.8);
            tone(&mut b, 0.075, 0.05, 587.3, 587.3, Tri, 0.9, 0.8);
            tone(&mut b, 0.15, 0.17, 880.0, 880.0, Tri, 1.0, 1.2);
        }
        REC_STOP => {
            tone(&mut b, 0.0, 0.17, 880.0, 880.0, Tri, 1.0, 1.2);
            tone(&mut b, 0.185, 0.05, 587.3, 587.3, Tri, 0.9, 0.8);
            tone(&mut b, 0.26, 0.06, 587.3, 587.3, Tri, 0.9, 0.8);
        }
        FAILED => {
            tone(&mut b, 0.0, 0.16, 440.0, 392.0, Tri, 1.0, 0.8);
            tone(&mut b, 0.18, 0.34, 294.0, 196.0, Tri, 1.0, 1.4);
        }
        "knock" => {
            tone(&mut b, 0.0, 0.07, 190.0, 95.0, Sine, 1.0, 2.0);
            noise(&mut b, 0.0, 0.012, 0.3, 2.0, 0.7);
            tone(&mut b, 0.12, 0.08, 175.0, 88.0, Sine, 0.9, 2.0);
            noise(&mut b, 0.12, 0.012, 0.25, 2.0, 0.7);
        }
        _ => tone(&mut b, 0.0, 0.17, 720.0, 1240.0, Sine, 1.0, 1.6),
    }
    b
}

pub fn wav(id: &str, volume: u32) -> Vec<u8> {
    let samples = synth(id);
    let peak = samples.iter().fold(0f32, |m, v| m.max(v.abs())).max(1e-6);
    let gain = 0.6 * (volume.min(100) as f32 / 100.0) / peak;
    let pcm: Vec<u8> = samples.iter().flat_map(|v| ((v * gain * 32767.0) as i16).to_le_bytes()).collect();
    wav_file(&pcm, 1)
}

fn wav_file(pcm: &[u8], channels: u16) -> Vec<u8> {
    let mut w = Vec::with_capacity(44 + pcm.len());
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes());
    w.extend_from_slice(&channels.to_le_bytes());
    w.extend_from_slice(&RATE.to_le_bytes());
    w.extend_from_slice(&(RATE * 2 * channels as u32).to_le_bytes());
    w.extend_from_slice(&(2 * channels).to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    w.extend_from_slice(pcm);
    w
}

pub const CUSTOM_MAX_SECS: f32 = 15.0;

pub fn custom_span(start: f32, end: f32) -> (f32, f32) {
    let start = if start.is_finite() { start.clamp(0.0, 3600.0) } else { 0.0 };
    let len = if end.is_finite() && end > start + 0.02 { (end - start).min(CUSTOM_MAX_SECS) } else { CUSTOM_MAX_SECS };
    (start, len)
}

fn volume_step(volume: u32) -> u32 {
    ((volume.min(100) + 4) / 5 * 5).max(5)
}

fn custom_key(file: &str, start: f32, end: f32, volume: u32) -> String {
    let (start, len) = custom_span(start, end);
    let meta = std::fs::metadata(file.trim()).ok();
    let stamp = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0);
    format!("{}|{}|{stamp}|{start:.3}|{len:.3}|{}", file.trim(), meta.map(|m| m.len()).unwrap_or(0), volume_step(volume))
}

pub fn decode_custom(ffmpeg: &Path, file: &str, start: f32, end: f32, volume: u32) -> Result<Vec<u8>, String> {
    let (start, len) = custom_span(start, end);
    let gain = volume_step(volume) as f32 / 100.0;
    let out = crate::util::hidden_cmd(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", &format!("{start:.3}"), "-i"])
        .arg(file.trim())
        .args(["-vn", "-t", &format!("{len:.3}"), "-af", &format!("volume={gain:.3}"), "-ac", "2", "-ar", &RATE.to_string(), "-f", "s16le", "pipe:1"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("Could not start ffmpeg: {e}"))?;
    let frames = out.stdout.len() / 4;
    if !out.status.success() || frames < RATE as usize / 100 {
        return Err("That sound file could not be read".into());
    }
    Ok(wav_file(&out.stdout[..frames * 4], 2))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    Clip,
    Shot,
    RecStart,
    RecStop,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Spec {
    pub name: String,
    pub file: String,
    pub start: f32,
    pub end: f32,
    pub volume: u32,
}

impl Spec {
    pub fn of(s: &Settings, which: Which, preview: bool) -> Option<Spec> {
        let clip = || Spec { name: s.sound_name.clone(), file: s.sound_file.clone(), start: s.sound_start, end: s.sound_end, volume: s.sound_volume };
        match which {
            Which::Clip => (s.sound || preview).then(clip),
            Which::RecStart => (s.rec_sound || preview).then(|| Spec { name: REC_START.into(), ..clip() }),
            Which::RecStop => (s.rec_sound || preview).then(|| Spec { name: REC_STOP.into(), ..clip() }),
            Which::Shot => match s.shot_sound_name.as_str() {
                "none" => None,
                "same" | "" => (s.sound || preview).then(clip),
                name => Some(Spec { name: name.to_string(), file: s.shot_sound_file.clone(), start: s.shot_sound_start, end: s.shot_sound_end, volume: s.shot_sound_volume }),
            },
        }
    }

    fn is_custom(&self) -> bool {
        self.name == "custom" && Path::new(self.file.trim()).is_file()
    }
}

static CUSTOM: Mutex<Vec<(String, Vec<u8>)>> = Mutex::new(Vec::new());
const CUSTOM_KEPT: usize = 2;

pub fn warm(spec: &Spec, ffmpeg_path: &str, min_volume: u32) -> bool {
    if !spec.is_custom() {
        return false;
    }
    let volume = spec.volume.max(min_volume);
    let key = custom_key(&spec.file, spec.start, spec.end, volume);
    if CUSTOM.lock().unwrap().iter().any(|(k, _)| *k == key) {
        return true;
    }
    let Some(ffmpeg) = crate::util::find_exe(ffmpeg_path, "ffmpeg") else { return false };
    match decode_custom(&ffmpeg, &spec.file, spec.start, spec.end, volume) {
        Ok(data) => {
            let mut kept = CUSTOM.lock().unwrap();
            if kept.len() >= CUSTOM_KEPT {
                // The oldest copy may be playing right now: stop it before its memory goes.
                #[cfg(windows)]
                unsafe {
                    let _ = PlaySoundW(PCWSTR::null(), HMODULE::default(), SND_ASYNC);
                }
                kept.remove(0);
            }
            kept.push((key, data));
            true
        }
        Err(e) => {
            crate::util::log(&format!("sound: {e} ({})", spec.file.trim()));
            false
        }
    }
}

pub fn warm_all(s: &Settings) {
    for which in [Which::Clip, Which::Shot] {
        if let Some(spec) = Spec::of(s, which, false) {
            warm(&spec, &s.ffmpeg_path, 0);
        }
    }
}

pub fn play_for(s: &Settings, which: Which) {
    if let Some(spec) = Spec::of(s, which, false) {
        play(&spec, 0);
    }
}

static FAILED_PLAYS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

pub fn failed_plays() -> u32 {
    FAILED_PLAYS.load(std::sync::atomic::Ordering::SeqCst)
}

pub fn play_failed(s: &Settings) {
    if let Some(spec) = Spec::of(s, Which::Clip, false) {
        FAILED_PLAYS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        play(&Spec { name: FAILED.into(), ..spec }, 0);
    }
}

/// A recording or a stream ended by itself. Either of the two switches lets it be heard.
pub fn play_ended(s: &Settings) {
    if let Some(spec) = [Which::RecStop, Which::Clip].into_iter().find_map(|w| Spec::of(s, w, false)) {
        FAILED_PLAYS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        play(&Spec { name: FAILED.into(), ..spec }, 0);
    }
}

/// A platform's connection broke, or is back.
pub fn play_line(s: &Settings, back: bool) {
    if let Some(spec) = Spec::of(s, Which::Clip, true) {
        play(&Spec { name: if back { REC_START } else { FAILED }.into(), ..spec }, 0);
    }
}

pub fn play(spec: &Spec, min_volume: u32) {
    let volume = spec.volume.max(min_volume);
    if volume == 0 {
        return;
    }
    let (id, file) = (spec.name.as_str(), spec.file.trim());
    if spec.is_custom() {
        let key = custom_key(file, spec.start, spec.end, volume);
        {
            let kept = CUSTOM.lock().unwrap();
            if let Some((_, data)) = kept.iter().find(|(k, _)| *k == key) {
                #[cfg(windows)]
                unsafe {
                    let _ = PlaySoundW(PCWSTR(data.as_ptr() as *const u16), HMODULE::default(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT);
                }
                #[cfg(not(windows))]
                play_wav(&key, data);
                return;
            }
        }
        if file.to_ascii_lowercase().ends_with(".wav") {
            #[cfg(windows)]
            {
                let wide: Vec<u16> = file.encode_utf16().chain(Some(0)).collect();
                unsafe {
                    let _ = PlaySoundW(PCWSTR(wide.as_ptr()), HMODULE::default(), SND_FILENAME | SND_ASYNC | SND_NODEFAULT);
                }
            }
            #[cfg(not(windows))]
            crate::pulse::play_file(Path::new(file));
            return;
        }
    }
    // An async sound plays from the buffer it was given, so each rendered sound
    // is kept for the life of the process. Volume moves in steps of 5 to bound that.
    static CACHE: Mutex<Option<HashMap<(String, u32), &'static [u8]>>> = Mutex::new(None);
    let id = if OWN.contains(&id) || SOUNDS.iter().any(|(s, _)| *s == id) { id } else { "chirp" };
    let step = (volume.min(100) + 4) / 5 * 5;
    let data: &'static [u8] = {
        let mut guard = CACHE.lock().unwrap();
        let map = guard.get_or_insert_with(HashMap::new);
        *map.entry((id.to_string(), step)).or_insert_with(|| Box::leak(wav(id, step).into_boxed_slice()))
    };
    #[cfg(windows)]
    unsafe {
        let _ = PlaySoundW(PCWSTR(data.as_ptr() as *const u16), HMODULE::default(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT);
    }
    #[cfg(not(windows))]
    play_wav(&format!("{id}-{step}"), data);
}

#[cfg(not(windows))]
fn play_wav(key: &str, data: &[u8]) {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut h);
    let file = crate::util::tmp_dir().join(format!("sound-{:016x}.wav", h.finish()));
    if std::fs::metadata(&file).map_or(true, |m| m.len() != data.len() as u64) && std::fs::write(&file, data).is_err() {
        return;
    }
    crate::pulse::play_file(&file);
}

pub fn self_checks() -> Vec<(String, bool, String)> {
    let mut out = Vec::new();
    let mut add = |name: &str, ok: bool, detail: String| out.push((name.to_string(), ok, detail));
    add("custom sound: no end means to the end, capped", custom_span(0.5, 0.0) == (0.5, CUSTOM_MAX_SECS) && custom_span(0.5, 0.2) == (0.5, CUSTOM_MAX_SECS), format!("{:?}", custom_span(0.5, 0.0)));
    add("custom sound: a part is start and length", custom_span(0.25, 0.75) == (0.25, 0.5) && custom_span(f32::NAN, f32::INFINITY) == (0.0, CUSTOM_MAX_SECS) && custom_span(-3.0, 100.0) == (0.0, CUSTOM_MAX_SECS), format!("{:?}", custom_span(0.25, 0.75)));
    {
        let mut st = Settings::default();
        let name = |s: &Settings, w: Which, p: bool| Spec::of(s, w, p).map(|x| x.name);
        st.sound_name = "ding".into();
        st.shot_sound_name = "same".into();
        add("screenshot sound: \"same\" follows the clip sound", name(&st, Which::Shot, false).as_deref() == Some("ding"), format!("{:?}", name(&st, Which::Shot, false)));
        st.sound = false;
        add("screenshot sound: \"same\" is silent while the clip sound is off", name(&st, Which::Shot, false).is_none() && name(&st, Which::Clip, false).is_none(), String::new());
        add("screenshot sound: Play still plays \"same\" with the clip sound off", name(&st, Which::Shot, true).as_deref() == Some("ding"), String::new());
        st.shot_sound_name = "shutter".into();
        st.shot_sound_volume = 70;
        let shot = Spec::of(&st, Which::Shot, false);
        add("screenshot sound: its own sound plays with the clip sound off", shot.as_ref().is_some_and(|x| x.name == "shutter" && x.volume == 70), format!("{shot:?}"));
        st.sound = true;
        add("screenshot sound: its own sound leaves the clip sound alone", name(&st, Which::Clip, false).as_deref() == Some("ding"), String::new());
        st.shot_sound_name = "none".into();
        add("screenshot sound: \"none\" plays nothing, even from Play", name(&st, Which::Shot, false).is_none() && name(&st, Which::Shot, true).is_none(), String::new());
        st.shot_sound_name = "custom".into();
        st.shot_sound_file = "C:/shot.mp3".into();
        st.shot_sound_start = 0.5;
        let shot = Spec::of(&st, Which::Shot, false);
        add("screenshot sound: a custom file uses the screenshot's own file and part", shot.as_ref().is_some_and(|x| x.file == "C:/shot.mp3" && x.start == 0.5 && st.sound_file.is_empty()), format!("{shot:?}"));
    }
    let all: Vec<&str> = OWN.into_iter().chain(SOUNDS.iter().map(|(id, _)| *id)).collect();
    let same: Vec<String> = all.iter().enumerate().flat_map(|(i, a)| all[i + 1..].iter().filter(move |b| wav(a, 100) == wav(b, 100)).map(move |b| format!("{a} = {b}"))).collect();
    add("the failed clip and the start and stop of a recording have sounds of their own, not ones to choose", same.is_empty(), same.join(", "));
    {
        let mut st = Settings { sound: false, sound_volume: 70, ..Settings::default() };
        let of = |s: &Settings, w: Which, p: bool| Spec::of(s, w, p).map(|x| (x.name, x.volume));
        add("recording sound: on with the clip sound off, at the same volume", of(&st, Which::RecStart, false) == Some((REC_START.into(), 70)) && of(&st, Which::RecStop, false) == Some((REC_STOP.into(), 70)), String::new());
        st.rec_sound = false;
        add("recording sound: off is silent, Play still plays", of(&st, Which::RecStart, false).is_none() && of(&st, Which::RecStop, true).is_some(), String::new());
    }
    add("custom sound: volume in steps of 5, never 0", volume_step(0) == 5 && volume_step(42) == 45 && volume_step(100) == 100 && volume_step(900) == 100, format!("{} {}", volume_step(0), volume_step(42)));
    let Some(ffmpeg) = crate::util::find_exe("", "ffmpeg") else {
        add("custom sound: ffmpeg found for the decode checks", false, "ffmpeg.exe not found".into());
        return out;
    };
    let dir = crate::util::tmp_dir().join("soundtest");
    let _ = std::fs::create_dir_all(&dir);
    let peak = |wav: &[u8]| wav[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs()).max().unwrap_or(0) as f32 / 32768.0;
    let secs = |wav: &[u8]| (wav.len() - 44) as f32 / (RATE as f32 * 4.0);
    for ext in ["wav", "mp3"] {
        let file = dir.join(format!("tone.{ext}"));
        let made = crate::util::hidden_cmd(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-af", "volume=6dB", "-ac", "1"])
            .arg(&file)
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !made {
            add(&format!("custom sound: a test {ext} was made"), false, "ffmpeg could not write it".into());
            continue;
        }
        let path = file.to_string_lossy().into_owned();
        let full = decode_custom(&ffmpeg, &path, 0.0, 0.0, 100);
        let part = decode_custom(&ffmpeg, &path, 0.25, 0.75, 100);
        let half = decode_custom(&ffmpeg, &path, 0.25, 0.75, 50);
        match (full, part, half) {
            (Ok(full), Ok(part), Ok(half)) => {
                add(&format!("custom sound ({ext}): the whole file is about a second of stereo WAV"), &full[..4] == b"RIFF" && full[22] == 2 && (secs(&full) - 1.0).abs() < 0.08, format!("{:.3} s", secs(&full)));
                add(&format!("custom sound ({ext}): 0.25 to 0.75 s is half a second"), (secs(&part) - 0.5).abs() < 0.03, format!("{:.3} s", secs(&part)));
                let (a, b) = (peak(&part), peak(&half));
                add(&format!("custom sound ({ext}): volume 50 is half as loud as 100"), a > 0.1 && (b / a - 0.5).abs() < 0.06, format!("{a:.3} -> {b:.3}"));
            }
            (a, b, c) => add(&format!("custom sound ({ext}): decodes"), false, format!("{:?} {:?} {:?}", a.err(), b.err(), c.err())),
        }
    }
    add("custom sound: a file that is not audio is refused", decode_custom(&ffmpeg, &dir.join("missing.wav").to_string_lossy(), 0.0, 0.0, 100).is_err(), String::new());
    let _ = std::fs::remove_dir_all(&dir);
    out
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recording_that_ends_by_itself_is_heard_while_either_sound_is_on() {
        let heard = |sound: bool, rec_sound: bool| {
            let before = failed_plays();
            play_ended(&Settings { sound, rec_sound, sound_volume: 0, ..Settings::default() });
            failed_plays() - before
        };
        assert_eq!([heard(true, true), heard(false, true), heard(true, false), heard(false, false)], [1, 1, 1, 0]);
    }
}
