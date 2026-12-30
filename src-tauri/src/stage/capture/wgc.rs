//! Windows Graphics Capture of one monitor. The pointer is in its pictures already.
use super::keep;
use crate::stage::{Screen, Turn};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;
use windows::core::{factory, Interface, Result};
use windows::Foundation::{EventRegistrationToken, TimeSpan, TypedEventHandler};
use windows::Graphics::Capture::*;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D};
use windows::Win32::Graphics::Dxgi::{IDXGIDevice, DXGI_ERROR_ACCESS_LOST};
use windows::Win32::Graphics::Gdi::HMONITOR;
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;

/// One is the newest, one is being copied, and Windows needs one to go on with.
const BUFFERS: i32 = 3;

pub struct Wgc {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    item: GraphicsCaptureItem,
    arrived: EventRegistrationToken,
    closed: EventRegistrationToken,
    newest: Arc<Mutex<Option<Direct3D11CaptureFrame>>>,
    ended: Arc<AtomicBool>,
    size: Option<(i32, i32)>,
}

pub fn supported() -> bool {
    GraphicsCaptureSession::IsSupported().unwrap_or(false)
}

impl Wgc {
    pub fn new(monitor: HMONITOR, device: &ID3D11Device, context: &ID3D11DeviceContext) -> Result<Wgc> {
        let item: GraphicsCaptureItem = unsafe { factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?.CreateForMonitor(monitor)? };
        let direct: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&device.cast::<IDXGIDevice>()?)? }.cast()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&direct, DirectXPixelFormat::B8G8R8A8UIntNormalized, BUFFERS, item.Size()?)?;
        let session = pool.CreateCaptureSession(&item)?;
        ask_for_no_border();
        let _ = session.SetIsBorderRequired(false);
        // Windows 11 24H2 stops at about 60 a second when this is left alone. A longer time could hold back the last change.
        let _ = session.SetMinUpdateInterval(TimeSpan { Duration: 10_000 });
        let (newest, ended) = (Arc::new(Mutex::new(None::<Direct3D11CaptureFrame>)), Arc::new(AtomicBool::new(false)));
        let (keep, end) = (newest.clone(), ended.clone());
        let mut w = Wgc { device: device.clone(), context: context.clone(), pool, session, item, arrived: Default::default(), closed: Default::default(), newest, ended, size: None };
        w.arrived = w.pool.FrameArrived(&TypedEventHandler::new(move |pool: &Option<Direct3D11CaptureFramePool>, _| {
            while let Some(frame) = pool.as_ref().and_then(|p| p.TryGetNextFrame().ok()) {
                let old = keep.lock().unwrap_or_else(|e| e.into_inner()).replace(frame);
                if let Some(old) = old {
                    let _ = old.Close();
                }
            }
            Ok(())
        }))?;
        w.closed = w.item.Closed(&TypedEventHandler::new(move |_, _| {
            end.store(true, Ordering::Relaxed);
            Ok(())
        }))?;
        w.session.StartCapture()?;
        Ok(w)
    }

    fn take(&self) -> Option<Direct3D11CaptureFrame> {
        self.newest.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// Whether `ours` changed.
    pub fn newest(&mut self, ours: &mut Option<Screen>) -> Result<bool> {
        if self.ended.load(Ordering::Relaxed) {
            return Err(DXGI_ERROR_ACCESS_LOST.into());
        }
        let Some(frame) = self.take() else { return Ok(false) };
        let copied = self.copy(&frame, ours);
        unsafe { self.context.Flush() };
        let _ = frame.Close();
        copied.map(|()| true)
    }

    fn copy(&mut self, frame: &Direct3D11CaptureFrame, ours: &mut Option<Screen>) -> Result<()> {
        let size = frame.ContentSize()?;
        let size = (size.Width, size.Height);
        // The buffers keep the size they were made with: a larger screen would be cut off.
        if *self.size.get_or_insert(size) != size {
            return Err(DXGI_ERROR_ACCESS_LOST.into());
        }
        let picture: ID3D11Texture2D = unsafe { frame.Surface()?.cast::<IDirect3DDxgiInterfaceAccess>()?.GetInterface()? };
        keep(ours, &self.device, &self.context, &picture, Some((size.0.max(1) as u32, size.1.max(1) as u32)), Turn::None)?;
        if let Some(ours) = ours {
            ours.taken_at = frame.SystemRelativeTime()?.Duration / 10;
        }
        Ok(())
    }
}

impl Drop for Wgc {
    fn drop(&mut self) {
        let _ = self.pool.RemoveFrameArrived(self.arrived);
        let _ = self.item.RemoveClosed(self.closed);
        if let Some(frame) = self.take() {
            let _ = frame.Close();
        }
        let _ = self.pool.Close();
        let _ = self.session.Close();
    }
}

/// Once for the whole program. A question Windows may show the player is not waited for.
fn ask_for_no_border() {
    static ASKED: Once = Once::new();
    ASKED.call_once(|| {
        let (tell, told) = channel();
        std::thread::spawn(move || {
            let _ = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless).and_then(|answer| answer.get());
            let _ = tell.send(());
        });
        let _ = told.recv_timeout(Duration::from_secs(1));
    });
}
