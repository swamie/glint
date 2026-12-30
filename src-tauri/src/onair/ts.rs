//! Reads the MPEG-TS that the picture's ffmpeg writes, and gives out whole H.264 pictures.

const PACKET: usize = 188;

/// One picture as the platforms take it: AVC with 4-byte lengths, times in milliseconds of the run.
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub pid: u16,
    pub pts: f64,
    pub dts: f64,
    pub key: bool,
    pub data: Vec<u8>,
    /// The stream's settings when they are new or have changed: what goes before the first picture.
    pub config: Option<Vec<u8>>,
}

struct Track {
    pid: u16,
    pes: Vec<u8>,
    sps: Vec<u8>,
    pps: Vec<u8>,
    config_sent: bool,
    seen: bool,
}

pub struct Reader {
    left: Vec<u8>,
    pmt: Option<u16>,
    /// Every video stream the program lists, H.264 or not.
    pub listed: Vec<u16>,
    begun: Vec<u16>,
    /// The first picture of any of them, in milliseconds of the run.
    pub from: f64,
    /// How many pictures of the first listed one have begun, H.264 or not.
    pub count: u64,
    tracks: Vec<Track>,
    last: i64,
}

impl Reader {
    /// `wanted`: the streams to take apart. The others only count towards `whole`. `now`: about when its first picture
    /// is, in milliseconds. A stamp in the bytes has no more than 26.5 hours.
    pub fn new(wanted: &[u16], now: f64) -> Reader {
        let track = |pid: &u16| Track { pid: *pid, pes: Vec::new(), sps: Vec::new(), pps: Vec::new(), config_sent: false, seen: false };
        Reader { left: Vec::new(), pmt: None, listed: Vec::new(), begun: Vec::new(), from: f64::INFINITY, count: 0, tracks: wanted.iter().map(track).collect(), last: (now * 90.0) as i64 }
    }

    /// Every stream of it has begun, each with a whole picture: from here on it can replace another.
    pub fn whole(&self) -> bool {
        !self.listed.is_empty() && self.listed.iter().all(|p| self.begun.contains(p)) && self.tracks.iter().all(|t| t.seen || !self.listed.contains(&t.pid))
    }

    pub fn push(&mut self, bytes: &[u8]) -> Vec<Picture> {
        self.left.extend_from_slice(bytes);
        let mut out = Vec::new();
        let mut at = 0;
        while self.left.len() - at >= PACKET {
            if self.left[at] != 0x47 {
                at += 1;
                continue;
            }
            let packet: [u8; PACKET] = self.left[at..at + PACKET].try_into().unwrap();
            self.packet(&packet, &mut out);
            at += PACKET;
        }
        self.left.drain(..at);
        out
    }

    fn packet(&mut self, p: &[u8; PACKET], out: &mut Vec<Picture>) {
        let start = p[1] & 0x40 != 0;
        let pid = u16::from_be_bytes([p[1] & 0x1F, p[2]]);
        let mut body = 4;
        if p[3] & 0x20 != 0 {
            body += 1 + p[4] as usize;
        }
        if p[3] & 0x10 == 0 || body >= PACKET {
            return;
        }
        let body = &p[body..];
        if pid == 0 && start {
            self.pmt = section(body).and_then(|s| s.get(8..12).map(|e| u16::from_be_bytes([e[2] & 0x1F, e[3]])));
        } else if Some(pid) == self.pmt && start {
            if let Some(listed) = section(body).and_then(video_pids) {
                self.listed = listed;
            }
        } else if self.listed.contains(&pid) {
            self.count += (start && self.listed[0] == pid) as u64;
            if start && !self.begun.contains(&pid) {
                self.begun.push(pid);
                if let Some((_, dts)) = self.times(body) {
                    self.from = self.from.min(dts as f64 / 90.0);
                }
            }
            let Some(i) = self.tracks.iter().position(|t| t.pid == pid) else { return };
            if start {
                let pes = std::mem::replace(&mut self.tracks[i].pes, body.to_vec());
                out.extend(self.picture(i, &pes));
            } else if !self.tracks[i].pes.is_empty() {
                self.tracks[i].pes.extend_from_slice(body);
            }
        }
    }

    fn picture(&mut self, i: usize, pes: &[u8]) -> Option<Picture> {
        let (pts, dts) = self.times(pes)?;
        self.last = dts;
        let t = &mut self.tracks[i];
        let (mut data, mut key) = (Vec::with_capacity(pes.len()), false);
        let (mut sps, mut pps) = (Vec::new(), Vec::new());
        for nal in nals(pes.get(9 + pes[8] as usize..)?) {
            match nal[0] & 0x1F {
                7 => sps = nal.to_vec(),
                8 if pps.is_empty() => pps = nal.to_vec(),
                8 | 9 => {}
                kind => {
                    key |= kind == 5;
                    data.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                    data.extend_from_slice(nal);
                }
            }
        }
        if !sps.is_empty() && !pps.is_empty() && (sps != t.sps || pps != t.pps) {
            (t.sps, t.pps, t.config_sent) = (sps, pps, false);
        }
        if data.is_empty() || t.sps.len() < 4 {
            return None;
        }
        t.seen = true;
        let config = (key && !t.config_sent).then(|| avc_config(&t.sps, &t.pps));
        t.config_sent |= config.is_some();
        Some(Picture { pid: t.pid, pts: pts as f64 / 90.0, dts: dts as f64 / 90.0, key, data, config })
    }

