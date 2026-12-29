//! An input overlay page (the Keystrokes plugin shows overlay.girlglock.com) draws the keys it is
//! told about over a WebSocket on this PC. This is that socket's server, speaking the page's
//! protocol (github.com/girlglock/input-overlay, wiki "Creating your own Overlay"):
//!
//!   page:   {"type":"auth","token":"..."}
//!   Glint:  {"type":"auth_response","status":"ok"}
//!   Glint:  {"event_type":"key_pressed","rawcode":87}            key_released
//!           {"event_type":"mouse_pressed","button":1,"mask":1}   mouse_released (1 left, 2 right, 3 middle, 4, 5)
//!           {"event_type":"mouse_moved","dx":3,"dy":-1}
//!           {"event_type":"mouse_wheel","rotation":-1}           -1 up, 1 down
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub struct Allow {
    pub keys: [bool; 256],
    pub buttons: u8,
    pub moves: bool,
    pub wheel: bool,
}

impl Allow {
    pub fn new(keys: &[u16], buttons: &[u8], moves: bool, wheel: bool) -> Allow {
        let mut a = Allow { keys: [false; 256], buttons: 0, moves, wheel };
        for &k in keys {
            if (1..256).contains(&k) {
                a.keys[k as usize] = true;
            }
        }
        for &b in buttons {
            if (1..=5).contains(&b) {
                a.buttons |= 1 << (b - 1);
            }
        }
        a
    }

    pub fn any_key(&self) -> bool {
        self.keys.iter().any(|k| *k)
    }

    pub fn any_mouse(&self) -> bool {
        self.buttons != 0 || self.moves || self.wheel
    }

    pub fn key(&self, code: u16) -> bool {
        (code as usize) < 256 && self.keys[code as usize]
    }

