//! The one thread that owns the graphics card, the capture and the picture below the page. Whoever wants something else
//! shown leaves a scene in the `Link` and wakes it.
use super::super::capture::pace::{Pace, Tally};
use super::super::draw::pane::Pane;
use super::super::draw::{device, place, Brush, SHADERS};
use super::super::{Counts, Got, Scene, Source, Tell};
use crate::{util, win};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use windows::core::{Error, Interface, HSTRING, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LUID, RECT, WAIT_OBJECT_0};
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext};
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::{EnumDisplaySettingsW, GetMonitorInfoW, MonitorFromWindow, DEVMODEW, ENUM_CURRENT_SETTINGS, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Threading::*;
use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsIconic, IsWindowVisible};

/// `card_of`: the card a monitor is connected to. `open`: a source there, by the player's `method`.
pub struct Eyes {
    pub card_of: fn(&str) -> Option<IDXGIAdapter1>,
    pub open: fn(&ID3D11Device, &ID3D11DeviceContext, &str, &str) -> Result<Box<dyn Source>, String>,
    pub method: String,
}

/// So long nobody sees the picture before its memory is given back.
const FORGETS: Duration = Duration::from_secs(5);
const LOOKS: Duration = Duration::from_millis(500);
/// Another capture of Glint's has started within this time, whatever is left for a preview then.
const ROOM_FOR: Duration = Duration::from_secs(1);
const TRIES: usize = 3;
const TRIES_WITHIN: Duration = Duration::from_secs(30);
const RETRY: Duration = Duration::from_secs(2);

struct Event(HANDLE);

unsafe impl Send for Event {}
unsafe impl Sync for Event {}

impl Event {
    fn new() -> windows::core::Result<Event> {
        unsafe { CreateEventW(None, false, false, PCWSTR::null()) }.map(Event)
    }

    fn set(&self) {
        let _ = unsafe { SetEvent(self.0) };
    }
}

impl Drop for Event {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// What the thread and everybody else share.
pub struct Link {
    scene: Mutex<(u64, Option<Scene>)>,
    stop: AtomicBool,
    wake: Event,
    /// When another capture of Glint's asked for the screen.
    room: Mutex<Option<Instant>>,
    /// The thread has a source open.
    holds: AtomicBool,
    said: Mutex<Said>,
}

/// Every value in the locks is whole at any time, also after a panic.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Link {
    pub fn new() -> Result<Link, String> {
        Ok(Link { scene: Mutex::new((0, None)), stop: AtomicBool::new(false), wake: Event::new().map_err(|e| e.to_string())?, room: Mutex::new(None), holds: AtomicBool::new(false), said: Mutex::default() })
    }

    /// Only the newest counts: requests of the page can overtake each other.
    pub fn show(&self, scene: Scene) {
        let mut newest = lock(&self.scene);
        if scene.seq < newest.0 {
            return;
        }
        *newest = (scene.seq, Some(scene));
        drop(newest);
        self.wake.set();
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.wake.set();
    }

    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// The window was shown, hidden or sized: do not wait for the next look at it.
    pub fn look_again(&self) {
        self.wake.set();
    }

    /// Returns when the capture is let go, or after half a second.
    pub fn give_way(&self) {
        *lock(&self.room) = Some(Instant::now());
        self.wake.set();
        let t0 = Instant::now();
        while self.holds.load(Ordering::SeqCst) && t0.elapsed() < Duration::from_millis(500) {
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    pub fn said(&self) -> Said {
        lock(&self.said).clone()
    }

    fn take(&self) -> Option<Scene> {
        lock(&self.scene).1.take()
    }

    fn room_until(&self) -> Option<Instant> {
        lock(&self.room).map(|at| at + ROOM_FOR).filter(|until| Instant::now() < *until)
    }

    /// `true`: it was stopped meanwhile.
    fn sleep(&self, long: Duration) -> bool {
        let until = Instant::now() + long;
        while !self.stopped() && Instant::now() < until {
            unsafe { WaitForSingleObject(self.wake.0, (until - Instant::now()).as_millis() as u32 + 1) };
        }
        self.stopped()
    }
}

/// The preview for a person who looks for a fault: the bug report, the log and the tests.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Said {
    pub way: String,
    /// What the capture says about itself.
    pub method: String,
    pub card: String,
    pub screen: (u32, u32),
    pub shown: Vec<(u32, u32)>,
    pub fps: u32,
    pub counts: Counts,
}

impl std::fmt::Display for Said {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let shown: Vec<String> = self.shown.iter().map(|(w, h)| format!("{w}x{h}")).collect();
        let c = &self.counts;
        write!(f, "Preview: behind the page, {}, drawn on {}, {}x{} -> {}", self.method, self.card, self.screen.0, self.screen.1, if shown.is_empty() { "nothing".into() } else { shown.join(" and ") })?;
        write!(f, ", {} a second asked, {} due, {} captured, {} drawn, {} late, longest step {:.0} ms", self.fps, c.due, c.captured, c.drawn, c.late, c.longest_ms)
    }
}

