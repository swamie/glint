//! The test's window left of all screens, the page with a hole in it, and the picture that stands in for the screen.
use super::film::{Film, Line};
use super::trail::{colour_of, ruler, Colour};
use crate::selftest::{wait_until, Report};
use crate::stage::draw::check::Image;
use crate::stage::run::live::Eyes;
use crate::stage::{capture, run, Got, Scene, Screen, Source, Tell, Turn};
use crate::{websrc, win};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::core::Error;
use windows::Win32::Foundation::{BOOL, E_FAIL, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::UI::WindowsAndMessaging::*;

const SCREEN: (u32, u32) = (1920, 1080);
/// The smallest and the largest the window gets.
pub const SMALL: (i32, i32) = (700, 460);
pub const LARGE: (i32, i32) = (1500, 900);
/// The hole begins so far from the window's corner, and ends so far from the other one.
pub const EDGE: u32 = 40;

const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --mute-audio --disable-background-networking --disable-component-update --disable-sync --no-first-run";

/// It does what Glint's page does: it opens the preview, opens its hole when Rust says so, and sends a new scene for each
/// new size of the hole.
pub const PAGE: &str = r#"<!doctype html><meta charset=utf-8><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
div{position:absolute;background:#202020}
#hole{background:none;left:calc(40*var(--u));top:calc(40*var(--u));right:calc(40*var(--u));bottom:calc(40*var(--u))}
#shut{inset:0;background:#202020}
#bar{left:0;right:0;top:45%;height:calc(20*var(--u));background:#f00}
</style>
<div style="left:0;top:0;right:0;height:calc(40*var(--u))"></div><div style="left:0;bottom:0;right:0;height:calc(40*var(--u))"></div>
<div style="left:0;top:0;bottom:0;width:calc(40*var(--u))"></div><div style="right:0;top:0;bottom:0;width:calc(40*var(--u))"></div>
<div id=hole><div id=shut></div><div id=bar></div></div>
<script>
document.documentElement.style.setProperty("--u", 1 / devicePixelRatio + "px");
const { invoke, Channel } = window.__TAURI__.core, el = (id) => document.getElementById(id);
const says = (what) => invoke("stage_test_says", { what });
let seq = 0, open = false, fps = 60, monitor = MONITOR;
const scene = () => {
  const r = el("hole").getBoundingClientRect(), d = devicePixelRatio;
  const quad = { x: r.left * d, y: r.top * d, w: Math.round(r.width * d), h: Math.round(r.height * d), turn: 0 };
  return { seq: ++seq, monitor, fps, stages: [{ quad, crop: [0, 0, 0, 0], flip: [false, false], colour: [[1, 0, 0, 0, 0], [0, 1, 0, 0, 0], [0, 0, 1, 0, 0]], blurs: [], seen: true }] };
};
const send = () => { if (open) invoke("stage_scene", { scene: scene() }); };
new ResizeObserver(send).observe(el("hole"), { box: "device-pixel-content-box" });
const painted = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
window.test = {
  async open(rate) {
    fps = rate;
    const events = new Channel();
    events.onmessage = (e) => { if (e.kind === "shown") el("shut").hidden = true; says(e.kind + " " + (e.why || "")); };
    try { await invoke("stage_test_open", { scene: scene(), onEvent: events }); open = true; says("open"); } catch (e) { says("refused: " + e); }
  },
  async close(leaveTheHole) {
    open = false;
    if (!leaveTheHole) { el("shut").hidden = false; await painted(); }
    await invoke("stage_close");
    says("closed");
  },
  hole(on) { el("shut").hidden = on; },
  look(at) { monitor = at; send(); },
};
painted().then(() => says("ready"));
</script>"#;

static HEARD: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[tauri::command]
pub fn stage_test_says(what: String) {
    HEARD.lock().unwrap().push(what);
}

#[tauri::command(async)]
pub fn stage_test_open(window: WebviewWindow, scene: Scene, on_event: Channel<Tell>) -> Result<(), String> {
    let open = if REAL.load(SeqCst) { capture::open } else { Made::open };
    run::open(&window, scene, move |t| drop(on_event.send(t)), Eyes { card_of: capture::card_of, open, method: "auto".into() })
}

pub fn heard(what: &str, secs: f64) -> bool {
    wait_until(secs, 5, || HEARD.lock().unwrap().iter().any(|h| h.starts_with(what)))
}

pub fn heard_all() -> String {
    HEARD.lock().unwrap().join(", ")
}

pub fn hear_anew() {
    HEARD.lock().unwrap().clear();
}

/// What the test's picture does.
pub const COUNTS: u32 = 0;
pub const RULER: u32 = 1;
pub const CARD_GONE: u32 = 2;
pub static DOES: AtomicU32 = AtomicU32::new(COUNTS);
/// The screen itself in place of the test's picture.
pub static REAL: AtomicBool = AtomicBool::new(false);
/// The newest picture's number, and how many sources there are.
pub static MADE: AtomicU32 = AtomicU32::new(0);
pub static SOURCES: AtomicU32 = AtomicU32::new(0);

/// In place of the screen: a colour that counts, or a ruler to measure with.
struct Made {
    context: ID3D11DeviceContext,
    screen: Screen,
    write: Option<ID3D11RenderTargetView>,
}

impl Made {
    fn open(device: &ID3D11Device, context: &ID3D11DeviceContext, _monitor: &str, _method: &str) -> Result<Box<dyn Source>, String> {
        let made = || {
            let m = Image::new(SCREEN.0, SCREEN.1, |x, y| ruler(x, y, SCREEN));
            let d = D3D11_TEXTURE2D_DESC {
                Width: SCREEN.0,
                Height: SCREEN.1,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
                ..Default::default()
            };
            let first = D3D11_SUBRESOURCE_DATA { pSysMem: m.bytes.as_ptr().cast(), SysMemPitch: SCREEN.0 * 4, SysMemSlicePitch: 0 };
            let (mut tex, mut write) = (None, None);
            unsafe {
                device.CreateTexture2D(&d, Some(&first), Some(&mut tex))?;
                let tex: ID3D11Texture2D = tex.ok_or_else(|| Error::from(E_FAIL))?;
                device.CreateRenderTargetView(&tex, None, Some(&mut write))?;
                Ok::<_, Error>(Made { context: context.clone(), screen: Screen { tex, w: SCREEN.0, h: SCREEN.1, turned: Turn::None, taken_at: 0 }, write })
            }
        };
        let made = made().map_err(|e| e.to_string())?;
        SOURCES.fetch_add(1, SeqCst);
        Ok(Box::new(made))
    }
}

impl Drop for Made {
    fn drop(&mut self) {
        SOURCES.fetch_sub(1, SeqCst);
    }
}

impl Source for Made {
    fn newest(&mut self) -> Got {
        match DOES.load(SeqCst) {
            CARD_GONE => return Got::DeviceGone,
            COUNTS => {
                let [r, g, b] = colour_of(MADE.fetch_add(1, SeqCst) + 1).map(|v| v as f32 / 255.0);
                if let Some(write) = &self.write {
                    unsafe { self.context.ClearRenderTargetView(write, &[r, g, b, 1.0]) };
                }
            }
            _ => {}
        }
        Got::New
    }

    fn screen(&self) -> Option<&Screen> {
        Some(&self.screen)
    }

    fn say(&self) -> String {
        "a test picture".into()
    }
}

pub struct Lab {
    pub page: WebviewWindow,
    pub window: HWND,
}

impl Lab {
    /// Made hidden, because a window that starts outside the screens is put onto the main one first.
    pub fn new(app: &tauri::AppHandle) -> Result<Lab, String> {
        let page = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
            .title("Glint stage test")
            .visible(false)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .focused(false)
            .focusable(false)
            .skip_taskbar(true)
            .always_on_bottom(true)
            .background_color(tauri::window::Color(7, 10, 16, 255))
            .additional_browser_args(BROWSER_ARGS)
            .build()
            .map_err(|e| e.to_string())?;
        let window = HWND(websrc::hwnd_of(&page)? as usize as *mut _);
        let left = win::monitors().iter().map(|m| m.x).fold(0, i32::min) - LARGE.0 - 64;
        let place = |flags| unsafe { SetWindowPos(window, HWND_BOTTOM, left, 0, SMALL.0, SMALL.1, SWP_NOACTIVATE | SWP_NOOWNERZORDER | flags).map_err(|e| e.to_string()) };
        // Twice: a monitor with another scaling makes the window change its size on its way.
        place(SWP_NOCOPYBITS)?;
        unsafe {
            let ex = GetWindowLongPtrW(window, GWL_EXSTYLE) & !(WS_EX_APPWINDOW.0 as isize);
            SetWindowLongPtrW(window, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE.0 as isize);
        }
        place(SWP_FRAMECHANGED)?;
        if touches_a_screen(window) {
            let _ = page.destroy();
            return Err("it would be on a screen".into());
        }
        place(SWP_SHOWWINDOW)?;
        Ok(Lab { page, window })
    }

    pub fn eval(&self, code: &str) {
        hear_anew();
        let _ = self.page.eval(code);
    }

    pub fn open(&self, fps: u32, does: u32) -> Result<(), String> {
        DOES.store(does, SeqCst);
        self.eval(&format!("test.open({fps})"));
        if heard("shown", 10.0) && heard("open", 1.0) { Ok(()) } else { Err(format!("the preview did not open: heard \"{}\"", heard_all())) }
    }

    pub fn close(&self, leave_the_hole: bool) {
        self.eval(&format!("test.close({leave_the_hole})"));
        heard("closed", 5.0);
        wait_until(3.0, 5, || !run::running());
    }

    pub fn size(&self, (w, h): (i32, i32)) {
        let _ = unsafe { SetWindowPos(self.window, None, 0, 0, w, h, SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER) };
    }

    pub fn show(&self, on: bool) {
        let _ = unsafe { ShowWindow(self.window, if on { SW_SHOWNOACTIVATE } else { SW_HIDE }) };
        run::look_again();
    }

    pub fn film(&self) -> Result<Film, String> {
        film_of(self.window)
    }

    /// The colour in the middle of the hole's upper part, a moment from now.
    pub fn hole_colour(&self) -> Option<Colour> {
        let film = self.film().ok()?;
        let (t0, mut last) = (Instant::now(), None);
        while t0.elapsed() < Duration::from_millis(400) {
            if let Ok(Some(f)) = film.next(&[Line::Across(EDGE + 20)]) {
                last = f.lines[0].get(f.lines[0].len() / 2).copied();
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        last
    }
}

pub fn film_of(window: HWND) -> Result<Film, String> {
    Film::new(window, (LARGE.0 as u32, LARGE.1 as u32)).map_err(|e| format!("the window could not be filmed: {e}"))
}

fn touches_a_screen(w: HWND) -> bool {
    let mut r = RECT::default();
    let _ = unsafe { GetWindowRect(w, &mut r) };
    win::monitors().iter().any(|m| r.left < m.x + m.width as i32 && m.x < r.right && r.top < m.y + m.height as i32 && m.y < r.bottom)
}

/// Whatever goes wrong, nobody is to see or feel the test's window.
pub fn guard(report: std::path::PathBuf) {
    unsafe extern "system" fn ours(w: HWND, list: LPARAM) -> BOOL {
        let mut pid = 0;
        GetWindowThreadProcessId(w, Some(&mut pid));
        let mut class = [0u16; 32];
        let n = GetClassNameW(w, &mut class).max(0) as usize;
        // tao's window for messages counts as visible for Windows, but nobody ever paints it.
        if pid == std::process::id() && IsWindowVisible(w).as_bool() && String::from_utf16_lossy(&class[..n]) != "Tao Thread Event Target" {
            (*(list.0 as *mut Vec<HWND>)).push(w);
        }
        true.into()
    }
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(50));
        let mut list: Vec<HWND> = vec![];
        let front = unsafe {
            let _ = EnumWindows(Some(ours), LPARAM(&mut list as *mut _ as isize));
            GetForegroundWindow()
        };
        if list.contains(&front) || list.iter().any(|w| touches_a_screen(*w)) {
            Report::new(report.clone()).check("stopped: the test's window was on a screen or had the focus", false, "");
            std::process::exit(3);
        }
    });
}
