use crate::util;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const CANCELLED: &str = "Cancelled";

pub const STALL_SECS: u64 = 300;

pub const DISK_FULL: &str = "The drive is full. Free some space and try again.";

pub fn disk_full(said: &str) -> bool {
    said.contains("No space left on device") || said.contains("Disk quota exceeded")
}

pub fn failure(status: ExitStatus, stderr: &[u8]) -> String {
    if disk_full(&String::from_utf8_lossy(stderr)) {
        return DISK_FULL.into();
    }
    let tail = util::last_lines(stderr, 2);
    if tail.is_empty() { format!("ffmpeg stopped with exit code {}", status.code().unwrap_or(-1)) } else { tail }
}

/// Older ffmpegs want a longer queue on a live input. ffmpeg 9.1 refuses the whole command line for
/// "-thread_queue_size" before an input: there it is an output option only, and its help says so.
fn queues_inputs(ffmpeg: &Path) -> bool {
    type Seen = ((PathBuf, Option<std::time::SystemTime>), bool);
    static CACHE: Mutex<Option<Seen>> = Mutex::new(None);
    let key = (ffmpeg.to_path_buf(), std::fs::metadata(ffmpeg).and_then(|m| m.modified()).ok());
    if let Some((_, takes)) = CACHE.lock().unwrap().as_ref().filter(|(k, _)| *k == key) {
        return *takes;
    }
    let help = util::hidden_cmd(ffmpeg).args(["-hide_banner", "-h", "long"]).stdin(Stdio::null()).stderr(Stdio::null()).output();
    let takes = help.is_ok_and(|o| help_queues_inputs(&String::from_utf8_lossy(&o.stdout)));
    util::log(&format!("ffmpeg: takes a queue size for an input: {takes}"));
    *CACHE.lock().unwrap() = Some((key, takes));
    takes
}

fn help_queues_inputs(help: &str) -> bool {
    help.lines().any(|l| l.trim_start().starts_with("-thread_queue_size") && l.contains("demuxer"))
}

fn without_queue_size(args: Vec<String>) -> Vec<String> {
    let mut args = args.into_iter();
    let mut out = Vec::with_capacity(args.len());
    while let Some(a) = args.next() {
        if a == "-thread_queue_size" {
            args.next();
        } else {
            out.push(a);
        }
    }
    out
}

/// Starts raw sound at `secs` on the output's clock, whatever the version (`raw_sound_later`).
pub fn sound_later(secs: &str) -> String {
    format!("asetpts=PTS+{secs}/TB")
}

/// ffmpeg 9.1 forgets "-itsoffset" when it decodes raw sound, so the sound starts at 0 and the picture
/// comes later by the whole offset. A filter moves the sound instead. Copied sound keeps its offset.
fn raw_sound_later(mut args: Vec<String>) -> Vec<String> {
    let Some(at) = args.iter().position(|a| a == "-itsoffset") else { return args };
    let input = args[..at].iter().filter(|a| *a == "-i").count();
    let own = args[..at].iter().rposition(|a| a == "-i").map_or(0, |i| i + 2);
    let copied = args.windows(2).any(|w| w[0] == "-c:a" && w[1] == "copy");
    if copied || at + 1 >= args.len() || !args[own..at].iter().any(|a| a == "s16le") {
        return args;
    }
    let later = sound_later(&args[at + 1]);
    args.drain(at..at + 2);
    let sound = format!("[{input}:a]");
    if let Some(graph) = args.iter().position(|a| a == "-filter_complex").and_then(|i| args.get_mut(i + 1)).filter(|g| g.contains(&sound)) {
        *graph = graph.replace(&sound, &format!("{sound}{later},"));
    } else if let Some(i) = args.iter().position(|a| a == "-c:a") {
        args.splice(i..i, ["-af".to_string(), later]);
    }
    args
}

/// A live command line as the installed ffmpeg takes it.
pub fn live_args(ffmpeg: &Path, args: Vec<String>) -> Vec<String> {
    let args = raw_sound_later(args);
    if queues_inputs(ffmpeg) { args } else { without_queue_size(args) }
}