/// How often something may fail before it is given up.
#[derive(Default)]
struct Tries(Vec<Instant>);

impl Tries {
    /// How long to wait before the next try, `None` when there were enough.
    fn next(&mut self, now: Instant) -> Option<Duration> {
        self.0.retain(|t| now.duration_since(*t) < TRIES_WITHIN);
        if self.0.len() >= TRIES {
            return None;
        }
        self.0.push(now);
        Some(if self.0.len() == 1 { Duration::ZERO } else { RETRY })
    }
}

struct Clock {
    timer: HANDLE,
    per_second: i64,
}

#[derive(PartialEq)]
enum Woke {
    Called,
    Due,
    /// The picture below the page takes the next one.
    Turn,
}

impl Clock {
    fn new() -> windows::core::Result<Clock> {
        let make = |flags| unsafe { CreateWaitableTimerExW(None, PCWSTR::null(), flags, TIMER_ALL_ACCESS.0) };
        let mut per_second = 0;
        unsafe { QueryPerformanceFrequency(&mut per_second)? };
        // Before Windows 10 1803 there is only the timer with steps of 15.6 ms.
        Ok(Clock { timer: make(CREATE_WAITABLE_TIMER_HIGH_RESOLUTION).or_else(|_| make(0))?, per_second: per_second.max(1) })
    }

    /// Microseconds.
    fn now(&self) -> i64 {
        let mut ticks = 0;
        let _ = unsafe { QueryPerformanceCounter(&mut ticks) };
        (ticks as i128 * 1_000_000 / self.per_second as i128) as i64
    }

    fn wait(&self, link: &Link, until: i64, turn: Option<HANDLE>) -> Woke {
        let left = (until - self.now()).max(0);
        let set = left > 0 && unsafe { SetWaitableTimer(self.timer, &(-left * 10), 0, None, None, false) }.is_ok();
        let all = [Some(link.wake.0), turn, set.then_some(self.timer)].into_iter().flatten().collect::<Vec<_>>();
        let long = if left == 0 { 0 } else { (left / 1000) as u32 + 100 };
        let woke = unsafe { WaitForMultipleObjects(&all, false, long) };
        match woke.0.wrapping_sub(WAIT_OBJECT_0.0) as usize {
            0 => Woke::Called,
            1 if turn.is_some() => Woke::Turn,
            _ => Woke::Due,
        }
    }
}

impl Drop for Clock {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.timer) };
    }
}

struct Com;

