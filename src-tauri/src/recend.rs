//! What both kinds of recording (`longrec.rs`, `live.rs`) and a stream share about an end that nobody asked for.
use crate::ffrun::{self, Quiet};
use crate::settings::Settings;
use std::path::Path;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

pub const LOW: &str = "The drive is almost full";
pub const STALLED: &str = "The drive does not respond";
pub const BROKE: &str = "Something went wrong inside Glint";

const LOW_BYTES: u64 = 200 << 20;
const STALL: Duration = Duration::from_secs(60);

/// The one place that tells the player that a recording or a stream ended by itself or could not begin. He may be in a
/// game with Glint's window closed, so he hears it. The page tells the reason when he sees it next (`recFailed`).
pub fn by_itself(s: &Settings) {
    // Windows ends ffmpeg before Glint when it shuts down.
    if !crate::session::ending() {
        crate::sound::play_ended(s);
    }
}

/// ffmpeg's own words, where they say what the player can do something about.
pub fn reason(why: String, said: &str) -> String {
    if ffrun::disk_full(said) { ffrun::DISK_FULL.into() } else { why }
}

/// A panic in `work` becomes a reason like any other, so that what has to follow the work still does.
pub fn guarded<T>(work: impl FnOnce() -> T) -> Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).map_err(|_| BROKE.to_string())
}

fn is_low(free: Option<u64>) -> bool {
    free.is_some_and(|f| f < LOW_BYTES)
}

pub fn room_in(dir: &Path) -> Result<(), String> {
    if is_low(crate::spill::free_space(dir)) { Err(LOW.into()) } else { Ok(()) }
}

/// Looks at the drive for as long as this lives, on a thread of its own: a drive that stalls does not answer.
pub struct Room(Arc<AtomicBool>);

