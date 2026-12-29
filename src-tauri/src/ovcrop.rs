use std::fs;
use std::path::Path;

const MAX_PIXELS: u64 = 64_000_000;

pub struct Picture {
    pub w: u32,
    pub h: u32,
    line: usize,
    buf: Vec<u8>,
    srgb: Option<png::SrgbRenderingIntent>,
    gamma: Option<png::ScaledFloat>,
    chroma: Option<png::SourceChromaticities>,
    plain: bool,
}

pub fn read(file: &Path) -> Option<Picture> {
    let mut reader = png::Decoder::new(std::io::BufReader::new(fs::File::open(file).ok()?)).read_info().ok()?;
    let (w, h, srgb, gamma, chroma, plain) = {
        let i = reader.info();
        (i.width, i.height, i.srgb, i.source_gamma, i.source_chromaticities, i.icc_profile.is_none() && i.animation_control.is_none())
    };
    if w == 0 || h == 0 || w as u64 * h as u64 > MAX_PIXELS {
        return None;
    }
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf).ok()?;
    if frame.color_type != png::ColorType::Rgba || frame.bit_depth != png::BitDepth::Eight || frame.width != w || frame.height != h {
        return None;
    }
    let line = frame.line_size;
    if line < w as usize * 4 || buf.len() < line * h as usize {
        return None;
    }
    Some(Picture { w, h, line, buf, srgb, gamma, chroma, plain })
}

impl Picture {
    fn row(&self, y: u32) -> &[u8] {
        &self.buf[y as usize * self.line..y as usize * self.line + self.w as usize * 4]
    }

    pub fn bounds(&self) -> Option<(u32, u32, u32, u32)> {
        let mut found: Option<(u32, u32, u32, u32)> = None;
        for y in 0..self.h {
            let row = self.row(y);
            let Some(first) = row.chunks_exact(4).position(|p| p[3] != 0) else { continue };
            let last = row.chunks_exact(4).rposition(|p| p[3] != 0).unwrap_or(first);
            let (first, last) = (first as u32, last as u32);
            found = Some(match found {
                None => (first, y, last, y),
                Some((x0, y0, x1, _)) => (x0.min(first), y0, x1.max(last), y),
            });
        }
        found
    }

    pub fn write_cut(&self, (w, h, x, y): (u32, u32, u32, u32), out: &Path) -> Result<(), String> {
        if !self.plain || w == 0 || h == 0 || x + w > self.w || y + h > self.h {
            return Err("not a picture to cut".into());
        }
        let mut data = Vec::with_capacity(w as usize * h as usize * 4);
        for yy in y..y + h {
            data.extend_from_slice(&self.row(yy)[x as usize * 4..(x + w) as usize * 4]);
        }
        let file = fs::File::create(out).map_err(|e| e.to_string())?;
        let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        if let Some(g) = self.gamma {
            enc.set_source_gamma(g);
        }
        if let Some(c) = self.chroma {
            enc.set_source_chromaticities(c);
        }
        if let Some(i) = self.srgb {
            enc.set_source_srgb(i);
        }
        let mut wr = enc.write_header().map_err(|e| e.to_string())?;
        wr.write_image_data(&data).map_err(|e| e.to_string())?;
        wr.finish().map_err(|e| e.to_string())
    }
}

