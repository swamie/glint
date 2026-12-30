//! `glint.exe --stage-test report.txt`: the preview on the graphics card, with a picture of its own in place of the screen and a
//! page with a hole, in a window left of all screens that never takes the focus. The window is filmed and read, nothing is
//! saved. The rules are those of the trials P1, P3, P4 and P5 that this way was chosen by.
mod film;
mod lab;
mod pictures;
mod trail;

use crate::selftest::{wait_until, Report};
use crate::stage::run;
use crate::{util, win};
use film::Line;
use lab::*;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::time::{Duration, Instant};
use tauri::http::Response;
use tauri::{Manager, RunEvent};
use trail::{number_of, sight, trail, Colour, Sight};
use windows::core::{Error, Interface};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX};
use windows::Win32::System::Threading::{GetCurrentProcess, GetGuiResources, GetProcessHandleCount, GR_GDIOBJECTS, GR_USEROBJECTS};

pub type Check<'a> = dyn FnMut(&str, bool, String) + 'a;
type Part = fn(&Lab, &mut Check) -> Result<(), String>;

const WINDOWS_OWN: Colour = [7, 10, 16];
const BLACK: Colour = [0; 3];

fn near(a: Option<Colour>, b: Colour) -> bool {
    a.is_some_and(|a| a.iter().zip(b).all(|(a, b)| a.abs_diff(b) <= 6))
}