const WINDOWS_LINE_LIMIT: usize = 32_767;
const ROOM_FOR_A_LONGER_OUTPUT_NAME: usize = 767;
pub const LINE_MAX: usize = WINDOWS_LINE_LIMIT - ROOM_FOR_A_LONGER_OUTPUT_NAME;

pub fn line_len(program: &Path, args: &[String]) -> usize {
    args.iter().map(|a| a.len() + 3).sum::<usize>() + program.as_os_str().len() + 3
}

pub struct TempGraphFile(PathBuf);

impl Drop for TempGraphFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn graph_too_long_for_the_line(program: &Path, args: &[String]) -> Option<usize> {
    let option = args.iter().position(|a| a == "-filter_complex").filter(|&i| i + 1 < args.len())?;
    let long = if cfg!(windows) { line_len(program, args) > LINE_MAX } else { args[option + 1].len() > 120_000 };
    long.then_some(option)
}

pub fn line_len_without_a_long_graph(program: &Path, args: &[String]) -> usize {
    let graph = graph_too_long_for_the_line(program, args).map_or(0, |option| args[option + 1].len());
    line_len(program, args) - graph
}

pub fn graph_off_the_line(program: &Path, mut args: Vec<String>) -> Result<(Vec<String>, Option<TempGraphFile>), String> {
    // ffmpeg knows `-/filter_complex` since version 7: a graph that fits stays on the line for the older ones.
    let Some(i) = graph_too_long_for_the_line(program, &args) else { return Ok((args, None)) };
    let dir = util::tmp_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("graph-{}.txt", util::new_id()));
    std::fs::write(&path, &args[i + 1]).map_err(|e| e.to_string())?;
    args[i] = "-/filter_complex".into();
    args[i + 1] = path.to_string_lossy().into_owned();
    Ok((args, Some(TempGraphFile(path))))
}

pub type Stop<'a> = &'a (dyn Fn() -> bool + Sync);

pub fn run(ffmpeg: &Path, args: &[String], expected: f64, cancel: &AtomicBool, on_frac: &mut dyn FnMut(f64)) -> Result<String, String> {
    run_until(ffmpeg, args, expected, &|| cancel.load(Ordering::SeqCst), on_frac)
}

pub fn run_until(ffmpeg: &Path, args: &[String], expected: f64, stop: Stop, on_frac: &mut dyn FnMut(f64)) -> Result<String, String> {
    let Some(dest) = args.last().map(std::path::PathBuf::from).filter(|p| p.is_absolute()) else {
        return run_as_is(ffmpeg, args, expected, stop, on_frac);
    };
    let staged = crate::cfa::stage(&dest);
    if staged == dest {
        return run_as_is(ffmpeg, args, expected, stop, on_frac).map_err(|e| crate::cfa::explain(e, &dest));
    }
    let mut own = args.to_vec();
    if let Some(last) = own.last_mut() {
        *last = staged.to_string_lossy().into_owned();
    }
    let done = run_as_is(ffmpeg, &own, expected, stop, on_frac).and_then(|said| crate::cfa::land(&staged, &dest).map(|_| said).map_err(|_| crate::cfa::BLOCKED.to_string()));
    if done.is_err() {
        let _ = std::fs::remove_file(&staged);
    }
    done
}

