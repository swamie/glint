//! Draws the mouse pointer into our copy of the screen, on the graphics card. The pixels below it are kept, so that a pointer
//! that moves over a still screen needs no new picture of the screen and leaves no trail.
use super::pointer::{Piece, Shape};
use windows::core::{Error, Interface, Result};
use windows::Win32::Foundation::E_FAIL;
use windows::Win32::Graphics::Direct3D::D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};

pub struct Painter {
    device: ID3D11Device,
    context: ID3D11DeviceContext1,
    /// The drawing code shares the context. With a state of our own it finds its own again.
    state: ID3DDeviceContextState,
    vs: ID3D11VertexShader,
    ps: ID3D11PixelShader,
    stamp: Option<Stamp>,
    drawn: Option<Piece>,
}

/// The textures of one pointer size. `under`: the screen below the pointer. `mixed`: the two together.
struct Stamp {
    size: (u32, u32),
    over: ID3D11Texture2D,
    flip: ID3D11Texture2D,
    under: ID3D11Texture2D,
    mixed: ID3D11Texture2D,
    seen: [Option<ID3D11ShaderResourceView>; 3],
    target: Option<ID3D11RenderTargetView>,
}

impl Stamp {
    fn new(device: &ID3D11Device, size: (u32, u32)) -> Result<Stamp> {
        let texture = |bind: D3D11_BIND_FLAG| {
            let d = D3D11_TEXTURE2D_DESC {
                Width: size.0,
                Height: size.1,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: bind.0 as u32,
                ..Default::default()
            };
            let mut t = None;
            unsafe { device.CreateTexture2D(&d, None, Some(&mut t))? };
            t.ok_or_else(|| Error::from(E_FAIL))
        };
        let view = |t: &ID3D11Texture2D| {
            let mut v = None;
            unsafe { device.CreateShaderResourceView(t, None, Some(&mut v))? };
            Ok::<_, Error>(v)
        };
        let (over, flip, under) = (texture(D3D11_BIND_SHADER_RESOURCE)?, texture(D3D11_BIND_SHADER_RESOURCE)?, texture(D3D11_BIND_SHADER_RESOURCE)?);
        let mixed = texture(D3D11_BIND_RENDER_TARGET)?;
        let mut target = None;
        unsafe { device.CreateRenderTargetView(&mixed, None, Some(&mut target))? };
        Ok(Stamp { size, seen: [view(&under)?, view(&over)?, view(&flip)?], over, flip, under, mixed, target })
    }
}

impl Painter {
    pub fn new(device: &ID3D11Device, context: &ID3D11DeviceContext) -> Result<Painter> {
        let (mut vs, mut ps, mut state) = (None, None, None);
        unsafe {
            device.CreateVertexShader(include_bytes!("pointer_whole.cso"), None, Some(&mut vs))?;
            device.CreatePixelShader(include_bytes!("pointer_mix.cso"), None, Some(&mut ps))?;
            device.cast::<ID3D11Device1>()?.CreateDeviceContextState(0, &[device.GetFeatureLevel()], D3D11_SDK_VERSION, &ID3D11Device1::IID, None, Some(&mut state))?;
        }
        let missing = || Error::from(E_FAIL);
        Ok(Painter {
            device: device.clone(),
            context: context.cast()?,
            state: state.ok_or_else(missing)?,
            vs: vs.ok_or_else(missing)?,
            ps: ps.ok_or_else(missing)?,
            stamp: None,
            drawn: None,
        })
    }

    /// Another pointer. The old one must have been lifted.
    pub fn shape(&mut self, shape: &Shape) -> Result<()> {
        let size = (shape.w, shape.h);
        let stamp = match self.stamp.take().filter(|s| s.size == size) {
            Some(same) => same,
            None => Stamp::new(&self.device, size)?,
        };
        for (texture, pixels) in [(&stamp.over, &shape.over), (&stamp.flip, &shape.flip)] {
            unsafe { self.context.UpdateSubresource(texture, 0, None, pixels.as_ptr().cast(), shape.w * 4, 0) };
        }
        self.stamp = Some(stamp);
        Ok(())
    }

    /// The whole screen was copied anew, and the pointer is not on it.
    pub fn wiped(&mut self) {
        self.drawn = None;
    }

    /// Takes the pointer off the screen again.
    pub fn lift(&mut self, screen: &ID3D11Texture2D) {
        if let (Some(p), Some(stamp)) = (self.drawn.take(), &self.stamp) {
            self.copy(&stamp.under, p.from, screen, p.to, (p.w, p.h));
        }
    }

    pub fn put(&mut self, screen: &ID3D11Texture2D, p: Piece) {
        let Some(stamp) = &self.stamp else { return };
        self.copy(screen, p.to, &stamp.under, p.from, (p.w, p.h));
        let all = D3D11_VIEWPORT { Width: stamp.size.0 as f32, Height: stamp.size.1 as f32, MaxDepth: 1.0, ..Default::default() };
        let mut theirs = None;
        unsafe {
            let c = &self.context;
            c.SwapDeviceContextState(&self.state, Some(&mut theirs));
            c.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            c.VSSetShader(&self.vs, None);
            c.PSSetShader(&self.ps, None);
            c.PSSetShaderResources(0, Some(&stamp.seen));
            c.RSSetViewports(Some(&[all]));
            c.OMSetRenderTargets(Some(&[stamp.target.clone()]), None);
            c.Draw(3, 0);
            c.OMSetRenderTargets(None, None);
            c.SwapDeviceContextState(theirs.as_ref(), None);
        }
        self.copy(&stamp.mixed, p.from, screen, p.to, (p.w, p.h));
        self.drawn = Some(p);
    }

    fn copy(&self, from: &ID3D11Texture2D, at: (u32, u32), to: &ID3D11Texture2D, place: (u32, u32), (w, h): (u32, u32)) {
        let part = D3D11_BOX { left: at.0, top: at.1, front: 0, right: at.0 + w, bottom: at.1 + h, back: 1 };
        unsafe { self.context.CopySubresourceRegion(to, 0, place.0, place.1, 0, from, 0, Some(&part)) };
    }
}
