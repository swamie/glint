//! `glint --livepreview-test`: the parts of the preview that need no window, with this exe in place of ffmpeg.
use crate::pvrun::{args, frames, make_room_for, plan, supervise, Around, Event, Ring, Said, Spec, Stats, Want, World, BESIDE, RING, ROOM, SETTLES};
use std::cell::{Cell, RefCell};
use std::io::Write;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::time::{Duration, Instant};

type Check<'a> = dyn FnMut(&str, bool, String) + 'a;

pub const FAKE: &str = "fake";

/// The program in place of ffmpeg: `fake <width> <ms before the first picture> <ms between two> <pictures, then it dies> <the last that differs>`.
/// A picture is its width and its number, in letters.
pub fn fake() {
    let a: Vec<u64> = std::env::args().skip_while(|a| a != FAKE).skip(1).filter_map(|a| a.parse().ok()).collect();
    let (width, first, step, most, still) = (a[0], a[1], a[2], a[3], a[4]);
    std::thread::sleep(Duration::from_millis(first));
    let mut out = std::io::stdout();
    for n in 0..most {
        if out.write_all(&picture(width as u32, n.min(still) as u32)).and_then(|_| out.flush()).is_err() {
            return;
        }
        std::thread::sleep(Duration::from_millis(step));
    }
    eprintln!("the fake one is out of pictures");
}

fn letters(mut n: u32) -> [u8; 4] {
    [0; 4].map(|_| {
        let l = b'a' + (n % 26) as u8;
        n /= 26;
        l
    })
}

fn number(l: &[u8]) -> u32 {
    l.iter().rev().fold(0, |n, l| n * 26 + (l - b'a') as u32)
}

fn picture(width: u32, n: u32) -> Vec<u8> {
    [&[0xFF, 0xD8][..], &letters(width), &letters(n), &[0xFF, 0xD9]].concat()
}

#[derive(Clone, Copy)]
struct Fake {
    first: u64,
    step: u64,
    most: u64,
    still: u64,
}

const FINE: Fake = Fake { first: 60, step: 10, most: 100_000, still: 100_000 };
const NEVER: Fake = Fake { first: 600_000, ..FINE };
const DIES: Fake = Fake { first: 0, most: 0, ..FINE };

fn fake_child(spec: &Spec, f: Fake) -> std::io::Result<Child> {
    let exe = std::env::current_exe()?;
    let child = crate::util::hidden_cmd(&exe).args(["--livepreview-test", FAKE]).args([spec.w as u64, f.first, f.step, f.most, f.still].map(|n| n.to_string())).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    #[cfg(windows)]
    crate::util::track_child(&child);
    Ok(child)
}

/// One picture as the page would have seen it.
#[derive(Clone, Copy, Debug)]
struct Shown {
    at: Duration,
    n: u32,
    monitor: u32,
    width: u32,
    since: u32,
}

#[derive(Default)]
struct Outcome {
    starts: Vec<(Duration, u32)>,
    shown: Vec<Shown>,
    said: String,
    lasted: Duration,
}

impl Outcome {
    fn widths(&self) -> Vec<u32> {
        let mut w: Vec<u32> = self.shown.iter().map(|s| s.width).collect();
        w.dedup();
        w
    }

    fn longest_gap(&self) -> Duration {
        self.shown.windows(2).map(|w| w[1].at - w[0].at).max().unwrap_or_default()
    }

    fn told(&self) -> String {
        format!("starts {:?}, widths {:?}, {} pictures, longest gap {} ms, {} ms in all", self.starts.iter().map(|(at, w)| (at.as_millis(), *w)).collect::<Vec<_>>(), self.widths(), self.shown.len(), self.longest_gap().as_millis(), self.lasted.as_millis())
    }
}

fn want(w: u32) -> Want {
    Want { monitor: 0, fps: 60, w, h: 100 }
}

struct Now<'a> {
    tell: &'a Sender<Event>,
    seen: &'a AtomicBool,
    busy: &'a AtomicBool,
    /// The supervisor waits, and what it is told piles up.
    hold: &'a AtomicBool,
}

impl Now<'_> {
    fn want(&self, w: Want) {
        let _ = self.tell.send(Event::Want(w));
    }
}

