//! The arithmetic on sound: to 48 kHz, a little longer or shorter, never above full scale, and both sides from one.
//! Everywhere: stereo, left and right in turn.

/// 48 kHz, which everything Glint keeps and mixes is in.
pub const RATE: u32 = 48_000;

/// A time on the border of two samples: sound read from one such time to another has as many as the time between.
pub fn whole(t: f64) -> f64 {
    (t * RATE as f64).round() / RATE as f64
}

/// Zero crossings on each side of the filter. swresample, which OBS uses, has 16 and a softer edge.
const HALF: usize = 32;
/// Kaiser window: what is folded back lies 90 dB lower.
const BETA: f64 = 9.0;
/// Where the filter is at half, of the lower of the two Nyquist frequencies.
const EDGE: f64 = 0.94;

/// One sample rate to another, piece by piece without a seam: a windowed sinc with one row of factors for each
/// place an output sample can have between two input samples.
pub struct Resampler {
    from: u32,
    /// `up` output samples last as long as `down` input samples.
    up: usize,
    down: usize,
    /// Samples (of one side) that one output sample is made of.
    taps: usize,
    /// `up` rows of `taps` factors, each twice: for the left and the right sample.
    rows: Vec<f32>,
    held: Vec<f32>,
    /// The next output sample begins at frame `at` of `held`, and `row` / `up` further.
    at: usize,
    row: usize,
}

impl Resampler {
    /// `None` when there is nothing to convert.
    pub fn new(from: u32, to: u32) -> Option<Resampler> {
        if from == to || from == 0 || to == 0 {
            return None;
        }
        let common = gcd(from, to);
        let (up, down) = ((to / common) as usize, (from / common) as usize);
        let edge = EDGE * (to as f64 / from as f64).min(1.0);
        let half = (HALF as f64 / edge * EDGE).ceil() as usize;
        let taps = 2 * half;
        let mut rows = Vec::with_capacity(up * taps * 2);
        for row in 0..up {
            let place = row as f64 / up as f64;
            let factors: Vec<f64> = (0..taps).map(|k| k as f64 - (half - 1) as f64 - place).map(|x| sinc(x * edge) * kaiser(x / half as f64)).collect();
            let sum: f64 = factors.iter().sum();
            rows.extend(factors.iter().flat_map(|f| [(f / sum) as f32; 2]));
        }
        Some(Resampler { from, up, down, taps, rows, held: vec![0.0; (half - 1) * 2], at: 0, row: 0 })
    }

    /// How long ago the last sample that came out was heard, when the last one that went in was heard now.
    pub fn lag(&self) -> f64 {
        ((self.held.len() / 2 - self.at) as f64 - self.row as f64 / self.up as f64 - (self.taps / 2 - 1) as f64) / self.from as f64
    }

    /// Adds what `stereo` gives to `out`.
    pub fn run(&mut self, stereo: &[f32], out: &mut Vec<f32>) {
        self.held.extend_from_slice(stereo);
        while self.at + self.taps <= self.held.len() / 2 {
            let factors = &self.rows[self.row * self.taps * 2..][..self.taps * 2];
            let sound = &self.held[self.at * 2..][..self.taps * 2];
            let mut sum = [0f32; 8];
            for (f, s) in factors.chunks_exact(8).zip(sound.chunks_exact(8)) {
                for i in 0..8 {
                    sum[i] += f[i] * s[i];
                }
            }
            for i in self.taps * 2 / 8 * 8..self.taps * 2 {
                sum[i % 2] += factors[i] * sound[i];
            }
            out.push(sum[0] + sum[2] + sum[4] + sum[6]);
            out.push(sum[1] + sum[3] + sum[5] + sum[7]);
            self.row += self.down;
            self.at += self.row / self.up;
            self.row %= self.up;
        }
        let gone = self.at.min(self.held.len() / 2);
        self.held.copy_within(gone * 2.., 0);
        self.held.truncate(self.held.len() - gone * 2);
        self.at -= gone;
    }
}

fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 { a } else { gcd(b, a % b) }
}