impl Com {
    /// Graphics Capture needs it.
    fn new() -> Com {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Com
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

enum End {
    Stopped,
    /// The scene wants a monitor on another graphics card.
    OtherCard,
    /// The driver restarted or the card is gone: everything made on it is lost.
    CardGone(String),
    Failed(String),
}

fn end_of(e: Error, device: &ID3D11Device) -> End {
    /// What Present says in place of DXGI_ERROR_DEVICE_REMOVED on some systems (winerror's D3DDDIERR_DEVICEREMOVED).
    const REMOVED: i32 = 0x88760870u32 as i32;
    let gone = [DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET, DXGI_ERROR_DEVICE_HUNG, DXGI_ERROR_DRIVER_INTERNAL_ERROR].contains(&e.code()) || e.code().0 == REMOVED;
    let why = unsafe { device.GetDeviceRemovedReason() };
    match why {
        Err(reason) => End::CardGone(format!("{:#010x}, {:#010x}", e.code().0, reason.code().0)),
        Ok(()) if gone => End::CardGone(format!("{:#010x}", e.code().0)),
        Ok(()) => End::Failed(format!("the graphics card refused: {:#010x}", e.code().0)),
    }
}

/// Runs until the link is stopped, or until it cannot go on: then the error says why. `started` hears once whether it works
/// at all; an error before that is only told there.
pub fn run(link: &Link, window: HWND, mut scene: Scene, eyes: Eyes, started: &Sender<Result<(), String>>, tell: &dyn Fn(Tell)) -> Result<(), String> {
    let _com = Com::new();
    let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) };
    let clock = Clock::new().map_err(|e| e.to_string())?;
    let (mut tries, mut tally, mut first) = (Tries::default(), Tally::default(), true);
    loop {
        if let Some(newer) = link.take() {
            scene = newer;
        }
        if link.stopped() {
            return Ok(());
        }
        // From here on, so that `give_way` also waits for a source that is just being opened.
        link.holds.store(true, Ordering::SeqCst);
        let made = Card::new(window, &scene, &eyes);
        link.holds.store(made.is_ok(), Ordering::SeqCst);
        let end = match made {
            Ok(mut card) => {
                if std::mem::take(&mut first) {
                    let _ = started.send(Ok(()));
                }
                let end = card.run(link, window, &mut scene, &clock, &mut tally, tell);
                link.holds.store(false, Ordering::SeqCst);
                end
            }
            Err(why) if first => return Err(why),
            Err(why) => End::CardGone(why),
        };
        match end {
            End::Stopped => return Ok(()),
            End::OtherCard => {}
            End::Failed(why) => return Err(why),
            End::CardGone(why) => {
                util::log(&format!("stage: the graphics card is gone: {why}"));
                let Some(wait) = tries.next(Instant::now()) else { return Err(format!("the graphics card did not come back: {why}")) };
                if link.sleep(wait) {
                    return Ok(());
                }
            }
        }
    }
}

/// Everything made on one graphics card. The order is the one in which it ends.
struct Card<'a> {
    source: Option<Box<dyn Source>>,
    brush: Brush,
    pane: Pane,
    context: ID3D11DeviceContext,
    device: ID3D11Device,
    luid: LUID,
    name: String,
    eyes: &'a Eyes,
}