fn nap(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

/// A preview of `first`, whose nth start behaves as `how` says, while `story` goes on beside it.
fn preview(first: Want, how: &dyn Fn(usize) -> Fake, story: impl FnOnce(Now) + Send) -> Outcome {
    let mut mem = vec![0u64; RING / 8 + 1];
    let ring = unsafe { Ring::new(mem.as_mut_ptr().cast()) };
    let (tell, told) = channel();
    let (seen, busy, hold, over, done) = (AtomicBool::new(true), AtomicBool::new(false), AtomicBool::new(false), AtomicBool::new(false), AtomicBool::new(false));
    let t0 = Instant::now();
    let (starts, said) = (RefCell::new(Vec::new()), RefCell::new(String::new()));
    let mut out = std::thread::scope(|s| {
        let page = s.spawn(|| {
            let (mut read, mut shown) = (0, Vec::new());
            while !done.load(Ordering::SeqCst) {
                while read < ring.newest() {
                    read += 1;
                    if let Some(p) = ring.take(read) {
                        shown.push(Shown { at: t0.elapsed(), n: read, monitor: p.monitor, width: number(&p.jpeg[2..6]), since: p.since });
                    }
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            shown
        });
        let (tell2, seen2, busy2, hold2, over2) = (tell.clone(), &seen, &busy, &hold, &over);
        s.spawn(move || {
            story(Now { tell: &tell2, seen: seen2, busy: busy2, hold: hold2 });
            over2.store(true, Ordering::SeqCst);
        });
        let world = World {
            start: &|spec| {
                starts.borrow_mut().push((t0.elapsed(), spec.w));
                fake_child(spec, how(starts.borrow().len()))
            },
            look: &|_| {
                while hold.load(Ordering::SeqCst) {
                    nap(1);
                }
                seen.load(Ordering::SeqCst).then(Around::default)
            },
            busy: &|| busy.load(Ordering::SeqCst),
            going: &|| !over.load(Ordering::SeqCst),
            said: &|s: &Said| *said.borrow_mut() = s.to_string(),
        };
        supervise(&world, &ring, &tell, &told, first);
        let lasted = t0.elapsed();
        done.store(true, Ordering::SeqCst);
        Outcome { shown: page.join().unwrap(), lasted, ..Outcome::default() }
    });
    (out.starts, out.said) = (starts.into_inner(), said.into_inner());
    out
}

pub fn run(check: &mut Check) {
    plans(check);
    cuts(check);
    ring(check);
    handovers(check);
}

fn plans(check: &mut Check) {
    let around = |w, h, hz| Around { screen: Some((w, h)), hz: Some(hz) };
    let said = |s: Spec| format!("{}x{} {} {}", s.w, s.h, s.fps, if s.full { "444" } else { "420" });
    let mut is = |name: &str, want: (u32, u32, u32), a: Around, wanted: &str| {
        let got = said(plan(&Want { monitor: 1, fps: want.2, w: want.0, h: want.1 }, &a));
        check(&format!("plan: {name}"), got == wanted, got);
    };
    is("the canvas's own size, odd numbers too", (1601, 901, 60), around(2560, 1440, 144), "1601x901 60 444");
    is("never more than the monitor's own pixels", (12000, 6750, 60), around(1920, 1080, 60), "1920x1080 60 444");
    is("at 60, no more than 2560x1440 has, in the same shape", (3840, 2160, 60), around(3840, 2160, 60), "2560x1440 60 420");
    is("above 60, no more than 1920x1080 has", (2560, 1440, 144), around(2560, 1440, 280), "1920x1080 144 420");
    is("an ultrawide keeps its shape", (3440, 1440, 144), around(3440, 1440, 144), "2225x931 144 420");
    is("no more pictures than the monitor under the window shows, and then the larger size", (2560, 1440, 144), around(2560, 1440, 60), "2560x1440 60 420");
    is("full colour at 144 while the picture is small", (1182, 664, 144), around(2560, 1440, 280), "1182x664 144 444");
    is("half colour where 130 million pixels a second are not enough", (1601, 901, 144), around(2560, 1440, 280), "1601x901 144 420");
    is("nothing known of the monitors: the wish, within the limits", (800, 450, 999), Around::default(), "800x450 240 444");
    is("a rate Windows does not know is no limit", (800, 450, 60), around(1920, 1080, 1), "800x450 60 444");
    is("nonsense does not break the command", (0, 0, 0), around(1920, 1080, 60), "2x2 1 444");
    let a = args(&plan(&Want { monitor: 1, fps: 144, w: 1601, h: 901 }, &around(2560, 1440, 280))).join(" ");
    check("args: the whole command", a == "-hide_banner -loglevel error -nostdin -filter_complex ddagrab=output_idx=1:framerate=144:draw_mouse=1:dup_frames=0,hwdownload,format=bgra,scale=1601:901:flags=area,format=yuvj420p,settb=1/144,setpts=N -an -c:v mjpeg -q:v 3 -threads 4 -thread_type slice -fps_mode passthrough -f mjpeg pipe:1", a.clone());
    let twice: Vec<String> = args(&plan(&Want { monitor: 0, fps: 60, w: 320, h: 180 }, &Around::default())).iter().map(|a| a.replace("ddagrab=output_idx=0:framerate=60:draw_mouse=1:dup_frames=0,hwdownload", "testsrc2=s=640x360:r=60:d=1,settb=1/1000000,setpts=floor(N/2)*33333")).collect();
    let made = crate::util::hidden_cmd(std::path::Path::new("ffmpeg")).args(&twice).output().map(|o| (o.stdout.windows(3).filter(|w| *w == [0xFF, 0xD8, 0xFF]).count(), String::from_utf8_lossy(&o.stderr).into_owned()));
    check("args: the real ffmpeg goes on when the capture gives two pictures the same time", made.as_ref().is_ok_and(|m| m.0 == 60), format!("{made:?}"));
    let s = Said { spec: plan(&Want { monitor: 0, fps: 60, w: 1601, h: 901 }, &around(2560, 1440, 144)), made: 3600, left_out: 0, page: Some(Stats { drawn: 3598, skipped: 2, late_ms: 31 }) }.to_string();
    check("line: what the log and the bug report say", s == "Preview: JPEG, Desktop Duplication, 2560x1440 -> 1601x901 4:4:4, 60 asked, 3600 made, 3598 drawn, 2 skipped, at most 31 ms late", s.clone());
}

fn cuts(check: &mut Check) {
    let (mut buf, mut looked) = (vec![0, 1, 0xFF, 0xD8, 9, 9, 0xFF, 0xD9, 0xFF, 0xD8, 7, 0xFF, 0xD9, 0xFF, 0xD8, 5], 0);
    let mut got: Vec<Vec<u8>> = Vec::new();
    frames(&mut buf, &mut looked, |f| got.push(f.to_vec()));
    check("frames: two whole frames, the start of the third kept", got == vec![vec![0xFF, 0xD8, 9, 9, 0xFF, 0xD9], vec![0xFF, 0xD8, 7, 0xFF, 0xD9]] && buf == vec![0xFF, 0xD8, 5], format!("{got:?} {buf:?}"));
    buf.extend_from_slice(&[6, 0xFF, 0xD9]);
    got.clear();
    frames(&mut buf, &mut looked, |f| got.push(f.to_vec()));
    check("frames: the third once its end comes", got == vec![vec![0xFF, 0xD8, 5, 6, 0xFF, 0xD9]] && buf.is_empty(), format!("{got:?}"));
    let mut junk = vec![1, 2, 3];
    frames(&mut junk, &mut looked, |_| {});
    check("frames: bytes before any frame are dropped", junk.is_empty(), String::new());
    let whole: Vec<u8> = [vec![7u8, 0xFF], (0..40).flat_map(|i| [vec![0xFF, 0xD8], vec![i as u8; 1 + i * 37 % 300], vec![0xFF, 0xD9]].concat()).collect()].concat();
    let mut at_once: Vec<Vec<u8>> = Vec::new();
    frames(&mut whole.clone(), &mut 0, |f| at_once.push(f.to_vec()));
    let cut_anywhere = [1usize, 2, 3, 7, 64, 1000].iter().all(|&step| {
        let (mut buf, mut looked, mut got) = (Vec::new(), 0, Vec::new());
        for piece in whole.chunks(step) {
            buf.extend_from_slice(piece);
            frames(&mut buf, &mut looked, |f| got.push(f.to_vec()));
        }
        got == at_once && buf.is_empty()
    });
    check("frames: the same 40 frames however the bytes are cut, a marker cut in two included", at_once.len() == 40 && cut_anywhere, format!("{}", at_once.len()));
}

fn ring(check: &mut Check) {
    let mut mem = vec![0u64; RING / 8 + 1];
    let ring = unsafe { Ring::new(mem.as_mut_ptr().cast()) };
    check("ring: nothing to take before the first picture", ring.newest() == 0 && ring.take(1).is_none(), String::new());
    let first = ring.put(1, 7, &[1, 2, 3]).then(|| ring.take(1)).flatten();
    check("ring: a picture comes with its number and its monitor", ring.newest() == 1 && first.as_ref().is_some_and(|p| p.jpeg == [1, 2, 3] && p.monitor == 7), format!("{first:?}"));
    for i in 2..=5u8 {
        ring.put(1, 7, &vec![i; i as usize]);
    }
    let kept: Vec<Option<usize>> = (1..=6).map(|n| ring.take(n).map(|p| p.jpeg.len())).collect();
    check("ring: the last four are there, the one before them is not mistaken for another", kept == [None, Some(2), Some(3), Some(4), Some(5), None], format!("{kept:?}"));
    let left_out = !ring.put(1, 7, &vec![6; ROOM + 1]);
    check("ring: a picture that does not fit is left out, those before stay", left_out && ring.newest() == 5 && ring.put(1, 7, &vec![6; ROOM]) && ring.take(6).is_some_and(|p| p.jpeg.len() == ROOM), String::new());
    let old = ring.put(2, 7, &[1]) && !ring.put(1, 7, &[2]);
    check("ring: an older run cannot write after a newer one has", old && ring.newest() == 7 && ring.take(7).is_some_and(|p| p.jpeg == [1]), String::new());
    const MANY: u32 = 200_000;
    let base = ring.newest();
    let (done, mut last, mut taken, mut torn, mut back) = (AtomicBool::new(false), base, 0u32, 0u32, 0u32);
    std::thread::scope(|s| {
        s.spawn(|| {
            for i in base + 1..=base + MANY {
                ring.put(3, 0, &vec![i as u8; 1 + (i as usize * 131) % 4096]);
            }
            done.store(true, Ordering::SeqCst);
        });
        while !done.load(Ordering::SeqCst) || last < ring.newest() {
            let newest = ring.newest();
            back += u32::from(newest < last);
            let n = (last + 1).max(newest.saturating_sub(2));
            if n > newest {
                continue;
            }
            last = n;
            if let Some(p) = ring.take(n) {
                taken += 1;
                torn += u32::from(p.jpeg.len() != 1 + (n as usize * 131) % 4096 || p.jpeg.iter().any(|b| *b != n as u8));
            }
        }
    });
    check("ring: 200000 pictures written beside a reader, none read half-written or as another, numbers only rise", torn == 0 && back == 0 && taken > 0 && last == base + MANY, format!("{taken} taken, {torn} torn, {back} back, last {last}"));
}

fn handovers(check: &mut Check) {
    let fine = |_: usize| FINE;
    let o = preview(want(300), &fine, |p| {
        nap(600);
        for i in 1..=20 {
            p.want(want(300 + i));
            nap(5);
        }
        nap(900);
        let _ = p.tell.send(Event::Seen(Stats { drawn: 5, skipped: 1, late_ms: 20 }));
    });
    let settled = o.starts.get(1).map_or(Duration::ZERO, |s| s.0);
    check("handover: 20 sizes in a row start one ffmpeg, once they are over", o.starts.len() == 2 && settled >= Duration::from_millis(690) + SETTLES && o.widths() == [300, 320], o.told());
    check("handover: the old one goes on until the new one's first picture", o.longest_gap() < Duration::from_millis(100), o.told());
    check("handover: every number is there, in order", o.shown.windows(2).all(|w| w[1].n == w[0].n + 1), String::new());
    check("line: the page's counts reach it, also the last ones", o.said.ends_with("made, 5 drawn, 1 skipped, at most 20 ms late") && o.said.contains("-> 320x100 4:4:4, 60 asked"), o.said.clone());

    let slow = |n: usize| if n == 1 { FINE } else { NEVER };
    let o = preview(want(300), &slow, |p| {
        nap(300);
        p.want(want(310));
        nap(400);
        p.want(want(300));
        nap(500);
    });
    check("handover: back to the size that still runs ends the one that was starting", o.starts.len() == 2 && o.widths() == [300] && o.longest_gap() < Duration::from_millis(100), o.told());

    let late = |n: usize| if n == 2 { Fake { first: 300, ..FINE } } else { FINE };
    let o = preview(want(300), &late, |p| {
        nap(400);
        p.want(want(310));
        nap(250);
        p.hold.store(true, Ordering::SeqCst);
        p.want(want(300));
        nap(400);
        p.hold.store(false, Ordering::SeqCst);
        nap(900);
    });
    let after = o.shown.iter().filter(|s| s.width == 300 && s.at > Duration::from_millis(1300)).count();
    check("handover: back to the old size just as the new one has its first picture, and the pictures go on", o.widths() == [300, 310, 300] && after > 20, format!("{after} pictures at the end, {}", o.told()));

    let o = preview(want(300), &slow, |p| {
        nap(300);
        p.want(want(310));
        nap(BESIDE.as_millis() as u64 + 1000);
    });
    let last = o.shown.last().map_or(Duration::ZERO, |s| s.at);
    let beside = last.saturating_sub(o.starts.get(1).map_or(Duration::ZERO, |s| s.0));
    check("places: a second one for 3 s at most, then the older ffmpeg ends", beside > BESIDE - Duration::from_millis(100) && beside < BESIDE + Duration::from_millis(300) && o.starts.len() == 2, format!("{} ms, {}", beside.as_millis(), o.told()));

    let o = preview(want(300), &fine, |p| {
        nap(400);
        p.busy.store(true, Ordering::SeqCst);
        p.want(want(310));
        nap(700);
    });
    let (before, after) = (o.shown.iter().rfind(|s| s.width == 300).map(|s| s.at), o.starts.get(1).map(|s| s.0));
    check("places: while Glint streams or records, the old one ends before the next starts", before < after && o.widths() == [300, 310], format!("{before:?} {after:?}, {}", o.told()));

    let waited = Cell::new(Duration::ZERO);
    let o = {
        let at = std::sync::Mutex::new(Duration::ZERO);
        let o = preview(want(300), &slow, |p| {
            nap(300);
            p.want(want(310));
            nap(500);
            let t = Instant::now();
            make_room_for(&["ddagrab=output_idx=0".into()]);
            *at.lock().unwrap() = t.elapsed();
            nap(400);
        });
        waited.set(at.into_inner().unwrap());
        o
    };
    let last = o.shown.last().map_or(0, |s| s.at.as_millis());
    check("places: the recorder, the stream or a screenshot about to start gets the second one back at once", waited.get() < Duration::from_millis(250) && last < 1100, format!("waited {} ms, last old picture at {last} ms", waited.get().as_millis()));
    nap(5100);

    let refused = |n: usize| if n == 2 { DIES } else { FINE };
    let o = preview(want(300), &refused, |p| {
        nap(400);
        p.want(want(310));
        nap(900);
        p.want(want(320));
        nap(900);
    });
    let old_ended = o.shown.iter().rfind(|s| s.width == 310).map(|s| s.at) < o.starts.get(3).map(|s| s.0);
    check("places: refused beside the old one, the next starts alone, and so do those after it", o.starts.len() == 4 && o.widths() == [300, 310, 320] && old_ended, o.told());

    let o = preview(want(300), &fine, |p| {
        nap(400);
        p.want(Want { monitor: 1, ..want(300) });
        nap(700);
    });
    let last_old = o.shown.iter().rfind(|s| s.monitor == 0).map(|s| s.at.as_millis()).unwrap_or(9999);
    check("monitor: the old monitor's ffmpeg ends at once", last_old < 600 && o.starts.len() == 2 && o.shown.last().is_some_and(|s| s.monitor == 1), format!("last old picture at {last_old} ms, {}", o.told()));

    let o = preview(want(300), &fine, |p| {
        nap(500);
        p.seen.store(false, Ordering::SeqCst);
        nap(700);
        p.seen.store(true, Ordering::SeqCst);
        nap(500);
    });
    let rested = o.shown.iter().filter(|s| s.since > 600).count();
    let none = !o.shown.iter().any(|s| (650..1200).contains(&s.at.as_millis()));
    check("hidden: nothing runs while nobody can see the window, then it starts again", none && rested == 1 && o.starts.len() == 2, format!("{rested} rested, {}", o.told()));

    let still = |n: usize| if n == 1 { Fake { still: 20, ..FINE } } else { Fake { still: 0, ..FINE } };
    let o = preview(want(300), &still, |p| {
        nap(900);
        p.want(want(300 + 26));
        nap(600);
    });
    check("still: the same bytes are not written again, but the first picture after a handover always is", o.shown.len() == 22 && o.widths() == [300, 326] && o.shown[21].since > 300, format!("{}, {:?}", o.told(), o.shown.last()));

    let o = preview(want(300), &|n| if n == 1 { Fake { most: 20, ..FINE } } else { FINE }, |_| nap(1200));
    check("ended: an ffmpeg that ends by itself is started again", o.starts.len() == 2 && o.longest_gap() < Duration::from_millis(500), o.told());

    let o = preview(want(300), &|_| DIES, |_| nap(7000));
    check("ended: one that never works is tried three times, then the preview is over", o.starts.len() == 3 && o.shown.is_empty() && o.lasted > Duration::from_secs(2) && o.lasted < Duration::from_secs(6), o.told());
}