fn sinc(x: f64) -> f64 {
    let x = x * std::f64::consts::PI;
    if x.abs() < 1e-9 { 1.0 } else { x.sin() / x }
}

fn kaiser(x: f64) -> f64 {
    let bessel = |x: f64| (1..40).fold((1.0, 1.0), |(sum, term), k| {
        let term = term * (x / 2.0 / k as f64).powi(2);
        (sum + term, term)
    }).0;
    if x.abs() >= 1.0 { 0.0 } else { bessel(BETA * (1.0 - x * x).sqrt()) / bessel(BETA) }
}

/// The same sound in `frames` frames instead of its own number: from its first frame to its last, on a curve through
/// four neighbours. For a few frames more or less.
pub fn longer(stereo: &[i16], frames: usize) -> impl Iterator<Item = i16> + '_ {
    let last = (stereo.len() / 2).saturating_sub(1);
    let step = last as f64 / frames.saturating_sub(1).max(1) as f64;
    (0..frames * 2).map(move |i| {
        let place = (i / 2) as f64 * step;
        let at = (place as usize).min(last);
        let x = (place - at as f64) as f32;
        let s = |k: usize| stereo[k.min(last) * 2 + i % 2] as f32;
        let (a, b, c, d) = (if at == 0 { 2.0 * s(0) - s(1) } else { s(at - 1) }, s(at), s(at + 1), if at + 2 > last { 2.0 * s(last) - s(last.saturating_sub(1)) } else { s(at + 2) });
        let v = b + 0.5 * x * (c - a + x * (2.0 * a - 5.0 * b + 4.0 * c - d + x * (3.0 * (b - c) + d - a)));
        v.round().clamp(-32768.0, 32767.0) as i16
    })
}

/// Keeps a sum of sounds below full scale without cutting its waves off. What stays below it is not touched.
pub struct Limiter {
    full: f32,
    gain: f32,
}

impl Limiter {
    /// `full`: the loudest a sample may be.
    pub fn new(full: f32) -> Limiter {
        Limiter { full, gain: 1.0 }
    }

    pub fn run(&mut self, stereo: &mut [f32]) {
        if self.gain == 1.0 && stereo.iter().all(|v| v.abs() <= self.full) {
            return;
        }
        for f in stereo.chunks_exact_mut(2) {
            let loud = f[0].abs().max(f[1].abs());
            // 60 ms back up, as the mixer's own limiter.
            self.gain = 1.0 + (self.gain - 1.0) * 0.999_652_8;
            if loud * self.gain > self.full {
                self.gain = self.full / loud;
            } else if self.gain > 0.9999 {
                self.gain = 1.0;
            }
            f[0] *= self.gain;
            f[1] *= self.gain;
        }
    }
}

/// Both sides of a microphone as one, as loud as the louder of them: many interfaces have the voice on one side only,
/// and half of it would be lost in a plain average.
pub struct Mono {
    loud: [f32; 2],
    gain: f32,
}

impl Mono {
    pub fn new() -> Mono {
        Mono { loud: [0.0; 2], gain: 0.5 }
    }

    pub fn one(&mut self, left: f32, right: f32) -> f32 {
        for (loud, v) in self.loud.iter_mut().zip([left, right]) {
            // Falls to a third in a second.
            *loud = v.abs().max(*loud * 0.999_977);
        }
        let [l, r] = self.loud;
        if l + r > 0.0 {
            let want = l.max(r) / (l + r);
            self.gain = want + (self.gain - want) * 0.996;
        }
        (left + right) * self.gain
    }

    pub fn run(&mut self, stereo: &mut [f32]) {
        for f in stereo.chunks_exact_mut(2) {
            f.fill(self.one(f[0], f[1]));
        }
    }
}

