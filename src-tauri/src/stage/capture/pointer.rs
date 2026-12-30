//! The mouse pointer as Desktop Duplication hands it over, on plain bytes.
use super::super::Turn;

/// Every kind of pointer in one form, BGRA: a pixel of the screen is mixed with `over` by its alpha, then XORed with `flip`.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub w: u32,
    pub h: u32,
    pub over: Vec<[u8; 4]>,
    pub flip: Vec<[u8; 4]>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    /// One bit a pixel. The upper half is the AND mask, the lower half the XOR mask.
    Mono,
    Colour,
    /// The alpha says whether a pixel replaces the screen's (0) or is XORed with it (255).
    Masked,
}

const CLEAR: [u8; 4] = [0; 4];
const INVERT: [u8; 4] = [255, 255, 255, 0];

impl Shape {
    /// `None`: the bytes do not hold a picture of this size.
    pub fn read(kind: Kind, w: u32, h: u32, pitch: u32, bytes: &[u8]) -> Option<Shape> {
        let (cols, pitch) = (w as usize, pitch as usize);
        let (rows, row_bytes) = match kind {
            Kind::Mono => (h as usize / 2, cols.div_ceil(8)),
            Kind::Colour | Kind::Masked => (h as usize, cols.checked_mul(4)?),
        };
        if cols == 0 || rows == 0 || pitch < row_bytes || bytes.len() < pitch.checked_mul(h as usize)? {
            return None;
        }
        let pixel = |(x, y): (usize, usize)| {
            if kind == Kind::Mono {
                let set = |y: usize| bytes[y * pitch + x / 8] & (0x80 >> (x % 8)) != 0;
                return match (set(y), set(y + rows)) {
                    (false, false) => ([0, 0, 0, 255], CLEAR),
                    (false, true) => ([255; 4], CLEAR),
                    (true, false) => (CLEAR, CLEAR),
                    (true, true) => (CLEAR, INVERT),
                };
            }
            let at = y * pitch + x * 4;
            let [b, g, r, a] = [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]];
            match (kind, a) {
                (Kind::Masked, 0) => ([b, g, r, 255], CLEAR),
                (Kind::Masked, _) => (CLEAR, [b, g, r, 0]),
                _ => ([b, g, r, a], CLEAR),
            }
        };
        let (over, flip) = (0..rows).flat_map(|y| (0..cols).map(move |x| (x, y))).map(pixel).unzip();
        Some(Shape { w, h: rows as u32, over, flip })
    }

    /// The shape as it lies in the picture of a turned screen.
    pub fn lying(self, turn: Turn) -> Shape {
        if turn == Turn::None {
            return self;
        }
        let (w, h) = if turn == Turn::Half { (self.w, self.h) } else { (self.h, self.w) };
        let pixel = |at: (u32, u32)| {
            let (x, y) = upright(at, (w, h), turn);
            let i = (y * self.w + x) as usize;
            (self.over[i], self.flip[i])
        };
        let (over, flip) = (0..h).flat_map(|y| (0..w).map(move |x| (x, y))).map(pixel).unzip();
        Shape { w, h, over, flip }
    }
}

/// Where a pixel of a picture of size `w` x `h` is seen once the picture has been turned.
fn upright((x, y): (u32, u32), (w, h): (u32, u32), turn: Turn) -> (u32, u32) {
    match turn {
        Turn::None => (x, y),
        Turn::Quarter => (h - 1 - y, x),
        Turn::Half => (w - 1 - x, h - 1 - y),
        Turn::ThreeQuarters => (y, w - 1 - x),
    }
}

/// Where the pointer lies in the picture of a turned screen. `at` is its top left corner as it is seen, `size` its size as it
/// lies, `screen` the picture's size.
pub fn lying_at((x, y): (i32, i32), size: (u32, u32), screen: (u32, u32), turn: Turn) -> (i32, i32) {
    let (w, h) = (size.0 as i32, size.1 as i32);
    let (sw, sh) = (screen.0 as i32, screen.1 as i32);
    match turn {
        Turn::None => (x, y),
        Turn::Quarter => (y, sh - x - h),
        Turn::Half => (sw - x - w, sh - y - h),
        Turn::ThreeQuarters => (sw - y - w, x),
    }
}

/// The part of the pointer that is on the screen: `from` in the pointer, `to` on the screen.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Piece {
    pub from: (u32, u32),
    pub to: (u32, u32),
    pub w: u32,
    pub h: u32,
}

pub fn piece(at: (i32, i32), size: (u32, u32), screen: (u32, u32)) -> Option<Piece> {
    let cut = |at: i32, size: u32, screen: u32| {
        let at = at as i64;
        let (from, to) = (at.max(0), (at + size as i64).min(screen as i64));
        (to > from).then_some(((from - at) as u32, from as u32, (to - from) as u32))
    };
    let ((fx, tx, w), (fy, ty, h)) = (cut(at.0, size.0, screen.0)?, cut(at.1, size.1, screen.1)?);
    Some(Piece { from: (fx, fy), to: (tx, ty), w, h })
}

/// What the shader in painter.rs does with one pixel.
#[cfg(test)]
pub fn mix(under: [u8; 4], over: [u8; 4], flip: [u8; 4]) -> [u8; 4] {
    let a = over[3] as f32 / 255.0;
    let one = |i: usize| ((under[i] as f32 * (1.0 - a) + over[i] as f32 * a + 0.5) as u8) ^ flip[i];
    [one(0), one(1), one(2), 255]
}

