use std::fs::File;
use std::os::unix::fs::FileExt;

const RT_ICON: u32 = 3;
const RT_GROUP_ICON: u32 = 14;
const MAX_PART: usize = 4 << 20;

fn u16_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?) as u32)
}

fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn read_at(f: &File, at: u64, len: usize) -> Option<Vec<u8>> {
    if len > MAX_PART {
        return None;
    }
    let mut buf = vec![0u8; len];
    f.read_exact_at(&mut buf, at).ok()?;
    Some(buf)
}

struct Pe<'a> {
    file: &'a File,
    sections: Vec<(u32, u32, u32, u32)>,
    rsrc: (u64, u32),
}

impl<'a> Pe<'a> {
    fn open(file: &'a File) -> Option<Pe<'a>> {
        let head = read_at(file, 0, 64)?;
        if head.get(0..2)? != &b"MZ"[..] {
            return None;
        }
        let pe = u32_at(&head, 0x3c)? as u64;
        let coff = read_at(file, pe, 24)?;
        if coff.get(0..4)? != &b"PE\0\0"[..] {
            return None;
        }
        let count = u16_at(&coff, 6)? as usize;
        let opt_size = u16_at(&coff, 20)? as usize;
        if count == 0 || count > 96 || opt_size < 112 {
            return None;
        }
        let opt = read_at(file, pe + 24, opt_size)?;
        // PE32 (32 bit) keeps its data directories 96 bytes in, PE32+ (64 bit) 112.
        let dirs = match u16_at(&opt, 0)? {
            0x10b => 96,
            0x20b => 112,
            _ => return None,
        };
        // Directory 2 is the resources.
        let (rva, size) = (u32_at(&opt, dirs + 16)?, u32_at(&opt, dirs + 20)?);
        if rva == 0 || size == 0 {
            return None;
        }
        let table = read_at(file, pe + 24 + opt_size as u64, count * 40)?;
        let sections = (0..count).filter_map(|i| Some((u32_at(&table, i * 40 + 12)?, u32_at(&table, i * 40 + 8)?, u32_at(&table, i * 40 + 20)?, u32_at(&table, i * 40 + 16)?))).collect();
        let mut out = Pe { file, sections, rsrc: (0, size) };
        out.rsrc.0 = out.offset(rva)?;
        Some(out)
    }

    fn offset(&self, rva: u32) -> Option<u64> {
        self.sections.iter().find(|(va, vsize, _, raw)| rva >= *va && rva - *va < (*vsize).max(*raw)).map(|(va, _, at, _)| (*at + (rva - *va)) as u64)
    }

    fn entries(&self, at: u32) -> Option<Vec<(Option<u32>, u32, bool)>> {
        if at >= self.rsrc.1 {
            return None;
        }
        let head = read_at(self.file, self.rsrc.0 + at as u64, 16)?;
        let count = (u16_at(&head, 12)? + u16_at(&head, 14)?) as usize;
        if count > 4096 {
            return None;
        }
        let list = read_at(self.file, self.rsrc.0 + at as u64 + 16, count * 8)?;
        Some(
            (0..count)
                .filter_map(|i| {
                    let (name, to) = (u32_at(&list, i * 8)?, u32_at(&list, i * 8 + 4)?);
                    Some(((name & 0x8000_0000 == 0).then_some(name), to & 0x7fff_ffff, to & 0x8000_0000 != 0))
                })
                .collect(),
        )
    }

    fn data(&self, dir: u32) -> Option<Vec<u8>> {
        let (_, to, is_dir) = *self.entries(dir)?.first()?;
        if is_dir {
            return None;
        }
        let entry = read_at(self.file, self.rsrc.0 + to as u64, 16)?;
        let (rva, size) = (u32_at(&entry, 0)?, u32_at(&entry, 4)? as usize);
        read_at(self.file, self.offset(rva)?, size)
    }

    fn kind(&self, kind: u32) -> Option<Vec<(Option<u32>, u32, bool)>> {
        let (_, to, is_dir) = *self.entries(0)?.iter().find(|(id, _, _)| *id == Some(kind))?;
        if !is_dir {
            return None;
        }
        self.entries(to)
    }
}

struct Entry {
    width: u32,
    bits: u32,
    id: u32,
    place: (u32, u32),
}

fn best(entries: &[Entry], size: u32) -> Option<&Entry> {
    let big: Vec<&Entry> = entries.iter().filter(|e| e.width >= size).collect();
    if big.is_empty() {
        return entries.iter().max_by_key(|e| (e.width, e.bits));
    }
    let width = big.iter().map(|e| e.width).min()?;
    big.into_iter().filter(|e| e.width == width).max_by_key(|e| e.bits)
}

fn group_entries(dir: &[u8], step: usize) -> Vec<Entry> {
    let count = u16_at(dir, 4).unwrap_or(0) as usize;
    (0..count.min(64))
        .filter_map(|i| {
            let at = 6 + i * step;
            let width = *dir.get(at)? as u32;
            let size = u32_at(dir, at + 8)?;
            let (id, place) = if step == 14 { (u16_at(dir, at + 12)?, (0, size)) } else { (0, (u32_at(dir, at + 12)?, size)) };
            Some(Entry { width: if width == 0 { 256 } else { width }, bits: u16_at(dir, at + 6)?, id, place })
        })
        .collect()
}

struct Rgba {
    w: u32,
    h: u32,
    px: Vec<u8>,
}

fn decode_png(data: &[u8]) -> Option<Rgba> {
    let mut dec = png::Decoder::new(std::io::Cursor::new(data));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec.read_info().ok()?;
    let (w, h) = (reader.info().width, reader.info().height);
    if w == 0 || h == 0 || w > 1024 || h > 1024 {
        return None;
    }
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf).ok()?;
    let buf = &buf[..frame.buffer_size()];
    let px: Vec<u8> = match frame.color_type {
        png::ColorType::Rgba => buf.to_vec(),
        png::ColorType::Rgb => buf.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => buf.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Grayscale => buf.iter().flat_map(|&g| [g, g, g, 255]).collect(),
        _ => return None,
    };
    (px.len() == (w * h * 4) as usize).then_some(Rgba { w, h, px })
}

