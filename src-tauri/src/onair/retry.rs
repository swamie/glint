//! When a platform is tried again, and when that makes no sense.
use std::time::Duration;

/// Why a connection could not be made or ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// The name was not found: no internet, or a wrong address.
    Dns,
    /// No answer, or refused before RTMP began.
    Unreachable,
    Tls,
    /// The server said no to the key or the account.
    Refused,
    /// It hung up right after the key, without a word: most servers' answer to a wrong key.
    HungUp,
    /// It hung up in the middle of the stream.
    Closed,
    /// It took nothing for several seconds.
    Stalled,
    /// What it said was not RTMP.
    Strange,
}

impl Why {
    pub fn code(self) -> &'static str {
        match self {
            Why::Dns => "dns",
            Why::Unreachable => "unreachable",
            Why::Tls => "tls",
            Why::Refused => "refused",
            Why::HungUp => "hung-up",
            Why::Closed => "closed",
            Why::Stalled => "stalled",
            Why::Strange => "strange",
        }
    }
}

/// At once, after 1, 2, 3 and 5 seconds, then every 5. `chance` (0 to 1) moves the later ones by up to a
/// second, so that not every Glint knocks at the same moment after a platform's own outage.
pub fn wait(tries: usize, chance: f64) -> Duration {
    match tries {
        0 => Duration::ZERO,
        1..=3 => Duration::from_secs(tries as u64),
        _ => Duration::from_secs_f64(4.0 + 2.0 * chance.clamp(0.0, 1.0)),
    }
}

/// Counts for one platform. It was live for good once it held for `STEADY`.
#[derive(Debug, Default, Clone)]
pub struct Tries {
    pub count: usize,
    ever_live: bool,
    said_no: usize,
    hung_up: usize,
}

pub const STEADY: Duration = Duration::from_secs(8);
/// A platform can hold on to the connection that broke and refuse a second one meanwhile.
const OLD_ONE_IS_GONE: Duration = Duration::from_secs(100);

#[derive(Debug, PartialEq)]
pub enum Next {
    After(Duration),
    /// A try would end the same way.
    Hopeless,
    /// The time the player gave it is over.
    TooLong,
}

