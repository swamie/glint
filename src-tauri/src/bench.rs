use crate::core::{capture_cfg, Core};
use crate::library;
use crate::util;
use crate::win;
use serde_json::json;
use std::process::Stdio;
use std::thread;
use std::time::{Duration, Instant};

fn arg<T: std::str::FromStr>(args: &[String], name: &str) -> Option<T> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).and_then(|v| v.parse().ok())
}

fn gpu_sample() -> Option<(f64, f64)> {
    // hidden_cmd: a console child of a GUI process would otherwise pop a window and steal focus.
    let out = util::hidden_cmd(std::path::Path::new("nvidia-smi"))
        .args(["--query-gpu=utilization.encoder,utilization.gpu", "--format=csv,noheader,nounits"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut it = text.lines().next()?.split(',').map(|v| v.trim().parse::<f64>().ok());
    Some((it.next()??, it.next()??))
}

pub fn run(args: &[String]) {
    let report_path = args.first().cloned().unwrap_or_else(|| "bench.json".into());
    let secs: u64 = arg(args, "--secs").unwrap_or(20);
    let clip_secs: u32 = arg(args, "--clip").unwrap_or(15);
    let use_keys = args.iter().any(|a| a == "--keys");

    let core = Core::new();
    {
        let mut s = core.settings.lock().unwrap();
        s.clips_dir = util::data_dir().join("clips").to_string_lossy().into_owned();
        s.sound = false;
        if let Some(h) = arg::<u32>(args, "--height") {
            s.height = h;
            s.monitor_height.clear();
        }
        if let Some(f) = arg::<u32>(args, "--fps") {
            s.fps = f;
            s.monitor_fps.clear();
        }
        if let Some(q) = arg::<String>(args, "--quality") {
            s.quality = q;
        }
        if let Some(b) = arg::<u32>(args, "--bitrate") {
            s.bitrate = b;
        }
        s.game_folders = args.iter().any(|a| a == "--game-folders");
        if let Some(m) = arg::<String>(args, "--method") {
            s.method = m;
        }
        if let Some(b) = arg::<String>(args, "--buffer") {
            s.buffer = b;
        }
        if let Some(n) = arg::<u32>(args, "--ram-secs") {
            s.buffer_ram_secs = n;
        }
        s.keybinds = vec![crate::settings::Keybind { id: "bench".into(), key: "F13".into(), seconds: clip_secs.max(secs as u32), ..Default::default() }];
        if let Some(m) = arg::<u32>(args, "--monitor") {
            s.monitor = m;
        }
        if let Some(m) = arg::<i32>(args, "--also-monitor") {
            s.keybinds.push(crate::settings::Keybind { id: "bench2".into(), key: "F14".into(), seconds: clip_secs.max(secs as u32), monitor: m, ..Default::default() });
        }
        crate::hotkeys::set_binds(&s.keybinds);
    }
    let cfgs = crate::core::capture_cfgs(&core.settings());
    let cfg = capture_cfg(&core.settings());
    core.start_recording();

    let ff_stats = |pids: &[u32]| pids.iter().filter_map(|p| win::proc_stats(*p)).fold((0.0, 0u64), |(c, r), (c2, r2)| (c + c2, r + r2));
    thread::sleep(Duration::from_secs(4));
    let warm = core.rec.stats();
    let pids: Vec<u32> = warm.captures.iter().map(|c| c.status.pid).collect();
    let (cpu_self0, _) = win::proc_stats(0).unwrap_or((0.0, 0));
    let (cpu_ff0, _) = ff_stats(&pids);
    let t0 = Instant::now();
    let _ = core.status();

    let mut gpu: Vec<(f64, f64)> = Vec::new();
    let mut ram_ff_peak = 0u64;
    let mut ram_total_peak = 0u64;
    for i in 0..secs {
        thread::sleep(Duration::from_secs(1));
        if i % 3 == 1 {
            if let Some(g) = gpu_sample() {
                gpu.push(g);
            }
        }
        ram_ff_peak = ram_ff_peak.max(ff_stats(&pids).1);
        ram_total_peak = ram_total_peak.max(win::tree_memory().total());
    }

    let dt = t0.elapsed().as_secs_f64();
    let st = core.rec.stats();
    let status = core.status();
    let (cpu_self1, ram_self) = win::proc_stats(0).unwrap_or((0.0, 0));
    let (cpu_ff1, _) = ff_stats(&pids);
    let cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64;
    let fps_of = |id: u64| {
        let before = warm.captures.iter().find(|c| c.id == id).map_or(0, |c| c.frames);
        st.captures.iter().find(|c| c.id == id).map_or(0.0, |c| c.frames.saturating_sub(before) as f64 / dt)
    };
    let fps_actual = st.captures.first().map_or(0.0, |c| fps_of(c.id));
    let restarted = st.captures.iter().map(|c| c.status.pid).collect::<Vec<_>>() != pids;
    let captures_json: Vec<serde_json::Value> = st
        .captures
        .iter()
        .map(|c| {
            json!({
                "monitor": c.monitor,
                "primary": c.primary,
                "width": c.status.width,
                "height": c.status.height,
                "fps": c.status.fps,
                "fps_actual": fps_of(c.id),
                "fps_ratio": fps_of(c.id) / c.status.fps.max(1) as f64,
                "encoder": c.status.encoder,
                "method": c.status.method,
                "error": c.status.error,
                "buffer_secs": c.buffer_secs,
                "buffer_max": c.max_secs - 5.0,
                "video_mb": c.video_bytes as f64 / 1e6,
                "video_disk_mb": c.video_disk_bytes as f64 / 1e6,
                "video_mbps": if c.buffer_secs > 0.0 { (c.video_bytes + c.video_disk_bytes) as f64 * 8.0 / 1e6 / c.buffer_secs } else { 0.0 },
            })
        })
        .collect();

    let mut clips_json: Vec<serde_json::Value> = Vec::new();
    for (n, c) in cfgs.iter().enumerate() {
        let monitor = if n == 0 { -1 } else { c.monitor as i32 };
        let t_clip = Instant::now();
        let clip = if use_keys && n == 0 {
            let (tx, rx) = std::sync::mpsc::channel::<String>();
            crate::hotkeys::start(tx);
            thread::sleep(Duration::from_millis(300));
            crate::keys::tap(0x7C, &[]);
            match rx.recv_timeout(Duration::from_secs(3)) {
                Ok(id) if id == "bench" => core.clip_blocking(clip_secs, -1),
                Ok(id) => Err(format!("unexpected hotkey id {id}")),
                Err(_) => Err("hotkey was not received".into()),
            }
        } else {
            core.clip_blocking(clip_secs, monitor)
        };
        let clip_ms = t_clip.elapsed().as_millis() as u64;
        let mut clip_json = json!({ "ok": false, "monitor": c.monitor, "expected_width": c.width, "expected_height": c.height });
        match clip {
            Ok(meta) => {
                let probe = c.ffmpeg.as_ref().and_then(|f| library::probe(f, std::path::Path::new(&meta.path), true));
                let size_ok = probe.as_ref().is_some_and(|p| p.width == c.width && p.height == c.height);
                let mut has_thumb = false;
                for _ in 0..50 {
                    has_thumb = core.lib.lock().unwrap().get(&meta.id).is_some_and(|m| !m.thumb.is_empty());
                    if has_thumb || !crate::import::thumb_pending(&meta.id) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                let has_thumb = has_thumb || core.lib.lock().unwrap().get(&meta.id).is_some_and(|m| !m.thumb.is_empty());
                clip_json = json!({
                    "ok": true,
                    "monitor": c.monitor,
                    "expected_width": c.width,
                    "expected_height": c.height,
                    "size_matches": size_ok,
                    "meta_size": format!("{}x{} @ {}", meta.width, meta.height, meta.fps),
                    "requested_secs": clip_secs,
                    "duration_meta": meta.duration,
                    "save_ms": clip_ms,
                    "size_mb": meta.size as f64 / 1e6,
                    "audio_tracks": meta.audio_tracks,
                    "thumb": has_thumb,
                    "probe": probe,
                    "path": meta.path,
                });
            }
            Err(e) => clip_json["error"] = json!(e),
        }
        clips_json.push(clip_json);
    }
    core.rec.stop();
    let clip_json = clips_json.first().cloned().unwrap_or(json!({ "ok": false }));

    let avg = |f: fn(&(f64, f64)) -> f64| if gpu.is_empty() { None } else { Some(gpu.iter().map(f).sum::<f64>() / gpu.len() as f64) };
    let report = json!({
        "config": { "width": cfg.width, "height": cfg.height, "fps": cfg.fps, "quality": cfg.quality, "bitrate_mbps": cfg.bitrate, "scaled": cfg.scaled, "maxrate_mbps": cfg.maxrate() as f64 / 1e6 },
        "encoder": st.status.encoder,
        "method": st.status.method,
        "error": st.status.error,
        "ffmpeg_restarted": restarted,
        "measured_secs": dt,
        "fps_actual": fps_actual,
        "fps_ratio": fps_actual / cfg.fps as f64,
        "cpu_pct_total": ((cpu_self1 - cpu_self0) + (cpu_ff1 - cpu_ff0)) / dt / cores * 100.0,
        "cpu_pct_one_core": ((cpu_self1 - cpu_self0) + (cpu_ff1 - cpu_ff0)) / dt * 100.0,
        "cpu_pct_glint": (cpu_self1 - cpu_self0) / dt / cores * 100.0,
        "cpu_pct_ffmpeg": (cpu_ff1 - cpu_ff0) / dt / cores * 100.0,
        "ram_ffmpeg_mb": ram_ff_peak as f64 / 1e6,
        "ram_glint_mb": ram_self.saturating_sub(st.video_bytes + st.audio_bytes) as f64 / 1e6,
        "buffer_secs": st.buffer_secs,
        "ram_glint_total_mb": ram_self as f64 / 1e6,
        "buffer_mode": cfg.buffer,
        "buffer_ram_secs": cfg.buffer_ram_secs,
        "buffer_video_mb": st.video_bytes as f64 / 1e6,
        "buffer_audio_mb": st.audio_bytes as f64 / 1e6,
        "buffer_video_disk_mb": st.video_disk_bytes as f64 / 1e6,
        "buffer_audio_disk_mb": st.audio_disk_bytes as f64 / 1e6,
        "buffer_files_left": std::fs::read_dir(&cfg.buffer_dir).map(|d| d.flatten().count()).unwrap_or(0),
        "video_mbps": if st.buffer_secs > 0.0 { (st.video_bytes + st.video_disk_bytes) as f64 * 8.0 / 1e6 / st.buffer_secs } else { 0.0 },
        "gpu_encoder_pct": avg(|g| g.0),
        "gpu_util_pct": avg(|g| g.1),
        "ram_total_mb": status.ram_total as f64 / 1e6,
        "ram_total_peak_mb": ram_total_peak as f64 / 1e6,
        "captures": captures_json,
        "status_captures": status.captures,
        "clip": clip_json,
        "clips": clips_json,
    });
    let _ = std::fs::write(&report_path, serde_json::to_string_pretty(&report).unwrap_or_default());
}

pub fn folders_test(report_path: &str) {
    use std::path::{Path, PathBuf};
    let mut lines: Vec<String> = Vec::new();
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        let _ = std::fs::write(report_path, "FAIL GLINT_DATA_DIR is not set\n");
        return;
    }
    let core = Core::new();
    let root: PathBuf = util::data_dir().join("clips");
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::create_dir_all(&root);
    core.settings.lock().unwrap().clips_dir = root.to_string_lossy().into_owned();
    core.lib.lock().unwrap().clips.clear();
    let mut check = |name: &str, ok: bool| lines.push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));

    for id in ["a", "b", "c"] {
        let path = root.join(format!("{id}.mp4"));
        let _ = std::fs::write(&path, id.as_bytes());
        core.lib.lock().unwrap().add(library::ClipMeta { id: id.into(), path: path.to_string_lossy().into_owned(), title: id.into(), ..Default::default() });
    }
    let get = |id: &str| core.lib.lock().unwrap().get(id).unwrap();
    let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();

    check("create folder cleans the name", core.create_folder("Best: of?").as_deref() == Ok("Best of"));
    check("duplicate folder is refused", core.create_folder("best of").is_err());
    check("empty folder name is refused", core.create_folder("  . ").is_err());
    check("folders are listed", core.folders() == vec!["Best of".to_string()]);

    check("move two clips", core.move_clips(&ids(&["a", "b"]), "Best of") == Ok(2));
    check("file moved on disk", root.join("Best of").join("a.mp4").is_file() && !root.join("a.mp4").exists());
    check("clip records follow", get("a").folder == "Best of" && Path::new(&get("a").path).is_file() && get("c").folder.is_empty());
    check("moving again is a no-op", core.move_clips(&ids(&["a", "b"]), "Best of") == Ok(0));

    let _ = std::fs::write(root.join("Best of").join("c.mp4"), b"other");
    check("move with a name clash", core.move_clips(&ids(&["c"]), "Best of") == Ok(1));
    check("clash kept both files", std::fs::read(root.join("Best of").join("c.mp4")).ok().as_deref() == Some(&b"other"[..]) && get("c").path.ends_with("c (2).mp4") && std::fs::read(get("c").path).ok().as_deref() == Some(&b"c"[..]));

    check("move to a new folder creates it", core.move_clips(&ids(&["b"]), "Second") == Ok(1) && root.join("Second").join("b.mp4").is_file());
    check("rename folder", core.rename_folder("Best of", "Top").as_deref() == Ok("Top"));
    check("rename moved the files", root.join("Top").join("a.mp4").is_file() && get("a").folder == "Top" && Path::new(&get("a").path).is_file() && !root.join("Best of").exists());
    check("rename onto an existing folder is refused", core.rename_folder("Top", "Second").is_err());

    check("delete folder with a stray file keeps the folder", core.delete_folder("Top").is_err() && root.join("Top").join("c.mp4").is_file());
    check("its clips went back to the main folder", get("a").folder.is_empty() && root.join("a.mp4").is_file() && root.join("c (2).mp4").is_file());
    check("delete folder moves clips out and removes it", core.delete_folder("Second").is_ok() && !root.join("Second").exists() && root.join("b.mp4").is_file() && get("b").folder.is_empty());
    check("move back to the main folder is a no-op there", core.move_clips(&ids(&["a"]), "") == Ok(0));

    {
        let colors = || core.settings().folder_colors;
        let _ = core.create_folder("Painted");
        core.settings.lock().unwrap().folder_colors = [("painted", "#e5484d"), ("Elsewhere", "#30a46c")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        check("rename folder keeps its color (letter case ignored)", core.rename_folder("Painted", "Brushed").is_ok() && colors().get("Brushed").map(String::as_str) == Some("#e5484d") && !colors().contains_key("painted"));
        check("the color is saved under the new name", crate::settings::Settings::load().folder_colors.get("Brushed").map(String::as_str) == Some("#e5484d"));
        check("delete folder drops its color, the others stay", core.delete_folder("Brushed").is_ok() && !colors().contains_key("Brushed") && colors().get("Elsewhere").map(String::as_str) == Some("#30a46c"));
        let _ = core.create_folder("Kept");
        let _ = std::fs::write(root.join("Kept").join("stray.txt"), b"x");
        core.settings.lock().unwrap().folder_colors.insert("Kept".into(), "#3e63dd".into());
        check("a folder kept by delete keeps its color", core.delete_folder("Kept").is_err() && colors().contains_key("Kept"));
        check("a second rename leaves one entry, under the newest name", core.rename_folder("Kept", "Kept2").is_ok() && colors().len() == 2 && colors().contains_key("Kept2") && !colors().contains_key("Kept"));
        let _ = std::fs::remove_dir_all(root.join("Kept2"));
        core.settings.lock().unwrap().folder_colors.clear();
    }

    {
        let icons = || core.settings().folder_icons;
        let _ = core.create_folder("Iconic");
        core.settings.lock().unwrap().folder_icons = [("iconic", "skull"), ("Other", "star")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        check("rename folder keeps its icon", core.rename_folder("Iconic", "Spooky").is_ok() && icons().get("Spooky").map(String::as_str) == Some("skull") && !icons().contains_key("iconic"));
        check("the icon is saved under the new name", crate::settings::Settings::load().folder_icons.get("Spooky").map(String::as_str) == Some("skull"));
        check("delete folder drops its icon, the others stay", core.delete_folder("Spooky").is_ok() && !icons().contains_key("Spooky") && icons().get("Other").map(String::as_str) == Some("star"));
        core.settings.lock().unwrap().folder_icons.clear();
    }

    core.rescan();
    let found = core.lib.lock().unwrap().clips.iter().find(|c| Path::new(&c.path).ends_with(Path::new("Top").join("c.mp4"))).cloned();
    check("rescan indexes subfolders", found.map(|c| c.folder == "Top").unwrap_or(false));
    check("no clip record lost", ["a", "b", "c"].iter().all(|id| Path::new(&get(id).path).is_file()));

    for (id, game) in [("a", "Overwatch"), ("b", "Risk of Rain 2"), ("c", "Overwatch")] {
        core.lib.lock().unwrap().update(id, |c| c.game = game.into());
    }
    check("sort by game moves the loose clips", core.sort_by_game() == Ok(3));
    check("each clip is in its game's folder", get("a").folder == "Overwatch" && get("c").folder == "Overwatch" && get("b").folder == "Risk of Rain 2" && root.join("Overwatch").join("a.mp4").is_file() && root.join("Risk of Rain 2").join("b.mp4").is_file());
    check("sorting again moves nothing", core.sort_by_game() == Ok(0));
    core.settings.lock().unwrap().game_folders = true;
    check("retag with game folders on moves the file", core.set_game(&ids(&["a"]), "Fortnite").is_ok() && get("a").game == "Fortnite" && get("a").folder == "Fortnite" && root.join("Fortnite").join("a.mp4").is_file());
    let _ = core.move_clips(&ids(&["b"]), "Best");
    check("retag leaves a hand-filed clip alone", core.set_game(&ids(&["b"]), "Fortnite").is_ok() && get("b").game == "Fortnite" && get("b").folder == "Best");
    core.settings.lock().unwrap().game_folders = false;
    check("retag with game folders off moves nothing", core.set_game(&ids(&["c"]), "Deadlock").is_ok() && get("c").folder == "Overwatch");
    check("unknown game goes to Other", util::game_folder("  ") == "Other" && util::game_folder("Overwatch: 2?") == "Overwatch 2");

    let names = |dir: &Path| std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect::<Vec<_>>();
    let fort = root.join("Fortnite");
    let r = core.rename_clip("a", "  My: best/clip?  ");
    check("rename renames the file", r.as_ref().is_ok_and(|m| m.title == "My: best/clip?" && m.path == fort.join("My best clip.mp4").to_string_lossy()) && fort.join("My best clip.mp4").is_file() && !fort.join("a.mp4").exists());
    check("rename is saved in the index", get("a").title == "My: best/clip?" && get("a").path.ends_with("My best clip.mp4") && get("a").folder == "Fortnite" && library::Library::load(std::path::Path::new("")).get("a").is_some_and(|c| c.path.ends_with("My best clip.mp4")));
    let r = core.rename_clip("a", "my BEST clip");
    check("a change of letter case renames the file", r.is_ok() && names(&fort).contains(&"my BEST clip.mp4".to_string()) && !names(&fort).contains(&"My best clip.mp4".to_string()) && get("a").path.ends_with("my BEST clip.mp4"));
    check("renaming to the same name changes nothing", core.rename_clip("a", "my BEST clip").is_ok_and(|m| m.path.ends_with("my BEST clip.mp4")) && names(&fort).iter().filter(|n| n.to_lowercase().starts_with("my best clip")).count() == 1);
    let _ = std::fs::write(fort.join("Taken.mp4"), b"stray");
    check("a name in use gets a number", core.rename_clip("a", "Taken").is_ok_and(|m| m.path.ends_with("Taken (2).mp4") && m.title == "Taken") && std::fs::read(fort.join("Taken.mp4")).ok().as_deref() == Some(&b"stray"[..]) && std::fs::read(fort.join("Taken (2).mp4")).ok().as_deref() == Some(&b"a"[..]));
    let before = get("a");
    check("a name with nothing usable is refused", core.rename_clip("a", " ?? .. ").is_err() && core.rename_clip("a", "   ").is_err() && get("a").path == before.path && get("a").title == before.title);
    // Windows only: Linux never refuses a rename because another program has the file open.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&before.path);
        let r = core.rename_clip("a", "Locked");
        let why = r.as_ref().err().cloned().unwrap_or_default();
        check(&format!("a file in use is refused and left as it was ({why})"), held.is_ok() && r.is_err_and(|e| e.contains("open in another program")) && get("a").path == before.path && get("a").title == before.title && Path::new(&before.path).is_file() && !fort.join("Locked.mp4").exists());
    }
    core.lib.lock().unwrap().add(library::ClipMeta { id: "gone".into(), path: fort.join("gone.mp4").to_string_lossy().into_owned(), title: "gone".into(), folder: "Fortnite".into(), ..Default::default() });
    check("a missing file is refused and the index kept", core.rename_clip("gone", "Back").is_err_and(|e| e.contains("missing")) && get("gone").title == "gone" && get("gone").path.ends_with("gone.mp4"));
    check("an unknown clip is refused", core.rename_clip("nope", "Name").is_err());
    core.lib.lock().unwrap().remove("gone");

    {
        let bin = |p: &Path| std::fs::remove_file(p).map_err(|e| e.to_string());
        let probe = |p: &Path| std::fs::metadata(p).ok().map(|m| (m.len() / 1024) as f64).filter(|d| *d > 0.0);
        let unreadable = |_: &Path| None;
        let body = |id: &str, kb: usize| {
            let mut v = id.as_bytes().to_vec();
            v.resize(kb * 1024, b'.');
            v
        };
        let holds = |p: &Path, id: &str| std::fs::read(p).ok().is_some_and(|b| b.starts_with(id.as_bytes()) && b.get(id.len()) == Some(&b'.'));
        let put = |id: &str, file: &str, title: &str, kind: &str, created: u64, favorite: bool, kb: usize| {
            let p = fort.join(file);
            let _ = std::fs::write(&p, body(id, kb));
            core.lib.lock().unwrap().add(library::ClipMeta { id: id.into(), path: p.to_string_lossy().into_owned(), title: title.into(), folder: "Fortnite".into(), game: "Fortnite".into(), kind: kind.into(), created, favorite, ..Default::default() });
            p
        };
        let has = |id: &str| core.lib.lock().unwrap().get(id).is_some();
        let orig = put("o", "Ace round.mp4", "Ace round", "clip", 1234, true, 40);
        let made = put("t", "Ace round (trim).mp4", "Ace round (trim)", "trim", 9999, false, 30);
        let r = core.replace_clips("t", &ids(&["o"]), true, 30.0, &probe, &bin);
        check("replace: the export takes the original's name, file name, date and favourite", r.as_ref().is_ok_and(|d| d.replaced == ["o"] && d.failed.is_empty() && d.clip.id == "t" && d.clip.title == "Ace round" && d.clip.created == 1234 && d.clip.favorite && d.clip.kind == "trim" && d.clip.path == orig.to_string_lossy()) && holds(&orig, "t") && !made.exists());
        check("replace: the original is gone from the library and the change is saved", !has("o") && get("t").title == "Ace round" && library::Library::load(std::path::Path::new("")).get("o").is_none() && library::Library::load(std::path::Path::new("")).get("t").is_some_and(|c| c.title == "Ace round"));
        core.lib.lock().unwrap().remove("t");
        let _ = std::fs::remove_file(&orig);

        let keep = put("k", "Clutch.mp4", "Clutch", "clip", 10, false, 60);
        let tiny = put("e1", "Clutch (edit).mp4", "Clutch (edit)", "edit", 20, false, 0);
        let _ = std::fs::write(&tiny, b"e1");
        let r = core.replace_clips("e1", &ids(&["k"]), true, 30.0, &probe, &bin);
        check(&format!("replace: a tiny export (a few bytes) removes nothing ({r:?})"), r.is_err() && has("k") && holds(&keep, "k") && has("e1") && tiny.is_file() && get("e1").title == "Clutch (edit)");
        let short = put("e2", "Clutch (edit 2).mp4", "Clutch (edit 2)", "edit", 21, false, 20);
        let r = core.replace_clips("e2", &ids(&["k"]), true, 30.0, &unreadable, &bin);
        check(&format!("replace: an export that cannot be read back removes nothing ({r:?})"), r.is_err() && has("k") && holds(&keep, "k") && has("e2") && short.is_file());
        let r = core.replace_clips("e2", &ids(&["k"]), true, 30.0, &probe, &bin);
        check(&format!("replace: an export well short of its expected length (20 s of 30 s) removes nothing ({r:?})"), r.as_ref().is_err_and(|e| e.contains("20.0 s") && e.contains("30.0 s")) && has("k") && holds(&keep, "k") && has("e2") && short.is_file());
        let close = put("e3", "Clutch (edit 3).mp4", "Clutch (edit 3)", "edit", 22, false, 29);
        let r = core.replace_clips("e3", &ids(&["k"]), false, 30.0, &probe, &bin);
        check(&format!("replace: an export within a second of its expected length is accepted ({r:?})"), r.as_ref().is_ok_and(|d| d.replaced == ["k"]) && !has("k") && !keep.exists() && close.is_file());
        let twin = library::ClipMeta { id: "twin".into(), path: close.to_string_lossy().to_uppercase(), title: "Twin".into(), folder: "Fortnite".into(), kind: "clip".into(), ..Default::default() };
        core.lib.lock().unwrap().add(twin);
        let r = core.replace_clips("e3", &ids(&["twin"]), true, 0.0, &probe, &bin);
        check(&format!("replace: a clip whose file is the export's own file is kept ({r:?})"), r.as_ref().is_ok_and(|d| d.replaced.is_empty() && d.failed.len() == 1 && d.failed[0].contains("own file")) && has("twin") && close.is_file() && get("e3").path == close.to_string_lossy());
        check("replace: an export of the clip itself removes nothing", core.replace_clips("e3", &ids(&["e3"]), true, 0.0, &probe, &bin).is_ok_and(|d| d.replaced.is_empty()) && close.is_file() && has("e3"));
        let again = |id: &str, size: u64| library::ClipMeta { id: id.into(), path: close.with_file_name("Again.mp4").to_string_lossy().into_owned(), title: id.into(), kind: "clip".into(), size, ..Default::default() };
        core.lib.lock().unwrap().add(again("gone", 5));
        core.lib.lock().unwrap().add(again("new", 9));
        check("library: a new clip that took a gone clip's file name takes its place", !has("gone") && has("new"));
        for id in ["twin", "e1", "e2", "e3", "new"] {
            core.lib.lock().unwrap().remove(id);
        }
        for p in [&tiny, &short, &close] {
            let _ = std::fs::remove_file(p);
        }

        let x1 = put("x1", "Part one.mp4", "Part one", "clip", 1, false, 20);
        let x2 = put("x2", "Part two.mp4", "Part two", "clip", 2, false, 20);
        let joined = put("j", "Montage (edit).mp4", "Montage (edit)", "edit", 5000, false, 40);
        let r = core.replace_clips("j", &ids(&["x1", "nope", "x1", "j"]), false, 40.0, &probe, &bin);
        check("replace: only the chosen clips go; an unknown clip, a repeat and the export itself are skipped", r.as_ref().is_ok_and(|d| d.replaced == ["x1"] && d.failed.is_empty() && d.clip.title == "Montage (edit)" && d.clip.created == 5000) && !has("x1") && !x1.exists() && has("x2") && x2.is_file() && joined.is_file());
        let r = core.replace_clips("j", &ids(&["x2"]), false, 0.0, &probe, &|_: &Path| Err("the bin said no".to_string()));
        check("replace: a clip that cannot be removed stays and is named with the reason", r.as_ref().is_ok_and(|d| d.replaced.is_empty() && d.failed == ["Part two: the bin said no"]) && has("x2") && x2.is_file());
        let _ = std::fs::remove_file(&joined);
        check("replace: nothing is removed when the export's own file is missing", core.replace_clips("j", &ids(&["x2"]), false, 0.0, &probe, &bin).is_err() && has("x2") && x2.is_file());
        check("replace: an unknown export is refused", core.replace_clips("nope", &ids(&["x2"]), false, 0.0, &probe, &bin).is_err() && has("x2"));
        for id in ["x2", "j"] {
            core.lib.lock().unwrap().remove(id);
        }
        let _ = std::fs::remove_file(&x2);

        let from = fort.join("copy-src.bin");
        let to = fort.join("copy-dst.bin");
        let _ = std::fs::write(&from, body("c", 3));
        check("copy_checked: a whole copy says its size", util::copy_checked(&from, &to).is_ok_and(|n| n == 3 * 1024) && std::fs::read(&to).ok() == std::fs::read(&from).ok());
        let _ = std::fs::write(&to, b"somebody else's");
        let kept = |p: &Path| std::fs::read(p).ok().as_deref() == Some(&b"somebody else's"[..]);
        check("a move never takes the place of a file that is there", util::rename_new(&from, &to).is_err() && util::move_new(&from, &to).is_err() && kept(&to) && holds(&from, "c"));
        let _ = std::fs::remove_file(&to);
        check("a move to a free name moves the file", util::move_new(&from, &to).is_ok() && holds(&to, "c") && !from.exists());
        let _ = std::fs::remove_file(&from);
        let _ = std::fs::remove_file(&to);
    }

    {
        use crate::settings::Keybind;
        let monitors = crate::win::monitors().len();
        let mut s = core.settings();
        s.monitor = 0;
        s.keybinds = vec![
            Keybind { id: "swap-next".into(), key: "F13".into(), action: "monitor".into(), monitor: -1, ..Default::default() },
            Keybind { id: "swap-first".into(), key: "F14".into(), action: "monitor".into(), monitor: 0, ..Default::default() },
        ];
        core.apply_settings(s);
        core.on_hotkey("swap-next");
        let after_next = core.settings().monitor;
        core.on_hotkey("swap-first");
        let after_first = core.settings().monitor;
        if monitors >= 2 {
            check("a keybind switches the capture monitor to the next one", after_next == 1);
            check("a keybind switches the capture monitor to a named one", after_first == 0);
        } else {
            check("with one monitor the switch keybind changes nothing", after_next == 0 && after_first == 0);
        }
        check("the new capture monitor is saved", crate::settings::Settings::load().monitor == after_first);
    }

    {
        #[cfg(windows)]
        let gone_drive = ('D'..='Z').rev().map(|l| format!("{l}:\\")).find(|d| !Path::new(d).exists()).map(|d| format!("{d}Clips\\far.mp4"));
        #[cfg(not(windows))]
        let gone_drive = Some("/run/media/glint-test/not-plugged-in/Clips/far.mp4".to_string());
        if let Some(far) = gone_drive {
            let any = core.lib.lock().unwrap().clips.iter().find(|c| !c.draft).cloned();
            if let Some(mut m) = any {
                m.id = "far".into();
                m.title = "On the other drive".into();
                m.path = far;
                m.favorite = true;
                let mut lost = m.clone();
                lost.id = "lost".into();
                lost.path = root.join("deleted-by-hand.mp4").to_string_lossy().into_owned();
                core.lib.lock().unwrap().add(m);
                core.lib.lock().unwrap().add(lost);
                core.rescan();
                let kept = core.lib.lock().unwrap().get("far");
                check("offline drive: its clip stays, with its title and star", kept.is_some_and(|c| c.title == "On the other drive" && c.favorite));
                check("offline drive: a file deleted from a disk that is there still leaves the library", core.lib.lock().unwrap().get("lost").is_none());
                check("offline drive: the clip is still there after a restart", library::Library::load(std::path::Path::new("")).get("far").is_some() && library::Library::load(std::path::Path::new("")).get("lost").is_none());
                core.lib.lock().unwrap().remove("far");
                core.lib.lock().unwrap().save();
            }
        }
    }

    {
        let file = util::data_dir().join("library.json");
        let listed = |l: &library::Library| {
            let mut v: Vec<(String, String, bool)> = l.clips.iter().map(|c| (c.id.clone(), c.game.clone(), c.favorite)).collect();
            v.sort();
            v
        };
        core.lib.lock().unwrap().clips[0].favorite = true;
        core.lib.lock().unwrap().save();
        library::Library::load(&root).save();
        let want = listed(&library::Library::load(&root));
        check("library: there are clips and a star to lose", want.len() >= 3 && want.iter().any(|c| c.2));
        let size = std::fs::metadata(&file).map_or(0, |m| m.len() as usize);
        for (what, left) in [("zeros (a power cut)", vec![0u8; size]), ("nothing (a full disk)", Vec::new())] {
            let _ = std::fs::write(&file, left);
            let mut lib = library::Library::load(&root);
            check(&format!("library: a file of {what} loses no clip, game or star"), listed(&lib) == want);
            lib.save_due(true);
            let saved = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Vec<library::ClipMeta>>(&b).ok());
            check(&format!("library: a file of {what} is put right on disk"), saved.is_some_and(|v| v.iter().filter(|c| !c.away).count() == want.len()));
        }

        let away = util::data_dir().join("clips away");
        let moved = std::fs::rename(&root, &away).is_ok();
        let kept = listed(&library::Library::load(&root)) == want;
        check("library: a clips folder that is away for a moment loses no clip", moved && kept && std::fs::rename(&away, &root).is_ok());

        let mut lib = library::Library::load(&root);
        for (id, path) in [("binned", root.join("Binned folder").join("x.mp4")), ("elsewhere", util::data_dir().join("not there").join("x.mp4"))] {
            lib.add(library::ClipMeta { id: id.into(), path: path.to_string_lossy().into_owned(), ..Default::default() });
        }
        let after = library::Library::load(&root);
        check("library: clips of a folder deleted from the clips folder leave the library", after.get("binned").is_none());
        check("library: a clip in another folder that is away stays", after.get("elsewhere").is_some());

        let ffmpeg = util::find_exe(&core.settings().ffmpeg_path, "ffmpeg").unwrap_or_default();
        for secs in ["1", "2", "3"] {
            let out = root.join(format!("Real {secs}.mp4"));
            let _ = util::hidden_cmd(&ffmpeg).args(["-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10", "-t", secs, "-c:v", "mpeg4", "-y"]).arg(&out).status();
        }
        *core.lib.lock().unwrap() = library::Library::load(&root);
        core.rescan();
        let one = core.lib.lock().unwrap().clips.iter().find(|c| !c.draft && Path::new(&c.path).is_file()).cloned().unwrap_or_default();
        core.lib.lock().unwrap().update(&one.id, |c| {
            c.title = "Starred".into();
            c.favorite = true;
        });
        let same = |l: &library::Library, at: &Path| l.get(&one.id).is_some_and(|c| c.title == "Starred" && c.favorite && Path::new(&c.path) == at);
        let here = PathBuf::from(&one.path);

        let hidden = util::data_dir().join("taken away.mp4");
        let _ = std::fs::rename(&here, &hidden);
        let gone = library::Library::load(&root).get(&one.id).is_none();
        library::Library::load(&root).save();
        let _ = std::fs::rename(&hidden, &here);
        check("library: a clip whose file was gone for a while comes back with its name and star", gone && same(&library::Library::load(&root), &here));

        let there = here.with_file_name("on its way.mp4");
        let noted = core.lib.lock().unwrap().note_moves(&[(one.id.as_str(), vec![there.as_path()])]);
        let _ = std::fs::rename(&here, &there);
        check("library: a crash in the middle of a move loses no clip, name or star", noted.is_ok() && same(&library::Library::load(&root), &there));
        let _ = std::fs::rename(&there, &here);

        let blocker = util::beside(&file, ".tmp");
        let _ = std::fs::create_dir_all(&blocker);
        let refused = core.rename_clip(&one.id, "Must not move");
        check("library: a file is not renamed when the list cannot be saved first", refused.is_err_and(|e| e == library::NOT_SAVED) && here.is_file() && same(&core.lib.lock().unwrap(), &here));
        let both = [blocker, util::beside(&file, ".bak.tmp")];
        let _ = std::fs::create_dir_all(&both[1]);
        core.lib.lock().unwrap().update(&one.id, |c| c.game = "Saved later".into());
        for dir in &both {
            let _ = std::fs::remove_dir_all(dir);
        }
        let before = library::Library::load(&root).get(&one.id).is_some_and(|c| c.game == "Saved later");
        core.lib.lock().unwrap().save_due(true);
        check("library: a save that failed is made up for", !before && library::Library::load(&root).get(&one.id).is_some_and(|c| c.game == "Saved later"));

        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let bak = util::beside(&file, ".bak");
            let good = std::fs::read(&bak).unwrap_or_default();
            let was = std::fs::read(&file).unwrap_or_default();
            // Open without the right to replace it, as a scanner may hold it.
            let held = std::fs::OpenOptions::new().read(true).share_mode(3).open(&file);
            let _ = std::fs::write(&bak, vec![0u8; size]);
            let blocked = util::write_atomic_if(&file, b"new", || false).is_err() && std::fs::read(&file).ok().as_deref() == Some(&was[..]);
            let _ = std::fs::write(&bak, &good);
            let over = core.lib.lock().unwrap().save_now();
            check("library: a list that cannot be swapped is written over only while the other one is whole", held.is_ok() && blocked && over);
        }

        let aged = |p: &Path, secs: u64| crate::cliplisttest::aged(p, secs, secs);
        let (lost, old) = (root.join("Lost in a crash.mp4"), root.join("Never listed.mp4"));
        let video = core.lib.lock().unwrap().clips.iter().find(|c| c.width > 0 && !c.draft && Path::new(&c.path).is_file()).map(|c| c.path.clone()).unwrap_or_default();
        let made = std::fs::copy(&video, &lost).is_ok() && std::fs::copy(&video, &old).is_ok() && aged(&lost, 0) && aged(&old, 3 * 86_400);
        *core.lib.lock().unwrap() = library::Library::load(&root);
        let found = core.find_unlisted();
        let lists = |p: &Path| core.lib.lock().unwrap().lists(&p.to_string_lossy());
        check(&format!("library: a clip that a crash kept out of the list is found at the next start, an older stranger is not ({found})"), made && found == 1 && lists(&lost) && !lists(&old));
        let _ = std::fs::remove_file(&old);

        let staged = util::tmp_dir().join("stage").join("abc-Kept safe.mp4");
        let _ = std::fs::create_dir_all(staged.parent().unwrap_or(&root));
        let made = std::fs::copy(&video, &staged).is_ok() && aged(&staged, 1);
        *core.lib.lock().unwrap() = library::Library::load(&root);
        core.find_unlisted();
        check("library: a clip that was finished but not moved to its folder is found at the next start", made && !staged.exists() && lists(&crate::cfa::kept_dir().join("Kept safe.mp4")));

        let _ = std::fs::write(&file, vec![0u8; size]);
        let _ = std::fs::write(util::beside(&file, ".bak"), vec![0u8; size]);
        *core.lib.lock().unwrap() = library::Library::load(&root);
        let empty = core.lib.lock().unwrap().clips.is_empty();
        let found = core.find_unlisted();
        check("library: with the backup unusable too, the clips folder is listed again", empty && found >= 3 && core.lib.lock().unwrap().clips.len() == found);
        check("library: the clips folder is searched once", core.find_unlisted() == 0);
        crate::cliplisttest::run(&core, Path::new(&video), &mut check);
    }

    let _ = std::fs::write(report_path, lines.join("\n") + "\n");
}