fn decode_dib(data: &[u8]) -> Option<Rgba> {
    let head = u32_at(data, 0)? as usize;
    if head < 40 {
        return None;
    }
    let w = u32_at(data, 4)?;
    let h = u32_at(data, 8)? / 2; // the picture and its mask, one over the other
    let bits = u16_at(data, 14)?;
    if w == 0 || h == 0 || w > 1024 || h > 1024 || u32_at(data, 16)? != 0 {
        return None;
    }
    let colors = if bits <= 8 {
        match u32_at(data, 32)? {
            0 => 1usize << bits,
            n => (n as usize).min(256),
        }
    } else {
        0
    };
    let palette = data.get(head..head + colors * 4)?;
    let row = ((w * bits + 31) / 32 * 4) as usize;
    let mask_row = ((w + 31) / 32 * 4) as usize;
    let xor = data.get(head + colors * 4..head + colors * 4 + row * h as usize)?;
    let and = data.get(head + colors * 4 + row * h as usize..).filter(|m| m.len() >= mask_row * h as usize);
    let mut px = vec![0u8; (w * h * 4) as usize];
    let mut any_alpha = false;
    for y in 0..h as usize {
        let line = &xor[(h as usize - 1 - y) * row..][..row];
        for x in 0..w as usize {
            let (b, g, r, a) = match bits {
                32 => (line[x * 4], line[x * 4 + 1], line[x * 4 + 2], line[x * 4 + 3]),
                24 => (line[x * 3], line[x * 3 + 1], line[x * 3 + 2], 255),
                8 | 4 | 1 => {
                    let i = match bits {
                        8 => line[x] as usize,
                        4 => ((line[x / 2] >> (if x % 2 == 0 { 4 } else { 0 })) & 15) as usize,
                        _ => ((line[x / 8] >> (7 - x % 8)) & 1) as usize,
                    };
                    let c = palette.get(i * 4..i * 4 + 3)?;
                    (c[0], c[1], c[2], 255)
                }
                _ => return None,
            };
            any_alpha |= bits == 32 && a != 0;
            px[(y * w as usize + x) * 4..][..4].copy_from_slice(&[r, g, b, a]);
        }
    }
    // An older 32 bit icon leaves its alpha at 0 everywhere, and the smaller depths have none: the mask decides.
    if !any_alpha {
        for y in 0..h as usize {
            for x in 0..w as usize {
                let hidden = and.is_some_and(|m| (m[(h as usize - 1 - y) * mask_row + x / 8] >> (7 - x % 8)) & 1 == 1);
                px[(y * w as usize + x) * 4 + 3] = if hidden { 0 } else { 255 };
            }
        }
    }
    Some(Rgba { w, h, px })
}