impl Tries {
    /// `held`: how long the last connection sent the stream. `gone`: since when there is no stream there.
    pub fn next(&mut self, why: Why, held: Duration, gone: Duration, limit: Option<Duration>, chance: f64) -> Next {
        if held >= STEADY {
            *self = Tries { ever_live: true, ..Tries::default() };
        }
        // What it says meanwhile is about the old connection, not about the key.
        let patient = self.ever_live && gone < OLD_ONE_IS_GONE;
        match why {
            _ if patient => {}
            Why::Refused => self.said_no += 1,
            Why::HungUp => self.hung_up += 1,
            // Some take the stream, look at the key, and only then hang up.
            Why::Closed if !self.ever_live && !held.is_zero() => self.hung_up += 1,
            _ => {}
        }
        let no = matches!(why, Why::Refused | Why::HungUp | Why::Closed);
        if no && (self.said_no >= 2 || (!self.ever_live && self.hung_up >= 4)) {
            return Next::Hopeless;
        }
        if limit.is_some_and(|l| gone >= l) {
            return Next::TooLong;
        }
        let after = wait(self.count, chance);
        self.count += 1;
        Next::After(after)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIVE_MINUTES: Option<Duration> = Some(Duration::from_secs(300));

    /// The seconds at which it tries again after a loss, when each try takes `each` seconds and fails.
    fn run(t: &mut Tries, why: Why, held: u64, each: f64, limit: Option<Duration>) -> (Vec<f64>, Next) {
        let (mut at, mut all, mut held) = (0.0, Vec::new(), Duration::from_secs(held));
        loop {
            match t.next(why, held, Duration::from_secs_f64(at), limit, 0.5) {
                Next::After(d) => at += d.as_secs_f64(),
                end => return (all, end),
            }
            all.push(at);
            at += each;
            held = Duration::ZERO;
            if all.len() > 500 {
                return (all, Next::After(Duration::ZERO));
            }
        }
    }

    #[test]
    fn it_tries_at_once_and_then_often_for_the_whole_time() {
        let (at, end) = run(&mut Tries::default(), Why::Unreachable, 3600, 0.0, FIVE_MINUTES);
        assert_eq!(at[..6], [0.0, 1.0, 3.0, 6.0, 11.0, 16.0]);
        assert_eq!(end, Next::TooLong);
        assert!(at.last().unwrap() >= &295.0 && at.windows(2).all(|w| w[1] - w[0] <= 6.0));
    }

    #[test]
    fn no_internet_at_the_start_gets_the_same_patience() {
        for why in [Why::Dns, Why::Unreachable, Why::Tls, Why::Stalled, Why::Closed, Why::Strange] {
            let (at, end) = run(&mut Tries::default(), why, 0, 0.0, FIVE_MINUTES);
            assert!(end == Next::TooLong && at.len() > 50, "{why:?}");
        }
    }

    #[test]
    fn a_wrong_key_is_not_tried_for_minutes() {
        assert_eq!(run(&mut Tries::default(), Why::Refused, 0, 0.2, FIVE_MINUTES).1, Next::Hopeless);
        let (at, end) = run(&mut Tries::default(), Why::HungUp, 0, 0.2, FIVE_MINUTES);
        assert!(end == Next::Hopeless && at.last().unwrap() < &10.0);
    }

    #[test]
    fn a_platform_that_takes_the_stream_and_soon_hangs_up_is_not_tried_for_minutes() {
        let mut t = Tries::default();
        let mut tries = 0;
        while let Next::After(_) = t.next(Why::Closed, Duration::from_secs(2), Duration::from_secs(tries * 5), FIVE_MINUTES, 0.5) {
            tries += 1;
        }
        assert_eq!(tries, 3);
    }

    #[test]
    fn a_platform_that_still_holds_the_broken_connection_is_not_taken_for_a_wrong_key() {
        let (at, end) = run(&mut Tries::default(), Why::Refused, 3600, 0.2, FIVE_MINUTES);
        assert!(end == Next::Hopeless && (100.0..110.0).contains(at.last().unwrap()), "{at:?}");
        assert_eq!(run(&mut Tries::default(), Why::HungUp, 3600, 0.2, FIVE_MINUTES).1, Next::TooLong);
    }

    #[test]
    fn a_refusal_early_in_an_outage_does_not_end_a_longer_one() {
        let mut t = Tries::default();
        let after = |t: &mut Tries, why, held: u64, gone: u64| t.next(why, Duration::from_secs(held), Duration::from_secs(gone), None, 0.5);
        after(&mut t, Why::Closed, 60, 0);
        for gone in [1, 3, 9] {
            assert!(matches!(after(&mut t, Why::Refused, 0, gone), Next::After(_)));
        }
        for why in [Why::Dns, Why::Unreachable, Why::Stalled, Why::Tls] {
            assert!(matches!(after(&mut t, why, 0, 140), Next::After(_)), "{why:?}");
        }
        assert!(matches!(after(&mut t, Why::Refused, 0, 150), Next::After(_)));
        assert!(matches!(after(&mut t, Why::Dns, 0, 155), Next::After(_)));
        assert_eq!(after(&mut t, Why::Refused, 0, 160), Next::Hopeless);
    }

    #[test]
    fn without_a_limit_it_never_gives_up() {
        assert!(matches!(run(&mut Tries::default(), Why::Unreachable, 0, 0.0, None).1, Next::After(_)));
    }

    #[test]
    fn a_connection_that_held_starts_the_count_again() {
        let mut t = Tries::default();
        run(&mut t, Why::Closed, 60, 0.0, Some(Duration::from_secs(60)));
        assert!(t.count > 5);
        assert_eq!(t.next(Why::Closed, Duration::from_secs(9), Duration::ZERO, FIVE_MINUTES, 0.5), Next::After(Duration::ZERO));
    }
}
