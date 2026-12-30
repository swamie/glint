//! The picture below the page: a swap chain in a DirectComposition tree under the window's child windows. It begins at the
//! window's corner, never moves and is as large as the window can get, so a picture's place, size and pixels change together,
//! with one Present, and a window that grows has something below it at once.
use super::place::Area;
use super::there;
use std::time::{Duration, Instant};
use windows::core::{Interface, Result};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, RECT, WAIT_OBJECT_0};
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D};
use windows::Win32::Graphics::DirectComposition::{DCompositionCreateDevice, IDCompositionDevice, IDCompositionTarget, IDCompositionVisual};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::System::Threading::WaitForSingleObject;

/// With interval 0 the newest picture replaces one that still waits, so a second one in the queue is no delay: it lets a
/// changed scene through that would otherwise wait for the next refresh.
const QUEUE: u32 = 2;
const BUFFERS: u32 = QUEUE + 1;
/// A swap chain that takes no picture for so long is made anew: nothing else would ever show the newest one.
const GIVES_UP: Duration = Duration::from_secs(1);
/// Windows can show a new swap chain before its first picture is there: for a frame it is empty (filmed on Windows 11). So
/// long the one before stays below it.
const OVERLAPS: Duration = Duration::from_millis(100);

pub struct Pane {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    dcomp: IDCompositionDevice,
    chain: Option<Chain>,
    before: Option<(Chain, Instant)>,
    root: IDCompositionVisual,
    _target: IDCompositionTarget,
}

struct Chain {
    swap: IDXGISwapChain2,
    visual: IDCompositionVisual,
    turn: HANDLE,
    size: (u32, u32),
    /// Windows counts how often `turn` was waited for: a yes has to be kept until it is used.
    may_draw: bool,
    shown: bool,
    /// So many of its buffers still have what lies around the pictures from before the last change.
    old: u32,
    /// Since when it has not taken a picture that is there for it.
    refuses: Option<Instant>,
}

impl Drop for Chain {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.turn) };
    }
}

impl Pane {
    pub fn new(window: HWND, device: &ID3D11Device, context: &ID3D11DeviceContext) -> Result<Pane> {
        unsafe {
            let dcomp: IDCompositionDevice = DCompositionCreateDevice(&device.cast::<IDXGIDevice>()?)?;
            let target = dcomp.CreateTargetForHwnd(window, false)?;
            let root = dcomp.CreateVisual()?;
            target.SetRoot(&root)?;
            dcomp.Commit()?;
            Ok(Pane { device: device.clone(), context: context.clone(), dcomp, chain: None, before: None, root, _target: target })
        }
    }

    pub fn size(&self) -> (u32, u32) {
        self.chain.as_ref().map_or((0, 0), |c| c.size)
    }

    /// The buffer for the next picture, and whether all of it has to be drawn. `None`: Windows still has all it takes.
    pub fn next(&mut self, size: (u32, u32)) -> Result<Option<(ID3D11Texture2D, bool)>> {
        let stuck = self.chain.as_ref().is_some_and(|c| c.refuses.is_some_and(|since| since.elapsed() > GIVES_UP));
        if size != self.size() || stuck {
            let new = self.make(size)?;
            if let Some(old) = self.chain.replace(new).filter(|c| c.shown) {
                self.retire()?;
                self.before = Some((old, Instant::now()));
            }
        }
        let may_draw = self.may_draw();
        let chain = there(self.chain.as_mut())?;
        if !may_draw {
            chain.refuses.get_or_insert_with(Instant::now);
            return Ok(None);
        }
        chain.refuses = None;
        Ok(Some((unsafe { chain.swap.GetBuffer(0) }?, chain.old > 0)))
    }

    /// What lies around the pictures is no longer right.
    pub fn changed(&mut self) {
        if let Some(c) = &mut self.chain {
            c.old = BUFFERS;
        }
    }

    fn may_draw(&mut self) -> bool {
        self.chain.as_mut().is_some_and(|c| {
            c.may_draw |= unsafe { WaitForSingleObject(c.turn, 0) } == WAIT_OBJECT_0;
            c.may_draw
        })
    }

