//! Sound is mixed a moment after it was heard, once every device has delivered it. A mute or push-to-talk key has
//! to act on the sound of its own time, so each change of the mix is kept with the time it was made at.
use std::collections::VecDeque;
use std::ops::Deref;
use std::sync::Arc;

/// Push to talk goes on for this long after the key is let go: a finger is faster than the end of a word.
pub const LAST_WORD: f64 = 0.2;
/// Longer than the rings of sound, so nothing is mixed from before the oldest change.
const KEPT: f64 = 15.0;

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub struct Gate {
    pub gain: f32,
    /// Push to talk is on and its key is up.
    pub closed: bool,
}

/// The mix as it is now (what it derefs to), and as it was before.
#[derive(Clone, Debug)]
pub struct Heard<T>(VecDeque<(f64, Arc<T>)>);

impl<T> Deref for Heard<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0[self.0.len() - 1].1
    }
}

impl<T: Clone> From<&T> for Heard<T> {
    fn from(first: &T) -> Self {
        Heard::new(first.clone())
    }
}

impl<T> Heard<T> {
    pub fn new(first: T) -> Self {
        Heard(VecDeque::from([(f64::NEG_INFINITY, Arc::new(first))]))
    }

    pub fn change(&mut self, at: f64, to: T) {
        let last = self.0[self.0.len() - 1].0;
        self.0.push_back((at.max(last), Arc::new(to)));
        while self.0.len() > 1 && self.0[1].0 < at - KEPT {
            self.0.pop_front();
        }
    }

