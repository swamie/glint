const PACKET: usize = 188;

fn packet_pts(p: &[u8], pid: Option<u16>) -> Option<f64> {
    let id = (p[1] as u16 & 0x1F) << 8 | p[2] as u16;
    let starts = p[0] == 0x47 && p[1] & 0x40 != 0;
    if !starts || pid.is_some_and(|want| want != id) {
        return None;
    }
    let at = if p[3] & 0x20 != 0 { 5 + p[4] as usize } else { 4 };
    let pes = p.get(at..)?;
    let is_video = pes.len() >= 14 && pes[..3] == [0, 0, 1] && (pes[3] & 0xF0 == 0xE0 || pes[3] == 0xBD);
    if !is_video || pes[7] & 0x80 == 0 {
        return None;
    }
    let b = |i: usize| pes[9 + i] as u64;
    let ticks = (b(0) >> 1 & 7) << 30 | b(1) << 22 | (b(2) >> 1) << 15 | b(3) << 7 | b(4) >> 1;
    Some(ticks as f64 / 90_000.0)
}

pub fn first_picture(ts: &[u8], pid: Option<u16>) -> Option<f64> {
    ts.chunks_exact(PACKET).find_map(|p| packet_pts(p, pid))
}

pub fn wanted_pid(args: &[String]) -> Option<u16> {
    args.iter().find_map(|a| a.strip_prefix("1:i:")?.parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(pid: u16, start: bool, adaptation: Option<u8>, pes: &[u8]) -> Vec<u8> {
        let mut p = vec![0x47, (start as u8) << 6 | (pid >> 8) as u8, pid as u8, if adaptation.is_some() { 0x30 } else { 0x10 }];
        if let Some(n) = adaptation {
            p.push(n);
            p.extend(vec![0xFF; n as usize]);
        }
        p.extend(pes);
        p.resize(PACKET, 0xFF);
        p
    }

    fn picture(pts: u64) -> Vec<u8> {
        vec![0, 0, 1, 0xE0, 0, 0, 0x80, 0x80, 5, 0x21 | (pts >> 29 & 0xE) as u8, (pts >> 22) as u8, (pts >> 14) as u8 | 1, (pts >> 7) as u8, (pts << 1) as u8 | 1]
    }

    #[test]
    fn the_first_picture_of_the_wanted_stream_gives_the_time() {
        let ts = [packet(0, true, None, &[0, 0, 0xB0]), packet(256, false, None, &picture(1)), packet(256, true, Some(7), &picture(90_000)), packet(258, true, Some(20), &picture(8_589_934_590)), packet(258, true, None, &picture(5))].concat();
        assert_eq!(first_picture(&ts, None), Some(1.0));
        assert_eq!(first_picture(&ts, Some(256)), Some(1.0));
        assert_eq!(first_picture(&ts, Some(258)), Some(8_589_934_590.0 / 90_000.0));
        assert_eq!(first_picture(&ts, Some(300)), None);
        assert_eq!(first_picture(&ts[..PACKET * 3 - 1], None), None, "half a packet has to wait for its rest");
    }

    #[test]
    fn broken_packets_do_not_stop_the_search() {
        let ts = [packet(256, true, Some(183), &[]), packet(256, true, Some(255), &[]), vec![0; PACKET], packet(256, true, None, &picture(45_000))].concat();
        assert_eq!(first_picture(&ts, Some(256)), Some(0.5));
    }

    #[test]
    fn the_stream_comes_from_the_recorders_arguments() {
        let args = |line: &str| line.split(' ').map(String::from).collect::<Vec<_>>();
        assert_eq!(wanted_pid(&args("-i {video} -map 1:i:258 -map 0:a")), Some(258));
        assert_eq!(wanted_pid(&args("-i {video} -map 1:v -map 0:a")), None);
    }
}
