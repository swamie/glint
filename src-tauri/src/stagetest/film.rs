//! Films one window of the test's own with Windows Graphics Capture, and reads single lines of it. Nothing is saved.
use super::trail::Colour;
use crate::stage::draw::device;
use windows::core::{factory, Error, Interface, Result};
use windows::Foundation::TimeSpan;
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{E_FAIL, HWND};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

pub struct Film {
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    context: ID3D11DeviceContext,
    across: ID3D11Texture2D,
    down: ID3D11Texture2D,
    most: (u32, u32),
}

pub struct Frame {
    /// Microseconds, by Windows' clock for composed pictures.
    pub at: i64,
    pub lines: Vec<Vec<Colour>>,
    /// Pixels Windows calls see-through: how many, and the first of them with its place and its colour.
    pub leaks: Option<(usize, usize, [u8; 4])>,
}

#[derive(Clone, Copy)]
pub enum Line {
    Across(u32),
    Down(u32),
}

impl Film {
    /// `most`: the largest the window gets.
    pub fn new(window: HWND, most: (u32, u32)) -> Result<Film> {
        let (device, context) = device(None)?;
        let direct: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)? }.cast()?;
        let item: GraphicsCaptureItem = unsafe { factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?.CreateForWindow(window)? };
        let size = SizeInt32 { Width: most.0 as i32, Height: most.1 as i32 };
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&direct, DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size)?;
        let session = pool.CreateCaptureSession(&item)?;
        let _ = session.SetIsCursorCaptureEnabled(false);
        let _ = session.SetIsBorderRequired(false);
        // Windows 11 24H2 stops at about 60 a second when this is left alone.
        let _ = session.SetMinUpdateInterval(TimeSpan { Duration: 10_000 });
        let line = |w: u32, h: u32| {
            let d = D3D11_TEXTURE2D_DESC {
                Width: w,
                Height: h,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_STAGING,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                ..Default::default()
            };
            let mut t = None;
            unsafe { device.CreateTexture2D(&d, None, Some(&mut t))? };
            t.ok_or_else(|| Error::from(E_FAIL))
        };
        let (across, down) = (line(most.0, 1)?, line(1, most.1)?);
        session.StartCapture()?;
        Ok(Film { pool, session, context, across, down, most })
    }

    /// `None`: no new picture yet.
    pub fn next(&self, lines: &[Line]) -> Result<Option<Frame>> {
        let Ok(frame) = self.pool.TryGetNextFrame() else { return Ok(None) };
        let tex: ID3D11Texture2D = unsafe { frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()? };
        let content = frame.ContentSize()?;
        let size = ((content.Width.max(1) as u32).min(self.most.0), (content.Height.max(1) as u32).min(self.most.1));
        let mut leaks = None;
        let lines = lines.iter().map(|l| self.line(&tex, *l, size, &mut leaks)).collect::<Result<_>>()?;
        let at = frame.SystemRelativeTime()?.Duration / 10;
        frame.Close()?;
        Ok(Some(Frame { at, lines, leaks }))
    }

    fn line(&self, tex: &ID3D11Texture2D, line: Line, (w, h): (u32, u32), leaks: &mut Option<(usize, usize, [u8; 4])>) -> Result<Vec<Colour>> {
        let (ours, left, top, right, bottom) = match line {
            Line::Across(y) => (&self.across, 0, y.min(h - 1), w, y.min(h - 1) + 1),
            Line::Down(x) => (&self.down, x.min(w - 1), 0, x.min(w - 1) + 1, h),
        };
        let part = D3D11_BOX { left, top, front: 0, right, bottom, back: 1 };
        unsafe {
            self.context.CopySubresourceRegion(ours, 0, 0, 0, 0, tex, 0, Some(&part));
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(ours, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
            let step = if matches!(line, Line::Across(_)) { 4 } else { m.RowPitch as usize };
            let count = ((right - left) * (bottom - top)) as usize;
            let all = (0..count).map(|i| {
                let p = (m.pData as *const u8).add(i * step);
                [*p.add(2), *p.add(1), *p, *p.add(3)]
            });
            let mut out = Vec::with_capacity(count);
            for (i, p) in all.enumerate() {
                if p[3] < 255 {
                    leaks.get_or_insert((0, i, p)).0 += 1;
                }
                out.push([p[0], p[1], p[2]]);
            }
            self.context.Unmap(ours, 0);
            Ok(out)
        }
    }
}

impl Drop for Film {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}
