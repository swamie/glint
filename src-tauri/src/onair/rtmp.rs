//! An RTMP connection that only publishes. Written from Adobe's specification and the behaviour of the platforms'
//! servers. Unlike an ffmpeg at the end of a pipe it says why it failed, and it decides itself whether the server
//! hears that the stream is over.
use super::retry::Why;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::mpsc;
use std::time::{Duration, Instant};

const CHUNK: usize = 4096;
const LOOK_UP: Duration = Duration::from_secs(5);
const REACH: Duration = Duration::from_secs(5);
const AGREE: Duration = Duration::from_secs(10);

pub type Fail = (Why, String);

/// Where to send to. The key never appears in a message or a log.
#[derive(Clone, PartialEq)]
pub struct Target {
    pub tls: bool,
    pub host: String,
    pub port: u16,
    pub app: String,
    pub key: String,
}

impl std::fmt::Debug for Target {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}://{}:{}/…", if self.tls { "rtmps" } else { "rtmp" }, self.host, self.port)
    }
}

impl Target {
    /// `None` for anything this connection cannot do: another protocol, or a server that wants a name and a password.
    pub fn new(server: &str, key: &str) -> Option<Target> {
        let (scheme, rest) = server.trim().split_once("://")?;
        let tls = match scheme.to_ascii_lowercase().as_str() {
            "rtmp" => false,
            "rtmps" => true,
            _ => return None,
        };
        let (place, app) = rest.split_once('/').unwrap_or((rest, ""));
        if place.contains('@') || key.trim().is_empty() {
            return None;
        }
        let (host, port) = match place.strip_prefix('[').and_then(|p| p.split_once(']')) {
            Some((host, port)) => (host, port.strip_prefix(':').unwrap_or("")),
            None => place.split_once(':').unwrap_or((place, "")),
        };
        let port = if port.is_empty() { if tls { 443 } else { 1935 } } else { port.parse().ok()? };
        (!host.is_empty()).then(|| Target { tls, host: host.into(), port, app: app.trim_end_matches('/').into(), key: key.trim().into() })
    }

    fn address(&self) -> String {
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        let port = if self.port == if self.tls { 443 } else { 1935 } { String::new() } else { format!(":{}", self.port) };
        format!("{}://{host}{port}/{}", if self.tls { "rtmps" } else { "rtmp" }, self.app)
    }

    /// The server's words without the key in them.
    fn clean(&self, said: &str) -> String {
        let bare = self.key.split('?').next().unwrap_or(&self.key);
        let mut s = said.replace(&self.key, "…");
        if bare.len() >= 4 {
            s = s.replace(bare, "…");
        }
        s.chars().filter(|c| !c.is_control()).take(200).collect()
    }
}

/// What the picture and the sound are, for the server's own information.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct About {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub kbps: u32,
    pub program: String,
}

pub trait Wire: Read + Write + Send {
    fn socket(&self) -> &TcpStream;
}
impl Wire for TcpStream {
    fn socket(&self) -> &TcpStream {
        self
    }
}

pub struct Conn {
    wire: Box<dyn Wire>,
    target: Target,
    out: Vec<u8>,
    sent: usize,
    pub total: u64,
    got: Vec<u8>,
    received: u32,
    acked: u32,
    window: u32,
    their_chunk: usize,
    incoming: Vec<Chunk>,
    stream: f64,
    last_moved: Instant,
    first_time: Option<i64>,
}

#[derive(Default)]
struct Chunk {
    id: u32,
    len: usize,
    kind: u8,
    long_time: bool,
    body: Vec<u8>,
}

struct Message {
    kind: u8,
    body: Vec<u8>,
}

fn quiet(e: &io::Error) -> bool {
    matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted)
}

