//! Sums several streams of one program into one, by time. Windows hands their 10 ms packets over in
//! different polls, so each stream waits in a queue of its own until the others are as far.
use std::collections::VecDeque;

/// A stream this late (60 ms) is quiet: Windows may send nothing for a silent program. Below the 100 ms
/// after which `AudioRing` fills a gap itself.
const HOLD: f64 = 0.06;
/// More than this off its place, a stream has lost or gained sound and is put back to the time.
const SLIP: f64 = 0.1;
/// A stream that comes back may start this late: two polls of 10 ms and a bit.
const JITTER: f64 = 0.025;
/// The most silence that is made here. After the PC slept there can be hours, which `AudioRing` fills in pieces.
const GAP: f64 = 2.0;

struct Lane {
    id: u32,
    first: i64,
    buf: VecDeque<i16>,
    live: bool,
}

impl Lane {
    fn next(&self) -> i64 {
        self.first + (self.buf.len() / 2) as i64
    }
}

pub struct Mixer {
    rate: f64,
    origin: f64,
    /// Keeps the time beside the sound card's clock, which all the streams run on.
    skew: f64,
    out: i64,
    lanes: Vec<Lane>,
}

impl Mixer {
    pub fn new(rate: u32, now: f64) -> Self {
        Mixer { rate: rate as f64, origin: now, skew: 0.0, out: 0, lanes: Vec::new() }
    }

    fn frames(&self, secs: f64) -> i64 {
        (secs * self.rate) as i64
    }

    fn wall(&self, now: f64) -> i64 {
        ((now - self.origin) * self.rate + self.skew).round() as i64
    }

    fn skip_sleep(&mut self, now: f64) {
        let over = self.wall(now) - self.out - self.frames(GAP);
        if over > 0 {
            self.skew -= over as f64;
        }
    }

    /// Everything stream `id` gave since the last poll; the last frame was played at about `now`.
    pub fn push(&mut self, id: u32, stereo: &[i16], now: f64) {
        self.skip_sleep(now);
        let n = (stereo.len() / 2) as i64;
        if n == 0 {
            return;
        }
        let (end, out, slip, jitter) = (self.wall(now), self.out, self.frames(SLIP), self.frames(JITTER));
        let at = match self.lanes.iter().position(|l| l.id == id) {
            Some(i) => i,
            None => {
                self.lanes.push(Lane { id, first: out, buf: VecDeque::new(), live: false });
                self.lanes.len() - 1
            }
        };
        let lane = &mut self.lanes[at];
        let off = end - (lane.next() + n);
        if lane.live && off.abs() <= slip {
            lane.buf.extend(stereo);
            self.skew -= off as f64 * 0.002;
            return;
        }
        let from = if lane.live { lane.next() } else { out };
        let late = from - (end - n);
        let skip = if late > jitter { late.min(n) } else { 0 };
        if skip == n {
            return;
        }
        let start = (end - n + skip).max(from);
        if lane.live {
            lane.buf.extend(std::iter::repeat(0).take((start - from) as usize * 2));
        } else {
            lane.buf.clear();
            lane.first = start;
            lane.live = true;
        }
        lane.buf.extend(&stereo[skip as usize * 2..]);
    }

    /// Adds the frames that are complete to `sum`. Returns how many seconds before `now` they end.
    pub fn take(&mut self, now: f64, sum: &mut Vec<i32>) -> f64 {
        self.skip_sleep(now);
        if self.out > self.wall(now) + self.rate as i64 {
            self.skew += (self.out - self.wall(now)) as f64;
        }
        let late = self.wall(now) - self.frames(HOLD);
        for l in &mut self.lanes {
            l.live &= l.next() >= late.max(self.out);
        }
        let to = self.lanes.iter().filter(|l| l.live).map(Lane::next).min().unwrap_or(late);
        self.emit(to, sum);
        self.lag(now)
    }

    /// Stream `id` has been silent for long and its silence is not handed over any more: nothing waits for it, and
    /// its next sound is placed by the time.
    pub fn pause(&mut self, id: u32) {
        for l in self.lanes.iter_mut().filter(|l| l.id == id) {
            l.live = false;
        }
    }

    /// The rest of stream `id`, when it goes on alone.
    pub fn finish(&mut self, id: u32, now: f64, sum: &mut Vec<i32>) -> f64 {
        if let Some(to) = self.lanes.iter().find(|l| l.id == id).map(Lane::next) {
            self.emit(to, sum);
        }
        self.lag(now)
    }

    /// The streams that are open. What another one gave is still played, and nothing waits for it.
    pub fn only(&mut self, ids: &[u32]) {
        for l in &mut self.lanes {
            l.live &= ids.contains(&l.id);
        }
    }

    fn lag(&self, now: f64) -> f64 {
        ((self.wall(now) - self.out) as f64 / self.rate).max(0.0)
    }