    pub fn button(&self, n: u8) -> bool {
        (1..=5).contains(&n) && self.buttons & (1 << (n - 1)) != 0
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ev {
    Key { code: u16, down: bool },
    Button { n: u8, down: bool, mask: u8 },
    Move { dx: i32, dy: i32 },
    Wheel { rotation: i8 },
}

impl Ev {
    pub fn json(&self, allow: &Allow) -> Option<String> {
        match *self {
            Ev::Key { code, down } if allow.key(code) => Some(format!("{{\"event_type\":\"{}\",\"rawcode\":{code}}}", if down { "key_pressed" } else { "key_released" })),
            Ev::Button { n, down, mask } if allow.button(n) => Some(format!("{{\"event_type\":\"{}\",\"button\":{n},\"mask\":{}}}", if down { "mouse_pressed" } else { "mouse_released" }, mask & allow.buttons)),
            Ev::Move { dx, dy } if allow.moves && (dx != 0 || dy != 0) => Some(format!("{{\"event_type\":\"mouse_moved\",\"dx\":{dx},\"dy\":{dy}}}")),
            Ev::Wheel { rotation } if allow.wheel && rotation != 0 => Some(format!("{{\"event_type\":\"mouse_wheel\",\"rotation\":{}}}", rotation.signum())),
            _ => None,
        }
    }
}

/// Mouse movement is handed on at most this often (a gaming mouse reports up to 8000 times a second).
pub const MOVE_EVERY: Duration = Duration::from_millis(8);
const MAX_CLIENTS: usize = 4;

/// The mouse's steps added up where they are read: one Move at most every MOVE_EVERY, and the
/// pending one before any other event, so the page gets them in order.
#[derive(Default)]
pub struct Moves {
    dx: i32,
    dy: i32,
    sent: Option<Instant>,
}

impl Moves {
    pub fn step(&mut self, dx: i32, dy: i32, now: Instant) -> Option<Ev> {
        self.dx = self.dx.saturating_add(dx);
        self.dy = self.dy.saturating_add(dy);
        self.due(now)
    }

    pub fn due(&mut self, now: Instant) -> Option<Ev> {
        if self.wait(now)? > Duration::ZERO {
            return None;
        }
        self.flush(now)
    }

    pub fn flush(&mut self, now: Instant) -> Option<Ev> {
        if (self.dx, self.dy) == (0, 0) {
            return None;
        }
        let ev = Ev::Move { dx: self.dx, dy: self.dy };
        (self.dx, self.dy) = (0, 0);
        self.sent = Some(now);
        Some(ev)
    }

    pub fn wait(&self, now: Instant) -> Option<Duration> {
        if (self.dx, self.dy) == (0, 0) {
            return None;
        }
        Some(self.sent.map_or(Duration::ZERO, |t| MOVE_EVERY.saturating_sub(now.duration_since(t))))
    }
}

struct Shared {
    origin: String,
    token: String,
    clients: Mutex<Vec<(u64, TcpStream)>>,
    stop: AtomicBool,
}

pub struct Feed {
    pub port: u16,
    tx: Mutex<Sender<Ev>>,
    shared: Arc<Shared>,
}

impl Feed {
    pub fn start(origin: &str, token: &str, allow: Allow) -> std::io::Result<Feed> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        let shared = Arc::new(Shared { origin: origin.trim_end_matches('/').to_ascii_lowercase(), token: token.to_string(), clients: Mutex::new(Vec::new()), stop: AtomicBool::new(false) });
        let (tx, rx) = channel::<Ev>();

        let sh = shared.clone();
        std::thread::spawn(move || {
            let mut next = 1u64;
            for conn in listener.incoming() {
                if sh.stop.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = conn else { continue };
                let id = next;
                next += 1;
                let sh = sh.clone();
                std::thread::spawn(move || serve(stream, id, sh));
            }
        });

        let sh = shared.clone();
        std::thread::spawn(move || {
            for ev in rx {
                send_all(&sh, &ev, &allow);
            }
        });
        Ok(Feed { port, tx: Mutex::new(tx), shared })
    }

    pub fn send(&self, ev: Ev) {
        let _ = self.tx.lock().unwrap().send(ev);
    }

    pub fn clients(&self) -> usize {
        self.shared.clients.lock().unwrap().len()
    }

    pub fn stop(&self) {
        if self.shared.stop.swap(true, Ordering::SeqCst) {
            return;
        }
        for (_, c) in self.shared.clients.lock().unwrap().drain(..) {
            let _ = (&c).write_all(&[0x88, 0x02, 0x03, 0xE9]); // close, 1001 "going away"
            let _ = c.shutdown(Shutdown::Both);
        }
        let _ = TcpStream::connect(("127.0.0.1", self.port)); // wakes the accept loop so it sees `stop`
    }
}

impl Drop for Feed {
    fn drop(&mut self) {
        self.stop();
    }
}

fn send_all(sh: &Shared, ev: &Ev, allow: &Allow) {
    let Some(text) = ev.json(allow) else { return };
    let frame = text_frame(&text);
    sh.clients.lock().unwrap().retain(|(_, c)| (&*c).write_all(&frame).is_ok());
}

fn text_frame(text: &str) -> Vec<u8> {
    let b = text.as_bytes();
    let mut f = Vec::with_capacity(b.len() + 4);
    f.push(0x81);
    if b.len() < 126 {
        f.push(b.len() as u8);
    } else {
        f.push(126);
        f.extend_from_slice(&(b.len().min(65535) as u16).to_be_bytes());
    }
    f.extend_from_slice(&b[..b.len().min(65535)]);
    f
}

/// One frame from the page: (opcode, payload). Pages mask what they send; an unmasked or oversized frame ends the connection.
fn read_frame(s: &mut TcpStream) -> Option<(u8, Vec<u8>)> {
    let mut h = [0u8; 2];
    s.read_exact(&mut h).ok()?;
    if h[1] & 0x80 == 0 {
        return None;
    }
    let mut len = (h[1] & 0x7F) as usize;
    if len == 126 {
        let mut b = [0u8; 2];
        s.read_exact(&mut b).ok()?;
        len = u16::from_be_bytes(b) as usize;
    } else if len == 127 {
        return None;
    }
    if len > 4096 {
        return None;
    }
    let mut mask = [0u8; 4];
    s.read_exact(&mut mask).ok()?;
    let mut data = vec![0u8; len];
    s.read_exact(&mut data).ok()?;
    for (i, b) in data.iter_mut().enumerate() {
        *b ^= mask[i % 4];
    }
    Some((h[0] & 0x0F, data))
}

fn refuse(mut s: TcpStream, status: &str) {
    let _ = s.write_all(format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").as_bytes());
}

fn auth_token(msg: &str) -> Option<String> {
    if !msg.replace(' ', "").contains("\"type\":\"auth\"") {
        return None;
    }
    let rest = &msg[msg.find("\"token\"")? + 7..];
    let rest = rest.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => out.push(chars.next()?),
            c => out.push(c),
        }
    }
    None
}

