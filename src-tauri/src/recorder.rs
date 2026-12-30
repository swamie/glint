use crate::audio::{self, AudioRing, Pcm, Plan};
use crate::encerr::Step;
use crate::runlog;
use crate::spill::{self, Seg};
use crate::util::{self, now_secs, sv};
use std::collections::VecDeque;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

const TS: usize = 188;
const VIDEO_PID: u16 = 0x100;
const PMT_PID: u16 = 0x1000;
const LATENCY: f64 = 0.012;

#[derive(Clone, Debug, PartialEq)]
pub struct CaptureCfg {
    pub ffmpeg: Option<PathBuf>,
    pub monitor: u32,
    pub width: u32,
    pub height: u32,
    pub scaled: bool,
    pub fps: u32,
    pub hz: u32,
    pub quality: String,
    pub bitrate: u32,
    pub encoder: String,
    pub method: String,
    pub cursor: bool,
    pub desktop_audio: bool,
    pub mic: bool,
    pub max_secs: f64,
    pub buffer: String,
    pub buffer_ram_secs: f64,
    pub buffer_dir: PathBuf,
    pub window: u64,
    pub game: bool,
    pub light: bool,
}

impl CaptureCfg {
    pub fn maxrate(&self) -> u64 {
        if self.bitrate > 0 {
            return self.bitrate as u64 * 1_000_000;
        }
        let bpp = match self.tier() {
            "low" => 0.035,
            "medium" => 0.055,
            "ultra" => 0.12,
            "render" => 0.20,
            _ => 0.08,
        };
        let chroma = if self.chroma444() { 1.5 } else { 1.0 };
        let fps_factor = (self.fps as f64 / 60.0).powf(0.6);
        ((self.width as f64 * self.height as f64 * bpp * chroma * 60.0 * fps_factor) as u64).max(1_000_000)
    }

    #[cfg(not(windows))]
    pub fn quality_level(&self) -> u32 {
        self.cq()
    }

    fn cq(&self) -> u32 {
        match self.tier() {
            "low" => 31,
            "medium" => 27,
            "ultra" => 20,
            "render" => 17,
            _ => 24,
        }
    }

    pub fn tier(&self) -> &str {
        self.quality.split('+').next().unwrap_or("")
    }

    pub fn chroma444(&self) -> bool {
        self.quality.split('+').skip(1).any(|o| o == "444")
    }
}

/// This ffmpeg's NVENC can be told to keep full-resolution colour from the capture's RGB frames
/// (`-rgb_mode yuv444`, ffmpeg 6.1 and newer). An older ffmpeg refuses a command line that names
/// it, so 4:4:4 is only asked for where the option exists. No ffmpeg to ask (the self-tests): yes.
fn nvenc_rgb_mode(ffmpeg: Option<&Path>) -> bool {
    let Some(ffmpeg) = ffmpeg else { return true };
    static CACHE: Mutex<Option<((PathBuf, Option<std::time::SystemTime>), bool)>> = Mutex::new(None);
    let key = (ffmpeg.to_path_buf(), std::fs::metadata(ffmpeg).and_then(|m| m.modified()).ok());
    if let Some(c) = CACHE.lock().unwrap().as_ref().filter(|(k, _)| *k == key).map(|(_, c)| *c) {
        return c;
    }
    let help = util::hidden_cmd(ffmpeg).args(["-hide_banner", "-h", "encoder=h264_nvenc"]).stdin(Stdio::null()).stderr(Stdio::null()).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let has = help.contains("rgb_mode");
    util::log(&format!("ffmpeg: NVENC can keep 4:4:4 colour from the capture: {has}"));
    *CACHE.lock().unwrap() = Some((key, has));
    has
}

enum Store {
    Ram(Vec<u8>),
    Disk { seg: Arc<Seg>, off: u64, len: usize },
}

pub fn render_self_checks() -> Vec<(String, bool, String)> {
    let cfg = |quality: &str| CaptureCfg {
        ffmpeg: None,
        monitor: 0,
        width: 1920,
        height: 1080,
        scaled: false,
        fps: 240,
        hz: 240,
        quality: quality.into(),
        bitrate: 0,
        encoder: "nvenc".into(),
        method: "wgc".into(),
        cursor: true,
        desktop_audio: false,
        mic: false,
        max_secs: 35.0,
        buffer: "ram".into(),
        buffer_ram_secs: 30.0,
        buffer_dir: PathBuf::new(),
        window: 0,
        game: false,
        light: false,
    };
    let line = |c: &CaptureCfg, enc: &str, sw: bool| capture_args(c, enc, "wgc", sw, true).join(" ");
    let mut out = Vec::new();
    let mut check = |name: &str, ok: bool, detail: String| out.push((name.to_string(), ok, detail));
    let (high, ultra, render) = (cfg("high"), cfg("ultra"), cfg("render"));
    check("render: the level is finer than Ultra and its ceiling higher", render.cq() == 17 && render.cq() < ultra.cq() && render.maxrate() > ultra.maxrate(), format!("cq {} ceiling {} Mbps", render.cq(), render.maxrate() / 1_000_000));
    check("render: an unknown level still means High", cfg("nonsense").cq() == high.cq() && cfg("nonsense").maxrate() == high.maxrate(), String::new());
    let r444 = cfg("render+444");
    check("4:4:4: rides on the level without changing it", r444.tier() == "render" && r444.chroma444() && r444.cq() == render.cq() && !render.chroma444() && !cfg("high").chroma444(), String::new());
    check("4:4:4: the ceiling grows with the extra colour samples", r444.maxrate() > render.maxrate(), format!("{} -> {} Mbps", render.maxrate() / 1_000_000, r444.maxrate() / 1_000_000));
    let gpu = line(&r444, "nvenc", false);
    check("4:4:4: NVENC from the capture's frames is told to keep full colour", gpu.contains("-rgb_mode yuv444") && !gpu.contains("format=nv12"), gpu.clone());
    let sys = line(&r444, "nvenc", true);
    check("4:4:4: NVENC from system memory gets yuv444p frames", sys.contains("format=yuv444p") && !sys.contains("-rgb_mode"), sys.clone());
    let plain = line(&render, "nvenc", false);
    check("4:4:4: off unless asked for", !plain.contains("444"), plain.clone());
    check("4:4:4: only NVENC has it", !line(&r444, "amf", false).contains("444") && !line(&r444, "amf", true).contains("444") && !line(&r444, "qsv", false).contains("444") && !line(&r444, "x264", false).contains("444"), String::new());
    check("colour: NVENC from the capture tags the primaries and the curve, and leaves the matrix to the encoder", plain.contains("-color_primaries bt709 -color_trc bt709") && !plain.contains("-colorspace"), plain);
    let x = line(&high, "x264", false);
    check("colour: x264 converts to BT.709 limited range and says so", x.contains("scale=out_color_matrix=bt709:out_range=tv,format=yuv420p") && x.contains("-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv"), x);
    let swl = line(&high, "amf", true);
    check("colour: the system-memory path converts to BT.709 nv12 and says so", swl.contains("scale=out_color_matrix=bt709:out_range=tv,format=nv12") && swl.contains("-colorspace bt709"), swl);
    let amf = line(&high, "amf", false);
    check("colour: AMF and Quick Sync from the capture's frames are left as they were", !amf.contains("-color") && !line(&high, "qsv", false).contains("-color"), amf);
    let wide = CaptureCfg { width: 5120, height: 1440, fps: 60, window: 7, ..cfg("render+444") };
    let test = card_test(&wide, "nvenc", "wgc").join(" ");
    let own = |l: &str| l.split_once(" -c:v ").and_then(|(_, r)| r.rsplit_once(" -f ")).map(|(o, _)| o.replace(" -frames:v 2", ""));
    check("card test: the capture's size, rate, colour and encoder settings, without the capture", test.contains(" color=c=black:s=5120x1440:r=5040/40,format=yuv444p -c:v h264_nvenc ") && test.ends_with(" -frames:v 2 -f null -") && own(&test) == own(&line(&wide, "nvenc", true)) && !test.contains("gfxcapture"), test);
    let test = card_test(&high, "qsv", "dda").join(" ");
    check("card test: Desktop Duplication, no 4:4:4", test.contains(" color=c=black:s=1920x1080:r=240,format=nv12 -c:v h264_qsv ") && !test.contains("ddagrab"), test);
    let test = card_test(&CaptureCfg { fps: 60, light: true, ..cfg("high") }, "nvenc", "dda").join(" ");
    check("card test: Desktop Duplication with the lighter capture, at the clip's rate", test.contains(":r=60,format=nv12 "), test);
    out
}

/// The pieces of picture after a place, each with its capture's offset.
pub struct Fresh {
    pub pipe: u64,
    pub header: Vec<u8>,
    pub gops: Vec<(Arc<Gop>, f64)>,
    /// Where the piece still being captured begins: its epoch, time and offset.
    pub next: Option<(u32, f64, f64)>,
}

pub struct Gop {
    pub pts: f64,
    pub arr: f64,
    pub epoch: u32,
    store: Store,
}

impl Gop {
    pub fn len(&self) -> usize {
        match &self.store {
            Store::Ram(d) => d.len(),
            Store::Disk { len, .. } => *len,
        }
    }

    pub fn on_disk(&self) -> bool {
        matches!(self.store, Store::Disk { .. })
    }

    pub fn write_to(&self, w: &mut impl Write) -> io::Result<()> {
        self.write_using(w, &mut Vec::new())
    }

    pub fn write_using(&self, w: &mut impl Write, buf: &mut Vec<u8>) -> io::Result<()> {
        match &self.store {
            Store::Ram(d) => w.write_all(d),
            Store::Disk { seg, off, len } => {
                let want = (*len).min(1 << 20);
                if buf.len() < want {
                    buf.resize(want, 0);
                }
                let mut done = 0usize;
                while done < *len {
                    let n = (*len - done).min(buf.len());
                    seg.read_at(&mut buf[..n], off + done as u64)?;
                    w.write_all(&buf[..n])?;
                    done += n;
                }
                Ok(())
            }
        }
    }
}

struct Open {
    pts: f64,
    arr: f64,
    epoch: u32,
    data: Vec<u8>,
}

struct Epoch {
    id: u32,
    min_delta: f64,
    last_arr: f64,
    last_pts: f64,
    wraps: u32,
}

/// MPEG-TS counts time in 33 bits of 90 kHz ticks: after 26.5 hours of one ffmpeg run it starts
/// again at 0. The times kept here count on (`VideoRing::packet`). Without that, every GOP after
/// that point looked 26.5 hours old and a clip held only the newest second of picture.
const PTS_WRAP: f64 = (1u64 << 33) as f64 / 90_000.0;

/// Where a clip's time stamps begin, so that a decode time before its picture stays above 0.
const CLIP_BASE: f64 = 10.0;

pub struct Snapshot {
    pub header: Vec<u8>,
    pub gops: Vec<Arc<Gop>>,
    pub segments: Vec<(f64, f64)>,
    pub duration: f64,
    /// Seconds of picture before the clip's start: a still screen sends no frames, so the key picture
    /// the clip needs can be minutes old.
    pub lead: f64,
    /// How far each of `gops` is moved in time. Every capture counts from 0, and ffmpeg takes a
    /// step back for a wrap of the 33-bit count: the pictures after it then all fell on one moment.
    pub moves: Vec<f64>,
}

struct Spill {
    gop: Arc<Gop>,
    seg: Arc<Seg>,
    off: u64,
}

impl Spill {
    fn write(&self) -> io::Result<()> {
        match &self.gop.store {
            Store::Ram(data) => self.seg.write_at(data, self.off),
            Store::Disk { .. } => Ok(()),
        }
    }
}

pub struct VideoRing {
    gops: VecDeque<Arc<Gop>>,
    ram_start: usize,
    cur: Option<Open>,
    bytes: usize,
    disk_bytes: usize,
    pat: Vec<u8>,
    pmt: Vec<u8>,
    epochs: VecDeque<Epoch>,
    epoch: u32,
    live: bool,
    carry: Vec<u8>,
    pub max_secs: f64,
    pub frames: u64,
    counted: (Option<u64>, u64),
    window: Option<f64>,
    dir: PathBuf,
    tag: String,
    seg: Option<(Arc<Seg>, u64)>,
    seg_limit: u64,
    last_len: usize,
    retry_at: f64,
    pub spill_error: String,
}

const MIN_FREE: u64 = 1 << 30;

impl VideoRing {
    fn new(tag: &str) -> Self {
        VideoRing {
            tag: tag.to_string(),
            gops: VecDeque::new(),
            ram_start: 0,
            cur: None,
            bytes: 0,
            disk_bytes: 0,
            pat: Vec::new(),
            pmt: Vec::new(),
            epochs: VecDeque::new(),
            epoch: 0,
            live: false,
            carry: Vec::new(),
            max_secs: 35.0,
            frames: 0,
            counted: (None, 0),
            window: None,
            dir: PathBuf::new(),
            seg: None,
            seg_limit: 64 << 20,
            last_len: 0,
            retry_at: 0.0,
            spill_error: String::new(),
        }
    }

    fn clear(&mut self) {
        self.gops.clear();
        self.ram_start = 0;
        self.cur = None;
        self.bytes = 0;
        self.disk_bytes = 0;
        self.seg = None;
        self.carry.clear();
        self.epochs.clear();
    }

    fn set_spill(&mut self, window: Option<f64>, dir: PathBuf) {
        self.window = window;
        self.dir = dir;
        self.seg = None;
        self.retry_at = 0.0;
        self.spill_error.clear();
    }

    fn reserve_seg(&mut self, len: usize) -> io::Result<(Arc<Seg>, u64)> {
        let full = self.seg.as_ref().map_or(true, |(_, used)| *used > 0 && *used + len as u64 > self.seg_limit);
        if full {
            if spill::free_space(&self.dir).is_some_and(|free| free < MIN_FREE) {
                return Err(io::Error::other("less than 1 GB free"));
            }
            self.seg = Some((Arc::new(Seg::create(&self.dir, &self.tag)?), 0));
        }
        let (seg, used) = self.seg.as_mut().unwrap();
        let off = *used;
        *used += len as u64;
        Ok((seg.clone(), off))
    }

    fn spill_plan(&mut self, now: f64) -> Vec<Spill> {
        let mut plan = Vec::new();
        let Some(window) = self.window else { return plan };
        if now < self.retry_at {
            return plan;
        }
        let mut i = self.ram_start;
        while i < self.gops.len() {
            if !self.spill_due(i, window, now) {
                break;
            }
            let g = self.gops[i].clone();
            if g.on_disk() {
                if i == self.ram_start {
                    self.ram_start += 1;
                }
                i += 1;
                continue;
            }
            match self.reserve_seg(g.len()) {
                Ok((seg, off)) => plan.push(Spill { gop: g, seg, off }),
                Err(e) => {
                    self.spill_failed(&e, now);
                    break;
                }
            }
            i += 1;
        }
        plan
    }

    fn spill_due(&self, i: usize, window: f64, now: f64) -> bool {
        let end = self.gops.get(i + 1).map(|g| g.arr).or(self.cur.as_ref().map(|g| g.arr)).unwrap_or(now);
        !(window > 0.0 && end > now - window)
    }

    fn spill_backlog(&self, now: f64) -> usize {
        let Some(window) = self.window else { return 0 };
        if now < self.retry_at {
            return 0;
        }
        (self.ram_start..self.gops.len()).take_while(|&i| self.spill_due(i, window, now)).map(|i| &self.gops[i]).filter(|g| !g.on_disk()).map(|g| g.len()).sum()
    }

    fn spill_done(&mut self, s: Spill, written: io::Result<()>, now: f64) -> bool {
        if let Err(e) = written {
            self.spill_failed(&e, now);
            return false;
        }
        let Some(i) = self.gops.iter().position(|g| Arc::ptr_eq(g, &s.gop)) else { return true };
        let len = s.gop.len();
        self.gops[i] = Arc::new(Gop { pts: s.gop.pts, arr: s.gop.arr, epoch: s.gop.epoch, store: Store::Disk { seg: s.seg, off: s.off, len } });
        self.bytes -= len;
        self.disk_bytes += len;
        if i == self.ram_start {
            self.ram_start += 1;
        }
        self.spill_error.clear();
        true
    }

    fn spill_failed(&mut self, e: &io::Error, now: f64) {
        let msg = format!("The buffer folder cannot be written ({e}); the buffer is staying in RAM. Folder: {}", self.dir.display());
        if self.spill_error != msg {
            util::log(&msg);
        }
        self.spill_error = msg;
        self.seg = None;
        self.retry_at = now + 10.0;
    }

    fn spill(&mut self, now: f64) {
        for s in self.spill_plan(now) {
            let written = s.write();
            if !self.spill_done(s, written, now) {
                break;
            }
        }
    }

    fn begin_epoch(&mut self, now: f64) {
        self.close_gop();
        self.carry.clear();
        self.epoch += 1;
        self.epochs.push_back(Epoch { id: self.epoch, min_delta: f64::INFINITY, last_arr: now, last_pts: f64::NEG_INFINITY, wraps: 0 });
        while self.epochs.len() > 64 {
            self.epochs.pop_front();
        }
        self.live = true;
    }

    fn count_for(&mut self, window: u64) {
        if self.counted.0 != Some(window) {
            self.counted = (Some(window), self.frames);
        }
    }

    fn frames_here(&self) -> u64 {
        self.frames - self.counted.1
    }

    fn end_epoch(&mut self) {
        self.close_gop();
        self.live = false;
    }

