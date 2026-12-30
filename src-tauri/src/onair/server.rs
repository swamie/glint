//! A streaming platform for the tests, and an internet connection that can break.
use super::rtmp::{values, Value};
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub enum Seen {
    Publish(String),
    /// Kind, time stamp, keyframe or settings, bytes.
    Tag { kind: u8, time: u32, key: bool, config: bool, len: usize },
    /// The platform was told that the stream is over.
    Over,
    Gone,
}

#[derive(Default)]
pub struct Platform {
    pub seen: Mutex<Vec<(Instant, usize, Seen)>>,
    /// 0: takes it, 1: says no, 2: hangs up at the key, 3: does not answer, 4: says other things, then no, and hangs up.
    pub mood: AtomicU8,
    pub port: AtomicU64,
    /// Everything it gets, as an FLV file.
    pub tape: Mutex<Option<std::fs::File>>,
}

impl Platform {
    pub fn start() -> Arc<Platform> {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let p = Arc::new(Platform::default());
        p.port.store(l.local_addr().unwrap().port() as u64, Ordering::SeqCst);
        let p2 = p.clone();
        std::thread::spawn(move || {
            for (n, s) in l.incoming().flatten().enumerate() {
                let p = p2.clone();
                std::thread::spawn(move || {
                    let _ = p.serve(n, s);
                    p.saw(n, Seen::Gone);
                });
            }
        });
        p
    }
    pub fn addr(&self) -> SocketAddr {
        ([127, 0, 0, 1], self.port.load(Ordering::SeqCst) as u16).into()
    }
    fn saw(&self, n: usize, s: Seen) {
        self.seen.lock().unwrap().push((Instant::now(), n, s));
    }
    pub fn all(&self) -> Vec<(Instant, usize, Seen)> {
        self.seen.lock().unwrap().clone()
    }
    pub fn count(&self, what: impl Fn(&Seen) -> bool) -> usize {
        self.seen.lock().unwrap().iter().filter(|s| what(&s.2)).count()
    }

    fn serve(&self, n: usize, mut s: TcpStream) -> std::io::Result<()> {
        let mut hello = vec![0u8; 1537];
        s.read_exact(&mut hello)?;
        if self.mood.load(Ordering::SeqCst) == 3 {
            std::thread::sleep(Duration::from_secs(60));
            return Ok(());
        }
        let mut back = vec![3u8];
        back.extend([7u8; 1536]);
        back.extend(&hello[1..]);
        s.write_all(&back)?;
        s.read_exact(&mut vec![0u8; 1536])?;
        // Its own parser, so that a mistake in Glint's is not made twice.
        let (mut size, mut open) = (128usize, std::collections::HashMap::<u8, (usize, u8, u32, Vec<u8>)>::new());
        loop {
            let mut b = [0u8; 1];
            s.read_exact(&mut b)?;
            let (form, id) = (b[0] >> 6, b[0] & 63);
            if form == 0 {
                let mut h = [0u8; 11];
                s.read_exact(&mut h)?;
                let mut time = u32::from_be_bytes([0, h[0], h[1], h[2]]);
                if time == 0xFF_FFFF {
                    let mut t = [0u8; 4];
                    s.read_exact(&mut t)?;
                    time = u32::from_be_bytes(t);
                }
                assert!(open.get(&id).is_none_or(|o| o.3.is_empty()), "a message begins inside another");
                open.insert(id, (u32::from_be_bytes([0, h[3], h[4], h[5]]) as usize, h[6], time, Vec::new()));
            } else {
                assert_eq!(form, 3);
                if open[&id].2 >= 0xFF_FFFF {
                    s.read_exact(&mut [0u8; 4])?;
                }
            }
            let m = open.get_mut(&id).expect("a message that never began");
            let mut part = vec![0u8; (m.0 - m.3.len()).min(size)];
            s.read_exact(&mut part)?;
            m.3.extend(part);
            if m.3.len() < m.0 {
                continue;
            }
            let (kind, time, body) = (m.1, m.2, std::mem::take(&mut m.3));
            match kind {
                1 => size = u32::from_be_bytes(body[..4].try_into().unwrap()) as usize,
                8 | 9 => {
                    if let Some(f) = self.tape.lock().unwrap().as_mut() {
                        let mut tag = vec![kind];
                        tag.extend(&(body.len() as u32).to_be_bytes()[1..]);
                        tag.extend(&time.to_be_bytes()[1..]);
                        tag.extend([(time >> 24) as u8, 0, 0, 0]);
                        tag.extend(&body);
                        tag.extend((body.len() as u32 + 11).to_be_bytes());
                        f.write_all(&tag)?;
                    }
                    self.saw(n, Seen::Tag { kind, time, key: kind == 9 && body[0] == 0x17 && body[1] == 1, config: body[1] == 0, len: body.len() })
                }
                20 => {
                    let v = values(&body);
                    let num = v[1].as_number().unwrap();
                    match v[0].as_text().unwrap() {
                        "connect" => s.write_all(&reply("_result", num, &[("code", "NetConnection.Connect.Success"), ("level", "status")]))?,
                        "createStream" => {
                            let mut a = vec![2, 0, 7];
                            a.extend(b"_result");
                            a.push(0);
                            a.extend(num.to_be_bytes());
                            a.push(5);
                            a.push(0);
                            a.extend(1f64.to_be_bytes());
                            s.write_all(&message(&a))?;
                        }
                        "publish" => {
                            let Value::Text(key) = &v[3] else { panic!("no key") };
                            self.saw(n, Seen::Publish(key.clone()));
                            match self.mood.load(Ordering::SeqCst) {
                                1 => s.write_all(&reply("onStatus", 0.0, &[("level", "error"), ("code", "NetStream.Publish.BadName"), ("description", &format!("no such key: {key}"))]))?,
                                2 => return Ok(()),
                                4 => {
                                    let mut all = [reply("onFCPublish", 0.0, &[("code", "x")]), reply("onBWDone", 0.0, &[("code", "x")])].concat();
                                    all.extend(reply("onStatus", 0.0, &[("level", "error"), ("code", "NetStream.Publish.Denied"), ("description", "banned")]));
                                    s.write_all(&all)?;
                                    return Ok(());
                                }
                                _ => {
                                    s.write_all(&reply("onStatus", 0.0, &[("level", "status"), ("code", "NetStream.Publish.Start")]))?;
                                    // A ping: it has to come back.
                                    s.write_all(&[2, 0, 0, 0, 0, 0, 6, 4, 0, 0, 0, 0, 0, 6, 1, 2, 3, 4])?;
                                }
                            }
                        }
                        "deleteStream" => self.saw(n, Seen::Over),
                        _ => {}
                    }
                }
                4 => assert_eq!(body, [0, 7, 1, 2, 3, 4]),
                _ => {}
            }
        }
    }
}

