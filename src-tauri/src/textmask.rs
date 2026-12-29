use super::*;

const MAX_ZOOM_POINTS: usize = 64;
const ZOOM_SPAN: (f64, f64) = (1.0, 4.0);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct TextMask {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub ax: f64,
    pub ay: f64,
    pub color: String,
    pub opacity: f64,
    pub zoom: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct MaskZoom {
    band: (f64, f64, f64, f64),
    anchor: (f64, f64),
    rgb: (u8, u8, u8),
    opacity: f64,
    zoom: Vec<(f64, f64, bool)>,
}

fn hex_rgb(s: &str) -> Option<(u8, u8, u8)> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 || !h.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let n = u32::from_str_radix(h, 16).ok()?;
    Some(((n >> 16) as u8, (n >> 8) as u8, n as u8))
}

pub(super) fn zoom_plan(m: &TextMask, total: f64) -> Option<MaskZoom> {
    let fin = |v: f64| v.is_finite().then_some(v);
    let (x, y) = (fin(m.x)?.clamp(0.0, 1.0), fin(m.y)?.clamp(0.0, 1.0));
    let (w, h) = (fin(m.w)?.min(1.0 - x), fin(m.h)?.min(1.0 - y));
    if w < 0.002 || h < 0.002 {
        return None;
    }
    let mut zoom: Vec<(f64, f64, bool)> = m
        .zoom
        .iter()
        .take(MAX_ZOOM_POINTS)
        .filter(|p| p[0].is_finite() && p[1].is_finite())
        .map(|p| (p[0].clamp(0.0, total.max(0.0)), p[1].clamp(ZOOM_SPAN.0, ZOOM_SPAN.1), false))
        .collect();
    zoom.sort_by(|a, b| a.0.total_cmp(&b.0));
    if zoom.is_empty() {
        return None;
    }
    Some(MaskZoom {
        band: (x, y, w, h),
        anchor: (fin(m.ax).unwrap_or(0.5).clamp(0.0, 1.0), fin(m.ay).unwrap_or(0.5).clamp(0.0, 1.0)),
        rgb: hex_rgb(&m.color).unwrap_or((0, 0, 0)),
        opacity: fin(m.opacity).unwrap_or(1.0).clamp(0.05, 1.0),
        zoom,
    })
}

fn even_px(v: f64, side: u32) -> u32 {
    (((v * side as f64 / 2.0).round() as i64) * 2).clamp(0, side as i64) as u32
}

/// The band is white where the colour goes. zoompan stamps its frames from 0 whatever their input
/// times were, so `setpts` puts the zoomed band back at the overlay's start.
pub(super) fn zoom_chain(z: &MaskZoom, input: usize, cur: &str, j: usize, (pw, ph): (u32, u32), (a, b): (f64, f64), rate: u32) -> String {
    let bx = even_px(z.band.0, pw).min(pw.saturating_sub(2));
    let by = even_px(z.band.1, ph).min(ph.saturating_sub(2));
    let bw = even_px(z.band.2, pw).clamp(2, pw - bx);
    let bh = even_px(z.band.3, ph).clamp(2, ph - by);
    let scale = track_expr_in(&z.zoom, "it");
    let (ax, ay) = (ex_num(z.anchor.0), ex_num(z.anchor.1));
    let on = format!("enable='between(t,{a:.4},{b:.4})'");
    let held = fx::held((a, b), rate);
    let end = b + 0.2;
    let band = format!(
        "[{input}:v]format=gray,{held}zoompan=z='{scale}':x='{ax}*iw-{ax}*iw/zoom':y='{ay}*ih-{ay}*ih/zoom':d=1:s={bw}x{bh}:fps={rate},setpts=N/({rate}*TB)+{a:.4}/TB[mz{j}]"
    );
    let (r, g, bl) = z.rgb;
    let fade = if z.opacity >= 0.999 { String::new() } else { format!(",lutyuv=a='val*{}'", ex_num(z.opacity)) };
    format!(
        "{band};color=c=0x{r:02x}{g:02x}{bl:02x}:s={bw}x{bh}:r={rate}:d={end:.4}[mc{j}];[mc{j}][mz{j}]alphamerge{fade}[ml{j}];[{cur}][ml{j}]overlay={bx}:{by}:eof_action=pass:{on}[vo{j}]"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mask(w: f64, zoom: Vec<[f64; 2]>) -> TextMask {
        TextMask { x: 0.25, y: 0.25, w, h: w, ax: 0.5, ay: 0.5, color: "#ff8000".into(), opacity: 1.0, zoom }
    }

    #[test]
    fn zoom_is_one_overlay_of_a_colour_shaped_by_the_band() {
        let z = zoom_plan(&mask(0.5, vec![[1.0, 1.0], [3.0, 1.3]]), 10.0).unwrap();
        let c = zoom_chain(&z, 2, "vb", 0, (1920, 1080), (1.0, 3.0), 60);
        assert!(c.starts_with("[2:v]format=gray,loop=loop=-1:size=1,"));
        assert!(c.contains("zoompan=z='1+0.3*clip((it-1)/2,0,1)'"));
        assert!(c.contains(":d=1:s=960x540:fps=60,setpts=N/(60*TB)+1.0000/TB[mz0]"));
        assert!(c.contains("color=c=0xff8000:s=960x540:r=60:d=3.2000[mc0];[mc0][mz0]alphamerge[ml0]"));
        assert!(c.ends_with("[vb][ml0]overlay=480:270:eof_action=pass:enable='between(t,1.0000,3.0000)'[vo0]"));
        assert_eq!(c.matches("overlay=").count(), 1);
    }

    #[test]
    fn see_through_colour_scales_the_band_alpha() {
        let mut m = mask(0.5, vec![[0.0, 1.0], [2.0, 1.3]]);
        m.opacity = 0.5;
        let c = zoom_chain(&zoom_plan(&m, 10.0).unwrap(), 1, "vb", 0, (1920, 1080), (0.0, 2.0), 60);
        assert!(c.contains("alphamerge,lutyuv=a='val*0.5'[ml0]"));
    }

    #[test]
    fn bad_plans_are_dropped_and_zoom_is_clamped() {
        assert!(zoom_plan(&mask(0.0, vec![[0.0, 1.0]]), 10.0).is_none());
        assert!(zoom_plan(&mask(0.5, vec![]), 10.0).is_none());
        let z = zoom_plan(&mask(0.5, vec![[5.0, 9.0], [-1.0, 0.2]]), 4.0).unwrap();
        assert_eq!(z.zoom, vec![(0.0, 1.0, false), (4.0, 4.0, false)]);
    }
}
