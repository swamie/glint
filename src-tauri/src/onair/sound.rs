//! One AAC encoder for all platforms.
use super::hub::Hub;
use super::ts::Adts;
use std::io::{self, Read, Write};
use std::process::{Child, ChildStdin};
use std::sync::Arc;

/// ffmpeg's encoder begins with this much silence of its own.
const PRIMING: f64 = 1024.0;

pub fn args(kbps: u32) -> Vec<String> {
    let kbps = format!("{kbps}k");
    ["-hide_banner", "-loglevel", "error", "-nostats", "-probesize", "32", "-analyzeduration", "0", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", "pipe:0", "-c:a", "aac", "-profile:a", "aac_low", "-b:a", &kbps, "-f", "adts", "-flush_packets", "1", "pipe:1"].map(String::from).to_vec()
}

pub struct Encoder {
    child: Child,
    to: Option<ChildStdin>,
}

impl Encoder {
    /// `from`: the time of the first sample on the run's clock, in milliseconds.
    pub fn new(mut child: Child, hub: Arc<Hub>, from: f64) -> io::Result<Encoder> {
        let to = child.stdin.take();
        let mut out = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;
        std::thread::Builder::new().name("live-aac".into()).spawn(move || {
            let (mut cut, mut buf, mut n) = (Adts::default(), [0u8; 8192], 0f64);
            while let Ok(got @ 1..) = out.read(&mut buf) {
                for frame in cut.push(&buf[..got]) {
                    hub.sound(from + (n * 1024.0 - PRIMING) / 48.0, &frame);
                    n += 1.0;
                }
            }
        })?;
        Ok(Encoder { child, to })
    }

    /// False when it is gone.
    pub fn write(&mut self, pcm: &[u8]) -> bool {
        self.to.as_mut().is_some_and(|t| t.write_all(pcm).is_ok())
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        self.to = None;
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