    fn close_gop(&mut self) {
        if let Some(mut g) = self.cur.take() {
            self.last_len = g.data.len();
            if self.window != Some(0.0) {
                g.data.shrink_to_fit();
            }
            self.gops.push_back(Arc::new(Gop { pts: g.pts, arr: g.arr, epoch: g.epoch, store: Store::Ram(g.data) }));
        }
    }

    fn evict(&mut self, now: f64) {
        let limit = now - self.max_secs - 3.0;
        while let Some(front) = self.gops.front() {
            let next_arr = self.gops.get(1).map(|g| g.arr).or(self.cur.as_ref().map(|g| g.arr)).unwrap_or(now);
            if next_arr >= limit {
                break;
            }
            if front.on_disk() {
                self.disk_bytes -= front.len();
            } else {
                self.bytes -= front.len();
            }
            self.gops.pop_front();
            self.ram_start = self.ram_start.saturating_sub(1);
        }
    }

    fn feed(&mut self, data: &[u8], now: f64) {
        self.feed_ram(data, now);
        self.spill(now);
    }

    fn feed_ram(&mut self, data: &[u8], now: f64) {
        self.carry.extend_from_slice(data);
        let mut pos = 0;
        while self.carry.len() - pos >= TS {
            if self.carry[pos] != 0x47 {
                pos += 1;
                continue;
            }
            let pkt: [u8; TS] = self.carry[pos..pos + TS].try_into().unwrap();
            self.packet(&pkt, now);
            pos += TS;
        }
        self.carry.drain(..pos);
        self.evict(now);
    }

    fn packet(&mut self, pkt: &[u8; TS], now: f64) {
        let pid = ((pkt[1] as u16 & 0x1f) << 8) | pkt[2] as u16;
        if pid == 0 {
            self.pat = pkt.to_vec();
        } else if pid == PMT_PID {
            self.pmt = pkt.to_vec();
        } else if pid == VIDEO_PID && pkt[1] & 0x40 != 0 {
            let afc = (pkt[3] >> 4) & 3;
            let mut off = 4;
            let mut keyframe = false;
            if afc & 2 != 0 {
                let al = pkt[4] as usize;
                if al > 0 {
                    keyframe = pkt[5] & 0x40 != 0; // random access indicator
                }
                off = 5 + al;
            }
            self.frames += 1;
            let mut pts = None;
            if afc & 1 != 0 && off + 14 <= TS && pkt[off..off + 3] == [0, 0, 1] && pkt[off + 7] & 0x80 != 0 {
                let p = &pkt[off + 9..off + 14];
                let v = (((p[0] as u64 >> 1) & 7) << 30) | ((p[1] as u64) << 22) | ((p[2] as u64 >> 1) << 15) | ((p[3] as u64) << 7) | (p[4] as u64 >> 1);
                pts = Some(v as f64 / 90_000.0);
            }
            if let (Some(p), Some(e)) = (pts, self.epochs.back_mut()) {
                let mut p = p + e.wraps as f64 * PTS_WRAP;
                if p < e.last_pts - PTS_WRAP / 2.0 {
                    e.wraps += 1;
                    p += PTS_WRAP;
                }
                e.last_pts = p;
                pts = Some(p);
                e.min_delta = e.min_delta.min(now - p);
                e.last_arr = now;
            }
            if keyframe {
                self.close_gop();
                let room = (self.last_len + self.last_len / 4).clamp(256 * 1024, 32 << 20);
                self.cur = Some(Open { pts: pts.unwrap_or(0.0), arr: now, epoch: self.epoch, data: Vec::with_capacity(room) });
            }
        }
        if let Some(cur) = &mut self.cur {
            cur.data.extend_from_slice(pkt);
            self.bytes += TS;
        }
    }

    fn capture_time(&self, g: &Gop) -> f64 {
        match self.epochs.iter().find(|e| e.id == g.epoch) {
            Some(e) if e.min_delta.is_finite() => g.pts + e.min_delta - LATENCY,
            _ => g.arr - LATENCY,
        }
    }

    fn buffered_secs(&self, now: f64) -> f64 {
        let first = self.gops.front().map(|g| g.arr).or(self.cur.as_ref().map(|g| g.arr));
        match first {
            Some(t) => (now - t).clamp(0.0, self.max_secs),
            None => 0.0,
        }
    }

    fn open_gop(&self) -> Option<Arc<Gop>> {
        self.cur.as_ref().map(|c| Arc::new(Gop { pts: c.pts, arr: c.arr, epoch: c.epoch, store: Store::Ram(c.data.clone()) }))
    }

    /// The stream's tables and its newest group of pictures, to be read outside the lock.
    fn newest_live(&self) -> Option<(Vec<u8>, Arc<Gop>)> {
        let ours = |g: &Arc<Gop>| self.live && g.epoch == self.epoch;
        let gop = self.gops.back().cloned().filter(ours).or_else(|| self.open_gop().filter(ours))?;
        Some(([&self.pat[..], &self.pmt[..]].concat(), gop))
    }

    fn snapshot(&self, secs: f64, now: f64) -> Result<Snapshot, String> {
        let mut list: Vec<Arc<Gop>> = self.gops.iter().cloned().collect();
        list.extend(self.open_gop());
        if list.is_empty() {
            return Err("The replay buffer is empty".into());
        }
        let times: Vec<f64> = list.iter().map(|g| self.capture_time(g)).collect();
        let target = now - secs;
        let until = |epoch: u32, arr: f64| {
            let last_arr = self.epochs.iter().find(|e| e.id == epoch).map(|e| e.last_arr).unwrap_or(arr);
            if epoch == self.epoch && self.live { now } else { last_arr - LATENCY }
        };
        let mut start = times.iter().rposition(|t| *t <= target).unwrap_or(0);
        // The capture had ended before the clip begins: the clip opens with the next one's first picture.
        if until(list[start].epoch, list[start].arr) <= target && start + 1 < list.len() {
            start += 1;
        }
        let gops = list.split_off(start);
        let times = &times[start..];

        let lead = if target - times[0] > 1.5 && until(gops[0].epoch, gops[0].arr) > target { target - times[0] } else { 0.0 };
        let mut segments: Vec<(f64, f64)> = Vec::new();
        let mut moves: Vec<f64> = Vec::new();
        let mut at = CLIP_BASE;
        let mut i = 0;
        while i < gops.len() {
            let epoch = gops[i].epoch;
            let mut j = i;
            while j + 1 < gops.len() && gops[j + 1].epoch == epoch {
                j += 1;
            }
            let end = until(epoch, gops[j].arr);
            let begin = if i == 0 { times[0] + lead } else { times[i] };
            moves.extend(std::iter::repeat(at - gops[i].pts).take(j + 1 - i));
            at += (end - times[i]).max(0.0);
            if end > begin {
                segments.push((begin, end));
            }
            i = j + 1;
        }
        let duration = segments.iter().map(|(a, b)| b - a).sum();
        let mut header = self.pat.clone();
        header.extend_from_slice(&self.pmt);
        Ok(Snapshot { header, gops, segments, duration, lead, moves })
    }
}

#[derive(Clone, Default, Debug)]
pub struct RecStatus {
    pub encoder: String,
    pub method: String,
    pub error: String,
    pub pid: u32,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub maxrate: u64,
    pub border: String,
    pub window_failed: bool,
    pub source: String,
    pub encoding: String,
}

#[derive(Clone, Debug)]
pub struct CapStats {
    pub id: u64,
    pub monitor: u32,
    pub window: u64,
    pub game: bool,
    pub primary: bool,
    pub status: RecStatus,
    pub frames: u64,
    pub frames_here: u64,
    pub video_bytes: u64,
    pub video_disk_bytes: u64,
    pub buffer_secs: f64,
    pub max_secs: f64,
}

pub struct RecStats {
    pub status: RecStatus,
    pub running: bool,
    pub video_bytes: u64,
    pub audio_bytes: u64,
    pub video_disk_bytes: u64,
    pub audio_disk_bytes: u64,
    pub buffer_secs: f64,
    pub max_secs: f64,
    pub captures: Vec<CapStats>,
}

struct Pipe {
    id: u64,
    cfg: CaptureCfg,
    ring: Mutex<VideoRing>,
    alive: AtomicBool,
    child: Mutex<Option<Child>>,
    status: Mutex<RecStatus>,
    window: AtomicU64,
    parked: AtomicBool,
    sound: Mutex<(bool, bool)>,
    rates: Mutex<(u32, u32)>,
    /// A game in exclusive fullscreen has the monitor (`watch_exclusive`).
    exclusive: AtomicBool,
    waiters: Mutex<Vec<thread::Thread>>,
}

impl Pipe {
    fn new(cfg: CaptureCfg) -> Arc<Pipe> {
        static IDS: AtomicU64 = AtomicU64::new(1);
        let mut ring = VideoRing::new(&spill_tag(cfg.monitor));
        ring.max_secs = cfg.max_secs;
        ring.set_spill(spill::window(&cfg.buffer, cfg.buffer_ram_secs, cfg.max_secs), cfg.buffer_dir.clone());
        let status = RecStatus { width: cfg.width, height: cfg.height, fps: cfg.fps, maxrate: cfg.maxrate(), ..Default::default() };
        Arc::new(Pipe {
            id: IDS.fetch_add(1, Ordering::Relaxed),
            ring: Mutex::new(ring),
            alive: AtomicBool::new(true),
            child: Mutex::new(None),
            status: Mutex::new(status),
            window: AtomicU64::new(cfg.window),
            parked: AtomicBool::new(false),
            sound: Mutex::new((cfg.desktop_audio, cfg.mic)),
            rates: Mutex::new((cfg.fps, cfg.hz)),
            exclusive: AtomicBool::new(false),
            waiters: Mutex::new(Vec::new()),
            cfg,
        })
    }

    fn listen(&self, t: thread::Thread) {
        self.waiters.lock().unwrap().push(t);
    }

    fn wake(&self) {
        for t in self.waiters.lock().unwrap().iter() {
            t.unpark();
        }
    }

    fn set_pid(&self, pid: u32) {
        self.status.lock().unwrap().pid = pid;
        self.wake();
    }

    fn same_picture(&self, cfg: &CaptureCfg) -> bool {
        let mut c = cfg.clone();
        let now = self.cfg_now();
        c.desktop_audio = now.desktop_audio;
        c.mic = now.mic;
        if c.hz != now.hz {
            (c.fps, c.hz) = (now.fps, now.hz);
        }
        c == now
    }

    fn alive(&self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }

    fn cfg_now(&self) -> CaptureCfg {
        let mut c = self.cfg.clone();
        c.window = self.window.load(Ordering::SeqCst);
        (c.desktop_audio, c.mic) = *self.sound.lock().unwrap();
        (c.fps, c.hz) = *self.rates.lock().unwrap();
        c
    }

    fn retargeted(&self, was: &CaptureCfg) -> bool {
        let c = self.cfg_now();
        (c.window, c.fps, c.hz) != (was.window, was.fps, was.hz)
    }

    fn can_move_to(&self, cfg: &CaptureCfg) -> bool {
        let mut c = cfg.clone();
        let now = self.cfg_now();
        c.window = now.window;
        (c.desktop_audio, c.mic) = (now.desktop_audio, now.mic);
        self.cfg.window != 0 && cfg.window != 0 && c == now
    }

    fn is_parked(&self) -> bool {
        self.parked.load(Ordering::SeqCst)
    }

