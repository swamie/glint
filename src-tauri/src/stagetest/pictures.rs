//! What the shaders draw, read back and compared with the same picture worked out on the processor, on every graphics card.
//! No window, and nothing of the screen: the picture is a page of text drawn here.
use super::Check;
use crate::stage::draw::check::{ideal, score, Image};
use crate::stage::draw::place::GROUND;
use crate::stage::draw::{device, Brush, Shaders, SHADERS};
use crate::stage::{Blur, Quad, Screen, Stage, Turn};
use windows::core::{s, w, Error, Interface, Result, PCSTR};
use windows::Win32::Foundation::{COLORREF, E_FAIL, S_OK};
use windows::Win32::Graphics::Direct3D::ID3DBlob;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};

const SCREEN: (u32, u32) = (2560, 1440);
const PAINTS: usize = 200;

pub fn plain(quad: Quad) -> Stage {
    let one = |i: usize| std::array::from_fn(|k| (k == i) as u32 as f32);
    Stage { quad, clip: None, crop: [0.0; 4], flip: [false; 2], colour: [one(0), one(1), one(2)], blurs: vec![], seen: true }
}

/// Lines of coloured text as Windows draws them, small and with colours at the letters' edges.
pub fn text_page((w, h): (u32, u32)) -> Result<Image> {
    unsafe {
        let dc = CreateCompatibleDC(None);
        let head = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w as i32, biHeight: -(h as i32), biPlanes: 1, biBitCount: 32, ..Default::default() };
        let mut bits = std::ptr::null_mut();
        let made = CreateDIBSection(dc, &BITMAPINFO { bmiHeader: head, ..Default::default() }, DIB_RGB_COLORS, &mut bits, None, 0);
        let Ok(map) = made else {
            let _ = DeleteDC(dc);
            return Err(E_FAIL.into());
        };
        let before = SelectObject(dc, map);
        let font = CreateFontW(-15, 0, 0, 0, 400, 0, 0, 0, DEFAULT_CHARSET.0 as u32, 0, 0, CLEARTYPE_QUALITY.0 as u32, 0, w!("Segoe UI"));
        let font_before = SelectObject(dc, font);
        SetBkMode(dc, TRANSPARENT);
        let slice = std::slice::from_raw_parts_mut(bits.cast::<u8>(), (w * h * 4) as usize);
        slice.chunks_exact_mut(4).for_each(|p| p.copy_from_slice(&[0x1e, 0x1e, 0x1e, 0xff]));
        for column in 0..w.div_ceil(400) {
            for line in 0..h / 21 {
                SetTextColor(dc, COLORREF([0xe6e6e6, 0x565fff, 0xffa34a, 0x68d05f, 0x40b0e0][(line % 5) as usize]));
                let words: Vec<u16> = format!("{} let picture = ring[{}]; // The quick brown fox", column * 100 + line, line % 4).encode_utf16().collect();
                let _ = TextOutW(dc, (10 + column * 400) as i32, (line * 21 + 2) as i32, &words);
            }
        }
        let _ = GdiFlush();
        let bytes = slice.to_vec();
        SelectObject(dc, font_before);
        SelectObject(dc, before);
        let _ = DeleteObject(font);
        let _ = DeleteObject(map);
        let _ = DeleteDC(dc);
        Ok(Image { w, h, bytes })
    }
}

pub fn screen_of(device: &ID3D11Device, m: &Image, turned: Turn) -> Result<Screen> {
    let d = D3D11_TEXTURE2D_DESC {
        Width: m.w,
        Height: m.h,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
        ..Default::default()
    };
    let first = D3D11_SUBRESOURCE_DATA { pSysMem: m.bytes.as_ptr().cast(), SysMemPitch: m.w * 4, SysMemSlicePitch: 0 };
    let mut tex = None;
    unsafe { device.CreateTexture2D(&d, Some(&first), Some(&mut tex))? };
    Ok(Screen { tex: tex.ok_or_else(|| Error::from(E_FAIL))?, w: m.w, h: m.h, turned, taken_at: 0 })
}

