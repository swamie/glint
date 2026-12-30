//! When the next picture is due, and what became of the ones before. Every time is in microseconds of one steady clock.
use super::super::Counts;

const STILL: i64 = 100_000;

pub struct Pace {
    period: i64,
    due: i64,
}

impl Pace {
    /// `hz` 0: not known.
    pub fn new(fps: u32, hz: f64, now: i64) -> Pace {
        Pace { period: period(fps, hz), due: now }
    }

    pub fn due(&self) -> i64 {
        self.due
    }

    /// Another rate, counted from the last time that was due.
    pub fn rate(&mut self, fps: u32, hz: f64) {
        let period = period(fps, hz);
        self.due += period - self.period;
        self.period = period;
    }

    /// The picture that was due has been dealt with. Returns how many others were missed meanwhile: they are not caught up,
    /// and the times stay on their grid, so that a late picture does not shift all that follow.
    pub fn done(&mut self, now: i64) -> u64 {
        let steps = ((now - self.due) / self.period).max(1);
        self.due += self.period * steps;
        steps as u64 - 1
    }
}

fn period(fps: u32, hz: f64) -> i64 {
    let fps = fps.max(1) as f64;
    // A "60 Hz" screen often runs at 59.94: that is no reason for another rate.
    let rate = if hz > 0.0 && fps > hz * 1.01 { hz } else { fps };
    (1e6 / rate).round() as i64
}

#[derive(Default)]
pub struct Tally {
    pub counts: Counts,
    drawn_at: Option<i64>,
    changed_at: i64,
}

impl Tally {
    pub fn asked(&mut self, new: bool, now: i64) {
        self.counts.due += 1;
        if new {
            self.counts.captured += 1;
            self.changed_at = now;
        } else {
            self.counts.same += 1;
            if now - self.changed_at > STILL {
                self.drawn_at = None;
            }
        }
    }

    pub fn missed(&mut self, pictures: u64) {
        self.counts.due += pictures;
    }

    /// The longest step leaves out the time in which the screen was still.
    pub fn drawn(&mut self, now: i64) {
        self.counts.drawn += 1;
        if let Some(before) = self.drawn_at.replace(now) {
            self.counts.longest_ms = self.counts.longest_ms.max((now - before) as f32 / 1000.0);
        }
    }

    pub fn late(&mut self) {
        self.counts.late += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_due_every_period_however_late_the_loop_woke() {
        let mut p = Pace::new(100, 280.0, 1000);
        let mut dues = vec![];
        for woke in [300, 9_900, 0, 9_999] {
            dues.push(p.due());
            assert_eq!(p.done(p.due() + woke), 0);
        }
        assert_eq!(dues, [1000, 11_000, 21_000, 31_000]);
    }

    #[test]
    fn after_a_long_wait_it_goes_on_at_once_and_stays_on_its_grid() {
        let mut p = Pace::new(100, 0.0, 0);
        assert_eq!((p.done(19_000), p.due()), (0, 10_000));
        assert_eq!((p.done(503_000), p.due()), (48, 500_000));
        assert_eq!((p.done(503_100), p.due()), (0, 510_000));
    }

    #[test]
    fn it_asks_no_more_often_than_the_screen_changes() {
        assert_eq!([period(144, 60.0), period(60, 59.94), period(60, 280.0), period(144, 0.0), period(0, 0.0)], [16_667, 16_667, 16_667, 6944, 1_000_000]);
    }

    #[test]
    fn another_rate_counts_from_the_picture_before() {
        let mut p = Pace::new(10, 0.0, 0);
        p.done(0);
        p.rate(100, 0.0);
        assert_eq!(p.due(), 10_000);
        p.rate(20, 0.0);
        assert_eq!(p.due(), 50_000);
        p.done(50_000);
        assert_eq!(p.due(), 100_000);
    }

    #[test]
    fn the_longest_step_is_ours_and_not_the_still_screens() {
        let mut t = Tally::default();
        let mut frame = |new: bool, now: i64| {
            t.asked(new, now);
            if new {
                t.drawn(now);
            }
        };
        frame(true, 1_000_000);
        frame(false, 1_016_000);
        frame(true, 1_033_000);
        for n in 0..60 {
            frame(false, 1_050_000 + n * 16_667);
        }
        frame(true, 2_500_000);
        frame(true, 2_517_000);
        t.late();
        t.missed(2);
        assert_eq!(t.counts, Counts { due: 67, captured: 4, drawn: 4, same: 61, late: 1, longest_ms: 33.0 });
    }

    #[test]
    fn a_loop_that_hung_shows_in_the_longest_step() {
        let mut t = Tally::default();
        for now in [0, 16_667, 700_000] {
            t.asked(true, now);
            t.drawn(now);
        }
        assert!(t.counts.longest_ms > 683.0);
    }
}
