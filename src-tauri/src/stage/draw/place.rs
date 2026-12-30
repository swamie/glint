//! Which steps draw a scene, as numbers for the shaders in stage.hlsl. Nothing here needs a graphics card.
use super::super::{Blur, Quad, Stage, Turn};

/// The textures by what they are for. `Out` is the picture below the page, `Screen` the copy of the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Sheet {
    Out,
    Screen,
    /// A picture before it is turned.
    Flat,
    /// What lies below a blur, and two sheets to blur it in.
    Under,
    SoftA,
    SoftB,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ink {
    /// The filter that is as wide as the shrink factor, then the colours.
    Pick,
    /// One axis of a Gaussian blur.
    Soft,
    /// Any straight map of one plane onto another, smooth between the pixels. Beyond the edge is `GROUND`.
    Laid,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Area {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// The constants of stage.hlsl, in its order and with its padding.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Numbers {
    /// `Pick`: the target's pixel where the picture begins. `Laid`: the target's point that lies on `start`.
    pub origin: [f32; 2],
    pub start: [f32; 2],
    /// Source pixels for one pixel. Below 0: mirrored.
    pub step: [f32; 2],
    /// `Soft` works along one axis. 0: across, 1: down.
    pub along: i32,
    pub sigma: f32,
    /// The first and the last source pixel that may be read, both included.
    pub within: [i32; 4],
    /// From a pixel of the upright picture to one of the texture.
    pub turn: [i32; 4],
    pub shift: [i32; 2],
    /// `Laid`: how many source pixels beyond the edge still get the edge's colour.
    pub reach: f32,
    pub spare: f32,
    pub lay: [f32; 4],
    /// Factors for red, green and blue, and what is added. For `Laid` only that: the colour beyond the edge.
    pub colour: [[f32; 4]; 3],
}

/// The window's own colour, for everything without a picture: it shows for a moment where the window has grown and the page
/// has not.
pub const GROUND: [u8; 3] = [7, 10, 16];
const UNTURNED: [i32; 4] = [1, 0, 0, 1];
const PLAIN: [[f32; 4]; 3] = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]];