fn kill(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn wait_for_exit(child: &mut Child, stop: Stop) -> Result<ExitStatus, String> {
    loop {
        if stop() {
            kill(child);
            return Err(CANCELLED.into());
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => thread::sleep(Duration::from_millis(5)),
            Err(e) => return Err(format!("ffmpeg failed: {e}")),
        }
    }
}

pub fn output(cmd: &mut Command, stop: Stop) -> Result<(ExitStatus, Vec<u8>), String> {
    if stop() {
        return Err(CANCELLED.into());
    }
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    util::track_child(&child);
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    if let Some(mut out) = child.stdout.take() {
        thread::spawn(move || {
            let mut said = Vec::new();
            let _ = out.read_to_end(&mut said);
            let _ = tx.send(said);
        });
    }
    let said = loop {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Err(mpsc::RecvTimeoutError::Timeout) if stop() => {
                kill(&mut child);
                return Err(CANCELLED.into());
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            said => break said.unwrap_or_default(),
        }
    };
    Ok((wait_for_exit(&mut child, stop)?, said))
}

/// How long nothing came while this loop really ran. A clock alone goes on while the PC sleeps, and a healthy
/// ffmpeg looks stuck to the first turn after waking.
pub struct Quiet {
    lasted: Duration,
    turn: Instant,
}

impl Quiet {
    pub fn new() -> Quiet {
        Quiet { lasted: Duration::ZERO, turn: Instant::now() }
    }
    pub fn moved(&mut self) {
        self.lasted = Duration::ZERO;
    }
    pub fn turn(&mut self) -> Duration {
        self.turn_at(Instant::now())
    }
    fn turn_at(&mut self, now: Instant) -> Duration {
        self.lasted += now.duration_since(self.turn).min(Duration::from_secs(1));
        self.turn = now;
        self.lasted
    }
}

/// Keeps the PC from falling asleep by itself while this lives, on the thread that made it.
pub struct StayAwake;

#[cfg(windows)]
fn thread_needs(state: u32) {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
    }
    unsafe { SetThreadExecutionState(state) };
}
#[cfg(not(windows))]
fn thread_needs(_: u32) {}

const ES_CONTINUOUS: u32 = 0x8000_0000;
const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;

/// For the thread that calls it, until it calls again or ends.
pub fn keep_awake(system: bool, display: bool) {
    thread_needs(ES_CONTINUOUS | if system { ES_SYSTEM_REQUIRED } else { 0 } | if display { ES_DISPLAY_REQUIRED } else { 0 });
}

impl StayAwake {
    pub fn new() -> StayAwake {
        keep_awake(true, false);
        StayAwake
    }
    /// A screen that is off gives a capture no picture.
    pub fn with_the_screen() -> StayAwake {
        keep_awake(true, true);
        StayAwake
    }
}

impl Drop for StayAwake {
    fn drop(&mut self) {
        keep_awake(false, false);
    }
}

