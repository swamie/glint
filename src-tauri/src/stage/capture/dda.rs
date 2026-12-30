//! Desktop Duplication of one monitor.
use super::painter::Painter;
use super::pointer::{lying_at, piece, Kind, Shape};
use super::{keep, micros};
use crate::stage::{Screen, Turn};
use std::time::{Duration, Instant};
use windows::core::{Interface, Result};
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_MODE_ROTATION, DXGI_MODE_ROTATION_ROTATE180, DXGI_MODE_ROTATION_ROTATE270, DXGI_MODE_ROTATION_ROTATE90};
use windows::Win32::Graphics::Dxgi::*;

/// A still screen may only send news of the pointer. After this long its picture is taken as the first one.
const STILL: Duration = Duration::from_millis(250);

pub struct Dda {
    duplication: IDXGIOutputDuplication,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    turned: Turn,
    begun: Instant,
    painter: Result<Painter>,
    /// The pointer's top left corner on the screen as it is seen. `None`: hidden, or Windows has drawn it into the picture itself.
    at: Option<(i32, i32)>,
    size: (u32, u32),
}

impl Dda {
    pub fn new(output: &IDXGIOutput1, device: &ID3D11Device, context: &ID3D11DeviceContext) -> Result<Dda> {
        Ok(Self::of(unsafe { output.DuplicateOutput(device)? }, device, context))
    }

    fn of(duplication: IDXGIOutputDuplication, device: &ID3D11Device, context: &ID3D11DeviceContext) -> Dda {
        let turned = turn_of(unsafe { duplication.GetDesc() }.Rotation);
        Dda { duplication, device: device.clone(), context: context.clone(), turned, begun: Instant::now(), painter: Painter::new(device, context), at: None, size: (0, 0) }
    }

    pub fn turned(&self) -> Turn {
        self.turned
    }

    pub fn pointer_fault(&self) -> Option<String> {
        self.painter.as_ref().err().map(|e| format!("{:#010X}", e.code().0))
    }

    /// Whether `ours` changed.
    ///
    /// The time-out is 0 and the frame is given back as soon as it is copied. While we hold one, Windows only notes what
    /// changed and copies nothing. Microsoft advises to hold it until just before the next question, but that is for programs
    /// that then wait: the new picture was not there yet when we asked, and every second question came back empty (measured:
    /// 49.6 % answered at 60 a second, on a screen that changed 280 times a second).
    pub fn newest(&mut self, ours: &mut Option<Screen>) -> Result<bool> {
        let (mut info, mut picture) = (DXGI_OUTDUPL_FRAME_INFO::default(), None);
        match unsafe { self.duplication.AcquireNextFrame(0, &mut info, &mut picture) } {
            Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(false),
            r => r?,
        }
        let changed = self.take(&info, picture, ours);
        unsafe {
            self.context.Flush();
            self.duplication.ReleaseFrame()?;
        }
        changed
    }

    fn take(&mut self, info: &DXGI_OUTDUPL_FRAME_INFO, picture: Option<IDXGIResource>, ours: &mut Option<Screen>) -> Result<bool> {
        let shape = if info.PointerShapeBufferSize != 0 { self.shape(info.PointerShapeBufferSize)? } else { None };
        let mut moved = shape.is_some();
        if info.LastMouseUpdateTime != 0 {
            let at = info.PointerPosition.Visible.as_bool().then_some((info.PointerPosition.Position.x, info.PointerPosition.Position.y));
            moved |= at != self.at;
            self.at = at;
        }
        let first = ours.is_none() && self.begun.elapsed() >= STILL;
        let picture = picture.filter(|_| info.LastPresentTime != 0 || first);
        let fresh = picture.is_some();
        if let Some(picture) = picture {
            keep(ours, &self.device, &self.context, &picture.cast::<ID3D11Texture2D>()?, None, self.turned)?;
        }
        self.point(shape, fresh, moved, ours.as_ref());
        let changed = fresh || (moved && ours.is_some() && self.painter.is_ok());
        if let Some(ours) = ours.as_mut().filter(|_| changed) {
            ours.taken_at = micros(info.LastPresentTime.max(info.LastMouseUpdateTime));
        }
        Ok(changed)
    }

