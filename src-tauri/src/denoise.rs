use crate::audio::Pcm;
use nnnoiseless::DenoiseState;
use std::sync::Mutex;

const FRAME: usize = DenoiseState::FRAME_SIZE;
const RATE: u32 = 48_000;
const CHUNK: usize = FRAME * 1500;
const PREROLL: usize = FRAME * 100;

pub fn process(pcm: &mut Pcm) {
    let frames = pcm.data.len() / 2;
    if frames < FRAME || pcm.rate == 0 {
        return;
    }
    let mono: Vec<f32> = pcm.data.chunks_exact(2).map(|s| (s[0] as f32 + s[1] as f32) * 0.5).collect();
    let input = if pcm.rate == RATE {
        mono
    } else {
        let r = resample(&mono, pcm.rate, RATE);
        drop(mono);
        r
    };
    let mut out = vec![0f32; input.len()];
    {
        let jobs: Mutex<Vec<(usize, &mut [f32])>> = Mutex::new(out.chunks_mut(CHUNK).enumerate().map(|(i, c)| (i * CHUNK, c)).collect());
        let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(1, 8);
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let job = jobs.lock().unwrap().pop();
                    let Some((start, dst)) = job else { break };
                    clean(&input, start, dst);
                });
            }
        });
    }
    let out = if pcm.rate == RATE { out } else { resample(&out, RATE, pcm.rate) };
    for (i, s) in pcm.data.chunks_exact_mut(2).enumerate() {
        let v = out.get(i).copied().unwrap_or(0.0).clamp(-32768.0, 32767.0) as i16;
        s[0] = v;
        s[1] = v;
    }
}

fn clean(input: &[f32], start: usize, dst: &mut [f32]) {
    let mut state = DenoiseState::new();
    let mut frame = [0f32; FRAME];
    let mut cleaned = [0f32; FRAME];
    let end = start + dst.len();
    let mut pos = start.saturating_sub(PREROLL);
    while pos < end + FRAME {
        frame.fill(0.0);
        if pos < input.len() {
            let n = FRAME.min(input.len() - pos);
            frame[..n].copy_from_slice(&input[pos..pos + n]);
        }
        state.process_frame(&mut cleaned, &frame);
        if pos >= start + FRAME {
            let at = pos - FRAME - start;
            if at < dst.len() {
                let n = FRAME.min(dst.len() - at);
                dst[at..at + n].copy_from_slice(&cleaned[..n]);
            }
        }
        pos += FRAME;
    }
}

/// The same for sound that is still being recorded, given piece by piece.
pub struct Stream {
    state: Box<DenoiseState<'static>>,
    waiting: Vec<f32>,
    done: std::collections::VecDeque<f32>,
}

impl Stream {
    /// What comes out is this far behind what went in: the filter answers a frame late, and one frame waits here.
    pub const LAG: f64 = 2.0 * FRAME as f64 / RATE as f64;

    pub fn new() -> Stream {
        Stream { state: DenoiseState::new(), waiting: Vec::with_capacity(FRAME), done: std::iter::repeat_n(0.0, FRAME).collect() }
    }

    /// `stereo`: 48 kHz, at the level of 16-bit sound.
    pub fn run(&mut self, stereo: &mut [f32]) {
        let mut cleaned = [0f32; FRAME];
        for s in stereo.chunks_exact(2) {
            self.waiting.push((s[0] + s[1]) * 0.5);
            if self.waiting.len() == FRAME {
                self.state.process_frame(&mut cleaned, &self.waiting);
                self.waiting.clear();
                self.done.extend(cleaned);
            }
        }
        for s in stereo.chunks_exact_mut(2) {
            s.fill(self.done.pop_front().unwrap_or(0.0));
        }
    }
}

fn resample(x: &[f32], from: u32, to: u32) -> Vec<f32> {
    if x.is_empty() || from == to {
        return x.to_vec();
    }
    let n = (x.len() as u64 * to as u64 / from as u64) as usize;
    let step = from as f64 / to as f64;
    (0..n)
        .map(|i| {
            let p = i as f64 * step;
            let a = p.floor() as usize;
            let frac = (p - a as f64) as f32;
            let s0 = x[a.min(x.len() - 1)];
            let s1 = x[(a + 1).min(x.len() - 1)];
            s0 + (s1 - s0) * frac
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn piece_by_piece_it_gives_what_a_clip_gets() {
        let (mut seed, frames) = (7u32, RATE as usize * 2);
        let sound: Vec<i16> = (0..frames)
            .flat_map(|i| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let voice = (i as f64 / RATE as f64 * 170.0 * std::f64::consts::TAU).sin() * if i / 9600 % 2 == 0 { 9000.0 } else { 0.0 };
                [((seed >> 16) as f64 / 32_768.0 * 1500.0 - 1500.0 + voice) as i16; 2]
            })
            .collect();
        let mut clip = Pcm { rate: RATE, data: sound.clone() };
        process(&mut clip);
        let (mut stream, mut out, mut from) = (Stream::new(), Vec::new(), 0);
        for size in [1usize, 479, 480, 481, 1920, 7].iter().cycle() {
            let to = (from + size * 2).min(sound.len());
            let mut piece: Vec<f32> = sound[from..to].iter().map(|v| *v as f32).collect();
            stream.run(&mut piece);
            out.extend(piece.iter().map(|v| v.clamp(-32768.0, 32767.0) as i16));
            from = to;
            if from == sound.len() {
                break;
            }
        }
        let late = (Stream::LAG * RATE as f64).round() as usize * 2;
        assert_eq!(out.len(), sound.len());
        assert!(out[late..] == clip.data[..sound.len() - late]);
        assert!(clip.data.iter().any(|v| v.abs() > 1000));
    }
}