impl Default for Numbers {
    fn default() -> Numbers {
        Numbers { origin: [0.0; 2], start: [0.0; 2], step: [1.0; 2], along: 0, sigma: 0.0, within: [0; 4], turn: UNTURNED, shift: [0; 2], reach: 0.0, spare: 0.0, lay: [1.0, 0.0, 0.0, 1.0], colour: PLAIN }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    /// This part of `Out` into the corner of `Under`.
    Copy(Area),
    Draw { ink: Ink, from: Sheet, onto: Sheet, area: Area, n: Numbers },
}

/// Turned pictures are drawn upright first, no larger than this.
const FLAT_MOST: f32 = 4096.0;
/// The page smooths the edge of a turned hole: so far the picture goes on below it.
const EDGE: f32 = 1.5;
/// The narrowest blur worth its many reads. A wider one is drawn on a smaller sheet.
const NARROW: f32 = 3.0;

/// The size of the screen as it is seen. `w` and `h` are those of the texture.
pub fn upright(w: u32, h: u32, turned: Turn) -> (u32, u32) {
    if matches!(turned, Turn::None | Turn::Half) { (w, h) } else { (h, w) }
}

/// The screen lies in its texture as the monitor's panel has it; `turned` clockwise it stands upright.
fn lying(w: u32, h: u32, turned: Turn) -> ([i32; 4], [i32; 2]) {
    let (right, bottom) = (w as i32 - 1, h as i32 - 1);
    match turned {
        Turn::None => (UNTURNED, [0, 0]),
        Turn::Quarter => ([0, 1, -1, 0], [0, bottom]),
        Turn::Half => ([-1, 0, 0, -1], [right, bottom]),
        Turn::ThreeQuarters => ([0, -1, 1, 0], [right, 0]),
    }
}

/// Whole pixels on the screen, so that a picture that is not turned stays sharp.
fn whole(q: &Quad) -> (i32, i32, i32, i32) {
    let (x, y) = (q.x.round() as i32, q.y.round() as i32);
    (x, y, x.saturating_add(q.w as i32), y.saturating_add(q.h as i32))
}

fn is_turned(q: &Quad) -> bool {
    q.turn % 360.0 != 0.0
}

/// The box around the quad, turned as it is.
fn around(q: &Quad) -> (i32, i32, i32, i32) {
    if !is_turned(q) {
        return whole(q);
    }
    let (w, h) = (q.w as f32, q.h as f32);
    let (sin, cos) = q.turn.to_radians().sin_cos();
    let (rx, ry) = ((w * cos.abs() + h * sin.abs()) / 2.0 + EDGE, (w * sin.abs() + h * cos.abs()) / 2.0 + EDGE);
    let (cx, cy) = (q.x + w / 2.0, q.y + h / 2.0);
    ((cx - rx).floor() as i32, (cy - ry).floor() as i32, (cx + rx).ceil() as i32, (cy + ry).ceil() as i32)
}

/// Left, top, right, bottom.
type Edges = (i32, i32, i32, i32);

fn all_of(size: (u32, u32)) -> Edges {
    (0, 0, size.0 as i32, size.1 as i32)
}

/// Where a stage may draw.
fn room(s: &Stage, size: (u32, u32)) -> Edges {
    let (all, own) = (all_of(size), s.clip.as_ref().map_or(all_of(size), around));
    (own.0.max(0), own.1.max(0), own.2.min(all.2), own.3.min(all.3))
}

fn cut((x0, y0, x1, y1): Edges, to: Edges) -> Option<Area> {
    let (x0, y0, x1, y1) = (x0.max(to.0), y0.max(to.1), x1.min(to.2), y1.min(to.3));
    (x0 < x1 && y0 < y1).then(|| Area { x: x0 as u32, y: y0 as u32, w: (x1 - x0) as u32, h: (y1 - y0) as u32 })
}

fn seen(stages: &[Stage]) -> impl Iterator<Item = &Stage> {
    stages.iter().filter(|s| s.seen && s.quad.w > 0 && s.quad.h > 0)
}

/// The part of `size` that a new picture of the screen changes. `None`: nothing.
pub fn touched(stages: &[Stage], size: (u32, u32)) -> Option<Area> {
    let parts = seen(stages).flat_map(|s| std::iter::once(&s.quad).chain(s.blurs.iter().map(|b| &b.quad)).filter_map(move |q| cut(around(q), room(s, size))));
    parts.reduce(|a, b| {
        let (x, y) = (a.x.min(b.x), a.y.min(b.y));
        Area { x, y, w: (a.x + a.w).max(b.x + b.w) - x, h: (a.y + a.h).max(b.y + b.h) - y }
    })
}

/// The size of a sheet that has to hold `need`: not another one for every pixel of a drag.
pub fn fit(have: (u32, u32), need: (u32, u32)) -> (u32, u32) {
    const ROOM: u32 = 128;
    let up = |v: u32| v.div_ceil(ROOM) * ROOM;
    let (w, h) = (up(need.0), up(need.1));
    if have.0 > w + ROOM || have.1 > h + ROOM { (w, h) } else { (have.0.max(w), have.1.max(h)) }
}

fn ground() -> [[f32; 4]; 3] {
    GROUND.map(|v| [0.0, 0.0, 0.0, v as f32 / 255.0])
}

/// All of it in the window's colour: a program for one triangle in place of a clear, which flickers on some PCs with two
/// graphics cards. OBS found that and does the same (libobs/obs-display.c, `use_clear_workaround`).
pub fn empty(size: (u32, u32)) -> Step {
    let n = Numbers { start: [-1e6, -1e6], colour: ground(), ..Default::default() };
    Step::Draw { ink: Ink::Laid, from: Sheet::Screen, onto: Sheet::Out, area: Area { x: 0, y: 0, w: size.0, h: size.1 }, n }
}

/// `size`: of `Out`. `screen`: width and height of the screen's texture, and how it lies in it. `anew`: also what lies around the
/// pictures, which is needed only after a change.
pub fn steps(stages: &[Stage], size: (u32, u32), screen: (u32, u32, Turn), anew: bool) -> Vec<Step> {
    // A blur can reach beyond the picture, and would blur its own work of the time before there.
    let anew = anew || seen(stages).any(|s| !s.blurs.is_empty());
    let mut all: Vec<Step> = anew.then(|| empty(size)).into_iter().collect();
    for s in seen(stages) {
        let room = room(s, size);
        if is_turned(&s.quad) {
            turned(s, room, screen, &mut all);
        } else {
            let (x, y, ..) = whole(&s.quad);
            picture(s, Sheet::Out, (x, y, s.quad.w, s.quad.h), room, screen, &mut all);
        }
        for b in &s.blurs {
            blur(b, room, &mut all);
        }
    }
    all
}

/// What is left of the screen after the crop, in whole pixels: x0, y0, x1, y1. At least one pixel.
fn kept(crop: &[f32; 4], w: u32, h: u32) -> [i32; 4] {
    let one = |before: f32, after: f32, all: u32| {
        let first = ((before.clamp(0.0, 1.0) * all as f32).round() as i32).min(all as i32 - 1);
        let last = all as i32 - (after.clamp(0.0, 1.0) * all as f32).round() as i32;
        (first, last.max(first + 1))
    };
    let ((x0, x1), (y0, y1)) = (one(crop[0], crop[2], w), one(crop[1], crop[3], h));
    [x0, y0, x1, y1]
}

/// In ffmpeg's order: crop, scale, colours, mirror (`filterGraph` in recording.js).
fn picture(s: &Stage, onto: Sheet, (x, y, w, h): (i32, i32, u32, u32), room: Edges, (tw, th, lies): (u32, u32, Turn), all: &mut Vec<Step>) {
    let Some(seen) = cut((x, y, x.saturating_add(w as i32), y.saturating_add(h as i32)), room) else { return };
    let (sw, sh) = upright(tw, th, lies);
    let k = kept(&s.crop, sw, sh);
    let axis = |first: i32, last: i32, out: u32, flip: bool| {
        let step = (last - first) as f32 / out as f32;
        if flip { (last as f32, -step) } else { (first as f32, step) }
    };
    let (sx, dx) = axis(k[0], k[2], w, s.flip[0]);
    let (sy, dy) = axis(k[1], k[3], h, s.flip[1]);
    let (turn, shift) = lying(tw, th, lies);
    let colour = s.colour.map(|c| [c[0], c[1], c[2], c[3] + c[4]]);
    // One pass: a box filter reads as many pixels in two, and what lies between them is more bytes than all the rest.
    let n = Numbers { origin: [x as f32, y as f32], start: [sx, sy], step: [dx, dy], within: [k[0], k[1], k[2] - 1, k[3] - 1], turn, shift, colour, ..Default::default() };
    all.push(Step::Draw { ink: Ink::Pick, from: Sheet::Screen, onto, area: seen, n });
}

fn turned(s: &Stage, room: Edges, screen: (u32, u32, Turn), all: &mut Vec<Step>) {
    let Some(area) = cut(around(&s.quad), room) else { return };
    let (w, h) = (s.quad.w as f32, s.quad.h as f32);
    let k = (FLAT_MOST / w.max(h)).min(1.0);
    let flat = (((w * k) as u32).max(1), ((h * k) as u32).max(1));
    picture(s, Sheet::Flat, (0, 0, flat.0, flat.1), all_of(flat), screen, all);
    let (sin, cos) = s.quad.turn.to_radians().sin_cos();
    let (kx, ky) = (flat.0 as f32 / w, flat.1 as f32 / h);
    let n = Numbers {
        origin: [s.quad.x + w / 2.0, s.quad.y + h / 2.0],
        start: [flat.0 as f32 / 2.0, flat.1 as f32 / 2.0],
        lay: [cos * kx, sin * kx, -sin * ky, cos * ky],
        within: [0, 0, flat.0 as i32 - 1, flat.1 as i32 - 1],
        reach: EDGE,
        colour: ground(),
        ..Default::default()
    };
    all.push(Step::Draw { ink: Ink::Laid, from: Sheet::Flat, onto: Sheet::Out, area, n });
}

/// What is outside of the blurred part does not show in it, as in ffmpeg, which cuts it out before it blurs. A turned part is
/// blurred with the box around it.
fn blur(b: &Blur, room: Edges, all: &mut Vec<Step>) {
    let Some(area) = cut(around(&b.quad), room).filter(|_| b.sigma > 0.1) else { return };
    all.push(Step::Copy(area));
    let less = (b.sigma / NARROW).floor().max(1.0);
    let small = |v: u32| (v as f32 / less).ceil() as u32;
    let (w, h) = (small(area.w), small(area.h));
    let (kx, ky) = (area.w as f32 / w as f32, area.h as f32 / h as f32);
    let corner = |w: u32, h: u32| Area { x: 0, y: 0, w, h };
    let within = |w: u32, h: u32| [0, 0, w as i32 - 1, h as i32 - 1];
    let mut from = Sheet::Under;
    if less > 1.0 {
        let n = Numbers { step: [kx, ky], within: within(area.w, area.h), ..Default::default() };
        all.push(Step::Draw { ink: Ink::Pick, from, onto: Sheet::SoftA, area: corner(w, h), n });
        from = Sheet::SoftA;
    }
    // Shrinking and drawing it large again blur a little by themselves: a twelfth and a sixth of a pixel, squared.
    let sigma = |k: f32| if less > 1.0 { ((b.sigma / k).powi(2) - 0.25).max(0.01).sqrt() } else { b.sigma };
    let soft = Numbers { within: within(w, h), ..Default::default() };
    all.push(Step::Draw { ink: Ink::Soft, from, onto: Sheet::SoftB, area: corner(w, h), n: Numbers { along: 0, sigma: sigma(kx), ..soft } });
    all.push(Step::Draw { ink: Ink::Soft, from: Sheet::SoftB, onto: Sheet::SoftA, area: corner(w, h), n: Numbers { along: 1, sigma: sigma(ky), ..soft } });
    let n = Numbers { origin: [area.x as f32, area.y as f32], lay: [1.0 / kx, 0.0, 0.0, 1.0 / ky], within: within(w, h), reach: 1e6, ..Default::default() };
    all.push(Step::Draw { ink: Ink::Laid, from: Sheet::SoftA, onto: Sheet::Out, area, n });
}

#[cfg(test)]
mod tests {
    use super::super::check::{ideal, score, Image};
    use super::*;
    use std::collections::HashMap;

