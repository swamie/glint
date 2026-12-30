//! Draws a scene with the graphics card: what to draw is worked out in `place`, the shaders are in stage.hlsl.
pub mod check;
pub mod pane;
pub mod place;

use super::{Screen, Stage, Turn};
use place::{Area, Ink, Numbers, Sheet, Step};
use std::collections::HashMap;
use std::ffi::c_void;
use windows::core::{Error, Interface, Result};
use windows::Win32::Foundation::{E_FAIL, HMODULE};
use windows::Win32::Graphics::Direct3D::{D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_R16G16B16A16_FLOAT, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{IDXGIAdapter, IDXGIAdapter1};

/// The compiled programs of stage.hlsl.
#[derive(Clone)]
pub struct Shaders<'a> {
    pub whole: &'a [u8],
    pub pick: &'a [u8],
    pub soft: &'a [u8],
    pub laid: &'a [u8],
}

pub const SHADERS: Shaders = Shaders { whole: include_bytes!("draw/whole.cso"), pick: include_bytes!("draw/pick.cso"), soft: include_bytes!("draw/soft.cso"), laid: include_bytes!("draw/laid.cso") };

/// `None`: Windows' first card.
pub fn device(card: Option<&IDXGIAdapter1>) -> Result<(ID3D11Device, ID3D11DeviceContext)> {
    let (mut device, mut context) = (None, None);
    let kind = if card.is_some() { D3D_DRIVER_TYPE_UNKNOWN } else { D3D_DRIVER_TYPE_HARDWARE };
    let card = card.map(|c| c.cast::<IDXGIAdapter>()).transpose()?;
    unsafe {
        D3D11CreateDevice(card.as_ref(), kind, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context))?;
    }
    Ok((there(device)?, there(context)?))
}

fn there<T>(made: Option<T>) -> Result<T> {
    made.ok_or_else(|| Error::from(E_FAIL))
}

struct Paper {
    tex: ID3D11Texture2D,
    read: Option<ID3D11ShaderResourceView>,
    write: Option<ID3D11RenderTargetView>,
    size: (u32, u32),
}

/// The last picture of the screen. It outlives the source it came from, so that a pause of the capture is not a black picture.
struct Last {
    tex: ID3D11Texture2D,
    read: Option<ID3D11ShaderResourceView>,
    size: (u32, u32),
    turned: Turn,
}

pub struct Brush {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    whole: Option<ID3D11VertexShader>,
    inks: [Option<ID3D11PixelShader>; 3],
    smooth: Option<ID3D11SamplerState>,
    numbers: Option<ID3D11Buffer>,
    papers: HashMap<Sheet, Paper>,
    last: Option<Last>,
}

impl Brush {
    pub fn new(device: &ID3D11Device, context: &ID3D11DeviceContext, code: &Shaders) -> Result<Brush> {
        let (mut whole, mut smooth, mut numbers) = (None, None, None);
        let ink = |code: &[u8]| {
            let mut made = None;
            unsafe { device.CreatePixelShader(code, None, Some(&mut made))? };
            Ok::<_, Error>(made)
        };
        let sampler = D3D11_SAMPLER_DESC {
            Filter: D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT,
            AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
            AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
            ComparisonFunc: D3D11_COMPARISON_NEVER,
            ..Default::default()
        };
        let buffer = D3D11_BUFFER_DESC { ByteWidth: size_of::<Numbers>() as u32, Usage: D3D11_USAGE_DEFAULT, BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32, ..Default::default() };
        unsafe {
            device.CreateVertexShader(code.whole, None, Some(&mut whole))?;
            device.CreateSamplerState(&sampler, Some(&mut smooth))?;
            device.CreateBuffer(&buffer, None, Some(&mut numbers))?;
        }
        Ok(Brush { inks: [ink(code.pick)?, ink(code.soft)?, ink(code.laid)?], device: device.clone(), context: context.clone(), whole, smooth, numbers, papers: HashMap::new(), last: None })
    }

    /// Draws `screen` from now on. Its texture is written again for the next picture, so this is needed only when it changes.
    pub fn look_at(&mut self, screen: &Screen) -> Result<()> {
        if let Some(last) = self.last.as_mut().filter(|l| l.tex == screen.tex) {
            last.turned = screen.turned;
            return Ok(());
        }
        let mut d = D3D11_TEXTURE2D_DESC::default();
        unsafe { screen.tex.GetDesc(&mut d) };
        let read = self.reading(&screen.tex)?;
        self.last = Some(Last { tex: screen.tex.clone(), read, size: (d.Width, d.Height), turned: screen.turned });
        Ok(())
    }

    pub fn forget(&mut self) {
        self.last = None;
    }

    pub fn has_picture(&self) -> bool {
        self.last.is_some()
    }