    /// Without a painter the picture goes on without the pointer.
    fn point(&mut self, shape: Option<Shape>, fresh: bool, moved: bool, ours: Option<&Screen>) {
        let Ok(painter) = &mut self.painter else { return };
        if fresh {
            painter.wiped();
        } else if moved {
            if let Some(ours) = ours {
                painter.lift(&ours.tex);
            }
        }
        if let Some(shape) = shape {
            self.size = (shape.w, shape.h);
            if let Err(e) = painter.shape(&shape) {
                self.painter = Err(e);
                return;
            }
        }
        if let (Some(ours), Some(at)) = (ours.filter(|_| fresh || moved), self.at) {
            let screen = (ours.w, ours.h);
            if let Some(p) = piece(lying_at(at, self.size, screen, self.turned), self.size, screen) {
                painter.put(&ours.tex, p);
            }
        }
    }

    /// The new pointer as it lies in the picture. One that cannot be read leaves the old one.
    fn shape(&self, bytes: u32) -> Result<Option<Shape>> {
        let mut buf = vec![0u8; bytes as usize];
        let (mut needed, mut info) = (0, DXGI_OUTDUPL_POINTER_SHAPE_INFO::default());
        unsafe { self.duplication.GetFramePointerShape(bytes, buf.as_mut_ptr().cast(), &mut needed, &mut info)? };
        let kind = match DXGI_OUTDUPL_POINTER_SHAPE_TYPE(info.Type as i32) {
            DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME => Kind::Mono,
            DXGI_OUTDUPL_POINTER_SHAPE_TYPE_COLOR => Kind::Colour,
            DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR => Kind::Masked,
            _ => return Ok(None),
        };
        Ok(Shape::read(kind, info.Width, info.Height, info.Pitch, &buf).map(|s| s.lying(self.turned)))
    }
}

fn turn_of(rotation: DXGI_MODE_ROTATION) -> Turn {
    match rotation {
        DXGI_MODE_ROTATION_ROTATE90 => Turn::Quarter,
        DXGI_MODE_ROTATION_ROTATE180 => Turn::Half,
        DXGI_MODE_ROTATION_ROTATE270 => Turn::ThreeQuarters,
        _ => Turn::None,
    }
}