    type Plane = (u32, u32, Vec<[f32; 3]>);

    /// The shaders of stage.hlsl, on the processor.
    fn drawn(stages: &[Stage], size: (u32, u32), screen: &Image, lies: Turn) -> Image {
        drawn_over(None, stages, size, screen, lies)
    }

    /// `before`: the picture that is drawn over, `None` for all anew.
    fn drawn_over(before: Option<&Image>, stages: &[Stage], size: (u32, u32), screen: &Image, lies: Turn) -> Image {
        let of = |m: &Image| (m.w, m.h, m.bytes.chunks_exact(4).map(|p| [p[2], p[1], p[0]].map(|v| v as f32 / 255.0)).collect());
        let mut sheets: HashMap<Sheet, Plane> = HashMap::from([(Sheet::Screen, of(screen)), (Sheet::Out, before.map_or_else(|| (size.0, size.1, vec![[9.0; 3]; (size.0 * size.1) as usize]), of))]);
        let empty = |a: &Area| (a.w + a.x, a.h + a.y, vec![[9.0f32; 3]; ((a.w + a.x) * (a.h + a.y)) as usize]);
        for step in steps(stages, size, (screen.w, screen.h, lies), before.is_none()) {
            match step {
                Step::Copy(a) => {
                    let out = &sheets[&Sheet::Out];
                    let part = (0..a.h).flat_map(|y| (0..a.w).map(move |x| (x, y))).map(|(x, y)| out.2[((a.y + y) * out.0 + a.x + x) as usize]).collect();
                    sheets.insert(Sheet::Under, (a.w, a.h, part));
                }
                Step::Draw { ink, from, onto, area, n } => {
                    assert!(from != onto);
                    let src = sheets[&from].clone();
                    if onto != Sheet::Out {
                        sheets.insert(onto, empty(&area));
                    }
                    let whole_bytes = matches!(onto, Sheet::Out | Sheet::Flat);
                    let to = sheets.get_mut(&onto).unwrap();
                    for y in area.y..area.y + area.h {
                        for x in area.x..area.x + area.w {
                            let c = ink_of(ink, &src, &n, x as f32 + 0.5, y as f32 + 0.5);
                            to.2[(y * to.0 + x) as usize] = if whole_bytes { c.map(|v| (v.clamp(0.0, 1.0) * 255.0).round() / 255.0) } else { c };
                        }
                    }
                }
            }
        }
        let out = &sheets[&Sheet::Out];
        assert!(out.2.iter().all(|c| c[0] <= 1.0), "a pixel was left out");
        Image::new(size.0, size.1, |x, y| out.2[(y * size.0 + x) as usize].map(|v| (v * 255.0).round() as u8))
    }

