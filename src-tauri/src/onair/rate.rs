//! Lowers the bitrate before a weak connection breaks, and raises it again.
use std::time::{Duration, Instant};

/// Parts of the bitrate the player chose, in percent.
pub const STEPS: [u32; 5] = [100, 75, 55, 40, 28];
const LATE: Duration = Duration::from_millis(700);
const LATE_FOR: Duration = Duration::from_secs(2);
/// Less than this part of the bitrate is no slow connection but a broken one: a lower bitrate does not mend it.
const DEAD: f64 = 0.03;
/// A new bitrate needs a moment to show what it does.
const SETTLES: Duration = Duration::from_secs(5);
const CALM: Duration = Duration::from_secs(30);
const MOST_CALM: Duration = Duration::from_secs(240);

/// One platform as it is now.
#[derive(Debug, Clone, Copy)]
pub struct Load {
    /// How old the oldest picture is that still waits to be sent.
    pub behind: Duration,
    /// Pictures were left out in the last second and a half: right after that the queue is short for a moment.
    pub skipped: bool,
    /// What the connection carried lately, in kbit/s, and what it carried in the last two seconds. A slow one moves in
    /// lumps, so less time than that says nothing.
    pub carried: f64,
    pub just_now: f64,
}

pub struct Rate {
    step: usize,
    changed: Option<Instant>,
    late_since: Option<Instant>,
    calm_since: Option<Instant>,
    /// How long it has to be calm before the next raise. Longer after one that did not hold.
    calm: Duration,
    raised: Option<Instant>,
}

impl Default for Rate {
    fn default() -> Rate {
        Rate { step: 0, changed: None, late_since: None, calm_since: None, calm: CALM, raised: None }
    }
}

impl Rate {
    pub fn percent(&self) -> u32 {
        STEPS[self.step]
    }

    /// `sites`: every platform that is live. `kbps`: what one of them gets at 100 %. True when `percent` changed.
    /// One slow platform among several is its own problem: only when all of them are late it is the player's internet.
    pub fn look(&mut self, now: Instant, sites: &[Load], kbps: f64) -> bool {
        if sites.is_empty() {
            (self.late_since, self.calm_since) = (None, None);
            return false;
        }
        let late = |s: &Load| s.skipped || s.behind > LATE;
        if sites.iter().any(|s| late(s) && s.just_now < kbps * DEAD) {
            (self.late_since, self.calm_since) = (None, None);
            return false;
        }
        if sites.iter().all(late) {
            self.calm_since = None;
            let since = *self.late_since.get_or_insert(now);
            let settled = self.changed.is_none_or(|c| now - c >= SETTLES);
            if settled && now - since >= LATE_FOR && self.step + 1 < STEPS.len() {
                let carried = sites.iter().map(|s| s.carried).fold(f64::INFINITY, f64::min);
                let fits = STEPS.iter().position(|p| kbps * *p as f64 / 100.0 <= carried * 0.85).unwrap_or(STEPS.len() - 1);
                let held_before = self.raised.is_some_and(|r| now - r < CALM * 2);
                if held_before {
                    self.calm = (self.calm * 2).min(MOST_CALM);
                }
                self.go(now, if held_before { self.step + 1 } else { fits.clamp(self.step + 1, STEPS.len() - 1) });
                self.raised = None;
                return true;
            }
        } else {
            self.late_since = None;
            if sites.iter().any(late) {
                self.calm_since = None;
                return false;
            }
            let since = *self.calm_since.get_or_insert(now);
            if self.step > 0 && now - since >= self.calm {
                self.go(now, self.step - 1);
                self.raised = Some(now);
                return true;
            }
            if self.step == 0 && now - since >= MOST_CALM {
                self.calm = CALM;
            }
        }
        false
    }

    fn go(&mut self, now: Instant, step: usize) {
        self.step = step;
        self.changed = Some(now);
        (self.late_since, self.calm_since) = (None, None);
    }
}