    fn emit(&mut self, to: i64, sum: &mut Vec<i32>) {
        let n = (to - self.out).max(0) as usize;
        let at = sum.len();
        sum.resize(at + n * 2, 0);
        let sum = &mut sum[at..];
        for l in &mut self.lanes {
            let skip = (l.first - self.out).max(0) as usize * 2;
            if skip >= sum.len() {
                continue;
            }
            let m = l.buf.len().min(sum.len() - skip);
            for (dst, v) in sum[skip..].iter_mut().zip(l.buf.drain(..m)) {
                *dst += v as i32;
            }
            l.first += (m / 2) as i64;
        }
        self.out += n as i64;
        self.lanes.retain(|l| l.live || !l.buf.is_empty());
    }
}

pub fn self_test(check: &mut dyn FnMut(&str, bool, String)) {
    const RATE: u32 = 8_000;
    const SEC: i64 = RATE as i64;
    const PACKET: i64 = SEC / 100;
    // Two polls and the slack of a stream that joins.
    const NEAR: i64 = SEC / 32;
    let mut seed = 9u32;
    let mut random = move |n: u32| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 16) % n
    };
    // Noise that is never 0, so a frame lost, doubled or out of place shows.
    let sample = |id: u32, i: i64| -> i16 { ((i as u32).wrapping_add(id.wrapping_mul(0x5bd1_e995)).wrapping_mul(0x9e37_79b1) >> 17) as i16 / 2 + 1 };
    /// A stream on a sound card's clock: a packet of 10 ms is ready at its time and is read by the next poll.
    struct Card {
        id: u32,
        from: f64,
        to: f64,
        sent: i64,
    }
    let run = |cards: &mut [Card], secs: f64, ppm: f64, random: &mut dyn FnMut(u32) -> u32| -> (Vec<i32>, f64, f64) {
        let mut m = Mixer::new(RATE, 100.0);
        let (mut sum, mut now, mut worst) = (Vec::new(), 100.0, 0f64);
        while now < 100.0 + secs {
            now += 0.010 + random(6) as f64 / 1000.0 + if random(900) == 0 { 0.2 } else { 0.0 };
            for c in cards.iter_mut() {
                let ready = |k: i64, late: f64| now >= 100.0 + (c.from + (k + 1) as f64 * 0.01) * (1.0 - ppm / 1e6) + late;
                let mut got = Vec::new();
                while c.from + (c.sent + 1) as f64 * 0.01 <= c.to && ready(c.sent, random(4) as f64 / 1000.0) {
                    got.extend((c.sent * PACKET..(c.sent + 1) * PACKET).flat_map(|i| [sample(c.id, i); 2]));
                    c.sent += 1;
                }
                m.push(c.id, &got, now);
            }
            worst = worst.max(m.take(now, &mut sum));
        }
        (sum, now - 100.0, worst)
    };
    // Where a stream lies in the sum: at how many frames it starts, if the whole of it is there once.
    let left = |sum: &[i32]| -> Vec<i32> { sum.chunks_exact(2).map(|p| p[0]).collect() };
    let find = |sum: &[i32], a: Option<(i64, i64)>, id: u32, n: i64, near: i64| -> Option<i64> {
        let other = |at: i64| a.filter(|(s, len)| at >= *s && at < s + len).map_or(0, |(s, _)| sample(1, at - s) as i32);
        (near - SEC / 10..near + SEC / 10).filter(|s| *s >= 0).find(|s| (0..n).all(|i| sum.get((s + i) as usize).is_some_and(|v| *v == other(s + i) + sample(id, i) as i32)))
    };
    let card = |id: u32, from: f64, to: f64| Card { id, from, to, sent: 0 };

    // Worse than a real card: without following it, a stream is 100 ms off after five minutes.
    const PPM: f64 = 300.0;
    let mut two = [card(1, 0.0, 9e9), card(2, 0.0, 9e9)];
    let (sum, secs, worst) = run(&mut two, 600.0, PPM, &mut random);
    let sum = left(&sum);
    let sent = sum.len() as i64;
    let mut exact = None;
    // Both start within a poll of 0; the first stream alone is what comes before the second.
    for a in 0..SEC / 10 {
        let b = (0..SEC / 10).find(|b| (SEC..SEC + 100).chain(sent / 2..sent / 2 + 100).all(|i| sum[i as usize] == sample(1, i - a) as i32 + sample(2, i - b) as i32));
        if let Some(b) = b {
            exact = Some((a, b));
            break;
        }
    }
    let whole = exact.is_some_and(|(a, b)| (a.max(b)..sent).all(|i| sum[i as usize] == sample(1, i - a) as i32 + sample(2, i - b) as i32));
    check("mix: two programs over 10 minutes, packets jittered and polls held up: every frame of both, once", whole, format!("{exact:?}, {sent} frames"));
    let drift = sent as f64 / RATE as f64 - secs * (1.0 + PPM / 1e6);
    check("mix: two programs over 10 minutes keep the sound card's time", drift.abs() < 0.03 && worst < 0.1, format!("{:.1} ms off, at most {:.0} ms late", drift * 1000.0, worst * 1000.0));
    check("mix: two programs that start together are together", exact.is_some_and(|(a, b)| (a - b).abs() <= NEAR), format!("{exact:?}"));

    let mut parts = [card(1, 0.0, 9e9), card(2, 3.0, 6.0)];
    let (sum, secs, _) = run(&mut parts, 10.0, 0.0, &mut random);
    let sum = left(&sum);
    let a = find(&sum[..2 * SEC as usize], None, 1, SEC, 0);
    let len = sum.len() as i64;
    let b = a.and_then(|a| find(&sum, Some((a, len)), 2, 3 * SEC, 3 * SEC));
    let rest = a.zip(b).is_some_and(|(a, b)| (a..b).chain(b + 3 * SEC..len).all(|i| sum[i as usize] == sample(1, i - a) as i32));
    check("mix: a program that joins and leaves: all of it at its time, the other one untouched", rest && b.is_some_and(|b| (b - 3 * SEC).abs() <= NEAR), format!("{a:?} {b:?} of {len}"));
    check("mix: the sum goes on without a gap when one leaves", (len as f64 / RATE as f64 - secs).abs() < 0.08, format!("{:.3} of {secs:.3} s", len as f64 / RATE as f64));

    let mut none: [Card; 2] = [card(1, 1.0, 2.0), card(2, 4.0, 5.0)];
    let (sum, secs, _) = run(&mut none, 8.0, 0.0, &mut random);
    let sum = left(&sum);
    let (a, b) = (find(&sum, None, 1, SEC, SEC), find(&sum, None, 2, SEC, 4 * SEC));
    let loud = sum.iter().filter(|v| **v != 0).count();
    check("mix: silence where nobody plays, each program at its time", a.zip(b).is_some_and(|(a, b)| (a - SEC).abs() <= NEAR && (b - 4 * SEC).abs() <= NEAR) && loud == 2 * SEC as usize && (sum.len() as f64 / RATE as f64 - secs).abs() < 0.08, format!("{a:?} {b:?}, {loud} loud of {}", sum.len()));

    let mut m = Mixer::new(RATE, 0.0);
    let mut sum = Vec::new();
    m.push(1, &[100; 160], 0.01);
    m.push(2, &[7; 320], 0.01);
    m.take(0.01, &mut sum);
    let waits = sum.len();
    m.only(&[1]);
    m.finish(1, 0.01, &mut sum);
    check("mix: going on alone, what one stream still had is not lost", waits == 160 && sum.len() == 160 && sum.iter().all(|v| *v == 107), format!("{waits} {}", sum.len()));
    let mut m = Mixer::new(RATE, 0.0);
    let mut sum = Vec::new();
    m.push(1, &[30_000; 160], 0.01);
    m.push(2, &[30_000; 160], 0.01);
    m.take(0.01, &mut sum);
    check("mix: two loud programs are not cut before the volume is applied", sum.len() == 160 && sum.iter().all(|v| *v == 60_000), String::new());

    for gap in [0.02, 0.05, 0.5, 2.0] {
        let mut m = Mixer::new(RATE, 0.0);
        let (mut all, mut now): (Vec<i32>, f64) = (Vec::new(), 0.0);
        for k in 1..=500 {
            now = k as f64 * 0.01;
            m.push(1, &[100; 2 * PACKET as usize], now);
            if now <= 1.0 + 1e-6 || now > 1.0 + gap + 1e-6 {
                m.push(2, &[7; 2 * PACKET as usize], now);
            } else {
                m.pause(2);
            }
            m.take(now, &mut all);
        }
        let frames: Vec<i32> = all.iter().step_by(2).copied().collect();
        let off = frames.iter().filter(|v| **v != 107).count() as f64 / RATE as f64;
        let back = frames.iter().rposition(|v| *v != 107).map_or(0.0, |i| i as f64 / RATE as f64);
        check(&format!("mix: a program that rested {gap} s goes on at its time, and nothing waited for it"), (off - gap).abs() < 0.03 && (back - 1.0 - gap).abs() < 0.03 && frames.len() as f64 / RATE as f64 > now - 0.08, format!("{off:.3} s without it, back at {back:.3}, {:.2} s in all", frames.len() as f64 / RATE as f64));
    }

    for (what, late) in [("at once", 0), ("half a second later", 50)] {
        let mut m = Mixer::new(RATE, 0.0);
        let (mut sum, mut now, mut most, mut end) = (Vec::new(), 0.0, 0, 0.0);
        for k in 0..400 {
            now += if k == 200 { 600.0 } else { 0.01 };
            sum.clear();
            if k < 200 || k >= 200 + late {
                m.push(1, &[100; 2 * PACKET as usize], now);
                m.push(2, &[7; 2 * PACKET as usize], now);
            }
            end = now - m.take(now, &mut sum);
            most = most.max(sum.len() / 2);
        }
        check(&format!("mix: the PC slept and both programs play on {what}: the time in between is not made as silence"), most as i64 <= 3 * SEC && now - end < 0.1 && sum.last() == Some(&107), format!("at most {most} frames at once, ends {:.0} ms late, {:?}", (now - end) * 1000.0, sum.last()));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mix() {
        super::self_test(&mut |name, ok, detail| assert!(ok, "{name}: {detail}"));
    }
}
