//! The newest picture of one monitor in a texture of our own, by Desktop Duplication or by Windows Graphics Capture.
pub mod choice;
mod dda;
pub mod pace;
mod painter;
pub mod pointer;
mod wgc;

use super::{Got, Screen, Source, Turn};
use crate::{capture2, polish, win};
use choice::{End, Method, Next, Trouble};
use dda::Dda;
use std::cell::RefCell;
use std::fmt::Write;
use std::time::{Duration, Instant};
use wgc::Wgc;
use windows::core::{Error, Interface, Result, HRESULT};
use windows::Win32::Foundation::{E_ACCESSDENIED, E_FAIL};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::Performance::QueryPerformanceFrequency;
use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};

/// How often a source without news looks at what Windows is doing.
const LOOK: Duration = Duration::from_millis(500);

thread_local! {
    static TROUBLE: RefCell<Trouble> = RefCell::default();
}

fn trouble<T>(f: impl FnOnce(&mut Trouble) -> T) -> T {
    TROUBLE.with(|t| f(&mut t.borrow_mut()))
}

/// The graphics card the monitor (its `win::Monitor::id`) is connected to. Desktop Duplication only works on a device made there.
pub fn card_of(monitor: &str) -> Option<IDXGIAdapter1> {
    let handle = Place::of(monitor)?.handle;
    let cards: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.ok()?;
    (0..).map_while(|i| unsafe { cards.EnumAdapters1(i) }.ok()).find(|card| output_on(card, handle).is_some())
}

/// `monitor` is a `win::Monitor::id`. Called again after `Got::Reopen` and `Got::OtherMethod`, on the same thread, it takes what
/// was learned from the source before into account. A locked PC or a monitor that was unplugged is no error: the source then
/// waits by itself.
///
/// `method`: the player's setting, "auto", "wgc" or "dda".
pub fn open(device: &ID3D11Device, context: &ID3D11DeviceContext, monitor: &str, method: &str) -> std::result::Result<Box<dyn Source>, String> {
    let now = Instant::now();
    let source = |way, place| Box::new(Capture { device: device.clone(), monitor: monitor.to_string(), way, place, screen: None, begun: now, looked: now, taken: false }) as Box<dyn Source>;
    let Some(place) = Place::of(monitor) else {
        return if trouble(|t| t.knows(monitor)) { Ok(source(None, None)) } else { Err("the monitor is not connected".into()) };
    };
    let (output, card) = (output_for(device, place.handle), card_name(device));
    trouble(|t| t.on(monitor, &format!("{:?} {card}", place.size)));
    let mut why = String::new();
    let mut passes = false;
    for method in trouble(|t| t.order(first_choice(method), now)) {
        let way = match method {
            Method::Dda => output.as_ref().ok_or_else(|| Error::from(DXGI_ERROR_UNSUPPORTED)).and_then(|o| Dda::new(o, device, context)).map(Way::Dda),
            Method::Wgc => Wgc::new(place.handle, device, context).map(Way::Wgc),
        };
        let e = match way {
            Ok(way) => return Ok(source(Some(way), Some(place))),
            Err(e) => e.code(),
        };
        let _ = write!(why, "{}{method} refused: {:#010X}", if why.is_empty() { "" } else { ", " }, e.0);
        let end = end_of(e);
        passes |= end != End::Refused;
        if matches!(end, End::Lost | End::DeviceGone) {
            break;
        }
    }
    if win::screen_taken() || place.changed(monitor) || (passes && trouble(|t| t.may_pass(now))) {
        return Ok(source(None, Some(place)));
    }
    Err(if why.is_empty() { "both ways of capturing were refused a moment ago".into() } else { why })
}

struct Place {
    handle: HMONITOR,
    size: (u32, u32),
    hz: u32,
}

impl Place {
    fn of(monitor: &str) -> Option<Place> {
        let m = win::monitors().into_iter().find(|m| m.id == monitor)?;
        let (handle, _) = win::monitor_handles().into_iter().find(|(_, name)| name.eq_ignore_ascii_case(&m.name))?;
        Some(Place { handle: HMONITOR(handle as usize as *mut _), size: (m.width, m.height), hz: m.hz })
    }

    fn changed(&self, monitor: &str) -> bool {
        Place::of(monitor).is_none_or(|now| (now.handle, now.size) != (self.handle, self.size))
    }
}

enum Way {
    Dda(Dda),
    Wgc(Wgc),
}

impl Way {
    fn method(&self) -> Method {
        match self {
            Way::Dda(_) => Method::Dda,
            Way::Wgc(_) => Method::Wgc,
        }
    }
}