/// The real code above on a real device, with a stand-in for Windows' side that does what Microsoft's pages say: while a frame
/// is held, a change is only noted, and it is there some time after the frame was given back.
#[cfg(test)]
mod tests {
    use super::super::pointer::{mix, Piece};
    use super::*;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::ffi::c_void;
    use std::rc::Rc;
    use windows::core::{implement, IUnknown, GUID};
    use windows::Win32::Foundation::{BOOL, E_NOTIMPL, HMODULE, POINT, RECT};
    use windows::Win32::Graphics::Direct3D::{D3D11_PRIMITIVE_TOPOLOGY_LINELIST, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP};
    use windows::Win32::Graphics::Direct3D11::*;
    use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_MODE_ROTATION_IDENTITY, DXGI_SAMPLE_DESC};

    type Pixels = Vec<[u8; 4]>;
    const SIZE: (u32, u32) = (40, 24);

    #[derive(Default)]
    struct Desk {
        surface: Option<ID3D11Texture2D>,
        rotation: DXGI_MODE_ROTATION,
        held: bool,
        noted: Option<Pixels>,
        ready: DXGI_OUTDUPL_FRAME_INFO,
        news: bool,
        shape: Option<(DXGI_OUTDUPL_POINTER_SHAPE_INFO, Vec<u8>)>,
        /// Shown while the next frame is held.
        meanwhile: VecDeque<Pixels>,
        fails: Option<windows::core::HRESULT>,
        times: i64,
    }

    #[implement(IDXGIOutputDuplication)]
    struct Windows(Rc<RefCell<Desk>>, ID3D11DeviceContext);

    impl IDXGIObject_Impl for Windows_Impl {
        fn SetPrivateData(&self, _: *const GUID, _: u32, _: *const c_void) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn SetPrivateDataInterface(&self, _: *const GUID, _: Option<&IUnknown>) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GetPrivateData(&self, _: *const GUID, _: *mut u32, _: *mut c_void) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GetParent(&self, _: *const GUID, _: *mut *mut c_void) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
    }

    impl IDXGIOutputDuplication_Impl for Windows_Impl {
        fn GetDesc(&self, d: *mut DXGI_OUTDUPL_DESC) {
            unsafe { *d = DXGI_OUTDUPL_DESC { Rotation: self.0.borrow().rotation, ..Default::default() } };
        }
        fn AcquireNextFrame(&self, wait: u32, info: *mut DXGI_OUTDUPL_FRAME_INFO, picture: *mut Option<IDXGIResource>) -> Result<()> {
            let mut desk = self.0.borrow_mut();
            assert_eq!(wait, 0, "newest() never waits");
            assert!(!desk.held, "DXGI_ERROR_INVALID_CALL: the frame before was not given back");
            if let Some(e) = desk.fails.take() {
                return Err(e.into());
            }
            if !std::mem::take(&mut desk.news) {
                return Err(DXGI_ERROR_WAIT_TIMEOUT.into());
            }
            desk.held = true;
            unsafe {
                info.write(std::mem::take(&mut desk.ready));
                picture.write(Some(desk.surface.as_ref().unwrap().cast()?));
            }
            Ok(())
        }
        fn GetFrameDirtyRects(&self, _: u32, _: *mut RECT, _: *mut u32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GetFrameMoveRects(&self, _: u32, _: *mut DXGI_OUTDUPL_MOVE_RECT, _: *mut u32) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn GetFramePointerShape(&self, size: u32, buf: *mut c_void, needed: *mut u32, info: *mut DXGI_OUTDUPL_POINTER_SHAPE_INFO) -> Result<()> {
            let mut desk = self.0.borrow_mut();
            assert!(desk.held);
            let (shape, bytes) = desk.shape.take().unwrap();
            assert_eq!(size as usize, bytes.len());
            unsafe {
                buf.cast::<u8>().copy_from_nonoverlapping(bytes.as_ptr(), bytes.len());
                (*needed, *info) = (size, shape);
            }
            Ok(())
        }
        fn MapDesktopSurface(&self) -> Result<DXGI_MAPPED_RECT> {
            Err(E_NOTIMPL.into())
        }
        fn UnMapDesktopSurface(&self) -> Result<()> {
            Err(E_NOTIMPL.into())
        }
        fn ReleaseFrame(&self) -> Result<()> {
            let mut desk = self.0.borrow_mut();
            assert!(std::mem::take(&mut desk.held));
            if let Some(p) = desk.meanwhile.pop_front() {
                desk.noted = Some(p);
            }
            // "After the frame is released, the surface that contains the desktop bitmap becomes invalid."
            fill(&self.1, desk.surface.as_ref().unwrap(), &vec![[1, 2, 3, 4]; (SIZE.0 * SIZE.1) as usize]);
            Ok(())
        }
    }

    fn fill(context: &ID3D11DeviceContext, texture: &ID3D11Texture2D, pixels: &Pixels) {
        unsafe { context.UpdateSubresource(texture, 0, None, pixels.as_ptr().cast(), SIZE.0 * 4, 0) };
    }

    struct Test {
        context: ID3D11DeviceContext,
        device: ID3D11Device,
        desk: Rc<RefCell<Desk>>,
        dda: Dda,
        ours: Option<Screen>,
        screen: Pixels,
    }

    impl Test {
        fn new(rotation: DXGI_MODE_ROTATION) -> Test {
            let (mut device, mut context) = (None, None);
            let made = [D3D_DRIVER_TYPE_WARP, D3D_DRIVER_TYPE_HARDWARE].iter().any(|kind| unsafe {
                D3D11CreateDevice(None, *kind, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context)).is_ok()
            });
            assert!(made, "no Direct3D 11 here");
            let (device, context) = (device.unwrap(), context.unwrap());
            let desk = Rc::new(RefCell::new(Desk { rotation, surface: Some(texture(&device, D3D11_USAGE_DEFAULT, 0)), ..Default::default() }));
            let dda = Dda::of(Windows(desk.clone(), context.clone()).into(), &device, &context);
            assert_eq!(dda.pointer_fault(), None);
            Test { device, context, desk, dda, ours: None, screen: vec![] }
        }

        fn show(&mut self, pixels: Pixels) {
            let mut desk = self.desk.borrow_mut();
            fill(&self.context, desk.surface.as_ref().unwrap(), &pixels);
            desk.times += 1000;
            desk.ready.LastPresentTime = desk.times;
            desk.ready.AccumulatedFrames += 1;
            desk.news = true;
            self.screen = pixels;
        }

        /// Time passes: Windows hands over what it noted while the frame was held.
        fn later(&mut self) {
            let noted = self.desk.borrow_mut().noted.take();
            if let Some(p) = noted {
                self.show(p);
            }
        }

        fn point(&mut self, at: Option<(i32, i32)>, shape: Option<(DXGI_OUTDUPL_POINTER_SHAPE_INFO, Vec<u8>)>) {
            let mut desk = self.desk.borrow_mut();
            desk.times += 1000;
            desk.ready.LastMouseUpdateTime = desk.times;
            let (x, y) = at.unwrap_or_default();
            desk.ready.PointerPosition = DXGI_OUTDUPL_POINTER_POSITION { Position: POINT { x, y }, Visible: BOOL(at.is_some() as i32) };
            desk.ready.PointerShapeBufferSize = shape.as_ref().map_or(0, |s| s.1.len() as u32);
            desk.shape = shape;
            desk.news = true;
        }

        fn ask(&mut self) -> bool {
            self.dda.newest(&mut self.ours).unwrap()
        }

        fn seen(&self) -> Pixels {
            let there = texture(&self.device, D3D11_USAGE_STAGING, D3D11_CPU_ACCESS_READ.0);
            let mut out = vec![];
            unsafe {
                self.context.CopyResource(&there, &self.ours.as_ref().unwrap().tex);
                let mut m = D3D11_MAPPED_SUBRESOURCE::default();
                self.context.Map(&there, 0, D3D11_MAP_READ, 0, Some(&mut m)).unwrap();
                for y in 0..SIZE.1 {
                    out.extend_from_slice(std::slice::from_raw_parts(m.pData.cast::<u8>().add((y * m.RowPitch) as usize).cast::<[u8; 4]>(), SIZE.0 as usize));
                }
                self.context.Unmap(&there, 0);
            }
            out
        }

        fn with(&self, shape: &Shape, at: (i32, i32)) -> Pixels {
            let mut want = self.screen.clone();
            if let Some(Piece { from, to, w, h }) = piece(at, (shape.w, shape.h), SIZE) {
                for (x, y) in (0..h).flat_map(|y| (0..w).map(move |x| (x, y))) {
                    let (i, j) = (((to.1 + y) * SIZE.0 + to.0 + x) as usize, ((from.1 + y) * shape.w + from.0 + x) as usize);
                    want[i] = mix(want[i], shape.over[j], shape.flip[j]);
                }
            }
            want
        }
    }

    fn texture(device: &ID3D11Device, usage: D3D11_USAGE, cpu: i32) -> ID3D11Texture2D {
        let d = D3D11_TEXTURE2D_DESC {
            Width: SIZE.0,
            Height: SIZE.1,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: usage,
            CPUAccessFlags: cpu as u32,
            ..Default::default()
        };
        let mut t = None;
        unsafe { device.CreateTexture2D(&d, None, Some(&mut t)).unwrap() };
        t.unwrap()
    }

    fn scene(seed: u32) -> Pixels {
        (0..SIZE.0 * SIZE.1).map(|i| [(i * 7 + seed) as u8, (i * 13 + seed * 3) as u8, (i / 3 + seed * 5) as u8, 255]).collect()
    }

    fn pointer(kind: Kind, w: u32, h: u32) -> ((DXGI_OUTDUPL_POINTER_SHAPE_INFO, Vec<u8>), Shape) {
        let (raw, height, pitch) = match kind {
            Kind::Mono => (DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME, h * 2, w.div_ceil(8) + 1),
            Kind::Colour => (DXGI_OUTDUPL_POINTER_SHAPE_TYPE_COLOR, h, w * 4 + 8),
            Kind::Masked => (DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR, h, w * 4),
        };
        let mut bytes: Vec<u8> = (0..pitch * height).map(|i| (i * 37 + i / 5) as u8).collect();
        if kind == Kind::Masked {
            bytes.iter_mut().skip(3).step_by(4).for_each(|a| *a = if *a & 1 == 1 { 255 } else { 0 });
        }
        let shape = Shape::read(kind, w, height, pitch, &bytes).unwrap();
        ((DXGI_OUTDUPL_POINTER_SHAPE_INFO { Type: raw.0 as u32, Width: w, Height: height, Pitch: pitch, ..Default::default() }, bytes), shape)
    }

    #[test]
    fn a_screen_that_changes_all_the_time_gives_a_new_picture_at_every_question() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        t.show(scene(0));
        for n in 1..50 {
            t.desk.borrow_mut().meanwhile.push_back(scene(n));
            assert!(t.ask(), "question {n}");
            assert_eq!(t.seen(), scene(n - 1));
            t.later();
        }
    }

    #[test]
    fn the_last_change_of_a_burst_is_there_one_question_later_at_most() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        t.show(scene(1));
        t.show(scene(2));
        t.desk.borrow_mut().meanwhile.push_back(scene(9));
        assert!(t.ask());
        assert_eq!(t.seen(), scene(2));
        assert!(!t.ask(), "Windows has not handed it over yet");
        t.later();
        assert!(t.ask());
        assert_eq!(t.seen(), scene(9));
        assert!(!t.ask());
        assert_eq!(t.seen(), scene(9));
    }

    #[test]
    fn a_pointer_of_every_kind_moves_over_a_still_screen_without_a_trail() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        t.show(scene(3));
        assert!(t.ask());
        for kind in [Kind::Mono, Kind::Colour, Kind::Masked, Kind::Colour] {
            let (raw, shape) = pointer(kind, 11, 9);
            let mut raw = Some(raw);
            for at in [(5, 5), (6, 5), (-4, -3), (SIZE.0 as i32 - 2, 20), (500, 500), (12, 8)] {
                t.point(Some(at), raw.take());
                assert!(t.ask());
                let (seen, want) = (t.seen(), t.with(&shape, at));
                let off = seen.iter().zip(&want).map(|(a, b)| (0..4).map(|i| a[i].abs_diff(b[i])).max().unwrap()).max().unwrap();
                assert!(off <= if kind == Kind::Colour { 1 } else { 0 }, "{kind:?} at {at:?}: off by {off}");
            }
            t.point(None, None);
            assert!(t.ask());
            assert_eq!(t.seen(), scene(3), "{kind:?} left a trail");
        }
    }

    #[test]
    fn a_new_screen_picture_keeps_the_pointer_and_no_old_one() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        let (raw, shape) = pointer(Kind::Mono, 8, 8);
        t.point(Some((3, 4)), Some(raw));
        assert!(!t.ask(), "only the pointer so far, and no picture to draw it on");
        t.show(scene(1));
        assert!(t.ask());
        assert_eq!(t.seen(), t.with(&shape, (3, 4)));
        t.show(scene(2));
        assert!(t.ask());
        assert_eq!(t.seen(), t.with(&shape, (3, 4)));
        t.show(scene(4));
        t.point(Some((20, 9)), None);
        assert!(t.ask());
        assert_eq!(t.seen(), t.with(&shape, (20, 9)));
        t.point(None, None);
        assert!(t.ask());
        assert_eq!(t.seen(), scene(4));
    }

    #[test]
    fn a_pointer_that_did_not_move_is_no_new_picture() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        t.show(scene(1));
        t.point(Some((3, 4)), Some(pointer(Kind::Colour, 8, 8).0));
        assert!(t.ask());
        t.point(Some((3, 4)), None);
        assert!(!t.ask());
    }

    #[test]
    fn on_a_turned_screen_the_pointer_lies_in_the_picture_as_the_screen_does() {
        for (rotation, turn) in [(DXGI_MODE_ROTATION_ROTATE90, Turn::Quarter), (DXGI_MODE_ROTATION_ROTATE180, Turn::Half), (DXGI_MODE_ROTATION_ROTATE270, Turn::ThreeQuarters)] {
            let mut t = Test::new(rotation);
            let (raw, shape) = pointer(Kind::Mono, 8, 6);
            t.show(scene(1));
            t.point(Some((2, 5)), Some(raw));
            assert!(t.ask());
            assert_eq!(t.ours.as_ref().unwrap().turned, turn);
            let lying = shape.lying(turn);
            assert_eq!(t.seen(), t.with(&lying, lying_at((2, 5), (lying.w, lying.h), SIZE, turn)));
        }
    }

    #[test]
    fn a_still_screen_that_only_sends_the_pointer_gives_its_picture_after_a_moment() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        t.show(scene(5));
        t.desk.borrow_mut().ready = Default::default();
        t.dda.begun -= STILL;
        assert!(t.ask());
        assert_eq!(t.seen(), scene(5));
    }

    #[test]
    fn a_lost_duplication_says_so_and_the_frame_is_always_given_back() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        t.desk.borrow_mut().fails = Some(DXGI_ERROR_ACCESS_LOST);
        assert_eq!(t.dda.newest(&mut t.ours).unwrap_err().code(), DXGI_ERROR_ACCESS_LOST);
        t.show(scene(1));
        t.point(Some((0, 0)), Some((DXGI_OUTDUPL_POINTER_SHAPE_INFO { Type: 2, Width: 900, Height: 900, Pitch: 3600, ..Default::default() }, vec![0; 16])));
        assert!(t.ask(), "a pointer that cannot be read is no reason to stop");
        assert!(!t.desk.borrow().held);
        assert_eq!(t.seen(), scene(1));
    }

    #[test]
    fn the_drawing_code_finds_its_own_state_again() {
        let mut t = Test::new(DXGI_MODE_ROTATION_IDENTITY);
        unsafe { t.context.IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_LINELIST) };
        t.show(scene(1));
        t.point(Some((3, 4)), Some(pointer(Kind::Colour, 8, 8).0));
        assert!(t.ask());
        assert_eq!(unsafe { t.context.IAGetPrimitiveTopology() }, D3D11_PRIMITIVE_TOPOLOGY_LINELIST);
    }
}
