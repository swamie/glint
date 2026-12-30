//! What the picture has to look like, worked out on the processor by another way than the shaders', and how far a drawn one is
//! from it. For the tests and for the self-test on a PC.
use super::super::{Stage, Turn};
use super::place::upright;

#[derive(Clone, PartialEq)]
pub struct Image {
    pub w: u32,
    pub h: u32,
    /// Blue, green, red and one more, from the top left corner.
    pub bytes: Vec<u8>,
}

impl Image {
    pub fn new(w: u32, h: u32, colour: impl Fn(u32, u32) -> [u8; 3]) -> Image {
        let bytes = (0..h).flat_map(|y| (0..w).map(move |x| (x, y))).flat_map(|(x, y)| { let [r, g, b] = colour(x, y); [b, g, r, 255] }).collect();
        Image { w, h, bytes }
    }

    pub fn at(&self, x: u32, y: u32) -> [u8; 3] {
        let i = (y * self.w + x) as usize * 4;
        [self.bytes[i + 2], self.bytes[i + 1], self.bytes[i]]
    }

    pub fn part(&self, x: u32, y: u32, w: u32, h: u32) -> Image {
        Image::new(w, h, |a, b| self.at(x + a, y + b))
    }
}

/// The part of every source pixel in one target pixel, along one axis.
fn shares(first: f64, step: f64, out: u32, flip: bool, low: i32, high: i32) -> Vec<Vec<(u32, f64)>> {
    let wide = step.max(1.0);
    let one = |i: u32| {
        let i = if flip { out - 1 - i } else { i };
        let middle = first + (i as f64 + 0.5) * step;
        let (from, to) = (middle - wide / 2.0, middle + wide / 2.0);
        ((from + 1e-9).floor() as i32..(to - 1e-9).ceil() as i32).map(|s| (s.clamp(low, high) as u32, (to.min(s as f64 + 1.0) - from.max(s as f64)) / wide)).collect()
    };
    (0..out).map(one).collect()
}

/// The stage's picture before it is turned and without its blurs.
pub fn ideal(screen: &Image, turned: Turn, s: &Stage) -> Image {
    let (sw, sh) = upright(screen.w, screen.h, turned);
    let cut = |part: f32, all: u32| (part as f64 * all as f64).round();
    let (l, t) = (cut(s.crop[0], sw), cut(s.crop[1], sh));
    let (r, b) = (sw as f64 - cut(s.crop[2], sw), sh as f64 - cut(s.crop[3], sh));
    let across = shares(l, (r - l) / s.quad.w as f64, s.quad.w, s.flip[0], l as i32, r as i32 - 1);
    let down = shares(t, (b - t) / s.quad.h as f64, s.quad.h, s.flip[1], t as i32, b as i32 - 1);
    let seen = |x: u32, y: u32| match turned {
        Turn::None => screen.at(x, y),
        Turn::Quarter => screen.at(y, screen.h - 1 - x),
        Turn::Half => screen.at(screen.w - 1 - x, screen.h - 1 - y),
        Turn::ThreeQuarters => screen.at(screen.w - 1 - y, x),
    };
    Image::new(s.quad.w, s.quad.h, |x, y| {
        let mut sum = [0f64; 3];
        for (sy, wy) in &down[y as usize] {
            for (sx, wx) in &across[x as usize] {
                let c = seen(*sx, *sy);
                (0..3).for_each(|i| sum[i] += c[i] as f64 / 255.0 * wx * wy);
            }
        }
        s.colour.map(|m| ((0..3).map(|i| m[i] as f64 * sum[i]).sum::<f64>() + m[3] as f64 + m[4] as f64).clamp(0.0, 1.0) * 255.0).map(|v| v.round() as u8)
    })
}

#[derive(Clone, Copy, Debug)]
pub struct Score {
    pub psnr: f64,
    /// The strength of the edges in brightness and in colour, 100 for as strong as they should be.
    pub bright: f64,
    pub colour: f64,
    pub most: u8,
}

pub fn score(got: &Image, want: &Image) -> Score {
    let pairs = || got.bytes.chunks_exact(4).zip(want.bytes.chunks_exact(4));
    let far = |a: &[u8], b: &[u8]| (0..3).map(|i| a[i].abs_diff(b[i])).max().unwrap_or(0);
    let wrong: f64 = pairs().map(|(a, b)| (0..3).map(|i| (a[i] as f64 - b[i] as f64).powi(2)).sum::<f64>()).sum::<f64>() / (got.w as f64 * got.h as f64 * 3.0);
    let edges = |m: &Image, of: fn(&[u8]) -> f64| -> f64 { m.bytes.windows(8).step_by(4).map(|p| (of(p) - of(&p[4..])).abs()).sum() };
    let bright = |p: &[u8]| p[2] as f64 * 0.2126 + p[1] as f64 * 0.7152 + p[0] as f64 * 0.0722;
    let colour = |p: &[u8]| p[2] as f64 - p[0] as f64;
    Score {
        psnr: if wrong == 0.0 { 99.0 } else { (10.0 * (255.0f64.powi(2) / wrong).log10()).min(99.0) },
        bright: 100.0 * edges(got, bright) / edges(want, bright).max(1.0),
        colour: 100.0 * edges(got, colour) / edges(want, colour).max(1.0),
        most: pairs().map(|(a, b)| far(a, b)).max().unwrap_or(0),
    }
}