impl<'a> Card<'a> {
    fn new(window: HWND, scene: &Scene, eyes: &'a Eyes) -> Result<Card<'a>, String> {
        let hr = |what: &str| { let what = what.to_string(); move |e: Error| format!("{what}: {:#010x}", e.code().0) };
        let (device, context) = device((eyes.card_of)(&scene.monitor).as_ref()).map_err(hr("no Direct3D 11"))?;
        let desc = unsafe { device.cast::<IDXGIDevice>().and_then(|d| d.GetAdapter()).and_then(|a| a.GetDesc()) }.map_err(hr("no graphics card"))?;
        let brush = Brush::new(&device, &context, &SHADERS).map_err(hr("the shaders were refused"))?;
        let pane = Pane::new(window, &device, &context).map_err(hr("nothing can be drawn below the page"))?;
        let source = (eyes.open)(&device, &context, &scene.monitor, &eyes.method)?;
        let name = String::from_utf16_lossy(desc.Description.split(|c| *c == 0).next().unwrap_or_default());
        Ok(Card { source: Some(source), brush, pane, context, device, luid: desc.AdapterLuid, name, eyes })
    }

    fn has(&self, monitor: &str) -> bool {
        (self.eyes.card_of)(monitor).and_then(|c| unsafe { c.GetDesc1() }.ok()).is_some_and(|d| (d.AdapterLuid.HighPart, d.AdapterLuid.LowPart) == (self.luid.HighPart, self.luid.LowPart))
    }

    fn free(&mut self) -> windows::core::Result<()> {
        self.brush = Brush::new(&self.device, &self.context, &SHADERS)?;
        self.pane.clear();
        Ok(())
    }

    fn run(&mut self, link: &Link, window: HWND, scene: &mut Scene, clock: &Clock, tally: &mut Tally, tell: &dyn Fn(Tell)) -> End {
        let mut pace = Pace::new(scene.fps, refresh_rate(window), clock.now());
        // `told`: the page knows that this is below it. `blank`: nothing of the monitor before may be seen any more.
        let (mut told, mut dirty, mut blank) = (false, true, false);
        let mut away: Option<Instant> = None;
        let mut looked = Instant::now();
        let (mut tries, mut open_at) = (Tries::default(), Instant::now());
        let mut method = String::new();
        link.holds.store(self.source.is_some(), Ordering::SeqCst);
        loop {
            let until = if away.is_some() { clock.now() + LOOKS.as_micros() as i64 } else { pace.due() };
            let turn = if dirty && away.is_none() { self.pane.turn() } else { None };
            if clock.wait(link, until, turn) == Woke::Turn {
                self.pane.granted();
            }
            if link.stopped() {
                return End::Stopped;
            }
            if let Some(new) = link.take() {
                if new.monitor != scene.monitor {
                    if !self.has(&new.monitor) {
                        *scene = new;
                        return End::OtherCard;
                    }
                    self.source = None;
                    self.brush.forget();
                    self.pane.changed();
                    (told, blank, open_at, tries) = (false, true, Instant::now(), Tries::default());
                }
                if new.fps != scene.fps {
                    pace.rate(new.fps, refresh_rate(window));
                }
                told &= new.stages.iter().enumerate().all(|(i, s)| !s.seen || scene.stages.get(i).is_some_and(|before| before.seen));
                if new.stages != scene.stages {
                    self.pane.changed();
                    dirty = true;
                }
                *scene = new;
            }
            let now = Instant::now();
            if let Some(until) = link.room_until() {
                self.source = None;
                open_at = until;
            }
            link.holds.store(self.source.is_some(), Ordering::SeqCst);

            if !in_sight(window) || !scene.stages.iter().any(|s| s.seen) {
                let since = *away.get_or_insert(now);
                self.source = None;
                link.holds.store(false, Ordering::SeqCst);
                if now.duration_since(since) >= FORGETS && self.pane.size() != (0, 0) {
                    if let Err(e) = self.free() {
                        return end_of(e, &self.device);
                    }
                }
                continue;
            }
            if away.take().is_some() {
                (told, dirty) = (false, true);
                // Nobody waited for a picture meanwhile: it is no long step.
                tally.asked(false, clock.now());
            }
            if now.duration_since(looked) >= LOOKS {
                looked = now;
                if !self.pane.is_whole() {
                    return End::CardGone("noticed while nothing was drawn".into());
                }
                pace.rate(scene.fps, refresh_rate(window));
            }

            if self.source.is_none() && now >= open_at {
                match (self.eyes.open)(&self.device, &self.context, &scene.monitor, &self.eyes.method) {
                    Ok(s) => {
                        self.source = Some(s);
                        link.holds.store(true, Ordering::SeqCst);
                    }
                    Err(why) => match tries.next(now) {
                        Some(wait) => {
                            util::log(&format!("stage: no capture: {why}"));
                            open_at = now + wait.max(LOOKS);
                        }
                        None => return End::Failed(why),
                    },
                }
            }
            let mut fresh = false;
            if clock.now() >= pace.due() {
                match self.source.as_mut().map(|s| (s.newest(), s)) {
                    Some((Got::New, s)) => {
                        if let Some(screen) = s.screen() {
                            if let Err(e) = self.brush.look_at(screen) {
                                return end_of(e, &self.device);
                            }
                            (fresh, dirty) = (true, true);
                        }
                    }
                    Some((Got::Same, _)) | None => {}
                    Some((Got::Reopen, _)) => (self.source, open_at) = (None, now),
                    Some((Got::OtherMethod(why), _)) => {
                        util::log(&format!("stage: this way of capturing ended: {:#010x}", why.0));
                        (self.source, open_at) = (None, now);
                    }
                    Some((Got::DeviceGone, _)) => return End::CardGone("the capture says so".into()),
                }
                tally.asked(fresh, clock.now());
                tally.missed(pace.done(clock.now()));
            }
            if let Err(e) = self.pane.tidy() {
                return end_of(e, &self.device);
            }
            let size = self.wanted_size(window);
            dirty |= size != self.pane.size();
            if dirty && (blank || self.brush.has_picture()) {
                match self.draw(size, scene) {
                    Ok(true) => {
                        dirty = false;
                        blank = false;
                        if self.brush.has_picture() {
                            tally.drawn(clock.now());
                            if !std::mem::replace(&mut told, true) {
                                tell(Tell::Shown { seq: scene.seq });
                            }
                        }
                    }
                    Ok(false) if fresh => tally.late(),
                    Ok(false) => {}
                    Err(e) => return end_of(e, &self.device),
                }
            }
            self.say(link, scene, tally, &mut method);
        }
    }

    /// `false`: Windows does not take another picture yet.
    fn draw(&mut self, size: (u32, u32), scene: &Scene) -> windows::core::Result<bool> {
        let Some((out, anew)) = self.pane.next(size)? else { return Ok(false) };
        self.brush.paint(&out, &scene.stages, anew)?;
        self.pane.present(place::touched(&scene.stages, size))?;
        Ok(true)
    }

    /// As large as the monitor from the start: a window that grows needs no other one then.
    fn wanted_size(&self, window: HWND) -> (u32, u32) {
        let (have, inside) = (self.pane.size(), client_size(window));
        if have.0 > 0 && inside.0 <= have.0 && inside.1 <= have.1 {
            return have;
        }
        let screen = monitor_size(window);
        (inside.0.max(screen.0).max(1), inside.1.max(screen.1).max(1))
    }

    fn say(&self, link: &Link, scene: &Scene, tally: &Tally, method: &mut String) {
        let mut said = lock(&link.said);
        said.counts = tally.counts.clone();
        said.fps = scene.fps;
        said.shown.clear();
        said.shown.extend(scene.stages.iter().filter(|s| s.seen).map(|s| (s.quad.w, s.quad.h)));
        let Some(source) = &self.source else { return };
        if let Some(s) = source.screen() {
            said.screen = place::upright(s.w, s.h, s.turned);
        }
        // What it says takes some work to write, and changes only with the source or its trouble.
        if tally.counts.due % 64 == 1 || said.method.is_empty() {
            said.method = source.say();
            said.card.clone_from(&self.name);
            said.way = "native".into();
            if *method != said.method {
                method.clone_from(&said.method);
                util::log(&format!("stage: {method}"));
            }
        }
    }
}

/// Hidden, minimized or in the tray the window shows nothing, and neither WebView2 nor DXGI says so.
fn in_sight(window: HWND) -> bool {
    unsafe { IsWindowVisible(window).as_bool() && !IsIconic(window).as_bool() }
}

fn client_size(window: HWND) -> (u32, u32) {
    let mut r = RECT::default();
    let _ = unsafe { GetClientRect(window, &mut r) };
    (r.right.max(0) as u32, r.bottom.max(0) as u32)
}

fn monitor_size(window: HWND) -> (u32, u32) {
    let mut m = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
    let _ = unsafe { GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut m) };
    ((m.rcMonitor.right - m.rcMonitor.left).max(0) as u32, (m.rcMonitor.bottom - m.rcMonitor.top).max(0) as u32)
}

