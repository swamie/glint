#[derive(Default)]
pub struct ClipPause(Option<String>);

impl ClipPause {
    pub fn began(&mut self, run: &str, clipping: bool) -> bool {
        if clipping {
            self.0 = Some(run.into());
        }
        clipping
    }
    pub fn ended(&mut self, run: &str, clipping: bool) -> bool {
        if self.0.as_deref() != Some(run) {
            return false;
        }
        self.0 = None;
        !clipping
    }
    pub fn forget(&mut self) {
        self.0 = None;
    }
    pub fn wanted(&self, clipping: bool) -> bool {
        clipping || self.0.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Pc {
        pause: ClipPause,
        on: bool,
    }
    impl Pc {
        fn new(on: bool) -> Pc {
            Pc { pause: ClipPause::default(), on }
        }
        fn begin(&mut self, run: &str) {
            if self.pause.began(run, self.on) {
                self.on = false;
            }
        }
        fn end(&mut self, run: &str) {
            if self.pause.ended(run, self.on) {
                self.on = true;
            }
        }
        fn key(&mut self) {
            self.pause.forget();
            self.on = !self.on;
        }
    }

    #[test]
    fn clipping_comes_back_after_the_run_it_was_paused_for() {
        let mut pc = Pc::new(true);
        for _ in 0..2 {
            pc.begin("recording/live");
            assert!(!pc.on && pc.pause.wanted(pc.on));
            pc.end("recording/devices");
            assert!(!pc.on, "another process of the plugin ended");
            pc.end("recording/live");
            assert!(pc.on);
        }
        pc.key();
        pc.end("recording/live");
        assert!(!pc.on, "an end that comes twice");
    }

    #[test]
    fn a_pause_by_hand_stays() {
        let mut pc = Pc::new(false);
        pc.begin("r");
        assert!(!pc.pause.wanted(pc.on));
        pc.end("r");
        assert!(!pc.on, "paused before the run");
        let mut pc = Pc::new(true);
        pc.begin("r");
        pc.key();
        assert!(pc.on, "switched on during the run");
        pc.end("r");
        assert!(pc.on);
        pc.begin("r");
        pc.key();
        pc.key();
        pc.end("r");
        assert!(!pc.on, "switched on and off during the run");
        let mut pc = Pc::new(true);
        pc.key();
        pc.end("r");
        assert!(!pc.on, "a run that asked for no pause");
    }

    #[test]
    fn quitting_starts_nothing() {
        let mut pc = Pc::new(true);
        pc.begin("r");
        assert!(pc.pause.wanted(pc.on), "a restart for an update clips again");
        pc.pause.forget();
        pc.end("r");
        assert!(!pc.on);
    }
}