/// How long each server takes to answer, in milliseconds, asked at the same time. `None`: not within two seconds.
pub fn times(hosts: Vec<String>) -> Vec<Option<u32>> {
    let ask = |host: String| {
        std::thread::spawn(move || {
            let ask = |at: &SocketAddr| {
                let began = Instant::now();
                TcpStream::connect_timeout(at, Duration::from_secs(2)).ok().map(|_| began.elapsed().as_millis() as u32)
            };
            // The first answer also wakes the way there.
            let (at, first) = in_turn(look_up(&host, 443).ok()?).into_iter().find_map(|at| Some((at, ask(&at)?)))?;
            (0..2).filter_map(|_| ask(&at)).chain([first]).min()
        })
    };
    let asked: Vec<_> = hosts.into_iter().map(ask).collect();
    asked.into_iter().map(|t| t.join().ok().flatten()).collect()
}

fn look_up(host: &str, port: u16) -> Result<Vec<SocketAddr>, Fail> {
    let (tx, rx) = mpsc::channel();
    let place = (host.to_string(), port);
    // Windows can take half a minute to say that there is no internet. The answer is not waited for that long.
    std::thread::spawn(move || {
        let _ = tx.send(place.to_socket_addrs().map(|a| a.collect::<Vec<_>>()));
    });
    match rx.recv_timeout(LOOK_UP) {
        Ok(Ok(all)) if !all.is_empty() => Ok(all),
        Ok(Err(e)) => Err((Why::Dns, e.to_string())),
        _ => Err((Why::Dns, "the server's name was not found".into())),
    }
}

/// Every second address of the other kind: a broken IPv6 must not cost the whole time.
fn in_turn(all: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let (six, four): (Vec<_>, Vec<_>) = all.into_iter().partition(|a| a.is_ipv6());
    let mut out = Vec::new();
    for i in 0..six.len().max(four.len()).min(2) {
        out.extend(four.get(i));
        out.extend(six.get(i));
    }
    out
}

impl Conn {
    /// Connects and publishes. `going` says no when nobody wants the answer any more.
    pub fn open(target: &Target, about: &About, going: &dyn Fn() -> bool) -> Result<Conn, Fail> {
        let mut c = Conn::dial(target, about, going)?;
        c.publish(Instant::now() + AGREE, about, going)?;
        Ok(c)
    }

    /// Up to the point where both speak RTMP. The server has not seen the key yet.
    pub fn dial(target: &Target, about: &About, going: &dyn Fn() -> bool) -> Result<Conn, Fail> {
        let mut last = (Why::Unreachable, "the server does not answer".to_string());
        let mut socket = None;
        for at in in_turn(look_up(&target.host, target.port)?) {
            if !going() {
                return Err(last);
            }
            match TcpStream::connect_timeout(&at, REACH) {
                Ok(s) => {
                    socket = Some(s);
                    break;
                }
                Err(e) => last.1 = e.to_string(),
            }
        }
        let socket = socket.ok_or(last)?;
        let _ = socket.set_nodelay(true);
        // Half a second of the stream. What lies in the system's own buffer is delay that nothing can drop any more, and
        // a large one hides for seconds that the line is dead.
        let half = (about.kbps * 1000 / 8 / 2).clamp(128 << 10, 2 << 20) as i32;
        // Linux makes it twice as large.
        option(&socket, if cfg!(windows) { 0x1001 } else { 7 }, &[if cfg!(windows) { half } else { half / 2 }]);
        let _ = socket.set_read_timeout(Some(AGREE));
        let _ = socket.set_write_timeout(Some(AGREE));
        let wire: Box<dyn Wire> = if target.tls { tls(&target.host, socket)? } else { Box::new(socket) };
        wire.socket().set_nonblocking(true).map_err(|e| (Why::Unreachable, e.to_string()))?;
        let mut c = Conn { wire, target: target.clone(), out: Vec::new(), sent: 0, total: 0, got: Vec::new(), received: 0, acked: 0, window: 2_500_000, their_chunk: 128, incoming: Vec::new(), stream: 1.0, last_moved: Instant::now(), first_time: None };
        c.handshake(Instant::now() + AGREE, going)?;
        Ok(c)
    }

