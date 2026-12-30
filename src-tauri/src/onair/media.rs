//! The sound of a video in the scene. The picture's ffmpeg plays the video itself, so the sound keeps its time:
//! it starts with the first picture, and each round lasts as long as the picture's.
use std::io::Read;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const RATE: f64 = 48_000.0;
/// So much is given before it is due.
const AHEAD: f64 = 0.5;
/// The next round's ffmpeg starts this long before the round, and waits.
const READY: f64 = 3.0;
/// A round that ends this much before its picture is filled up here; more is left to whoever takes the sound.
const FILL: u64 = 24_000;

/// What ffprobe is asked for `picture_secs`.
pub const PROBE: [&str; 8] = ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0"];

/// What ffprobe is asked for `with_see_through`.
pub const PROBE_ALPHA: [&str; 8] = ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name:stream_tags=alpha_mode", "-of", "default=nk=1:nw=1"];

/// ffmpeg's own decoders show the see-through parts of a WebM as solid, those of libvpx do not. `said`: what ffprobe
/// answers to `PROBE_ALPHA` about a file.
pub fn with_see_through(feed: Vec<String>, said: impl Fn(&str) -> String) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(feed.len() + 2);
    let mut feed = feed.into_iter().peekable();
    while let Some(arg) = feed.next() {
        if let Some(file) = feed.peek().filter(|f| arg == "-i" && f.to_lowercase().ends_with(".webm")) {
            let decoder = match said(file).split_whitespace().collect::<Vec<_>>()[..] {
                ["vp9", "1"] => "libvpx-vp9",
                ["vp8", "1"] => "libvpx",
                _ => "",
            };
            if !decoder.is_empty() {
                out.extend(["-c:v".to_string(), decoder.to_string()]);
            }
        }
        out.push(arg);
    }
    out
}

/// How long one round of the picture is for ffmpeg's `-stream_loop`: from its first frame to the end of its last.
pub fn picture_secs(packets: &str) -> Option<f64> {
    let (from, to) = packets.lines().fold((f64::INFINITY, f64::NEG_INFINITY), |(from, to), l| {
        let mut n = l.split(',').map(|v| v.trim().parse::<f64>());
        match n.next() {
            Some(Ok(at)) => (from.min(at), to.max(at + n.next().and_then(Result::ok).unwrap_or(0.0))),
            _ => (from, to),
        }
    });
    (to - from > 0.1).then_some(to - from)
}

/// When a feed's first picture was taken, in seconds of the run, if this line of its log says so: `STAMP` in
/// recording.js prints it, and ffmpeg puts only the filter's name before it.
pub fn first_taken(line: &str) -> Option<f64> {
    let (who, secs) = line.strip_prefix('[')?.split_once("] ")?;
    if !who.contains(" @ ") {
        return None;
    }
    secs.parse().ok().filter(|s: &f64| s.is_finite())
}

/// Ends with whoever started it.
struct Ends(Child);
impl Drop for Ends {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// `open`: an ffmpeg that writes the file's sound once, as fast as it is read, 48 kHz 16 bit stereo on stdout.
/// `probe`: an ffprobe with `PROBE`, for a video that is repeated. `give`: a piece, and when it ends.
pub fn play(open: impl Fn() -> std::io::Result<Child>, probe: Option<impl FnOnce() -> std::io::Result<Child>>, start: f64, now: impl Fn() -> f64, stop: &AtomicBool, mut give: impl FnMut(&[i16], f64)) -> std::io::Result<()> {
    let looped = probe.is_some();
    let mut child = Ends(open()?);
    // It reads the whole file, which can take longer than anybody wants the sound.
    let mut probe = probe.and_then(|p| p().ok()).map(Ends);
    let mut asked = probe.as_mut().and_then(|p| p.0.stdout.take()).map(|mut out| {
        std::thread::spawn(move || {
            let mut said = String::new();
            let _ = out.read_to_string(&mut said);
            picture_secs(&said)
        })
    });
    let mut secs: Option<f64> = None;
    let (mut round, mut from, mut pos) = (0u64, 0u64, 0u64);
    let mut next: Option<Ends> = None;
    let mut buf = vec![0u8; 19_200];
    let mut left: Vec<u8> = Vec::new();
    while !stop.load(Ordering::SeqCst) {
        let n = child.0.stdout.as_mut().map_or(0, |o| o.read(&mut buf).unwrap_or(0));
        if n == 0 && pos == 0 {
            break;
        }
        while n == 0 && asked.as_ref().is_some_and(|a| !a.is_finished()) && !stop.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(10));
        }
        if asked.as_ref().is_some_and(|a| a.is_finished()) {
            secs = asked.take().and_then(|a| a.join().ok()).flatten();
        }
        let until = secs.map(|s| ((round + 1) as f64 * s * RATE).round() as u64);
        left.extend_from_slice(&buf[..n]);
        let whole = left.len() / 4 * 4;
        let mut pcm: Vec<i16> = left.drain(..whole).as_slice().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        let mut over = n == 0;
        if let Some(until) = until {
            let room = until.saturating_sub(from + pos);
            if (pcm.len() / 2) as u64 >= room {
                pcm.truncate(room as usize * 2);
                over = true;
            } else if over && pos > 0 && room <= FILL {
                pcm.resize(room as usize * 2, 0);
            }
        }
        if !pcm.is_empty() {
            pos += (pcm.len() / 2) as u64;
            let at = start + (from + pos) as f64 / RATE;
            while now() < at - AHEAD && !stop.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_secs_f64((at - AHEAD - now()).clamp(0.001, 0.05)));
            }
            give(&pcm, at);
        }
        if looped && next.is_none() && until.is_some_and(|u| (u.saturating_sub(from + pos)) as f64 <= READY * RATE) {
            next = open().ok().map(Ends);
        }
        if !over {
            continue;
        }
        if !looped || stop.load(Ordering::SeqCst) {
            break;
        }
        from = until.unwrap_or(0).max(from + pos);
        // Without the length yet, the sound can be more than a round ahead.
        round = (round + 1).max(secs.map_or(0, |s| ((from + 1) as f64 / (s * RATE)) as u64));
        pos = 0;
        left.clear();
        child = match next.take() {
            Some(c) => c,
            None => Ends(open()?),
        };
    }
    Ok(())
}