/// How many frames a block of `frames` is made into for a queue that `waiting` seconds wait in, so that it neither
/// grows for hours nor runs empty: whoever empties it has a clock of its own.
pub fn paced(frames: usize, waiting: f64) -> usize {
    let step = (frames / 240).max(1);
    match waiting {
        w if w > 0.08 => frames.saturating_sub(step).max(1),
        w if w < 0.015 => frames + step,
        _ => frames,
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn tone(freq: f64, rate: u32, level: f64) -> impl Fn(usize) -> f64 {
        move |i| level * (i as f64 * freq / rate as f64 * std::f64::consts::TAU).sin()
    }

    /// How loud `freq` is in `sound` (one side, at 48 kHz), and how far below it everything else is, in dB.
    pub fn heard(sound: &[f64], freq: f64) -> (f64, f64) {
        let turn = |i: usize| (i as f64 * freq / RATE as f64 * std::f64::consts::TAU).sin_cos();
        let (mut ss, mut sc, mut cc, mut vs, mut vc) = (0.0, 0.0, 0.0, 0.0, 0.0);
        for (i, v) in sound.iter().enumerate() {
            let (s, c) = turn(i);
            (ss, sc, cc, vs, vc) = (ss + s * s, sc + s * c, cc + c * c, vs + v * s, vc + v * c);
        }
        let det = ss * cc - sc * sc;
        let (a, b) = ((vs * cc - vc * sc) / det, (vc * ss - vs * sc) / det);
        let rest: f64 = sound.iter().enumerate().map(|(i, v)| (v - a * turn(i).0 - b * turn(i).1).powi(2)).sum::<f64>() / sound.len() as f64;
        let level = (a * a + b * b).sqrt();
        (level, 20.0 * (level / 2f64.sqrt() / rest.sqrt().max(1e-12)).log10())
    }

    pub fn left(stereo: &[f32]) -> Vec<f64> {
        stereo.chunks_exact(2).map(|f| f[0] as f64).collect()
    }

    fn converted(from: u32, freq: f64, piece: usize) -> Vec<f64> {
        let (mut r, mut out, sound) = (Resampler::new(from, RATE).unwrap(), Vec::new(), tone(freq, from, 0.5));
        let all: Vec<f32> = (0..from as usize).flat_map(|i| [sound(i) as f32, 0.0]).collect();
        all.chunks(piece * 2).for_each(|p| r.run(p, &mut out));
        assert!(out.iter().skip(1).step_by(2).all(|v| *v == 0.0), "the sides stay apart");
        let lost = RATE as f64 - (out.len() / 2) as f64 - r.lag() * RATE as f64;
        assert!(lost.abs() < 0.01, "{from}: {lost} samples off after a second");
        left(&out)
    }

    #[test]
    fn every_rate_becomes_48_khz_without_other_tones() {
        for from in [8_000, 16_000, 22_050, 32_000, 44_100, 88_200, 96_000, 192_000] {
            for freq in [100.0, 1_000.0, 3_000.0, 6_000.0, 10_000.0, 15_000.0, 18_000.0].into_iter().filter(|f| *f < from as f64 * 0.41) {
                let out = converted(from, freq, 441);
                let (level, clean) = heard(&out[4_000..out.len() - 100], freq);
                assert!((20.0 * (level / 0.5).log10()).abs() < 0.1 && clean > 90.0, "{freq} Hz at {from}: level {level}, {clean:.0} dB clean");
            }
        }
        // What 48 kHz cannot hold is gone, not folded back.
        for (from, freq) in [(96_000, 30_000.0), (192_000, 70_000.0)] {
            assert!(converted(from, freq, 960)[4_000..].iter().all(|v| v.abs() < 5e-5), "{freq} Hz at {from}");
        }
    }

    #[test]
    fn the_size_of_the_pieces_changes_nothing() {
        let whole = converted(44_100, 440.0, 44_100);
        for piece in [1, 7, 441, 448, 1_000] {
            assert!(converted(44_100, 440.0, piece) == whole, "{piece}");
        }
        assert!(Resampler::new(48_000, RATE).is_none());
    }

    #[test]
    fn a_packet_made_longer_or_shorter_has_no_tick() {
        for (freq, most) in [(200.0, -80.0), (1_000.0, -80.0), (3_000.0, -58.0), (6_000.0, -36.0)] {
            let sound = tone(freq, RATE, 16_000.0);
            let all: Vec<i16> = (0..4_800).flat_map(|i| [sound(i).round() as i16; 2]).collect();
            for by in [-2i32, 2] {
                let packet = longer(&all[960..1_920], (480 + by) as usize).collect::<Vec<_>>();
                assert_eq!((packet[0], packet[packet.len() - 1]), (all[960], all[1_919]), "it begins and ends as before");
                let worst = (0..480 + by).map(|i| {
                    let place = 480.0 + i as f64 * 479.0 / (479 + by) as f64;
                    (packet[i as usize * 2] as f64 - 16_000.0 * (place * freq / RATE as f64 * std::f64::consts::TAU).sin()).abs()
                }).fold(0.0, f64::max);
                let db = 20.0 * (worst / 16_000.0).log10();
                assert!(db < most, "{freq} Hz, {by}: {db:.0} dB");
            }
        }
        assert_eq!(longer(&[5, 6], 2).collect::<Vec<_>>(), [5, 6, 5, 6]);
    }

    #[test]
    fn two_loud_sounds_stay_whole_and_one_is_not_touched() {
        let sound = |freq: f64, level: f64| tone(freq, RATE, level);
        let mut one: Vec<f32> = (0..9_600).flat_map(|i| [sound(100.0, 32_767.0)(i) as f32; 2]).collect();
        let before = one.clone();
        let mut limiter = Limiter::new(32_767.0);
        one.chunks_mut(1_920).for_each(|p| limiter.run(p));
        assert!(one == before);
        for freq in [60.0, 250.0, 1_000.0] {
            let sum: Vec<f32> = (0..96_000).flat_map(|i| [sound(freq, 2.0 * 0.8 * 32_768.0)(i) as f32; 2]).collect();
            let (mut held, mut limiter) = (sum.clone(), Limiter::new(32_767.0));
            held.chunks_mut(1_920).for_each(|p| limiter.run(p));
            assert!(held.iter().all(|v| v.abs() <= 32_767.5));
            let cut: Vec<f64> = left(&sum).iter().map(|v| v.clamp(-32_768.0, 32_767.0)).collect();
            let (was, is) = (heard(&cut[4_800..], freq).1, heard(&left(&held)[4_800..], freq).1);
            assert!(is > 28.0 && is > was + 10.0, "{freq} Hz: {is:.1} dB clean, cut off {was:.1}");
        }
        let mut quiet = vec![1_000.0f32; 96_000];
        limiter.run(&mut vec![60_000.0; 960]);
        quiet.chunks_mut(1_920).for_each(|p| limiter.run(p));
        assert!(quiet[0] < 600.0 && quiet[95_999] == 1_000.0, "back at its level after a loud moment");
    }

    #[test]
    fn a_queue_keeps_its_length_for_hours() {
        for ppm in [-200.0, 0.0, 200.0] {
            let (mut queue, mut played, mut most, mut dry) = (0.04, 0.0, 0f64, 0);
            for k in 1..4 * 3600 * 50 {
                queue += paced(960, queue) as f64 / RATE as f64;
                let to = (k as f64 * 0.02 * (1.0 + ppm / 1e6) / 0.01).floor() * 0.01;
                queue -= to - played;
                played = to;
                most = most.max(queue);
                dry += (queue < 0.0) as u32;
            }
            assert!(dry == 0 && most < 0.11, "{ppm} ppm: empty {dry} times, at most {most:.3} s");
        }
    }

    #[test]
    fn mono_is_as_loud_as_the_louder_side() {
        let voice = tone(300.0, RATE, 8_000.0);
        let run = |l: f64, r: f64| {
            let mut both: Vec<f32> = (0..48_000).flat_map(|i| [(voice(i) * l) as f32, (voice(i) * r) as f32]).collect();
            Mono::new().run(&mut both);
            assert!(both.chunks_exact(2).all(|f| f[0] == f[1]));
            heard(&left(&both)[9_600..], 300.0)
        };
        for (l, r) in [(1.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, 0.5)] {
            let (level, clean) = run(l, r);
            assert!((level / 8_000.0 - 1.0).abs() < 0.01 && clean > 60.0, "{l} {r}: {level} {clean:.0}");
        }
    }
}