fn decode(data: &[u8]) -> Option<Rgba> {
    if data.starts_with(&[0x89, b'P', b'N', b'G']) {
        decode_png(data)
    } else {
        decode_dib(data)
    }
}

fn fit(p: &Rgba, size: u32) -> Vec<u8> {
    if p.w == size && p.h == size {
        return p.px.clone();
    }
    let mut out = vec![0u8; (size * size * 4) as usize];
    for y in 0..size {
        let (y0, y1) = ((y * p.h / size).min(p.h - 1), (((y + 1) * p.h).div_ceil(size)).clamp(1, p.h));
        for x in 0..size {
            let (x0, x1) = ((x * p.w / size).min(p.w - 1), (((x + 1) * p.w).div_ceil(size)).clamp(1, p.w));
            let (mut r, mut g, mut b, mut a, mut n) = (0u64, 0u64, 0u64, 0u64, 0u64);
            for sy in y0..y1.max(y0 + 1) {
                for sx in x0..x1.max(x0 + 1) {
                    let s = &p.px[((sy * p.w + sx) * 4) as usize..][..4];
                    let al = s[3] as u64;
                    r += s[0] as u64 * al;
                    g += s[1] as u64 * al;
                    b += s[2] as u64 * al;
                    a += al;
                    n += 1;
                }
            }
            let o = &mut out[((y * size + x) * 4) as usize..][..4];
            if a > 0 {
                o.copy_from_slice(&[(r / a) as u8, (g / a) as u8, (b / a) as u8, (a / n.max(1)) as u8]);
            }
        }
    }
    out
}

pub fn rgba(path: &str, index: i32, size: u32) -> Option<Vec<u8>> {
    if size == 0 || size > 1024 {
        return None;
    }
    let file = File::open(path).ok()?;
    let head = read_at(&file, 0, 6)?;
    // An .ico file: reserved 0, type 1, then the pictures with their places in the file.
    if head[..4] == [0, 0, 1, 0] {
        let count = u16_at(&head, 4)? as usize;
        let dir = read_at(&file, 0, 6 + count.min(64) * 16)?;
        let entries = group_entries(&dir, 16);
        let e = best(&entries, size)?;
        return Some(fit(&decode(&read_at(&file, e.place.0 as u64, e.place.1 as usize)?)?, size));
    }
    let pe = Pe::open(&file)?;
    let groups = pe.kind(RT_GROUP_ICON)?;
    let group = if index < 0 { groups.iter().find(|(id, _, _)| *id == Some(index.unsigned_abs()))? } else { groups.get(index as usize).or(groups.first())? };
    let entries = group_entries(&pe.data(group.1)?, 14);
    let e = best(&entries, size)?;
    let icons = pe.kind(RT_ICON)?;
    let (_, to, _) = *icons.iter().find(|(id, _, _)| *id == Some(e.id))?;
    Some(fit(&decode(&pe.data(to)?)?, size))
}

