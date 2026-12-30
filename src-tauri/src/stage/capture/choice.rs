//! Which way of capturing is taken, and what is done when one ends. It makes no Windows calls.
use std::fmt;
use std::time::{Duration, Instant};

/// A way that was refused is left alone for this long, unless the screen changes.
const REFUSED: Duration = Duration::from_secs(60);
/// While Windows changes the resolution or goes over to a full-screen game, every way can be refused.
const SETTLES: Duration = Duration::from_secs(3);
const FIRST_PICTURE: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Method {
    Dda,
    Wgc,
}

impl fmt::Display for Method {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(match self {
            Method::Dda => "Desktop Duplication",
            Method::Wgc => "Graphics Capture",
        })
    }
}

/// What a failed call means.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum End {
    /// Another resolution, a full-screen switch or the secure desktop. It works again afterwards.
    Lost,
    /// Windows says why it cannot work here.
    Refused,
    /// An error without a reason, as from a monitor that was just unplugged.
    Unclear,
    DeviceGone,
}

#[derive(Debug, PartialEq)]
pub enum Next {
    OpenAgain,
    Wait,
    OtherMethod,
}

/// What went wrong on one screen. It outlives the captures, which come and go.
#[derive(Default)]
pub struct Trouble {
    monitor: String,
    screen: String,
    refused: Vec<(Method, Instant)>,
    since: Option<Instant>,
}

impl Trouble {
    /// `screen` is the monitor's size and graphics card: what was refused there says nothing about another.
    pub fn on(&mut self, monitor: &str, screen: &str) {
        if self.monitor != monitor || self.screen != screen {
            (self.monitor, self.screen) = (monitor.to_string(), screen.to_string());
            self.refused.clear();
        }
    }

    /// The monitor was there before, so it can come back.
    pub fn knows(&self, monitor: &str) -> bool {
        self.monitor == monitor
    }

    pub fn order(&self, first: Method, now: Instant) -> Vec<Method> {
        let second = if first == Method::Dda { Method::Wgc } else { Method::Dda };
        let refused = |m: &Method| self.refused.iter().any(|(r, at)| r == m && now.duration_since(*at) < REFUSED);
        [first, second].into_iter().filter(|m| !refused(m)).collect()
    }

    fn refuse(&mut self, method: Method, now: Instant) {
        self.refused.retain(|(m, _)| *m != method);
        self.refused.push((method, now));
    }

    pub fn picture_came(&mut self) {
        self.since = None;
    }

    /// Whether a failure can still be one that passes by itself.
    pub fn may_pass(&mut self, now: Instant) -> bool {
        now.duration_since(*self.since.get_or_insert(now)) < SETTLES
    }

    /// A running capture ended with `end`, which is not `DeviceGone`. `had_picture`: it had given one before.
    pub fn ended(&mut self, method: Method, end: End, had_picture: bool, taken: bool, now: Instant) -> Next {
        match end {
            End::Lost if had_picture => Next::OpenAgain,
            End::Lost if taken || self.may_pass(now) => Next::Wait,
            _ => {
                self.refuse(method, now);
                Next::OtherMethod
            }
        }
    }

    /// Whether to leave a capture that runs but cannot see the screen. `waited`: how long it has gone without a first picture.
    /// With no other way left it stays, because a sleeping monitor gives no picture either.
    pub fn leave(&mut self, method: Method, waited: Option<Duration>, exclusive: bool, now: Instant) -> bool {
        let blind = waited.is_some_and(|w| w >= FIRST_PICTURE) || (method == Method::Wgc && exclusive);
        let leave = blind && self.order(method, now).iter().any(|m| *m != method);
        if leave {
            self.refuse(method, now);
        }
        leave
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Method::{Dda, Wgc};

    fn secs(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    #[test]
    fn a_refused_way_waits_until_its_time_is_over_or_the_screen_changes() {
        let (mut t, t0) = (Trouble::default(), Instant::now());
        t.on("one", "2560x1440");
        assert_eq!(t.order(Wgc, t0), [Wgc, Dda]);
        assert_eq!(t.ended(Dda, End::Refused, true, false, t0), Next::OtherMethod);
        t.on("one", "2560x1440");
        assert_eq!(t.order(Dda, t0 + secs(59)), [Wgc]);
        assert_eq!(t.order(Dda, t0 + secs(60)), [Dda, Wgc]);
        t.on("one", "1920x1080");
        assert_eq!(t.order(Dda, t0), [Dda, Wgc]);
        assert!(t.knows("one") && !t.knows("two"));
    }

    #[test]
    fn with_both_refused_nothing_is_left() {
        let (mut t, t0) = (Trouble::default(), Instant::now());
        t.ended(Dda, End::Refused, true, false, t0);
        t.ended(Wgc, End::Refused, true, false, t0 + secs(5));
        assert_eq!(t.order(Dda, t0 + secs(6)), []);
        assert_eq!(t.order(Dda, t0 + secs(61)), [Dda]);
    }

    #[test]
    fn a_changed_resolution_is_no_failure() {
        let (mut t, t0) = (Trouble::default(), Instant::now());
        for n in 0..100 {
            assert_eq!(t.ended(Dda, End::Lost, true, false, t0 + secs(n)), Next::OpenAgain);
        }
        assert_eq!(t.order(Dda, t0 + secs(100)), [Dda, Wgc]);
    }

    #[test]
    fn a_capture_that_is_lost_before_its_first_picture_waits_and_then_gives_way() {
        let (mut t, t0) = (Trouble::default(), Instant::now());
        assert_eq!(t.ended(Dda, End::Lost, false, false, t0), Next::Wait);
        assert_eq!(t.ended(Dda, End::Lost, false, false, t0 + secs(2)), Next::Wait);
        assert_eq!(t.ended(Dda, End::Lost, false, true, t0 + secs(900)), Next::Wait, "the screen is locked");
        assert_eq!(t.ended(Dda, End::Lost, false, false, t0 + secs(900)), Next::OtherMethod);
        t.picture_came();
        assert_eq!(t.ended(Wgc, End::Lost, false, false, t0 + secs(2000)), Next::Wait, "a new trouble has its own time");
    }

    #[test]
    fn a_capture_without_a_picture_gives_way_once() {
        let (mut t, t0) = (Trouble::default(), Instant::now());
        assert!(!t.leave(Wgc, Some(Duration::from_millis(1900)), false, t0));
        assert!(!t.leave(Wgc, None, false, t0));
        assert!(t.leave(Wgc, Some(secs(2)), false, t0));
        assert!(!t.leave(Dda, Some(secs(2)), false, t0 + secs(4)), "there is no other way");
        assert_eq!(t.order(Wgc, t0 + secs(4)), [Dda]);
    }

    #[test]
    fn graphics_capture_gives_way_to_a_game_that_owns_the_screen() {
        let (mut t, t0) = (Trouble::default(), Instant::now());
        assert!(!t.leave(Dda, None, true, t0));
        assert!(t.leave(Wgc, None, true, t0));
        let mut t = Trouble::default();
        t.refuse(Dda, t0);
        assert!(!t.leave(Wgc, None, true, t0));
    }
}