fn serve(mut s: TcpStream, id: u64, sh: Arc<Shared>) {
    let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = s.set_write_timeout(Some(Duration::from_millis(500)));
    let _ = s.set_nodelay(true);
    let mut req = Vec::new();
    let mut b = [0u8; 1];
    while !req.ends_with(b"\r\n\r\n") {
        if req.len() > 8192 || s.read_exact(&mut b).is_err() {
            return;
        }
        req.push(b[0]);
    }
    let req = String::from_utf8_lossy(&req).into_owned();
    let header = |name: &str| req.lines().skip(1).find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string()));
    let key = header("Sec-WebSocket-Key").unwrap_or_default();
    if !req.starts_with("GET ") || key.is_empty() || !header("Upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket")) {
        return refuse(s, "400 Bad Request");
    }
    if !header("Origin").is_some_and(|o| o.trim_end_matches('/').eq_ignore_ascii_case(&sh.origin)) {
        return refuse(s, "403 Forbidden");
    }
    let accept = base64(&sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes()));
    if s.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").as_bytes()).is_err() {
        return;
    }
    let said = match read_frame(&mut s) {
        Some((1, data)) => auth_token(&String::from_utf8_lossy(&data)),
        _ => None,
    };
    if said.as_deref() != Some(sh.token.as_str()) {
        let _ = s.write_all(&text_frame("{\"type\":\"auth_response\",\"status\":\"failed\",\"message\":\"invalid token\"}"));
        let _ = s.write_all(&[0x88, 0x02, 0x03, 0xF0]); // close, 1008: the page does not try again
        return;
    }
    if s.write_all(&text_frame("{\"type\":\"auth_response\",\"status\":\"ok\"}")).is_err() {
        return;
    }
    let Ok(out) = s.try_clone() else { return };
    {
        let mut clients = sh.clients.lock().unwrap();
        if sh.stop.load(Ordering::SeqCst) || clients.len() >= MAX_CLIENTS {
            return;
        }
        clients.push((id, out));
    }
    let _ = s.set_read_timeout(None);
    loop {
        match read_frame(&mut s) {
            Some((0x9, data)) => {
                let mut pong = vec![0x8A, data.len().min(125) as u8];
                pong.extend_from_slice(&data[..data.len().min(125)]);
                let clients = sh.clients.lock().unwrap();
                if let Some((_, c)) = clients.iter().find(|(i, _)| *i == id) {
                    let _ = (&*c).write_all(&pong);
                }
            }
            Some((0x8, _)) | None => break,
            Some(_) => {}
        }
    }
    sh.clients.lock().unwrap().retain(|(i, _)| *i != id);
    let _ = s.shutdown(Shutdown::Both);
}