    /// Draws the stages into `out`, and with `anew` also what lies around them. Without a picture of the screen it is empty.
    pub fn paint(&mut self, out: &ID3D11Texture2D, stages: &[Stage], anew: bool) -> Result<()> {
        let mut d = D3D11_TEXTURE2D_DESC::default();
        unsafe { out.GetDesc(&mut d) };
        let size = (d.Width, d.Height);
        let steps = match &self.last {
            Some(l) => place::steps(stages, size, (l.size.0, l.size.1, l.turned), anew),
            None => vec![place::empty(size)],
        };
        let write = self.writing(out)?;
        for step in &steps {
            match step {
                Step::Copy(area) => self.copy(out, area)?,
                Step::Draw { ink, from, onto, area, n } => {
                    let target = if *onto == Sheet::Out { write.clone() } else { self.paper(*onto, (area.x + area.w, area.y + area.h))?.write.clone() };
                    let source = match from {
                        Sheet::Screen => self.last.as_ref().and_then(|l| l.read.clone()),
                        other => self.papers.get(other).and_then(|p| p.read.clone()),
                    };
                    self.draw(ink, source, target, area, n);
                }
            }
        }
        unsafe {
            self.context.PSSetShaderResources(0, Some(&[None]));
            self.context.OMSetRenderTargets(None, None);
        }
        Ok(())
    }

    /// The whole state each time: the capture uses the same context.
    fn draw(&self, ink: &Ink, source: Option<ID3D11ShaderResourceView>, target: Option<ID3D11RenderTargetView>, area: &Area, n: &Numbers) {
        let port = D3D11_VIEWPORT { TopLeftX: area.x as f32, TopLeftY: area.y as f32, Width: area.w as f32, Height: area.h as f32, MinDepth: 0.0, MaxDepth: 1.0 };
        let c = &self.context;
        unsafe {
            if let Some(numbers) = &self.numbers {
                c.UpdateSubresource(numbers, 0, None, n as *const Numbers as *const c_void, 0, 0);
            }
            c.PSSetShaderResources(0, Some(&[None]));
            c.OMSetRenderTargets(Some(&[target]), None);
            c.OMSetBlendState(None, None, u32::MAX);
            c.OMSetDepthStencilState(None, 0);
            c.RSSetState(None);
            c.RSSetViewports(Some(&[port]));
            c.IASetInputLayout(None);
            c.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            c.VSSetShader(self.whole.as_ref(), None);
            c.PSSetShader(self.inks[*ink as usize].as_ref(), None);
            c.PSSetConstantBuffers(0, Some(&[self.numbers.clone()]));
            c.PSSetSamplers(0, Some(&[self.smooth.clone()]));
            c.PSSetShaderResources(0, Some(&[source]));
            c.Draw(3, 0);
        }
    }

    fn copy(&mut self, out: &ID3D11Texture2D, a: &Area) -> Result<()> {
        let under = self.paper(Sheet::Under, (a.w, a.h))?.tex.clone();
        let part = D3D11_BOX { left: a.x, top: a.y, front: 0, right: a.x + a.w, bottom: a.y + a.h, back: 1 };
        unsafe {
            self.context.OMSetRenderTargets(None, None);
            self.context.CopySubresourceRegion(&under, 0, 0, 0, 0, out, 0, Some(&part));
        }
        Ok(())
    }

    /// At least as large as `need`, and not made anew for every pixel of a drag.
    fn paper(&mut self, sheet: Sheet, need: (u32, u32)) -> Result<&Paper> {
        let have = self.papers.get(&sheet).map_or((0, 0), |p| p.size);
        let size = place::fit(have, need);
        if size != have {
            // Half floats hold what lies between two 8-bit values from one pass of a blur to the next.
            let format = if matches!(sheet, Sheet::Flat | Sheet::Under) { DXGI_FORMAT_B8G8R8A8_UNORM } else { DXGI_FORMAT_R16G16B16A16_FLOAT };
            self.papers.remove(&sheet);
            let tex = self.texture(size, format)?;
            let paper = Paper { read: self.reading(&tex)?, write: self.writing(&tex)?, tex, size };
            self.papers.insert(sheet, paper);
        }
        there(self.papers.get(&sheet))
    }

    pub fn texture(&self, (w, h): (u32, u32), format: DXGI_FORMAT) -> Result<ID3D11Texture2D> {
        let d = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_SHADER_RESOURCE.0) as u32,
            ..Default::default()
        };
        let mut tex = None;
        unsafe { self.device.CreateTexture2D(&d, None, Some(&mut tex))? };
        there(tex)
    }

    fn reading(&self, tex: &ID3D11Texture2D) -> Result<Option<ID3D11ShaderResourceView>> {
        let mut view = None;
        unsafe { self.device.CreateShaderResourceView(tex, None, Some(&mut view))? };
        Ok(view)
    }

    fn writing(&self, tex: &ID3D11Texture2D) -> Result<Option<ID3D11RenderTargetView>> {
        let mut view = None;
        unsafe { self.device.CreateRenderTargetView(tex, None, Some(&mut view))? };
        Ok(view)
    }
}