pub fn read(device: &ID3D11Device, context: &ID3D11DeviceContext, tex: &ID3D11Texture2D) -> Result<Image> {
    let mut d = D3D11_TEXTURE2D_DESC::default();
    unsafe {
        tex.GetDesc(&mut d);
        let copy = D3D11_TEXTURE2D_DESC { Usage: D3D11_USAGE_STAGING, BindFlags: 0, CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32, MiscFlags: 0, ..d };
        let mut ours = None;
        device.CreateTexture2D(&copy, None, Some(&mut ours))?;
        let ours = ours.ok_or_else(|| Error::from(E_FAIL))?;
        context.CopyResource(&ours, tex);
        let mut m = D3D11_MAPPED_SUBRESOURCE::default();
        context.Map(&ours, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
        let bytes = (0..d.Height as usize).flat_map(|y| std::slice::from_raw_parts((m.pData as *const u8).add(y * m.RowPitch as usize), d.Width as usize * 4)).copied().collect();
        context.Unmap(&ours, 0);
        Ok(Image { w: d.Width, h: d.Height, bytes })
    }
}

struct Lab {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    brush: Brush,
}

impl Lab {
    fn new(card: &IDXGIAdapter1, code: &Shaders) -> Result<Lab> {
        let (device, context) = device(Some(card))?;
        let brush = Brush::new(&device, &context, code)?;
        Ok(Lab { device, context, brush })
    }

    fn draw(&mut self, screen: &Screen, stages: &[Stage], size: (u32, u32)) -> Result<Image> {
        self.brush.look_at(screen)?;
        let out = self.brush.texture(size, DXGI_FORMAT_B8G8R8A8_UNORM)?;
        self.brush.paint(&out, stages, true)?;
        read(&self.device, &self.context, &out)
    }

    /// Milliseconds the card works on one picture: the middle one, and the one that 5 of 100 are slower than. `Err` with
    /// words: it does not say.
    fn card_ms(&mut self, screen: &Screen, stages: &[Stage], size: (u32, u32)) -> Result<std::result::Result<(f64, f64), String>> {
        self.brush.look_at(screen)?;
        let out = self.brush.texture(size, DXGI_FORMAT_B8G8R8A8_UNORM)?;
        let query = |kind| unsafe {
            let mut q = None;
            self.device.CreateQuery(&D3D11_QUERY_DESC { Query: kind, MiscFlags: 0 }, Some(&mut q))?;
            q.ok_or_else(|| Error::from(E_FAIL))
        };
        let (rate, begin, end) = (query(D3D11_QUERY_TIMESTAMP_DISJOINT)?, query(D3D11_QUERY_TIMESTAMP)?, query(D3D11_QUERY_TIMESTAMP)?);
        let (mut all, mut broken, mut silent) = (vec![], 0, 0);
        for _ in 0..PAINTS {
            unsafe {
                self.context.Begin(&rate);
                self.context.End(&begin);
                // As in the preview: what lies around the pictures is drawn only after a change.
                self.brush.paint(&out, stages, false)?;
                self.context.End(&end);
                self.context.End(&rate);
            }
            let (mut hz, mut from, mut to) = (D3D11_QUERY_DATA_TIMESTAMP_DISJOINT::default(), 0u64, 0u64);
            if !(self.answer(&rate, &mut hz)? && self.answer(&begin, &mut from)? && self.answer(&end, &mut to)?) {
                silent += 1;
            } else if hz.Disjoint.as_bool() || hz.Frequency == 0 {
                broken += 1;
            } else {
                all.push(to.saturating_sub(from) as f64 * 1000.0 / hz.Frequency as f64);
            }
            if silent > 3 {
                break;
            }
        }
        all.sort_by(f64::total_cmp);
        Ok(if all.len() >= 40 { Ok((all[all.len() / 2], all[all.len() * 95 / 100])) } else { Err(format!("of {PAINTS} questions {} answered, {broken} with a clock that jumped, {silent} without an answer", all.len())) })
    }

    /// `false`: none within a second.
    fn answer<T>(&self, query: &ID3D11Query, into: &mut T) -> Result<bool> {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(1);
        while std::time::Instant::now() < until {
            // The crate's own GetData makes Ok of S_FALSE, which means that there is no answer yet.
            let said = unsafe { (Interface::vtable(&self.context).GetData)(self.context.as_raw(), query.as_raw(), into as *mut T as *mut _, size_of::<T>() as u32, 0) };
            if said == S_OK {
                return Ok(true);
            }
            said.ok()?;
            std::hint::spin_loop();
        }
        Ok(false)
    }
}

fn cards() -> Vec<(IDXGIAdapter1, String, bool, u64)> {
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return vec![] };
    (0..)
        .map_while(|i| unsafe { factory.EnumAdapters1(i) }.ok())
        .filter_map(|c| {
            let d = unsafe { c.GetDesc1() }.ok()?;
            let name = String::from_utf16_lossy(d.Description.split(|c| *c == 0).next().unwrap_or_default());
            Some((c, name, d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0, d.DedicatedVideoMemory as u64))
        })
        .collect()
}