/// `{kbps:6000}` in an ffmpeg argument becomes that part of 6000 which is allowed now.
pub fn fill(arg: &str, percent: u32) -> String {
    let mut out = String::with_capacity(arg.len());
    let mut rest = arg;
    while let Some(at) = rest.find("{kbps:") {
        let Some(len) = rest[at..].find('}') else { break };
        out += &rest[..at];
        let full: u32 = rest[at + 6..at + len].parse().unwrap_or(6000);
        out += &(full as u64 * percent as u64 / 100).max(300).to_string();
        rest = &rest[at + len + 1..];
    }
    out + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(behind_ms: u64, carried: f64) -> Load {
        Load { behind: Duration::from_millis(behind_ms), skipped: false, carried, just_now: carried }
    }
    /// Looks twice a second for `secs`, and says when the percentage changed.
    fn watch(r: &mut Rate, from: Instant, start: u64, secs: u64, sites: &[Load]) -> Vec<(u64, u32)> {
        (0..secs * 2).filter_map(|i| r.look(from + Duration::from_millis((start * 1000) + i * 500), sites, 6000.0).then(|| (start + i / 2, r.percent()))).collect()
    }

    #[test]
    fn half_the_upload_brings_the_bitrate_under_it_within_seconds_and_back_later() {
        let (mut r, t) = (Rate::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 60, &[site(50, 6000.0)]), []);
        assert_eq!(watch(&mut r, t, 60, 6, &[site(900, 3000.0)]), [(62, 40)]);
        let back = watch(&mut r, t, 66, 200, &[site(40, 2500.0)]);
        assert_eq!(back.iter().map(|b| b.1).collect::<Vec<_>>(), [55, 75, 100]);
        assert!(back[0].0 >= 96 && back[2].0 <= 170, "{back:?}");
    }

    #[test]
    fn one_slow_platform_does_not_lower_the_others() {
        let (mut r, t) = (Rate::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 60, &[site(1500, 900.0), site(20, 6000.0), site(20, 6000.0)]), []);
    }

    #[test]
    fn a_raise_that_fails_is_tried_less_often() {
        let (mut r, t) = (Rate::default(), Instant::now());
        watch(&mut r, t, 0, 3, &[site(900, 5000.0)]);
        let up = watch(&mut r, t, 3, 60, &[site(10, 5000.0)])[0].0;
        watch(&mut r, t, up + 6, 4, &[site(900, 5000.0)]);
        let again = watch(&mut r, t, up + 10, 200, &[site(10, 5000.0)])[0].0;
        assert!(again - (up + 10) >= 58, "raised again after {} s", again - up - 10);
    }

    #[test]
    fn a_short_hiccup_changes_nothing() {
        let (mut r, t) = (Rate::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 1, &[site(900, 3000.0)]), []);
        assert_eq!(watch(&mut r, t, 1, 5, &[site(30, 6000.0)]), []);
    }

    #[test]
    fn a_line_that_is_dead_for_a_while_does_not_cost_quality() {
        let (mut r, t) = (Rate::default(), Instant::now());
        let dead = Load { behind: Duration::from_secs(3), skipped: true, carried: 2000.0, just_now: 0.0 };
        assert_eq!(watch(&mut r, t, 0, 6, &[dead]), []);
        let back = Load { behind: Duration::from_secs(1), skipped: true, carried: 2000.0, just_now: 9000.0 };
        assert!(!r.look(t + Duration::from_secs(6), &[back], 6000.0));
        assert_eq!(watch(&mut r, t, 7, 20, &[site(20, 6000.0)]), []);
    }

    #[test]
    fn the_arguments_get_their_share() {
        assert_eq!(fill("{kbps:6000}k", 100), "6000k");
        assert_eq!(fill("a{kbps:12000}k{kbps:500}", 40), "a4800k300");
        assert_eq!(fill("nothing", 40), "nothing");
    }
}
