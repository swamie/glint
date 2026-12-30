//! Lowers the bitrate before a weak connection breaks, and raises it again. The wide and the tall picture are encoded
//! apart, so each has a bitrate of its own: what one platform cannot take costs the other picture nothing.
use super::hub::{TALL, WIDE};
use std::time::{Duration, Instant};

/// Parts of the bitrate the player chose, in percent.
pub const STEPS: [u32; 9] = [100, 75, 55, 40, 28, 18, 12, 8, 5];
/// From here on down the picture is so poor that a raise comes sooner.
const POOR: usize = 4;
/// A picture never gets less than this, in kbit/s.
const LEAST: u32 = 300;
/// The sound beside each picture. It is never lowered.
pub const SOUND_KBPS: u32 = 160;
const LATE: Duration = Duration::from_millis(500);
/// A connection that stops and goes looks fast every other moment. Late for this long, its average counts.
const LATE_FOR: Duration = Duration::from_secs(5);
/// Less than this part of the bitrate is no slow connection but one that stands still: a lower bitrate does not mend it.
const DEAD: f64 = 0.03;
/// A new bitrate needs a moment to show what it does.
const SETTLES: Duration = Duration::from_secs(3);
const CALM: Duration = Duration::from_secs(30);
const MOST_CALM: Duration = Duration::from_secs(240);

/// One platform's connection as it is now.
#[derive(Debug, Clone, Copy)]
pub struct Load {
    /// How old the oldest picture is that still waits to be sent.
    pub behind: Duration,
    /// Pictures were left out in the last second and a half: right after that the queue is short for a moment.
    pub skipped: bool,
    /// How fast the connection was in each of the last three half seconds, in kbit/s, the newest last. The time in which
    /// there was nothing to send does not count: a fast connection that has little to do is still a fast one. Three,
    /// because one that stops for a moment looks slow in the two around that.
    pub speed: [f64; 3],
    /// What it carried on average in the last seconds, in kbit/s.
    pub carried: f64,
}

/// A platform, the picture it takes and what that has at 100 %, in kbit/s without sound. No load: it is not live.
#[derive(Debug, Clone, Copy)]
pub struct Taker {
    pub pid: u16,
    pub kbps: u32,
    pub load: Option<Load>,
}

/// The percentage each picture has.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Share {
    pub wide: u32,
    pub tall: u32,
}

impl Default for Share {
    fn default() -> Share {
        Share { wide: 100, tall: 100 }
    }
}

impl Share {
    pub fn of(&self, pid: u16) -> u32 {
        match pid {
            WIDE => self.wide,
            TALL => self.tall,
            // A recording's own, which does not go out.
            _ => 100,
        }
    }
    pub fn lowest(&self) -> u32 {
        self.wide.min(self.tall)
    }
}

#[derive(Default)]
pub struct Rates {
    wide: Rate,
    tall: Rate,
}

impl Rates {
    pub fn share(&self) -> Share {
        Share { wide: STEPS[self.wide.step], tall: STEPS[self.tall.step] }
    }

    pub fn look(&mut self, now: Instant, all: &[Taker]) {
        for (rate, pid) in [(&mut self.wide, WIDE), (&mut self.tall, TALL)] {
            match all.iter().find(|t| t.pid == pid) {
                Some(t) => rate.look(now, &all.iter().filter(|t| t.pid == pid).filter_map(|t| t.load).collect::<Vec<_>>(), t.kbps),
                None => *rate = Rate::default(),
            }
        }
    }
}

struct Rate {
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

fn part(kbps: u32, percent: u32) -> u32 {
    (kbps as u64 * percent as u64 / 100).max(LEAST as u64) as u32
}

impl Rate {
    /// `sites`: every platform that is live with this picture. One slow platform among several is its own problem: only
    /// when all of them are late it is the player's internet. Right after a raise it is that raise: platforms do not
    /// share a connection evenly.
    fn look(&mut self, now: Instant, sites: &[Load], kbps: u32) {
        let late = |s: &Load| s.skipped || s.behind > LATE;
        if sites.is_empty() || sites.iter().any(late) {
            self.calm_since = None;
            if !sites.is_empty() && (sites.iter().all(late) || self.just_raised(now)) {
                let since = *self.late_since.get_or_insert(now);
                self.lower(now, now - since >= LATE_FOR, sites, kbps);
            } else {
                self.late_since = None;
            }
            return;
        }
        self.late_since = None;
        let since = *self.calm_since.get_or_insert(now);
        if self.step > 0 && now - since >= if self.step > POOR { self.calm / 3 } else { self.calm } {
            self.go(now, self.step - 1);
            self.raised = Some(now);
        } else if self.step == 0 && now - since >= MOST_CALM {
            self.calm = CALM;
        }
    }

