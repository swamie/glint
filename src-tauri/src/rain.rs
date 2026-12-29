//! Rainfall for the sound test: calm for whoever sits at the PC, and every program's own rain can be found
//! again in a recording by its pattern.
use std::f64::consts::TAU;

const LOOP: usize = 1 << 17;
const TIMES: usize = 6;
/// Two seconds at 8 kHz.
const PART: usize = 16_000;

struct Dice(u64);
impl Dice {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        let x = (self.0 >> 33) ^ (self.0 >> 47);
        (x & 0xff_ffff) as f64 / 0x80_0000 as f64 - 1.0
    }
}

/// Sixteen seconds of rain at 48 kHz, in a loop without a seam. `voice`: which program's.
pub fn fall(voice: u32) -> Vec<f32> {
    let n = LOOP * TIMES;
    let mut dice = Dice(voice as u64 * 7_919 + 17);
    let mut out = vec![0f64; n];
    // The steady hush: noise with its sharpness taken off. Two rounds, so that the filters close the loop.
    let hiss: Vec<f64> = (0..n).map(|_| dice.next()).collect();
    let (mut a, mut b, mut low) = (0.0, 0.0, 0.0);
    for i in 0..n * 2 {
        let x = hiss[i % n];
        a += (x - a) * 0.22;
        b += (a - b) * 0.30;
        low += (b - low) * 0.012;
        let t = (i % n) as f64 / n as f64;
        let swell = 0.85 + 0.15 * (TAU * (2.0 * t + voice as f64 * 0.37)).sin();
        if i >= n {
            out[i - n] = (b - low * 0.7) * swell;
        }
    }
    // Single drops, soft and short.
    for _ in 0..900 {
        let at = ((dice.next() + 1.0) * 0.5 * n as f64) as usize;
        let (size, pitch) = (0.10 + 0.10 * dice.next().abs(), 500.0 + 700.0 * dice.next().abs());
        for k in 0..1_900 {
            let s = k as f64 / 48_000.0;
            out[(at + k) % n] += size * (1.0 - (-s * 900.0).exp()) * (-s * 160.0).exp() * (TAU * pitch * s).sin();
        }
    }
    let rms = (out.iter().map(|v| v * v).sum::<f64>() / n as f64).sqrt();
    // About -46 dB each.
    out.iter().map(|v| (v / rms * 0.005) as f32).collect()
}

fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let half = len / 2;
        let turn: Vec<(f64, f64)> = (0..half).map(|k| (-TAU * k as f64 / len as f64).sin_cos()).collect();
        for start in (0..n).step_by(len) {
            for (k, (s, c)) in turn.iter().enumerate() {
                let (p, q) = (start + k, start + k + half);
                let (x, y) = (re[q] * c - im[q] * s, re[q] * s + im[q] * c);
                (re[q], im[q]) = (re[p] - x, im[p] - y);
                re[p] += x;
                im[p] += y;
            }
        }
        len <<= 1;
    }
}

/// One program's rain, ready to be looked for.
pub struct Rain {
    re: Vec<f64>,
    im: Vec<f64>,
}

/// How a rain was found in a track. `level`: in dB, 0 = as loud as it was played. `sure`: how far it stands out from
/// chance; whatever else plays, chance alone stays under 6.
#[derive(Clone, Copy, Debug)]
pub struct Found {
    pub level: f64,
    pub sure: f64,
    /// Where in its loop it was when the track began, in seconds.
    pub at: f64,
}
impl Found {
    pub fn there(&self) -> bool {
        self.sure > 9.0
    }
}