/// Of the monitor the window is on; 0 when Windows does not say.
fn refresh_rate(window: HWND) -> f64 {
    let Some(name) = win::monitor_under(window.0 as usize as u64) else { return 0.0 };
    let mut mode = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
    let known = unsafe { EnumDisplaySettingsW(&HSTRING::from(format!(r"\\.\{name}")), ENUM_CURRENT_SETTINGS, &mut mode) }.as_bool();
    // 0 and 1 stand for the hardware's own rate.
    if known && mode.dmDisplayFrequency > 1 { mode.dmDisplayFrequency as f64 } else { 0.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_failures_in_half_a_minute_are_enough() {
        let (mut t, t0) = (Tries::default(), Instant::now());
        let at = |s: u64| t0 + Duration::from_secs(s);
        assert_eq!([t.next(at(0)), t.next(at(1)), t.next(at(5)), t.next(at(29))], [Some(Duration::ZERO), Some(RETRY), Some(RETRY), None]);
        assert_eq!((t.next(at(30)), t.next(at(30))), (Some(RETRY), None));
        assert_eq!(t.next(at(90)), Some(Duration::ZERO));
    }

    #[test]
    fn only_the_newest_scene_is_kept() {
        let link = Link::new().unwrap();
        let scene = |seq| Scene { seq, monitor: "m".into(), fps: 60, stages: vec![] };
        [3, 5, 4].into_iter().for_each(|s| link.show(scene(s)));
        assert_eq!(link.take().map(|s| s.seq), Some(5));
        assert_eq!(link.take(), None);
        link.show(scene(4));
        assert_eq!(link.take(), None);
        link.stop();
        assert!(link.sleep(Duration::from_secs(9)));
    }

    #[test]
    fn a_wait_ends_when_it_is_due_or_somebody_calls() {
        let (clock, link) = (Clock::new().unwrap(), Link::new().unwrap());
        let t0 = clock.now();
        assert!(clock.wait(&link, t0 + 20_000, None) == Woke::Due);
        assert!((19_000..300_000).contains(&(clock.now() - t0)));
        link.look_again();
        assert!(clock.wait(&link, clock.now() + 5_000_000, None) == Woke::Called);
        let turn = Event::new().unwrap();
        turn.set();
        assert!(clock.wait(&link, clock.now() + 5_000_000, Some(turn.0)) == Woke::Turn);
        assert!(clock.wait(&link, 0, Some(turn.0)) == Woke::Due);
    }
}
