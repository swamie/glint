//! How far a program's own sound is behind the same sound in Desktop. Windows hands it over some 40 to 55 ms later
//! and stamps it only then, so the sounds themselves have to be compared. It stays the same while a capture runs.
use crate::audio::Pcm;
use std::sync::Mutex;

/// Until it was measured.
const USUAL: f64 = 0.045;
static LAST: Mutex<f64> = Mutex::new(USUAL);

/// What the next capture is taken to have.
pub fn usual() -> f64 {
    *LAST.lock().unwrap_or_else(|e| e.into_inner())
}

const LOW: u32 = 8_000;
/// Searched: from this much ahead of Desktop to this much behind it, in steps of 1/8 ms.
const AHEAD: usize = 160;
const BEHIND: usize = 1_040;
const PIECE: usize = 4_000;
const PIECES: usize = 4;
/// So close to the best place (1.5 ms) is the same place.
const NEAR: usize = 12;

/// One channel at 8 kHz, with the low notes turned down: they look alike at every place.
fn low(p: &Pcm) -> Vec<f64> {
    let n = (p.rate / LOW).max(1) as usize;
    let mut last = 0.0;
    p.data
        .chunks_exact(n * 2)
        .map(|c| {
            let v = c.iter().map(|v| *v as f64).sum::<f64>() / (n * 2) as f64;
            v - 0.9 * std::mem::replace(&mut last, v)
        })
        .collect()
}

/// Seconds that `part` is behind `desk`, both of the same time. `None` when it cannot be told: silence, or a tone.
pub fn behind(desk: &Pcm, part: &Pcm) -> Option<f64> {
    if desk.rate != part.rate || desk.rate < LOW {
        return None;
    }
    let (d, p) = (low(desk), low(part));
    let energy = |v: &[f64]| v.iter().map(|x| x * x).sum::<f64>();
    let mut at: Vec<(f64, usize)> = (AHEAD..d.len().min(p.len()).saturating_sub(PIECE + BEHIND)).step_by(PIECE).map(|i| (energy(&p[i..i + PIECE]), i)).filter(|x| x.0 > 0.05 * PIECE as f64).collect();
    at.sort_by(|a, b| b.0.total_cmp(&a.0));
    at.truncate(PIECES);
    if at.is_empty() {
        return None;
    }
    let mut score = vec![0f64; AHEAD + BEHIND];
    for &(_, i) in &at {
        let want = &d[i..i + PIECE];
        let loud = energy(want);
        if loud <= 0.0 {
            continue;
        }
        for (k, s) in score.iter_mut().enumerate() {
            let have = &p[i + k - AHEAD..i + k - AHEAD + PIECE];
            *s += want.iter().zip(have).map(|(a, b)| a * b).sum::<f64>() / (loud * energy(have)).sqrt().max(1e-9) / at.len() as f64;
        }
    }
    let (best, top) = score.iter().copied().enumerate().max_by(|a, b| a.1.total_cmp(&b.1))?;
    let others: Vec<f64> = score.iter().enumerate().filter(|(k, _)| k.abs_diff(best) > NEAR).map(|(_, v)| *v).collect();
    let usual = (others.iter().map(|v| v * v).sum::<f64>() / others.len().max(1) as f64).sqrt();
    let second = others.iter().copied().fold(0.0, f64::max);
    let sure = (top > 0.05 && top > 5.0 * usual && top > 1.1 * second) || (top > 0.3 && top > 1.25 * second);
    sure.then(|| (best as f64 - AHEAD as f64) / LOW as f64)
}

/// The same, remembered for the captures to come.
pub fn measure(desk: &Pcm, part: &Pcm) -> Option<f64> {
    let d = behind(desk, part)?;
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = d.max(0.0);
    Some(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dice(u64);
    impl Dice {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) as f64 / (1u64 << 30) as f64 - 1.0
        }
    }
    const RATE: usize = 48_000;

    fn noise(seed: u64, secs: usize, amp: f64) -> Vec<f64> {
        let mut r = Dice(seed);
        let mut slow = 0.0;
        (0..secs * RATE).map(|_| { slow += 0.2 * (r.next() - slow); slow * amp * 3.0 }).collect()
    }

    /// Pulses at the pitch of a voice, in words.
    fn voice(secs: usize, amp: f64) -> Vec<f64> {
        let (mut r, mut phase, mut ring) = (Dice(5), 0.0, 0.0);
        (0..secs * RATE)
            .map(|i| {
                let t = i as f64 / RATE as f64;
                phase += (130.0 + 25.0 * (t * 2.1).sin() + 9.0 * (t * 7.3).sin()) / RATE as f64;
                if phase >= 1.0 { phase -= 1.0; ring = 1.0; }
                ring *= 0.985;
                let word = if (t * 2.5).fract() < 0.6 { 1.0 } else { 0.0 };
                (ring * (t * 1900.0).sin() + 0.05 * r.next()) * word * amp
            })
            .collect()
    }

    fn pcm(parts: &[&[f64]], late: usize) -> Pcm {
        let n = parts[0].len();
        let data = (0..n).flat_map(|i| {
            let v = if i < late { 0.0 } else { parts.iter().map(|p| p[i - late]).sum::<f64>() };
            [v as i16, v as i16]
        });
        Pcm { data: data.collect(), rate: RATE as u32 }
    }

    fn ms(x: Option<f64>) -> f64 {
        x.map_or(f64::NAN, |v| v * 1000.0)
    }

    #[test]
    fn it_finds_how_late_a_program_is() {
        let (game, chat) = (noise(1, 6, 3000.0), voice(6, 3000.0));
        let desk = pcm(&[&game, &chat], 0);
        for late in [0usize, 720, 1830, 2554, 4800] {
            for (name, part) in [("game", &game), ("chat", &chat)] {
                let got = ms(behind(&desk, &pcm(&[part], late)));
                assert!((got - late as f64 / 48.0).abs() < 0.3, "{name}, {late} frames: {got}");
            }
        }
    }

    #[test]
    fn a_quiet_program_beside_a_loud_one_is_found_and_a_very_soft_one() {
        let (game, chat) = (noise(1, 8, 6000.0), noise(9, 8, 900.0));
        let got = ms(behind(&pcm(&[&game, &chat], 0), &pcm(&[&chat], 2554)));
        assert!((got - 53.2).abs() < 0.3, "{got}");
        let soft = noise(3, 6, 20.0);
        let got = ms(behind(&pcm(&[&soft], 0), &pcm(&[&soft], 1830)));
        assert!((got - 38.1).abs() < 0.3, "{got}");
    }

    #[test]
    fn no_guess_for_silence_a_tone_or_another_sound() {
        let (game, other) = (noise(1, 5, 3000.0), noise(2, 5, 3000.0));
        let tone: Vec<f64> = (0..5 * RATE).map(|i| (i as f64 * 440.0 * std::f64::consts::TAU / RATE as f64).sin() * 5000.0).collect();
        let none = vec![0.0; 5 * RATE];
        assert_eq!(behind(&pcm(&[&game], 0), &pcm(&[&none], 0)), None);
        assert_eq!(behind(&pcm(&[&none], 0), &pcm(&[&game], 0)), None);
        assert_eq!(behind(&pcm(&[&tone], 0), &pcm(&[&tone], 1830)), None);
        assert_eq!(behind(&pcm(&[&game], 0), &pcm(&[&other], 0)), None);
        assert_eq!(behind(&pcm(&[&game[..4800]], 0), &pcm(&[&game[..4800]], 0)), None, "too short");
    }
}