/// SHA-1, for the WebSocket handshake's answer (RFC 6455). Not used for anything secret.
fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in msg.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([block[i * 4], block[i * 4 + 1], block[i * 4 + 2], block[i * 4 + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e]) {
            *x = x.wrapping_add(y);
        }
    }
    let mut out = [0u8; 20];
    for (i, x) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&x.to_be_bytes());
    }
    out
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://overlay.girlglock.com";

    fn feed() -> Feed {
        Feed::start(ORIGIN, "tok123", Allow::new(&[87, 65, 83, 68], &[1], true, true)).unwrap()
    }

    fn connect(port: u16, origin: &str) -> (String, TcpStream) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        s.write_all(format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: {origin}\r\n\r\n").as_bytes()).unwrap();
        let mut head = Vec::new();
        let mut b = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") && s.read_exact(&mut b).is_ok() {
            head.push(b[0]);
        }
        (String::from_utf8_lossy(&head).into_owned(), s)
    }

    fn say(s: &mut TcpStream, text: &str) {
        let mask = [7u8, 11, 13, 17];
        let mut f = vec![0x81, 0x80 | text.len() as u8];
        f.extend_from_slice(&mask);
        f.extend(text.bytes().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        s.write_all(&f).unwrap();
    }

    fn hear(s: &mut TcpStream) -> Option<(u8, String)> {
        let mut h = [0u8; 2];
        s.read_exact(&mut h).ok()?;
        let mut len = (h[1] & 0x7F) as usize;
        if len == 126 {
            let mut b = [0u8; 2];
            s.read_exact(&mut b).ok()?;
            len = u16::from_be_bytes(b) as usize;
        }
        let mut data = vec![0u8; len];
        s.read_exact(&mut data).ok()?;
        Some((h[0] & 0x0F, String::from_utf8_lossy(&data).into_owned()))
    }

    fn wait_clients(f: &Feed, n: usize) {
        let t = Instant::now();
        while f.clients() != n && t.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(f.clients(), n);
    }

    #[test]
    fn handshake_answer_is_rfc_6455s() {
        assert_eq!(base64(&sha1(b"dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11")), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
        assert_eq!(base64(b"a"), "YQ==");
        assert_eq!(base64(b"ab"), "YWI=");
    }

    #[test]
    fn the_overlay_page_gets_what_it_shows_and_nothing_else() {
        let f = feed();
        let (head, mut s) = connect(f.port, ORIGIN);
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(head.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="));
        say(&mut s, "{\"type\":\"auth\",\"token\":\"tok123\"}");
        assert_eq!(hear(&mut s).unwrap().1, "{\"type\":\"auth_response\",\"status\":\"ok\"}");
        wait_clients(&f, 1);
        f.send(Ev::Key { code: 80, down: true });
        f.send(Ev::Button { n: 2, down: true, mask: 2 });
        f.send(Ev::Key { code: 87, down: true });
        f.send(Ev::Button { n: 1, down: true, mask: 3 });
        f.send(Ev::Move { dx: 2, dy: 1 });
        f.send(Ev::Move { dx: 3, dy: -4 });
        f.send(Ev::Wheel { rotation: -1 });
        f.send(Ev::Key { code: 87, down: false });
        assert_eq!(hear(&mut s).unwrap().1, "{\"event_type\":\"key_pressed\",\"rawcode\":87}");
        assert_eq!(hear(&mut s).unwrap().1, "{\"event_type\":\"mouse_pressed\",\"button\":1,\"mask\":1}");
        let mut moved = (0, 0);
        loop {
            let (_, t) = hear(&mut s).unwrap();
            if t.contains("mouse_moved") {
                let n = |k: &str| t.split(&format!("\"{k}\":")).nth(1).unwrap().trim_end_matches('}').split(',').next().unwrap().parse::<i32>().unwrap();
                moved = (moved.0 + n("dx"), moved.1 + n("dy"));
            } else {
                assert_eq!(t, "{\"event_type\":\"mouse_wheel\",\"rotation\":-1}");
                break;
            }
        }
        assert_eq!(moved, (5, -3));
        assert_eq!(hear(&mut s).unwrap().1, "{\"event_type\":\"key_released\",\"rawcode\":87}");
        s.write_all(&[0x89, 0x80, 1, 2, 3, 4]).unwrap();
        assert_eq!(hear(&mut s).unwrap().0, 0xA);
        s.write_all(&[0x88, 0x80, 1, 2, 3, 4]).unwrap();
        wait_clients(&f, 0);
    }

    #[test]
    fn another_site_or_a_wrong_token_is_turned_away() {
        let f = feed();
        let (head, _s) = connect(f.port, "https://evil.example");
        assert!(head.starts_with("HTTP/1.1 403"), "{head}");
        let (head, _s) = connect(f.port, "https://overlay.girlglock.com.evil.example");
        assert!(head.starts_with("HTTP/1.1 403"), "{head}");
        let (head, mut s) = connect(f.port, ORIGIN);
        assert!(head.starts_with("HTTP/1.1 101"));
        say(&mut s, "{\"type\":\"auth\",\"token\":\"guess\"}");
        assert!(hear(&mut s).unwrap().1.contains("\"failed\""));
        assert_eq!(hear(&mut s).unwrap().0, 0x8);
        let (_, mut quiet) = connect(f.port, ORIGIN);
        f.send(Ev::Key { code: 87, down: true });
        quiet.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        assert!(hear(&mut quiet).is_none());
        assert_eq!(f.clients(), 0);
    }

    #[test]
    fn stopping_closes_the_page_and_the_port() {
        let f = feed();
        let (_, mut s) = connect(f.port, ORIGIN);
        say(&mut s, "{\"type\":\"auth\", \"token\": \"tok123\"}");
        hear(&mut s).unwrap();
        wait_clients(&f, 1);
        let port = f.port;
        drop(f);
        assert_eq!(hear(&mut s).map(|x| x.0), Some(0x8));
        std::thread::sleep(Duration::from_millis(100));
        let gone = match TcpStream::connect(("127.0.0.1", port)) {
            Err(_) => true,
            Ok(mut c) => {
                c.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
                let _ = c.write_all(b"GET / HTTP/1.1\r\n\r\n");
                c.read(&mut [0u8; 1]).map(|n| n == 0).unwrap_or(true)
            }
        };
        assert!(gone);
    }

    #[test]
    fn a_fast_mouse_is_handed_on_once_every_8_ms_and_adds_up() {
        let t0 = Instant::now();
        let mut m = Moves::default();
        let mut out = Vec::new();
        let mut sum = (0, 0);
        for i in 0..8000u32 {
            let at = t0 + Duration::from_micros(125 * i as u64);
            sum = (sum.0 + 1, sum.1 - 2);
            out.extend(m.step(1, -2, at).map(|e| (at, e)));
            out.extend(m.due(at).map(|e| (at, e)));
        }
        let end = t0 + Duration::from_secs(1);
        let left = m.wait(end).unwrap();
        assert!(left <= MOVE_EVERY, "the last steps go out within {MOVE_EVERY:?}, not {left:?}");
        out.extend(m.due(end + left).map(|e| (end + left, e)));
        assert!(m.wait(end + left).is_none() && m.due(end + left).is_none());
        assert!((120..=126).contains(&out.len()), "{} hand-overs for 8000 reports in a second", out.len());
        assert!(out.windows(2).all(|w| w[1].0.duration_since(w[0].0) >= MOVE_EVERY));
        let total = out.iter().fold((0, 0), |a, (_, e)| match e {
            Ev::Move { dx, dy } => (a.0 + dx, a.1 + dy),
            _ => a,
        });
        assert_eq!(total, sum);
    }

    #[test]
    fn a_move_after_a_quiet_spell_goes_at_once_and_one_close_behind_waits() {
        let t0 = Instant::now();
        let mut m = Moves::default();
        assert_eq!(m.wait(t0), None);
        assert_eq!(m.step(3, 4, t0), Some(Ev::Move { dx: 3, dy: 4 }));
        assert_eq!(m.step(1, 1, t0 + Duration::from_millis(2)), None);
        assert_eq!(m.wait(t0 + Duration::from_millis(2)), Some(Duration::from_millis(6)));
        assert_eq!(m.due(t0 + Duration::from_millis(7)), None);
        assert_eq!(m.due(t0 + Duration::from_millis(8)), Some(Ev::Move { dx: 1, dy: 1 }));
        assert_eq!(m.step(5, 0, t0 + Duration::from_millis(100)), Some(Ev::Move { dx: 5, dy: 0 }));
        assert_eq!(m.step(2, -2, t0 + Duration::from_millis(101)), None);
        assert_eq!(m.step(-2, 2, t0 + Duration::from_millis(102)), None);
        assert_eq!(m.wait(t0 + Duration::from_millis(102)), None, "steps that cancel out leave nothing to send");
        assert_eq!(m.step(i32::MAX, 0, t0 + Duration::from_millis(103)), None);
        assert_eq!(m.step(i32::MAX, 0, t0 + Duration::from_millis(104)), None);
        assert_eq!(m.due(t0 + Duration::from_millis(108)), Some(Ev::Move { dx: i32::MAX, dy: 0 }));
    }

    #[test]
    fn the_pending_move_goes_before_a_key_or_button() {
        let t0 = Instant::now();
        let mut m = Moves::default();
        let mut sent = Vec::new();
        let mut send = |ev: Ev, m: &mut Moves, at: Instant| match ev {
            Ev::Move { dx, dy } => sent.extend(m.step(dx, dy, at)),
            other => {
                sent.extend(m.flush(at));
                sent.push(other);
            }
        };
        send(Ev::Move { dx: 1, dy: 0 }, &mut m, t0);
        send(Ev::Move { dx: 2, dy: 0 }, &mut m, t0 + Duration::from_millis(1));
        send(Ev::Button { n: 1, down: true, mask: 1 }, &mut m, t0 + Duration::from_millis(2));
        send(Ev::Move { dx: 4, dy: 0 }, &mut m, t0 + Duration::from_millis(3));
        send(Ev::Key { code: 87, down: true }, &mut m, t0 + Duration::from_millis(4));
        send(Ev::Wheel { rotation: 1 }, &mut m, t0 + Duration::from_millis(5));
        assert_eq!(
            sent,
            vec![Ev::Move { dx: 1, dy: 0 }, Ev::Move { dx: 2, dy: 0 }, Ev::Button { n: 1, down: true, mask: 1 }, Ev::Move { dx: 4, dy: 0 }, Ev::Key { code: 87, down: true }, Ev::Wheel { rotation: 1 }]
        );
        assert_eq!(m.wait(t0 + Duration::from_millis(5)), None);
    }

    #[test]
    fn the_token_is_read_from_the_auth_message() {
        assert_eq!(auth_token("{\"type\":\"auth\",\"token\":\"a\\\"b\"}").as_deref(), Some("a\"b"));
        assert_eq!(auth_token("{\"token\":\"x\",\"type\":\"auth\"}").as_deref(), Some("x"));
        assert_eq!(auth_token("{\"type\":\"hello\",\"token\":\"x\"}"), None);
        assert_eq!(auth_token("{\"type\":\"auth\"}"), None);
    }
}
