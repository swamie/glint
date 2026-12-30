use super::hub::{Hub, WIDE};
use super::rtmp::{About, Conn, Target};
use super::server::{Line, Platform, Seen};
use super::site::{Site, Status, END, TEAR};
use super::ts::Picture;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 30 pictures a second, a keyframe every second, and sound, as fast as the clock.
struct Show {
    hub: Arc<Hub>,
    stop: Arc<AtomicBool>,
}

impl Show {
    fn new(bytes: usize) -> Show {
        let t0 = Instant::now();
        let hub = Arc::new(Hub::new(move || t0.elapsed().as_secs_f64() * 1000.0, || 0.0));
        let stop = Arc::new(AtomicBool::new(false));
        let (h, s) = (hub.clone(), stop.clone());
        std::thread::spawn(move || {
            let (mut v, mut a) = (0u64, 0u64);
            while !s.load(Ordering::SeqCst) {
                let now = t0.elapsed().as_secs_f64() * 1000.0;
                while (v as f64) * 1000.0 / 30.0 < now {
                    let t = v as f64 * 1000.0 / 30.0;
                    h.show(Picture { pid: WIDE, pts: t, dts: t, key: v % 30 == 0, data: vec![9; bytes], config: (v == 0).then(|| vec![1, 2, 3]) });
                    v += 1;
                }
                while (a as f64) * 1024.0 / 48.0 < now - 100.0 {
                    h.sound(a as f64 * 1024.0 / 48.0, &[5; 300]);
                    a += 1;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        Show { hub, stop }
    }
}
impl Drop for Show {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

struct Run {
    site: Arc<Site>,
    told: Arc<Mutex<Vec<(Instant, Status)>>>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl Run {
    fn new(show: &Show, port: u16, limit: u64) -> Run {
        Run::with(show, port, None, limit)
    }
    fn with(show: &Show, port: u16, backup: Option<u16>, limit: u64) -> Run {
        let to = |port: u16| Target::new(&format!("rtmp://127.0.0.1:{port}/app"), "secret-key?x=1").unwrap();
        let site = Arc::new(Site::new(show.hub.clone(), to(port), backup.map(to), WIDE));
        let told: Arc<Mutex<Vec<(Instant, Status)>>> = Arc::default();
        let (s, t) = (site.clone(), told.clone());
        let handle = std::thread::spawn(move || s.run(&About::default, &|| Some(Duration::from_secs(limit)), &|st| t.lock().unwrap().push((Instant::now(), st.clone()))));
        Run { site, told, handle: Some(handle) }
    }
    fn now(&self) -> Status {
        self.told.lock().unwrap().last().map(|s| s.1.clone()).unwrap_or_default()
    }
    fn wait(&self, state: &str, secs: u64) -> bool {
        until(secs, || self.now().state == state)
    }
    fn end(mut self, how: u8) {
        self.site.order.store(how, Ordering::SeqCst);
        self.handle.take().unwrap().join().unwrap();
    }
}

fn until(secs: u64, mut yes: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if yes() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

fn tags(p: &Platform, conn: usize) -> Vec<(Instant, u8, u32, bool, bool)> {
    p.all().into_iter().filter(|s| s.1 == conn).filter_map(|s| if let Seen::Tag { kind, time, key, config, .. } = s.2 { Some((s.0, kind, time, key, config)) } else { None }).collect()
}

fn longest_gap(p: &Platform, kind: u8) -> Duration {
    let at: Vec<Instant> = p.all().into_iter().filter(|s| matches!(s.2, Seen::Tag { kind: k, config: false, .. } if k == kind)).map(|s| s.0).collect();
    at.windows(2).map(|w| w[1] - w[0]).max().unwrap_or_default()
}

#[test]
fn a_platform_gets_settings_then_a_keyframe_then_everything_in_order_and_hears_the_end() {
    let (show, p) = (Show::new(6000), Platform::start());
    let run = Run::new(&show, p.addr().port(), 300);
    assert!(run.wait("live", 5));
    std::thread::sleep(Duration::from_secs(2));
    run.end(END);
    assert!(until(2, || p.count(|s| *s == Seen::Gone) == 1));
    assert_eq!(p.count(|s| matches!(s, Seen::Publish(k) if k == "secret-key?x=1")), 1);
    assert_eq!(p.count(|s| *s == Seen::Over), 1);
    let t = tags(&p, 0);
    assert!(t[0].1 == 8 && t[0].4 && t[1].1 == 9 && t[1].4 && t[2].1 == 9 && t[2].3 && t[2].2 == 0, "{:?}", &t[..4]);
    let sent: Vec<_> = t.iter().filter(|x| !x.4).collect();
    assert!(sent.windows(2).all(|w| w[0].2 <= w[1].2), "out of order");
    let video: Vec<u32> = sent.iter().filter(|x| x.1 == 9).map(|x| x.2).collect();
    assert!(video.len() >= 50 && video.windows(2).all(|w| (32..=35).contains(&(w[1] - w[0]))), "{video:?}");
}

#[test]
fn a_cut_line_is_back_at_once_and_the_platform_hears_no_end() {
    let (show, p, other) = (Show::new(6000), Platform::start(), Platform::start());
    let line = Line::to(p.addr());
    let (run, beside) = (Run::new(&show, line.port, 300), Run::new(&show, other.addr().port(), 300));
    assert!(run.wait("live", 5) && beside.wait("live", 5));
    std::thread::sleep(Duration::from_secs(9));
    line.cut();
    assert!(until(3, || p.count(|s| matches!(s, Seen::Publish(_))) == 2));
    assert!(run.wait("live", 3));
    let again = tags(&p, 1);
    assert!(until(3, || tags(&p, 1).len() > 3) && again.iter().all(|t| t.2 < 5000));
    assert_eq!(p.count(|s| *s == Seen::Over), 0);
    assert_eq!(run.now().drops, 1);
    let states: Vec<&str> = run.told.lock().unwrap().iter().map(|s| s.1.state).fold(Vec::new(), |mut v, s| { if v.last() != Some(&s) { v.push(s) }; v });
    assert_eq!(states, ["starting", "live", "reconnecting", "live"]);
    assert!(longest_gap(&other, 9) < Duration::from_millis(300), "the other platform waited");
    run.end(TEAR);
    beside.end(TEAR);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(p.count(|s| *s == Seen::Over) + other.count(|s| *s == Seen::Over), 0);
}

#[test]
fn a_dead_line_holds_up_nobody_and_never_builds_up_delay() {
    let (show, p, other) = (Show::new(20_000), Platform::start(), Platform::start());
    let line = Line::to(p.addr());
    let (run, beside) = (Run::new(&show, line.port, 300), Run::new(&show, other.addr().port(), 300));
    assert!(run.wait("live", 5) && beside.wait("live", 5));
    std::thread::sleep(Duration::from_secs(2));
    let before = Instant::now();
    line.speed.store(0, Ordering::SeqCst);
    std::thread::sleep(Duration::from_secs(4));
    line.speed.store(u64::MAX, Ordering::SeqCst);
    std::thread::sleep(Duration::from_secs(4));
    assert!(run.now().state == "live" && run.now().drops == 0 && run.now().dropped > 30, "{:?}", run.now());
    assert!(longest_gap(&other, 9) < Duration::from_millis(300), "the other platform waited");
    let (mine, theirs) = (tags(&p, 0), tags(&other, 0));
    let end = |t: &[(Instant, u8, u32, bool, bool)]| t.iter().rev().find(|x| x.1 == 9).unwrap().2 as i64;
    let start = |t: &[(Instant, u8, u32, bool, bool)]| t.iter().find(|x| x.1 == 9 && !x.4).unwrap().0;
    let shift = start(&mine).duration_since(start(&theirs).min(start(&mine))).as_millis() as i64;
    assert!((end(&theirs) - end(&mine) - shift).abs() < 1200, "{} {} {shift}", end(&theirs), end(&mine));
    // After a hole the video goes on with a keyframe.
    let video: Vec<_> = mine.iter().filter(|x| x.1 == 9 && !x.4 && x.0 > before).collect();
    assert!(video.windows(2).filter(|w| w[1].2 - w[0].2 > 100).all(|w| w[1].3));
    run.end(TEAR);
    beside.end(TEAR);
}

#[test]
fn a_line_that_stays_dead_is_noticed_and_tried_until_the_time_is_over() {
    let (show, p) = (Show::new(6000), Platform::start());
    let line = Line::to(p.addr());
    let run = Run::new(&show, line.port, 12);
    assert!(run.wait("live", 5));
    std::thread::sleep(Duration::from_secs(9));
    line.speed.store(0, Ordering::SeqCst);
    line.down.store(1, Ordering::SeqCst);
    assert!(run.wait("reconnecting", 14), "{:?}", run.now());
    assert!(run.told.lock().unwrap().iter().any(|s| s.1.code == "stalled") && run.now().lost_at > 0);
    assert!(run.wait("failed", 25));
    assert_eq!(run.now().code, "too-long");
    run.end(TEAR);
}

#[test]
fn a_server_that_is_down_is_left_for_another_one() {
    let (show, p) = (Show::new(6000), Platform::start());
    let nobody = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let run = Run::with(&show, nobody, Some(p.addr().port()), 300);
    assert!(run.wait("live", 6), "{:?}", run.now());
    run.end(END);
}

#[test]
fn a_server_that_hangs_up_is_left_for_another_one() {
    let (show, sick, well) = (Show::new(6000), Platform::start(), Platform::start());
    sick.mood.store(2, Ordering::SeqCst);
    let run = Run::with(&show, sick.addr().port(), Some(well.addr().port()), 300);
    assert!(run.wait("live", 10), "{:?}", run.now());
    run.end(END);
    // With the key at fault both say so.
    well.mood.store(2, Ordering::SeqCst);
    let run = Run::with(&show, sick.addr().port(), Some(well.addr().port()), 300);
    assert!(run.wait("failed", 15) && run.now().code == "hung-up", "{:?}", run.now());
    assert_eq!(well.count(|s| matches!(s, Seen::Publish(_))), 2);
    run.end(END);
}

#[test]
fn a_refused_key_ends_soon_and_is_not_shown() {
    for (mood, code) in [(1, "refused"), (2, "hung-up"), (4, "refused")] {
        let (show, p) = (Show::new(6000), Platform::start());
        p.mood.store(mood, Ordering::SeqCst);
        let run = Run::new(&show, p.addr().port(), 300);
        assert!(run.wait("failed", 15), "{:?}", run.now());
        assert_eq!(run.now().code, code);
        assert!(run.told.lock().unwrap().iter().all(|s| !s.1.note.contains("secret-key")), "{:?}", run.now().note);
        assert!(!format!("{:?}", run.site.target).contains("secret"));
        run.end(END);
    }
}

#[test]
fn a_server_that_says_nothing_is_left_after_ten_seconds() {
    let (show, p) = (Show::new(6000), Platform::start());
    p.mood.store(3, Ordering::SeqCst);
    let run = Run::new(&show, p.addr().port(), 300);
    assert!(until(12, || run.now().code == "unreachable"));
    run.end(TEAR);
}

#[test]
fn a_stream_of_more_than_four_and_a_half_hours_keeps_its_time() {
    let p = Platform::start();
    let t = Target::new(&format!("rtmp://{}/app", p.addr()), "k").unwrap();
    let mut c = Conn::open(&t, &About::default(), &|| true).unwrap();
    for (time, len) in [(1000, 10), (0xFF_FFFF + 1000, 9000), (0xFF_FFFF + 1001, 20_000), (30_000_000 + 1000, 5)] {
        c.send(9, time, &vec![0x27; len]);
    }
    while !c.idle() {
        c.turn_live(Duration::from_secs(5)).unwrap();
    }
    c.end();
    assert!(until(3, || p.count(|s| *s == Seen::Over) == 1));
    let got: Vec<_> = p.all().into_iter().filter_map(|s| if let Seen::Tag { time, len, .. } = s.2 { Some((time, len)) } else { None }).collect();
    assert_eq!(got, [(0, 10), (0xFF_FFFF, 9000), (0x100_0000, 20_000), (30_000_000, 5)]);
}

#[test]
fn addresses_are_taken_apart() {
    let t = |s: &str, k: &str| Target::new(s, k).map(|t| (t.tls, t.host, t.port, t.app, t.key));
    assert_eq!(t("rtmps://live.example.com:443/rtmp/", " k "), Some((true, "live.example.com".into(), 443, "rtmp".into(), "k".into())));
    assert_eq!(t("rtmp://a.b/live2/x", "k?a=b").map(|t| (t.2, t.3)), Some((1935, "live2/x".into())));
    assert_eq!(t("rtmp://[::1]:19/app", "k").map(|t| (t.1, t.2)), Some(("::1".into(), 19)));
    for bad in ["srt://a/b", "rtmp://me:pw@a/b", "rtmp:///x", "nothing"] {
        assert_eq!(t(bad, "k"), None, "{bad}");
    }
    assert_eq!(t("rtmp://a/b", " "), None);
}

/// Its video is none of `Hub`'s own, and the scene's sound waits for the moment it began.
#[test]
fn a_recording_alone_tells_when_its_picture_began() {
    use std::process::{Command, Stdio};
    let graph = "color=black:s=64x64:r=30:d=1,format=yuv420p,setpts=PTS+5/TB";
    let made = Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", graph, "-c:v", "libx264", "-bf", "0", "-copyts", "-streamid", "0:258", "-f", "mpegts", "-muxdelay", "0", "-muxpreload", "0", "pipe:1"]).stdin(Stdio::null()).output();
    let Ok(made) = made else { return eprintln!("no ffmpeg here") };
    let hub = Hub::new(|| 5000.0, || 0.0);
    let mut feed = hub.begin(1);
    assert!(!made.stdout.is_empty() && hub.video(&mut feed, made.stdout));
    assert!(hub.feed() == 1 && (hub.feed_from() - 5000.0).abs() < 1.0, "{}", hub.feed_from());
    assert_eq!(hub.pictures(), 30, "Stats shows the frame rate of a recording too");
}

#[test]
fn a_feed_says_when_its_first_picture_was_taken() {
    use super::media::first_taken;
    assert_eq!(first_taken("[Parsed_setpts_4 @ 0x55d0c8] 12.034500"), Some(12.0345));
    assert_eq!(first_taken("[Eval @ 000001f2a4b0c8d0] 0.250000"), Some(0.25));
    for other in ["[h264_nvenc @ 0x55d0c8] OpenEncodeSessionEx failed: out of memory (10)", "[Eval @ 0x1] nan", "12.5", "[12] 5", ""] {
        assert_eq!(first_taken(other), None, "{other}");
    }
}

#[test]
fn a_round_of_a_video_is_its_picture() {
    use super::media::picture_secs;
    assert_eq!(picture_secs("0.000000,0.033333\n0.066667,0.033333\n0.033333,0.033333\n4.966667,0.033333\n"), Some(4.966667 + 0.033333));
    assert_eq!(picture_secs("0.5,N/A\n2.5,N/A\n"), Some(2.0));
    assert_eq!(picture_secs(""), None);
}

/// AAC is a little longer than its picture, so each round once pushed the sound further behind.
#[test]
fn the_sound_of_a_repeated_video_stays_with_its_picture() {
    use super::media::{play, PROBE};
    use std::process::{Command, Stdio};
    let file = std::env::temp_dir().join(format!("glint-loop-{}.mp4", std::process::id()));
    let made = Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=64x64:r=30:d=2", "-f", "lavfi", "-i", "sine=f=1000:r=48000:d=2,volume=enable='not(between(t,1,1.1))':volume=0", "-c:v", "mpeg4", "-c:a", "aac", "-t", "2"]).arg(&file).stdin(Stdio::null()).status();
    if !made.is_ok_and(|s| s.success()) {
        eprintln!("no ffmpeg here");
        return;
    }
    let open = || Command::new("ffmpeg").args(["-v", "error", "-nostdin", "-i"]).arg(&file).args(["-vn", "-f", "s16le", "-ar", "48000", "-ac", "2", "pipe:1"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let probe = || Command::new("ffprobe").args(PROBE).arg(&file).stdin(Stdio::null()).stdout(Stdio::piped()).spawn();
    let (stop, mut heard, mut end) = (AtomicBool::new(false), Vec::new(), 100.0f64);
    play(open, Some(probe), 100.0, || f64::MAX, &stop, |pcm, at| {
        let from = at - pcm.len() as f64 / 96_000.0;
        assert!((from - end).abs() < 1e-3, "a gap of {} s at {end}", from - end);
        end = at;
        heard.extend(pcm.chunks_exact(2).enumerate().filter(|(_, s)| s[0].abs() > 1000).map(|(i, _)| from + i as f64 / 48_000.0));
        stop.store(at > 160.0, Ordering::SeqCst);
    }).unwrap();
    let _ = std::fs::remove_file(&file);
    let mut starts: Vec<f64> = Vec::new();
    for (i, t) in heard.iter().enumerate() {
        if i == 0 || t - heard[i - 1] > 0.5 {
            starts.push(*t);
        }
    }
    assert_eq!(starts.len(), 30, "{starts:?}");
    for (k, t) in starts.iter().enumerate() {
        assert!((t - (101.0 + 2.0 * k as f64)).abs() < 0.03, "round {k}: {t}");
    }
}

/// Plays `open`'s sound without waiting for the clock. The pieces come as (from, to) in seconds, and the programs' ids.
#[cfg(target_os = "linux")]
fn played(open: impl Fn(usize) -> std::process::Command, probe: &str, stop_at: f64) -> (Vec<(f64, f64)>, Vec<u32>, bool) {
    use std::process::{Command, Stdio};
    let (ids, stop, mut got) = (Mutex::new(Vec::new()), AtomicBool::new(false), Vec::new());
    let run = |mut c: Command| {
        let child = c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        ids.lock().unwrap().push(child.id());
        Ok(child)
    };
    let opened = std::cell::Cell::new(0);
    let open = || {
        opened.set(opened.get() + 1);
        run(open(opened.get()))
    };
    let mut sh = Command::new("sh");
    sh.args(["-c", probe]);
    let ok = super::media::play(open, Some(|| run(sh)), 0.0, || f64::MAX, &stop, |pcm, at| {
        got.push((at - pcm.len() as f64 / 96_000.0, at));
        std::thread::sleep(Duration::from_millis(5));
        stop.store(at >= stop_at, Ordering::SeqCst);
    }).is_ok();
    (got, ids.into_inner().unwrap(), ok)
}

#[cfg(target_os = "linux")]
fn sound_of(secs: f64) -> std::process::Command {
    let mut c = std::process::Command::new("head");
    c.args(["-c", &format!("{}", (secs * 48_000.0) as u64 * 4), "/dev/zero"]);
    c
}

#[cfg(target_os = "linux")]
#[test]
fn a_repeated_videos_programs_end_with_its_sound() {
    let alive = |ids: &[u32]| ids.iter().filter(|id| std::path::Path::new(&format!("/proc/{id}")).exists()).count();
    // The second round cannot start.
    let (_, ids, ok) = played(|n| if n == 1 { sound_of(3.0) } else { std::process::Command::new("/nowhere") }, "echo 0.0,1.0", 9.0);
    assert!(!ok && alive(&ids) == 0);
    // Nothing to hear, or nobody listens any more: ffprobe is not waited for, and does not go on.
    for (secs, stop_at) in [(0.0, 9.0), (1.0, 0.5), (1.0, 1.0)] {
        let began = Instant::now();
        let (_, ids, _) = played(|_| sound_of(secs), "exec sleep 5", stop_at);
        assert!(began.elapsed() < Duration::from_secs(2) && ids.len() == 2 && alive(&ids) == 0, "{secs} {stop_at} {ids:?}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_length_that_comes_late_does_not_end_the_sound() {
    let (got, _, ok) = played(|_| sound_of(2.0), "sleep 0.06; echo 0.0,0.5", 9.0);
    assert!(ok && got.last().unwrap().1 >= 9.0, "ended at {:?}", got.last());
    let first = got.iter().position(|p| p.1 > 1.0).unwrap();
    assert!(got[first..].windows(2).all(|w| (w[1].0 - w[0].1).abs() < 1e-3), "{got:?}");
}

#[test]
fn a_panic_under_the_hubs_lock_does_not_end_the_stream() {
    let bad = Arc::new(AtomicBool::new(false));
    let now = bad.clone();
    let hub = Arc::new(Hub::new(move || if now.swap(false, Ordering::SeqCst) { panic!("on purpose, for the test") } else { 0.0 }, || 0.0));
    let show = |t: f64| hub.show(Picture { pid: WIDE, pts: t, dts: t, key: true, data: vec![9; 10], config: None });
    let platform = super::hub::Queue::new(WIDE);
    hub.join(&platform);
    show(0.0);
    bad.store(true, Ordering::SeqCst);
    let other = hub.clone();
    assert!(std::thread::spawn(move || other.sound(0.0, &[5; 10])).join().is_err());
    show(33.0);
    hub.sound(40.0, &[5; 10]);
    show(66.0);
    hub.sound(80.0, &[5; 10]);
    let came: Vec<i64> = (0..3).filter_map(|_| platform.pop(Duration::from_millis(200))).map(|f| f.time).collect();
    assert_eq!(came, [0, 33, 40], "what came before and after it reaches the platform");
}

/// Pictures of ffmpeg's own, with arguments that change while they come.
struct Scenes {
    feed: Mutex<Vec<String>>,
    asked: Mutex<Vec<String>>,
    shown: std::sync::atomic::AtomicUsize,
    over: AtomicBool,
}
impl super::feeder::Director for Scenes {
    fn going(&self) -> bool {
        !self.over.load(Ordering::SeqCst)
    }
    fn streaming(&self) -> bool {
        true
    }
    fn plan(&self, _: super::rate::Share, stand_in: bool) -> super::feeder::Plan {
        let args = if stand_in { vec!["null".into()] } else { self.feed.lock().unwrap().clone() };
        super::feeder::Plan { args, shows: "monitor".into(), guarded: false, owns: vec![], can_be_silent: true }
    }
    fn spawn(&self, args: &[String]) -> std::io::Result<std::process::Child> {
        use std::process::{Command, Stdio};
        self.asked.lock().unwrap().push(args[0].clone());
        let graph = format!("color=white:s=64x64:r=30,realtime,{},format=yuv420p", args[0]);
        Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", &graph, "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "15", "-streamid", "0:256", "-f", "mpegts", "-flush_packets", "1", "pipe:1"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
    }
    fn loads(&self) -> Option<Vec<super::rate::Taker>> {
        None
    }
    fn shown(&self, _: &super::feeder::Plan, _: u32, _: super::rate::Share, _: bool) {
        self.shown.fetch_add(1, Ordering::SeqCst);
    }
    fn failed(&self, _: &super::feeder::Plan, _: u32, _: usize, _: Duration, _: bool) -> bool {
        false
    }
    fn why(&self) -> String {
        String::new()
    }
}

#[test]
fn a_picture_fades_in_only_when_the_scene_is_another() {
    if std::process::Command::new("ffmpeg").arg("-version").output().is_err() {
        return eprintln!("no ffmpeg here");
    }
    let feed = |text: &str| vec![text.to_string()];
    let t0 = Instant::now();
    let hub = Arc::new(Hub::new(move || t0.elapsed().as_secs_f64() * 1000.0, || 0.0));
    let desk = Scenes { feed: Mutex::new(feed("{fade:15:a}null")), asked: Mutex::default(), shown: Default::default(), over: AtomicBool::new(false) };
    std::thread::scope(|s| {
        s.spawn(|| super::feeder::run(&desk, &hub));
        for (n, next) in ["{fade:15:a}hflip", "{fade:15:b}hflip", "{fade:20:b}vflip", "vflip", "{fade:15:a}vflip", "nosuchfilter,{fade:15:c}null", "{fade:15:c}null"].into_iter().enumerate() {
            let now = if n == 6 { until(10, || desk.asked.lock().unwrap().iter().any(|a| a.contains("nosuchfilter"))) } else { until(20, || desk.shown.load(Ordering::SeqCst) > n) };
            assert!(now, "{n}: {:?}", desk.asked.lock().unwrap());
            *desk.feed.lock().unwrap() = feed(next);
        }
        until(20, || desk.asked.lock().unwrap().last().is_some_and(|a| a == "fade=t=in:s=0:n=15,null"));
        desk.over.store(true, Ordering::SeqCst);
    });
    let asked = desk.asked.lock().unwrap().clone();
    assert_eq!(asked[..6], ["null", "hflip", "fade=t=in:s=0:n=15,hflip", "vflip", "vflip", "vflip"], "a start, a change, another scene, a change of it, Cut, Fade again: {asked:?}");
    assert_eq!(asked.last().unwrap(), "fade=t=in:s=0:n=15,null", "the scene that failed first still fades in: {asked:?}");
}

#[test]
fn a_see_through_webm_stays_see_through() {
    use super::media::{with_see_through, PROBE_ALPHA};
    use std::process::{Command, Stdio};
    let dir = std::env::temp_dir();
    let run = |exe: &str, args: &[&str]| Command::new(exe).args(args).stdin(Stdio::null()).output().map(|o| o.stdout);
    let feed = |file: &str| ["-re", "-i", file, "-frames:v", "1", "-vf", "alphaextract", "-f", "rawvideo", "-pix_fmt", "gray", "-"].map(String::from).to_vec();
    for (codec, decoder) in [("libvpx-vp9", "libvpx-vp9"), ("libvpx", "libvpx")] {
        let file = dir.join(format!("glint-alpha-{}-{codec}.webm", std::process::id())).to_string_lossy().into_owned();
        if run("ffmpeg", &["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=64x64:r=10:d=0.3,format=yuva420p,geq=lum=80:cb=90:cr=240:a=255*lt(X\\,32)", "-c:v", codec, "-auto-alt-ref", "0", "-pix_fmt", "yuva420p", &file]).is_err() {
            return eprintln!("no ffmpeg here");
        }
        let said = |f: &str| run("ffprobe", &[&PROBE_ALPHA[..], &[f]].concat()).map(|o| String::from_utf8_lossy(&o).into_owned()).unwrap_or_default();
        let args = with_see_through(feed(&file), said);
        assert_eq!(args[..5], ["-re", "-c:v", decoder, "-i", file.as_str()]);
        let alpha = run("ffmpeg", &args.iter().map(String::as_str).collect::<Vec<_>>()).unwrap();
        assert!(alpha.len() == 64 * 64 && alpha[8] > 240 && alpha[56] < 15, "{codec}: {} {:?}", alpha.len(), alpha.get(..64));
        let _ = std::fs::remove_file(&file);
    }
    for (file, said) in [("a.webm", "vp9\n"), ("a.webm", "av1\n1\n"), ("a.mp4", "vp9\n1\n")] {
        assert_eq!(with_see_through(feed(file), |_| said.into()), feed(file));
    }
}

/// An encoder that takes pictures neither from the card nor through the memory, as one for H.264 does above 4096 pixels.
struct Card {
    ways: Mutex<super::ways::Ways>,
    swaps: Vec<super::ways::OnCpu>,
    asked: Mutex<Vec<String>>,
    stood_in: AtomicBool,
    over: AtomicBool,
}
impl super::feeder::Director for Card {
    fn going(&self) -> bool {
        !self.over.load(Ordering::SeqCst)
    }
    fn streaming(&self) -> bool {
        true
    }
    fn plan(&self, _: super::rate::Share, stand_in: bool) -> super::feeder::Plan {
        let ways = self.ways.lock().unwrap();
        let feed = ["-c:v", "h264_nvenc", if ways.through_memory("nvenc") { "hwdownload" } else { "card" }].map(String::from).to_vec();
        let args = if stand_in { vec!["stand-in".into()] } else { super::ways::swap(feed, &self.swaps, |e| ways.on_cpu(e)) };
        super::feeder::Plan { args, shows: "monitor".into(), guarded: false, owns: vec![], can_be_silent: true }
    }
    fn spawn(&self, args: &[String]) -> std::io::Result<std::process::Child> {
        use std::process::{Command, Stdio};
        self.asked.lock().unwrap().push(args.join(" "));
        let mut c = Command::new("ffmpeg");
        if args.iter().any(|a| a.contains("nvenc")) {
            c.arg("-nonsense");
        } else {
            c.args(["-v", "error", "-f", "lavfi", "-i", "color=white:s=64x64:r=30,realtime,format=yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "15", "-streamid", "0:256", "-f", "mpegts", "-flush_packets", "1", "pipe:1"]);
        }
        c.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
    }
    fn loads(&self) -> Option<Vec<super::rate::Taker>> {
        None
    }
    fn shown(&self, _: &super::feeder::Plan, _: u32, _: super::rate::Share, stand_in: bool) {
        self.stood_in.store(stand_in, Ordering::SeqCst);
        self.over.store(true, Ordering::SeqCst);
    }
    fn failed(&self, plan: &super::feeder::Plan, _: u32, fails: usize, _: Duration, _: bool) -> bool {
        let lines = ["[h264_nvenc @ 01] Provided device doesn't support required NVENC features".to_string()];
        let in_memory = plan.args.iter().any(|a| a.contains("hwdownload"));
        self.ways.lock().unwrap().failed(&super::ways::Failed { args: &plan.args, lines: &lines, in_memory, fails, capture_alone: None, locked: false }, &self.swaps).is_some()
    }
    fn why(&self) -> String {
        String::new()
    }
}

#[test]
fn a_stream_whose_encoder_fails_shows_the_real_picture_with_another_one() {
    if std::process::Command::new("ffmpeg").arg("-version").output().is_err() {
        return eprintln!("no ffmpeg here");
    }
    let t0 = Instant::now();
    let hub = Arc::new(Hub::new(move || t0.elapsed().as_secs_f64() * 1000.0, || 0.0));
    let sv = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let swaps = vec![super::ways::OnCpu { encoder: "nvenc".into(), from: sv(&["-c:v", "h264_nvenc"]), to: sv(&["-c:v", "libx264"]), width: 5120, height: 1440, fps: 60 }];
    let card = Card { ways: Default::default(), swaps, asked: Mutex::default(), stood_in: AtomicBool::new(true), over: AtomicBool::new(false) };
    super::feeder::run(&card, &hub);
    assert_eq!(*card.asked.lock().unwrap(), ["-c:v h264_nvenc card", "-c:v h264_nvenc hwdownload", "-c:v libx264 hwdownload"]);
    assert!(!card.stood_in.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(8), "{:?}", t0.elapsed());
}

/// Twitch and TikTok over one internet connection that gets too slow. A new bitrate takes over a second and a half later,
/// as with a new ffmpeg.
#[test]
fn a_line_that_gets_slow_lowers_the_picture_that_does_not_fit_and_viewers_see_no_still_one() {
    use super::hub::TALL;
    use super::rate::{Rates, Share, Taker};
    let t0 = Instant::now();
    let hub = Arc::new(Hub::new(move || t0.elapsed().as_secs_f64() * 1000.0, || 0.0));
    let (first, second) = (Platform::start(), Platform::start());
    let line = Line::to(first.addr());
    let beside = line.also_to(second.addr());
    line.speed.store(1_000_000, Ordering::SeqCst);
    let sites: Vec<_> = [(line.port, WIDE, 3000), (beside.port, TALL, 1000)].into_iter().map(|(port, pid, kbps)| {
        let site = Arc::new(Site::new(hub.clone(), Target::new(&format!("rtmp://127.0.0.1:{port}/app"), "k").unwrap(), None, pid));
        let s = site.clone();
        std::thread::spawn(move || s.run(&|| About { kbps, ..About::default() }, &|| None, &|_| {}));
        (site, kbps)
    }).collect();
    let (mut rates, mut shown, mut next) = (Rates::default(), Share::default(), None::<(Instant, Share)>);
    let (mut v, mut a, mut since_key) = (0u64, 0u64, 0u64);
    let mut looked = Instant::now();
    while t0.elapsed() < Duration::from_secs(24) {
        std::thread::sleep(Duration::from_millis(5));
        let (now, ms) = (Instant::now(), t0.elapsed().as_secs_f64() * 1000.0);
        if ms > 4000.0 {
            line.speed.store(400_000, Ordering::SeqCst);
        }
        if let Some((_, share)) = next.take_if(|n| now >= n.0) {
            (shown, since_key) = (share, 0);
        }
        while v as f64 * 1000.0 / 30.0 < ms {
            let t = v as f64 * 1000.0 / 30.0;
            for (site, kbps) in &sites {
                let (key, bytes) = (since_key % 60 == 0, (kbps * shown.of(site.pid) / 100) as usize * 1000 / 8 / 32);
                hub.show(Picture { pid: site.pid, pts: t, dts: t, key, data: vec![9; if key { bytes * 6 } else { bytes }], config: (v == 0).then(|| vec![1, 2, 3]) });
            }
            (v, since_key) = (v + 1, since_key + 1);
        }
        while a as f64 * 1024.0 / 48.0 < ms - 100.0 {
            hub.sound(a as f64 * 1024.0 / 48.0, &[5; 427]);
            a += 1;
        }
        if looked.elapsed() >= Duration::from_millis(500) {
            looked = now;
            rates.look(now, &sites.iter().map(|(s, kbps)| Taker { pid: s.pid, kbps: *kbps, load: *s.load.lock().unwrap() }).collect::<Vec<_>>());
            if next.is_none() && rates.share() != shown {
                next = Some((now + Duration::from_millis(1500), rates.share()));
            }
        }
    }
    assert!((28..=55).contains(&shown.wide) && shown.tall == 100, "{shown:?}");
    for p in [&first, &second] {
        let video: Vec<u32> = tags(p, 0).iter().filter(|x| x.1 == 9 && !x.4).map(|x| x.2).collect();
        assert!(video.len() > 500 && video.windows(2).all(|w| w[1] - w[0] < 100), "{} pictures", video.len());
    }
    sites.iter().for_each(|(s, _)| s.order.store(TEAR, Ordering::SeqCst));
}