    fn lower(&mut self, now: Instant, for_long: bool, sites: &[Load], kbps: u32) {
        let needs = |step: usize| (part(kbps, STEPS[step]) + SOUND_KBPS) as f64;
        let last = STEPS.iter().position(|p| part(kbps, *p) == LEAST).unwrap_or(STEPS.len() - 1);
        let stood_still = sites.iter().any(|s| s.speed.iter().any(|v| *v < needs(0) * DEAD));
        if stood_still || self.step >= last || self.changed.is_some_and(|c| now - c < SETTLES) {
            return;
        }
        let least = |of: fn(&Load) -> f64| sites.iter().map(of).fold(f64::INFINITY, f64::min);
        // Old pictures that still wait are no reason to go lower when the connection is fast enough for the new ones.
        let fastest = least(|s| s.speed.iter().fold(0.0, |a, b| b.max(a)));
        let next = self.step + 1;
        let held_before = self.just_raised(now);
        let step = if fastest < needs(self.step) {
            let speed = least(|s| (s.speed[1] + s.speed[2]) / 2.0);
            if held_before && needs(next) <= speed { next } else { (next..last).find(|step| needs(*step) <= speed * 0.85).unwrap_or(last) }
        } else if for_long && least(|s| s.carried) < needs(self.step) {
            next
        } else {
            return;
        };
        if held_before {
            self.calm = (self.calm * 2).min(MOST_CALM);
        }
        self.go(now, step);
        self.raised = None;
    }

    fn just_raised(&self, now: Instant) -> bool {
        self.raised.is_some_and(|r| now - r < CALM * 2)
    }

    fn go(&mut self, now: Instant, step: usize) {
        self.step = step;
        self.changed = Some(now);
        (self.late_since, self.calm_since) = (None, None);
    }
}

/// The first `{kbps@257:3000}` in it: where it is, the picture's stream id and the bitrate. In `{kbps:6000}`, from
/// before each picture had a bitrate of its own, there is no id.
fn mark(s: &str) -> Option<(std::ops::Range<usize>, Option<u16>, u32)> {
    let at = s.find("{kbps")?;
    let len = s[at..].find('}')?;
    let (id, kbps) = s[at + 5..at + len].split_once(':')?;
    Some((at..at + len + 1, id.strip_prefix('@').and_then(|id| id.parse().ok()), kbps.parse().unwrap_or(6000)))
}

/// Each such bitrate in an ffmpeg argument becomes the part of it which is allowed now.
pub fn fill(arg: &str, share: Share) -> String {
    let mut out = String::with_capacity(arg.len());
    let mut rest = arg;
    while let Some((place, pid, kbps)) = mark(rest) {
        out += &rest[..place.start];
        out += &part(kbps, pid.map_or(share.lowest(), |pid| share.of(pid))).to_string();
        rest = &rest[place.end..];
    }
    out + rest
}

/// What a feed's arguments ask for that picture, in kbit/s. `None`: nothing in them may be lowered.
pub fn asked(feed: &[String], pid: u16) -> Option<u32> {
    let marks = || feed.iter().filter_map(|a| mark(a));
    marks().find(|m| m.1 == Some(pid)).or_else(|| marks().find(|m| m.1.is_none())).map(|m| m.2)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load(behind_ms: u64, speed: f64) -> Load {
        Load { behind: Duration::from_millis(behind_ms), skipped: false, speed: [speed; 3], carried: speed }
    }
    fn wide(load: Load) -> Taker {
        Taker { pid: WIDE, kbps: 6000, load: Some(load) }
    }
    fn tall(load: Load) -> Taker {
        Taker { pid: TALL, kbps: 3000, load: Some(load) }
    }
    /// Looks twice a second for `secs`, and says when a percentage changed.
    fn watch(r: &mut Rates, from: Instant, start: u64, secs: u64, all: &[Taker]) -> Vec<(u64, u32, u32)> {
        let mut was = r.share();
        (0..secs * 2).filter_map(|i| {
            r.look(from + Duration::from_millis(start * 1000 + i * 500), all);
            let now = r.share();
            (std::mem::replace(&mut was, now) != now).then_some((start + i / 2, now.wide, now.tall))
        }).collect()
    }

    #[test]
    fn half_the_upload_brings_the_bitrate_under_it_at_once_and_back_later() {
        let (mut r, t) = (Rates::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 60, &[wide(load(50, 90_000.0))]), []);
        assert_eq!(watch(&mut r, t, 60, 6, &[wide(load(600, 3080.0))]), [(60, 40, 100)]);
        let back = watch(&mut r, t, 66, 200, &[wide(load(40, 90_000.0))]);
        assert_eq!(back.iter().map(|b| b.1).collect::<Vec<_>>(), [55, 75, 100]);
        assert!(back[0].0 >= 96 && back[2].0 <= 170, "{back:?}");
    }