impl Room {
    pub fn watch(dir: &Path) -> Room {
        let dir = dir.to_path_buf();
        Room::ask(move || crate::spill::free_space(&dir), Duration::from_secs(2))
    }
    fn ask(free: impl Fn() -> Option<u64> + Send + 'static, every: Duration) -> Room {
        let low = Arc::new(AtomicBool::new(false));
        let seen = Arc::downgrade(&low);
        std::thread::spawn(move || {
            while seen.strong_count() > 0 {
                if is_low(free()) {
                    if let Some(low) = seen.upgrade() {
                        low.store(true, Ordering::SeqCst);
                    }
                    return;
                }
                std::thread::sleep(every);
            }
        });
        Room(low)
    }
    pub fn low(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// What ffmpeg took so far, and whether it is being given something right now.
#[derive(Default)]
pub struct Taken {
    pieces: AtomicUsize,
    giving: AtomicBool,
}

impl Taken {
    pub fn give(&self, to: &mut impl std::io::Write, piece: &[u8]) -> bool {
        self.giving.store(true, Ordering::SeqCst);
        let took = to.write_all(piece).is_ok();
        self.giving.store(false, Ordering::SeqCst);
        self.pieces.fetch_add(took as usize, Ordering::SeqCst);
        took
    }
}

/// Knows an ffmpeg that neither takes what it is given nor ends: only killing it lets go of a recording then.
pub struct Stall {
    taken: Arc<Taken>,
    seen: usize,
    quiet: Quiet,
    most: Duration,
}

impl Stall {
    pub fn of(taken: Arc<Taken>) -> Stall {
        Stall { taken, seen: 0, quiet: Quiet::new(), most: STALL }
    }
    /// `ending`: nothing more comes, so ffmpeg has to end.
    pub fn over(&mut self, ending: bool) -> bool {
        let pieces = self.taken.pieces.load(Ordering::SeqCst);
        if pieces != self.seen || !(ending || self.taken.giving.load(Ordering::SeqCst)) {
            self.seen = pieces;
            self.quiet.moved();
        }
        self.quiet.turn() >= self.most
    }
    /// Waits until ffmpeg and the thread that writes to it have ended. True when ffmpeg had to be killed for that:
    /// before the thread is waited for, which may sit in a pipe that nobody reads.
    pub fn kills<T>(&mut self, ffmpeg: &mut Child, writer: &JoinHandle<T>, ending: impl Fn() -> bool) -> bool {
        while !writer.is_finished() || ffmpeg.try_wait().ok().flatten().is_none() {
            if self.over(ending()) {
                let _ = ffmpeg.kill();
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::Stdio;
    use std::time::Instant;

    fn until(what: impl Fn() -> bool) -> bool {
        let began = Instant::now();
        while !what() && began.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(5));
        }
        what()
    }

    #[test]
    fn a_drive_that_fills_up_is_seen_and_one_that_does_not_answer_is_not_waited_for() {
        let free = Arc::new(std::sync::atomic::AtomicU64::new(LOW_BYTES));
        let asked = free.clone();
        let room = Room::ask(move || Some(asked.load(Ordering::SeqCst)), Duration::from_millis(5));
        std::thread::sleep(Duration::from_millis(50));
        assert!(!room.low());
        free.store(LOW_BYTES - 1, Ordering::SeqCst);
        assert!(until(|| room.low()));
        let began = Instant::now();
        let silent = Room::ask(|| { std::thread::sleep(Duration::from_secs(5)); Some(0) }, Duration::ZERO);
        assert!(!silent.low() && began.elapsed() < Duration::from_secs(1));
        assert!(!is_low(None), "a drive that does not say is no reason to stop");
    }

    #[test]
    fn a_full_drive_is_told_in_words_the_player_understands() {
        let said = "[out#0/mp4 @ 0x1] Error writing trailer: No space left on device\nConversion failed!";
        assert_eq!(reason("ffmpeg ended".into(), said), ffrun::DISK_FULL);
        assert_eq!(reason("ffmpeg ended".into(), "Conversion failed!"), "ffmpeg ended");
    }

    #[test]
    fn a_panic_is_a_reason_like_any_other() {
        assert_eq!(guarded(|| 7), Ok(7));
        assert_eq!(guarded(|| -> u8 { panic!("on purpose, for the test") }), Err(BROKE.to_string()));
    }

    #[test]
    fn an_ffmpeg_that_neither_reads_nor_ends_is_killed_and_its_writer_let_go() {
        let mut cmd = crate::util::hidden_cmd(Path::new(if cfg!(windows) { "ping" } else { "sleep" }));
        cmd.args(if cfg!(windows) { ["-n", "30", "127.0.0.1"].as_slice() } else { ["30"].as_slice() });
        let mut hangs = cmd.stdin(Stdio::piped()).stdout(Stdio::null()).spawn().unwrap();
        let mut stdin = hangs.stdin.take().unwrap();
        let taken = Arc::new(Taken::default());
        let mut stall = Stall { most: Duration::from_millis(400), ..Stall::of(taken.clone()) };
        let writer = std::thread::spawn(move || while taken.give(&mut stdin, &[0; 1 << 20]) {});
        let began = Instant::now();
        assert!(stall.kills(&mut hangs, &writer, || false), "nobody has to stop it first");
        writer.join().unwrap();
        hangs.wait().unwrap();
        assert!(began.elapsed() < Duration::from_secs(10), "{:?}", began.elapsed());
    }

    #[test]
    fn a_still_picture_is_no_stall_and_an_end_that_never_comes_is_one() {
        let taken = Arc::new(Taken::default());
        let mut stall = Stall { most: Duration::from_millis(60), ..Stall::of(taken.clone()) };
        let mut over = |ending: bool, work: &dyn Fn()| (0..30).any(|_| { work(); std::thread::sleep(Duration::from_millis(5)); stall.over(ending) });
        assert!(!over(false, &|| {}), "nothing to write");
        assert!(!over(true, &|| assert!(taken.give(&mut std::io::sink().by_ref(), b"x"))), "slow, but it takes all");
        assert!(over(true, &|| {}));
    }
}