    fn ink_of(ink: Ink, src: &Plane, n: &Numbers, ax: f32, ay: f32) -> [f32; 3] {
        let raw = |x: i32, y: i32| {
            assert!(x >= 0 && y >= 0 && x < src.0 as i32 && y < src.1 as i32, "reads {x},{y} of {}x{}", src.0, src.1);
            src.2[(y as u32 * src.0 + x as u32) as usize]
        };
        let pixel = |x: i32, y: i32| {
            let (x, y) = (x.clamp(n.within[0], n.within[2]), y.clamp(n.within[1], n.within[3]));
            raw(x * n.turn[0] + y * n.turn[1] + n.shift[0], x * n.turn[2] + y * n.turn[3] + n.shift[1])
        };
        let mean = |of: Vec<([f32; 3], f32)>| {
            let all: f32 = of.iter().map(|p| p.1).sum();
            [0, 1, 2].map(|i| of.iter().map(|(c, w)| c[i] * w).sum::<f32>() / all)
        };
        match ink {
            Ink::Pick => {
                let m = [n.start[0] + (ax - n.origin[0]) * n.step[0], n.start[1] + (ay - n.origin[1]) * n.step[1]];
                let half = n.step.map(|s| s.abs().max(1.0) / 2.0);
                let parts = |a: usize| {
                    let (from, to) = (m[a] - half[a], m[a] + half[a]);
                    let (mut all, mut i) = (vec![], from.floor());
                    while i < to {
                        all.push((i as i32, to.min(i + 1.0) - from.max(i)));
                        i += 1.0;
                    }
                    all
                };
                let across = parts(0);
                let c = mean(parts(1).iter().flat_map(|(y, py)| across.iter().map(move |(x, px)| (*x, *y, px * py))).map(|(x, y, p)| (pixel(x, y), p)).collect());
                n.colour.map(|k| k[0] * c[0] + k[1] * c[1] + k[2] * c[2] + k[3])
            }
            Ink::Soft => {
                let (x, y) = (ax as i32, ay as i32);
                let r = (n.sigma * 3.0).ceil() as i32;
                mean((-r..=r).map(|i| (if n.along == 1 { pixel(x, y + i) } else { pixel(x + i, y) }, (-0.5 * (i * i) as f32 / n.sigma.powi(2)).exp())).collect())
            }
            Ink::Laid => {
                let d = [ax - n.origin[0], ay - n.origin[1]];
                let p = [d[0] * n.lay[0] + d[1] * n.lay[1] + n.start[0], d[0] * n.lay[2] + d[1] * n.lay[3] + n.start[1]];
                let (low, high) = ([n.within[0] as f32, n.within[1] as f32], [n.within[2] as f32 + 1.0, n.within[3] as f32 + 1.0]);
                let beyond = (0..2).map(|i| (low[i] - p[i]).max(p[i] - high[i])).fold(f32::MIN, f32::max);
                if beyond > n.reach {
                    return n.colour.map(|c| c[3]);
                }
                let q = [0, 1].map(|i| p[i].clamp(low[i] + 0.5, high[i] - 0.5) - 0.5);
                let (x, y) = (q[0].floor(), q[1].floor());
                let (fx, fy) = (q[0] - x, q[1] - y);
                let at = |dx: i32, dy: i32| raw((x as i32 + dx).min(n.within[2]), (y as i32 + dy).min(n.within[3]));
                mean(vec![(at(0, 0), (1.0 - fx) * (1.0 - fy)), (at(1, 0), fx * (1.0 - fy)), (at(0, 1), (1.0 - fx) * fy), (at(1, 1), fx * fy)])
            }
        }
    }