    #[test]
    fn a_slow_platform_with_the_other_picture_costs_this_one_nothing() {
        let (mut r, t) = (Rates::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 60, &[wide(load(900, 3840.0)), tall(load(20, 9000.0))]), [(0, 40, 100)]);
        let mut r = Rates::default();
        assert_eq!(watch(&mut r, t, 0, 20, &[wide(load(20, 9000.0)), tall(load(900, 2600.0))]), [(0, 100, 55)]);
    }

    #[test]
    fn each_picture_is_judged_by_its_own_bitrate() {
        let (mut r, t) = (Rates::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 20, &[tall(load(900, 2600.0))]), [(0, 100, 55)]);
        let mut r = Rates::default();
        assert_eq!(watch(&mut r, t, 0, 1, &[wide(load(900, 5500.0)), tall(load(900, 2600.0))]), [(0, 75, 55)]);
    }

    #[test]
    fn one_slow_platform_does_not_lower_the_others_with_its_picture() {
        let (mut r, t) = (Rates::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 60, &[wide(load(1500, 900.0)), wide(load(20, 90_000.0)), wide(load(20, 90_000.0))]), []);
    }

    #[test]
    fn a_very_slow_line_gets_a_bitrate_that_fits_beside_the_sound() {
        for (speed, percent) in [(1500.0, 18), (1000.0, 8), (616.0, 5), (300.0, 5)] {
            let (mut r, t) = (Rates::default(), Instant::now());
            assert_eq!(watch(&mut r, t, 0, 60, &[wide(load(900, speed))]), [(0, percent, 100)], "{speed}");
        }
    }

    #[test]
    fn a_picture_at_the_least_is_not_lowered_any_more() {
        let (mut r, t) = (Rates::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 60, &[Taker { pid: WIDE, kbps: 1000, load: Some(load(900, 200.0)) }]), [(0, 28, 100)]);
    }

    #[test]
    fn a_queue_that_still_empties_is_no_reason_to_go_lower() {
        let (mut r, t) = (Rates::default(), Instant::now());
        watch(&mut r, t, 0, 1, &[wide(load(900, 5700.0))]);
        assert_eq!(r.share().wide, 75);
        assert_eq!(watch(&mut r, t, 1, 30, &[wide(load(900, 5400.0))]), []);
        // At 28 % that is 1840 with the sound.
        let mut r = Rates::default();
        watch(&mut r, t, 0, 1, &[wide(load(900, 2200.0))]);
        assert_eq!(r.share().wide, 28);
        assert_eq!(watch(&mut r, t, 1, 10, &[wide(load(900, 1780.0))]).len(), 1);
    }

    #[test]
    fn a_raise_that_fails_is_tried_less_often() {
        let (mut r, t) = (Rates::default(), Instant::now());
        let (slow, calm) = ([wide(load(900, 5500.0))], [wide(load(10, 90_000.0))]);
        watch(&mut r, t, 0, 3, &slow);
        let up = watch(&mut r, t, 3, 60, &calm)[0].0;
        assert_eq!(watch(&mut r, t, up + 6, 4, &slow), [(up + 6, 75, 100)]);
        let again = watch(&mut r, t, up + 10, 200, &calm)[0].0;
        assert!(again - (up + 10) >= 58, "raised again after {} s", again - up - 10);
    }

    #[test]
    fn a_raise_that_one_platform_cannot_take_is_undone() {
        let (mut r, t) = (Rates::default(), Instant::now());
        watch(&mut r, t, 0, 1, &[wide(load(900, 4225.0)), wide(load(900, 4225.0))]);
        let up = watch(&mut r, t, 1, 40, &[wide(load(10, 90_000.0)), wide(load(10, 90_000.0))]);
        assert_eq!((up[0].1, up.len()), (75, 1));
        assert_eq!(watch(&mut r, t, 41, 20, &[wide(load(900, 4225.0)), wide(load(10, 90_000.0))]), [(41, 55, 100)]);
    }

    #[test]
    fn a_poor_picture_gets_better_sooner() {
        let (mut r, t) = (Rates::default(), Instant::now());
        assert_eq!(watch(&mut r, t, 0, 1, &[wide(load(900, 616.0))]), [(0, 5, 100)]);
        let back = watch(&mut r, t, 1, 300, &[wide(load(10, 90_000.0))]);
        assert!(back.iter().find(|b| b.1 == 28).unwrap().0 <= 45 && back.last().unwrap().0 <= 170, "{back:?}");
    }

    #[test]
    fn a_line_that_stands_still_for_a_while_does_not_cost_quality() {
        let (mut r, t) = (Rates::default(), Instant::now());
        let mut at = 0;
        for speed in [9e4, 2000.0, 300.0, 0.0, 0.0, 0.0, 300.0, 3000.0, 7500.0, 7500.0, 7500.0].windows(3) {
            r.look(t + Duration::from_millis(at * 500), &[wide(Load { behind: Duration::from_millis(at * 450), skipped: at > 3, speed: speed.try_into().unwrap(), carried: 2000.0 })]);
            at += 1;
        }
        assert_eq!(r.share(), Share::default());
    }

    #[test]
    fn a_line_that_stops_and_goes_all_the_time_gets_less_step_by_step() {
        let (mut r, t) = (Rates::default(), Instant::now());
        let seen: Vec<u32> = (0..60).map(|i| {
            let speed = if i % 4 < 2 { [7500.0; 3] } else { [0.0, 7500.0, 7500.0] };
            r.look(t + Duration::from_millis(i * 500), &[wide(Load { behind: Duration::from_secs(1), skipped: false, speed, carried: 4000.0 })]);
            r.share().wide
        }).collect();
        assert_eq!((seen[9], seen[12], *seen.last().unwrap()), (100, 75, 55));
    }

    #[test]
    fn a_picture_that_nobody_takes_any_more_starts_afresh() {
        let (mut r, t) = (Rates::default(), Instant::now());
        watch(&mut r, t, 0, 1, &[wide(load(900, 3000.0)), tall(load(10, 9000.0))]);
        assert_eq!(watch(&mut r, t, 1, 2, &[Taker { load: None, ..wide(load(0, 0.0)) }, tall(load(10, 9000.0))]), []);
        assert_eq!(watch(&mut r, t, 3, 2, &[tall(load(10, 9000.0))]), [(3, 100, 100)]);
    }

    #[test]
    fn the_arguments_get_their_share() {
        let share = |wide, tall| Share { wide, tall };
        assert_eq!(fill("{kbps@256:6000}k", share(100, 40)), "6000k");
        assert_eq!(fill("a{kbps@257:12000}k{kbps@256:500}", share(75, 40)), "a4800k375");
        assert_eq!(fill("{kbps@256:6000}k", share(5, 100)), "300k");
        assert_eq!(fill("{kbps@258:8000}k", share(40, 40)), "8000k");
        assert_eq!(fill("nothing}{kbps", share(40, 40)), "nothing}{kbps");
        // A plugin from before each picture had its own.
        assert_eq!(fill("{kbps:6000}k", share(100, 40)), "2400k");
    }

    #[test]
    fn a_feed_says_what_its_pictures_have() {
        let feed = |a: &str| a.split(' ').map(str::to_string).collect::<Vec<_>>();
        let two = feed("-b:v:0 {kbps@256:6000}k -bufsize:v:0 {kbps@256:6000}k -b:v:1 {kbps@257:3000}k");
        assert_eq!((asked(&two, WIDE), asked(&two, TALL)), (Some(6000), Some(3000)));
        assert_eq!(asked(&feed("-b:v {kbps:4000}k -bufsize:v {kbps:8000}k"), TALL), Some(4000));
        assert_eq!(asked(&feed("-b:v 4000k"), WIDE), None);
    }
}