impl Rain {
    pub fn new(voice: u32) -> Rain {
        let full = fall(voice);
        // Down to 8 kHz through a windowed sinc.
        const REACH: i64 = 96;
        let taps: Vec<f64> = (-REACH..=REACH).map(|k| {
            let x = k as f64 / TIMES as f64;
            let sinc = if k == 0 { 1.0 } else { (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x) };
            sinc / TIMES as f64 * (0.5 + 0.5 * (std::f64::consts::PI * k as f64 / (REACH + 1) as f64).cos())
        }).collect();
        let n = full.len() as i64;
        let mut re: Vec<f64> = (0..LOOP as i64).map(|i| taps.iter().enumerate().map(|(k, t)| t * full[((i * TIMES as i64 + k as i64 - REACH).rem_euclid(n)) as usize] as f64).sum()).collect();
        let mut im = vec![0.0; LOOP];
        fft(&mut re, &mut im);
        Rain { re, im }
    }

    /// Looks for it in a whole track (sound at 8 kHz) at every place of its loop. Each pitch counts by how little
    /// else there is at it, so music or a voice over the rain hides it much less.
    pub fn find(&self, track: &[f64]) -> Found {
        let mut all = vec![0.0; LOOP];
        let mut full = 0.0;
        for (c, part) in track.chunks_exact(PART).enumerate() {
            if part.iter().map(|v| v * v).sum::<f64>() < 1e-9 * PART as f64 {
                continue;
            }
            let mut re = part.to_vec();
            re.resize(LOOP, 0.0);
            let mut im = vec![0.0; LOOP];
            fft(&mut re, &mut im);
            let mut sum = vec![0.0; LOOP + 1];
            for k in 0..LOOP {
                sum[k + 1] = sum[k] + re[k] * re[k] + im[k] * im[k];
            }
            const WIDE: usize = 48;
            let floor = sum[LOOP] / LOOP as f64 * 1e-6 + 1e-12;
            for k in 0..LOOP {
                let (a, b) = (k.saturating_sub(WIDE), (k + WIDE + 1).min(LOOP));
                let w = 1.0 / ((sum[b] - sum[a]) / (b - a) as f64 + floor);
                full += w * (self.re[k] * self.re[k] + self.im[k] * self.im[k]) * PART as f64 / LOOP as f64;
                let (x, y) = (self.re[k] * re[k] + self.im[k] * im[k], self.im[k] * re[k] - self.re[k] * im[k]);
                (re[k], im[k]) = (w * x, -w * y);
            }
            fft(&mut re, &mut im);
            for (at, v) in re.iter().enumerate() {
                all[(at + LOOP - c * PART % LOOP) % LOOP] += v;
            }
        }
        let Some((at, _)) = all.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)) else { return Found { level: -120.0, sure: 0.0, at: 0.0 } };
        let away = |i: usize| (i + LOOP - at) % LOOP > 40 && (at + LOOP - i) % LOOP > 40;
        let chance = (all.iter().enumerate().filter(|(i, _)| away(*i)).map(|(_, v)| v * v).sum::<f64>() / LOOP as f64).sqrt();
        // It rarely begins exactly on a sample: the top may lie between two of them.
        let between = |by: f64| (-12i64..=12).map(|k| {
            let x = std::f64::consts::PI * (k as f64 - by);
            all[(at as i64 + k).rem_euclid(LOOP as i64) as usize] * if x.abs() < 1e-9 { 1.0 } else { x.sin() / x }
        }).sum::<f64>();
        let (top, by) = (-4..=4).map(|k| (between(k as f64 / 8.0), k as f64 / 8.0)).fold((0.0, 0.0), |a, b| if b.0 > a.0 { b } else { a });
        Found { level: 20.0 * (top / full.max(1e-30)).max(1e-6).log10(), sure: if chance > 0.0 { top / chance } else { 0.0 }, at: (at as f64 + by) / 8_000.0 }
    }
}

/// Every rain in every track.
pub fn look(tracks: &[Vec<f64>], rains: &[Rain]) -> Vec<Vec<Found>> {
    std::thread::scope(|s| {
        let jobs: Vec<_> = tracks.iter().map(|t| s.spawn(move || rains.iter().map(|r| r.find(t)).collect::<Vec<_>>())).collect();
        jobs.into_iter().map(|j| j.join().unwrap_or_default()).collect()
    })
}