    fn noise(w: u32, h: u32) -> Image {
        Image::new(w, h, |x, y| { let v = (x * 7919 + y * 104_729).wrapping_mul(2_654_435_761); [(v >> 24) as u8, (v >> 14) as u8, (v >> 5) as u8] })
    }

    fn stage(x: f32, y: f32, w: u32, h: u32) -> Stage {
        let one = |i: usize| std::array::from_fn(|k| (k == i) as u32 as f32);
        Stage { quad: Quad { x, y, w, h, turn: 0.0 }, clip: None, crop: [0.0; 4], flip: [false; 2], colour: [one(0), one(1), one(2)], blurs: vec![], seen: true }
    }

    #[test]
    fn one_to_one_is_the_screen_itself() {
        let screen = noise(64, 36);
        let out = drawn(&[stage(10.4, 5.0, 64, 36)], (128, 128), &screen, Turn::None);
        assert!(out.part(10, 5, 64, 36) == screen);
        assert_eq!((out.at(9, 5), out.at(74, 20), out.at(20, 41)), ([7, 10, 16], [7, 10, 16], [7, 10, 16]));
        let mirrored = drawn(&[Stage { flip: [true, false], ..stage(0.0, 0.0, 64, 36) }], (64, 36), &screen, Turn::None);
        assert!(mirrored == Image::new(64, 36, |x, y| screen.at(63 - x, y)));
    }