/// The compiler that is a part of Windows. Glint itself does not need it, so it is not linked.
fn compile(text: &str, name: &str, target: PCSTR) -> std::result::Result<Vec<u8>, String> {
    type D3DCompile = unsafe extern "system" fn(*const u8, usize, PCSTR, *const u8, *const u8, PCSTR, PCSTR, u32, u32, *mut Option<ID3DBlob>, *mut Option<ID3DBlob>) -> windows::core::HRESULT;
    const OPTIMIZE: u32 = 1 << 15;
    let entry = std::ffi::CString::new(name).map_err(|e| e.to_string())?;
    unsafe {
        let dll = LoadLibraryExW(w!("d3dcompiler_47.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).map_err(|e| e.to_string())?;
        let compile: D3DCompile = std::mem::transmute(GetProcAddress(dll, s!("D3DCompile")).ok_or("d3dcompiler_47.dll has no D3DCompile")?);
        let (mut code, mut errors) = (None, None);
        let done = compile(text.as_ptr(), text.len(), PCSTR::null(), std::ptr::null(), std::ptr::null(), PCSTR(entry.as_ptr().cast()), target, OPTIMIZE, 0, &mut code, &mut errors);
        let bytes = |b: &ID3DBlob| std::slice::from_raw_parts(b.GetBufferPointer().cast::<u8>(), b.GetBufferSize()).to_vec();
        match code.filter(|_| done.is_ok()) {
            Some(code) => Ok(bytes(&code)),
            None => Err(format!("{name}: {}", errors.map(|e| String::from_utf8_lossy(&bytes(&e)).into_owned()).unwrap_or_default())),
        }
    }
}

const STAGE: &str = include_str!("../stage/draw/stage.hlsl");
const PROGRAMS: [(&str, PCSTR); 4] = [("whole", s!("vs_4_0")), ("pick", s!("ps_4_0")), ("soft", s!("ps_4_0")), ("laid", s!("ps_4_0"))];

fn same_from_source(card: &IDXGIAdapter1, screen: &Image) -> std::result::Result<u8, String> {
    let made: Vec<Vec<u8>> = PROGRAMS.iter().map(|(name, target)| compile(STAGE, name, *target)).collect::<std::result::Result<_, _>>()?;
    let code = Shaders { whole: &made[0], pick: &made[1], soft: &made[2], laid: &made[3] };
    let mut stage = plain(Quad { x: 40.0, y: 30.0, w: 1000, h: 563, turn: 12.0 });
    stage.blurs = vec![Blur { quad: Quad { x: 300.0, y: 200.0, w: 400, h: 200, turn: 0.0 }, sigma: 18.0 }];
    let draw = |code: &Shaders| {
        let mut lab = Lab::new(card, code)?;
        let screen = screen_of(&lab.device, screen, Turn::None)?;
        lab.draw(&screen, std::slice::from_ref(&stage), (1100, 700))
    };
    let of = |e: Error| e.to_string();
    Ok(score(&draw(&code).map_err(of)?, &draw(&SHADERS).map_err(of)?).most)
}

fn on_card(card: &IDXGIAdapter1, name: &str, software: bool, memory: u64, page: &Image, check: &mut Check) -> Result<()> {
    let mut lab = Lab::new(card, &SHADERS)?;
    let screen = screen_of(&lab.device, page, Turn::None)?;
    // DESIGN.md, P3: half a millisecond on a card with its own memory, two on one inside the processor.
    let most_ms = if memory >= 1 << 30 { 0.5 } else { 2.0 };
    for (w, h) in [(1182, 664), (1601, 901), SCREEN] {
        let s = plain(Quad { x: 0.0, y: 0.0, w, h, turn: 0.0 });
        let got = lab.draw(&screen, std::slice::from_ref(&s), (w, h))?;
        let q = score(&got, &ideal(page, Turn::None, &s));
        let line = format!("card=\"{name}\" size={w}x{h} psnr={:.1} bright={:.0} colour={:.0} most_off={}", q.psnr, q.bright, q.colour, q.most);
        if (w, h) == SCREEN {
            check("a picture at 1:1 is the screen's, pixel for pixel", q.most == 0, line);
        } else {
            let edges = 90.0..=112.0;
            check("a smaller picture is sharp and has its colours", q.psnr >= 36.0 && edges.contains(&q.bright) && edges.contains(&q.colour), line);
        }
        if !software {
            let ms = lab.card_ms(&screen, &[s], (w, h))?;
            let said = ms.as_ref().map_or_else(|why| why.clone(), |(p50, p95)| format!("card_ms_p50={p50:.3} card_ms_p95={p95:.3}"));
            check("the card is done with it in time", ms.is_ok_and(|m| m.1 <= most_ms), format!("card=\"{name}\" size={w}x{h} {said} most={most_ms}"));
        }
    }
    let small = page.part(0, 0, 640, 360);
    let mut worst = (0, String::new());
    for lies in [Turn::None, Turn::Quarter, Turn::Half, Turn::ThreeQuarters] {
        for flip in [[false, false], [true, false], [false, true]] {
            for (w, h, crop) in [(301, 211, [0.1, 0.25, 0.3, 0.05]), (900, 700, [0.4, 0.4, 0.2, 0.1]), (640, 360, [0.0; 4])] {
                let hot = [[1.1, 0.1, 0.0, -0.05, 0.0], [0.0, 0.9, 0.1, 0.05, 0.0], [0.2, 0.2, 0.7, 0.0, 0.02]];
                let s = Stage { crop, flip, colour: hot, ..plain(Quad { x: 7.0, y: 9.0, w, h, turn: 0.0 }) };
                let screen = screen_of(&lab.device, &small, lies)?;
                let got = lab.draw(&screen, std::slice::from_ref(&s), (1000, 800))?.part(7, 9, w, h);
                let off = score(&got, &ideal(&small, lies, &s)).most;
                if off >= worst.0 {
                    worst = (off, format!("card=\"{name}\" most_off={off} at {w}x{h} {lies:?} mirrored {flip:?}"));
                }
            }
        }
    }
    check("crop, mirror, colours and a turned monitor are where the recording has them", worst.0 <= 1, worst.1);

    let blue = Image::new(400, 200, |x, _| if x < 200 { [230, 30, 30] } else { [30, 30, 230] });
    let screen = screen_of(&lab.device, &blue, Turn::None)?;
    let mut s = plain(Quad { x: 100.0, y: 100.0, w: 400, h: 200, turn: 90.0 });
    let got = lab.draw(&screen, std::slice::from_ref(&s), (600, 400))?;
    let seen = [got.at(300, 20), got.at(300, 380), got.at(180, 200), got.at(420, 200)];
    check("a picture turned a quarter stands on its side", seen == [[230, 30, 30], [30, 30, 230], GROUND, GROUND], format!("card=\"{name}\" {seen:?}"));
    (s.quad.turn, s.quad.x, s.quad.y) = (0.0, 0.0, 0.0);
    s.blurs = vec![Blur { quad: Quad { x: 100.0, y: 50.0, w: 200, h: 100, turn: 0.0 }, sigma: 20.0 }];
    let got = lab.draw(&screen, &[s], (400, 200))?;
    let (middle, left, outside) = (got.at(200, 100), got.at(180, 100), got.at(199, 49));
    let close = |a: [u8; 3], b: [i32; 3]| (0..3).all(|i| (a[i] as i32 - b[i]).abs() <= 5);
    check("a blur hides what is below it and nothing beside it", close(middle, [128, 30, 132]) && close(left, [197, 30, 63]) && outside == [230, 30, 30], format!("card=\"{name}\" middle={middle:?} one_sigma_left={left:?} outside={outside:?}"));
    Ok(())
}

pub fn run(check: &mut Check) {
    let page = match text_page(SCREEN) {
        Ok(p) => p,
        Err(e) => return check("the test's page of text can be drawn", false, e.to_string()),
    };
    let cards = cards();
    check("there is a graphics card", cards.iter().any(|c| !c.2), String::new());
    for (card, name, software, memory) in &cards {
        if let Err(e) = on_card(card, name, *software, *memory, &page, check) {
            check("the card draws", false, format!("card=\"{name}\" {e}"));
        }
    }
    if let Some((card, name, ..)) = cards.first() {
        let same = same_from_source(card, &page);
        check("the compiled shaders are those of stage.hlsl", same.as_ref().is_ok_and(|most| *most <= 1), format!("card=\"{name}\" {}", same.map_or_else(|e| e, |most| format!("most_off={most}"))));
    }
}

#[cfg(test)]
mod tests {
    use windows::core::s;

    /// Not a test: `cargo test --bin glint -- --ignored shader_files` writes the *.cso beside each *.hlsl.
    #[test]
    #[ignore]
    fn shader_files() {
        let pointer = [("pointer_whole", s!("vs_4_0")), ("pointer_mix", s!("ps_4_0"))];
        for (dir, text, programs) in [("draw", super::STAGE, &super::PROGRAMS[..]), ("capture", include_str!("../stage/capture/pointer.hlsl"), &pointer[..])] {
            for (name, target) in programs {
                let to = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/stage").join(dir).join(format!("{name}.cso"));
                std::fs::write(to, super::compile(text, name, *target).unwrap()).unwrap();
            }
        }
    }
}