pub fn crop((iw, ih): (u32, u32), bbox: Option<(u32, u32, u32, u32)>, (pw, ph): (u32, u32)) -> Option<(u32, u32, u32, u32)> {
    // A picture with an odd side stays whole: its color planes are not exactly half its size, and a cut-out
    // (whose planes are) came out a shade different in color there (checked against ffmpeg). Video is even.
    if iw == 0 || ih == 0 || pw < 4 || ph < 4 || pw % 2 != 0 || ph % 2 != 0 {
        return None;
    }
    let Some((x0, y0, x1, y1)) = bbox else { return Some((2, 2, 0, 0)) };
    if x1 < x0 || y1 < y0 || x1 >= iw || y1 >= ih {
        return None;
    }
    let (sx, sy) = (pw as f64 / iw as f64, ph as f64 / ih as f64);
    // A scaled picture spreads each pixel over its neighbours (bicubic: two source pixels each way).
    // Twice that and eight pixels more: everything outside the box is fully see-through for certain.
    let margin = |s: f64| if (s - 1.0).abs() < 1e-9 { 8 } else { 8 + (4.0 * s.max(1.0)).ceil() as i64 };
    let lo = |v: u32, s: f64| (((v as f64 * s).floor() as i64 - margin(s)).max(0) / 2 * 2) as u32;
    let hi = |v: u32, s: f64, max: u32| ((((v as f64 + 1.0) * s).ceil() as i64 + margin(s) + 1) / 2 * 2).clamp(0, max as i64) as u32;
    let (cx, cy) = (lo(x0, sx), lo(y0, sy));
    let (rx, ry) = (hi(x1, sx, pw), hi(y1, sy, ph));
    if rx < cx + 2 || ry < cy + 2 {
        return None;
    }
    let (cw, ch) = (rx - cx, ry - cy);
    if cw as u64 * ch as u64 * 5 > pw as u64 * ph as u64 * 4 {
        return None;
    }
    Some((cw, ch, cx, cy))
}

pub enum Plan {
    Whole,
    InGraph((u32, u32, u32, u32)),
    File(std::path::PathBuf, (u32, u32, u32, u32)),
}

pub fn plan(file: &Path, size: (u32, u32), dir: &Path, name: &str) -> Plan {
    let Some(pic) = read(file) else { return Plan::Whole };
    let Some(bx) = crop((pic.w, pic.h), pic.bounds(), size) else { return Plan::Whole };
    if (pic.w, pic.h) == size {
        let out = dir.join(name);
        match pic.write_cut(bx, &out) {
            Ok(()) => return Plan::File(out, bx),
            Err(_) => {
                let _ = fs::remove_file(&out);
            }
        }
    }
    Plan::InGraph(bx)
}

pub fn checks() -> Vec<(&'static str, bool, String)> {
    let mut out = Vec::new();
    let c = crop((2560, 1440), Some((902, 1209, 1394, 1284)), (2560, 1440));
    out.push(("overlay crop: a line of text at the picture's size", c == Some((510, 94, 894, 1200)), format!("{c:?}")));
    let c = crop((1920, 1080), Some((677, 907, 1046, 964)), (2560, 1440));
    out.push(("overlay crop: scaled up, even and inside the picture", c.is_some_and(|(w, h, x, y)| x % 2 == 0 && y % 2 == 0 && x as f64 <= 677.0 * 4.0 / 3.0 - 8.0 && (x + w) as f64 >= 1047.0 * 4.0 / 3.0 + 8.0 && y + h <= 1440 && w % 2 == 0 && h % 2 == 0), format!("{c:?}")));
    let c = crop((64, 36), Some((0, 0, 63, 35)), (640, 360));
    out.push(("overlay crop: a picture that covers everything is laid on whole", c.is_none(), format!("{c:?}")));
    let c = crop((1920, 1080), None, (1920, 1080));
    out.push(("overlay crop: nothing to see is the smallest box", c == Some((2, 2, 0, 0)), format!("{c:?}")));
    let c = crop((1366, 769), Some((1300, 700, 1365, 768)), (1366, 769));
    out.push(("overlay crop: an odd-sized picture keeps the whole overlay", c.is_none(), format!("{c:?}")));
    let c = crop((1366, 768), Some((1300, 700, 1365, 767)), (1366, 768));
    out.push(("overlay crop: at the bottom right edge", c == Some((74, 76, 1292, 692)), format!("{c:?}")));
    let c = crop((1920, 1080), Some((0, 0, 30, 20)), (1920, 1080));
    out.push(("overlay crop: at the top left corner", c == Some((40, 30, 0, 0)), format!("{c:?}")));
    out
}