    /// To be waited for beside other things. Who was woken by it says so with `granted`.
    pub fn turn(&self) -> Option<HANDLE> {
        self.chain.as_ref().filter(|c| !c.may_draw).map(|c| c.turn)
    }

    pub fn granted(&mut self) {
        if let Some(c) = &mut self.chain {
            c.may_draw = true;
        }
    }

    /// `touched`: the part that is new when the rest was right already. Windows then puts only that together again.
    pub fn present(&mut self, touched: Option<Area>) -> Result<()> {
        let Some(c) = &mut self.chain else { return Ok(()) };
        let mut part = touched.filter(|_| c.old == 0).map(|a| RECT { left: a.x as i32, top: a.y as i32, right: (a.x + a.w) as i32, bottom: (a.y + a.h) as i32 });
        let what = DXGI_PRESENT_PARAMETERS { DirtyRectsCount: part.is_some() as u32, pDirtyRects: part.as_mut().map_or(std::ptr::null_mut(), |p| p as *mut RECT), ..Default::default() };
        unsafe {
            c.swap.Present1(0, DXGI_PRESENT(0), &what).ok()?;
            c.may_draw = false;
            c.old = c.old.saturating_sub(1);
            if !c.shown {
                c.visual.SetContent(&c.swap)?;
                match &self.before {
                    Some((below, _)) => self.root.AddVisual(&c.visual, true, &below.visual)?,
                    None => self.root.AddVisual(&c.visual, false, None)?,
                }
                self.dcomp.Commit()?;
                c.shown = true;
            }
        }
        Ok(())
    }

    /// Lets go of the swap chain before this one, once it is no longer needed.
    pub fn tidy(&mut self) -> Result<()> {
        if self.before.as_ref().is_some_and(|(_, since)| since.elapsed() > OVERLAPS) && self.chain.as_ref().is_some_and(|c| c.shown) {
            self.retire()?;
        }
        Ok(())
    }

    fn retire(&mut self) -> Result<()> {
        let Some((old, _)) = self.before.take() else { return Ok(()) };
        unsafe {
            self.root.RemoveVisual(&old.visual)?;
            self.dcomp.Commit()?;
            drop(old);
            // Direct3D frees what is no longer used only when it has something to do.
            self.context.Flush();
        }
        Ok(())
    }

    /// Whether the graphics card is still the one the tree was made on.
    pub fn is_whole(&self) -> bool {
        unsafe { self.device.GetDeviceRemovedReason().is_ok() && self.dcomp.CheckDeviceState().is_ok_and(|v| v.as_bool()) }
    }

    /// Nothing is below the page any more, and the memory is free.
    pub fn clear(&mut self) {
        if self.chain.take().is_none() {
            return;
        }
        self.before = None;
        unsafe {
            let _ = self.root.RemoveAllVisuals().and_then(|()| self.dcomp.Commit());
            self.context.ClearState();
            self.context.Flush();
        }
    }

    fn make(&self, size: (u32, u32)) -> Result<Chain> {
        let desc = DXGI_SWAP_CHAIN_DESC1 {
            Width: size.0,
            Height: size.1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
            BufferCount: BUFFERS,
            Scaling: DXGI_SCALING_STRETCH,
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
            AlphaMode: DXGI_ALPHA_MODE_IGNORE,
            Flags: DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT.0 as u32,
            ..Default::default()
        };
        unsafe {
            let factory: IDXGIFactory2 = self.device.cast::<IDXGIDevice>()?.GetAdapter()?.GetParent()?;
            let swap: IDXGISwapChain2 = factory.CreateSwapChainForComposition(&self.device, &desc, None)?.cast()?;
            swap.SetMaximumFrameLatency(QUEUE)?;
            let visual = self.dcomp.CreateVisual()?;
            let turn = swap.GetFrameLatencyWaitableObject();
            there((!turn.is_invalid()).then_some(()))?;
            Ok(Chain { swap, visual, turn, size, may_draw: false, shown: false, old: BUFFERS, refuses: None })
        }
    }
}

impl Drop for Pane {
    fn drop(&mut self) {
        self.clear();
    }
}