/// P1: the picture is in the hole in every filmed frame, and the page lies above it.
fn shows(lab: &Lab, fps: u32, check: &mut Check) -> Result<(), String> {
    const SECS: f64 = 8.0;
    lab.open(fps, COUNTS)?;
    std::thread::sleep(Duration::from_millis(500));
    let film = lab.film()?;
    let (mut frames, mut hole_ok, mut bar_ok, mut seen, mut back, mut last) = (0u32, 0u32, 0u32, 0u32, 0u32, 0u32);
    let (t0, first) = (Instant::now(), run::stage_said().counts);
    while t0.elapsed().as_secs_f64() < SECS {
        while let Some(f) = film.next(&[Line::Across(EDGE + 20), Line::Down(EDGE + 30)]).map_err(|e| e.to_string())? {
            frames += 1;
            let (w, edge, down) = (f.lines[0].len(), EDGE as usize + 6, &f.lines[1]);
            let spots = [f.lines[0][edge], f.lines[0][w / 2], f.lines[0][w - edge], down[down.len() - edge]];
            bar_ok += down.iter().any(|&[r, g, b]| r >= 200 && g <= 80 && b <= 60) as u32;
            let number = number_of(spots[0]).filter(|n| spots.iter().all(|s| number_of(*s) == Some(*n)));
            let Some(n) = number.filter(|n| (MADE.load(SeqCst) & 4095).wrapping_sub(*n) & 4095 <= fps / 2) else { continue };
            hole_ok += 1;
            if n != last {
                seen += 1;
                back += (last > 0 && n.wrapping_sub(last) & 4095 > 2048) as u32;
                last = n;
            }
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    let now = run::stage_said().counts;
    let pct = |n: u32| 100.0 * n as f64 / frames.max(1) as f64;
    let (due, drawn) = (now.due - first.due, now.drawn - first.drawn);
    let line = format!(
        "fps={fps} frames={frames} hole_ok_%={:.2} bar_ok_%={:.2} seen_per_s={:.1} drawn_per_s={:.1} wrong_order={back} due={due} late={} longest_ms={:.1}",
        pct(hole_ok),
        pct(bar_ok),
        seen as f64 / SECS,
        drawn as f64 / SECS,
        now.late - first.late,
        now.longest_ms
    );
    check("P1: the hole shows the newest picture in every frame, and the page lies above it", frames as f64 > SECS * 20.0 && pct(hole_ok) >= 99.9 && pct(bar_ok) >= 99.9 && back == 0, line.clone());
    check("P1: a picture is drawn each time one is due", due > 0 && drawn as f64 >= due as f64 * 0.99, line);
    drop(film);
    lab.close(false);
    Ok(())
}

/// From the first frame with an open hole to the last one there is a picture in it.
fn opens(lab: &Lab, check: &mut Check) -> Result<(), String> {
    let (done, window) = (AtomicBool::new(false), lab.window.0 as usize);
    let (rounds, seen) = std::thread::scope(|scope| {
        // Beside the opening: Windows leaves out frames while nobody takes them.
        let film = scope.spawn(|| -> Result<Seen, String> {
            let (film, mut seen) = (film_of(HWND(window as *mut _))?, vec![]);
            while !done.load(SeqCst) {
                while let Some(f) = film.next(&[Line::Across(EDGE + 20)]).map_err(|e| e.to_string())? {
                    seen.extend(sight(&f.lines[0], EDGE as usize).map(|s| (f.at, s)));
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            Ok(seen)
        });
        let rounds = (0..12).try_for_each(|_| {
            lab.open(60, RULER)?;
            std::thread::sleep(Duration::from_millis(60));
            lab.close(false);
            Ok::<_, String>(())
        });
        done.store(true, SeqCst);
        (rounds, film.join().unwrap_or_else(|_| Err("the filming crashed".into())))
    });
    rounds?;
    let (seen, mut opened) = (seen?, 0);
    let mut before = 0.0;
    for (_, s) in &seen {
        opened += (before == 0.0 && s.hole > 0.0) as u32;
        before = s.hole;
    }
    let t = trail(&seen);
    check("the hole opens on a picture and closes on one", t.empty == 0 && opened > 0, format!("opened={opened} frames={} empty={}; {}", t.frames, t.empty, t.wrong.iter().take(12).cloned().collect::<Vec<_>>().join("; ")));
    Ok(())
}

/// Every way out leaves the page with a background of its own, also when its hole is still open.
fn ends(lab: &Lab, check: &mut Check) -> Result<(), String> {
    lab.open(60, RULER)?;
    let open = lab.hole_colour();
    lab.close(true);
    let closed = lab.hole_colour();
    check("closed: the page has its own background again", open.is_some() && !near(open, WINDOWS_OWN) && near(closed, WINDOWS_OWN), format!("open={open:?} closed={closed:?}"));

    lab.eval("test.hole(false)");
    lab.open(60, RULER)?;
    lab.eval("location.reload()");
    let ready = heard("ready", 15.0);
    let ended = wait_until(3.0, 5, || !run::running());
    lab.eval("test.hole(true)");
    let after = lab.hole_colour();
    check("loaded again: the preview has ended and the background is back", ready && ended && near(after, WINDOWS_OWN), format!("ready={ready} ended={ended} hole={after:?}"));

    lab.eval("test.hole(false)");
    lab.open(60, RULER)?;
    hear_anew();
    let t0 = Instant::now();
    DOES.store(CARD_GONE, SeqCst);
    let lost = heard("lost", 20.0);
    let secs = t0.elapsed().as_secs_f64();
    lab.eval("test.hole(true)");
    let after = lab.hole_colour();
    check("the card stays away: three tries, then the page is told and has its background", lost && (3.0..12.0).contains(&secs) && !run::running() && near(after, WINDOWS_OWN), format!("lost={lost} after_s={secs:.1} hole={after:?}"));
    lab.eval("test.hole(false)");
    Ok(())
}

fn gives_way(lab: &Lab, check: &mut Check) -> Result<(), String> {
    let picture = |c: Option<Colour>| c.is_some() && !near(c, BLACK) && !near(c, WINDOWS_OWN);
    lab.open(60, RULER)?;
    let t0 = Instant::now();
    run::give_way();
    let (ms, held) = (t0.elapsed().as_secs_f64() * 1000.0, SOURCES.load(SeqCst));
    let meanwhile = lab.hole_colour();
    let again = wait_until(3.0, 5, || SOURCES.load(SeqCst) == 1);
    let secs = t0.elapsed().as_secs_f64();
    check("another capture gets the screen at once, and the last picture stays meanwhile", ms < 60.0 && held == 0 && again && secs > 0.8 && picture(meanwhile), format!("let_go_ms={ms:.1} sources={held} again_after_s={secs:.2} hole={meanwhile:?}"));

    let card = memory()?.card_mb;
    lab.show(false);
    let let_go = wait_until(0.2, 1, || SOURCES.load(SeqCst) == 0);
    let drawn = run::stage_said().counts.drawn;
    std::thread::sleep(Duration::from_millis(6000));
    let still = run::stage_said().counts.drawn == drawn;
    let hidden = memory()?.card_mb;
    hear_anew();
    lab.show(true);
    let back = heard("shown", 3.0);
    let colour = lab.hole_colour();
    check("hidden: the capture goes at once, nothing is drawn, after 5 s the memory is free, and it comes back", let_go && still && hidden < card && back && picture(colour), format!("let_go={let_go} still={still} card_mb={card:.1} hidden_card_mb={hidden:.1} back={back} hole={colour:?}"));
    lab.close(false);
    Ok(())
}

type Seen = Vec<(i64, Sight)>;

/// Films while the window is brought from one size to the next, each for `each` milliseconds. Also says which frames had
/// pixels that Windows calls see-through.
fn sized(lab: &Lab, sizes: &[(i32, i32)], each: f64) -> Result<(Seen, Vec<String>), String> {
    let film = lab.film()?;
    let (mut seen, mut leaks) = (vec![], vec![]);
    let start = Instant::now();
    for n in 0..=sizes.len() {
        if let Some(size) = sizes.get(n) {
            lab.size(*size);
        }
        let until = start + Duration::from_secs_f64(each / 1000.0 * (n + 1) as f64);
        while Instant::now() < until {
            while let Some(f) = film.next(&[Line::Across(EDGE + 20)]).map_err(|e| e.to_string())? {
                let size = sizes[n.min(sizes.len() - 1)];
                leaks.extend(f.leaks.map(|(count, first, rgba)| format!("{count} pixels from {first} of {} on, first {rgba:?}, window {} wide", f.lines[0].len(), size.0)));
                seen.extend(sight(&f.lines[0], EDGE as usize).map(|s| (f.at, s)));
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }
    Ok((seen, leaks))
}

/// P4: how far the picture trails the page while the window changes its size.
fn trails(lab: &Lab, check: &mut Check) -> Result<(), String> {
    let mut steps = vec![];
    let (mut size, mut step) = (SMALL, (9, 5));
    for _ in 0..950 {
        size = (size.0 + step.0, size.1 + step.1);
        let next = (size.0 + step.0, size.1 + step.1);
        if next.0 > LARGE.0 || next.1 > LARGE.1 || next.0 < SMALL.0 || next.1 < SMALL.1 {
            step = (-step.0, -step.1);
        }
        steps.push(size);
    }
    let jumps: Vec<_> = (0..50).map(|n| if n % 2 == 0 { LARGE } else { SMALL }).collect();
    for (name, sizes, each) in [("steps", &steps, 1000.0 / 60.0), ("jumps", &jumps, 180.0)] {
        // Without the preview first: what a window shows while it changes its size anyway.
        lab.size(SMALL);
        std::thread::sleep(Duration::from_millis(300));
        let some = &sizes[..sizes.len().min(180)];
        let (_, before) = sized(lab, some, each)?;
        lab.open(60, RULER)?;
        let (seen, leaks) = sized(lab, sizes, each)?;
        lab.close(false);
        let t = trail(&seen);
        let line = format!(
            "case={name} frames={} right={} empty={} ahead={} late_frames_p50={} p95={} max={} late_ms_p50={:.1} p95={:.1} max={:.1} gap_px_p95={:.0} old_size_after_100ms={}",
            t.frames, t.right, t.empty, t.ahead, t.late_frames[0], t.late_frames[1], t.late_frames[2], t.late_ms[0], t.late_ms[1], t.late_ms[2], t.gap_px_p95, t.old_after_100ms
        );
        // Two pictures at 60 a second. A film of a screen with 240 has four times as many frames in the same time.
        check("P4: the picture trails the page by two pictures at most", t.frames > 100 && t.late_ms[1] <= 34.0, format!("{line}; {}", t.wrong.iter().take(24).cloned().collect::<Vec<_>>().join("; ")));
        check("P4: no old size is left after 100 ms", t.old_after_100ms == 0, line.clone());
        check("P4: the open hole is never without a picture", t.empty == 0, line);
        let share = |n: usize, of: usize| n as f64 / of as f64;
        let first = |l: &[String]| l.iter().take(6).cloned().collect::<Vec<_>>().join("; ");
        check(
            "P4: no more of what is behind the window is seen than without the preview",
            share(leaks.len(), sizes.len()) <= share(before.len(), some.len()) + 0.01,
            format!("case={name} frames_with_it={} of {} sizes, without_the_preview={} of {}. With: {}. Without: {}", leaks.len(), sizes.len(), before.len(), some.len(), first(&leaks), first(&before)),
        );
    }
    lab.size(SMALL);
    Ok(())
}

struct Memory {
    private_mb: f64,
    card_mb: f64,
    handles: u32,
    user: u32,
    gdi: u32,
}

/// Of this process, on all graphics cards.
fn memory() -> Result<Memory, String> {
    let of = |e: Error| e.to_string();
    unsafe {
        let me = GetCurrentProcess();
        let mut m = PROCESS_MEMORY_COUNTERS_EX { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
        K32GetProcessMemoryInfo(me, &mut m as *mut _ as *mut PROCESS_MEMORY_COUNTERS, m.cb).ok().map_err(of)?;
        let mut handles = 0;
        GetProcessHandleCount(me, &mut handles).map_err(of)?;
        let cards: IDXGIFactory1 = CreateDXGIFactory1().map_err(of)?;
        let used = (0..).map_while(|i| cards.EnumAdapters1(i).ok()).filter_map(|c| {
            let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            c.cast::<IDXGIAdapter3>().ok()?.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut info).ok()?;
            Some(info.CurrentUsage as f64 / 1e6)
        });
        Ok(Memory { private_mb: m.PrivateUsage as f64 / 1e6, card_mb: used.sum(), handles, user: GetGuiResources(me, GR_USEROBJECTS), gdi: GetGuiResources(me, GR_GDIOBJECTS) })
    }
}

/// P5: nothing grows. Each round has a graphics device of its own.
fn grows(lab: &Lab, check: &mut Check) -> Result<(), String> {
    const ROUNDS: u32 = 100;
    let pause = |ms| std::thread::sleep(Duration::from_millis(ms));
    let mut at_20 = None;
    let mut lines = vec![];
    for round in 1..=ROUNDS {
        lab.open(60, RULER)?;
        pause(120);
        lab.size(if round % 2 == 0 { SMALL } else { (1100, 700) });
        pause(60);
        lab.show(false);
        pause(30);
        lab.show(true);
        pause(60);
        lab.close(false);
        if round % 10 == 0 {
            let m = memory()?;
            lines.push(format!("round={round} private_mb={:.1} card_mb={:.1} handles={} user_objects={} gdi_objects={}", m.private_mb, m.card_mb, m.handles, m.user, m.gdi));
            if round == 20 {
                at_20 = Some(m);
            }
        }
    }
    let (from, to) = (at_20.ok_or("no measurement")?, memory()?);
    let rounds = (ROUNDS - 20) as f64;
    let each = ((to.private_mb - from.private_mb) / rounds, (to.card_mb - from.card_mb) / rounds);
    let more = [(from.handles, to.handles), (from.user, to.user), (from.gdi, to.gdi)].map(|(a, b)| b as i64 - a as i64);
    check("P5: memory does not grow from round to round", each.0 <= 0.1 && each.1 <= 0.1, format!("private_mb_a_round={:.3} card_mb_a_round={:.3}; {}", each.0, each.1, lines.join("; ")));
    check("P5: no handles or objects are left behind", more.iter().all(|m| *m <= 5), format!("handles={:+} user_objects={:+} gdi_objects={:+}", more[0], more[1], more[2]));
    Ok(())
}

/// The screens themselves, one after the other in one preview. Only counts are looked at.
fn real(lab: &Lab, check: &mut Check) -> Result<(), String> {
    REAL.store(true, SeqCst);
    let all = win::monitors();
    let opened = lab.open(60, RULER);
    for (i, m) in all.iter().enumerate().filter(|_| opened.is_ok()) {
        if i > 0 {
            lab.eval(&format!("test.look({})", serde_json::to_string(&m.id).unwrap_or_default()));
        }
        let shown = heard("shown", 5.0);
        std::thread::sleep(Duration::from_millis(2500));
        let said = run::stage_said();
        let size = (m.width, m.height);
        check("the real screen is captured and drawn", shown && !heard("lost", 0.0) && said.screen == size && said.counts.captured > 0, format!("monitor={} {said}", i + 1));
    }
    lab.close(false);
    REAL.store(false, SeqCst);
    opened
}

fn in_the_window(app: &tauri::AppHandle, r: &mut Report) {
    let lab = match Lab::new(app) {
        Ok(l) => l,
        Err(e) => return r.check("the window with the hole opens", false, e),
    };
    run::watch(&lab.page);
    let ready = heard("ready", 30.0);
    r.check("the page with the hole is ready", ready, heard_all());
    let parts: [(&str, Part); 8] = [
        ("60 a second", |l, c| shows(l, 60, c)),
        ("144 a second", |l, c| shows(l, 144, c)),
        ("the opening", opens),
        ("the ways out", ends),
        ("giving way", gives_way),
        ("the trailing", trails),
        ("the growth", grows),
        ("the real screens", real),
    ];
    for (name, part) in parts.into_iter().filter(|_| ready) {
        let t0 = Instant::now();
        if let Err(e) = part(&lab, &mut |n, ok, d| r.check(n, ok, d)) {
            r.check(&format!("{name}: the test itself runs to its end"), false, e);
            lab.close(false);
        }
        r.line(&format!("     {name}: {:.0} s", t0.elapsed().as_secs_f64()));
    }
    run::quit();
    let _ = lab.page.destroy();
}

pub fn self_test(report_path: &str) {
    let _ = std::fs::remove_file(report_path);
    let mut r = Report::new(report_path);
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        return r.check("refused", false, "set GLINT_DATA_DIR so the real library and settings are never touched");
    }
    util::log("stage test");
    pictures::run(&mut |n, ok, d| r.check(n, ok, d));
    let monitor = win::monitors().into_iter().next().map(|m| m.id).unwrap_or_default();
    let page = PAGE.replace("MONITOR", &serde_json::to_string(&monitor).unwrap_or_default());
    // WebView2 data of its own: the real one may be in use by a running Glint.
    let mut context = crate::app::context();
    context.config_mut().identifier = "app.glint.clips.selftest3".into();
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("tauri", move |_, _| Response::builder().header("Content-Type", "text/html; charset=utf-8").body(page.clone().into_bytes()).unwrap())
        .invoke_handler(tauri::generate_handler![stage_test_says, stage_test_open, run::stage_scene, run::stage_close, run::stage_said])
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                run::page_gone(webview.label());
            }
        })
        .build(context);
    let app = match app {
        Ok(a) => a,
        Err(e) => return r.check("the window system starts", false, e.to_string()),
    };
    guard(r.path.clone());
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        in_the_window(&handle, &mut r);
        r.line(&format!("{} checks, {} failed", r.passed + r.failed, r.failed));
        if let Ok(own) = handle.path().app_local_data_dir() {
            wait_until(10.0, 500, || std::fs::remove_dir_all(&own).is_ok() || !own.exists());
        }
        handle.exit(0);
    });
    app.run(|_, event| {
        if let RunEvent::ExitRequested { api, code: None, .. } = event {
            api.prevent_exit();
        }
    });
}
