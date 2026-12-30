//! A window that never stops giving pictures.
//!
//! Graphics Capture sends nothing while a window stands still, and ffmpeg's `overlay` waits for the next picture of
//! every input: camera, chat and alerts stood still with it. So a second ffmpeg captures the window, and Glint hands
//! its pictures to the one that makes the scene, the last one again when no new one comes. A recording of the window
//! alone needs it too: a window that stands still from the start gives one picture, and an encoder keeps that back.
use std::io::{Read, Write};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shape {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
}

const MARK: &str = "movie@steady";

/// The scene's side: a chain that reads the pictures from the program's stdin, each at its place among the `fps` of a
/// second. `of`: letters and digits that say what is captured, so that two captures never have the same command.
pub fn source(of: &str, s: Shape) -> String {
    format!(
        "{MARK}{of}=filename=pipe\\\\:0:f=rawvideo:format_opts=pixel_format=nv12\\\\:video_size={}x{}\\\\:framerate={},settb=1/90000,setpts='if(N,st(1,max(ld(1)+1,round((RTCTIME-ld(0))*{}/1000000))),st(0,RTCTIME)*0+st(1,0))/({}*TB)',setparams=colorspace=bt709:range=tv:color_primaries=bt709:color_trc=bt709",
        s.width, s.height, s.fps, s.fps, s.fps
    )
}

/// What `source` was made for, from a command that has it in it.
pub fn named(args: &[String]) -> Option<&str> {
    args.iter().find_map(|a| a.split_once(MARK)?.1.split('=').next())
}