struct Capture {
    device: ID3D11Device,
    monitor: String,
    /// `None` while no way works, and after the way that did has ended.
    way: Option<Way>,
    place: Option<Place>,
    screen: Option<Screen>,
    begun: Instant,
    looked: Instant,
    taken: bool,
}

impl Source for Capture {
    fn newest(&mut self) -> Got {
        let got = match &mut self.way {
            None => Ok(false),
            Some(Way::Dda(d)) => d.newest(&mut self.screen),
            Some(Way::Wgc(w)) => w.newest(&mut self.screen),
        };
        match got {
            Ok(true) => {
                trouble(Trouble::picture_came);
                Got::New
            }
            Ok(false) => self.look(),
            Err(e) => self.ended(e.code()),
        }
    }

    fn screen(&self) -> Option<&Screen> {
        self.screen.as_ref()
    }

    fn say(&self) -> String {
        let mut s = match &self.way {
            Some(way) => way.method().to_string(),
            None => "waiting for the screen".into(),
        };
        if let Some(p) = &self.place {
            let hdr = output_for(&self.device, p.handle).is_some_and(|o| is_hdr(&o));
            let _ = write!(s, " on {}, {}x{} at {} Hz{}", card_name(&self.device), p.size.0, p.size.1, p.hz, if hdr { ", HDR" } else { "" });
        }
        if let Some(Way::Dda(d)) = &self.way {
            if d.turned() != Turn::None {
                let _ = write!(s, ", turned ({:?})", d.turned());
            }
            if let Some(e) = d.pointer_fault() {
                let _ = write!(s, ", without the pointer ({e})");
            }
        }
        s
    }
}

impl Capture {
    /// The capture is dropped here: Windows gives a program only one duplication of a screen, and the next one comes at once.
    fn ended(&mut self, why: HRESULT) -> Got {
        let way = self.way.take();
        let end = match end_of(why) {
            _ if unsafe { self.device.GetDeviceRemovedReason() }.is_err() => End::DeviceGone,
            End::Unclear if self.place.as_ref().is_none_or(|p| p.changed(&self.monitor)) => End::Lost,
            end => end,
        };
        let Some(method) = way.map(|w| w.method()).filter(|_| end != End::DeviceGone) else { return Got::DeviceGone };
        let now = Instant::now();
        self.looked = now;
        match trouble(|t| t.ended(method, end, self.screen.is_some(), win::screen_taken(), now)) {
            Next::OpenAgain => Got::Reopen,
            Next::Wait => Got::Same,
            Next::OtherMethod => Got::OtherMethod(why),
        }
    }

    /// Nothing new: the screen is still, or it is not ours to see.
    fn look(&mut self) -> Got {
        let now = Instant::now();
        if now.duration_since(self.looked) < LOOK {
            return Got::Same;
        }
        self.looked = now;
        if unsafe { self.device.GetDeviceRemovedReason() }.is_err() {
            self.way = None;
            return Got::DeviceGone;
        }
        if win::screen_taken() {
            (self.taken, self.begun) = (true, now);
            return Got::Same;
        }
        if self.way.is_none() && Place::of(&self.monitor).is_none() {
            return Got::Same;
        }
        // Graphics Capture does not say that it was cut off by a lock screen, so it always begins anew after one.
        let Some(method) = self.way.as_ref().map(Way::method).filter(|_| !self.taken) else {
            self.way = None;
            return Got::Reopen;
        };
        let waited = self.screen.is_none().then(|| now.duration_since(self.begun));
        if trouble(|t| t.leave(method, waited, exclusive_full_screen(), now)) {
            self.way = None;
            return Got::OtherMethod(DXGI_ERROR_WAIT_TIMEOUT);
        }
        Got::Same
    }
}

/// The recorder's rule for "auto" (`recorder::resolve_method`), but with what Glint itself can do in place of ffmpeg.
fn first_choice(method: &str) -> Method {
    match polish::pick_method_border(method, wgc::supported(), win::windows_build(), capture2::border_info().can_remove) {
        "wgc" => Method::Wgc,
        _ => Method::Dda,
    }
}

fn end_of(why: HRESULT) -> End {
    match why {
        DXGI_ERROR_ACCESS_LOST | E_ACCESSDENIED | DXGI_ERROR_ACCESS_DENIED | DXGI_ERROR_SESSION_DISCONNECTED | DXGI_ERROR_MODE_CHANGE_IN_PROGRESS => End::Lost,
        DXGI_ERROR_DEVICE_REMOVED | DXGI_ERROR_DEVICE_RESET | DXGI_ERROR_DEVICE_HUNG | DXGI_ERROR_DRIVER_INTERNAL_ERROR => End::DeviceGone,
        DXGI_ERROR_UNSUPPORTED | DXGI_ERROR_NOT_CURRENTLY_AVAILABLE => End::Refused,
        _ => End::Unclear,
    }
}