    fn handshake(&mut self, until: Instant, going: &dyn Fn() -> bool) -> Result<(), Fail> {
        let mut hello = vec![3u8];
        hello.extend_from_slice(&[0; 8]);
        let mut n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64) | 1;
        hello.extend(std::iter::repeat_with(|| {
            n = n.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (n >> 33) as u8
        }).take(1528));
        self.out = hello;
        self.wait_for(until, going, Why::Unreachable, |c| (c.got.len() >= 1 + 1536 * 2).then_some(()))?;
        if self.got[0] != 3 {
            return Err((Why::Strange, "the server does not speak RTMP".into()));
        }
        let answer = self.got[1..1 + 1536].to_vec();
        self.got.drain(..1 + 1536 * 2);
        self.out.extend_from_slice(&answer);
        Ok(())
    }

    fn publish(&mut self, until: Instant, about: &About, going: &dyn Fn() -> bool) -> Result<(), Fail> {
        self.message(2, 1, 0, 0, &(CHUNK as u32).to_be_bytes());
        let url = self.target.address();
        let mut a = Amf::default();
        a.text("connect").number(1.0).open();
        a.key("app").text(&self.target.app.clone()).key("type").text("nonprivate");
        a.key("flashVer").text(&format!("FMLE/3.0 (compatible; {})", about.program)).key("tcUrl").text(&url).close();
        self.message(3, 20, 0, 0, &a.0);
        self.answer(until, going, 1.0, Why::Unreachable)?;

        let key = self.target.key.clone();
        for (n, name) in [(2.0, "releaseStream"), (3.0, "FCPublish")] {
            let mut a = Amf::default();
            a.text(name).number(n).null().text(&key);
            self.message(3, 20, 0, 0, &a.0);
        }
        let mut a = Amf::default();
        a.text("createStream").number(4.0).null();
        self.message(3, 20, 0, 0, &a.0);
        let answer = self.answer(until, going, 4.0, Why::HungUp)?;
        self.stream = answer.iter().rev().find_map(|v| if let Value::Number(n) = v { Some(*n) } else { None }).unwrap_or(1.0);

        let mut a = Amf::default();
        a.text("publish").number(5.0).null().text(&key).text("live");
        self.message(4, 20, self.stream as u32, 0, &a.0);
        self.wait_for(until, going, Why::HungUp, |c| {
            while let Some(m) = c.next_message() {
                if let Some(said) = c.heard(&m).transpose() {
                    return Some(said);
                }
            }
            None
        })??;

        let mut a = Amf::default();
        a.text("@setDataFrame").text("onMetaData").list(12);
        for (k, v) in [("width", about.width), ("height", about.height), ("framerate", about.fps), ("videodatarate", about.kbps), ("videocodecid", 7), ("audiodatarate", 160), ("audiosamplerate", 48_000), ("audiosamplesize", 16), ("audiocodecid", 10)] {
            a.key(k).number(v as f64);
        }
        a.key("stereo").yes().key("encoder").text(&about.program).close();
        self.message(4, 18, self.stream as u32, 0, &a.0);
        self.last_moved = Instant::now();
        Ok(())
    }

    /// `Some(())` once the server takes the stream.
    fn heard(&mut self, m: &Message) -> Result<Option<()>, Fail> {
        if !matches!(m.kind, 20 | 17) {
            return Ok(None);
        }
        let v = values(if m.kind == 17 { m.body.get(1..).unwrap_or(&[]) } else { &m.body });
        let name = v.first().and_then(Value::as_text).unwrap_or("");
        let info = v.iter().rev().find_map(|x| if let Value::Object(o) = x { Some(o) } else { None });
        let get = |k: &str| info.and_then(|o| o.iter().find(|(n, _)| n == k)).and_then(|(_, x)| x.as_text()).unwrap_or("").to_string();
        let (code, level, text) = (get("code"), get("level"), get("description"));
        let bad = level == "error" || ["BadName", "Rejected", "Unauthorized", "Denied", "Failed"].iter().any(|w| code.contains(w)) || (name == "_error" && v.get(1).and_then(Value::as_number) == Some(5.0));
        if bad {
            let said = self.target.clean(if text.is_empty() { &code } else { &text });
            return Err((Why::Refused, said));
        }
        Ok((name == "onStatus" && code == "NetStream.Publish.Start").then_some(()))
    }

    fn answer(&mut self, until: Instant, going: &dyn Fn() -> bool, to: f64, hung_up: Why) -> Result<Vec<Value>, Fail> {
        self.wait_for(until, going, hung_up, |c| {
            while let Some(m) = c.next_message() {
                if m.kind != 20 {
                    continue;
                }
                let v = values(&m.body);
                let name = v.first().and_then(Value::as_text).unwrap_or("").to_string();
                match (name.as_str(), v.get(1).and_then(Value::as_number)) {
                    ("_result", Some(n)) if n == to => return Some(Ok(v)),
                    ("_error", Some(n)) if n == to => {
                        let text = v.iter().find_map(|x| if let Value::Object(o) = x { o.iter().find(|(k, _)| k == "description").and_then(|(_, d)| d.as_text()) } else { None }).unwrap_or("the server said no");
                        return Some(Err((Why::Refused, c.target.clean(text))));
                    }
                    _ => {}
                }
            }
            None
        })?
    }

    /// Moves bytes until `done` has something, and gives up when the server hangs up or time is over.
    fn wait_for<T>(&mut self, until: Instant, going: &dyn Fn() -> bool, hung_up: Why, mut done: impl FnMut(&mut Conn) -> Option<T>) -> Result<T, Fail> {
        loop {
            let moved = self.turn(hung_up);
            if let Some(v) = done(self) {
                return Ok(v);
            }
            if !moved? {
                if !going() || Instant::now() > until {
                    return Err((Why::Unreachable, "the server does not answer".into()));
                }
                std::thread::sleep(Duration::from_millis(4));
            }
        }
    }

    /// Sends and reads what it can without waiting. False when there was nothing to do.
    fn turn(&mut self, hung_up: Why) -> Result<bool, Fail> {
        let mut moved = false;
        while self.sent < self.out.len() {
            match self.wire.write(&self.out[self.sent..]) {
                Ok(0) => return Err((hung_up, "the server closed the connection".into())),
                Ok(n) => {
                    self.sent += n;
                    self.total += n as u64;
                    self.last_moved = Instant::now();
                    moved = true;
                }
                Err(e) if quiet(&e) => break,
                Err(e) => {
                    // What it said last is often still there to be read, and it is the reason.
                    let _ = self.read(hung_up);
                    return Err((hung_up, e.to_string()));
                }
            }
        }
        if self.sent == self.out.len() {
            self.out.clear();
            self.sent = 0;
            let _ = self.wire.flush();
        }
        Ok(self.read(hung_up)? || moved)
    }

    fn read(&mut self, hung_up: Why) -> Result<bool, Fail> {
        let mut buf = [0u8; 8192];
        let mut moved = false;
        loop {
            match self.wire.read(&mut buf) {
                Ok(0) => return if moved { Ok(true) } else { Err((hung_up, "the server closed the connection".into())) },
                Ok(n) => {
                    self.got.extend_from_slice(&buf[..n]);
                    self.received = self.received.wrapping_add(n as u32);
                    moved = true;
                    if self.received.wrapping_sub(self.acked) >= self.window / 2 {
                        self.acked = self.received;
                        self.message(2, 3, 0, 0, &self.received.to_be_bytes());
                    }
                }
                Err(e) if quiet(&e) => return Ok(moved),
                Err(e) => return if moved { Ok(true) } else { Err((hung_up, e.to_string())) },
            }
        }
    }

    /// One turn while the stream runs: sends, answers pings, and notices when the server is gone or says no.
    pub fn turn_live(&mut self, stall: Duration) -> Result<bool, Fail> {
        let moved = self.turn(Why::Closed);
        while let Some(m) = self.next_message() {
            self.heard(&m)?;
        }
        let moved = moved?;
        if !self.idle() && self.last_moved.elapsed() > stall {
            return Err((Why::Stalled, "the connection carries nothing any more".into()));
        }
        Ok(moved)
    }

    /// Everything given to it has left.
    pub fn idle(&self) -> bool {
        self.out.is_empty()
    }

    /// A picture or a sound, as the body of an FLV tag. Times start at zero with the first one.
    pub fn send(&mut self, kind: u8, time: i64, body: &[u8]) {
        let first = *self.first_time.get_or_insert(time);
        if self.idle() {
            self.last_moved = Instant::now();
        }
        let id = if kind == 8 { 5 } else { 6 };
        self.message(id, kind, self.stream as u32, (time - first).max(0) as u32, body);
    }

    fn message(&mut self, id: u8, kind: u8, stream: u32, time: u32, body: &[u8]) {
        let short = time.min(0xFF_FFFF);
        self.out.push(id);
        self.out.extend_from_slice(&short.to_be_bytes()[1..]);
        self.out.extend_from_slice(&(body.len() as u32).to_be_bytes()[1..]);
        self.out.push(kind);
        self.out.extend_from_slice(&stream.to_le_bytes());
        let long = |out: &mut Vec<u8>| {
            if short == 0xFF_FFFF {
                out.extend_from_slice(&time.to_be_bytes());
            }
        };
        long(&mut self.out);
        // The first message goes out before the server knows the larger size.
        let size = if kind == 1 { 128 } else { CHUNK };
        for (i, part) in body.chunks(size).enumerate() {
            if i > 0 {
                self.out.push(0xC0 | id);
                long(&mut self.out);
            }
            self.out.extend_from_slice(part);
        }
    }

    fn next_message(&mut self) -> Option<Message> {
        loop {
            let m = self.chunk()?;
            match (m.kind, m.body.get(..4).and_then(|b| b.try_into().ok()).map(u32::from_be_bytes)) {
                (1, Some(n)) => self.their_chunk = (n as usize & 0x7FFF_FFFF).clamp(1, 1 << 24),
                (5, Some(n)) => self.window = n.max(1024),
                (6, Some(_)) => {}
                (4, _) if m.body.starts_with(&[0, 6]) => {
                    let mut pong = m.body.clone();
                    pong[1] = 7;
                    self.message(2, 4, 0, 0, &pong);
                }
                _ => return Some(m),
            }
        }
    }

    /// `None`: not enough bytes for a whole message yet.
    fn chunk(&mut self) -> Option<Message> {
        loop {
            let b = &self.got;
            let first = *b.first()?;
            let (id, mut at) = match first & 0x3F {
                0 => (*b.get(1)? as u32 + 64, 2),
                1 => (*b.get(1)? as u32 + *b.get(2)? as u32 * 256 + 64, 3),
                n => (n as u32, 1),
            };
            let form = first >> 6;
            let known = self.incoming.iter().position(|c| c.id == id);
            let head = b.get(at..at + [11, 7, 3, 0][form as usize])?;
            at += head.len();
            let (mut len, mut kind, mut long) = known.map_or((0, 0, false), |i| (self.incoming[i].len, self.incoming[i].kind, self.incoming[i].long_time));
            if form < 3 {
                long = head[..3] == [0xFF; 3];
            }
            if form < 2 {
                len = u32::from_be_bytes([0, head[3], head[4], head[5]]) as usize;
                kind = head[6];
            }
            if long {
                b.get(at..at + 4)?;
                at += 4;
            }
            let had = known.map_or(0, |i| self.incoming[i].body.len());
            let part = (len - had.min(len)).min(self.their_chunk);
            let body = b.get(at..at + part)?.to_vec();
            self.got.drain(..at + part);
            let i = known.unwrap_or_else(|| {
                self.incoming.push(Chunk { id, ..Chunk::default() });
                self.incoming.len() - 1
            });
            let c = &mut self.incoming[i];
            (c.len, c.kind, c.long_time) = (len, kind, long);
            c.body.extend_from_slice(&body);
            if c.body.len() >= c.len {
                return Some(Message { kind: c.kind, body: std::mem::take(&mut c.body) });
            }
        }
    }

    /// The player ends the stream: the server is told, and shows it as over at once.
    pub fn end(mut self) {
        let key = self.target.key.clone();
        let mut a = Amf::default();
        a.text("FCUnpublish").number(6.0).null().text(&key);
        self.message(3, 20, 0, 0, &a.0);
        let mut a = Amf::default();
        a.text("deleteStream").number(7.0).null().number(self.stream);
        self.message(3, 20, 0, 0, &a.0);
        let until = Instant::now() + Duration::from_secs(3);
        while !self.idle() && Instant::now() < until && self.turn(Why::Closed).is_ok() {
            std::thread::sleep(Duration::from_millis(4));
        }
        let _ = self.wire.socket().shutdown(std::net::Shutdown::Write);
        // Until the server has read it all, or it could be lost with the socket.
        let mut rest = [0u8; 1024];
        let until = Instant::now() + Duration::from_secs(1);
        while Instant::now() < until {
            match self.wire.read(&mut rest) {
                Ok(0) => break,
                Err(e) if !quiet(&e) => break,
                Err(_) => std::thread::sleep(Duration::from_millis(10)),
                Ok(_) => {}
            }
        }
    }

    /// Everything else: a drop, a crash, a restart. The connection is torn off, so that the server takes it for
    /// what it is and holds the stream for as long as it does that.
    pub fn tear(self) {
        torn_off(self.wire.socket());
    }
}

