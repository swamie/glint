use ashpd::desktop::screencast::{CursorMode, Screencast, SourceType};
use ashpd::desktop::{PersistMode, Session};
use std::os::fd::OwnedFd;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub struct Shared {
    pub node: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub struct Stream {
    pub fd: OwnedFd,
    pub node: u32,
    pub width: u32,
    pub height: u32,
}

struct Held {
    proxy: Screencast<'static>,
    session: Session<'static, Screencast<'static>>,
    shared: Vec<Shared>,
    cursor: bool,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);
static GATE: Mutex<()> = Mutex::new(());
static DECLINED: AtomicBool = AtomicBool::new(false);

fn token_file() -> std::path::PathBuf {
    crate::util::data_dir().join("portal.json")
}

fn saved_token() -> Option<String> {
    let text = std::fs::read_to_string(token_file()).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("token")?.as_str().filter(|t| !t.is_empty()).map(str::to_string)
}

fn save_token(token: Option<&str>) {
    let _ = crate::util::write_atomic(&token_file(), serde_json::json!({ "token": token.unwrap_or("") }).to_string());
}

pub fn pick(shared: &[Shared], x: i32, y: i32, rank: usize, count: usize) -> Option<&Shared> {
    if let Some(s) = shared.iter().find(|s| (s.x, s.y) == (x, y)) {
        return Some(s);
    }
    if shared.len() == count {
        let mut order: Vec<&Shared> = shared.iter().collect();
        order.sort_by_key(|s| (s.x, s.y));
        return order.get(rank).copied();
    }
    if shared.len() == 1 && count == 1 {
        return shared.first();
    }
    None
}

async fn open(cursor: bool, many: bool) -> Result<Held, String> {
    let proxy = Screencast::new().await.map_err(|e| format!("This desktop has no screen sharing portal ({e}). Install xdg-desktop-portal and your desktop's portal backend."))?;
    let session = proxy.create_session().await.map_err(|e| format!("The screen sharing portal refused a session ({e})"))?;
    let token = saved_token();
    let mode = if cursor { CursorMode::Embedded } else { CursorMode::Hidden };
    proxy
        .select_sources(&session, mode, SourceType::Monitor.into(), many, token.as_deref(), PersistMode::ExplicitlyRevoked)
        .await
        .map_err(|e| format!("The screen sharing portal refused the request ({e})"))?;
    let answer = tokio::time::timeout(Duration::from_secs(600), async { proxy.start(&session, None).await?.response() }).await;
    let streams = match answer {
        Err(_) => {
            let _ = session.close().await;
            return Err("Nobody answered the desktop's screen sharing dialog.".into());
        }
        Ok(Err(e)) => {
            let _ = session.close().await;
            DECLINED.store(true, Ordering::SeqCst);
            return Err(format!("Screen sharing was declined ({e}). Start Glint again to choose a screen."));
        }
        Ok(Ok(s)) => s,
    };
    save_token(streams.restore_token());
    let shared: Vec<Shared> = streams
        .streams()
        .iter()
        .map(|s| {
            let (x, y) = s.position().unwrap_or((0, 0));
            let (w, h) = s.size().unwrap_or((0, 0));
            Shared { node: s.pipe_wire_node_id(), x, y, width: w.max(0) as u32, height: h.max(0) as u32 }
        })
        .collect();
    crate::util::log(&format!("portal: the desktop shares {} screen(s): {}", shared.len(), shared.iter().map(|s| format!("{}x{} at {},{} (node {})", s.width, s.height, s.x, s.y, s.node)).collect::<Vec<_>>().join("; ")));
    if shared.is_empty() {
        let _ = session.close().await;
        return Err("The desktop shared no screen.".into());
    }
    Ok(Held { proxy, session, shared, cursor })
}

pub fn stream(monitor: u32, cursor: bool) -> Result<Stream, String> {
    let _one = GATE.lock().unwrap_or_else(|e| e.into_inner());
    if DECLINED.load(Ordering::SeqCst) {
        return Err("Screen sharing was declined. Start Glint again to choose a screen.".into());
    }
    let mons = crate::win::monitors();
    let mut order: Vec<&crate::win::Monitor> = mons.iter().collect();
    order.sort_by_key(|m| (m.x, m.y));
    let me = mons.iter().find(|m| m.index == monitor);
    let rank = me.and_then(|me| order.iter().position(|m| m.index == me.index)).unwrap_or(0);
    let (x, y) = me.map_or((0, 0), |m| (m.x, m.y));
    let count = mons.len().max(1);
    tauri::async_runtime::block_on(async {
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner()).take();
        // The pointer is drawn (or not) by the desktop, per session: a changed setting needs a new one.
        if let Some(h) = held.take_if(|h| h.cursor != cursor) {
            let _ = h.session.close().await;
        }
        let h = match held {
            Some(h) => h,
            None => open(cursor, count > 1).await?,
        };
        let found = pick(&h.shared, x, y, rank, count).cloned();
        let out = match found {
            None => Err(format!("Monitor {} is not among the screens shared with Glint. Start Glint again and share every screen.", monitor + 1)),
            Some(s) => match h.proxy.open_pipe_wire_remote(&h.session).await {
                Ok(fd) => Ok(Stream { fd, node: s.node, width: s.width, height: s.height }),
                Err(e) => Err(format!("PipeWire could not be opened ({e})")),
            },
        };
        *HELD.lock().unwrap_or_else(|e| e.into_inner()) = Some(h);
        out
    })
}

/// The shared screens stopped delivering pictures (sharing ended from the desktop's own indicator,
/// a monitor was unplugged): ask again at the next start of a capture. With the kept token the
/// desktop answers without a dialog.
pub fn forget() {
    let _one = GATE.lock().unwrap_or_else(|e| e.into_inner());
    let held = HELD.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(h) = held {
        crate::util::log("portal: the screen sharing session is closed; a new one is asked for at the next start");
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(Duration::from_secs(3), h.session.close()).await;
        });
    }
}

pub fn sharing() -> bool {
    HELD.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}