    fn times(&self, pes: &[u8]) -> Option<(i64, i64)> {
        if pes.len() < 14 || pes[..3] != [0, 0, 1] || pes[7] & 0x80 == 0 {
            return None;
        }
        let pts = self.unwrap(stamp(&pes[9..14]));
        let dts = if pes[7] & 0x40 != 0 && pes.len() >= 19 { self.unwrap(stamp(&pes[14..19])) } else { pts };
        Some((pts, dts))
    }

    /// A stamp has 33 bits and starts again after 26.5 hours.
    fn unwrap(&self, raw: i64) -> i64 {
        const ROUND: i64 = 1 << 33;
        raw + ((self.last - raw) as f64 / ROUND as f64).round() as i64 * ROUND
    }
}

fn stamp(b: &[u8]) -> i64 {
    (((b[0] >> 1) & 7) as i64) << 30 | (b[1] as i64) << 22 | ((b[2] >> 1) as i64) << 15 | (b[3] as i64) << 7 | (b[4] >> 1) as i64
}

fn section(body: &[u8]) -> Option<&[u8]> {
    let s = body.get(1 + *body.first()? as usize..)?;
    let len = u16::from_be_bytes([s.get(1)? & 0x0F, *s.get(2)?]) as usize;
    s.get(..(3 + len).checked_sub(4)?)
}

fn video_pids(s: &[u8]) -> Option<Vec<u16>> {
    let info = u16::from_be_bytes([s.get(10)? & 0x0F, *s.get(11)?]) as usize;
    let (mut at, mut out) = (12 + info, Vec::new());
    while let Some(e) = s.get(at..at + 5) {
        if matches!(e[0], 0x1B | 0x24 | 0x02 | 0x06) {
            out.push(u16::from_be_bytes([e[1] & 0x1F, e[2]]));
        }
        at += 5 + u16::from_be_bytes([e[3] & 0x0F, e[4]]) as usize;
    }
    Some(out)
}

fn nals(b: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= b.len() {
        // Most bytes are not zero: look at the third one first.
        if b[i + 2] > 1 {
            i += 3;
        } else if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let ends = starts.iter().skip(1).map(|s| s - 3).chain([b.len()]);
    let cut = |(from, to): (usize, usize)| {
        let n = &b[from..to];
        &n[..n.iter().rposition(|v| *v != 0).map_or(0, |p| p + 1)]
    };
    starts.iter().copied().zip(ends).map(cut).filter(|n| !n.is_empty()).collect()
}

fn avc_config(sps: &[u8], pps: &[u8]) -> Vec<u8> {
    let mut c = vec![1, sps[1], sps[2], sps[3], 0xFF, 0xE1];
    for (i, set) in [sps, pps].into_iter().enumerate() {
        if i == 1 {
            c.push(1);
        }
        c.extend_from_slice(&(set.len() as u16).to_be_bytes());
        c.extend_from_slice(set);
    }
    c
}

/// Cuts ADTS sound into its frames, without their headers.
#[derive(Default)]
pub struct Adts {
    left: Vec<u8>,
}

impl Adts {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.left.extend_from_slice(bytes);
        let (mut at, mut out) = (0, Vec::new());
        while self.left.len() >= at + 7 {
            let h = &self.left[at..at + 7];
            if h[0] != 0xFF || h[1] & 0xF0 != 0xF0 {
                at += 1;
                continue;
            }
            let len = ((h[3] & 3) as usize) << 11 | (h[4] as usize) << 3 | (h[5] >> 5) as usize;
            let head = if h[1] & 1 == 1 { 7 } else { 9 };
            if len <= head {
                at += 1;
                continue;
            }
            if self.left.len() < at + len {
                break;
            }
            out.push(self.left[at + head..at + len].to_vec());
            at += len;
        }
        self.left.drain(..at);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nals_are_cut_at_both_kinds_of_start_code() {
        assert_eq!(nals(&[0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 0, 0, 0, 1, 0x65, 3, 0, 9]), [&[0x67, 1][..], &[0x68, 2], &[0x65, 3, 0, 9]]);
        assert!(nals(&[1, 2, 3]).is_empty());
    }

    #[test]
    fn stamps_go_on_after_they_start_again() {
        let r = |now: f64| Reader::new(&[256], now);
        assert_eq!(r(95_443_800.0).unwrap(900) - (1 << 33), 900);
        assert_eq!(r(0.0).unwrap((1 << 33) - 90), -90);
        assert_eq!(r(200.0).unwrap(90_000), 90_000);
        assert_eq!(r(200_000_000.0).unwrap(90_000), 90_000 + (2 << 33));
    }

    #[test]
    fn sound_frames_lose_their_headers() {
        let frame = |n: u8| {
            let len = 7 + 3;
            vec![0xFF, 0xF1, 0x4C, 0x80, (len >> 3) as u8, ((len & 7) << 5) as u8 | 0x1F, 0xFC, n, n, n]
        };
        let all = [frame(1), frame(2)].concat();
        let mut a = Adts::default();
        let mut got = a.push(&all[..12]);
        got.extend(a.push(&all[12..]));
        assert_eq!(got, [[1, 1, 1], [2, 2, 2]]);
    }
}