/// Closes with a reset instead of a goodbye.
fn torn_off(s: &TcpStream) {
    #[cfg(windows)]
    let on: [u16; 2] = [1, 0];
    #[cfg(not(windows))]
    let on: [i32; 2] = [1, 0];
    option(s, if cfg!(windows) { 0x80 } else { 13 }, &on);
}

#[cfg(windows)]
pub(super) fn option<T>(s: &impl std::os::windows::io::AsRawSocket, name: i32, value: &[T]) {
    #[link(name = "ws2_32")]
    extern "system" {
        fn setsockopt(s: usize, level: i32, name: i32, value: *const u8, len: i32) -> i32;
    }
    const SOL_SOCKET: i32 = 0xFFFF;
    unsafe { setsockopt(s.as_raw_socket() as usize, SOL_SOCKET, name, value.as_ptr().cast(), std::mem::size_of_val(value) as i32) };
}
#[cfg(not(windows))]
pub(super) fn option<T>(s: &impl std::os::fd::AsRawFd, name: i32, value: &[T]) {
    extern "C" {
        fn setsockopt(fd: i32, level: i32, name: i32, value: *const u8, len: u32) -> i32;
    }
    const SOL_SOCKET: i32 = 1;
    unsafe { setsockopt(s.as_raw_fd(), SOL_SOCKET, name, value.as_ptr().cast(), std::mem::size_of_val(value) as u32) };
}

