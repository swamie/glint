use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub const RATE: u32 = 48_000;

pub mod traits {
    pub trait DeviceTrait {}
    pub trait HostTrait {}
    pub trait StreamTrait {}
}

#[derive(Clone, Copy, PartialEq, Debug)]
#[allow(dead_code)]
pub enum SampleFormat {
    I16,
    U16,
    I32,
    F32,
}

#[derive(Clone, Copy)]
pub struct SampleRate(pub u32);

#[derive(Clone)]
pub struct SupportedStreamConfig;

impl SupportedStreamConfig {
    pub fn sample_rate(&self) -> SampleRate {
        SampleRate(RATE)
    }
    pub fn channels(&self) -> u16 {
        2
    }
    pub fn sample_format(&self) -> SampleFormat {
        SampleFormat::I16
    }
}

pub struct StreamConfig;

impl From<SupportedStreamConfig> for StreamConfig {
    fn from(_: SupportedStreamConfig) -> Self {
        StreamConfig
    }
}

pub struct InputCallbackInfo;

#[derive(Debug)]
pub struct StreamError;

pub trait Sample: Copy + Send + 'static {
    fn from_i16(v: i16) -> Self;
}
impl Sample for i16 {
    fn from_i16(v: i16) -> Self {
        v
    }
}
impl Sample for f32 {
    fn from_i16(v: i16) -> Self {
        v as f32 / 32768.0
    }
}
impl Sample for u16 {
    fn from_i16(v: i16) -> Self {
        (v as i32 + 32768) as u16
    }
}
impl Sample for i32 {
    fn from_i16(v: i16) -> Self {
        (v as i32) << 16
    }
}

pub struct Host;

pub fn default_host() -> Host {
    Host
}

#[derive(Clone, Debug)]
pub struct Device {
    shown: String,
    node: String,
    output: bool,
}

pub fn tool(name: &str, args: &[&str]) -> Option<String> {
    let exe = crate::plat::which(&[name])?;
    let mut c = Command::new(exe);
    c.args(args).stdin(Stdio::null()).stderr(Stdio::null()).env("LC_ALL", "C");
    crate::plat::clean_env(&mut c);
    let out = c.output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// `pactl -f json list <what>` as JSON (pactl 16 and newer).
pub fn pactl_json(what: &str) -> Option<serde_json::Value> {
    serde_json::from_str(&tool("pactl", &["-f", "json", "list", what])?).ok()
}

fn devices(output: bool) -> Vec<Device> {
    let Some(list) = pactl_json(if output { "sinks" } else { "sources" }) else { return Vec::new() };
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let node = d.get("name")?.as_str()?.to_string();
            // A monitor is an output's loopback, not a microphone.
            if !output && (node.ends_with(".monitor") || d.pointer("/properties/device.class").and_then(|c| c.as_str()) == Some("monitor")) {
                return None;
            }
            let shown = d.get("description").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(&node).to_string();
            Some(Device { shown, node, output })
        })
        .collect()
}

static NEWS_DEVICES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static NEWS_STREAMS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static NEWS_RUNNING: AtomicBool = AtomicBool::new(false);

fn news_listener() {
    use std::io::BufRead;
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let _ = std::thread::Builder::new().name("audio-news".into()).spawn(|| loop {
            let child = crate::plat::which(&["pactl"]).and_then(|exe| {
                let mut c = Command::new(exe);
                c.arg("subscribe").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).env("LC_ALL", "C");
                crate::plat::clean_env(&mut c);
                c.spawn().ok()
            });
            if let Some(mut child) = child {
                crate::util::track_child(&child);
                if let Some(out) = child.stdout.take() {
                    NEWS_DEVICES.fetch_add(1, Ordering::Relaxed);
                    NEWS_STREAMS.fetch_add(1, Ordering::Relaxed);
                    NEWS_RUNNING.store(true, Ordering::Relaxed);
                    for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                        match event_kind(&line) {
                            Some(true) => NEWS_DEVICES.fetch_add(1, Ordering::Relaxed),
                            Some(false) => NEWS_STREAMS.fetch_add(1, Ordering::Relaxed),
                            None => 0,
                        };
                    }
                    NEWS_RUNNING.store(false, Ordering::Relaxed);
                }
                let _ = child.kill();
                let _ = child.wait();
            }
            // The sound server went away (it restarts with the session) or there is no pactl: try again later.
            std::thread::sleep(Duration::from_secs(5));
        });
    });
}

pub fn device_news() -> Option<u64> {
    news_listener();
    NEWS_RUNNING.load(Ordering::Relaxed).then(|| NEWS_DEVICES.load(Ordering::Relaxed))
}

pub fn stream_news() -> Option<u64> {
    news_listener();
    NEWS_RUNNING.load(Ordering::Relaxed).then(|| NEWS_STREAMS.load(Ordering::Relaxed))
}