pub fn checks(dir: &std::path::Path) -> Vec<(&'static str, bool, String)> {
    let mut out = Vec::new();
    let mut dib = Vec::new();
    dib.extend(40u32.to_le_bytes());
    dib.extend(2u32.to_le_bytes());
    dib.extend(4u32.to_le_bytes());
    dib.extend(1u16.to_le_bytes());
    dib.extend(32u16.to_le_bytes());
    dib.extend([0u8; 24]);
    dib.extend([255, 0, 0, 255, 0, 0, 0, 0]);
    dib.extend([0, 0, 255, 255, 0, 255, 0, 255]);
    dib.extend([0u8; 8]);
    let want = vec![255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0];
    let mut ico = vec![0, 0, 1, 0, 1, 0, 2, 2, 0, 0, 1, 0, 32, 0];
    ico.extend((dib.len() as u32).to_le_bytes());
    ico.extend(22u32.to_le_bytes());
    ico.extend(&dib);
    let ico_path = dir.join("peicon-test.ico");
    let _ = std::fs::write(&ico_path, &ico);
    let got = rgba(&ico_path.to_string_lossy(), 0, 2);
    out.push(("icon file: a 32 bit picture comes out top row first, red green blue and a see-through pixel", got.as_ref() == Some(&want), format!("{got:?}")));
    let got = rgba(&ico_path.to_string_lossy(), 0, 4);
    out.push(("icon file: drawn larger, each pixel fills its square", got.as_ref().is_some_and(|g| g.len() == 64 && g[0..4] == [255, 0, 0, 255] && g[20..24] == [255, 0, 0, 255] && g[60..64] == [0, 0, 0, 0]), String::new()));
    let rsrc_va = 0x1000u32;
    let mut rs: Vec<u8> = Vec::new();
    let dir_head = |named_ids: u16| {
        let mut d = vec![0u8; 12];
        d.extend(0u16.to_le_bytes());
        d.extend(named_ids.to_le_bytes());
        d
    };
    let sub = 0x8000_0000u32;
    rs.extend(dir_head(2));
    rs.extend(RT_ICON.to_le_bytes());
    rs.extend((sub | 32).to_le_bytes());
    rs.extend(RT_GROUP_ICON.to_le_bytes());
    rs.extend((sub | 56).to_le_bytes());
    rs.extend(dir_head(1));
    rs.extend(7u32.to_le_bytes());
    rs.extend((sub | 80).to_le_bytes());
    rs.extend(dir_head(1));
    rs.extend(101u32.to_le_bytes());
    rs.extend((sub | 104).to_le_bytes());
    rs.extend(dir_head(1));
    rs.extend(1033u32.to_le_bytes());
    rs.extend(128u32.to_le_bytes());
    rs.extend(dir_head(1));
    rs.extend(1033u32.to_le_bytes());
    rs.extend(144u32.to_le_bytes());
    let group: Vec<u8> = [vec![0, 0, 1, 0, 1, 0, 2, 2, 0, 0, 1, 0, 32, 0], (dib.len() as u32).to_le_bytes().to_vec(), 7u16.to_le_bytes().to_vec()].concat();
    let (pic_at, group_at) = (160u32, 160 + dib.len() as u32);
    rs.extend((rsrc_va + pic_at).to_le_bytes());
    rs.extend((dib.len() as u32).to_le_bytes());
    rs.extend([0u8; 8]);
    rs.extend((rsrc_va + group_at).to_le_bytes());
    rs.extend((group.len() as u32).to_le_bytes());
    rs.extend([0u8; 8]);
    rs.extend(&dib);
    rs.extend(&group);
    let mut exe = vec![0u8; 0x80];
    exe[0] = b'M';
    exe[1] = b'Z';
    exe[0x3c] = 0x80;
    exe.extend(b"PE\0\0");
    let mut coff = vec![0u8; 20];
    coff[2] = 1; // one section
    coff[16] = 240; // the optional header of a 64 bit program
    exe.extend(&coff);
    let mut opt = vec![0u8; 240];
    opt[0] = 0x0b;
    opt[1] = 0x02;
    opt[112 + 16..112 + 20].copy_from_slice(&rsrc_va.to_le_bytes());
    opt[112 + 20..112 + 24].copy_from_slice(&(rs.len() as u32).to_le_bytes());
    exe.extend(&opt);
    let mut sect = vec![0u8; 40];
    sect[..5].copy_from_slice(b".rsrc");
    sect[8..12].copy_from_slice(&(rs.len() as u32).to_le_bytes());
    sect[12..16].copy_from_slice(&rsrc_va.to_le_bytes());
    sect[16..20].copy_from_slice(&(rs.len() as u32).to_le_bytes());
    sect[20..24].copy_from_slice(&0x200u32.to_le_bytes());
    exe.extend(&sect);
    exe.resize(0x200, 0);
    exe.extend(&rs);
    let exe_path = dir.join("peicon-test.exe");
    let _ = std::fs::write(&exe_path, &exe);
    let got = rgba(&exe_path.to_string_lossy(), 0, 2);
    out.push(("a Windows program's icon is read from its resources", got.as_ref() == Some(&want), format!("{got:?}")));
    let by_id = rgba(&exe_path.to_string_lossy(), -101, 2);
    let no_id = rgba(&exe_path.to_string_lossy(), -5, 2);
    out.push(("a Windows program's icon by its resource id; an id it does not have gives none", by_id.as_ref() == Some(&want) && no_id.is_none(), String::new()));
    let junk = dir.join("peicon-test.bin");
    let _ = std::fs::write(&junk, vec![0x7fu8; 4096]);
    out.push(("a file that is no Windows program gives no icon", rgba(&junk.to_string_lossy(), 0, 64).is_none() && rgba("/proc/self/exe", 0, 64).is_none(), String::new()));
    for p in [ico_path, exe_path, junk] {
        let _ = std::fs::remove_file(p);
    }
    out
}
