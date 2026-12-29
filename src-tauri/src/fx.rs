use super::*;

const MAX_FX: usize = 400;
const MAX_FADES: usize = 400;
const GAMMA_SPAN: (f64, f64) = (0.25, 4.0);
const TEMP_GAIN: [(&str, f64); 3] = [("rr", 0.2), ("gg", 0.02), ("bb", -0.2)];
const TEMP_MIXER: &str = "colorchannelmixer@fxt";
/// The filters between two of these must see one frame size throughout: ffmpeg 9.1 ends the export when it changes.
const CONVERT: &str = "scale=flags=bicubic";

fn levels(p: &AdjPoint) -> bool {
    p.b.abs() >= 0.0005 || (p.k - 1.0).abs() >= 0.0005 || (p.s - 1.0).abs() >= 0.0005
}

fn bends(p: &AdjPoint) -> bool {
    (p.g - 1.0).abs() >= 0.0005
}

fn warms(p: &AdjPoint) -> bool {
    p.w.abs() >= 0.0005
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Shake {
    pub from: f64,
    pub to: f64,
    pub amp: f64,
    pub freq: f64,
    pub decay: f64,
    pub attack: f64,
    pub ax: f64,
    pub ay: f64,
    pub rot: f64,
    pub zoom: f64,
    pub rough: f64,
    pub zs: f64,
    pub blur: f64,
    pub ph: Vec<f64>,
}

impl Default for Shake {
    fn default() -> Self {
        Shake { from: 0.0, to: 0.0, amp: 0.0, freq: 14.0, decay: 0.0, attack: 0.0, ax: 1.0, ay: 1.0, rot: 0.0, zoom: 0.0, rough: 0.0, zs: 0.0, blur: 0.0, ph: Vec::new() }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct AdjPoint {
    pub t: f64,
    pub b: f64,
    pub k: f64,
    pub s: f64,
    pub g: f64,
    pub w: f64,
    pub e: bool,
}

impl Default for AdjPoint {
    fn default() -> Self {
        AdjPoint { t: 0.0, b: 0.0, k: 1.0, s: 1.0, g: 1.0, w: 0.0, e: false }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct Adjust {
    pub from: f64,
    pub to: f64,
    pub track: Vec<AdjPoint>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(default)]
pub struct ClipFade {
    pub from: f64,
    pub to: f64,
    pub fade_in: f64,
    pub fade_out: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct FxPlan {
    shakes: Vec<Shake>,
    adjusts: Vec<(f64, f64, Vec<AdjPoint>)>,
    fades: Vec<(f64, f64, f64, f64)>,
    total: f64,
}

fn cover(s: &Shake) -> f64 {
    s.zoom + 2.0 * s.amp * s.ax.max(s.ay) + 0.042 * s.rot
}

pub(super) fn plan(opts: &ExportOpts, total: f64) -> Option<FxPlan> {
    let f = |v: f64, d: f64, lo: f64, hi: f64| if v.is_finite() { v.clamp(lo, hi) } else { d };
    let span = |a: f64, b: f64| {
        let a = f(a, 0.0, 0.0, total.max(0.0));
        let b = f(b, 0.0, 0.0, total.max(0.0));
        (b - a > 0.001).then_some((a, b))
    };
    let mut shakes = Vec::new();
    for s in opts.shakes.iter().take(MAX_FX) {
        let Some((a, b)) = span(s.from, s.to) else { continue };
        let mut ph: Vec<f64> = s.ph.iter().take(6).map(|p| f(*p, 0.0, -100.0, 100.0)).collect();
        ph.resize(6, 0.0);
        let c = Shake {
            from: a,
            to: b,
            amp: f(s.amp, 0.0, 0.0, 0.2),
            freq: f(s.freq, 14.0, 0.5, 60.0),
            decay: f(s.decay, 0.0, 0.0, 1.0),
            attack: f(s.attack, 0.0, 0.0, 0.95),
            ax: f(s.ax, 1.0, 0.0, 1.0),
            ay: f(s.ay, 1.0, 0.0, 1.0),
            rot: f(s.rot, 0.0, 0.0, 20.0),
            zoom: f(s.zoom, 0.0, 0.0, 1.0),
            rough: f(s.rough, 0.0, 0.0, 1.0),
            blur: f(s.blur, 0.0, 0.0, 2.0),
            zs: f(s.zs, 0.0, 0.0, 0.5),
            ph,
        };
        if cover(&c) >= 0.0005 || c.zs >= 0.0005 {
            shakes.push(c);
        }
    }
    let mut adjusts = Vec::new();
    for g in opts.adjusts.iter().take(MAX_FX) {
        let Some((a, b)) = span(g.from, g.to) else { continue };
        let mut pts: Vec<AdjPoint> = g
            .track
            .iter()
            .take(2000)
            .filter(|p| p.t.is_finite())
            .map(|p| AdjPoint { t: p.t.clamp(0.0, total.max(0.0)), b: f(p.b, 0.0, -1.0, 1.0), k: f(p.k, 1.0, 0.0, 4.0), s: f(p.s, 1.0, 0.0, 3.0), g: f(p.g, 1.0, GAMMA_SPAN.0, GAMMA_SPAN.1), w: f(p.w, 0.0, -1.0, 1.0), e: p.e })
            .collect();
        pts.sort_by(|x, y| x.t.total_cmp(&y.t));
        if pts.iter().any(|p| levels(p) || bends(p) || warms(p)) {
            adjusts.push((a, b, pts));
        }
    }
    let mut fades = Vec::new();
    for c in opts.clip_fades.iter().take(MAX_FADES) {
        let Some((a, b)) = span(c.from, c.to) else { continue };
        let (mut fi, mut fo) = (f(c.fade_in, 0.0, 0.0, b - a), f(c.fade_out, 0.0, 0.0, b - a));
        if fi + fo > b - a {
            let k = (b - a) / (fi + fo);
            fi *= k;
            fo *= k;
        }
        if fi >= 0.005 || fo >= 0.005 {
            fades.push((a, b, if fi >= 0.005 { fi } else { 0.0 }, if fo >= 0.005 { fo } else { 0.0 }));
        }
    }
    (!shakes.is_empty() || !adjusts.is_empty() || !fades.is_empty()).then_some(FxPlan { shakes, adjusts, fades, total: total.max(0.0) })
}

fn clip_fade_filters(fades: &[(f64, f64, f64, f64)]) -> String {
    let mut v = Vec::new();
    for &(a, b, fi, fo) in fades {
        if fi > 0.0 {
            v.push(format!("fade=t=in:st={a:.4}:d={fi:.4}:enable='gte(t,{a:.4})*lt(t,{:.4})'", a + fi));
        }
        if fo > 0.0 {
            v.push(format!("fade=t=out:st={:.4}:d={fo:.4}:enable='gte(t,{:.4})*lt(t,{:.4})'", b - fo, b - fo, b - 0.002));
        }
    }
    v.join(",")
}

const BLUR_RATE: u32 = 480;

pub(super) fn blur_steps(p: &FxPlan, rate: u32) -> Option<u32> {
    p.shakes.iter().any(|s| s.blur >= 0.005).then(|| (BLUR_RATE / rate).clamp(3, 8))
}

fn tau(s: &Shake, sub: Option<(u32, u32, u32)>) -> String {
    let shift = match sub {
        Some((k, steps, rate)) => s.blur * (k as f64 - (steps as f64 - 1.0) / 2.0) / (steps as f64 * rate as f64),
        None => 0.0,
    };
    format!("(t-{})", ex_num(s.from - shift))
}

fn envelope(s: &Shake, amount: f64, sub: Option<(u32, u32, u32)>) -> String {
    let len = s.to - s.from;
    let tau = tau(s, sub);
    let mut e = ex_num(amount);
    if s.decay > 0.0005 {
        e += &format!("*pow(max(0,1-{tau}/{}),{})", ex_num(len), ex_num(3.0 * s.decay));
    }
    if s.attack > 0.0005 {
        e += &format!("*min(1,{tau}/{})", ex_num(s.attack * len));
    }
    e
}

fn wave(s: &Shake, k1: f64, k2: f64, p1: f64, p2: f64, sub: Option<(u32, u32, u32)>) -> String {
    let w = 2.0 * std::f64::consts::PI * s.freq;
    let tau = tau(s, sub);
    if s.rough > 0.0005 {
        format!("(sin({}*{tau}+{})+{}*sin({}*{tau}+{}))/{}", ex_num(w * k1), ex_num(p1), ex_num(s.rough), ex_num(w * k2), ex_num(p2), ex_num(1.0 + s.rough))
    } else {
        format!("sin({}*{tau}+{})", ex_num(w * k1), ex_num(p1))
    }
}

fn sum(shakes: &[Shake], term: impl Fn(&Shake) -> Option<String>) -> String {
    let terms: Vec<String> = shakes
        .iter()
        .filter_map(|s| term(s).map(|e| format!("+if(between(t,{},{}),{e},0)", ex_num(s.from), ex_num(s.to))))
        .collect();
    fn grouped(terms: &[String]) -> String {
        if terms.len() <= 8 {
            return terms.concat();
        }
        let k = terms.len().div_ceil(8);
        terms.chunks(k).map(|c| format!("+({})", grouped(c))).collect()
    }
    format!("0{}", grouped(&terms))
}

fn shake_exprs(shakes: &[Shake], sub: Option<(u32, u32, u32)>) -> (String, String, String, String) {
    let x = sum(shakes, |s| (s.amp * s.ax > 1e-6).then(|| format!("{}*{}", envelope(s, s.amp * s.ax, sub), wave(s, 1.0, 2.3, s.ph[0], s.ph[1], sub))));
    let y = sum(shakes, |s| (s.amp * s.ay > 1e-6).then(|| format!("{}*{}", envelope(s, s.amp * s.ay, sub), wave(s, 1.13, 2.9, s.ph[2], s.ph[3], sub))));
    let r = sum(shakes, |s| (s.rot > 1e-6).then(|| format!("{}*{}", envelope(s, s.rot, sub), wave(s, 0.9, 1.9, s.ph[4], s.ph[5], sub))));
    let z = sum(shakes, |s| {
        Some(if s.zs >= 0.0005 {
            format!("{}*({}+{}*(1+{}))", envelope(s, 1.0, sub), ex_num(cover(s)), ex_num(s.zs), wave(s, 0.83, 2.1, s.ph[5], s.ph[4], sub))
        } else {
            envelope(s, cover(s), sub)
        })
    });
    (x, y, r, z)
}

#[cfg(test)]
pub(super) fn shake_value(p: &FxPlan, t: f64) -> (f64, f64, f64, f64) {
    let (mut x, mut y, mut r, mut z) = (0.0, 0.0, 0.0, 1.0);
    for s in &p.shakes {
        if t < s.from || t > s.to {
            continue;
        }
        let (len, tau) = (s.to - s.from, t - s.from);
        let mut env = if s.decay > 0.0005 { (1.0 - tau / len).max(0.0).powf(3.0 * s.decay) } else { 1.0 };
        if s.attack > 0.0005 {
            env *= (tau / (s.attack * len)).min(1.0);
        }
        let w = 2.0 * std::f64::consts::PI * s.freq;
        let wv = |k1: f64, k2: f64, p1: f64, p2: f64| if s.rough > 0.0005 { ((w * k1 * tau + p1).sin() + s.rough * (w * k2 * tau + p2).sin()) / (1.0 + s.rough) } else { (w * k1 * tau + p1).sin() };
        x += s.amp * s.ax * env * wv(1.0, 2.3, s.ph[0], s.ph[1]);
        y += s.amp * s.ay * env * wv(1.13, 2.9, s.ph[2], s.ph[3]);
        r += s.rot * env * wv(0.9, 1.9, s.ph[4], s.ph[5]);
        z += env * (cover(s) + if s.zs >= 0.0005 { s.zs * (1.0 + wv(0.83, 2.1, s.ph[5], s.ph[4])) } else { 0.0 });
    }
    (x, y, r, z)
}

/// The brightness / contrast items as `eq`'s three expressions of `t`: (contrast, brightness,
/// saturation). `eq` works on the stored luma and chroma: luma' = k (luma - 0.5) + 0.5 + b and
/// chroma' = s (chroma - 0.5) + 0.5 on 0..1 of the 8-bit values. The preview's curve on red,
/// green and blue, out = k (in - 0.5) + 0.5 + add, is that on the luma with the chroma times k
/// (so `eq`'s saturation is k times the item's own); on a limited-range picture ("tv": black
/// at 16, white at 235) the same curve needs `add` scaled by 219 / 255 and the middle moved
/// from 127.5 to 125.5.
fn adjust_exprs(adjusts: &[(f64, f64, Vec<AdjPoint>)], range: &str) -> (Option<(String, String, String)>, Option<String>) {
    let grouped = |terms: Vec<String>, op: &str, unit: &str| -> String {
        if terms.is_empty() {
            return unit.to_string();
        }
        let mut level = terms;
        while level.len() > 8 {
            level = level.chunks(8).map(|c| format!("({})", c.join(op))).collect();
        }
        level.join(op)
    };
    let field = |pts: &[AdjPoint], get: fn(&AdjPoint) -> f64| track_expr(&pts.iter().map(|p| (p.t, get(p), p.e)).collect::<Vec<_>>());
    let inside = |a: f64, b: f64, e: String, unit: &str| format!("if(between(t,{},{}),{e},{unit})", ex_num(a), ex_num(b));
    let k = grouped(adjusts.iter().map(|(a, b, pts)| inside(*a, *b, field(pts, |p| p.k), "1")).collect(), "*", "1");
    let add = grouped(adjusts.iter().map(|(a, b, pts)| inside(*a, *b, field(pts, |p| p.b), "0")).collect(), "+", "0");
    let sat = grouped(adjusts.iter().map(|(a, b, pts)| inside(*a, *b, field(pts, |p| p.s), "1")).collect(), "*", "1");
    let bright = if range == "pc" { format!("clip({add},-1,1)") } else { format!("clip(({add})*0.858824+0.007843*(({k})-1),-1,1)") };
    let gamma = adjusts.iter().any(|(_, _, pts)| pts.iter().any(bends)).then(|| {
        let g = grouped(adjusts.iter().map(|(a, b, pts)| inside(*a, *b, field(pts, |p| p.g), "1")).collect(), "*", "1");
        format!("clip({g},{},{})", ex_num(GAMMA_SPAN.0), ex_num(GAMMA_SPAN.1))
    });
    let levels = adjusts.iter().any(|(_, _, pts)| pts.iter().any(levels)).then(|| (format!("clip({k},0,4)"), bright, format!("clip(({k})*({sat}),0,3)")));
    (levels, gamma)
}

/// ffmpeg's `eq` takes no RGB, so R, G and B go through it as Y, U and V. It bends Y by gamma * gamma_g and
/// U and V by sqrt(gamma_b or gamma_r / gamma_g), each clipped to 0.1..10.
fn rgb_gamma(e: &str) -> String {
    let planes = "mergeplanes=map0p=0:map1p=1:map2p=2:format=";
    format!("{planes}yuv444p,eq=gamma='pow({e},1.5)':gamma_g='pow({e},-0.5)':gamma_b='pow({e},1.5)':gamma_r='pow({e},1.5)':eval=frame,{planes}gbrp")
}

fn temp_term(pts: &[AdjPoint], x: f64, y: f64) -> (f64, Option<String>) {
    let mid = (x + y) / 2.0;
    let Some(i) = pts.windows(2).position(|w| w[0].t <= mid && mid < w[1].t) else {
        let held = if pts.first().is_some_and(|p| mid < p.t) { pts.first() } else { pts.last() };
        return (held.map_or(0.0, |p| p.w), None);
    };
    let (a, b) = (&pts[i], &pts[i + 1]);
    let (d, span) = (b.w - a.w, b.t - a.t);
    if d.abs() < 1e-7 {
        return (a.w, None);
    }
    let (u0, u1) = ((x - a.t) / span, (y - a.t) / span);
    if a.e {
        let u = format!("({}+{}*TI)", ex_num(u0), ex_num(u1 - u0));
        (a.w, Some(format!("({}*{u}*{u}*(3-2*{u}))", ex_num(d))))
    } else {
        (a.w + d * u0, Some(format!("({}*TI)", ex_num(d * (u1 - u0)))))
    }
}

/// ffmpeg's sendcmd splits commands at plain commas, so a comma inside a value is written `\\,`. `TI` runs 0..1
/// through each interval.
fn temp_commands(adjusts: &[(f64, f64, Vec<AdjPoint>)], total: f64) -> Option<String> {
    let warm: Vec<&(f64, f64, Vec<AdjPoint>)> = adjusts.iter().filter(|(_, _, pts)| pts.iter().any(warms)).collect();
    if warm.is_empty() {
        return None;
    }
    let mut edges = vec![0.0, total];
    for (a, b, pts) in &warm {
        edges.extend([*a, *b]);
        edges.extend(pts.iter().map(|p| p.t).filter(|t| t > a && t < b));
    }
    edges.sort_by(f64::total_cmp);
    edges.dedup_by(|later, earlier| *later - *earlier < 1e-6);
    let mut out = String::new();
    for w in edges.windows(2) {
        let (x, y) = (w[0], w[1]);
        let mid = (x + y) / 2.0;
        let (mut base, mut moving) = (0.0, String::new());
        for (_, _, pts) in warm.iter().filter(|(a, b, _)| *a <= mid && mid <= *b) {
            let (number, slope) = temp_term(pts, x, y);
            base += number;
            if let Some(e) = slope {
                moving += &format!("+{e}");
            }
        }
        let temp = if moving.is_empty() { ex_num(base.clamp(-1.0, 1.0)) } else { format!("min(1\\\\,max(-1\\\\,{}{moving}))", ex_num(base)) };
        let gains: Vec<String> = TEMP_GAIN.iter().map(|(gain, per)| format!("[expr] {TEMP_MIXER} {gain} 1+{}*{temp}", ex_num(*per))).collect();
        out += &format!("{}-{} {};", ex_num(x), ex_num(y), gains.join(","));
    }
    Some(out)
}

#[cfg(test)]
pub(super) fn adjust_value(p: &FxPlan, t: f64) -> (f64, f64, f64) {
    let (mut k, mut add, mut sat) = (1.0, 0.0, 1.0);
    for (a, b, pts) in &p.adjusts {
        if t < *a || t > *b {
            continue;
        }
        let v = |get: fn(&AdjPoint) -> f64| track_value(&pts.iter().map(|q| (q.t, get(q), q.e)).collect::<Vec<_>>(), t);
        k *= v(|q| q.k);
        add += v(|q| q.b);
        sat *= v(|q| q.s);
    }
    (k, add, sat)
}

fn any_of(mut terms: Vec<String>) -> String {
    while terms.len() > 8 {
        terms = terms.chunks(8).map(|c| format!("({})", c.join("+"))).collect();
    }
    terms.join("+")
}

fn adjust_windows(adjusts: &[(f64, f64, Vec<AdjPoint>)]) -> String {
    any_of(adjusts.iter().map(|(a, b, _)| format!("between(t,{},{})", ex_num(*a), ex_num(*b))).collect())
}

fn rgb_windows(adjusts: &[(f64, f64, Vec<AdjPoint>)], total: f64) -> String {
    const PAD: f64 = 0.001;
    any_of(
        adjusts
            .iter()
            .filter(|(_, _, pts)| pts.iter().any(|p| warms(p) || bends(p)))
            .map(|(a, b, _)| {
                let from = ex_num((a - PAD).max(0.0));
                if *b >= total - 0.01 { format!("gte(t,{from})") } else { format!("between(t,{from},{})", ex_num(b + PAD)) }
            })
            .collect(),
    )
}

pub(super) fn chain(p: &FxPlan, input: &str, out: &str, (matrix, range): (&str, &str), rate: u32) -> Vec<String> {
    let mut g = Vec::new();
    let mut cur = input.to_string();
    let last = out;
    let out = if p.fades.is_empty() { last } else { "fxf" };
    if !p.adjusts.is_empty() {
        let (levels, gamma) = adjust_exprs(&p.adjusts, range);
        let after = if p.shakes.is_empty() { out.to_string() } else { "fxa".to_string() };
        let on = rgb_windows(&p.adjusts, p.total);
        let mut rgb: Vec<String> = gamma.iter().map(|e| rgb_gamma(e)).collect();
        if let Some(commands) = temp_commands(&p.adjusts, p.total) {
            rgb.push(format!("sendcmd=c='{commands}',{TEMP_MIXER}=rr=1:gg=1:bb=1:enable='{on}'"));
        }
        if let Some((k, b, s)) = levels {
            let next = if rgb.is_empty() { after.clone() } else { "fxe".to_string() };
            // With a gamma of exactly 1 ffmpeg's `eq` takes a fast path that rounds up to 7 levels down.
            g.push(format!("[{cur}]eq=contrast='{k}':brightness='{b}':saturation='{s}':gamma=1.00001:eval=frame:enable='{}',format=yuv420p[{next}]", adjust_windows(&p.adjusts)));
            cur = next;
        }
        if !rgb.is_empty() {
            g.push(format!(
                "[{cur}]split=2[fxtm][fxts];[fxts]scale=in_color_matrix={matrix}:in_range={range}:flags=bicubic,format=gbrp,{},scale=out_color_matrix={matrix}:out_range={range}:flags=bicubic[fxtg];[fxtm][fxtg]overlay=0:0:enable='{on}'[{after}]",
                rgb.join(",")
            ));
            cur = after;
        }
    }
    if !p.shakes.is_empty() {
        let on = sum(&p.shakes, |_| Some("1".to_string()));
        let one = |sub: Option<(u32, u32, u32)>, tag: &str, to: &str| {
            let (x, y, r, z) = shake_exprs(&p.shakes, sub);
            let twist = if r == "0" { String::new() } else { format!("rotate=a='({r})*PI/180':c=black:bilinear=1:enable='{on}',") };
            // Even sizes (4:2:0), never smaller than the frame.
            format!(
                "[fxs{tag}]{twist}scale=w='2*ceil(iw*(1+{z})/2)':h='2*ceil(ih*(1+{z})/2)':eval=frame:flags=bilinear[fxz{tag}];[fxm{tag}][fxz{tag}]overlay=x='(main_w-overlay_w)/2+main_w*({x})':y='(main_h-overlay_h)/2+main_h*({y})':eof_action=pass:enable='{on}',format=yuv420p[{to}]"
            )
        };
        match blur_steps(p, rate) {
            None => g.push(format!("[{cur}]split=2[fxm][fxs];{}", one(None, "", out))),
            Some(n) => {
                let pads: String = (0..n).map(|k| format!("[fxm{k}][fxs{k}]")).collect();
                let mut parts = vec![format!("[{cur}]split={}{pads}", 2 * n)];
                parts.extend((0..n).map(|k| one(Some((k, n, rate)), &k.to_string(), &format!("fxb{k}"))));
                let ins: String = (0..n).map(|k| format!("[fxb{k}]")).collect();
                let blurred = sum(&p.shakes, |s| (s.blur >= 0.005).then(|| "1".to_string()));
                parts.push(format!("{ins}mix=inputs={n}:enable='{blurred}',format=yuv420p[{out}]"));
                g.push(parts.join(";"));
            }
        }
        cur = out.to_string();
    }
    if !p.fades.is_empty() {
        g.push(format!("[{cur}]{},format=yuv420p[{last}]", clip_fade_filters(&p.fades)));
    }
    g
}

pub(super) fn alpha_fades((a, b): (f64, f64), (fi, fo): (f64, f64)) -> String {
    let mut s = String::new();
    if fi > 0.0 {
        s += &format!(",fade=t=in:st={:.4}:d={:.4}:alpha=1", a, fi);
    }
    if fo > 0.0 {
        s += &format!(",fade=t=out:st={:.4}:d={:.4}:alpha=1", (b - fo).max(a), fo);
    }
    s
}

pub(super) fn light_chain(input: usize, cur: &str, j: usize, (pw, ph): (u32, u32), (a, b): (f64, f64), rate: u32, (fi, fo): (f64, f64)) -> String {
    let mut fade = String::new();
    if fi > 0.0 {
        fade += &format!(",fade=t=in:st={:.4}:d={:.4}", a, fi);
    }
    if fo > 0.0 {
        fade += &format!(",fade=t=out:st={:.4}:d={:.4}", (b - fo).max(a), fo);
    }
    let on = format!("enable='between(t,{a:.4},{b:.4})'");
    format!(
        "[{input}:v]scale={pw}:{ph},format=gbrp,{held}{fade}[op{j}];[{cur}]split=2[lm{j}][ls{j}];[ls{j}]{CONVERT},format=gbrp[lb{j}];[lb{j}][op{j}]blend=all_mode=screen:{on},{CONVERT}[lg{j}];[lm{j}][lg{j}]overlay=0:0:{on}[vo{j}]",
        held = held_to_fade((a, b), rate).trim_end_matches(','),
    )
}

pub(super) fn held((a, b): (f64, f64), rate: u32) -> String {
    format!("loop=loop=-1:size=1,settb=AVTB,setpts=N/({rate}*TB)+{:.4}/TB,trim=end={:.4},", a, b + 0.2)
}

/// ffmpeg's `overlay` shows the last frame that is not later than the video's, and rounds times: frames a hair before
/// the video's own are the ones it takes.
pub(super) fn held_to_fade((a, b): (f64, f64), rate: u32) -> String {
    let start = (a * rate as f64 + 1e-6).floor() / rate as f64 - 0.0005;
    format!("loop=loop=-1:size=1,settb=AVTB,setpts='max(0,N/({rate}*TB)+{start:.6}/TB)',trim=end={:.4},", b + 0.2)
}

pub(super) fn clean_fades(o: &Overlay, (a, b): (f64, f64)) -> (f64, f64) {
    let len = (b - a).max(0.0);
    let f = |v: f64| if v.is_finite() && v >= 0.01 { v } else { 0.0 };
    let (fi, fo) = (f(o.fade_in), f(o.fade_out));
    let k = if fi + fo > len && fi + fo > 0.0 { len / (fi + fo) } else { 1.0 };
    (fi * k, fo * k)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts_with(shakes: Vec<Shake>, adjusts: Vec<Adjust>) -> ExportOpts {
        ExportOpts { shakes, adjusts, ..Default::default() }
    }

    #[test]
    fn light_is_screened_on_and_fades_to_black() {
        let c = light_chain(3, "vl0", 1, (1920, 1080), (2.0, 2.55), 30, (0.07, 0.4));
        assert!(c.starts_with("[3:v]scale=1920:1080,format=gbrp,loop=loop=-1:size=1,"));
        assert!(c.contains(",fade=t=in:st=2.0000:d=0.0700,fade=t=out:st=2.1500:d=0.4000[op1]"));
        assert!(!c.contains("alpha=1"), "the light dims to black, it has no alpha");
        assert!(c.contains("[vl0]split=2[lm1][ls1];[ls1]scale=flags=bicubic,format=gbrp[lb1];"), "{c}");
        assert!(c.contains("[lb1][op1]blend=all_mode=screen:enable='between(t,2.0000,2.5500)',"), "{c}");
        assert!(c.ends_with("[lm1][lg1]overlay=0:0:enable='between(t,2.0000,2.5500)'[vo1]"), "{c}");
        assert!(light_chain(0, "vb", 0, (2, 2), (0.0, 1.0), 30, (0.0, 0.0)).contains("trim=end=1.2000[op0]"));
    }

    #[test]
    fn nothing_makes_no_plan() {
        assert!(plan(&ExportOpts::default(), 10.0).is_none());
        let o = opts_with(vec![Shake { from: 1.0, to: 2.0, ..Default::default() }], vec![Adjust { from: 0.0, to: 5.0, track: vec![AdjPoint::default()] }]);
        assert!(plan(&o, 10.0).is_none());
    }

    #[test]
    fn shake_is_still_outside_its_time_and_covers_its_move() {
        let s = Shake { from: 2.0, to: 3.0, amp: 0.03, freq: 12.0, decay: 0.8, rough: 0.5, zoom: 0.05, rot: 2.0, ph: vec![0.1, 0.2, 0.3, 0.4, 0.5, 0.6], ..Default::default() };
        let p = plan(&opts_with(vec![s], vec![]), 10.0).unwrap();
        assert_eq!(shake_value(&p, 1.0), (0.0, 0.0, 0.0, 1.0));
        assert_eq!(shake_value(&p, 3.5), (0.0, 0.0, 0.0, 1.0));
        for i in 0..200 {
            let t = 2.0 + i as f64 / 200.0;
            let (x, y, r, z) = shake_value(&p, t);
            assert!((z - 1.0) / 2.0 + 1e-9 >= x.abs(), "x {x} at {t} with z {z}");
            assert!((z - 1.0) / 2.0 + 1e-9 >= y.abs(), "y {y} at {t} with z {z}");
            assert!(r.abs() <= 2.0 + 1e-9);
        }
    }

    #[test]
    fn chain_reads_as_expected() {
        let s = Shake { from: 1.0, to: 1.5, amp: 0.02, freq: 10.0, ph: vec![0.0; 6], ..Default::default() };
        let a = Adjust { from: 0.0, to: 4.0, track: vec![AdjPoint { t: 0.0, k: 1.0, ..Default::default() }, AdjPoint { t: 4.0, k: 0.5, b: 0.1, ..Default::default() }] };
        let p = plan(&opts_with(vec![s], vec![a]), 10.0).unwrap();
        let g = chain(&p, "vf", "v", ("bt709", "tv"), 60);
        assert_eq!(g.len(), 2);
        assert!(g[0].starts_with("[vf]eq=contrast='clip(if(between(t,0,4),1-0.5*clip((t-0)/4,0,1),1),0,4)'"), "{}", g[0]);
        assert!(g[0].ends_with("[fxa]"));
        assert!(g[1].starts_with("[fxa]split=2[fxm][fxs];[fxs]scale=w='2*ceil(iw*(1+0+if(between(t,1,1.5),0.04,0))/2)'"), "{}", g[1]);
        assert!(g[1].ends_with("format=yuv420p[v]"));
        assert!(!g[1].contains("rotate="));
        let (k, add, sat) = adjust_value(&p, 2.0);
        assert!((k - 0.75).abs() < 1e-9 && (add - 0.05).abs() < 1e-9 && (sat - 1.0).abs() < 1e-9);
    }

    #[test]
    fn gamma_and_temperature_follow_their_keyframes() {
        let warm = Adjust { from: 1.0, to: 5.0, track: vec![AdjPoint { t: 1.0, ..Default::default() }, AdjPoint { t: 3.0, g: 2.0, w: 1.0, e: true, ..Default::default() }, AdjPoint { t: 5.0, g: 2.0, w: -0.5, ..Default::default() }] };
        let p = plan(&opts_with(vec![], vec![warm]), 8.0).unwrap();
        let g = chain(&p, "vf", "v", ("bt709", "tv"), 60);
        assert_eq!(g.len(), 1);
        assert_eq!(
            g[0],
            "[vf]split=2[fxtm][fxts];[fxts]scale=in_color_matrix=bt709:in_range=tv:flags=bicubic,format=gbrp,\
mergeplanes=map0p=0:map1p=1:map2p=2:format=yuv444p,\
eq=gamma='pow(clip(if(between(t,1,5),1+1*clip((t-1)/2,0,1),1),0.25,4),1.5)':gamma_g='pow(clip(if(between(t,1,5),1+1*clip((t-1)/2,0,1),1),0.25,4),-0.5)':\
gamma_b='pow(clip(if(between(t,1,5),1+1*clip((t-1)/2,0,1),1),0.25,4),1.5)':gamma_r='pow(clip(if(between(t,1,5),1+1*clip((t-1)/2,0,1),1),0.25,4),1.5)':eval=frame,\
mergeplanes=map0p=0:map1p=1:map2p=2:format=gbrp,\
sendcmd=c='0-1 [expr] colorchannelmixer@fxt rr 1+0.2*0,[expr] colorchannelmixer@fxt gg 1+0.02*0,[expr] colorchannelmixer@fxt bb 1+-0.2*0;\
1-3 [expr] colorchannelmixer@fxt rr 1+0.2*min(1\\\\,max(-1\\\\,0+(1*TI))),[expr] colorchannelmixer@fxt gg 1+0.02*min(1\\\\,max(-1\\\\,0+(1*TI))),[expr] colorchannelmixer@fxt bb 1+-0.2*min(1\\\\,max(-1\\\\,0+(1*TI)));\
3-5 [expr] colorchannelmixer@fxt rr 1+0.2*min(1\\\\,max(-1\\\\,1+(-1.5*(0+1*TI)*(0+1*TI)*(3-2*(0+1*TI))))),[expr] colorchannelmixer@fxt gg 1+0.02*min(1\\\\,max(-1\\\\,1+(-1.5*(0+1*TI)*(0+1*TI)*(3-2*(0+1*TI))))),[expr] colorchannelmixer@fxt bb 1+-0.2*min(1\\\\,max(-1\\\\,1+(-1.5*(0+1*TI)*(0+1*TI)*(3-2*(0+1*TI)))));\
5-8 [expr] colorchannelmixer@fxt rr 1+0.2*0,[expr] colorchannelmixer@fxt gg 1+0.02*0,[expr] colorchannelmixer@fxt bb 1+-0.2*0;',colorchannelmixer@fxt=rr=1:gg=1:bb=1:enable='between(t,0.999,5.001)',\
scale=out_color_matrix=bt709:out_range=tv:flags=bicubic[fxtg];[fxtm][fxtg]overlay=0:0:enable='between(t,0.999,5.001)'[v]"
        );
        let to_end = Adjust { from: 2.0, to: 8.0, track: vec![AdjPoint { t: 2.0, w: 0.5, ..Default::default() }] };
        let p = plan(&opts_with(vec![], vec![to_end]), 8.0).unwrap();
        let g = chain(&p, "vf", "v", ("bt709", "tv"), 60);
        assert!(g[0].ends_with("overlay=0:0:enable='gte(t,1.999)'[v]"), "{}", g[0]);
        let many: Vec<Adjust> = (0..20).map(|i| Adjust { from: i as f64, to: i as f64 + 0.5, track: vec![AdjPoint { k: 0.5, ..Default::default() }] }).collect();
        let p = plan(&opts_with(vec![], many), 30.0).unwrap();
        let g = chain(&p, "vf", "v", ("bt709", "tv"), 60);
        let on = g[0].split(":enable='").nth(1).and_then(|r| r.split("',format").next()).unwrap_or("");
        assert!(on.starts_with("(between(t,0,0.5)+between(t,1,1.5)+") && on.matches("between(t,").count() == 20 && on.matches(")+(").count() == 2, "{on}");
        let plain = Adjust { from: 0.0, to: 4.0, track: vec![AdjPoint { k: 0.5, ..Default::default() }] };
        let p = plan(&opts_with(vec![], vec![plain]), 8.0).unwrap();
        let g = chain(&p, "vf", "v", ("bt709", "tv"), 60);
        assert!(g.len() == 1 && g[0].starts_with("[vf]eq=") && g[0].ends_with("[v]"), "{}", g[0]);
    }

    #[test]
    fn fades_fit_the_time_on_screen() {
        let o = Overlay { fade_in: 3.0, fade_out: 0.004, ..Default::default() };
        assert_eq!(clean_fades(&o, (1.0, 3.0)), (2.0, 0.0));
        assert_eq!(clean_fades(&Overlay { fade_out: 0.5, ..Default::default() }, (1.0, 1.5)), (0.0, 0.5));
        assert_eq!(alpha_fades((1.0, 3.0), (0.5, 0.25)), ",fade=t=in:st=1.0000:d=0.5000:alpha=1,fade=t=out:st=2.7500:d=0.2500:alpha=1");
        assert_eq!(alpha_fades((1.0, 3.0), (0.0, 0.0)), "");
    }

    #[test]
    fn motion_blur_mixes_pictures_of_each_frame() {
        let sharp = Shake { from: 1.0, to: 2.0, amp: 0.02, ph: vec![0.0; 6], ..Default::default() };
        let p = plan(&opts_with(vec![sharp.clone()], vec![]), 10.0).unwrap();
        assert_eq!(blur_steps(&p, 60), None);
        assert!(!chain(&p, "vf", "v", ("bt709", "tv"), 60)[0].contains("mix="));
        let p = plan(&opts_with(vec![Shake { blur: 1.0, ..sharp.clone() }, Shake { from: 3.0, to: 4.0, ..sharp }], vec![]), 10.0).unwrap();
        assert_eq!((blur_steps(&p, 30), blur_steps(&p, 60), blur_steps(&p, 120), blur_steps(&p, 240)), (Some(8), Some(8), Some(4), Some(3)));
        let g = chain(&p, "vf", "v", ("bt709", "tv"), 120);
        assert_eq!(g.len(), 1);
        assert!(g[0].starts_with("[vf]split=8[fxm0][fxs0][fxm1][fxs1][fxm2][fxs2][fxm3][fxs3];[fxs0]scale="), "{}", g[0]);
        assert!(g[0].ends_with("[fxb0][fxb1][fxb2][fxb3]mix=inputs=4:enable='0+if(between(t,1,2),1,0)',format=yuv420p[v]"), "{}", g[0]);
        for at in ["(t-1.003125)", "(t-1.001042)", "(t-0.998958)", "(t-0.996875)"] {
            assert!(g[0].contains(at), "{at}: {}", g[0]);
        }
        assert_eq!(g[0].matches("(t-3)").count(), 4 * 2);
    }


    #[test]
    fn z_shake_pushes_in_and_out_over_the_cover() {
        let s = Shake { from: 0.0, to: 1.0, zs: 0.08, freq: 10.0, zoom: 0.02, ph: vec![0.1, 0.2, 0.3, 0.4, 0.5, 0.6], ..Default::default() };
        let p = plan(&opts_with(vec![s], vec![]), 10.0).unwrap();
        let zs: Vec<f64> = (0..100).map(|i| shake_value(&p, i as f64 / 100.0).3).collect();
        assert!(zs.iter().all(|z| *z >= 1.02 - 1e-9 && *z <= 1.02 + 0.16 + 1e-9), "{zs:?}");
        assert!(zs.iter().cloned().fold(0.0, f64::max) - zs.iter().cloned().fold(9.0, f64::min) > 0.1);
        assert!(chain(&p, "vf", "v", ("bt709", "tv"), 60)[0].contains("*(0.02+0.08*(1+sin(52.150438*(t-0)+0.6)))"), "{}", chain(&p, "vf", "v", ("bt709", "tv"), 60)[0]);
    }

    #[test]
    fn clip_fades_come_last_and_only_on_their_clip() {
        let o = ExportOpts { clip_fades: vec![ClipFade { from: 1.0, to: 3.0, fade_in: 0.5, fade_out: 4.0 }, ClipFade { from: 3.0, to: 4.0, ..Default::default() }], ..Default::default() };
        let p = plan(&o, 10.0).unwrap();
        assert_eq!(p.fades, vec![(1.0, 3.0, 0.4, 1.6)]);
        let g = chain(&p, "vf", "vx", ("bt709", "tv"), 60);
        assert_eq!(g, vec!["[vf]fade=t=in:st=1.0000:d=0.4000:enable='gte(t,1.0000)*lt(t,1.4000)',fade=t=out:st=1.4000:d=1.6000:enable='gte(t,1.4000)*lt(t,2.9980)',format=yuv420p[vx]".to_string()]);
        let o = ExportOpts { shakes: vec![Shake { from: 0.0, to: 2.0, amp: 0.02, ax: 1.0, ay: 1.0, freq: 14.0, ..Default::default() }], ..o };
        let g = chain(&plan(&o, 10.0).unwrap(), "vf", "vx", ("bt709", "tv"), 60);
        assert_eq!(g.len(), 2);
        assert!(g[0].ends_with("[fxf]") && g[1].starts_with("[fxf]fade=") && g[1].ends_with("[vx]"));
    }

}