pub fn diag(report_path: &str, icon_exe: Option<&str>, discord_id: Option<&str>) {
    use crate::core::output_size;
    let lines: std::cell::RefCell<Vec<String>> = std::cell::RefCell::new(Vec::new());
    if std::env::var_os("GLINT_DATA_DIR").is_none() {
        let _ = std::fs::write(report_path, "FAIL GLINT_DATA_DIR is not set\n");
        return;
    }
    let check = |name: &str, ok: bool| lines.borrow_mut().push(format!("{} {name}", if ok { "PASS" } else { "FAIL" }));

    check("3:2 stretched on a 16:9 display is widened", output_size((2160, 1440), (2560, 1440), 0, "auto") == (2560, 1440));
    check("4:3 stretched in game is widened", output_size((1440, 1080), (2560, 1440), 0, "auto") == (1920, 1080));
    check("16:10 stretched on 16:9 is widened", output_size((1680, 1050), (1920, 1080), 0, "auto") == (1866, 1050));
    check("native 16:9 is untouched", output_size((2560, 1440), (2560, 1440), 0, "auto") == (2560, 1440));
    check("ultrawide is untouched and scales in proportion", output_size((3440, 1440), (3440, 1440), 1080, "auto") == (2580, 1080));
    check("a mode wider than the display is untouched", output_size((1920, 1080), (2560, 1600), 0, "auto") == (1920, 1080));
    check("stretched with a lower height setting", output_size((1280, 960), (1920, 1080), 720, "auto") == (1280, 720));
    check("'source' never changes the shape", output_size((1440, 1080), (2560, 1440), 0, "source") == (1440, 1080));
    check("a fixed ratio is applied", output_size((2560, 1440), (2560, 1440), 0, "4:3") == (1920, 1440) && output_size((1440, 1080), (1920, 1080), 0, "16:9") == (1920, 1080));
    check("a bad ratio falls back to the source", output_size((1920, 1080), (1920, 1080), 0, "wide") == (1920, 1080));
    check("17:9 mode next to 16:9 counts as 16:9", win::native_mode(&[(1920, 1080), (4096, 2160), (3840, 2160)]) == (3840, 2160));
    check("largest mode is the display's shape", win::native_mode(&[(2160, 1440), (2560, 1440), (1920, 1080)]) == (2560, 1440));

    let game_in = |w: win::WinInfo| {
        use crate::gamedetect::{decide, Env, Library, Memory, Prefs};
        let d = decide(&[w], &Library::default(), &Prefs { desktop: true, ..Prefs::none() }, &Env { window_capture: true, dda: false, d3d_fullscreen: false, now: 0.0 }, &mut Memory::default(), &|_| true);
        d.window.map(|_| d.why.game)
    };
    let front = |exe: &str, title: &str, fullscreen: bool| win::WinInfo { hwnd: 1, pid: 1, exe: exe.into(), title: title.into(), fullscreen, popup: fullscreen, caption: !fullscreen, foreground: true, width: 1920, height: 1080, ..Default::default() };
    let id = |exe: &str, title: &str, fs: bool| game_in(front(exe, title, fs));
    {
        let java = r"C:\Program Files\Java\jre\bin\javaw.exe";
        let with_class = |class: &str| game_in(win::WinInfo { class: class.into(), ..front(java, "Custom Client", false) });
        let mc = Some("Minecraft");
        check("Minecraft clients are found by their window title", id(java, "Lunar Client (1.8.9-a1b2c3/master)", false).as_deref() == mc && id(java, "Badlion Minecraft Client v4.1 (1.8.9)", false).as_deref() == mc);
        check("Minecraft is found by its window class", with_class("GLFW30").as_deref() == mc && with_class("LWJGL").as_deref() == mc && with_class("SunAwtFrame").is_none());
        check("Minecraft is found by its launcher's Java folder", id(r"C:\Users\me\.lunarclient\jre\zulu17\bin\javaw.exe", "", false).as_deref() == mc && id(r"C:\Users\me\AppData\Roaming\.minecraft\runtime\java-runtime-gamma\bin\javaw.exe", "Untitled", false).as_deref() == mc);
        check("a fullscreen Java window is Minecraft, a windowed Java tool is not", id(java, "", true).as_deref() == mc && id(java, "Some Tool", false).is_none());
        check("a Minecraft launcher is not the game", id(r"C:\XboxGames\Minecraft Launcher\Content\Minecraft Launcher.exe", "Minecraft Launcher", true).is_none() && id(r"C:\Users\me\AppData\Local\Programs\lunarclient\Lunar Client.exe", "Lunar Client", true).is_none());
        check("a VPN filling the screen is not a game", id(r"C:\Program Files (x86)\ExpressVPN\expressvpn-ui\ExpressVPN.exe", "ExpressVPN", true).is_none());
        let c = crate::games::canonical;
        check("one name per game", c("Overwatch 2") == "Overwatch" && c("overwatch") == "overwatch" && c("Minecraft 1.8.9") == "Minecraft" && c("Lunar Client (1.8.9-abc/master)") == "Minecraft" && c("Java(TM) Platform SE binary") == "Minecraft" && c("Risk of Rain 2") == "Risk of Rain 2");
        check("names that are no game become Desktop", c("ExpressVPN") == "Desktop" && c("Screen Recording") == "Desktop" && c("Google Chrome") == "Desktop" && c("  ") == "Desktop");
        check("other Minecraft titles keep their names", c("Minecraft Dungeons") == "Minecraft Dungeons" && c("Minecraft Launcher") == "Desktop");
    }
    check("Steam game is named after its folder", id(r"D:\SteamLibrary\steamapps\common\Risk of Rain 2\Risk of Rain 2.exe", "", false).as_deref() == Some("Risk of Rain 2"));
    check("known exe gets its proper name", id(r"C:\Riot Games\VALORANT\live\ShooterGame\Binaries\Win64\VALORANT-Win64-Shipping.exe", "", true).as_deref() == Some("Valorant"));
    check("known exe outside a game folder, windowed", id(r"C:\Program Files (x86)\Overwatch\_retail_\Overwatch.exe", "", false).as_deref() == Some("Overwatch"));
    check("Minecraft is told from Java by its title", id(r"C:\Program Files\Java\bin\javaw.exe", "Minecraft 1.21.4", false).as_deref() == Some("Minecraft") && id(r"C:\Program Files\Java\bin\javaw.exe", "Some Tool", false).is_none());
    check("a fullscreen browser is not a game", id(r"C:\Program Files\Google\Chrome\Application\chrome.exe", "YouTube", true).is_none());
    check("a launcher in a game folder is not a game", id(r"C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\wallpaper64.exe", "", true).is_none());
    check("a windowed unknown app is not a game", id(r"C:\Tools\thing.exe", "", false).is_none());
    check("a fullscreen unknown app is treated as a game", id(r"C:\Nowhere\MyIndieGame.exe", "", true).as_deref() == Some("MyIndieGame"));

    {
        use crate::core::capture_plan;
        use crate::settings::{Keybind, Settings};
        let bind = |monitor: i32, seconds: u32| Keybind { monitor, seconds, ..Default::default() };
        let with = |monitor: u32, binds: Vec<Keybind>| Settings { monitor, keybinds: binds, ..Default::default() };
        check("monitors: default settings buffer the capture monitor only", capture_plan(&Settings::default(), 2) == vec![(0, 30)]);
        let d = Settings::default();
        check("default keybinds: one, F8 saves the last 30 s", d.keybinds.len() == 1 && d.keybinds[0].key == "F8" && !d.keybinds[0].shift && d.keybinds[0].seconds == 30 && d.keybinds[0].action == "clip");
        let kept: Settings = serde_json::from_str(r#"{"keybinds":[{"id":"kb-30s","key":"F8","seconds":30},{"id":"kb-10m","key":"F8","shift":true,"seconds":600}]}"#).unwrap_or_default();
        check("saved keybinds are kept (an old Shift+F8 ten-minute bind stays)", kept.keybinds.len() == 2 && kept.keybinds[1].shift && kept.keybinds[1].seconds == 600);
        check("monitors: a bind for monitor 2 adds its buffer", capture_plan(&with(0, vec![bind(-1, 30), bind(1, 60)]), 2) == vec![(0, 30), (1, 60)]);
        check("monitors: each monitor is buffered once", capture_plan(&with(0, vec![bind(1, 30), bind(1, 45), bind(-1, 20), bind(0, 10)]), 2) == vec![(0, 20), (1, 45)]);
        check("monitors: a bind for a monitor that is gone counts as the capture monitor", capture_plan(&with(1, vec![bind(5, 90), bind(-1, 30)]), 2) == vec![(1, 90)]);
        check("monitors: a gone capture monitor falls back to the first", capture_plan(&with(3, vec![bind(-1, 30), bind(1, 40)]), 2) == vec![(0, 30), (1, 40)]);
        check("monitors: -1 follows the capture monitor", capture_plan(&with(1, vec![bind(-1, 30), bind(0, 40)]), 2) == vec![(1, 30), (0, 40)]);
        check("monitors: a 10-minute bind on one monitor does not lengthen the other", capture_plan(&with(0, vec![bind(0, 600), bind(1, 30)]), 2) == vec![(0, 600), (1, 30)]);
        let mut other = with(0, vec![bind(1, 120), bind(1, 30)]);
        check("monitors: a capture monitor with no bind of its own keeps the shortest clip length", capture_plan(&other, 2) == vec![(0, 30), (1, 120)]);
        other.keybinds.push(Keybind { action: "toggle".into(), monitor: 0, seconds: 900, ..Default::default() });
        check("monitors: only clip binds count", capture_plan(&other, 2) == vec![(0, 30), (1, 120)]);
        check("monitors: lengths are clamped", capture_plan(&with(0, vec![bind(-1, 1), bind(1, 99_999)]), 2) == vec![(0, 5), (1, 3600)]);
        let old: Keybind = serde_json::from_str(r#"{"id":"kb-30s","key":"F8","action":"clip","seconds":30}"#).unwrap_or_default();
        let new: Keybind = serde_json::from_str(r#"{"id":"kb-m2","key":"F9","action":"clip","seconds":30,"monitor":1}"#).unwrap_or_default();
        check("a keybind saved without a monitor clips the capture monitor (-1)", old.monitor == -1 && old.id == "kb-30s" && Keybind::default().monitor == -1);
        check("a keybind's monitor is read back", new.monitor == 1 && serde_json::to_value(&new).ok().and_then(|v| v["monitor"].as_i64()) == Some(1));
        let mons = win::monitors();
        let cfgs = crate::core::capture_cfgs(&with(0, vec![bind(-1, 30), bind((mons.len() as i32) - 1, 45)]));
        check("each buffered monitor gets its own capture size and buffer length", cfgs.len() == mons.len().min(2) && cfgs.iter().all(|c| { let m = &mons[c.monitor as usize]; c.hz == m.hz && c.height == m.height }) && cfgs.last().is_some_and(|c| c.max_secs == 50.0));
    }

    for m in win::monitors() {
        let (w, h) = output_size((m.width, m.height), (m.native_width, m.native_height), 0, "auto");
        lines.borrow_mut().push(format!("INFO monitor {}: mode {}x{} @ {} Hz, display shape {}x{}, auto clip size {}x{}", m.index, m.width, m.height, m.hz, m.native_width, m.native_height, w, h));
    }
    match win::windows().into_iter().find(|w| w.foreground) {
        Some(f) => lines.borrow_mut().push(format!("INFO foreground: fullscreen={} game={:?} exe={}", f.fullscreen, game_in(f.clone()), std::path::Path::new(&f.exe).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())),
        None => lines.borrow_mut().push("INFO foreground: none".into()),
    }
    if let Some(exe) = icon_exe {
        let mut games = crate::games::Games::load();
        games.note("Icon Test", exe);
        let icon = games.list.iter().find(|g| g.name == "Icon Test").map(|g| g.icon.clone()).unwrap_or_default();
        check("an exe's icon is saved as a PNG", std::fs::metadata(&icon).map(|m| m.len() > 200).unwrap_or(false));
        lines.borrow_mut().push(format!("INFO icon file: {icon}"));
    }
    let _ = discord_id;
    let _ = std::fs::write(report_path, lines.borrow().join("\n") + "\n");
}