    #[test]
    fn every_size_crop_mirror_colour_and_monitor_is_as_it_should_be() {
        let screen = noise(96, 54);
        let hot = [[1.2, 0.1, 0.0, -0.1, 0.0], [0.0, 0.8, 0.0, 0.0, 0.1], [0.3, 0.3, 0.4, 0.05, -0.05]];
        for lies in [Turn::None, Turn::Quarter, Turn::Half, Turn::ThreeQuarters] {
            for (w, h) in [(60, 34), (54, 96), (17, 90), (130, 73)] {
                for crop in [[0.0; 4], [0.25, 0.1, 0.05, 0.4]] {
                    for flip in [[false, false], [true, true]] {
                        let s = Stage { crop, flip, colour: hot, ..stage(3.0, 2.0, w, h) };
                        let want = ideal(&screen, lies, &s);
                        let got = drawn(&[s], (133, 98), &screen, lies).part(3, 2, w, h);
                        let q = score(&got, &want);
                        assert!(q.most <= 1, "{lies:?} {w}x{h} {crop:?} {flip:?}: {q:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn a_picture_partly_outside_shows_the_same_part() {
        let screen = noise(96, 54);
        let (large, small) = (stage(-70.0, -31.0, 210, 118), stage(0.0, 0.0, 210, 118));
        let whole = drawn(&[small], (210, 118), &screen, Turn::None);
        let part = drawn(&[large], (100, 60), &screen, Turn::None);
        assert!(score(&part, &whole.part(70, 31, 100, 60)).most <= 1);
    }

    #[test]
    fn a_quarter_turn_puts_the_top_to_the_right() {
        let screen = Image::new(40, 20, |_, y| if y < 10 { [255, 0, 0] } else { [0, 0, 255] });
        let mut s = stage(20.0, 30.0, 40, 20);
        s.quad.turn = 90.0;
        let out = drawn(&[s], (80, 80), &screen, Turn::None);
        assert_eq!((out.at(47, 40), out.at(32, 40), out.at(40, 15), out.at(22, 40)), ([255, 0, 0], [0, 0, 255], GROUND, GROUND));
    }

    #[test]
    fn a_picture_larger_than_its_stage_stays_off_the_other_one() {
        let (screen, size) = (noise(64, 36), (100, 40));
        let own = |x: f32| Some(Quad { x, y: 2.0, w: 48, h: 36, turn: 0.0 });
        let left = Stage { clip: own(1.0), ..stage(1.0, 2.0, 48, 27) };
        let alone = drawn(std::slice::from_ref(&left), size, &screen, Turn::None);
        for turn in [0.0, 30.0] {
            let quad = Quad { x: 10.0, y: -20.0, w: 128, h: 72, turn };
            let right = Stage { quad, clip: own(51.0), blurs: vec![Blur { quad, sigma: 3.0 }], ..stage(0.0, 0.0, 1, 1) };
            assert!(drawn(&[left.clone(), Stage { clip: None, ..right.clone() }], size, &screen, Turn::None).part(1, 2, 48, 36) != alone.part(1, 2, 48, 36));
            let both = drawn(&[left.clone(), right.clone()], size, &screen, Turn::None);
            assert!(both.part(0, 0, 51, 40) == alone.part(0, 0, 51, 40), "{turn}");
            assert!(both.part(52, 3, 40, 30) != alone.part(52, 3, 40, 30), "{turn}: the other one is there");
            assert_eq!(touched(&[right], size), Some(Area { x: 51, y: 2, w: 48, h: 36 }));
        }
    }

    #[test]
    fn a_blur_keeps_the_mean_and_stays_in_its_box() {
        let screen = Image::new(200, 100, |x, _| if x < 100 { [200, 0, 0] } else { [0, 200, 0] });
        for sigma in [2.0, 7.0, 24.0] {
            let blurs = vec![Blur { quad: Quad { x: 40.0, y: 10.0, w: 120, h: 80, turn: 0.0 }, sigma }];
            let out = drawn(&[Stage { blurs, ..stage(0.0, 0.0, 200, 100) }], (200, 100), &screen, Turn::None);
            assert_eq!((out.at(39, 50), out.at(99, 9), out.at(99, 90), out.at(161, 50)), ([200, 0, 0], [200, 0, 0], [200, 0, 0], [0, 200, 0]));
            for at in [100 - sigma as u32, 99, 100, 100 + sigma as u32] {
                let away = (100.0 - at as f64 - 0.5) / sigma as f64;
                let want = 100.0 * (1.0 + erf(away.abs() / 2f64.sqrt()) * away.signum());
                let got = out.at(at, 50);
                assert!((got[0] as f64 - want).abs() < 6.0 && (got[1] as f64 + want - 200.0).abs() < 6.0, "sigma {sigma} at {at}: {got:?} for {want:.0}");
            }
        }
    }

    #[test]
    fn a_blur_over_a_turned_picture_covers_all_of_it() {
        let screen = noise(96, 54);
        let quad = Quad { x: 20.0, y: 30.0, w: 96, h: 54, turn: 90.0 };
        let mut s = Stage { quad, blurs: vec![Blur { quad, sigma: 6.0 }], ..stage(0.0, 0.0, 96, 54) };
        let rough = |m: &Image| (45..90).flat_map(|x| (12..100).map(move |y| (x, y))).map(|(x, y)| m.at(x, y)[0].abs_diff(m.at(x, y + 1)[0]) as u32).max();
        assert!(rough(&drawn(&[s.clone()], (128, 128), &screen, Turn::None)) < Some(12));
        s.blurs.clear();
        assert!(rough(&drawn(&[s], (128, 128), &screen, Turn::None)) > Some(100));
    }

    fn erf(x: f64) -> f64 {
        let t = 1.0 / (1.0 + 0.3275911 * x);
        1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * (-x * x).exp()
    }

    #[test]
    fn what_the_page_does_not_show_is_not_drawn() {
        let screen = noise(32, 32);
        let hidden = Stage { seen: false, ..stage(0.0, 0.0, 32, 32) };
        assert_eq!(steps(&[hidden.clone(), stage(0.0, 0.0, 0, 9), stage(500.0, 0.0, 32, 32)], (64, 64), (32, 32, Turn::None), true).len(), 1);
        assert_eq!(touched(&[hidden], (900, 900)), None);
        assert!(drawn(&[], (8, 8), &screen, Turn::None) == Image::new(8, 8, |_, _| GROUND));
    }

    #[test]
    fn a_new_picture_changes_only_what_it_says_it_touches() {
        let turned = Stage { quad: Quad { x: 60.0, y: 40.0, w: 50, h: 28, turn: 30.0 }, ..stage(0.0, 0.0, 1, 1) };
        let blurred = Stage { blurs: vec![Blur { quad: Quad { x: 30.0, y: 20.0, w: 30, h: 60, turn: 0.0 }, sigma: 5.0 }], ..stage(20.0, 30.0, 40, 22) };
        for stages in [vec![stage(20.3, 30.0, 40, 22)], vec![stage(-9.0, 80.0, 40, 90), turned], vec![blurred]] {
            let old = drawn(&stages, (128, 96), &noise(64, 36), Turn::None);
            let now = drawn_over(Some(&old), &stages, (128, 96), &noise(65, 37), Turn::None);
            assert!(now == drawn(&stages, (128, 96), &noise(65, 37), Turn::None), "drawn over the one before it is another picture");
            let a = touched(&stages, (128, 96)).unwrap();
            let beside = |x: u32, y: u32| x < a.x || y < a.y || x >= a.x + a.w || y >= a.y + a.h;
            assert!((0..96).flat_map(|y| (0..128).map(move |x| (x, y))).filter(|(x, y)| beside(*x, *y)).all(|(x, y)| now.at(x, y) == GROUND));
        }
    }

    #[test]
    fn a_sheet_is_made_anew_only_now_and_then() {
        let mut have = (0, 0);
        let sizes: Vec<_> = (0..200).map(|n| { have = fit(have, (1000 + n * 4, 600)); have }).collect();
        assert_eq!(sizes.windows(2).filter(|w| w[0] != w[1]).count(), 7);
        assert_eq!((fit(have, (900, 600)), fit((1152, 640), (1000, 600))), ((1024, 640), (1152, 640)));
    }

    #[test]
    fn the_numbers_have_the_shaders_layout() {
        assert_eq!(std::mem::size_of::<Numbers>(), 9 * 16);
        assert_eq!(std::mem::offset_of!(Numbers, within), 32);
        assert_eq!(std::mem::offset_of!(Numbers, lay), 80);
        assert_eq!(std::mem::offset_of!(Numbers, colour), 96);
    }
}
