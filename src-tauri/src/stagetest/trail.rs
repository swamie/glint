//! Reads what was filmed: which picture shows in the hole, how large it is drawn, and how far it trails the page.

pub type Colour = [u8; 3];

/// A picture's number as a colour: 16 clear steps in each channel, none near the page's or the window's own.
pub fn colour_of(number: u32) -> Colour {
    [8, 4, 0].map(|shift| 60 + 12 * (number >> shift & 15) as u8)
}

pub fn number_of(c: Colour) -> Option<u32> {
    c.iter().try_fold(0, |n, &v| {
        let v = v as i32 - 60;
        let step = (v + 6).div_euclid(12);
        ((0..16).contains(&step) && (v - step * 12).abs() <= 4).then_some(n << 4 | step as u32)
    })
}

/// The ruler: red rises and green falls from left to right, blue rises from top to bottom, all evenly.
pub fn ruler(x: u32, y: u32, (w, h): (u32, u32)) -> Colour {
    let part = |i: u32, all: u32| (200.0 * (i as f64 + 0.5) / all as f64).round() as u8;
    [30 + part(x, w), 230 - part(x, w), 30 + part(y, h)]
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sight {
    pub hole: f64,
    pub picture: f64,
}

/// One line across the hole, which begins at `from`. The page beside it is of one colour.
pub fn sight(line: &[Colour], from: usize) -> Option<Sight> {
    let page = *line.get(from / 2)?;
    let like_page = |c: &Colour| c.iter().zip(page).all(|(a, b)| a.abs_diff(b) <= 10);
    let hole = line.get(from..)?.iter().position(like_page)?;
    // The ruler has light in it everywhere; where no picture is, it is black.
    let drawn: Vec<(f64, f64)> = line[from..from + hole].iter().enumerate().skip(2).take_while(|(_, c)| c.iter().any(|v| *v >= 100)).map(|(i, c)| (i as f64 + 0.5, c[0] as f64)).collect();
    let drawn = &drawn[..drawn.len().saturating_sub(2)];
    if drawn.len() < 50 {
        return Some(Sight { hole: hole as f64, picture: 0.0 });
    }
    let n = drawn.len() as f64;
    let (mx, my) = (drawn.iter().map(|p| p.0).sum::<f64>() / n, drawn.iter().map(|p| p.1).sum::<f64>() / n);
    let slope = drawn.iter().map(|p| (p.0 - mx) * (p.1 - my)).sum::<f64>() / drawn.iter().map(|p| (p.0 - mx).powi(2)).sum::<f64>();
    Some(Sight { hole: hole as f64, picture: if slope > 0.0 { 200.0 / slope } else { 0.0 } })
}

/// Whether a picture has the size of a hole. The ruler has 200 steps, so what is read from a part of it is less exact.
fn same(picture: f64, hole: f64, seen: f64) -> bool {
    (picture - hole).abs() <= 3.0 + (picture - seen).max(0.0) * 0.02
}

#[derive(Debug, Default)]
pub struct Trail {
    pub frames: usize,
    pub right: usize,
    /// The hole was open and nothing was in it.
    pub empty: usize,
    pub late_frames: [usize; 3],
    pub late_ms: [f64; 3],
    pub gap_px_p95: f64,
    /// The picture was there before the page was.
    pub ahead: usize,
    /// Filmed longer than 100 ms after the page's last change, and still of another size.
    pub old_after_100ms: usize,
    /// The frames in which the two differ.
    pub wrong: Vec<String>,
}

/// `seen`: every filmed picture with its time in microseconds. A picture of the size the hole had some frames before is late by
/// the time since the hole left that size. One of a size that comes only later runs ahead, by the time until then. One of a size
/// the hole never has is late since the last frame in which all was right.
pub fn trail(seen: &[(i64, Sight)]) -> Trail {
    let mut late = vec![];
    let (mut ahead, mut old, mut wrong) = (0, 0, vec![]);
    let (mut hole_since, mut right_until) = (0, 0);
    for (i, (at, s)) in seen.iter().enumerate() {
        if i > 0 && (s.hole - seen[i - 1].1.hole).abs() > 1.0 {
            hole_since = i;
        }
        if same(s.picture, s.hole, s.hole) {
            late.push((0, 0.0));
            right_until = i;
            continue;
        }
        let since = at - seen[hole_since].0;
        let before = (0..i).rev().find(|j| same(s.picture, seen[*j].1.hole, s.hole)).map(|j| (i - j, at - seen[j + 1].0, "late"));
        let after = (i + 1..seen.len()).find(|j| same(s.picture, seen[*j].1.hole, s.hole)).map(|j| (j - i, seen[j].0 - at, "ahead"));
        let (frames, us, how) = before.into_iter().chain(after).min().unwrap_or((i - right_until, at - seen[right_until].0, "of no known size"));
        ahead += (how == "ahead") as usize;
        old += (how != "ahead" && since > 100_000) as usize;
        late.push((frames, us as f64 / 1000.0));
        wrong.push(format!("at {:.0} ms, {:.0} ms after the hole's change: hole {:.0}, picture {:.0}, {how} by {frames} frames, {:.1} ms", (at - seen[0].0) as f64 / 1000.0, since as f64 / 1000.0, s.hole, s.picture, us as f64 / 1000.0));
    }
    let of = |mut v: Vec<f64>| {
        v.sort_by(f64::total_cmp);
        [50, 95, 100].map(|p| v.get((v.len() * p).div_ceil(100).max(1) - 1).copied().unwrap_or(0.0))
    };
    Trail {
        frames: seen.len(),
        right: late.iter().filter(|l| l.0 == 0).count(),
        late_frames: of(late.iter().map(|l| l.0 as f64).collect()).map(|v| v as usize),
        late_ms: of(late.iter().map(|l| l.1).collect()),
        gap_px_p95: of(seen.iter().map(|(_, s)| (s.hole - s.picture).abs()).collect())[1],
        empty: seen.iter().filter(|(_, s)| s.hole > 0.0 && s.picture == 0.0).count(),
        ahead,
        old_after_100ms: old,
        wrong,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_survives_as_a_colour() {
        for n in [0, 1, 15, 16, 4095] {
            assert_eq!(number_of(colour_of(n).map(|v| v + 3)), Some(n));
        }
        assert_eq!((number_of([7, 10, 16]), number_of([0; 3]), number_of([32; 3])), (None, None, None));
    }

    fn line(hole: usize, picture: usize) -> Vec<Colour> {
        let inside = (0..hole).map(|x| if x < picture { ruler(x as u32, 40, (picture as u32, 100)) } else { [0; 3] });
        [[33, 32, 31]; 40].into_iter().chain(inside).chain([[32; 3]; 40]).collect()
    }

    #[test]
    fn the_sizes_are_read_from_one_line() {
        for (hole, picture) in [(700, 700), (700, 650), (700, 760), (300, 1200), (1200, 300)] {
            let s = sight(&line(hole, picture), 40).unwrap();
            assert_eq!(s.hole, hole as f64);
            assert!((s.picture - picture as f64).abs() < 2.0, "{picture} was read as {}", s.picture);
        }
        assert_eq!(sight(&line(700, 0), 40), Some(Sight { hole: 700.0, picture: 0.0 }));
        assert_eq!(sight(&[[32; 3]; 30], 40), None);
    }

    /// What the first run on a PC reported as 464 frames late: the picture was there one frame before the page, and its size,
    /// read from the small part of it in the hole, was a few pixels off.
    #[test]
    fn a_picture_that_is_there_before_the_page_is_no_old_one() {
        let mut film = vec![];
        for jump in 0..10i64 {
            let (before, after) = if jump % 2 == 0 { (620, 1420) } else { (1420, 620) };
            for i in 0..12 {
                let (hole, picture) = if i == 0 { (before, after) } else { (after, after) };
                film.push((jump * 180_000 + i * 15_000, sight(&line(hole, picture), 40).unwrap()));
            }
        }
        let t = trail(&film);
        assert_eq!((t.right, t.old_after_100ms, t.ahead, t.late_frames[2]), (110, 0, 10, 1), "{t:?}");
    }

    #[test]
    fn a_picture_that_trails_is_measured() {
        let hole = |i: i64| 500.0 + 10.0 * i.clamp(0, 50) as f64;
        let film = |back: i64| (0..100).map(|i| (i * 10_000, Sight { hole: hole(i), picture: hole(i - back) })).collect::<Vec<_>>();
        let t = trail(&film(0));
        assert_eq!((t.right, t.late_frames, t.old_after_100ms), (100, [0; 3], 0));
        let t = trail(&film(2));
        assert_eq!((t.late_frames[1], t.gap_px_p95, t.old_after_100ms), (2, 20.0, 0));
        assert_eq!(t.late_ms[1], 10.0);
        assert_eq!(trail(&film(20)).old_after_100ms, 9);
        let mut gap = film(0);
        (gap[70].1.picture, gap[71].1.picture) = (0.0, 0.0);
        let t = trail(&gap);
        assert_eq!((t.empty, t.late_frames[2], t.late_ms[2]), (2, 2, 20.0));
        assert_eq!(trail(&film(-1)).late_frames[1], 1);
    }
}