/// The capture's side: a chain that ends in frames of `Shape` in memory, as a command that writes them to stdout. On
/// more than one thread ffmpeg's `rawvideo` keeps a picture back for each, and the only one of a still window for good.
pub fn capture(chain: &str) -> Vec<String> {
    let graph = format!("{chain},scale=out_color_matrix=bt709:out_range=tv,format=nv12[v]");
    ["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-filter_complex", &graph, "-map", "[v]", "-c:v", "rawvideo", "-threads:v", "1", "-flush_packets", "1", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"].map(String::from).to_vec()
}

#[derive(Default)]
struct Newest {
    picture: Arc<Vec<u8>>,
    /// Counts the pictures. 0: none yet.
    n: u64,
}

#[derive(Default)]
struct Shared {
    newest: Mutex<Newest>,
    bell: Condvar,
    over: AtomicBool,
    child: Mutex<Option<Child>>,
}

/// Without a picture for this long it begins with black: a window that gives none must not hold up the rest.
const BEGINS: Duration = Duration::from_secs(1);
const NOTHING: Duration = Duration::from_secs(5);

/// Hands the capture's pictures to `out` until that one closes. A capture that ends is started again, and `out` gets
/// the last picture meanwhile. `nothing` is called once when there was no picture at all in the first 5 seconds.
pub fn run(s: Shape, spawn: impl Fn() -> std::io::Result<Child> + Send + 'static, nothing: impl FnOnce(), mut out: impl Write) {
    let shared = Arc::new(Shared::default());
    let (reads, ticks) = (shared.clone(), shared.clone());
    let step = Duration::from_secs_f64(1.0 / s.fps.max(1) as f64);
    let threads = [
        std::thread::spawn(move || read(&reads, s, spawn)),
        // Windows ends a wait with a timeout on its 15.6 ms clock, but a sleep on time.
        std::thread::spawn(move || {
            while !ticks.over.load(Ordering::SeqCst) {
                std::thread::sleep(step / 4);
                ticks.bell.notify_all();
            }
        }),
    ];
    let began = Instant::now();
    let (mut nothing, mut shown) = (Some(nothing), None::<Arc<Vec<u8>>>);
    let (mut last, mut wrote, mut wait) = (0u64, began, step);
    loop {
        let picture = {
            let mut newest = shared.newest.lock().unwrap();
            loop {
                let since = wrote.elapsed();
                if newest.n != last && (shown.is_none() || since >= step / 2) {
                    // The next one can come up to half a step late, so a repeat waits a little longer than that.
                    (last, wait) = (newest.n, step * 8 / 5);
                    break newest.picture.clone();
                }
                match &shown {
                    Some(picture) if since >= wait => {
                        wait = step;
                        break picture.clone();
                    }
                    None if since >= BEGINS => break Arc::new(black(s)),
                    _ => newest = shared.bell.wait(newest).unwrap(),
                }
            }
        };
        wrote = Instant::now();
        if out.write_all(&picture).and_then(|_| out.flush()).is_err() {
            break;
        }
        shown = Some(picture);
        if last == 0 && began.elapsed() >= NOTHING {
            if let Some(tell) = nothing.take() {
                tell();
            }
        }
    }
    drop(out);
    shared.over.store(true, Ordering::SeqCst);
    if let Some(c) = shared.child.lock().unwrap().as_mut() {
        let _ = c.kill();
    }
    for t in threads {
        let _ = t.join();
    }
}

fn black(s: Shape) -> Vec<u8> {
    let light = s.width as usize * s.height as usize;
    let mut picture = vec![16; light * 3 / 2];
    picture[light..].fill(128);
    picture
}

fn read(shared: &Shared, s: Shape, spawn: impl Fn() -> std::io::Result<Child>) {
    let size = s.width as usize * s.height as usize * 3 / 2;
    let mut fails = 0u32;
    while !shared.over.load(Ordering::SeqCst) {
        let stdout = {
            let mut slot = shared.child.lock().unwrap();
            if shared.over.load(Ordering::SeqCst) {
                break;
            }
            spawn().ok().and_then(|mut c| {
                let o = c.stdout.take();
                *slot = Some(c);
                o
            })
        };
        if let Some(mut stdout) = stdout {
            let mut spare = Vec::new();
            loop {
                spare.resize(size, 0);
                if stdout.read_exact(&mut spare).is_err() {
                    break;
                }
                let mut newest = shared.newest.lock().unwrap();
                let was = std::mem::replace(&mut newest.picture, Arc::new(std::mem::take(&mut spare)));
                newest.n += 1;
                drop(newest);
                shared.bell.notify_all();
                spare = Arc::try_unwrap(was).unwrap_or_default();
            }
        }
        if let Some(mut c) = shared.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        fails += 1;
        for _ in 0..10 * fails.min(10) {
            if !shared.over.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
}

/// `run` for a child that reads the pictures, on a thread of its own.
pub fn feed(s: Shape, spawn: impl Fn() -> std::io::Result<Child> + Send + 'static, nothing: impl FnOnce() + Send + 'static, reader: &mut Child) -> std::io::Result<()> {
    let out = reader.stdin.take().ok_or(std::io::ErrorKind::BrokenPipe)?;
    std::thread::Builder::new().name("live-steady".into()).spawn(move || run(s, spawn, nothing, out)).map(|_| ())
}

pub fn piped(c: &mut std::process::Command) -> std::io::Result<Child> {
    c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::Command;

    fn sh(script: &str) -> std::io::Result<Child> {
        piped(Command::new("sh").args(["-c", script]))
    }

    /// The first byte of each picture and when it came, for `ms`.
    struct Seen(Arc<Mutex<Vec<(f64, u8)>>>, Instant, u128);
    impl Write for Seen {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            if self.1.elapsed().as_millis() > self.2 {
                return Err(std::io::ErrorKind::BrokenPipe.into());
            }
            self.0.lock().unwrap().push((self.1.elapsed().as_secs_f64() * 1000.0, b[0]));
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    fn seen(ms: u128, script: &'static str) -> Vec<(f64, u8)> {
        let all = Arc::new(Mutex::new(Vec::new()));
        // 4x4 in nv12 are 24 bytes.
        run(Shape { width: 4, height: 4, fps: 50 }, move || sh(script), || {}, Seen(all.clone(), Instant::now(), ms));
        let v = all.lock().unwrap().clone();
        v
    }

    #[test]
    fn a_still_window_is_repeated_at_the_rate() {
        let v = seen(1500, "printf 'aaaaaaaaaaaaaaaaaaaaaaaa'; sleep 1; printf 'bbbbbbbbbbbbbbbbbbbbbbbb'; exec sleep 9");
        let of = |c: u8| v.iter().filter(|x| x.1 == c).count();
        assert!(of(b'a') > 25 && of(b'b') > 9, "{v:?}");
        let first_b = v.iter().find(|x| x.1 == b'b').unwrap().0;
        assert!((990.0..1200.0).contains(&first_b), "{first_b}");
        assert!(v.windows(2).all(|w| w[1].0 - w[0].0 < 120.0), "{v:?}");
    }

    #[test]
    fn a_capture_that_ends_comes_back() {
        let v = seen(1600, "printf 'cccccccccccccccccccccccc'");
        assert!(v.len() > 30 && v.last().unwrap().0 > 1400.0, "{v:?}");
    }

    /// A camera over a window that stands still from the first second on: the scene goes on.
    #[test]
    fn a_scene_goes_on_over_a_still_window() {
        let s = Shape { width: 320, height: 180, fps: 30 };
        let graph = format!("{},scale=320:180[w];testsrc2=s=160x90:r=30,realtime[c];[w][c]overlay=x=8:y=8[v]", source("w5r60", s));
        let args: Vec<String> = ["-v", "error", "-nostdin", "-filter_complex", &graph, "-map", "[v]", "-t", "3", "-fps_mode", "passthrough", "-f", "framemd5", "-"].map(String::from).to_vec();
        assert_eq!(named(&args), Some("w5r60"));
        let Ok(mut scene) = Command::new("ffmpeg").args(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn() else { return eprintln!("no ffmpeg here") };
        let shell = capture("color=c=red:s=320x180:r=30:d=0.1").iter().map(|a| format!("'{a}'")).collect::<Vec<_>>().join(" ");
        feed(s, move || sh(&format!("ffmpeg {shell}; exec sleep 9")), || {}, &mut scene).unwrap();
        let out = scene.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let sums: std::collections::BTreeSet<&str> = text.lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.rsplit(", ").next()).collect();
        assert!(sums.len() > 65, "{} different pictures in 3 s: {text}", sums.len());
    }

    /// A window that stands still before the capture begins: one picture, and the ffmpeg that has it lives on.
    #[test]
    fn the_only_picture_of_a_still_window_is_there_at_once() {
        if Command::new("ffmpeg").arg("-version").output().is_err() {
            return eprintln!("no ffmpeg here");
        }
        let args = capture("color=c=white:s=64x64:r=60,setpts='PTS+gte(N,1)*1000/TB',realtime=limit=5000");
        let all = Arc::new(Mutex::new(Vec::new()));
        run(Shape { width: 64, height: 64, fps: 30 }, move || piped(Command::new("ffmpeg").args(&args)), || panic!("it gave one"), Seen(all.clone(), Instant::now(), 4000));
        let all = all.lock().unwrap();
        let white = all.iter().find(|x| x.1 > 200).expect("the picture never came").0;
        assert!(white < 3000.0 && all.iter().filter(|x| x.1 > 200).count() > 25, "after {white:.0} ms");
    }

    #[test]
    fn a_window_that_gives_nothing_is_black_and_told_once() {
        for script in ["exec sleep 60", "exit 1"] {
            let (all, told) = (Arc::new(Mutex::new(Vec::new())), std::cell::Cell::new(0));
            run(Shape { width: 4, height: 4, fps: 50 }, move || sh(script), || told.set(told.get() + 1), Seen(all.clone(), Instant::now(), 5500));
            let all = all.lock().unwrap();
            assert!((900.0..1500.0).contains(&all[0].0) && all.len() > 170 && all.iter().all(|x| x.1 == 16), "{script}: {} from {} ms", all.len(), all[0].0);
            assert_eq!(told.get(), 1, "{script}");
        }
    }

    #[test]
    fn it_ends_with_its_reader_though_no_picture_came() {
        struct Closed;
        impl Write for Closed {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let at = Instant::now();
        run(Shape { width: 4, height: 4, fps: 50 }, || sh("exec sleep 60"), || {}, Closed);
        assert!(at.elapsed() < Duration::from_secs(3), "{:?}", at.elapsed());
    }
}