fn event_kind(line: &str) -> Option<bool> {
    let (kind, what) = line.strip_prefix("Event '").and_then(|l| l.split_once("' on "))?;
    let coming_or_going = kind == "new" || kind == "remove";
    match what.split(' ').next().unwrap_or("") {
        "server" => Some(true),
        "sink" | "source" | "card" if coming_or_going => Some(true),
        "sink-input" if coming_or_going => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod news_tests {
    #[test]
    fn only_lines_the_recorder_acts_on_are_news() {
        let e = super::event_kind;
        assert_eq!(e("Event 'change' on server #0"), Some(true));
        assert_eq!(e("Event 'new' on sink #4321"), Some(true));
        assert_eq!(e("Event 'remove' on source #77"), Some(true));
        assert_eq!(e("Event 'new' on card #50"), Some(true));
        assert_eq!(e("Event 'new' on sink-input #124468"), Some(false));
        assert_eq!(e("Event 'remove' on sink-input #124468"), Some(false));
        assert_eq!(e("Event 'change' on sink #4321"), None);
        assert_eq!(e("Event 'change' on sink-input #124468"), None);
        assert_eq!(e("Event 'remove' on client #124468"), None);
        assert_eq!(e("Event 'change' on source-output #3"), None);
        assert_eq!(e("Got SIGINT, exiting."), None);
        assert_eq!(e(""), None);
    }
}

fn default_node(output: bool) -> Option<String> {
    tool("pactl", &[if output { "get-default-sink" } else { "get-default-source" }]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

impl Host {
    pub fn output_devices(&self) -> Result<std::vec::IntoIter<Device>, String> {
        Ok(devices(true).into_iter())
    }
    pub fn input_devices(&self) -> Result<std::vec::IntoIter<Device>, String> {
        Ok(devices(false).into_iter())
    }
    pub fn default_output_device(&self) -> Option<Device> {
        let node = default_node(true)?;
        Some(devices(true).into_iter().find(|d| d.node == node).unwrap_or(Device { shown: node.clone(), node, output: true }))
    }
    pub fn default_input_device(&self) -> Option<Device> {
        let node = default_node(false)?;
        if node.ends_with(".monitor") {
            return None; // no microphone: the server offers an output's loopback as the default input
        }
        Some(devices(false).into_iter().find(|d| d.node == node).unwrap_or(Device { shown: node.clone(), node, output: false }))
    }
}

impl Device {
    pub fn name(&self) -> Result<String, String> {
        Ok(self.shown.clone())
    }
    pub fn default_output_config(&self) -> Result<SupportedStreamConfig, String> {
        Ok(SupportedStreamConfig)
    }
    pub fn default_input_config(&self) -> Result<SupportedStreamConfig, String> {
        Ok(SupportedStreamConfig)
    }

    pub fn build_input_stream<T, D, E>(&self, _cfg: &StreamConfig, mut data: D, mut err: E, _timeout: Option<Duration>) -> Result<Stream, String>
    where
        T: Sample,
        D: FnMut(&[T], &InputCallbackInfo) + Send + 'static,
        E: FnMut(StreamError) + Send + 'static,
    {
        let source = if self.output { format!("{}.monitor", self.node) } else { self.node.clone() };
        let mut child = record(&["--device", &source])?;
        let mut out = child.stdout.take().ok_or("parec has no output")?;
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let child = Arc::new(std::sync::Mutex::new(child));
        let reaped = child.clone();
        std::thread::Builder::new()
            .name("audio-read".into())
            .spawn(move || {
                let mut bytes = vec![0u8; (RATE as usize / 100) * 4];
                let mut samples: Vec<T> = Vec::with_capacity(bytes.len() / 2);
                loop {
                    match read_frames(&mut out, &mut bytes) {
                        Some(n) => {
                            samples.clear();
                            samples.extend(bytes[..n].chunks_exact(2).map(|b| T::from_i16(i16::from_le_bytes([b[0], b[1]]))));
                            data(&samples, &InputCallbackInfo);
                        }
                        None => break,
                    }
                }
                if let Ok(mut c) = reaped.lock() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
                if !stopped.load(Ordering::Relaxed) {
                    err(StreamError);
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Stream { stop, child })
    }
}

pub fn read_frames(src: &mut impl Read, buf: &mut [u8]) -> Option<usize> {
    let mut n = match src.read(buf) {
        Ok(0) | Err(_) => return None,
        Ok(n) => n,
    };
    while n % 4 != 0 {
        match src.read(&mut buf[n..n + (4 - n % 4)]) {
            Ok(0) | Err(_) => return None,
            Ok(m) => n += m,
        }
    }
    Some(n)
}

pub fn record(target: &[&str]) -> Result<Child, String> {
    let exe = crate::plat::which(&["parec"]).ok_or("parec was not found (install pulseaudio-utils)")?;
    let mut c = Command::new(exe);
    c.args(["--raw", "--format=s16le", "--rate=48000", "--channels=2", "--latency-msec=20", "--client-name=Glint"]).args(target).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    crate::plat::clean_env(&mut c);
    let child = c.spawn().map_err(|e| format!("parec did not start ({e})"))?;
    crate::util::track_child(&child);
    Ok(child)
}

pub struct Stream {
    stop: Arc<AtomicBool>,
    child: Arc<std::sync::Mutex<Child>>,
}

impl Stream {
    pub fn play(&self) -> Result<(), String> {
        Ok(())
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Ok(mut c) = self.child.lock() {
            let _ = c.kill();
        }
    }
}

pub fn playback_streams() -> Vec<(u32, u32)> {
    let Some(list) = pactl_json("sink-inputs") else { return Vec::new() };
    let me = std::process::id();
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let index = s.get("index")?.as_u64()? as u32;
            let pid = s.pointer("/properties/application.process.id").and_then(|p| p.as_str().and_then(|t| t.parse::<u32>().ok()).or_else(|| p.as_u64().map(|n| n as u32)))?;
            (pid != 0 && pid != me).then_some((index, pid))
        })
        .collect()
}

pub fn play_file(path: &std::path::Path) {
    let Some(exe) = crate::plat::which(&["paplay", "pw-play", "aplay"]) else { return };
    let mut c = Command::new(&exe);
    if exe.file_name().is_some_and(|n| n == "aplay") {
        c.arg("-q");
    }
    c.arg(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    crate::plat::clean_env(&mut c);
    if let Ok(mut child) = c.spawn() {
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
}
