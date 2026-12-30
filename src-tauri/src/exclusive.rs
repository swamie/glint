//! When a monitor's capture has to change over to Desktop Duplication because a game has the screen to itself.
//!
//! Graphics Capture reads the compositor, and a game in exclusive fullscreen goes around it: no picture comes and no
//! error either. What Windows says ("a Direct3D game runs full screen") is not enough, since it says so for games
//! that Graphics Capture sees well, too.
use std::time::{Duration, Instant};

const STILL: Duration = Duration::from_secs(3);
/// A game that is left for a moment comes back, and each change costs a second of picture.
const HOLD: Duration = Duration::from_secs(4);

#[derive(Default)]
pub struct Exclusive {
    on: bool,
    pictures: u64,
    came: Option<Instant>,
    took: Option<Instant>,
    left: Option<Instant>,
}

impl Exclusive {
    /// `has_screen`: such a game is in front and covers this monitor. `pictures`: how many the capture gave so far.
    /// True while Desktop Duplication is needed.
    pub fn look(&mut self, now: Instant, has_screen: bool, pictures: u64) -> bool {
        if self.came.is_none() || pictures != self.pictures {
            (self.pictures, self.came) = (pictures, Some(now));
        }
        if !has_screen {
            self.took = None;
        }
        let since = self.came.max(has_screen.then(|| *self.took.get_or_insert(now)));
        if self.on {
            if has_screen {
                self.left = None;
            } else if now - *self.left.get_or_insert(now) >= HOLD {
                *self = Exclusive::default();
            }
        } else if has_screen && since.is_some_and(|t| now - t >= STILL) {
            (self.on, self.left) = (true, None);
        }
        self.on
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Looks once a second: (a game has the screen, pictures so far) and what comes out.
    fn run(steps: &[(bool, u64)]) -> Vec<bool> {
        let (mut e, t0) = (Exclusive::default(), Instant::now());
        steps.iter().enumerate().map(|(i, (full, n))| e.look(t0 + Duration::from_secs(i as u64), *full, *n)).collect()
    }

    #[test]
    fn only_a_game_that_stops_the_pictures_changes_it() {
        assert_eq!(run(&[(true, 60), (true, 120), (true, 180), (true, 240), (true, 300)]), [false; 5], "a game that is seen");
        assert_eq!(run(&[(false, 60), (false, 60), (false, 60), (false, 60), (false, 60)]), [false; 5], "a still desktop");
        assert_eq!(run(&[(false, 60), (true, 90), (true, 90), (true, 90), (true, 90), (true, 150)]), [false, false, false, false, true, true]);
        assert_eq!(run(&[(false, 9), (false, 9), (false, 9), (false, 9), (true, 9), (true, 9), (true, 70)]), [false; 7], "the desktop stood still before the game came");
    }

    #[test]
    fn it_goes_back_once_the_game_is_left_for_good() {
        let on = [(true, 9), (true, 9), (true, 9), (true, 9)];
        let after = |more: &[(bool, u64)]| run(&[&on[..], more].concat())[4..].to_vec();
        assert_eq!(after(&[(false, 20), (false, 30), (true, 40), (false, 50)]), [true; 4], "left for a moment");
        assert_eq!(after(&[(false, 20), (false, 30), (false, 40), (false, 50), (false, 60), (true, 70)]), [true, true, true, true, false, false]);
    }
}