fn message(body: &[u8]) -> Vec<u8> {
    let mut m = vec![3, 0, 0, 0, 0];
    m.extend((body.len() as u16).to_be_bytes());
    m.extend([20, 0, 0, 0, 0]);
    for (i, part) in body.chunks(128).enumerate() {
        if i > 0 {
            m.push(0xC3);
        }
        m.extend(part);
    }
    m
}

fn reply(name: &str, num: f64, info: &[(&str, &str)]) -> Vec<u8> {
    let text = |out: &mut Vec<u8>, s: &str| {
        out.extend((s.len() as u16).to_be_bytes());
        out.extend(s.as_bytes());
    };
    let mut a = vec![2];
    text(&mut a, name);
    a.push(0);
    a.extend(num.to_be_bytes());
    a.push(5);
    a.push(3);
    for (k, v) in info {
        text(&mut a, k);
        a.push(2);
        text(&mut a, v);
    }
    a.extend([0, 0, 9]);
    message(&a)
}

/// The way to a platform. It can carry less, nothing at all without a word, or be cut.
#[derive(Default)]
pub struct Line {
    pub port: u16,
    /// Bytes a second; 0: nothing passes and nobody says so.
    pub speed: Arc<AtomicU64>,
    /// When everything it has taken so far is through. It runs on by itself: a sleep that lasts a little too long each
    /// time would make the line slower than its `speed`.
    through: Arc<Mutex<Option<Instant>>>,
    cut: Arc<AtomicU64>,
    /// No new connections either, as without internet.
    pub down: Arc<AtomicU8>,
}

impl Line {
    pub fn to(addr: SocketAddr) -> Line {
        Line { speed: Arc::new(AtomicU64::new(u64::MAX)), ..Line::default() }.also_to(addr)
    }
    /// Another way over the same connection: those who are busy share its speed evenly, as with TCP.
    pub fn also_to(&self, addr: SocketAddr) -> Line {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        // A large buffer here would take seconds of video after the line is dead, and a slow
        // line would move in lumps of its size.
        super::rtmp::option(&l, if cfg!(windows) { 0x1002 } else { 8 }, &[16i32 << 10]);
        let line = Line { port: l.local_addr().unwrap().port(), speed: self.speed.clone(), through: self.through.clone(), ..Line::default() };
        let (speed, through, cut, down) = (line.speed.clone(), line.through.clone(), line.cut.clone(), line.down.clone());
        std::thread::spawn(move || {
            for a in l.incoming().flatten() {
                if down.load(Ordering::SeqCst) != 0 {
                    continue;
                }
                let b = TcpStream::connect(addr).unwrap();
                let born = cut.load(Ordering::SeqCst);
                for (mut from, mut to) in [(a.try_clone().unwrap(), b.try_clone().unwrap()), (b, a)] {
                    let (speed, through, cut) = (speed.clone(), through.clone(), cut.clone());
                    from.set_read_timeout(Some(Duration::from_millis(20))).unwrap();
                    std::thread::spawn(move || {
                        let mut buf = [0u8; 4096];
                        while cut.load(Ordering::SeqCst) == born {
                            let v = speed.load(Ordering::SeqCst);
                            if v == 0 {
                                std::thread::sleep(Duration::from_millis(20));
                                continue;
                            }
                            match from.read(&mut buf) {
                                Ok(0) => break,
                                Ok(n) => {
                                    if to.write_all(&buf[..n]).is_err() {
                                        break;
                                    }
                                    if v != u64::MAX {
                                        let now = Instant::now();
                                        let mut through = through.lock().unwrap();
                                        let end = through.map_or(now, |t| t.max(now - Duration::from_millis(50))) + Duration::from_secs_f64(n as f64 / v as f64);
                                        *through = Some(end);
                                        drop(through);
                                        std::thread::sleep(end.saturating_duration_since(now));
                                    }
                                }
                                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                                Err(_) => break,
                            }
                        }
                        let _ = from.shutdown(std::net::Shutdown::Both);
                        let _ = to.shutdown(std::net::Shutdown::Both);
                    });
                }
            }
        });
        line
    }
    pub fn cut(&self) {
        self.cut.fetch_add(1, Ordering::SeqCst);
    }
}