#[cfg(windows)]
struct Secure(schannel::tls_stream::TlsStream<TcpStream>);
#[cfg(windows)]
impl Read for Secure {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        self.0.read(b)
    }
}
#[cfg(windows)]
impl Write for Secure {
    fn write(&mut self, b: &[u8]) -> io::Result<usize> {
        self.0.write(b)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}
#[cfg(windows)]
impl Wire for Secure {
    fn socket(&self) -> &TcpStream {
        self.0.get_ref()
    }
}

/// With the certificates and the encryption of Windows itself.
#[cfg(windows)]
fn tls(host: &str, socket: TcpStream) -> Result<Box<dyn Wire>, Fail> {
    use schannel::{schannel_cred::{Direction, SchannelCred}, tls_stream};
    let bad = |e: String| (Why::Tls, e);
    let cred = SchannelCred::builder().acquire(Direction::Outbound).map_err(|e| bad(e.to_string()))?;
    match tls_stream::Builder::new().domain(host).connect(cred, socket) {
        Ok(s) => Ok(Box::new(Secure(s))),
        Err(schannel::tls_stream::HandshakeError::Failure(e)) => Err(bad(e.to_string())),
        Err(_) => Err(bad("the server did not finish the encrypted greeting".into())),
    }
}
#[cfg(not(windows))]
fn tls(_: &str, _: TcpStream) -> Result<Box<dyn Wire>, Fail> {
    Err((Why::Tls, "encrypted connections are only made on Windows".into()))
}

#[derive(Default)]
struct Amf(Vec<u8>);
impl Amf {
    fn text(&mut self, s: &str) -> &mut Self {
        self.0.push(2);
        self.key(s)
    }
    fn key(&mut self, s: &str) -> &mut Self {
        let s = &s.as_bytes()[..s.len().min(u16::MAX as usize)];
        self.0.extend_from_slice(&(s.len() as u16).to_be_bytes());
        self.0.extend_from_slice(s);
        self
    }
    fn number(&mut self, n: f64) -> &mut Self {
        self.0.push(0);
        self.0.extend_from_slice(&n.to_be_bytes());
        self
    }
    fn yes(&mut self) -> &mut Self {
        self.0.extend_from_slice(&[1, 1]);
        self
    }
    fn null(&mut self) -> &mut Self {
        self.0.push(5);
        self
    }
    fn open(&mut self) -> &mut Self {
        self.0.push(3);
        self
    }
    fn list(&mut self, n: u32) -> &mut Self {
        self.0.push(8);
        self.0.extend_from_slice(&n.to_be_bytes());
        self
    }
    fn close(&mut self) -> &mut Self {
        self.0.extend_from_slice(&[0, 0, 9]);
        self
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Value {
    Number(f64),
    Text(String),
    Object(Vec<(String, Value)>),
    Other,
}
impl Value {
    pub(super) fn as_text(&self) -> Option<&str> {
        if let Value::Text(s) = self { Some(s) } else { None }
    }
    pub(super) fn as_number(&self) -> Option<f64> {
        if let Value::Number(n) = self { Some(*n) } else { None }
    }
}

pub(super) fn values(mut b: &[u8]) -> Vec<Value> {
    let mut out = Vec::new();
    while let Some(v) = value(&mut b, 0) {
        out.push(v);
    }
    out
}

fn value(b: &mut &[u8], deep: u8) -> Option<Value> {
    fn take<'a>(b: &mut &'a [u8], n: usize) -> Option<&'a [u8]> {
        let (a, rest) = b.split_at_checked(n)?;
        *b = rest;
        Some(a)
    }
    let text = |b: &mut &[u8]| {
        let n = u16::from_be_bytes(take(b, 2)?.try_into().ok()?) as usize;
        Some(String::from_utf8_lossy(take(b, n)?).into_owned())
    };
    Some(match take(b, 1)?[0] {
        0 => Value::Number(f64::from_be_bytes(take(b, 8)?.try_into().ok()?)),
        1 => {
            take(b, 1)?;
            Value::Other
        }
        2 => Value::Text(text(b)?),
        kind @ (3 | 8) if deep < 8 => {
            if kind == 8 {
                take(b, 4)?;
            }
            let mut all = Vec::new();
            loop {
                let k = text(b)?;
                if k.is_empty() && b.first() == Some(&9) {
                    take(b, 1)?;
                    break Value::Object(all);
                }
                all.push((k, value(b, deep + 1)?));
            }
        }
        5 | 6 => Value::Other,
        _ => return None,
    })
}