#[cfg(test)]
mod tests {
    use super::*;

    const GREY: [u8; 4] = [10, 100, 200, 255];

    fn on_grey(s: &Shape) -> Vec<[u8; 4]> {
        s.over.iter().zip(&s.flip).map(|(o, f)| mix(GREY, *o, *f)).collect()
    }

    #[test]
    fn a_monochrome_pointer_is_black_white_clear_or_inverted() {
        let bytes = [0b0011_0000, 0xEE, 0b0000_0000, 0xEE, 0b0101_0000, 0xEE, 0b1000_0000, 0xEE];
        let s = Shape::read(Kind::Mono, 4, 4, 2, &bytes).unwrap();
        assert_eq!((s.w, s.h), (4, 2));
        let (black, white) = ([0, 0, 0, 255], [255; 4]);
        assert_eq!(on_grey(&s), [black, white, GREY, [245, 155, 55, 255], white, black, black, black]);
    }

    #[test]
    fn a_colour_pointer_is_mixed_by_its_alpha() {
        let bytes = [1, 2, 3, 255, 9, 9, 9, 0, 110, 200, 100, 128, 0, 0, 0, 0];
        let s = Shape::read(Kind::Colour, 2, 2, 8, &bytes).unwrap();
        assert_eq!(on_grey(&s), [[1, 2, 3, 255], GREY, [60, 150, 150, 255], GREY]);
    }

    #[test]
    fn a_masked_pointer_replaces_or_flips() {
        let bytes = [1, 2, 3, 0, 255, 255, 255, 255, 0, 0, 0, 255];
        let s = Shape::read(Kind::Masked, 3, 1, 12, &bytes).unwrap();
        assert_eq!(on_grey(&s), [[1, 2, 3, 255], [245, 155, 55, 255], GREY]);
    }

    #[test]
    fn bytes_that_do_not_fit_are_no_pointer() {
        assert!(Shape::read(Kind::Colour, 2, 2, 8, &[0; 15]).is_none());
        assert!(Shape::read(Kind::Colour, 2, 2, 7, &[0; 99]).is_none());
        assert!(Shape::read(Kind::Mono, 9, 2, 1, &[0; 99]).is_none());
        assert!(Shape::read(Kind::Mono, 8, 1, 1, &[0; 99]).is_none());
        assert!(Shape::read(Kind::Colour, 0, 0, 0, &[]).is_none());
        assert!(Shape::read(Kind::Colour, u32::MAX, u32::MAX, u32::MAX, &[0; 9]).is_none());
    }

    #[test]
    fn on_a_turned_screen_the_pointer_stands_upright_where_it_is_seen() {
        let screen = (5u32, 3u32);
        let shape = Shape { w: 2, h: 1, over: vec![[1, 1, 1, 255], [2, 2, 2, 255]], flip: vec![CLEAR; 2] };
        for turn in [Turn::None, Turn::Quarter, Turn::Half, Turn::ThreeQuarters] {
            let (sw, sh) = if matches!(turn, Turn::None | Turn::Half) { screen } else { (screen.1, screen.0) };
            for (px, py) in [(0, 0), (1, 2), (sw as i32 - 1, 0), (-1, 1), (0, sh as i32 - 1)] {
                let lying = shape.clone().lying(turn);
                let at = lying_at((px, py), (lying.w, lying.h), screen, turn);
                let mut seen = std::collections::BTreeMap::new();
                if let Some(p) = piece(at, (lying.w, lying.h), screen) {
                    for (x, y) in (0..p.h).flat_map(|y| (0..p.w).map(move |x| (x, y))) {
                        let ink = lying.over[((p.from.1 + y) * lying.w + p.from.0 + x) as usize][0];
                        seen.insert(upright((p.to.0 + x, p.to.1 + y), screen, turn), ink);
                    }
                }
                let want = [(px, 1u8), (px + 1, 2)].into_iter().filter(|(x, _)| (0..sw as i32).contains(x)).map(|(x, ink)| ((x as u32, py as u32), ink)).collect();
                assert_eq!(seen, want, "{turn:?} at {px},{py}");
            }
        }
    }

    /// As in Microsoft's sample DXGIDesktopDuplication (SetDirtyVert): at 90 degrees left = Width - bottom, top = left.
    #[test]
    fn a_quarter_turn_is_clockwise() {
        assert_eq!(upright((0, 0), (1024, 768), Turn::Quarter), (767, 0));
        assert_eq!(upright((1023, 0), (1024, 768), Turn::Quarter), (767, 1023));
        assert_eq!(upright((0, 0), (1024, 768), Turn::ThreeQuarters), (0, 1023));
    }

    #[test]
    fn a_pointer_over_the_edge_is_cut_and_one_beside_the_screen_is_not_drawn() {
        let s = (100, 50);
        assert_eq!(piece((10, 5), (32, 32), s), Some(Piece { from: (0, 0), to: (10, 5), w: 32, h: 32 }));
        assert_eq!(piece((-30, 40), (32, 32), s), Some(Piece { from: (30, 0), to: (0, 40), w: 2, h: 10 }));
        assert_eq!(piece((90, -8), (32, 32), s), Some(Piece { from: (0, 8), to: (90, 0), w: 10, h: 24 }));
        for at in [(-32, 0), (0, -32), (100, 0), (0, 50), (i32::MIN, 0), (i32::MAX, i32::MAX)] {
            assert_eq!(piece(at, (32, 32), s), None, "{at:?}");
        }
    }
}