    /// The gain of each stretch of `frames` samples that begin at `from`: (its first frame, gain), the first at 0.
    pub fn gains(&self, from: f64, frames: usize, rate: f64, gate: impl Fn(&T) -> Gate) -> Vec<(usize, f32)> {
        let frame = |t: f64| (t * rate).round() - (from * rate).round();
        let mut cuts = vec![0usize];
        cuts.extend(self.0.iter().flat_map(|(at, _)| [frame(*at), frame(*at + LAST_WORD)]).filter(|f| *f > 0.0 && *f < frames as f64).map(|f| f as usize));
        cuts.sort_unstable();
        cuts.dedup();
        let mut out: Vec<(usize, f32)> = Vec::new();
        for f in cuts {
            let i = self.0.iter().rposition(|(at, _)| frame(*at) <= f as f64).unwrap_or(0);
            let now = gate(&self.0[i].1);
            // The key was down and heard, let go a moment ago, and nothing muted it since.
            let spoke = || {
                let last = (0..i).rev().map(|k| (k, gate(&self.0[k].1))).find(|(_, g)| !g.closed || g.gain == 0.0);
                last.is_some_and(|(k, g)| g.gain > 0.0 && frame(self.0[k + 1].0 + LAST_WORD) > f as f64)
            };
            let gain = if now.closed && !spoke() { 0.0 } else { now.gain };
            if out.last().is_none_or(|(_, g)| *g != gain) {
                out.push((f, gain));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::presses::{too_soon, Bind, ClipPress, Fire, Presses, Timing};
    use std::time::Duration;

    #[derive(Clone, Default, Debug)]
    struct Mic {
        muted: bool,
        ptt: bool,
        down: bool,
    }

    const RATE: f64 = 1000.0;
    const DELAY: f64 = 0.25;

    fn gate(m: &Mic) -> Gate {
        Gate { gain: if m.muted { 0.0 } else { 1.0 }, closed: m.ptt && !m.down }
    }

    /// Plays key events (ms, down) against a microphone that always hears something, mixed every 20 ms and a quarter
    /// of a second late as in live.rs, and gives the stretches of it (ms) that are let through.
    fn heard(action: &str, first: Mic, keys: &[(u64, bool)], answer_ms: u64, until: u64) -> Vec<(u64, u64)> {
        let timing = Timing { clip_press: ClipPress::Single, hold_ms: 500 };
        let (mut presses, mut mic, mut state) = (Presses::default(), Heard::new(first.clone()), first);
        let (mut last, mut told) = (None::<u64>, VecDeque::new());
        let (mut from, mut open) = (0.0, vec![false; until as usize]);
        for now in 0..until + 300 {
            for (_, down) in keys.iter().filter(|k| k.0 == now) {
                let bind = Bind { id: action.into(), clip: false, when_held: false };
                for fire in if *down { presses.press(1, now, timing, || Some(bind)) } else { presses.release(1, now, timing) } {
                    match fire {
                        Fire::Tap(id) => {
                            if last.is_some_and(|at| too_soon(&id, id == "ptt", Duration::from_millis(now - at))) {
                                continue;
                            }
                            last = Some(now);
                            if id == "ptt" { state.down = true } else { state.muted = !state.muted }
                        }
                        Fire::Up(_) => state.down = false,
                        Fire::Held(_) => {}
                    }
                    told.push_back((now + answer_ms, now, state.clone()));
                }
            }
            while told.front().is_some_and(|t| t.0 <= now) {
                let (_, at, state) = told.pop_front().unwrap();
                mic.change(at as f64 / 1000.0, state);
            }
            let to = now as f64 / 1000.0 - DELAY;
            if now % 20 != 0 || to <= from {
                continue;
            }
            let (first, frames) = ((from * RATE).round() as usize, ((to - from) * RATE).round() as usize);
            let gains = mic.gains(from, frames, RATE, gate);
            for (i, (begin, gain)) in gains.iter().enumerate() {
                let end = gains.get(i + 1).map_or(frames, |g| g.0);
                for o in open.iter_mut().take(first + end).skip(first + begin) {
                    *o = *gain > 0.0;
                }
            }
            from = to;
        }
        let mut out: Vec<(u64, u64)> = Vec::new();
        for (ms, _) in open.iter().enumerate().filter(|(_, on)| **on) {
            let ms = ms as u64;
            match out.last_mut() {
                Some(o) if o.1 == ms => o.1 = ms + 1,
                _ => out.push((ms, ms + 1)),
            }
        }
        out
    }

    const PTT: Mic = Mic { muted: false, ptt: true, down: false };

    #[test]
    fn push_to_talk_opens_with_the_key_and_keeps_the_last_word() {
        assert_eq!(heard("ptt", PTT, &[], 5, 1000), []);
        for answer_ms in [0, 5, 60, 200] {
            assert_eq!(heard("ptt", PTT, &[(1003, true), (1303, false)], answer_ms, 3000), [(1003, 1503)], "a yes of 300 ms");
        }
    }

    #[test]
    fn a_second_press_soon_after_the_first_is_heard_to_its_end() {
        assert_eq!(heard("ptt", PTT, &[(1000, true), (1300, false), (1550, true), (4000, false)], 5, 5000), [(1000, 1500), (1550, 4200)]);
        assert_eq!(heard("ptt", PTT, &[(1000, true), (1300, false), (1400, true), (4000, false)], 5, 5000), [(1000, 4200)]);
    }

    #[test]
    fn a_mute_is_silent_from_its_key_on_and_what_was_said_while_muted_stays_unheard() {
        let mic = Mic::default();
        assert_eq!(heard("plugin:recording:mute-mic", mic.clone(), &[(1007, true), (1050, false), (3011, true), (3060, false)], 30, 4000), [(0, 1007), (3011, 4000)]);
        assert_eq!(heard("plugin:recording:mute-mic", mic, &[(1000, true), (1050, false), (1300, true), (1350, false)], 5, 2000), [(0, 1000), (1300, 2000)]);
    }

    #[test]
    fn a_mute_cuts_the_last_word_too() {
        let mut mic = Heard::new(Mic { ptt: true, down: true, ..Mic::default() });
        mic.change(1.0, Mic { ptt: true, ..Mic::default() });
        assert_eq!(mic.gains(0.9, 500, RATE, gate), [(0, 1.0), (300, 0.0)]);
        mic.change(1.1, Mic { ptt: true, muted: true, ..Mic::default() });
        assert_eq!(mic.gains(0.9, 500, RATE, gate), [(0, 1.0), (200, 0.0)]);
    }

    #[test]
    fn an_unmute_does_not_bring_back_a_last_word_that_was_muted() {
        let (up, down) = (Mic { ptt: true, ..Mic::default() }, Mic { ptt: true, down: true, ..Mic::default() });
        let muted = |m: &Mic| Mic { muted: true, ..m.clone() };
        let after = |changes: &[(f64, Mic)]| {
            let mut mic = Heard::new(muted(&up));
            changes.iter().for_each(|(at, m)| mic.change(*at, m.clone()));
            mic.gains(changes[changes.len() - 1].0, 1000, RATE, gate)
        };
        assert_eq!(after(&[(1.0, muted(&down)), (1.05, muted(&up)), (1.1, up.clone())]), [(0, 0.0)], "pressed while muted");
        assert_eq!(after(&[(0.5, down.clone()), (1.0, up.clone()), (1.05, muted(&up)), (1.15, up.clone())]), [(0, 0.0)], "muted after the word");
        assert_eq!(after(&[(1.0, muted(&Mic::default())), (1.05, muted(&up)), (1.1, up.clone())]), [(0, 0.0)], "push to talk switched on while muted");
        assert_eq!(after(&[(0.5, down.clone()), (1.0, up.clone())]), [(0, 1.0), (200, 0.0)], "the last word itself");
    }

    #[test]
    fn an_answer_that_comes_out_of_time_never_reorders_and_old_ones_go() {
        let mut mic = Heard::new(Mic::default());
        mic.change(10.0, Mic { muted: true, ..Mic::default() });
        mic.change(9.0, Mic::default());
        assert!(!mic.muted);
        assert_eq!(mic.gains(9.5, 1000, RATE, gate), [(0, 1.0)]);
        for i in 0..100 {
            mic.change(11.0 + i as f64, Mic::default());
        }
        assert!(mic.0.len() < 20);
    }
}