fn run_as_is(ffmpeg: &Path, args: &[String], expected: f64, stop: Stop, on_frac: &mut dyn FnMut(f64)) -> Result<String, String> {
    let mut child = util::hidden_cmd_export(ffmpeg)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start ffmpeg: {e}"))?;
    util::track_child(&child);
    // Drained on its own thread so a chatty stderr can never block ffmpeg while we read progress.
    let err_reader = child.stderr.take().map(|mut err| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err.read_to_end(&mut buf);
            buf
        })
    });
    let (tx, rx) = mpsc::channel::<f64>();
    if let Some(out) = child.stdout.take() {
        thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let line = line.trim();
                let secs = line
                    .strip_prefix("out_time_us=")
                    .and_then(|v| v.trim().parse::<f64>().ok())
                    .map(|us| us / 1e6)
                    .or_else(|| line.strip_prefix("t=").and_then(|v| v.trim().parse::<f64>().ok()));
                if let Some(secs) = secs {
                    if tx.send(secs).is_err() {
                        return;
                    }
                }
            }
        });
    }
    let stall = Duration::from_secs(STALL_SECS);
    let mut at = f64::NAN;
    let mut quiet = Quiet::new();
    let _awake = StayAwake::new();
    loop {
        if stop() {
            kill(&mut child);
            return Err(CANCELLED.into());
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(t) => {
                if t != at {
                    at = t;
                    quiet.moved();
                }
                if expected > 0.0 && t.is_finite() {
                    on_frac((t / expected).clamp(0.0, 1.0));
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        // After its last frame ffmpeg rewrites the whole file (+faststart) and reports nothing.
        let finishing = expected > 0.0 && at >= expected - 1.0;
        if quiet.turn() >= if finishing { stall * 6 } else { stall } {
            kill(&mut child);
            let stderr = err_reader.and_then(|h| h.join().ok()).unwrap_or_default();
            util::log(&format!("ffmpeg made no progress for {STALL_SECS} s and was ended; it said: {}", util::last_lines(&stderr, 4)));
            return Err(format!("ffmpeg stopped making progress for {} minutes, so it was ended. The log has its last words.", STALL_SECS / 60));
        }
    }
    let status = wait_for_exit(&mut child, stop)?;
    let stderr = err_reader.and_then(|h| h.join().ok()).unwrap_or_default();
    if status.success() {
        Ok(String::from_utf8_lossy(&stderr).into_owned())
    } else {
        Err(failure(status, &stderr))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_whose_output_is_not_needed_any_more_is_ended() {
        let mut waits = util::hidden_cmd(Path::new(if cfg!(windows) { "ping" } else { "sleep" }));
        waits.args(if cfg!(windows) { ["-n", "20", "127.0.0.1"].as_slice() } else { ["20"].as_slice() });
        let began = Instant::now();
        let got = output(&mut waits, &|| began.elapsed() > Duration::from_millis(300));
        assert_eq!(got.unwrap_err(), CANCELLED);
        assert!(began.elapsed() < Duration::from_secs(5), "{:?}", began.elapsed());
        assert_eq!(output(&mut Command::new("no-such-program"), &|| true).unwrap_err(), CANCELLED, "nothing is started after that");
    }

    #[test]
    fn a_full_drive_is_known_by_what_ffmpeg_says() {
        assert!(disk_full("[vf#0:0] Terminating thread with return code -28 (No space left on device)\n[out#0/mp4] Nothing was written into output file"));
        assert!(disk_full("[out#0/mp4] Error writing trailer: Disk quota exceeded"));
        assert!(!disk_full("[h264_nvenc] OpenEncodeSessionEx failed: out of memory (10)"));
        assert!(!disk_full(DISK_FULL) && !disk_full(""));
    }

    #[test]
    fn time_asleep_is_not_time_without_progress() {
        let start = Instant::now();
        let at = |ms: u64| start + Duration::from_millis(ms);
        let mut quiet = Quiet { lasted: Duration::ZERO, turn: start };
        assert_eq!(quiet.turn_at(at(200)), Duration::from_millis(200));
        assert_eq!(quiet.turn_at(at(3_600_200)), Duration::from_millis(1200), "an hour asleep counts as a second");
        quiet.moved();
        assert_eq!(quiet.turn_at(at(3_600_400)), Duration::from_millis(200));
        let hung = (1..=300u64).map(|n| quiet.turn_at(at(3_600_400 + n * 200))).last();
        assert_eq!(hung, Some(Duration::from_millis(60_200)), "a stuck ffmpeg is still found in time");
    }

    #[test]
    fn the_queue_size_goes_when_ffmpeg_refuses_it_before_an_input() {
        assert!(help_queues_inputs("-thread_queue_size  set the maximum number of queued packets from the demuxer"));
        assert!(!help_queues_inputs("-thread_queue_size  set the maximum number of queued packets per stream on the muxer"));
        let args = util::sv(&["-thread_queue_size", "1024", "-f", "mpegts", "-i", "pipe:0", "-thread_queue_size", "4096", "-i", "b", "out"]);
        assert_eq!(without_queue_size(args), util::sv(&["-f", "mpegts", "-i", "pipe:0", "-i", "b", "out"]));
    }

    #[test]
    fn raw_sound_is_moved_by_a_filter() {
        let line = |rest: &str| raw_sound_later(format!("-f s16le -itsoffset 7.250 -i pipe:0 -f mpegts -i video -map 1:v {rest}").split(' ').map(String::from).collect()).join(" ");
        let input = "-f s16le -i pipe:0 -f mpegts -i video -map 1:v";
        assert_eq!(line("-map 0:a -c:a aac out"), format!("{input} -map 0:a -af asetpts=PTS+7.250/TB -c:a aac out"));
        assert_eq!(line("-filter_complex [0:a]asplit=2[s0][s1] -c:a aac out"), format!("{input} -filter_complex [0:a]asetpts=PTS+7.250/TB,asplit=2[s0][s1] -c:a aac out"));
        assert!(line("-map 0:a -c:a copy -f null -").contains("-itsoffset 7.250"));
        let wav = util::sv(&["-itsoffset", "2", "-i", "a.wav", "-c:a", "aac", "out"]);
        assert_eq!(raw_sound_later(wav.clone()), wav);
    }
}