/// A game that has a screen to itself: Graphics Capture does not see it, Desktop Duplication does.
fn exclusive_full_screen() -> bool {
    unsafe { SHQueryUserNotificationState() }.is_ok_and(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN)
}

fn output_on(card: &IDXGIAdapter1, monitor: HMONITOR) -> Option<IDXGIOutput1> {
    let shows = |o: &IDXGIOutput| unsafe { o.GetDesc() }.is_ok_and(|d| d.AttachedToDesktop.as_bool() && d.Monitor == monitor);
    (0..).map_while(|i| unsafe { card.EnumOutputs(i) }.ok()).find(shows)?.cast().ok()
}

fn card(device: &ID3D11Device) -> Result<IDXGIAdapter1> {
    unsafe { device.cast::<IDXGIDevice>()?.GetAdapter()?.cast() }
}

/// The monitor among the outputs of the device's own card. A list from before a monitor was plugged in does not have it, so a
/// new one is asked too.
fn output_for(device: &ID3D11Device, monitor: HMONITOR) -> Option<IDXGIOutput1> {
    let card = card(device).ok()?;
    output_on(&card, monitor).or_else(|| unsafe {
        let luid = card.GetDesc1().ok()?.AdapterLuid;
        let cards: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
        let mut now = (0..).map_while(|i| cards.EnumAdapters1(i).ok());
        output_on(&now.find(|c| c.GetDesc1().is_ok_and(|d| d.AdapterLuid == luid))?, monitor)
    })
}

fn card_name(device: &ID3D11Device) -> String {
    let name = |d: DXGI_ADAPTER_DESC1| String::from_utf16_lossy(d.Description.split(|c| *c == 0).next().unwrap_or_default());
    card(device).and_then(|c| unsafe { c.GetDesc1() }).map(name).unwrap_or_default()
}

fn is_hdr(output: &IDXGIOutput1) -> bool {
    output.cast::<IDXGIOutput6>().and_then(|o| unsafe { o.GetDesc1() }).is_ok_and(|d| d.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020)
}

fn micros(ticks: i64) -> i64 {
    let mut per_second = 0;
    let _ = unsafe { QueryPerformanceFrequency(&mut per_second) };
    (ticks as i128 * 1_000_000 / per_second.max(1) as i128) as i64
}

/// Copies a whole picture into `ours`, on the card. `part`: how much of it, from the top left corner, is the screen.
fn keep(ours: &mut Option<Screen>, device: &ID3D11Device, context: &ID3D11DeviceContext, from: &ID3D11Texture2D, part: Option<(u32, u32)>, turned: Turn) -> Result<()> {
    let mut d = D3D11_TEXTURE2D_DESC::default();
    unsafe { from.GetDesc(&mut d) };
    if d.Format != DXGI_FORMAT_B8G8R8A8_UNORM {
        return Err(DXGI_ERROR_UNSUPPORTED.into());
    }
    let (w, h) = part.map_or((d.Width, d.Height), |(w, h)| (w.min(d.Width), h.min(d.Height)));
    let screen = match ours.take().filter(|o| (o.w, o.h) == (w, h)) {
        Some(same) => ours.insert(same),
        None => {
            let d = D3D11_TEXTURE2D_DESC {
                Width: w,
                Height: h,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                ..Default::default()
            };
            let mut tex = None;
            unsafe { device.CreateTexture2D(&d, None, Some(&mut tex))? };
            ours.insert(Screen { tex: tex.ok_or_else(|| Error::from(E_FAIL))?, w, h, turned, taken_at: 0 })
        }
    };
    let part = D3D11_BOX { left: 0, top: 0, front: 0, right: w, bottom: h, back: 1 };
    unsafe { context.CopySubresourceRegion(&screen.tex, 0, 0, 0, 0, from, 0, Some(&part)) };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::{E_INVALIDARG, S_OK};

    #[test]
    fn an_error_is_a_change_a_refusal_or_a_lost_card() {
        assert_eq!([DXGI_ERROR_ACCESS_LOST, E_ACCESSDENIED, DXGI_ERROR_SESSION_DISCONNECTED].map(end_of), [End::Lost; 3]);
        assert_eq!([DXGI_ERROR_UNSUPPORTED, DXGI_ERROR_NOT_CURRENTLY_AVAILABLE].map(end_of), [End::Refused; 2]);
        assert_eq!([E_FAIL, E_INVALIDARG, S_OK].map(end_of), [End::Unclear; 3], "as on a monitor that was just unplugged");
        assert_eq!([DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET].map(end_of), [End::DeviceGone; 2]);
    }
}