    fn park(&self) {
        self.parked.store(true, Ordering::SeqCst);
        if let Some(c) = self.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    fn resume(&self) {
        self.parked.store(false, Ordering::SeqCst);
        self.wake();
    }

    fn move_to(&self, window: u64) {
        self.window.store(window, Ordering::SeqCst);
        self.parked.store(false, Ordering::SeqCst);
        self.status.lock().unwrap().window_failed = false;
        if let Some(c) = self.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
        self.wake();
    }

    fn set_rates(&self, fps: u32, hz: u32) {
        if std::mem::replace(&mut *self.rates.lock().unwrap(), (fps, hz)) == (fps, hz) {
            return;
        }
        util::log(&format!("capture {}: the monitor runs at {hz} Hz now; going on at {fps} fps in the same buffer", self.cfg.monitor));
        {
            let mut st = self.status.lock().unwrap();
            st.fps = fps;
            st.maxrate = self.cfg_now().maxrate();
        }
        if let Some(c) = self.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    fn set_error(&self, msg: &str) {
        self.status.lock().unwrap().error = msg.to_string();
    }

    fn halt(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Some(mut c) = self.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        self.set_pid(0);
        self.ring.lock().unwrap().clear();
    }

    fn stats(&self, primary: bool, now: f64) -> CapStats {
        let ring = self.ring.lock().unwrap();
        let mut status = self.status.lock().unwrap().clone();
        if status.error.is_empty() {
            status.error = ring.spill_error.clone();
        }
        CapStats {
            id: self.id,
            monitor: self.cfg.monitor,
            window: self.window.load(Ordering::SeqCst),
            game: self.cfg.game,
            primary,
            status,
            frames: ring.frames,
            frames_here: ring.frames_here(),
            video_bytes: ring.bytes as u64,
            video_disk_bytes: ring.disk_bytes as u64,
            buffer_secs: ring.buffered_secs(now),
            max_secs: ring.max_secs,
        }
    }
}

pub fn spill_tag(monitor: u32) -> String {
    format!("v{monitor}")
}

#[derive(Clone, PartialEq)]
struct AudioKey {
    desk: bool,
    mic: bool,
    max_secs: f64,
    window: Option<f64>,
    dir: PathBuf,
}

struct Inner {
    pipes: Mutex<Vec<Arc<Pipe>>>,
    desk: Arc<Mutex<AudioRing>>,
    mic: Arc<Mutex<AudioRing>>,
    running: AtomicBool,
    audio: Mutex<Option<(AudioKey, Arc<AtomicBool>)>>,
    no_devices: AtomicBool,
    audio_starts: std::sync::atomic::AtomicU32,
}

#[derive(Clone)]
pub struct Recorder {
    inner: Arc<Inner>,
}

pub fn ffmpeg_try(ffmpeg: &Path, args: &[&str]) -> Result<(), String> {
    let out = util::hidden_cmd(ffmpeg).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).output().map_err(|e| format!("ffmpeg did not start: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let lines: Vec<String> = String::from_utf8_lossy(&out.stderr).lines().map(|l| split_log_line(l.trim()).1).filter(|l| !l.is_empty()).collect();
    let line = crate::encerr::telling(&lines);
    Err(if line.is_empty() { format!("exit {}", crate::session::code_hex(out.status.code())) } else { line })
}

static ENC_CACHE: Mutex<Option<(String, String)>> = Mutex::new(None);

#[derive(serde::Serialize, serde::Deserialize, Default, Clone, PartialEq, Debug)]
struct Probed {
    key: String,
    #[serde(default)]
    encoder: String,
    #[serde(default)]
    gfx: Option<(bool, bool)>,
    #[serde(default)]
    gfx_dup: Option<bool>,
}

static PROBED: Mutex<Option<Probed>> = Mutex::new(None);

fn probe_file() -> PathBuf {
    util::data_dir().join("probe.json")
}

fn probe_key(ffmpeg: &Path) -> String {
    format!("{}|{}", util::exe_key(ffmpeg), crate::win::gpu_key())
}

fn probed(ffmpeg: &Path) -> Probed {
    let key = probe_key(ffmpeg);
    let mut g = PROBED.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        *g = Some(std::fs::read_to_string(probe_file()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default());
    }
    match g.as_ref() {
        Some(p) if p.key == key => p.clone(),
        _ => Probed { key, ..Default::default() },
    }
}

fn probe_keep(ffmpeg: &Path, f: impl FnOnce(&mut Probed)) {
    let mut p = probed(ffmpeg);
    f(&mut p);
    let mut g = PROBED.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref() != Some(&p) {
        if let Ok(text) = serde_json::to_string(&p) {
            let _ = util::write_atomic(&probe_file(), text);
        }
        *g = Some(p);
    }
}

fn probe_forget_encoder(ffmpeg: &Path) {
    probe_keep(ffmpeg, |p| p.encoder.clear());
}

pub fn cached_encoder(ffmpeg: &Path) -> Option<String> {
    let key = util::exe_key(ffmpeg);
    if let Some(e) = ENC_CACHE.lock().unwrap().as_ref().filter(|(k, _)| *k == key).map(|(_, e)| e.clone()) {
        return Some(e);
    }
    let kept = probed(ffmpeg).encoder;
    let in_its_place = cfg!(windows) && kept != "nvenc" && crate::win::hardware().encoder == "nvenc";
    if ["nvenc", "amf", "qsv", "vaapi"].contains(&kept.as_str()) && !in_its_place {
        *ENC_CACHE.lock().unwrap() = Some((key, kept.clone()));
        util::log(&format!("encoder: {kept}, as tested at an earlier start (not tested again)"));
        return Some(kept);
    }
    None
}

#[cfg(windows)]
fn test_encoder(ffmpeg: &Path, codec: &str) -> Result<(), String> {
    ffmpeg_try(ffmpeg, &["-hide_banner", "-loglevel", "level+warning", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=30", "-frames:v", "2", "-c:v", codec, "-f", "null", "-"])
}

static STEP: Mutex<Option<(String, String, bool)>> = Mutex::new(None);

#[cfg_attr(not(windows), allow(dead_code))]
struct CardWatch {
    encoder: &'static str,
    tests: Vec<(Weak<Pipe>, PathBuf, Vec<String>)>,
    passed: u32,
    running: bool,
}

static CARD: Mutex<CardWatch> = Mutex::new(CardWatch { encoder: "", tests: Vec::new(), passed: 0, running: false });

#[cfg(windows)]
impl CardWatch {
    fn live_tests(&mut self) -> Vec<(PathBuf, Vec<String>)> {
        self.tests.retain(|(pipe, ..)| pipe.upgrade().is_some_and(|p| p.alive()));
        self.tests.iter().map(|(_, ffmpeg, test)| (ffmpeg.clone(), test.clone())).collect()
    }
}

static CARD_BACK: AtomicU32 = AtomicU32::new(0);

fn retry_wait(tries: u32) -> Duration {
    Duration::from_secs(300 << tries.min(8))
}

/// ffmpeg also ends well with no picture at all, so a picture shows as one line on stdout.
fn picture_test(mut args: Vec<String>) -> Vec<String> {
    args.truncate(args.iter().position(|a| a == "-filter_complex").map_or(0, |i| i + 2));
    args.extend(sv(&["-frames:v", "1", "-f", "framecrc", "pipe:1"]));
    args
}

#[cfg_attr(not(windows), allow(dead_code))]
fn gives_picture(ffmpeg: &Path, args: Vec<String>) -> bool {
    let args = picture_test(args);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    crate::deps::run_out(ffmpeg, &args, 6).is_some_and(|out| out.lines().any(|l| !l.starts_with('#') && l.contains(',')))
}

/// The capture's own encoder settings on two black pictures of its size: a card can pass a small test
/// and still refuse the capture (H.264 encoders on cards commonly stop at 4096 pixels wide).
fn card_test(cfg: &CaptureCfg, enc: &str, method: &str) -> Vec<String> {
    let mut a = capture_args(cfg, enc, method, true, false);
    let src = a.iter().position(|x| x == "-filter_complex").map_or(0, |i| i + 1);
    // Desktop Duplication is asked for more pictures than the encoder gets.
    let limit = a[src].split("max_framerate=").nth(1).and_then(|r| r.split([':', ',']).next());
    let rate = limit.map_or_else(|| cfg.fps.max(1).to_string(), String::from);
    let format = a[src].rsplit("format=").next().unwrap_or("nv12");
    a[src] = format!("color=c=black:s={}x{}:r={rate},format={format}", cfg.width, cfg.height);
    a.truncate(a.iter().rposition(|x| x == "-f").unwrap_or(a.len()));
    a.extend(sv(&["-frames:v", "2", "-f", "null", "-"]));
    a
}

/// A capture starts on x264 in place of the card's encoder, perhaps only because its driver is being
/// updated or other programs hold all its sessions: test the card now and then, beside the capture.
#[cfg(windows)]
fn watch_card(pipe: &Arc<Pipe>, ffmpeg: &Path, wanted: &str, cfg: &CaptureCfg, method: &str) {
    let wanted = if wanted == "x264" { crate::win::hardware().encoder } else { wanted.to_string() };
    let Some((encoder, _)) = CARD_ENCODERS.iter().find(|(n, _)| *n == wanted) else { return };
    let test = card_test(cfg, encoder, method);
    let mut card = CARD.lock().unwrap();
    card.encoder = *encoder;
    card.tests.retain(|(p, ..)| p.as_ptr() != Arc::as_ptr(pipe));
    card.tests.push((Arc::downgrade(pipe), ffmpeg.to_path_buf(), test));
    if card.running {
        return;
    }
    card.running = thread::Builder::new().name("encoder-watch".into()).spawn(move || loop {
        let wait = retry_wait(CARD.lock().unwrap().passed);
        thread::sleep(wait);
        if crate::session::ending() {
            continue;
        }
        let tests = {
            let mut card = CARD.lock().unwrap();
            let tests = card.live_tests();
            if tests.is_empty() {
                card.running = false;
                return;
            }
            tests
        };
        let failed = tests.iter().find_map(|(ffmpeg, t)| ffmpeg_try(ffmpeg, &t.iter().map(String::as_str).collect::<Vec<_>>()).err().map(|e| (ffmpeg, e)));
        if let Some((ffmpeg, e)) = failed {
            crate::deps::nvenc_refused(ffmpeg, &e);
            continue;
        }
        let encoder = {
            let mut card = CARD.lock().unwrap();
            if card.live_tests() != tests {
                continue;
            }
            card.tests.clear();
            card.passed += 1;
            card.running = false;
            card.encoder
        };
        util::log(&format!("encoder: {encoder} works again; the captures go back to it"));
        *STEP.lock().unwrap() = None;
        if let Some((_, found)) = ENC_CACHE.lock().unwrap().as_mut().filter(|(_, e)| e == "x264") {
            *found = encoder.to_string();
        }
        CARD_BACK.fetch_add(1, Ordering::SeqCst);
        return;
    }).is_ok();
}

#[cfg(not(windows))]
fn watch_card(_pipe: &Arc<Pipe>, _ffmpeg: &Path, _wanted: &str, _cfg: &CaptureCfg, _method: &str) {}

#[cfg(windows)]
const CARD_ENCODERS: [(&str, &str); 3] = [("nvenc", "h264_nvenc"), ("amf", "h264_amf"), ("qsv", "h264_qsv")];

pub fn resolve_encoder(ffmpeg: &Path, wanted: &str) -> String {
    if wanted != "auto" {
        return wanted.to_string();
    }
    if let Some(e) = cached_encoder(ffmpeg) {
        return e;
    }
    static TESTING: Mutex<()> = Mutex::new(());
    let _one = TESTING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(e) = cached_encoder(ffmpeg) {
        return e;
    }
    let started = Instant::now();
    #[cfg(windows)]
    let found = {
        let mut found = "x264".to_string();
        let card = crate::win::hardware().encoder;
        let mut failed_card: Option<EncoderNote> = None;
        for (name, codec) in CARD_ENCODERS {
            match test_encoder(ffmpeg, codec) {
                Ok(()) => {
                    found = name.to_string();
                    break;
                }
                Err(e) => {
                    util::log(&format!("encoder: {name} failed its test: {e}"));
                    let fetch = crate::deps::nvenc_refused(ffmpeg, &e);
                    if name == card {
                        failed_card = Some(EncoderNote { card: enc_label(name), error: e, fetch, using: "" });
                    }
                }
            }
        }
        if let Some(note) = failed_card {
            set_encoder_note(Some(EncoderNote { using: if found == "x264" { ON_CPU } else { enc_label(&found) }, ..note }));
        }
        found
    };
    #[cfg(not(windows))]
    let found = crate::lincap::test_encoders(ffmpeg);
    util::log(&format!("encoder: tested in {} ms, using {found}", started.elapsed().as_millis()));
    *ENC_CACHE.lock().unwrap() = Some((util::exe_key(ffmpeg), found.clone()));
    if found != "x264" {
        probe_keep(ffmpeg, |p| p.encoder = found.clone());
    }
    found
}

pub fn gfx_caps(ffmpeg: &Path) -> (bool, bool) {
    if cfg!(not(windows)) {
        return (false, false);
    }
    static CACHE: Mutex<Option<((PathBuf, Option<std::time::SystemTime>), (bool, bool))>> = Mutex::new(None);
    let key = (ffmpeg.to_path_buf(), std::fs::metadata(ffmpeg).and_then(|m| m.modified()).ok());
    if let Some(c) = CACHE.lock().unwrap().as_ref().filter(|(k, _)| *k == key).map(|(_, c)| *c) {
        return c;
    }
    if let Some(c) = probed(ffmpeg).gfx {
        *CACHE.lock().unwrap() = Some((key, c));
        return c;
    }
    let started = Instant::now();
    let out = |args: &[&str]| util::hidden_cmd(ffmpeg).args(args).stdin(Stdio::null()).stderr(Stdio::null()).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let filters = out(&["-hide_banner", "-filters"]);
    let has = filters.contains(" gfxcapture ");
    let border = has && out(&["-hide_banner", "-h", "filter=gfxcapture"]).contains("display_border");
    util::log(&format!("ffmpeg: capture filters read in {} ms (gfxcapture {has}, its border option {border})", started.elapsed().as_millis()));
    *CACHE.lock().unwrap() = Some((key, (has, border)));
    if filters.contains(" scale ") {
        probe_keep(ffmpeg, |p| p.gfx = Some((has, border)));
    }
    (has, border)
}

/// This ffmpeg's Graphics Capture repeats the last frame while the picture is still, unless told
/// not to (its `dup_frames` option, on by default in the builds that have it).
pub fn gfx_repeats(ffmpeg: &Path) -> bool {
    static CACHE: Mutex<Option<((PathBuf, Option<std::time::SystemTime>), bool)>> = Mutex::new(None);
    let key = (ffmpeg.to_path_buf(), std::fs::metadata(ffmpeg).and_then(|m| m.modified()).ok());
    if let Some(c) = CACHE.lock().unwrap().as_ref().filter(|(k, _)| *k == key).map(|(_, c)| *c) {
        return c;
    }
    if let Some(c) = probed(ffmpeg).gfx_dup {
        *CACHE.lock().unwrap() = Some((key, c));
        return c;
    }
    if !gfx_caps(ffmpeg).0 {
        return false;
    }
    let help = util::hidden_cmd(ffmpeg).args(["-hide_banner", "-h", "filter=gfxcapture"]).stdin(Stdio::null()).stderr(Stdio::null()).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    let dup = help.contains("dup_frames");
    util::log(&format!("ffmpeg: gfxcapture repeats still frames unless told not to: {dup}"));
    *CACHE.lock().unwrap() = Some((key, dup));
    if help.contains("max_framerate") {
        probe_keep(ffmpeg, |p| p.gfx_dup = Some(dup));
    }
    dup
}

/// Tell Graphics Capture to send nothing while the picture is still (`gfx_repeats`). Only for an
/// ffmpeg that has the option: an older one refuses a command line that names it.
pub fn no_repeats(mut args: Vec<String>) -> Vec<String> {
    for a in args.iter_mut() {
        if a.starts_with("gfxcapture=") && !a.contains(":dup_frames=") {
            *a = a.replacen(":max_framerate=", ":dup_frames=0:max_framerate=", 1);
        }
    }
    args
}

/// This ffmpeg has Windows Graphics Capture (ffmpeg 8+).
pub fn has_wgc(ffmpeg: &Path) -> bool {
    gfx_caps(ffmpeg).0
}

pub fn resolve_method(ffmpeg: &Path, wanted: &str) -> String {
    #[cfg(not(windows))]
    {
        let _ = ffmpeg;
        return crate::lincap::resolve_method(wanted);
    }
    #[cfg(windows)]
    {
    if wanted == "wgc" || wanted == "dda" {
        return wanted.to_string();
    }
    // Windows 10 draws a yellow border around a Graphics Capture that cannot be turned off,
    // and on Windows 11 the "Screenshot borders" setting can forbid turning it off.
    let border_ok = crate::capture2::border_info().can_remove;
    crate::polish::pick_method_border(wanted, has_wgc(ffmpeg), crate::win::windows_build(), border_ok).into()
    }
}

/// One line of ffmpeg's log (run with `-loglevel level+warning`): (is a warning, text as it
/// read before the level tags were added). Lines without a tag count as errors.
pub fn split_log_line(line: &str) -> (bool, String) {
    let warn = line.contains("[warning] ");
    let text = line.replacen("[warning] ", "", 1).replacen("[error] ", "", 1).replacen("[fatal] ", "", 1).replacen("[panic] ", "", 1);
    (warn, text)
}

pub fn enc_label(enc: &str) -> &'static str {
    match enc {
        "nvenc" => "NVIDIA NVENC",
        "amf" => "AMD AMF",
        "qsv" => "Intel Quick Sync",
        "vaapi" => "VA-API",
        _ => "x264",
    }
}

const ON_CPU: &str = "x264 on the CPU";

#[derive(Clone, PartialEq)]
struct EncoderNote {
    card: &'static str,
    error: String,
    fetch: crate::encerr::Fetch,
    using: &'static str,
}

impl EncoderNote {
    fn text(&self, lang: &str) -> String {
        crate::encerr::note(lang, self.card, &self.error, self.fetch, self.using)
    }
}

static ENCODER_NOTE: Mutex<Option<EncoderNote>> = Mutex::new(None);

fn set_encoder_note(note: Option<EncoderNote>) {
    let mut g = ENCODER_NOTE.lock().unwrap_or_else(|e| e.into_inner());
    let text = |n: &Option<EncoderNote>| n.as_ref().map(|n| n.text("en")).unwrap_or_default();
    let new = text(&note);
    if new != text(&g) && !new.is_empty() {
        util::log(&format!("encoder: {new}"));
    }
    *g = note;
}

pub fn encoder_note(lang: &str) -> String {
    ENCODER_NOTE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|n| n.text(lang)).unwrap_or_default()
}

pub fn note_by_hand() {
    let note = ENCODER_NOTE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    set_encoder_note(note.map(|n| EncoderNote { fetch: crate::encerr::Fetch::ByHand, ..n }));
}

static NEW_FFMPEG: AtomicU32 = AtomicU32::new(0);

pub fn ffmpeg_changed(ffmpeg: &Path, wanted: &str, running: &[String]) -> bool {
    *STEP.lock().unwrap() = None;
    set_encoder_note(None);
    let now = resolve_encoder(ffmpeg, wanted);
    let other = running.iter().any(|e| *e != now);
    if other {
        util::log(&format!("encoder: the captures go over to {now} with the new ffmpeg"));
        NEW_FFMPEG.fetch_add(1, Ordering::SeqCst);
    }
    other
}

static BORDER_CLEAN: Mutex<Vec<(u32, bool)>> = Mutex::new(Vec::new());

fn border_clean_set(monitor: u32, clean: bool) -> bool {
    let mut v = BORDER_CLEAN.lock().unwrap();
    let before = v.iter().find(|(m, _)| *m == monitor).is_some_and(|(_, c)| *c);
    v.retain(|(m, _)| *m != monitor);
    v.push((monitor, clean));
    before
}

pub fn retarget(mut args: Vec<String>, monitor: u32, src: Option<&crate::win::MonitorSource>) -> Vec<String> {
    let Some(src) = src else { return args };
    let wgc = format!("gfxcapture=monitor_idx={monitor}:");
    let dda = format!("ddagrab=output_idx={monitor}:");
    let mut on_adapter = None;
    for a in args.iter_mut() {
        if src.hmonitor != 0 && a.contains(&wgc) {
            *a = a.replacen(&wgc, &format!("gfxcapture=hmonitor={}:", src.hmonitor), 1);
        } else if let Some(o) = src.dxgi_output.filter(|_| a.contains(&dda)) {
            *a = crate::pace::upright(&a.replacen(&dda, &format!("ddagrab=output_idx={o}:"), 1), src.turned);
            on_adapter = src.dxgi_adapter.filter(|n| *n != 0);
        }
    }
    // A monitor on another graphics card than the first. Desktop Duplication counts the
    // outputs of the card it runs on, and ffmpeg runs it on the first card unless told otherwise:
    // output 0 of the second card would be output 0 of the first, another monitor.
    if let (Some(n), Some(at)) = (on_adapter, args.iter().position(|a| a == "-filter_complex")) {
        args.splice(at..at, ["-init_hw_device".to_string(), format!("d3d11va=glintdda:{n}"), "-filter_hw_device".to_string(), "glintdda".to_string()]);
    }
    args
}

pub fn capture_source(args: &[String]) -> String {
    #[cfg(not(windows))]
    if !args.iter().any(|a| a == "-filter_complex") {
        return crate::lincap::capture_source(args);
    }
    args.iter().position(|a| a == "-filter_complex").and_then(|i| args.get(i + 1)).map(|f| f.split(',').next().unwrap_or("").to_string()).unwrap_or_default()
}

fn note_source(monitor: u32, src: &crate::win::MonitorSource) -> bool {
    static SEEN: Mutex<Vec<(u32, crate::win::MonitorSource)>> = Mutex::new(Vec::new());
    let mut v = SEEN.lock().unwrap();
    if v.iter().any(|(m, s)| *m == monitor && s == src) {
        return false;
    }
    v.retain(|(m, _)| *m != monitor);
    v.push((monitor, src.clone()));
    true
}

pub fn capture_args(cfg: &CaptureCfg, enc: &str, method: &str, sw: bool, no_border: bool) -> Vec<String> {
    #[cfg(not(windows))]
    if matches!(method, "x11" | "portal" | "gsr" | "gsr-kms") {
        return crate::lincap::capture_args(cfg, enc, method, sw);
    }
    let (w, h) = (cfg.width, cfg.height);
    let mut rate_scale = 1.0f64;
    let mut src = if method == "wgc" {
        let hz = cfg.hz.max(cfg.fps).max(1);
        let even = crate::pace::Refreshes::new(hz, cfg.fps, crate::pace::divisor(hz, cfg.fps, cfg.light));
        rate_scale = even.over();
        // Game mode: one window (its client area, no frame) instead of the monitor. Its size is
        // always given (a window can be an odd number of pixels wide, which encoders refuse), and
        // the picture is fitted into it keeping its shape: a window that changes size is shown
        // whole until the capture restarts at the new size (capmode.rs), never cut off.
        let target = if cfg.window != 0 { format!("hwnd={}", cfg.window) } else { format!("monitor_idx={}", cfg.monitor) };
        let mut s = format!("gfxcapture={target}:max_framerate={}:capture_cursor={}", even.limit(), cfg.cursor as u8);
        if no_border {
            s += ":display_border=0";
        }
        if cfg.window != 0 {
            s += &format!(":width={w}:height={h}:resize_mode=scale_aspect:scale_mode=bicubic");
        } else if cfg.scaled {
            s += &format!(":width={w}:height={h}:resize_mode=scale:scale_mode=bicubic");
        }
        s += &even.thin();
        s
    } else {
        crate::pace::duplication(cfg.monitor, cfg.fps, cfg.cursor, cfg.light)
    };
    let mut on_cpu = false;
    if method != "wgc" && cfg.scaled {
        src += &format!(",hwdownload,format=bgra,scale={w}:{h}:flags=bilinear");
        on_cpu = true;
    }
    // 4:4:4 (full-resolution colour): NVENC only, the one hardware H.264 encoder that has it.
    let c444 = cfg.chroma444() && enc == "nvenc" && nvenc_rgb_mode(cfg.ffmpeg.as_deref());
    // Where ffmpeg turns the capture's RGB into YUV itself, it is told which YUV: BT.709, limited
    // range, the standard for HD video, and the stream is tagged so. Left to itself the converter
    // uses BT.601 and writes no tag, and players that assume BT.709 for HD show the colours a little off.
    let to_yuv = |fmt: &str| format!(",scale=out_color_matrix=bt709:out_range=tv,format={fmt}");
    let mut bt709 = false;
    if enc == "x264" {
        if !on_cpu {
            src += ",hwdownload,format=bgra";
        }
        src += &to_yuv("yuv420p");
        bt709 = true;
    } else if sw {
        if !on_cpu {
            src += ",hwdownload,format=bgra";
        }
        // nv12 is what every hardware encoder takes from system memory.
        src += &to_yuv(if c444 { "yuv444p" } else { "nv12" });
        bt709 = true;
    } else if enc == "qsv" && !on_cpu {
        src += ",hwmap=derive_device=qsv,format=qsv";
    }

    let enc_rate = (cfg.maxrate() as f64 * rate_scale) as u64;
    let mr = enc_rate.to_string();
    let cq = cfg.cq().to_string();
    let fixed = cfg.bitrate > 0;
    let buf = if fixed { enc_rate } else { enc_rate * 2 }.to_string();
    // Warnings too, tagged with their level: gfxcapture only warns when Windows refuses to
    // hide the border. `split_log_line` keeps errors as they read before and drops the rest.
    let mut a = sv(&["-hide_banner", "-loglevel", "level+warning", "-nostats", "-nostdin", "-filter_complex", &src]);
    match enc {
        "nvenc" => {
            let rate = w as u64 * h as u64 * cfg.fps as u64;
            let preset = if rate <= 200_000_000 { "p4" } else if rate <= 450_000_000 { "p3" } else if rate <= 700_000_000 { "p2" } else { "p1" };
            a.extend(sv(&["-c:v", "h264_nvenc", "-preset", preset, "-tune", "hq", "-bf", "0"]));
            if fixed {
                a.extend(sv(&["-rc", "cbr", "-b:v", &mr, "-maxrate", &mr, "-bufsize", &buf]));
            } else {
                a.extend(sv(&["-rc", "vbr", "-cq", &cq, "-b:v", "0", "-maxrate", &mr, "-bufsize", &buf]));
            }
        }
        "amf" => {
            a.extend(sv(&["-c:v", "h264_amf", "-usage", "transcoding", "-quality", "speed", "-bf", "0"]));
            if fixed {
                a.extend(sv(&["-rc", "cbr", "-b:v", &mr, "-maxrate", &mr, "-bufsize", &buf]));
            } else {
                a.extend(sv(&["-rc", "cqp", "-qp_i", &cq, "-qp_p", &cq]));
            }
        }
        "qsv" => {
            a.extend(sv(&["-c:v", "h264_qsv", "-preset", "veryfast", "-bf", "0"]));
            if fixed {
                a.extend(sv(&["-b:v", &mr, "-maxrate", &mr, "-bufsize", &buf]));
            } else {
                a.extend(sv(&["-global_quality", &cq]));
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
    if enc == "nvenc" {
        a.extend(sv(&["-forced-idr", "1"]));
        if c444 && !bt709 {
            // RGB frames straight from the capture: NVENC converts them itself, here without
            // halving the colour resolution. (From system memory the frames are already yuv444p.)
            a.extend(sv(&["-rgb_mode", "yuv444"]));
        }
    }
    if bt709 {
        a.extend(sv(&["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]));
    } else if enc == "nvenc" {
        // NVENC converts RGB frames with the BT.601 matrix and ffmpeg tags the stream with that
        // matrix by itself (nvenc.c); it cannot be changed. The primaries and the transfer curve
        // are left untagged unless given, and they are the screen's: sRGB primaries, BT.709 by tag.
        a.extend(sv(&["-color_primaries", "bt709", "-color_trc", "bt709"]));
    }
    // One keyframe per second of screen time (not per N frames: the frame rate
    // drops to almost nothing on a still desktop). Clips then start within a
    // second of the request and trim without re-encoding. Counted from the last keyframe:
    // `n_forced` falls behind on a still screen, and then every frame became one until it caught up.
    a.extend(sv(&["-force_key_frames", "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+1))", "-g", &(cfg.fps.max(1) * 2).to_string()]));
    if method == "wgc" {
        a.extend(sv(&crate::pace::Refreshes::CLOCK));
    }
    a.extend(sv(&["-f", "mpegts", "-flush_packets", "1", "-muxdelay", "0", "-muxpreload", "0", "pipe:1"]));
    a
}

impl Recorder {
    pub fn new() -> Self {
        Recorder {
            inner: Arc::new(Inner {
                pipes: Mutex::new(Vec::new()),
                desk: Arc::new(Mutex::new(AudioRing::new())),
                mic: Arc::new(Mutex::new(AudioRing::new())),
                running: AtomicBool::new(false),
                audio: Mutex::new(None),
                no_devices: AtomicBool::new(false),
                audio_starts: std::sync::atomic::AtomicU32::new(0),
            }),
        }
    }

    pub fn is_running(&self) -> bool {
        self.inner.running.load(Ordering::Relaxed)
    }

    pub fn current_cfgs(&self) -> Vec<CaptureCfg> {
        self.inner.pipes.lock().unwrap().iter().filter(|p| !p.is_parked()).map(|p| p.cfg_now()).collect()
    }

    pub fn buffered_cfgs(&self) -> Vec<CaptureCfg> {
        self.inner.pipes.lock().unwrap().iter().map(|p| p.cfg_now()).collect()
    }

    pub fn start(&self, cfgs: Vec<CaptureCfg>) {
        if cfgs.is_empty() {
            return self.wait();
        }
        let mut pipes = self.inner.pipes.lock().unwrap();
        self.inner.running.store(true, Ordering::SeqCst);
        let old = std::mem::take(&mut *pipes);
        for p in &old {
            if p.alive() && !cfgs.contains(&p.cfg_now()) {
                if let Some(c) = cfgs.iter().find(|c| p.same_picture(c)) {
                    *p.sound.lock().unwrap() = (c.desktop_audio, c.mic);
                    p.set_rates(c.fps, c.hz);
                }
            }
        }
        for p in &old {
            if p.alive() && !cfgs.contains(&p.cfg_now()) {
                if let Some(c) = cfgs.iter().find(|c| p.can_move_to(c)) {
                    util::log(&format!("capture: moving to window {:#x}", c.window));
                    p.move_to(c.window);
                }
            }
        }
        let no_game = !cfgs.iter().any(|c| c.game);
        let (keep, stale): (Vec<_>, Vec<_>) = old.into_iter().partition(|p| p.alive() && (cfgs.contains(&p.cfg_now()) || (no_game && p.cfg.game)));
        for p in &keep {
            if no_game && p.cfg.game {
                if !p.is_parked() {
                    p.park();
                }
            } else if p.is_parked() {
                p.resume();
            }
        }
        for p in &stale {
            p.halt();
        }
        if keep.iter().filter(|p| !p.is_parked()).count() < cfgs.len() {
            spill::clean(&cfgs[0].buffer_dir);
        }
        for p in keep.iter().filter(|p| no_game && p.cfg.game) {
            pipes.push(p.clone());
        }
        for cfg in &cfgs {
            match keep.iter().find(|p| p.cfg_now() == *cfg) {
                Some(p) => pipes.push(p.clone()),
                None => {
                    let p = Pipe::new(cfg.clone());
                    pipes.push(p.clone());
                    let name = format!("capture-{}", cfg.monitor);
                    thread::Builder::new().name(name).spawn(move || supervise(p)).ok();
                }
            }
        }
        drop(pipes);

        let first = &cfgs[0];
        let max_secs = cfgs.iter().map(|c| c.max_secs).fold(0.0, f64::max);
        let window = spill::window(&first.buffer, first.buffer_ram_secs, max_secs);
        let key = AudioKey { desk: first.desktop_audio, mic: first.mic, max_secs, window, dir: first.buffer_dir.clone() };
        let mut audio = self.inner.audio.lock().unwrap();
        if audio.as_ref().map(|(k, _)| k) != Some(&key) {
            if let Some((_, stop)) = audio.take() {
                stop.store(true, Ordering::Relaxed);
            }
            for (ring, tag) in [(&self.inner.desk, "d"), (&self.inner.mic, "m")] {
                let mut ring = ring.lock().unwrap();
                ring.spill_in_background();
                ring.set_spill(window, key.dir.clone(), tag);
            }
            let stop = Arc::new(AtomicBool::new(false));
            self.inner.audio_starts.fetch_add(1, Ordering::Relaxed);
            if !self.inner.no_devices.load(Ordering::Relaxed) {
                audio::spawn(self.inner.desk.clone(), self.inner.mic.clone(), key.desk, key.mic, max_secs + 5.0, stop.clone());
            } else {
                if !key.desk {
                    self.inner.desk.lock().unwrap().clear();
                }
                if !key.mic {
                    self.inner.mic.lock().unwrap().clear();
                }
            }
            *audio = Some((key, stop));
        }
    }

    pub fn wait(&self) {
        let pipes = self.inner.pipes.lock().unwrap();
        self.inner.running.store(true, Ordering::SeqCst);
        if pipes.is_empty() {
            drop(pipes);
            return self.stop_keep_running();
        }
        for p in pipes.iter() {
            p.park();
        }
        drop(pipes);
        if let Some((_, stop)) = self.inner.audio.lock().unwrap().take() {
            stop.store(true, Ordering::Relaxed);
        }
    }

    pub fn test_feed(&self, ts: &[u8], t: f64, mic: &[i16]) {
        if let Some(p) = self.inner.pipes.lock().unwrap().first().cloned() {
            let mut ring = p.ring.lock().unwrap();
            ring.begin_epoch(t);
            ring.feed(ts, t);
            ring.end_epoch();
        }
        let mut m = self.inner.mic.lock().unwrap();
        m.configure(48_000, 120.0);
        let start = t - (mic.len() / 2) as f64 / 48_000.0;
        for (k, pkt) in mic.chunks(960).enumerate() {
            m.push(pkt, start + ((k + 1) * 480) as f64 / 48_000.0);
        }
    }

    pub fn test_push(&self, ts: &[u8], t: f64, begin: bool, mic: &[i16]) {
        if let Some(p) = self.inner.pipes.lock().unwrap().first().cloned() {
            let mut ring = p.ring.lock().unwrap();
            if begin {
                ring.begin_epoch(t);
            }
            ring.feed(ts, t);
        }
        if !mic.is_empty() {
            let mut m = self.inner.mic.lock().unwrap();
            m.configure(48_000, 120.0);
            m.push(mic, t);
        }
    }
    pub fn test_no_devices(&self) -> u32 {
        self.inner.no_devices.store(true, Ordering::Relaxed);
        self.inner.audio_starts.load(Ordering::Relaxed)
    }

    fn stop_keep_running(&self) {
        self.stop();
        self.inner.running.store(true, Ordering::SeqCst);
    }

    pub fn stop(&self) {
        let mut pipes = self.inner.pipes.lock().unwrap();
        self.inner.running.store(false, Ordering::SeqCst);
        for p in pipes.drain(..) {
            p.halt();
        }
        drop(pipes);
        if let Some((_, stop)) = self.inner.audio.lock().unwrap().take() {
            stop.store(true, Ordering::Relaxed);
        }
        self.inner.desk.lock().unwrap().clear();
        self.inner.mic.lock().unwrap().clear();
    }

    pub fn snapshot(&self, secs: f64, monitor: Option<u32>) -> Result<(Snapshot, Option<Pcm>, Option<Pcm>, CaptureCfg), String> {
        let pipe = {
            let pipes = self.inner.pipes.lock().unwrap();
            match monitor {
                None => pipes.first().cloned(),
                Some(m) => pipes.iter().find(|p| p.cfg.monitor == m && !p.cfg.game).or_else(|| pipes.iter().find(|p| p.cfg.game && p.cfg.monitor == m && p.cfg_now().window == 0)).cloned(),
            }
        };
        let Some(pipe) = pipe else {
            return Err(match monitor {
                Some(m) => format!("Monitor {} is not being buffered", m + 1),
                None => "Clipping is paused".into(),
            });
        };
        let now = now_secs();
        let snap = pipe.ring.lock().unwrap().snapshot(secs, now)?;
        if snap.segments.is_empty() || snap.duration < 0.2 {
            return Err("The replay buffer is still filling".into());
        }
        let desk = self.inner.desk.lock().unwrap().plan(&snap.segments);
        let mic = self.inner.mic.lock().unwrap().plan(&snap.segments);
        Ok((snap, desk.map(Plan::read), mic.map(Plan::read), pipe.cfg_now()))
    }

    pub fn gops_since(&self, after: Option<(u32, f64)>, from: f64, open: bool) -> Option<Fresh> {
        let pipe = self.inner.pipes.lock().unwrap().first().cloned()?;
        let ring = pipe.ring.lock().unwrap();
        let mut list: Vec<Arc<Gop>> = ring.gops.iter().cloned().collect();
        let mut next = None;
        if let Some(c) = &ring.cur {
            let g = Gop { pts: c.pts, arr: c.arr, epoch: c.epoch, store: Store::Ram(if open { c.data.clone() } else { Default::default() }) };
            if open {
                list.push(Arc::new(g));
            } else {
                next = Some((g.epoch, g.pts, ring.capture_time(&g) - g.pts));
            }
        }
        let start = match after {
            Some((e, p)) => list.iter().position(|g| g.epoch > e || (g.epoch == e && g.pts > p + 1e-6)).unwrap_or(list.len()),
            None => list.iter().rposition(|g| ring.capture_time(g) <= from).unwrap_or(0),
        };
        let gops: Vec<(Arc<Gop>, f64)> = list.split_off(start).into_iter().map(|g| {
            let off = ring.capture_time(&g) - g.pts;
            (g, off)
        }).collect();
        let mut header = ring.pat.clone();
        header.extend_from_slice(&ring.pmt);
        Some(Fresh { pipe: pipe.id, header, gops, next })
    }

    /// How late a piece of Desktop or the microphone has ever arrived.
    pub fn latest_sound(&self) -> f64 {
        self.inner.desk.lock().unwrap().latest().max(self.inner.mic.lock().unwrap().latest())
    }

    pub fn audio_parts(&self, a: f64, b: f64) -> (Option<Pcm>, Option<Pcm>) {
        let desk = self.inner.desk.lock().unwrap().plan(&[(a, b)]);
        let mic = self.inner.mic.lock().unwrap().plan(&[(a, b)]);
        (desk.map(Plan::read), mic.map(Plan::read))
    }

    pub fn live_audio(&self, a: f64, b: f64) -> Option<Pcm> {
        let desk = self.inner.desk.lock().unwrap().plan(&[(a, b)]);
        let mic = self.inner.mic.lock().unwrap().plan(&[(a, b)]);
        match (desk.map(Plan::read), mic.map(Plan::read)) {
            (Some(mut d), Some(m)) => {
                if d.rate == m.rate {
                    for (x, y) in d.data.iter_mut().zip(m.data.iter()) {
                        *x = x.saturating_add(*y);
                    }
                }
                Some(d)
            }
            (Some(one), None) | (None, Some(one)) => Some(one),
            (None, None) => None,
        }
    }

    pub fn snapshot_game(&self, secs: f64) -> Result<(Snapshot, Option<Pcm>, Option<Pcm>, CaptureCfg), String> {
        let first_game = self.inner.pipes.lock().unwrap().iter().position(|p| p.cfg.game);
        match first_game {
            Some(0) => self.snapshot(secs, None),
            Some(_) => Err("The game's capture is not the first one".into()),
            None => Err("No game is running".into()),
        }
    }

    pub fn game_capturing(&self) -> bool {
        self.inner.pipes.lock().unwrap().iter().any(|p| p.cfg.game && !p.is_parked())
    }

    pub fn drop_game(&self) {
        let mut pipes = self.inner.pipes.lock().unwrap();
        let (game, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut *pipes).into_iter().partition(|p| p.cfg.game);
        for p in &game {
            p.halt();
        }
        *pipes = rest;
    }

    pub fn encoders(&self) -> Vec<String> {
        self.inner.pipes.lock().unwrap().iter().map(|p| p.status.lock().unwrap().encoder.clone()).collect()
    }

    pub fn stats(&self) -> RecStats {
        let now = now_secs();
        let pipes: Vec<Arc<Pipe>> = self.inner.pipes.lock().unwrap().clone();
        let all: Vec<CapStats> = pipes.iter().enumerate().map(|(i, p)| p.stats(i == 0, now)).collect();
        let captures: Vec<CapStats> = all.iter().zip(&pipes).filter(|(_, p)| !p.is_parked()).map(|(c, _)| c.clone()).collect();
        let (desk_ram, desk_disk) = self.inner.desk.lock().unwrap().bytes();
        let (mic_ram, mic_disk) = self.inner.mic.lock().unwrap().bytes();
        let first = captures.first();
        RecStats {
            status: first.map(|c| c.status.clone()).unwrap_or_default(),
            running: self.is_running(),
            video_bytes: all.iter().map(|c| c.video_bytes).sum(),
            audio_bytes: (desk_ram + mic_ram) as u64,
            video_disk_bytes: all.iter().map(|c| c.video_disk_bytes).sum(),
            audio_disk_bytes: (desk_disk + mic_disk) as u64,
            buffer_secs: first.map_or(0.0, |c| c.buffer_secs),
            max_secs: first.map_or(0.0, |c| c.max_secs),
            captures,
        }
    }
}

const SPILL_BACKLOG: usize = 64 << 20;

fn spill_writer(ring: &Mutex<VideoRing>, alive: impl Fn() -> bool, bell: mpsc::Receiver<()>) {
    while bell.recv().is_ok() {
        let plan = {
            let mut ring = ring.lock().unwrap();
            if !alive() {
                return;
            }
            ring.spill_plan(now_secs())
        };
        for s in plan {
            let written = s.write();
            if !ring.lock().unwrap().spill_done(s, written, now_secs()) {
                break;
            }
        }
    }
}

fn ring_spill_bell(bell: &mpsc::SyncSender<()>, due: usize) -> bool {
    match due {
        0 => true,
        d if d > SPILL_BACKLOG => bell.send(()).is_ok(),
        _ => !matches!(bell.try_send(()), Err(mpsc::TrySendError::Disconnected(_))),
    }
}

fn log_end(ends: &mut runlog::Ends, mon: u32, end: runlog::End) {
    for line in ends.note(&end) {
        util::log(&format!("capture {mon}: {line}"));
    }
}

/// Keep ffmpeg running for one monitor. It exits on resolution changes,
/// secure-desktop prompts and sleep; each restart begins a new epoch in the same buffer.
fn supervise(pipe: Arc<Pipe>) {
    let cfg = pipe.cfg.clone();
    let Some(ffmpeg) = cfg.ffmpeg.clone() else {
        pipe.set_error("ffmpeg.exe was not found. Install ffmpeg or set its path in Settings.");
        return;
    };
    let mut card_back = CARD_BACK.load(Ordering::SeqCst);
    let mut new_ffmpeg = NEW_FFMPEG.load(Ordering::SeqCst);
    let mut wanted = resolve_encoder(&ffmpeg, &cfg.encoder);
    // An encoder can pass its two-frame test and still fail on the real capture.
    let (mut enc, mut sw) = match STEP.lock().unwrap().as_ref() {
        Some((from, to, sw)) if *from == wanted => (to.clone(), *sw),
        _ => (wanted.clone(), false),
    };
    let mut method = resolve_method(&ffmpeg, &cfg.method);
    let mut method_fell: Option<Instant> = None;
    let mut method_falls = 0u32;
    let mon = cfg.monitor;
    let mut backoff = 1u64;
    let mut quick_fails = 0u32;
    let mut locked = false;
    let mut start_fails = 0u32;
    let mut fail_state: Option<(Option<i32>, u64)> = None;
    let mut ends = runlog::Ends::default();

    pipe.listen(thread::current());
    {
        let (p, f) = (pipe.clone(), ffmpeg.clone());
        if let Ok(h) = thread::Builder::new().name(format!("black-watch-{mon}")).spawn(move || watch_black(p, f)) {
            pipe.listen(h.thread().clone());
        }
    }
    if method == "wgc" && cfg.method == "auto" && cfg.window == 0 {
        let p = pipe.clone();
        let _ = thread::Builder::new().name(format!("exclusive-{mon}")).spawn(move || watch_exclusive(p));
    }
    let mut by_exclusive = false;
    let mut spiller = if pipe.ring.lock().unwrap().window.is_some() {
        let (bell, rx) = mpsc::sync_channel(1);
        let p = pipe.clone();
        thread::Builder::new().name(format!("buf-write-{mon}")).spawn(move || spill_writer(&p.ring, || p.alive(), rx)).ok().map(|_| bell)
    } else {
        None
    };
    while pipe.alive() {
        while pipe.is_parked() && pipe.alive() {
            pipe.ring.lock().unwrap().evict(now_secs());
            thread::park_timeout(Duration::from_secs(1));
        }
        if !pipe.alive() {
            return;
        }
        // The Windows session is ending (session.rs): start nothing (a process started now fails with
        // 0xC0000142 and Windows shows a box for it). Wait; a cancelled shutdown carries on by itself.
        if crate::session::ending() {
            thread::sleep(Duration::from_millis(500));
            continue;
        }
        let (back, fresh) = (CARD_BACK.load(Ordering::SeqCst), NEW_FFMPEG.load(Ordering::SeqCst));
        if fresh != new_ffmpeg || (back != card_back && enc == "x264") {
            wanted = resolve_encoder(&ffmpeg, &cfg.encoder);
            enc = wanted.clone();
            sw = false;
        }
        (card_back, new_ffmpeg) = (back, fresh);
        let no_border = gfx_caps(&ffmpeg).1;
        let repeats = gfx_repeats(&ffmpeg);
        if method_fell.is_some_and(|t| t.elapsed() >= retry_wait(method_falls - 1)) {
            method_fell = None;
            method = resolve_method(&ffmpeg, &cfg.method);
        }
        let exclusive = pipe.exclusive.load(Ordering::SeqCst);
        if exclusive != by_exclusive {
            (by_exclusive, method_fell) = (exclusive, None);
            method = if exclusive { "dda".into() } else { resolve_method(&ffmpeg, &cfg.method) };
        }
        {
            let mut st = pipe.status.lock().unwrap();
            st.encoder = enc.clone();
            st.method = method.clone();
            st.border = if method == "wgc" { "off".into() } else { String::new() };
        }
        let run = pipe.cfg_now();
        let window = run.window;
        if enc == "x264" && cfg.encoder != "x264" {
            watch_card(&pipe, &ffmpeg, &wanted, &run, &method);
        }
        // A monitor is named to ffmpeg by its handle (or its place among the card's outputs),
        // not by Glint's number: ffmpeg counts the monitors in another order on some PCs.
        let src = if window == 0 { crate::win::monitor_source(cfg.monitor) } else { None };
        let args_for = |enc: &str, sw: bool| {
            let args = capture_args(&run, enc, &method, sw, no_border);
            let named = retarget(args.clone(), cfg.monitor, src.as_ref());
            (named != args, if repeats && method == "wgc" { no_repeats(named) } else { named })
        };
        let (by_name, args) = args_for(&enc, sw);
        if let Some(s) = src.as_ref().filter(|_| by_name) {
            if note_source(cfg.monitor, s) {
                util::log(&format!("capture {}: {} named to ffmpeg by {}", cfg.monitor, s.name, if method == "wgc" { format!("its handle {:#x}", s.hmonitor) } else { format!("output {} of graphics card {}", s.dxgi_output.unwrap_or(cfg.monitor), s.dxgi_adapter.unwrap_or(0)) }));
            }
        }
        let frames_before = pipe.ring.lock().unwrap().frames;
        let encoders = runlog::encoders(&args);
        {
            let mut st = pipe.status.lock().unwrap();
            st.source = capture_source(&args);
            st.encoding = encoders.clone();
        }
        crate::pvrun::make_room_for(&args);
        #[cfg(windows)]
        let spawned = util::hidden_cmd_prio(&ffmpeg).args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("Could not start ffmpeg: {e}"));
        #[cfg(not(windows))]
        let (spawned, more_errors) = match crate::lincap::spawn(&ffmpeg, &args) {
            Ok((child, errors)) => (Ok(child), errors),
            Err(e) => (Err(e), None),
        };
        #[cfg(not(windows))]
        if let Some(errors) = more_errors {
            let pipe2 = pipe.clone();
            let is_gsr = method.starts_with("gsr");
            thread::spawn(move || {
                let (mut count, mut since, mut noted) = (0u32, Instant::now(), 0u32);
                let (mut live, mut live_since) = (0u32, Instant::now());
                let mut said = 0u32;
                let mut restart_asked = false;
                crate::lincap::set_source_fps(mon, 0);
                let mut caps_noted = false;
                for line in BufReader::new(errors).lines().map_while(Result::ok) {
                    let line = line.trim();
                    if line.contains("gst_video_rate_transform_ip") {
                        count += 1;
                        live += 1;
                        if live_since.elapsed() >= Duration::from_secs(2) {
                            crate::lincap::set_source_fps(mon, ((live as f64 / live_since.elapsed().as_secs_f64()).round() as u32).max(1));
                            (live, live_since) = (0, Instant::now());
                        }
                        if since.elapsed() >= Duration::from_secs(10) {
                            let rate = (count as f64 / since.elapsed().as_secs_f64()).round() as u32;
                            if noted == 0 || rate.abs_diff(noted) * 10 > noted {
                                util::log(&format!("capture {mon}: the desktop sent {rate} pictures a second"));
                                noted = rate.max(1);
                            }
                            (count, since) = (0, Instant::now());
                        }
                        continue;
                    }
                    if line.contains("fps") && !line.contains("rror") {
                        let rate = line.split(|c: char| !c.is_ascii_digit()).find(|n| !n.is_empty()).and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
                        if since.elapsed() >= Duration::from_secs(10) && (noted == 0 || rate.abs_diff(noted) * 10 > noted) {
                            util::log(&format!("capture {mon}: GPU Screen Recorder: {}", util::head(&line, 200)));
                            noted = rate.max(1);
                            since = Instant::now();
                        }
                        continue;
                    }
                    if line.contains("pipewiresrc") {
                        if !caps_noted && line.contains("peer caps") {
                            caps_noted = true;
                            let caps = line.split("peer caps").nth(1).unwrap_or("").trim();
                            util::log(&format!("capture {mon}: PipeWire format {}", util::head(caps, 400)));
                        }
                        continue;
                    }
                    if line.contains(" DEBUG ") || line.contains(" LOG ") || line.contains(" INFO ") {
                        continue;
                    }
                    // GPU Screen Recorder's own words go to the log (the first of each start), and
                    // its complaint to the status: when it gives up, ffmpeg only says "Invalid data".
                    if is_gsr && !line.is_empty() {
                        if said < 40 && !line.contains("cursor bitmap update") {
                            said += 1;
                            util::log(&format!("capture {mon}: GPU Screen Recorder says: {}", util::head(&line, 300)));
                        }
                        let low = line.to_lowercase();
                        // The desktop changed the shared picture (a screen's mode, scale or power changed) and
                        // PipeWire could not agree a new format with the recorder: its stream stops for good
                        // ("no more input formats") while the process lives on, so nothing was recorded until
                        // the black-picture check restarted it minutes later. Start it again at once, quietly.
                        if low.contains("no more input formats") || low.contains("new state: \"error\"") {
                            if !restart_asked {
                                restart_asked = true;
                                util::log(&format!("capture {mon}: the desktop changed the shared picture and its format could not be agreed again; starting the capture again"));
                                let pipe3 = pipe2.clone();
                                thread::spawn(move || {
                                    thread::sleep(Duration::from_millis(500));
                                    let pid = pipe3.status.lock().unwrap().pid;
                                    if let Some(c) = pipe3.child.lock().unwrap().as_mut() {
                                        if pid != 0 && c.id() == pid {
                                            let _ = c.kill();
                                        }
                                    }
                                });
                            }
                            continue;
                        }
                        if restart_asked || low.contains("broken pipe") {
                            continue;
                        }
                        if pipe2.alive() && (low.contains("error") || low.contains("failed") || low.contains("unable") || low.contains("not supported")) {
                            pipe2.set_error(&format!("GPU Screen Recorder: {}", util::head(&line, 300)));
                        }
                        continue;
                    }
                    if pipe2.alive() && (line.starts_with("ERROR") || line.contains("rror:") || line.contains(" ERROR ")) {
                        pipe2.set_error(line);
                    }
                }
                crate::lincap::set_source_fps(mon, 0);
            });
        }
        let started = Instant::now();
        let mut exit_code: Option<i32> = None;
        let mut got_data = false;
        let mut to_card = false;
        let mut err_reader: Option<thread::JoinHandle<()>> = None;
        let errors: Arc<Mutex<Vec<String>>> = Arc::default();
        #[cfg(not(windows))]
        let mut ran = false;
        let mut border_noted = false;
        match spawned {
            Err(e) => {
                #[cfg(not(windows))]
                crate::lincap::log_change(mon, &e);
                pipe.set_error(&e)
            }
            Ok(mut child) => {
                #[cfg(not(windows))]
                {
                    ran = true;
                }
                crate::util::track_child(&child);
                let mut out = child.stdout.take().unwrap();
                let pid = child.id();
                if let Some(err) = child.stderr.take() {
                    let pipe2 = pipe.clone();
                    let wgc = method == "wgc";
                    let gsr_pipe = method.starts_with("gsr");
                    let errors = errors.clone();
                    err_reader = thread::Builder::new().name(format!("ffmpeg-err-{mon}")).spawn(move || {
                        for line in BufReader::new(err).lines().map_while(Result::ok) {
                            let line = line.trim();
                            if line.is_empty() || !pipe2.alive() {
                                continue;
                            }
                            let (warning, text) = split_log_line(line);
                            // An encoder's own warnings ("Codec not supported") can be the only reason given.
                            let mut errs = errors.lock().unwrap();
                            if warning && errs.len() < 40 && text.starts_with("[h264_") {
                                errs.push(text.clone());
                            }
                            if !warning {
                                // Behind GPU Screen Recorder ffmpeg only reads its pipe: when that
                                // ends, the recorder's own reason (already in the status) says more.
                                let pipe_end = gsr_pipe && (text.contains("Invalid data found") || text.contains("Error opening input")) && pipe2.status.lock().unwrap().error.starts_with("GPU Screen Recorder");
                                if !pipe_end {
                                    if errs.len() < 40 {
                                        errs.push(text.clone());
                                    }
                                    pipe2.set_error(&crate::encerr::telling(&errs));
                                }
                                continue;
                            }
                            drop(errs);
                            if !(wgc && text.to_lowercase().contains("border drawing")) {
                                continue;
                            }
                            pipe2.status.lock().unwrap().border = "failed".into();
                            let was_clean = border_clean_set(mon, false);
                            // Windows turned the border off for the previous capture of this monitor but not
                            // for this one: most likely it was started while a game switched the display
                            // mode. Start it again once, after the display has settled. The buffer is kept.
                            let retry = was_clean && text.contains("Failed setting");
                            util::log(&format!("capture {mon}: ffmpeg: {text}{}", if retry { "; starting the capture again in 3 s" } else { "" }));
                            if retry {
                                let pipe3 = pipe2.clone();
                                thread::spawn(move || {
                                    thread::sleep(Duration::from_secs(3));
                                    if let Some(c) = pipe3.child.lock().unwrap().as_mut() {
                                        if c.id() == pid {
                                            let _ = c.kill();
                                        }
                                    }
                                });
                            }
                        }
                    }).ok();
                }
                pipe.set_pid(pid);
                {
                    let mut slot = pipe.child.lock().unwrap();
                    if pipe.alive() {
                        if pipe.retargeted(&run) {
                            let _ = child.kill();
                        }
                        *slot = Some(child);
                    } else {
                        let _ = child.kill();
                        let _ = child.wait();
                        return;
                    }
                }
                {
                    let mut ring = pipe.ring.lock().unwrap();
                    ring.begin_epoch(now_secs());
                    ring.count_for(window);
                }
                let mut buf = vec![0u8; 256 * 1024];
                let mut closed = false;
                loop {
                    match out.read(&mut buf) {
                        Ok(0) | Err(_) => {
                            closed = true;
                            break;
                        }
                        Ok(n) => {
                            if !got_data {
                                got_data = true;
                                util::log(&format!("capture {mon}: first data {} ms after ffmpeg started, {:.1} s after Glint started; {encoders}, {method}, {}x{} at {} fps{}", started.elapsed().as_millis(), now_secs(), run.width, run.height, run.fps, if cfg.encoder == "auto" || cfg.encoder.is_empty() { "" } else { ", encoder chosen by hand" }));
                                pipe.set_error("");
                                if enc != "x264" || cfg.encoder == "x264" {
                                    set_encoder_note(None);
                                }
                            }
                            let other_encoder = (enc == "x264" && cfg.encoder != "x264" && CARD_BACK.load(Ordering::SeqCst) != card_back) || NEW_FFMPEG.load(Ordering::SeqCst) != new_ffmpeg;
                            if other_encoder && !cfg.game && !crate::longrec::recording() {
                                to_card = true;
                                break;
                            }
                            if !border_noted && method == "wgc" && started.elapsed() > Duration::from_secs(5) {
                                border_noted = true;
                                if pipe.status.lock().unwrap().border == "off" {
                                    border_clean_set(mon, true);
                                }
                            }
                            if let Some(bell) = &spiller {
                                let due = {
                                    let mut ring = pipe.ring.lock().unwrap();
                                    if !pipe.alive() || pipe.is_parked() {
                                        break;
                                    }
                                    let now = now_secs();
                                    ring.feed_ram(&buf[..n], now);
                                    ring.spill_backlog(now)
                                };
                                if !ring_spill_bell(bell, due) {
                                    spiller = None;
                                }
                                continue;
                            }
                            let plan = {
                                let mut ring = pipe.ring.lock().unwrap();
                                if !pipe.alive() || pipe.is_parked() {
                                    break;
                                }
                                let now = now_secs();
                                ring.feed_ram(&buf[..n], now);
                                ring.spill_plan(now)
                            };
                            for s in plan {
                                let written = s.write();
                                if !pipe.ring.lock().unwrap().spill_done(s, written, now_secs()) {
                                    break;
                                }
                            }
                        }
                    }
                }
                if !pipe.alive() {
                    log_end(&mut ends, mon, runlog::End { secs: started.elapsed().as_secs_f64(), frames: pipe.ring.lock().unwrap().frames - frames_before, encoder: encoders, method, wanted: "Glint stopped it", ..Default::default() });
                    return;
                }
                pipe.ring.lock().unwrap().end_epoch();
                let ended = pipe.child.lock().unwrap().take();
                if let Some(mut c) = ended {
                    // Windows gives a process that is killed while it exits the killer's code instead of its own.
                    let until = Instant::now() + Duration::from_millis(300);
                    while closed && c.try_wait().is_ok_and(|s| s.is_none()) && Instant::now() < until {
                        thread::sleep(Duration::from_millis(10));
                    }
                    let _ = c.kill();
                    exit_code = c.wait().ok().and_then(|s| s.code());
                }
                pipe.set_pid(0);
            }
        }
        if let Some(h) = err_reader.take() {
            let until = Instant::now() + Duration::from_secs(1);
            while !h.is_finished() && Instant::now() < until {
                thread::sleep(Duration::from_millis(20));
            }
        }
        if crate::session::ending() {
            continue;
        }
        let mut slow = 0u64;
        let switched = pipe.exclusive.load(Ordering::SeqCst) != by_exclusive;
        let moved = pipe.retargeted(&run) || pipe.is_parked() || switched;
        {
            let frames = pipe.ring.lock().unwrap().frames - frames_before;
            let lines = errors.lock().unwrap().clone();
            let error = if lines.is_empty() && !got_data { pipe.status.lock().unwrap().error.clone() } else { crate::encerr::telling(&lines) };
            let wanted = if pipe.is_parked() {
                "the game is not recorded for now"
            } else if switched {
                "a game took the screen for itself, or gave it back"
            } else if moved {
                "the window or the refresh rate changed"
            } else if to_card {
                "another encoder is ready"
            } else {
                ""
            };
            log_end(&mut ends, mon, runlog::End { secs: started.elapsed().as_secs_f64(), frames, exit: crate::session::code_hex(exit_code), encoder: encoders, method: method.clone(), error, wanted });
        }
        if !moved && !got_data && crate::session::start_failure(exit_code, started.elapsed().as_millis()) {
            start_fails += 1;
            slow = crate::session::retry_delay(start_fails);
            if fail_state != Some((exit_code, slow)) {
                let mut why = crate::session::exit_text(exit_code).to_string();
                if why.is_empty() {
                    why = pipe.status.lock().unwrap().error.clone();
                }
                util::log(&format!("capture {mon}: ffmpeg did not start (exit {}{}); trying again in {slow} s", crate::session::code_hex(exit_code), if why.is_empty() { String::new() } else { format!(": {why}") }));
                fail_state = Some((exit_code, slow));
            }
            if crate::session::start_failure(exit_code, u128::MAX) {
                let until = Instant::now() + Duration::from_secs(slow);
                while Instant::now() < until && pipe.alive() && !pipe.is_parked() {
                    thread::sleep(Duration::from_millis(100));
                }
                continue;
            }
        } else if got_data && start_fails > 0 {
            util::log(&format!("capture {mon}: ffmpeg started again after {start_fails} failed start(s)"));
            start_fails = 0;
            fail_state = None;
        }
        let no_frames = !got_data || pipe.ring.lock().unwrap().frames == frames_before;
        if !no_frames && started.elapsed() > Duration::from_secs(15) {
            if enc != "x264" {
                CARD.lock().unwrap().passed = 0;
            }
            if method_fell.is_none() {
                method_falls = 0;
            }
        }
        if pipe.retargeted(&run) || pipe.is_parked() || to_card || switched {
            backoff = 1;
            quick_fails = 0;
            continue;
        }
        if started.elapsed() > Duration::from_secs(15) && !no_frames {
            backoff = 1;
            quick_fails = 0;
        } else if no_frames {
            quick_fails += 1;
            locked = (locked && quick_fails > 1) || crate::win::screen_taken();
            #[cfg(not(windows))]
            if quick_fails >= 2 && method.starts_with("gsr") {
                let err = pipe.status.lock().unwrap().error.clone();
                util::log(&format!("capture {mon}: GPU Screen Recorder delivered no pictures ({err}); using the desktop portal with GStreamer instead"));
                crate::lincap::set_gsr_failed();
                method = crate::lincap::kind().to_string();
                quick_fails = 0;
                backoff = 1;
                continue;
            }
            if quick_fails >= 2 {
                let tried = (enc.clone(), sw, method.clone());
                let err = pipe.status.lock().unwrap().error.to_lowercase();
                // A locked screen or a sleeping monitor also stops the frames, which is not the encoder's fault.
                #[cfg(windows)]
                let step = {
                    let lines = errors.lock().unwrap().clone();
                    let mut capture_alone = None;
                    if !locked && crate::encerr::unclear(&enc, &lines) {
                        let picture = gives_picture(&ffmpeg, args_for("x264", false).1);
                        locked = crate::win::screen_taken();
                        capture_alone = Some(picture);
                        util::log(&format!("capture {mon}: two starts without a picture ({}); the capture without the {enc} encoder gives {}", if err.is_empty() { "ffmpeg gave no reason" } else { &err }, if picture { "one" } else { "none either" }));
                    }
                    if !pipe.alive() {
                        return;
                    }
                    crate::encerr::next_step(&crate::encerr::Failure { encoder: &enc, lines: &lines, capture_alone, through_memory: sw, locked })
                };
                #[cfg(not(windows))]
                let step = {
                    if method == "portal" && got_data && crate::portal::sharing() {
                        crate::portal::forget();
                    }
                    let gpu_chain = ran && method == "portal" && !sw && enc != "x264";
                    let capture_fault = !gpu_chain && (err.contains("x11grab") || err.contains("pipewire") || err.contains("screen sharing") || !(crate::lincap::encoder_names(&enc).iter().any(|n| err.contains(n)) || err.contains("vost#") || err.contains("encoder")));
                    if capture_fault || enc == "x264" {
                        Step::SameEncoder
                    } else if sw || crate::encerr::unusable(&err) {
                        Step::Cpu
                    } else {
                        Step::ThroughMemory
                    }
                };
                if step != Step::SameEncoder {
                    probe_forget_encoder(&ffmpeg);
                }
                if step == Step::Cpu {
                    let raw = pipe.status.lock().unwrap().error.clone();
                    let fetch = crate::deps::nvenc_refused(&ffmpeg, &raw);
                    set_encoder_note(Some(EncoderNote { card: enc_label(&enc), error: raw, fetch, using: ON_CPU }));
                    util::log(&format!("capture {mon}: the {enc} encoder {} ({err}); using x264 on the CPU instead", if sw { "delivered no frames" } else { "cannot start on this PC" }));
                    enc = "x264".into();
                    sw = false;
                } else if step == Step::ThroughMemory {
                    sw = true;
                    util::log(&format!("capture {mon}: the {enc} encoder delivered no frames from the GPU ({err}); sending frames through system memory instead"));
                } else if window != 0 {
                    // A window capture that refused twice: capmode.rs records the game's monitor
                    // instead (Desktop Duplication cannot capture one window).
                    if !pipe.status.lock().unwrap().window_failed {
                        util::log(&format!("capture {mon}: window {window:#x} could not be captured ({err})"));
                    }
                    pipe.status.lock().unwrap().window_failed = true;
                } else if method == "wgc" && cfg.method == "auto" {
                    method = "dda".into();
                    method_fell = Some(Instant::now());
                    method_falls += 1;
                    util::log(&format!("capture {mon}: Graphics Capture gave no picture twice ({}); using Desktop Duplication instead, Graphics Capture is tried again in {} s", if err.is_empty() { "ffmpeg gave no reason" } else { &err }, retry_wait(method_falls - 1).as_secs()));
                } else if method == "dda" && cfg.method == "auto" && method_fell.is_none() && has_wgc(&ffmpeg) && crate::encerr::duplication_refused(&errors.lock().unwrap()) {
                    method = "wgc".into();
                    method_fell = Some(Instant::now());
                    method_falls += 1;
                    util::log(&format!("capture {mon}: this graphics card refuses Desktop Duplication ({err}); using Graphics Capture instead, around which Windows can draw a yellow border. Desktop Duplication is tried again in {} s", retry_wait(method_falls - 1).as_secs()));
                }
                quick_fails = 0;
                backoff = 1;
                // The long waits are for a start that keeps failing with nothing else to try.
                if tried != (enc.clone(), sw, method.clone()) {
                    start_fails = 0;
                    slow = 0;
                }
                if (&enc, sw) != (&tried.0, tried.1) {
                    *STEP.lock().unwrap() = Some((wanted.clone(), enc.clone(), sw));
                }
            }
        }
        let wait_until = Instant::now() + Duration::from_secs(if slow > 0 { slow } else { backoff });
        while Instant::now() < wait_until {
            if !pipe.alive() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        backoff = (backoff * 2).min(8);
    }
}

// Windows can hand a capture a picture that is black from its first frame and stays black: only
// the mouse pointer is drawn on it. Seen with Graphics Capture of a monitor started two seconds
// after sign-in; every clip of the next hours was black until Glint was started again. ffmpeg
// reports nothing and the frames keep coming, so nothing above notices. `watch_black` looks at the
// newest picture and starts such a capture again. One that has shown a picture is left alone: a
// loading screen or a dark scene is black too.

const BLACK_W: usize = 64;
const BLACK_H: usize = 36;
const BLACK_BYTES: usize = 8 << 20;
const BLACK_IDLE: Duration = Duration::from_secs(5);

/// `gray` (BLACK_W x BLACK_H, one byte per cell) shows nothing but black. A mouse pointer lights
/// a few cells, so a few are allowed; black is 16 in video levels, hence the threshold.
fn frame_black(gray: &[u8]) -> bool {
    gray.len() == BLACK_W * BLACK_H && gray.iter().filter(|v| **v > 24).count() <= 12
}

fn black_wait(restarts: u32) -> u64 {
    match restarts {
        0 => 10,
        1 => 30,
        2 => 120,
        _ => 600,
    }
}

fn picture_black(ffmpeg: &Path, ts: &[u8]) -> Option<bool> {
    #[cfg(not(windows))]
    use crate::plat::CommandExt;
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    let vf = format!("scale={BLACK_W}:{BLACK_H}:flags=area,format=gray");
    let args = ["-hide_banner", "-loglevel", "quiet", "-probesize", "1M", "-f", "mpegts", "-i", "pipe:0", "-an", "-frames:v", "1", "-vf", &vf, "-f", "rawvideo", "pipe:1"];
    let mut cmd = util::hidden_cmd(ffmpeg);
    cmd.creation_flags(util::CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    let mut child = cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    // ffmpeg stops reading once it has its picture: a refused write is expected, not a failure.
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(ts);
    }
    let out = child.wait_with_output().ok()?;
    (out.stdout.len() == BLACK_W * BLACK_H).then(|| frame_black(&out.stdout))
}

fn watch_exclusive(pipe: Arc<Pipe>) {
    let mon = pipe.cfg.monitor;
    let mut state = crate::exclusive::Exclusive::default();
    while pipe.alive() {
        thread::sleep(Duration::from_secs(1));
        if pipe.is_parked() || pipe.status.lock().unwrap().pid == 0 {
            continue;
        }
        let has_screen = crate::win::d3d_fullscreen() && crate::win::windows().iter().any(|w| w.foreground && w.fullscreen && w.monitor == mon);
        let frames = pipe.ring.lock().unwrap().frames;
        let on = state.look(Instant::now(), has_screen, frames);
        if pipe.exclusive.swap(on, Ordering::SeqCst) != on {
            util::log(&format!("capture {mon}: {}", if on { "a game has the screen to itself and Graphics Capture gets no picture of it; going on with Desktop Duplication in the same buffer" } else { "the game gave the screen back; going on with Graphics Capture in the same buffer" }));
            if let Some(c) = pipe.child.lock().unwrap().as_mut() {
                let _ = c.kill();
            }
        }
    }
}

fn watch_black(pipe: Arc<Pipe>, ffmpeg: PathBuf) {
    let mon = pipe.cfg.monitor;
    let mut pid = 0u32;
    let mut next = Instant::now();
    let mut black_since: Option<Instant> = None;
    let mut restarts = 0u32;
    let mut seen: Option<(f64, bool)> = None;
    let mut had_picture = false;
    let mut pid_since = Instant::now();
    let mut told_empty = false;
    while pipe.alive() {
        thread::park_timeout(if pid == 0 || had_picture { BLACK_IDLE } else { next.saturating_duration_since(Instant::now()).min(BLACK_IDLE) });
        let now_pid = pipe.status.lock().unwrap().pid;
        if now_pid == 0 || pipe.is_parked() || crate::session::ending() {
            pid = 0;
            black_since = None;
            continue;
        }
        if now_pid != pid {
            pid = now_pid;
            black_since = None;
            seen = None;
            had_picture = false;
            (pid_since, told_empty) = (Instant::now(), false);
            next = Instant::now() + Duration::from_secs(6);
        }
        if had_picture || Instant::now() < next {
            continue;
        }
        let newest = pipe.ring.lock().unwrap().newest_live();
        let Some((mut ts, gop)) = newest else {
            if !told_empty && pid_since.elapsed() > Duration::from_secs(10) {
                told_empty = true;
                let st = pipe.status.lock().unwrap().clone();
                util::log(&format!("capture {mon}: ffmpeg runs for 10 s and gave no picture ({}, {}){}", st.encoding, st.method, if st.error.is_empty() { String::new() } else { format!(": {}", st.error) }));
            }
            next = Instant::now() + Duration::from_secs(2);
            continue;
        };
        let arr = gop.arr;
        let black = match seen {
            Some((t, b)) if t == arr => Some(b),
            _ => {
                let mut data = Vec::with_capacity(gop.len());
                gop.write_to(&mut data).ok().and_then(|_| {
                    ts.extend_from_slice(&data[..data.len().min(BLACK_BYTES) / TS * TS]);
                    picture_black(&ffmpeg, &ts)
                })
            }
        };
        let Some(black) = black else {
            next = Instant::now() + Duration::from_secs(30);
            continue;
        };
        seen = Some((arr, black));
        if !black {
            if restarts > 0 {
                util::log(&format!("capture {mon}: the picture is back after {restarts} restart(s) for a black picture"));
            }
            restarts = 0;
            had_picture = true;
            continue;
        }
        next = Instant::now() + Duration::from_secs(3);
        let since = *black_since.get_or_insert_with(Instant::now);
        let wait = black_wait(restarts);
        if since.elapsed() < Duration::from_secs(wait) {
            continue;
        }
        restarts += 1;
        if restarts <= 4 {
            util::log(&format!(
                "capture {mon}: the picture has been black for {wait} s; starting the capture again (time {restarts}){}",
                if restarts == 4 { format!("; from now on every {} s while it stays black, without a line each time", black_wait(restarts)) } else { String::new() }
            ));
        }
        if let Some(c) = pipe.child.lock().unwrap().as_mut() {
            if c.id() == pid {
                let _ = c.kill();
            }
        }
        black_since = None;
    }
}

fn test_packet(start: bool, key: bool, pts: f64, fill: u8) -> [u8; TS] {
    let mut p = [fill; TS];
    p[0] = 0x47;
    p[1] = ((start as u8) << 6) | ((VIDEO_PID >> 8) as u8 & 0x1f);
    p[2] = VIDEO_PID as u8;
    if start {
        p[3] = 0x30; // adaptation field + payload
        p[4] = 1;
        p[5] = if key { 0x40 } else { 0 };
        p[6..10].copy_from_slice(&[0, 0, 1, 0xE0]);
        p[10] = 0;
        p[11] = 0;
        p[12] = 0x80;
        p[13] = 0x80; // PTS present
        p[14] = 5;
        let v = (pts * 90_000.0).round() as u64;
        p[15] = 0x21 | ((((v >> 30) & 7) as u8) << 1);
        p[16] = (v >> 22) as u8;
        p[17] = ((((v >> 15) & 0x7f) as u8) << 1) | 1;
        p[18] = (v >> 7) as u8;
        p[19] = (((v & 0x7f) as u8) << 1) | 1;
    } else {
        p[3] = 0x10;
    }
    p
}

fn test_gop(k: usize, more: usize) -> Vec<u8> {
    let mut v = test_packet(true, true, k as f64, k as u8).to_vec();
    for j in 0..more {
        v.extend_from_slice(&test_packet(false, false, 0.0, (k * 31 + j) as u8));
    }
    v
}

fn test_files(dir: &Path, tag: &str) -> usize {
    spill::drain(Duration::from_secs(2));
    let prefix = format!("glint-{}-{}-", std::process::id(), tag);
    std::fs::read_dir(dir).map(|d| d.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&prefix)).count()).unwrap_or(0)
}

pub fn self_test(report_path: &str) {
    let mut lines: Vec<String> = Vec::new();
    let mut failed = 0usize;
    let mut check = |name: &str, ok: bool, detail: String| {
        if !ok {
            failed += 1;
        }
        lines.push(format!("{} {name}{}", if ok { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!("  [{detail}]") }));
    };
    let root = util::data_dir().join("buffer-test");
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::create_dir_all(&root);
    const MORE: usize = 20;
    let glen = (MORE + 1) * TS;
    let bytes_of = |snap: &Snapshot| -> Vec<u8> {
        let mut out = Vec::new();
        for g in &snap.gops {
            let _ = g.write_to(&mut out);
        }
        out
    };
    let expect = |from: usize, to: usize| -> Vec<u8> { (from..=to).flat_map(|k| test_gop(k, MORE)).collect() };
    let feed = |ring: &mut VideoRing, from: usize, to: usize| {
        for k in from..=to {
            ring.feed(&test_gop(k, MORE), k as f64);
        }
    };
    let ring_with = |window: Option<f64>, dir: &Path, max_secs: f64| {
        let mut r = VideoRing::new("v");
        r.max_secs = max_secs;
        r.set_spill(window, dir.to_path_buf());
        r.seg_limit = (glen * 2 + 10) as u64;
        r.begin_epoch(0.0);
        r
    };

    {
        let mut pic = vec![16u8; BLACK_W * BLACK_H];
        check("black picture: all black is black", frame_black(&pic), String::new());
        pic[700..704].fill(200);
        check("black picture: a mouse pointer on black is still black", frame_black(&pic), String::new());
        pic[0..BLACK_W * 4].fill(60);
        check("black picture: a dark picture is not black", !frame_black(&pic), String::new());
        check("black picture: a picture of another size is not judged black", !frame_black(&pic[..100]), String::new());
        check("black picture: restarts become rare", black_wait(0) < black_wait(1) && black_wait(3) == black_wait(9), String::new());
    }
    check("fallback: tried again after 5 minutes, then less and less often", [0, 1, 2, 8, 9].map(|n| retry_wait(n).as_secs() / 60) == [5, 10, 20, 1280, 1280], String::new());
    if let Some(ffmpeg) = util::find_exe("", "ffmpeg") {
        let from = |source: &str| gives_picture(&ffmpeg, sv(&["-hide_banner", "-nostdin", "-filter_complex", &format!("{source},format=yuv420p"), "-c:v", "libx264"]));
        check("capture alone: a source with a picture gives one", from("color=c=black:s=320x240:r=30"), String::new());
        check("capture alone: ffmpeg ending well without a picture is none", !from("color=c=black:s=320x240:r=30,trim=end_frame=0"), String::new());
        check("capture alone: a source that cannot start gives none", !from("ddagrab=output_idx=99"), String::new());
        let started = Instant::now();
        check("capture alone: a screen that sends nothing is given up", !from("color=c=black:s=320x240:r=30,select=0") && started.elapsed() < Duration::from_secs(9), format!("{:.1} s", started.elapsed().as_secs_f64()));
    }
    check("mode ram keeps everything in RAM", spill::window("ram", 30.0, 605.0).is_none(), String::new());
    check("mode disk keeps nothing in RAM", spill::window("disk", 30.0, 605.0) == Some(0.0), String::new());
    check("mode mixed keeps the window in RAM", spill::window("mixed", 30.0, 605.0) == Some(30.0), String::new());
    check("mode mixed on a short buffer is RAM only", spill::window("mixed", 30.0, 35.0).is_none(), String::new());
    check("an unknown mode behaves as mixed", spill::window("", 30.0, 605.0) == Some(30.0), String::new());

    {
        let dir = root.join("mixed");
        let mut r = ring_with(Some(5.0), &dir, 60.0);
        feed(&mut r, 0, 19);
        check("mixed: GOPs older than the window are on disk", r.ram_start == 14 && r.gops.iter().take(14).all(|g| g.on_disk()), format!("ram_start {}", r.ram_start));
        check("mixed: GOPs inside the window are in RAM", r.gops.iter().skip(14).all(|g| !g.on_disk()) && r.gops.len() == 19, format!("{} closed", r.gops.len()));
        check("mixed: RAM and disk byte counts", r.bytes == 6 * glen && r.disk_bytes == 14 * glen, format!("ram {} disk {} gop {glen}", r.bytes, r.disk_bytes));
        check("mixed: files roll over (two GOPs each)", test_files(&dir, "v") == 7, format!("{} files", test_files(&dir, "v")));
        let snap = r.snapshot(17.0, 19.0).unwrap();
        check("mixed: a clip across disk and RAM is byte-exact", bytes_of(&snap) == expect(2, 19), format!("{} GOPs, {} bytes", snap.gops.len(), bytes_of(&snap).len()));
        check("mixed: the clip's length", (snap.duration - 17.0).abs() < 0.1, format!("{:.3}", snap.duration));
        let short = r.snapshot(3.0, 19.0).unwrap();
        check("mixed: a short clip never touches the disk", short.gops.iter().all(|g| !g.on_disk()) && bytes_of(&short) == expect(16, 19), format!("{} GOPs", short.gops.len()));

        r.max_secs = 5.0;
        feed(&mut r, 20, 60);
        let live: usize = r.gops.iter().filter(|g| g.on_disk()).map(|g| g.len()).sum();
        let live_ram: usize = r.gops.iter().filter(|g| !g.on_disk()).map(|g| g.len()).sum::<usize>() + r.cur.as_ref().map_or(0, |c| c.data.len());
        check("eviction: byte counts follow the GOPs", r.disk_bytes == live && r.bytes == live_ram, format!("disk {} / {live}, ram {} / {live_ram}", r.disk_bytes, r.bytes));
        check("eviction: old GOPs are gone", r.gops.front().map_or(false, |g| g.arr >= 50.0), format!("oldest {:?}", r.gops.front().map(|g| g.arr)));
        check("eviction: a snapshot taken earlier still reads its data", bytes_of(&snap) == expect(2, 19), String::new());
        let held = test_files(&dir, "v");
        drop(snap);
        drop(short);
        let after = test_files(&dir, "v");
        check("eviction: files are deleted once nothing points into them", after < held && after <= r.gops.iter().filter(|g| g.on_disk()).count() / 2 + 2, format!("{held} -> {after} files"));
        r.clear();
        check("clear: no buffer file is left", test_files(&dir, "v") == 0 && r.bytes == 0 && r.disk_bytes == 0, format!("{} files", test_files(&dir, "v")));
    }

    {
        let dir = root.join("disk");
        let mut r = ring_with(Some(0.0), &dir, 60.0);
        feed(&mut r, 0, 19);
        check("disk: every closed GOP is on disk", r.ram_start == r.gops.len() && r.gops.iter().all(|g| g.on_disk()), format!("{} of {}", r.ram_start, r.gops.len()));
        check("disk: only the open GOP is in RAM", r.bytes == glen && r.disk_bytes == 19 * glen, format!("ram {} disk {}", r.bytes, r.disk_bytes));
        let snap = r.snapshot(10.0, 19.0).unwrap();
        check("disk: a clip is byte-exact", bytes_of(&snap) == expect(9, 19), String::new());
    }

    {
        let dir = root.join("writer");
        let ring = Arc::new(Mutex::new(ring_with(Some(0.0), &dir, 60.0)));
        let (bell, rx) = mpsc::sync_channel(1);
        let r2 = ring.clone();
        let writer = thread::spawn(move || spill_writer(&r2, || true, rx));
        let mut rung = true;
        for k in 0..=19 {
            let due = {
                let mut r = ring.lock().unwrap();
                r.feed_ram(&test_gop(k, MORE), k as f64);
                r.spill_backlog(k as f64)
            };
            rung &= ring_spill_bell(&bell, due);
        }
        drop(bell);
        let ended = writer.join().is_ok();
        let r = ring.lock().unwrap();
        check("writer thread: it ends with its capture", rung && ended, String::new());
        check("writer thread: every closed GOP is on disk", r.ram_start == r.gops.len() && r.gops.iter().all(|g| g.on_disk()), format!("{} of {}", r.ram_start, r.gops.len()));
        check("writer thread: only the open GOP is in RAM", r.bytes == glen && r.disk_bytes == 19 * glen && r.spill_backlog(19.0) == 0, format!("ram {} disk {}", r.bytes, r.disk_bytes));
        let snap = r.snapshot(10.0, 19.0).unwrap();
        check("writer thread: a clip is byte-exact", bytes_of(&snap) == expect(9, 19), String::new());
    }

    {
        let dir = root.join("ram");
        let mut r = ring_with(None, &dir, 60.0);
        feed(&mut r, 0, 19);
        check("ram: nothing is written", test_files(&dir, "v") == 0 && r.disk_bytes == 0 && r.bytes == 20 * glen, format!("ram {}", r.bytes));
        let snap = r.snapshot(10.0, 19.0).unwrap();
        check("ram: a clip is byte-exact", bytes_of(&snap) == expect(9, 19), String::new());
    }

    {
        let blocker = root.join("blocker");
        let _ = std::fs::write(&blocker, b"x");
        let mut r = ring_with(Some(0.0), &blocker.join("sub"), 60.0);
        feed(&mut r, 0, 9);
        check("unwritable folder: the buffer stays in RAM", r.ram_start == 0 && r.disk_bytes == 0 && r.bytes == 10 * glen, format!("ram {}", r.bytes));
        check("unwritable folder: the reason is reported", !r.spill_error.is_empty(), r.spill_error.clone());
        let snap = r.snapshot(5.0, 9.0).unwrap();
        check("unwritable folder: a clip is still byte-exact", bytes_of(&snap) == expect(4, 9), String::new());
    }

    {
        let dir = root.join("two");
        check("spill tags differ per monitor", spill_tag(0) == "v0" && spill_tag(1) == "v1" && spill_tag(0) != spill_tag(1), format!("{} {}", spill_tag(0), spill_tag(1)));
        let mk = |tag: &str| {
            let mut r = VideoRing::new(tag);
            r.max_secs = 60.0;
            r.set_spill(Some(0.0), dir.clone());
            r.seg_limit = (glen * 2 + 10) as u64;
            r.begin_epoch(0.0);
            r
        };
        let (mut a, mut b) = (mk(&spill_tag(0)), mk(&spill_tag(1)));
        feed(&mut a, 0, 9);
        feed(&mut b, 100, 109);
        let (fa, fb) = (test_files(&dir, "v0"), test_files(&dir, "v1"));
        check("two monitors: each writes its own buffer files", fa == 5 && fb == 5, format!("v0 {fa}, v1 {fb}"));
        let (sa, sb) = (a.snapshot(5.0, 9.0).unwrap(), b.snapshot(5.0, 109.0).unwrap());
        check("two monitors: clips from each are byte-exact", bytes_of(&sa) == expect(4, 9) && bytes_of(&sb) == expect(104, 109), String::new());
        drop((sa, sb));
        a.clear();
        check("two monitors: clearing one leaves the other's files", test_files(&dir, "v0") == 0 && test_files(&dir, "v1") == fb && bytes_of(&b.snapshot(5.0, 109.0).unwrap()) == expect(104, 109), format!("v0 {}, v1 {}", test_files(&dir, "v0"), test_files(&dir, "v1")));
        drop(b);
        check("two monitors: dropping a buffer deletes its files", test_files(&dir, "v1") == 0, String::new());
    }

    {
        let cfg = |monitor: u32, max_secs: f64| CaptureCfg {
            ffmpeg: None,
            monitor,
            width: 1920,
            height: 1080,
            scaled: false,
            fps: 60,
            hz: 60,
            quality: "high".into(),
            bitrate: 0,
            encoder: "x264".into(),
            method: "dda".into(),
            cursor: true,
            desktop_audio: false,
            mic: false,
            max_secs,
            buffer: "ram".into(),
            buffer_ram_secs: 30.0,
            buffer_dir: root.join("rec"),
            window: 0,
            game: false,
            light: false,
        };
        {
            use crate::win::{source_among, MonitorSource};
            let handles = vec![(0x20041u64, "DISPLAY2".to_string()), (0x10001u64, "DISPLAY1".to_string())];
            let outputs = vec![(0u32, 0u32, "DISPLAY2".to_string()), (0, 1, "DISPLAY1".to_string()), (1, 0, "DISPLAY3".to_string())];
            let main = source_among("DISPLAY1", &handles, &outputs);
            check("monitor: found by its device name, whatever the order", main == MonitorSource { name: "DISPLAY1".into(), hmonitor: 0x10001, dxgi_output: Some(1), dxgi_adapter: Some(0), turned: 0 }, format!("{main:?}"));
            let filter = |method: &str, src: Option<&MonitorSource>| retarget(capture_args(&cfg(0, 35.0), "nvenc", method, false, true), 0, src).into_iter().find(|a| a.contains("gfxcapture=") || a.contains("ddagrab=")).unwrap_or_default();
            let (w, d) = (filter("wgc", Some(&main)), filter("dda", Some(&main)));
            check("monitor: Graphics Capture gets the handle, not a number", w.starts_with(&format!("gfxcapture=hmonitor={}:max_framerate=", 0x10001)) && !w.contains("monitor_idx"), w.clone());
            check("monitor: Desktop Duplication gets the monitor's own output", d.starts_with("ddagrab=output_idx=1:framerate="), d.clone());
            let far = source_among("DISPLAY3", &handles, &outputs);
            let far_args = retarget(capture_args(&cfg(2, 35.0), "nvenc", "dda", false, true), 2, Some(&far));
            let at = far_args.iter().position(|a| a == "-init_hw_device");
            check("monitor: one on a second graphics card is captured on that card", far.dxgi_adapter == Some(1) && far_args.iter().any(|a| a.starts_with("ddagrab=output_idx=0:")) && at.is_some_and(|i| far_args[i + 1] == "d3d11va=glintdda:1" && far_args[i + 2] == "-filter_hw_device" && far_args[i + 4] == "-filter_complex"), format!("{far_args:?}"));
            let alone = picture_test(retarget(capture_args(&cfg(2, 35.0), "x264", "dda", false, true), 2, Some(&far)));
            let head = far_args.iter().position(|a| a == "-filter_complex").unwrap_or(0);
            check("capture alone: the same source on the same card, one picture, no encoder", head > 0 && alone[..head] == far_args[..head] && capture_source(&alone) == capture_source(&far_args) && alone.ends_with(&sv(&["-frames:v", "1", "-f", "framecrc", "pipe:1"])) && !alone.iter().any(|a| a == "-c:v"), alone.join(" "));
            check("monitor: the first card's command names no card, as before", !retarget(capture_args(&cfg(0, 35.0), "nvenc", "dda", false, true), 0, Some(&main)).iter().any(|a| a == "-init_hw_device"), String::new());
            let gone = source_among("DISPLAY7", &handles, &outputs);
            check("monitor: an unknown monitor keeps its number", gone.hmonitor == 0 && gone.dxgi_output.is_none() && filter("wgc", Some(&gone)).starts_with("gfxcapture=monitor_idx=0:") && filter("dda", Some(&gone)).starts_with("ddagrab=output_idx=0:") && filter("wgc", None).starts_with("gfxcapture=monitor_idx=0:"), format!("{gone:?}"));
            let quiet = no_repeats(capture_args(&cfg(0, 35.0), "nvenc", "wgc", false, true));
            check("still screen: Graphics Capture is told not to repeat frames, once", quiet.iter().filter(|a| a.contains("gfxcapture=")).all(|a| a.matches(":dup_frames=0:max_framerate=").count() == 1) && no_repeats(quiet.clone()) == quiet, format!("{quiet:?}"));
            let at240 = |light: bool| capture_args(&CaptureCfg { hz: 240, light, ..cfg(0, 35.0) }, "nvenc", "wgc", false, true).into_iter().find(|a| a.contains("gfxcapture=")).unwrap_or_default();
            check("lighter capture: 240 Hz at 60 asks for 63, the default 126, both thinned to 60", at240(false).contains(":max_framerate=5040/40") && at240(true).contains(":max_framerate=5040/80") && at240(true).contains("t-1/60)+1/60"), format!("{} / {}", at240(false), at240(true)));
            check("lighter capture: never under the target", [(240, 60), (239, 60), (280, 60), (165, 60), (144, 60), (60, 60), (280, 120), (360, 144)].iter().all(|&(hz, f)| hz / crate::pace::divisor(hz, f, true) >= f && hz / crate::pace::divisor(hz, f, false) + f / 50 >= (2 * f).min(hz) && crate::pace::divisor(hz, f, true) >= crate::pace::divisor(hz, f, false)), String::new());
            check("still screen: Desktop Duplication's command is left alone", no_repeats(capture_args(&cfg(0, 35.0), "nvenc", "dda", false, true)) == capture_args(&cfg(0, 35.0), "nvenc", "dda", false, true), String::new());
            let rest = |v: Vec<String>| v.into_iter().filter(|a| !a.contains("gfxcapture=")).collect::<Vec<_>>();
            check("monitor: nothing else of the command changes", rest(retarget(capture_args(&cfg(0, 35.0), "nvenc", "wgc", false, true), 0, Some(&main))) == rest(capture_args(&cfg(0, 35.0), "nvenc", "wgc", false, true)), String::new());
            let real: Vec<_> = (0..crate::win::monitors().len() as u32).filter_map(crate::win::monitor_source).collect();
            let mut hs: Vec<u64> = real.iter().map(|s| s.hmonitor).collect();
            hs.sort_unstable();
            hs.dedup();
            check("monitor: every monitor of this PC has its own handle", !real.is_empty() && real.iter().all(|s| s.hmonitor != 0) && hs.len() == real.len(), format!("{real:?}"));
        }
        let rec = Recorder::new();
        let ids = |rec: &Recorder| rec.stats().captures.iter().map(|c| (c.monitor, c.id, c.primary)).collect::<Vec<_>>();
        rec.start(vec![cfg(0, 35.0), cfg(1, 65.0)]);
        let a = ids(&rec);
        check("recorder: one pipeline per monitor, the capture monitor first", rec.is_running() && a.len() == 2 && a[0].0 == 0 && a[0].2 && a[1].0 == 1 && !a[1].2, format!("{a:?}"));
        check("recorder: each pipeline has its own buffer length", rec.stats().captures.iter().map(|c| c.max_secs).collect::<Vec<_>>() == vec![35.0, 65.0], String::new());
        rec.start(vec![cfg(0, 35.0), cfg(1, 95.0)]);
        let b = ids(&rec);
        check("recorder: a change to one monitor restarts only that one", b.len() == 2 && b[0].1 == a[0].1 && b[1].1 != a[1].1, format!("{a:?} -> {b:?}"));
        rec.start(vec![cfg(0, 35.0)]);
        let c = ids(&rec);
        check("recorder: a monitor no longer wanted is stopped", c.len() == 1 && c[0].1 == a[0].1 && rec.current_cfgs() == vec![cfg(0, 35.0)], format!("{c:?}"));
        let snap_err = rec.snapshot(5.0, Some(1)).err().unwrap_or_default();
        check("recorder: a clip of a monitor that is not buffered is refused", snap_err.contains("not being buffered"), snap_err);
        rec.start(vec![cfg(1, 35.0), cfg(0, 35.0)]);
        let d = ids(&rec);
        check("recorder: changing the capture monitor reorders and keeps the unchanged one", d.len() == 2 && d[0].0 == 1 && d[0].2 && d[1].1 == a[0].1 && !d[1].2, format!("{d:?}"));
        let fast = |fps: u32| CaptureCfg { fps, hz: 144, ..cfg(0, 35.0) };
        rec.start(vec![cfg(1, 35.0), fast(144)]);
        let e = ids(&rec);
        check("recorder: another refresh rate keeps the buffer", e.len() == 2 && e[1].1 == d[1].1 && rec.current_cfgs() == vec![cfg(1, 35.0), fast(144)] && rec.stats().captures[1].status.fps == 144, format!("{d:?} -> {e:?}"));
        rec.start(vec![cfg(1, 35.0), fast(120)]);
        let f = ids(&rec);
        check("recorder: another frame rate setting starts a new capture, as before", f.len() == 2 && f[0].1 == e[0].1 && f[1].1 != e[1].1, format!("{e:?} -> {f:?}"));
        rec.stop();
        check("recorder: stop ends every pipeline", !rec.is_running() && rec.stats().captures.is_empty() && rec.current_cfgs().is_empty(), String::new());
    }

    {
        let dir = root.join("clean");
        let _ = std::fs::create_dir_all(&dir);
        let dead = dir.join("glint-4000000000-v-0.buf");
        let mine = dir.join(format!("glint-{}-v-999.buf", std::process::id()));
        let other = dir.join("notes.txt");
        for f in [&dead, &mine, &other] {
            let _ = std::fs::write(f, b"x");
        }
        spill::clean(&dir);
        check("clean: a dead Glint's file is removed", !dead.exists(), String::new());
        check("clean: a running Glint's file is kept", mine.exists(), String::new());
        check("clean: other files are not touched", other.exists(), String::new());
        check("free space can be read", spill::free_space(&dir.join("not").join("there")).is_some_and(|f| f > 0), String::new());
    }

    {
        const RATE: u32 = 1000;
        let sample = |i: u64| -> i16 { (i % 30_000) as i16 + 1 };
        let push = |ring: &mut AudioRing, from: u64, to: u64| {
            let mut i = from;
            while i < to {
                let pkt: Vec<i16> = (i..i + 10).flat_map(|f| [sample(f), -sample(f)]).collect();
                ring.push(&pkt, (i + 10) as f64 / RATE as f64);
                i += 10;
            }
        };
        let want = |from: u64, to: u64| -> Vec<i16> { (from..to).flat_map(|f| [sample(f), -sample(f)]).collect() };
        let ring = |window: Option<f64>, dir: &Path, cap: f64| {
            let mut r = AudioRing::new();
            r.set_spill(window, dir.to_path_buf(), "d");
            r.configure(RATE, cap);
            r
        };
        let dir = root.join("audio");

        let mut a = ring(Some(5.0), &dir, 100.0);
        push(&mut a, 0, 60_000);
        let (ram, disk) = a.bytes();
        check("audio mixed: old audio is on disk", disk == 50_000 * 4 && test_files(&dir, "d") == 5, format!("disk {disk}, {} files", test_files(&dir, "d")));
        check("audio mixed: RAM holds the window plus at most one piece", ram >= 5_000 * 4 && ram <= 20_000 * 4, format!("ram {ram}"));
        let got = a.slices(&[(3.0, 58.0)]).unwrap();
        check("audio mixed: a range across disk and RAM is exact", got.data == want(3_000, 58_000), format!("{} samples", got.data.len()));
        let got = a.slices(&[(12.5, 13.5), (39.0, 41.0), (57.0, 59.0)]).unwrap();
        let mut w = want(12_500, 13_500);
        w.extend(want(39_000, 41_000));
        w.extend(want(57_000, 59_000));
        check("audio mixed: several ranges are joined in order", got.data == w, String::new());
        let got = a.slices(&[(-2.0, 1.0), (59.0, 62.0)]).unwrap();
        let mut w = vec![0i16; 4_000];
        w.extend(want(0, 1_000));
        w.extend(want(59_000, 60_000));
        w.extend(vec![0i16; 4_000]);
        check("audio mixed: time outside the ring is silence", got.data == w, format!("{} samples", got.data.len()));

        let mut b = ring(None, &dir, 100.0);
        push(&mut b, 0, 60_000);
        check("audio: RAM-only and mixed rings read the same", b.slices(&[(0.5, 59.5)]).unwrap().data == a.slices(&[(0.5, 59.5)]).unwrap().data && b.bytes() == (60_000 * 4, 0), String::new());

        let room = |r: &AudioRing| format!("room for {} samples, limit {}", r.buf_capacity(), r.buf_limit());
        check("audio mixed: the ring takes no more room than it needs", a.buf_capacity() <= a.buf_limit(), room(&a));
        check("audio: a RAM-only ring that is not full yet takes no more room than it needs", b.buf_capacity() <= b.buf_limit(), room(&b));
        let mut f = ring(None, &dir, 30.0);
        push(&mut f, 0, 100_000);
        check("audio RAM: a full ring holds its capacity and reads exact", f.bytes() == (30_000 * 4, 0) && f.slices(&[(70.0, 100.0)]).unwrap().data == want(70_000, 100_000), format!("{:?}", f.bytes()));
        check("audio RAM: a full ring takes no more room than it needs", f.buf_capacity() <= f.buf_limit(), room(&f));
        push(&mut f, 120_000, 121_000);
        let mut w = want(95_000, 100_000);
        w.extend(vec![0i16; 40_000]);
        w.extend(want(120_000, 121_000));
        check("audio RAM gap: silence fills the gap, sound stays in place", f.bytes() == (30_000 * 4, 0) && f.slices(&[(95.0, 121.0)]).unwrap().data == w, format!("{:?}", f.bytes()));
        check("audio RAM gap: the gap took no extra room", f.buf_capacity() <= f.buf_limit(), room(&f));
        push(&mut f, 400_000, 401_000);
        check("audio RAM gap: longer than the ring", f.slices(&[(399.0, 401.0)]).unwrap().data == { let mut w = vec![0i16; 2_000]; w.extend(want(400_000, 401_000)); w }, String::new());
        check("audio RAM gap: a gap longer than the ring took no extra room", f.bytes() == (30_000 * 4, 0) && f.buf_capacity() <= f.buf_limit(), room(&f));
        f.configure(RATE, 10.0);
        check("audio RAM: a shorter buffer gives room back and keeps the newest audio", f.buf_capacity() <= f.buf_limit() && f.slices(&[(400.0, 401.0)]).unwrap().data == want(400_000, 401_000), room(&f));
        f.clear();
        check("audio: a cleared ring holds no memory", f.buf_capacity() == 0, room(&f));

        let mut c = ring(Some(0.0), &root.join("audio-cap"), 30.0);
        push(&mut c, 0, 100_000);
        let (ram, disk) = c.bytes();
        let held = (ram + disk) / 4;
        check("audio disk: the ring holds its capacity, at most one piece more", (30_000..=40_000).contains(&held), format!("{held} frames"));
        check("audio disk: RAM holds less than one piece", ram < 10_000 * 4, format!("ram {ram}"));
        check("audio disk: old files are deleted", test_files(&root.join("audio-cap"), "d") <= 4, format!("{} files", test_files(&root.join("audio-cap"), "d")));
        check("audio disk: the last 30 s are exact", c.slices(&[(70.0, 100.0)]).unwrap().data == want(70_000, 100_000), String::new());
        check("audio disk: audio that has left the ring is silence", c.slices(&[(10.0, 11.0)]).unwrap().data == vec![0i16; 2_000], String::new());

        // A 48 kHz sound card whose clock is `ppm` off, heard through a thread that `stall` holds up. Every packet
        // holds its own number, so where it lies in the ring shows how late it is: in ms, every 10 s.
        let late = |ppm: f64, secs: u64, stall: &dyn Fn(f64) -> f64| -> Vec<f64> {
            let mut r = AudioRing::new();
            r.configure(48_000, 5.0);
            let mut clock = crate::audio::PacketClock::new();
            let mut out = Vec::new();
            let heard = |k: f64| k / 100.0 / (1.0 + ppm / 1e6);
            for k in 1..=secs * 100 {
                let end = heard(k as f64);
                let now = stall(end).max(end);
                r.push(&[(k % 30_000) as i16 + 1; 960], clock.end(now, Some(now - end)));
                if k % 1000 == 0 {
                    let from = end - 0.3;
                    let pcm = r.slices(&[(from, from + 0.1)]).unwrap().data;
                    let edge = pcm.chunks_exact(2).zip(pcm.chunks_exact(2).skip(1)).position(|(a, b)| a[0] > 0 && b[0] > 0 && a[0] != b[0]);
                    out.push(edge.map_or(f64::INFINITY, |i| {
                        let back = (k % 30_000 + 30_001 - pcm[(i + 1) * 2] as u64) % 30_000;
                        (from - heard(k as f64 - back as f64 - 1.0)) * 1000.0 + (i + 1) as f64 / 48.0
                    }));
                }
            }
            out
        };
        let worst = |v: &[f64]| v.iter().fold(0f64, |m, x| m.max(x.abs()));
        let calm = late(0.0, 60, &|t| t);
        check("audio sync: a steady stream lies where it was heard", worst(&calm) < 1.0, format!("{calm:.1?}"));
        let held = late(0.0, 60, &|t| if (15.0..15.3).contains(&t) { 15.3 } else { t });
        check("audio sync: a 300 ms stall leaves the sound where it was heard", worst(&held) < 1.0, format!("{held:.1?}"));
        for ppm in [100.0, -100.0] {
            let v = late(ppm, 1500, &|t| t);
            check(&format!("audio sync: a sound card {ppm} ppm off stays within 25 ms for 25 minutes"), worst(&v) < 25.0, format!("worst {:.1} ms", worst(&v)));
        }
        let mut odd = crate::audio::PacketClock::new();
        check("audio sync: a driver whose stamps are 0.5 s off, or missing, changes nothing", [Some(0.5), Some(0.5), None, Some(900.0), Some(0.5)].iter().all(|w| odd.end(10.0, *w) == 10.0), String::new());

        let sdir = root.join("audio-silence");
        let mut s = ring(Some(0.0), &sdir, 100.0);
        for i in (0..60_000u64).step_by(10) {
            s.push(&[0i16; 20], (i + 10) as f64 / RATE as f64);
        }
        check("audio: silence is not written to disk", s.bytes().1 == 0 && test_files(&sdir, "d") == 0, format!("{:?}", s.bytes()));
        check("audio: silence reads back as silence", s.slices(&[(5.0, 55.0)]).unwrap().data == vec![0i16; 100_000], String::new());

        let gdir = root.join("audio-gap");
        let mut g = ring(Some(5.0), &gdir, 100.0);
        push(&mut g, 0, 2_000);
        push(&mut g, 52_000, 54_000);
        let got = g.slices(&[(1.0, 53.0)]).unwrap();
        let mut w = want(1_000, 2_000);
        w.extend(vec![0i16; 100_000]);
        w.extend(want(52_000, 53_000));
        check("audio gap: silence fills the gap, sound stays in place", got.data == w, format!("{} samples", got.data.len()));
        check("audio gap: the gap did not pile up in RAM", g.bytes().0 <= 20_000 * 4, format!("ram {}", g.bytes().0));
        check("audio gap: the ring took no more room than it needs", g.buf_capacity() <= g.buf_limit(), format!("room for {} samples, limit {}", g.buf_capacity(), g.buf_limit()));
        push(&mut g, 400_000, 401_000);
        check("audio gap: longer than the ring", g.slices(&[(399.0, 401.0)]).unwrap().data == { let mut w = vec![0i16; 2_000]; w.extend(want(400_000, 401_000)); w }, String::new());

        let mut u = ring(Some(0.0), &root.join("blocker").join("sub"), 100.0);
        push(&mut u, 0, 30_000);
        check("audio unwritable folder: stays in RAM and reads exact", u.bytes() == (30_000 * 4, 0) && u.slices(&[(0.0, 30.0)]).unwrap().data == want(0, 30_000), format!("{:?}", u.bytes()));

        let mut m = ring(None, &root.join("audio-switch"), 100.0);
        push(&mut m, 0, 50_000);
        m.set_spill(Some(5.0), root.join("audio-switch"), "d");
        check("audio: switching to disk moves the old audio out of RAM", m.bytes().0 <= 15_000 * 4 && m.bytes().1 > 0 && m.slices(&[(0.0, 50.0)]).unwrap().data == want(0, 50_000), format!("{:?}", m.bytes()));
        check("audio: switching to disk gives the room back", m.buf_capacity() <= m.buf_limit(), format!("room for {} samples, limit {}", m.buf_capacity(), m.buf_limit()));
        m.clear();
        check("audio: clear deletes the files", test_files(&root.join("audio-switch"), "d") == 0, String::new());
        check("audio: clear gives the memory back", m.buf_capacity() == 0, format!("room for {} samples", m.buf_capacity()));
    }

    {
        let mut r = VideoRing::new("v");
        r.max_secs = 60.0;
        r.begin_epoch(1000.0);
        for k in 0..40usize {
            let stream = PTS_WRAP - 20.5 + k as f64;
            let pts = if stream >= PTS_WRAP { stream - PTS_WRAP } else { stream };
            let mut gop = test_packet(true, true, pts, k as u8).to_vec();
            gop.extend_from_slice(&test_packet(false, false, 0.0, k as u8));
            r.feed(&gop, 1000.0 + k as f64);
        }
        match r.snapshot(10.0, 1039.0) {
            Ok(snap) => check("a capture that runs past 26.5 hours still clips the length asked for", snap.gops.len() == 11 && (snap.duration - 10.0).abs() < 0.1, format!("{} GOPs, {:.3} s", snap.gops.len(), snap.duration)),
            Err(e) => check("a capture that runs past 26.5 hours still clips the length asked for", false, e),
        }
    }

    {
        let mut r = VideoRing::new("v");
        r.max_secs = 60.0;
        r.begin_epoch(0.0);
        r.count_for(0x10);
        feed(&mut r, 0, 4);
        let a = r.frames_here();
        r.begin_epoch(5.0);
        r.count_for(0x10);
        let again = r.frames_here();
        r.begin_epoch(6.0);
        r.count_for(0x20);
        let b = r.frames_here();
        feed(&mut r, 6, 7);
        check("pictures are counted per window: a restart counts on, another window starts at 0", (a, again, b, r.frames_here(), r.frames) == (5, 5, 0, 2, 7), format!("{a} {again} {b} {} {}", r.frames_here(), r.frames));
    }

    {
        let feed = |r: &mut VideoRing, at: f64, pts: f64| {
            let mut gop = test_packet(true, true, pts, 1).to_vec();
            gop.extend_from_slice(&test_packet(false, false, 0.0, 1));
            r.feed(&gop, at);
        };
        let mut r = VideoRing::new("v");
        r.max_secs = 300.0;
        r.begin_epoch(1000.0);
        (0..30).for_each(|k| feed(&mut r, 1000.0 + k as f64, k as f64));
        r.end_epoch();
        let none_after = r.snapshot(30.0, 1090.0).map(|s| (s.gops.len(), s.lead));
        check("a clip after the capture ended has no lead", none_after == Ok((1, 0.0)), format!("{none_after:?}"));
        r.begin_epoch(1070.0);
        (0..20).for_each(|k| feed(&mut r, 1070.0 + k as f64, k as f64));
        match r.snapshot(30.0, 1090.0) {
            Ok(s) => check("a clip that begins while nothing was captured opens with the next capture", s.lead == 0.0 && s.gops.len() == 20 && (s.duration - 20.0).abs() < 0.1, format!("lead {:.3}, {} GOPs, {:.3} s", s.lead, s.gops.len(), s.duration)),
            Err(e) => check("a clip that begins while nothing was captured opens with the next capture", false, e),
        }
        feed(&mut r, 1130.0, 60.0);
        match r.snapshot(20.0, 1131.0) {
            Ok(s) => check("a clip that begins on a still picture keeps that picture, and says how old it is", s.gops.len() == 2 && (s.lead - 22.0).abs() < 0.1 && (s.duration - 20.0).abs() < 0.1, format!("lead {:.3}, {} GOPs, {:.3} s", s.lead, s.gops.len(), s.duration)),
            Err(e) => check("a clip that begins on a still picture keeps that picture, and says how old it is", false, e),
        }
    }

    {
        let arg = util::select_arg(Path::new(r"C:\Users\me\Videos\Glint\osu!\osu! 2026-11-13 07-09-18.mp4"));
        check("reveal: only the path is quoted", arg == r#"/select,"C:\Users\me\Videos\Glint\osu!\osu! 2026-11-13 07-09-18.mp4""#, arg.clone());
        let arg = util::select_arg(Path::new("C:/Clips/Risk of Rain 2/a, b.mp4"));
        check("reveal: forward slashes become backslashes", arg == r#"/select,"C:\Clips\Risk of Rain 2\a, b.mp4""#, arg.clone());
    }

    let _ = std::fs::remove_dir_all(&root);
    lines.push(format!("{} checks, {failed} failed", lines.len()));
    let _ = std::fs::write(report_path, lines.join("\n") + "\n");
}
