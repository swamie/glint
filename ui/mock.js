if (!window.__TAURI__) {
  const now = Date.now();
  const asJson = (v) => (v === undefined ? null : v instanceof ArrayBuffer ? v.slice(0) : JSON.parse(JSON.stringify(v)));
  const CLIPS_DIR = "C:\\Users\\you\\Videos\\Glint";
  const sanitizeFilename = (s) => [...String(s).replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").split(/\s+/).join(" ").replace(/^[. ]+|[. ]+$/g, "")].slice(0, 60).join("").replace(/[. ]+$/, "") || "Clip";
  const inClipsDir = (path) => String(path).toLowerCase().startsWith(CLIPS_DIR.toLowerCase() + "\\");
  const clip = (i, title, game, mins, dur, extra = {}) => ({
    id: "c" + i, path: `${CLIPS_DIR}\\${extra.folder ? extra.folder + "\\" : ""}${sanitizeFilename(title)}.mp4`, title, game, created: now - mins * 60000, duration: dur, size: dur * 2.4e6,
    width: 2160, height: 1440, fps: 60, favorite: false, kind: "clip", thumb: "", audio_tracks: 3, folder: "", ...extra,
  });
  const folders = ["Best of"];
  const games = [{ name: "Overwatch", exe: "", icon: "", custom_icon: false }];
  const listeners = {};
  window.__mockCalls = [];
  const mockPolls = (() => {
    const sec = Math.floor(now / 1000);
    const polls = [
      { id: 101, question: "Which feature should come next?", options: [{ id: 1, text: "Trim clips right in the overlay" }, { id: 2, text: "Backups to my own cloud drive" }, { id: 3, text: "More editor effects" }, { id: 4, text: "Better GIF export" }],
        multiple: false, allow_comment: false, opens: sec - 3600, closes: sec + 86400 + 4 * 3600 + 120, closed: false, voted: null, base: { 1: 41, 2: 27, 3: 33, 4: 12 } },
      { id: 102, question: "Which games do you clip the most?", options: [{ id: 5, text: "Valorant" }, { id: 6, text: "Counter-Strike 2" }, { id: 7, text: "Overwatch 2" }, { id: 8, text: "Minecraft" }, { id: 9, text: "Something else" }],
        multiple: true, allow_comment: true, opens: sec - 7200, closes: sec + 2 * 86400 - 600, closed: false, voted: null, base: { 5: 58, 6: 44, 7: 39, 8: 21, 9: 30 }, totalBase: 117 },
      { id: 103, question: "Should clips be saved as HEVC by default?", options: [{ id: 10, text: "Yes, smaller files" }, { id: 11, text: "No, keep H.264" }, { id: 12, text: "I don't mind" }],
        multiple: false, allow_comment: false, opens: sec - 5 * 86400, closes: sec - 86400, closed: true, voted: null, base: { 10: 96, 11: 61, 12: 43 } },
    ];
    const view = (p) => {
      const show = p.voted || p.closed;
      const counts = Object.fromEntries(p.options.map((o) => [String(o.id), (p.base[o.id] || 0) + (p.voted?.includes(o.id) ? 1 : 0)]));
      const total = (p.totalBase ?? Object.values(p.base).reduce((a, b) => a + b, 0)) + (p.voted ? 1 : 0);
      const { base, totalBase, ...rest } = p;
      return { ...rest, options: p.options.map((o) => ({ ...o })), voted: p.voted ? [...p.voted] : null, results: show ? { total, counts } : null };
    };
    const api = {
      polls,
      list: () => polls.map(view),
      vote: async ({ poll, options, comment }) => {
        await new Promise((r) => setTimeout(r, 500));
        if (/fail/i.test(comment || "")) throw "Could not reach the polls server. Try again later.";
        const p = polls.find((x) => x.id === poll);
        if (!p || p.closed) throw "This poll has ended.";
        p.voted = [...options];
        const out = view(p);
        window.__mockEmit("polls-changed", polls.map(view));
        return out;
      },
    };
    window.__mockPolls = api;
    return api;
  })();
  const state = {
    settings: {
      screenshot_format: "png", clip_format: "mp4", record_format: "mp4", record_folder: "Recordings", record_tracks: true, rec_button: false, monitor_id: "", monitor_fps: {}, monitor_height: {}, chroma444: false, plugins: {},
      screenshot_screen: "mouse",
      shot_button: true,
      shot_preview: true,
      clip_details: true,
      card_ext: true,
      css_corners: false,
      clips_dir: "C:\\Users\\you\\Videos\\Glint", game_folders: false, clip_name: [{ kind: "game" }, { kind: "date" }, { kind: "time" }], monitor: 0, height: 0, fps: 60, quality: "high", bitrate: 0, encoder: "auto", method: "auto", buffer: "mixed", buffer_ram_secs: 30, buffer_dir: "",
      cursor: true, capture_light: false, clip_press: "single", clip_hold_ms: 500, gpu_window: false, gpu_window_set: false, desktop_audio: true, mic: true, mic_denoise: false, mic_mono: false, split_audio: true, game_audio: false, desktop_device: "", game_desktop_audio: false, desktop_gain_db: -3, mic_gain_db: 0, game_gain_db: 0, discord_audio: true, discord_gain_db: 4, app_sources: [{ id: "a1", name: "Spotify", exe: "spotify", on: true, gain_db: -8 }], mic_device: "Microphone (Old Webcam)", capture_mode: "desktop", game_auto: true, game_pick: "", game_pick_path: "", game_exes: [], not_game_exes: [], record_on_start: true, sound: true, sound_name: "chirp", sound_volume: 40, sound_file: "", rec_sound: true, sound_start: 0, sound_end: 0, shot_sound_name: "same", shot_sound_volume: 40, shot_sound_file: "", shot_sound_start: 0, shot_sound_end: 0,
      ui_zoom: 100, blur_parallel: 2, language: "en", aspect: "auto", theme: "glint", custom_css: "", icon_theme: false, icon_accent: "", icon_accent_2: "", card_tags: [], nav_opacity: 60, theme_order: [], gif: { width: 480, fps: 20, max_mb: 0, copy: false }, upscale: { height: 2160, filter: "sharp", quality: "high", encoder: "auto", codec: "h264" }, rules: [], rules_after_export: "", canvas_presets: [], color_presets: [{ name: "Mine", brightness: 1.05, contrast: 1.1, saturation: 1.2, gamma: 1, sharpness: 0, temperature: 0, glow: 0 }], editor_keys: {}, show_empty_main: false, renders_button: "auto", autostart: false, close_to_tray: true, game_tray: false, update_check: true, polls: true, update_auto: true, update_early: false, plugins_auto: true,
      compress_mb: 10, ui_sounds: false, ui_sounds_hover: false, ui_sounds_volume: 50, ui_sounds_preset: "soft",
      compress: { sizes: [10, 20, 50, 500], preset: "veryfast", audio_kbps: 0, max_height: 0, max_fps: 0, audio: "first", dest: "beside", dest_dir: "", copy: true }, theme_colors: {}, theme_presets: [{ id: "tp-mock1", name: "Night pink", base: "midnight", colors: { accent: "#ff7ab8" }, css: "", tokens: {}, v: 0 }], theme_preset: "", theme_edits: {}, backdrop: "", hw_decode: "off", export_priority: "low", folder_colors: { "Best of": "#e5484d" }, folder_icons: { "Best of": "trophy" },
      share: { url: "https://clips.glintclip.com", token: "", name: "", name_secret: "", copy: true, ask_offload: true, enabled: false },
      ffmpeg_path: "", blur_path: "",
      keybinds: [
        { id: "a", ctrl: false, shift: false, alt: false, win: false, key: "F8", action: "clip", seconds: 30, monitor: -1, monitor_id: "", hold_action: "", hold_seconds: 60 },
        { id: "c", ctrl: true, shift: false, alt: true, win: false, key: "KeyR", action: "toggle", seconds: 30, monitor: -1, monitor_id: "", hold_action: "", hold_seconds: 60 },
      ],
      blur: {
        blur: true, amount: 1, output_fps: 60, weighting: "equal", gamma: 1, interpolate: true, interpolated_fps: "5x", cap_interpolation: true, interpolation_method: "svp",
        pre_interpolate: false, pre_interpolated_fps: "360", deduplicate: true, deduplicate_method: "svp", encode_preset: "h264", quality: 16, copy_dates: false,
        gpu_decoding: true, gpu_interpolation: true, gpu_encoding: true, gpu_type: "nvidia", rife_gpu: -1,
        timescale: false, input_timescale: 1, output_timescale: 1, adjust_audio_pitch: false, filters: false, brightness: 1, saturation: 1, contrast: 1,
        advanced: false, deduplicate_range: 2, deduplicate_threshold: 0.001, container: "mp4", ffmpeg_filters: "", debug: false,
        gaussian_std_dev: 1, gaussian_mean: 2, gaussian_bound: "[0,2]", svp_preset: "weak", svp_algorithm: 13, block_size: 8, mask_area: 0, rife_model: "rife-v4.26_ensembleFalse",
      },
    },
    monitors: [],
    status: { recording: true, encoder: "nvenc", method: "wgc", width: 2560, height: 1440, fps: 60, fps_actual: 59.9, buffer_secs: 412, buffer_max: 600, buffer_bytes: 3.1e7, buffer_disk_bytes: 2.8e8, ram_total: 3.2e8, cpu_pct: 0.9, ram_app: 4.4e7, ram_ffmpeg: 8.5e7, ram_window: 1.6e8, max_mbps: 15, error: "", encoder_note: "", keys_hidden_in: "", game: "Overwatch", session_game: "", session_start: 0, game_audio: "off", app_audio: { discord: "capturing", a1: "waiting" }, border: "off", capture_mode: "desktop", capture_target: "" },
    auto: { encoder: "nvenc", method: "wgc", method_why: "", aspect_width: 2560, aspect_height: 1440, widened: true, auto_mbps: 17.7, border: { build: 26300, configurable: true, main: "Allow", desktop_apps: "Allow", device: "Allow", can_remove: true } },
    ffmpeg: "C:\\tools\\ffmpeg\\bin\\ffmpeg.exe", blur: "C:\\tools\\blur\\blur-cli.exe", version: "0.1.8",
    hardware: { gpus: [{ name: "NVIDIA GeForce RTX 5060 Ti", vendor: "nvidia" }], cpu: "11th Gen Intel(R) Core(TM) i5-11600", gpu: { name: "NVIDIA GeForce RTX 5060 Ti", vendor: "nvidia" }, encoder: "nvenc", windows_build: 26300 },
    store: false,
  };
  const SETTINGS = Object.keys(state.settings);
  try { Object.assign(state.settings, JSON.parse(localStorage.getItem("mock.settings") || "{}")); } catch {}
  const mockWhy = (st, set) => {
    if (st.capture_mode !== "game" || !st.recording) return { code: "", game: "", monitor: 0, evidence: [], detail: "", excluded: false };
    const pick = set.game_pick || "";
    const ev = pick ? ["pick"] : ["known", "library:blizzard", "fullscreen"];
    const game = pick ? pick.replace(/\.exe$/i, "") : "Overwatch";
    const implied = { window: "window", screen: "no_window_capture", screen_failed: "exclusive" }[st.capture_target]
      || (pick ? "waiting_pick" : set.game_auto === false ? "auto_off" : "waiting");
    const code = window.__mockCapWhy || implied;
    const waiting = ["waiting", "waiting_pick", "auto_off"].includes(code);
    return { code, game: waiting && code !== "waiting_pick" ? "" : game, monitor: window.__mockCapWhy ? 1 : 0, evidence: waiting ? [] : ev, detail: "", excluded: false };
  };
  const MOCK_MONS = [
    { index: 0, name: "DISPLAY1", adapter: "NVIDIA GeForce RTX 5060 Ti", id: "\\\\?\\DISPLAY#MOCK1#{e6f07b5f}", width: 2560, height: 1440, hz: 280, primary: true, x: 0, y: 0, native_width: 2560, native_height: 1440 },
    { index: 1, name: "DISPLAY2", adapter: "NVIDIA GeForce RTX 5060 Ti", id: "\\\\?\\DISPLAY#MOCK2#{e6f07b5f}", width: 1680, height: 1050, hz: 60, primary: false, x: -1680, y: -620, native_width: 1680, native_height: 1050 },
    { index: 2, name: "DISPLAY3", adapter: "NVIDIA GeForce RTX 5060 Ti", id: "\\\\?\\DISPLAY#MOCK3#{e6f07b5f}", width: 1080, height: 1920, hz: 75, primary: false, x: 2560, y: -240, native_width: 1080, native_height: 1920 },
  ];
  const mockMons = () => MOCK_MONS.slice(0, Math.max(1, Math.min(3, +(window.__mockMonitors || 2))));
  state.monitors = mockMons();
  const mockPreview = (i, width) => {
    const m = mockMons()[i];
    if (!m) throw "No such monitor";
    if (window.__mockPreviewFails) throw "The monitor's picture could not be copied";
    const w = Math.max(64, Math.min(640, width || 320)), h = Math.round((w * m.height) / m.width);
    const hue = [210, 140, 25][i] ?? 300, sec = new Date().getSeconds();
    const bar = ((sec % 10) / 10) * w;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,38%)"/><stop offset="1" stop-color="hsl(${hue + 40},60%,18%)"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/><rect x="${bar}" y="${h * 0.78}" width="${w * 0.12}" height="${h * 0.06}" rx="3" fill="#fff" opacity=".8"/><rect x="${w * 0.06}" y="${h * 0.08}" width="${w * 0.5}" height="${h * 0.06}" rx="3" fill="#fff" opacity=".35"/><text x="50%" y="56%" font-family="sans-serif" font-weight="700" font-size="${Math.round(h * 0.32)}" fill="#fff" opacity=".9" text-anchor="middle">${i + 1}</text></svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  };
  const syncCaptures = () => {
    const st = state.status, set = state.settings;
    st.session_game = window.__mockSession?.game || "";
    st.session_start = window.__mockSession?.start || 0;
    st.capture_mode = set.capture_mode === "game" ? "game" : "desktop";
    st.capture_target = st.capture_mode === "game" && st.recording ? window.__mockCapTarget || "window" : "";
    st.capture_why = mockWhy(st, set);
    st.game_audio = !set.game_audio && !(set.split_audio && (set.capture_mode === "game" ? set.game_desktop_audio : set.desktop_audio)) ? "off" : st.session_game || st.capture_mode === "game" ? "capturing" : "waiting";
    const told = () => ({ ...st, ...window.__mockStatus });
    if (st.capture_target === "waiting") { st.captures = []; return told(); }
    const cap = state.monitors.find((m) => m.index === set.monitor) || state.monitors[0];
    const named = set.keybinds.filter((k) => k.action === "clip" && k.monitor >= 0 && k.monitor !== cap.index).map((k) => k.monitor);
    const others = state.monitors.filter((m) => named.includes(m.index));
    st.captures = [cap, ...others].map((m) => {
      const primary = m === cap;
      const own = Object.entries(set.monitor_fps || {}).find(([k]) => k.toLowerCase() === String(m.id).toLowerCase());
      const fps = Math.min(own ? own[1] : set.fps, Math.max(60, m.hz));
      return { monitor: m.index, name: m.name, width: primary ? st.width : m.width, height: primary ? st.height : m.height, fps: primary ? st.fps : fps, fps_actual: primary ? st.fps_actual : fps - 0.1, buffer_secs: st.buffer_secs, buffer_max: st.buffer_max, error: primary ? st.error : window.__mockCapError || "", primary };
    });
    return told();
  };
  let clips = [
    clip(1, "osu! 2026-11-12 21-14-03", "osu!", 12, 31, { favorite: true, folder: "Best of", path: "C:\\Users\\you\\Videos\\Glint\\Best of\\osu! 2026-11-12 21-14-03.mp4" }),
    clip(2, "Overwatch 2026-11-12 20-02-44", "Overwatch", 84, 20, { path: "/__test.mp4" }),
    clip(3, "osu! 2026-11-12 19-40-10 (trimmed, blur)", "osu!", 106, 31, { kind: "blur", made: ["trim", "blur"] }),
    clip(4, "Deadlock 2026-11-11 23-51-09", "Deadlock", 1300, 30),
    clip(5, "Risk of Rain 2 2026-11-10 18-22-31", "Risk of Rain 2", 2900, 121),
    clip(6, "Desktop 2026-11-09 14-05-56", "Desktop", 4400, 30),
    clip(7, "osu! 2026-11-08 22-10-40 (trimmed)", "osu!", 5800, 14, { kind: "trim" }),
    clip(8, "insane cass ult denial", "Minecraft", 7200, 60, { path: "C:\\Users\\you\\Videos\\Glint\\Minecraft\\insane cass ult denial.MKV" }),
    clip(9, "Valorant 2026-11-06 21-40-55", "Valorant", 8700, 30),
    clip(10, "Valorant 2026-11-06 21-40-55 (discord)", "Valorant", 8690, 30, { kind: "discord", size: 9.4e6 }),
    clip(11, "Overwatch 2026-11-12 20-02-44", "Overwatch", 80, 4, { kind: "gif", path: "/__mock.gif", width: 480, height: 270, fps: 20, audio_tracks: 0, size: 3.2e6 }),
    clip(12, "Overwatch 2026-11-12 20-05-10", "Overwatch", 75, 0, { kind: "shot", path: "/__mock-shot.svg", width: 2560, height: 1440, fps: 0, audio_tracks: 0, size: 2.1e6, thumb: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#345"/><circle cx="80" cy="45" r="20" fill="#fa0"/></svg>')}` }),
  ];
  const clipOfDroppedFile = new Map();
  const clipOf = (id) => { const c = clips.find((x) => x.id === id); if (!c) throw "Clip not found"; return c; };
  const isTheirs = (c) => c.kind === "import" && !inClipsDir(c.path);
  const isBusy = (id) => jobs.some((j) => j.clip_id === id && ["queued", "running"].includes(j.state));
  const renameFile = (c, title) => {
    c.title = title;
    if (isTheirs(c) || c.path.startsWith("data:")) return;
    const web = c.path.startsWith("/"), own = c.path.split(/[?&]file=/)[0], ext = own.split("?")[0].match(/\.[^.\\/]+$/)?.[0] || ".mp4";
    const at = (name) => (web ? `${own}${own.includes("?") ? "&" : "?"}file=/${name}${ext}` : c.path.replace(/[^\\]*$/, "") + name + ext);
    const taken = (p) => clips.some((x) => x !== c && x.path.toLowerCase() === p.toLowerCase());
    let path = at(sanitizeFilename(title));
    for (let n = 2; taken(path); n++) path = at(`${sanitizeFilename(title)} (${n})`);
    c.path = path;
  };
  const moveTo = (c, folder) => {
    c.folder = folder;
    if (inClipsDir(c.path)) c.path = `${CLIPS_DIR}\\${folder ? folder + "\\" : ""}${c.path.split("\\").pop()}`;
  };
  const shareLinks = {};
  const MOCK_VIDEO_SECS = 20;
  let drafts = [];
  const MOCK_SLOT = MOCK_VIDEO_SECS / 20;
  const mockProj = {
    list: [],
    seq: 0,
    changed: () => window.__mockEmit("projects-changed", null),
    active: (j) => ["queued", "running"].includes(j.state),
    busy: (id) => jobs.some((j) => j.kind === "join" && j.project === id && mockProj.active(j)),
    view: (p) => {
      if (p.virt) return { id: p.id, name: p.name, created: p.created, modified: p.modified, clip: mockProj.virtual(p), virtual: true, clips: p.clips.map((c) => ({ ...c })), exported: p.exported, size: 0, busy: false };
      const clip = drafts.find((d) => d.id === p.id) || null;
      return { id: p.id, name: p.name, created: p.created, modified: p.modified, clip: clip && { ...clip, joins: [...clip.joins], join_names: [...clip.join_names] }, virtual: false, clips: p.clips.map((c) => ({ ...c })), exported: p.exported, size: clip ? clip.size : 0, busy: mockProj.busy(p.id) };
    },
    virtual: (p) => {
      if (!p.clips.length && !p.base) return null;
      let at = 0;
      const sources = [], joins = [], names = [];
      if (p.base) {
        const b = p.base, nm = (i) => b.join_names[i] || `Clip ${i + 1}`;
        const inner = [{ at: 0, title: nm(0) }, ...b.joins.map((j, i) => ({ at: j, title: nm(i + 1) }))];
        for (const x of inner) { joins.push(x.at); names.push(x.title); }
        sources.push({ clip: p.id, path: b.path, title: p.name, duration: b.duration, start: 0, width: b.width, height: b.height, fps: b.fps, audio_tracks: b.audio_tracks, thumb: "", missing: false, draft: true, inner });
        at = b.duration;
      }
      for (const pc of p.clips.slice(p.base ? p.baseClips || 0 : 0)) {
        const c = window.__mockMissing === pc.id ? null : clips.find((x) => x.id === pc.id);
        const s = pc.blank
          ? { clip: pc.id, path: "/__test.mp4?src=blank", title: pc.title, duration: pc.duration, start: at, width: pc.width, height: pc.height, fps: pc.fps, audio_tracks: 0, thumb: "", missing: false, blank: true }
          : c
          ? { clip: pc.id, path: `/__test.mp4?src=${pc.id}`, title: c.title, duration: pc.duration, start: at, width: c.width, height: c.height, fps: c.fps, audio_tracks: c.audio_tracks, thumb: c.thumb || "", missing: false }
          : { clip: pc.id, path: "", title: pc.title, duration: pc.duration, start: at, width: pc.width, height: pc.height, fps: pc.fps, audio_tracks: pc.audio_tracks, thumb: "", missing: true };
        joins.push(at);
        names.push(s.title);
        at += pc.duration;
        sources.push(s);
      }
      const f = sources[0];
      return {
        id: p.id, draft: true, virtual: true, kind: "joined", title: p.name, game: (p.clips[0] || {}).game || "", created: p.created, duration: at,
        width: f.width, height: f.height, fps: f.fps, path: "", joins, join_names: names,
        audio_tracks: f.audio_tracks, sources, thumb: (sources.find((s) => s.thumb) || {}).thumb || "", size: p.clips.reduce((n, c) => n + (c.size || 0), 0), folder: "", favorite: false,
      };
    },
    len: (p) => (p.base ? p.base.duration + p.clips.slice(p.baseClips || 0).reduce((s, c) => s + c.duration, 0) : p.clips.reduce((s, c) => s + c.duration, 0)),
    keep: (c) => ({ id: c.id, title: c.title, duration: Math.min(c.duration, MOCK_VIDEO_SECS), size: c.size, width: c.width, height: c.height, fps: c.fps, audio_tracks: c.audio_tracks, game: c.game }),
    addNow: (p, ids) => {
      const uniq = [...new Set(ids)];
      if (!uniq.length) throw "Pick at least one clip to add";
      if (p.clips.length + uniq.length > 500) throw "A project takes at most 500 clips";
      const picked = uniq.map((id) => clips.find((c) => c.id === id));
      if (picked.some((c) => !c)) throw "Clip not found";
      const added = picked.map(mockProj.keep);
      let at = mockProj.len(p);
      if (at + added.reduce((s, c) => s + c.duration, 0) > 14400) throw "A project takes at most 4 hours of clips";
      const starts = added.map((c) => { const s = at; at += c.duration; return s; });
      p.virt = true;
      p.clips.push(...added);
      p.modified = Math.max(Date.now(), p.modified + 1);
      p.exported = false;
      mockProj.changed();
      return { project: mockProj.view(p), added: added.map((c) => ({ ...c })), starts, titles: added.map((c) => c.title), job_id: "", mode: "reference", secs: 0 };
    },
    make: (name, virt = true) => {
      const now = Date.now();
      const p = { id: "p" + now + "-" + mockProj.seq++, name: String(name || "").trim().slice(0, 100) || "New project", created: now, modified: now, clips: [], exported: false, state: null, virt };
      mockProj.list.push(p);
      return p;
    },
    remove: (id) => { mockProj.list = mockProj.list.filter((p) => p.id !== id); drafts = drafts.filter((d) => d.id !== id); },
    add: (p, ids, fromJoin) => {
      const uniq = [...new Set(ids)];
      if (!uniq.length) throw "Pick at least one clip to add";
      const hasDraft = drafts.some((d) => d.id === p.id);
      const pending = jobs.filter((j) => j.kind === "join" && j.project === p.id && mockProj.active(j));
      const have = (hasDraft ? p.clips.length : 0) + pending.reduce((s, j) => s + j.picked.length, 0);
      if (have + uniq.length > 500) throw "A project takes at most 500 clips";
      const picked = uniq.map((id) => clips.find((c) => c.id === id));
      if (picked.some((c) => !c)) throw "Clip not found";
      const secs = (hasDraft ? p.clips.reduce((s, c) => s + c.duration, 0) : 0) + pending.reduce((s, j) => s + j.picked.reduce((a, c) => a + c.duration, 0), 0);
      if (secs + picked.reduce((s, c) => s + c.duration, 0) > 14400) throw "A project takes at most 4 hours of clips";
      const key = "join:" + (hasDraft ? [p.id, ...uniq] : uniq).join(",");
      if (jobs.some((j) => j.clip_id === key && mockProj.active(j))) throw "Those clips are already being joined";
      const job = { id: "j" + Date.now() + jobs.length, clip_id: key, title: p.name, kind: "join", state: "queued", pct: 0, message: "", result_id: "", queued: Date.now(), project: p.id, picked, fromJoin };
      jobs.push(job);
      const answer = jobAsRustSendsIt(job);
      mockProj.pump();
      mockProj.changed();
      return answer;
    },
    pump: () => {
      if (jobs.some((j) => j.kind === "join" && j.state === "running")) return;
      const job = jobs.find((j) => j.kind === "join" && j.state === "queued");
      if (!job) { window.__mockEmit("jobs-changed", jobList()); return; }
      job.state = "running";
      const tick = setInterval(() => {
        if (job.state !== "running") { clearInterval(tick); mockProj.pump(); mockProj.changed(); return; }
        job.pct = Math.min(100, job.pct + 10);
        if (job.pct >= 100) {
          clearInterval(tick);
          mockProj.finish(job);
          mockProj.pump();
        }
        window.__mockEmit("jobs-changed", jobList());
      }, 200);
      window.__mockEmit("jobs-changed", jobList());
    },
    finish: (job) => {
      const p = mockProj.list.find((x) => x.id === job.project);
      if (!p || window.__mockAddFails) {
        job.state = "error";
        job.message = p ? `The video file of "${job.picked[0].title}" is missing` : "Project not found";
        if (p && job.fromJoin && !drafts.some((d) => d.id === p.id)) mockProj.remove(p.id);
        mockProj.changed();
        return;
      }
      const old = drafts.find((d) => d.id === p.id);
      const round = (x) => Math.round(x * 1000) / 1000;
      const titles = job.picked.map((c) => c.title);
      let joins, names, starts;
      const before = old ? old.join_names.length : 0;
      starts = titles.map((_, i) => round((before + i) * MOCK_SLOT));
      if (!old) {
        joins = starts.slice(1);
        names = titles;
      } else {
        joins = [...old.joins, ...starts];
        names = [...old.join_names, ...titles];
      }
      const length = round(names.length * MOCK_SLOT);
      const gen = ++mockProj.seq;
      const first = old || job.picked[0];
      const made = {
        ...first, id: p.id, title: p.name, kind: "joined", draft: true, created: old ? old.created : Date.now(),
        duration: length, size: (old ? old.size : 0) + job.picked.reduce((s, c) => s + c.size, 0), joins, join_names: names,
        path: `/__test.mp4?draft=${p.id}-${gen}`, favorite: false, folder: first.folder || "",
      };
      drafts = drafts.filter((d) => d.id !== p.id);
      drafts.push(made);
      const added = job.picked.map((c) => ({ id: c.id, title: c.title, duration: c.duration }));
      if (!old) p.clips = [];
      p.clips.push(...added);
      p.modified = Math.max(Date.now(), p.modified + 1);
      p.exported = false;
      job.state = "done";
      job.pct = 100;
      job.result_id = p.id;
      window.__mockEmit("project-changed", { project: mockProj.view(p), job_id: job.id, added, mode: "copy", secs: 2, starts, titles });
      mockProj.changed();
    },
  };
  window.__mockProjects = mockProj;
  const mockExports = [];
  let mockExportRuns = 0;
  async function mockExportRun(id, join) {
    if (mockExports.some((x) => x.id === id && !x.cancelled)) throw "already-exporting";
    const job = { id, run: ++mockExportRuns, cancelled: false };
    mockExports.push(job);
    let ended = "stopped";
    try { await mockExportSteps(job, join); ended = "done"; }
    finally {
      mockExports.splice(mockExports.indexOf(job), 1);
      window.__mockEmit("export-progress", { id, run: job.run, ended });
    }
  }
  function mockExportCancel(id) {
    const running = mockExports.filter((x) => x.id === id);
    for (const x of running) x.cancelled = true;
    return running.length > 0;
  }
  async function mockExportSteps(job, join) {
    const mode = window.__mockExport;
    const step = (pct, stage, stagePct) => window.__mockEmit("export-progress", { id: job.id, run: job.run, pct, stage, ...(stagePct != null ? { stage_pct: stagePct } : {}) });
    const wait = async (ms) => {
      await new Promise((r) => setTimeout(r, ms));
      if (job.cancelled) throw "The export was cancelled";
    };
    if (join) for (const sp of [0, 35, 70, 100]) { await wait(250); step(sp * 0.4, "join", sp); }
    const from = join ? 40 : 0;
    for (let k = 1; k <= 10; k++) {
      await wait(200);
      const pct = from + ((100 - from) * k) / 10;
      if (mode === "fail" && pct >= 60) throw "ffmpeg stopped with exit code 1: Error while filtering: Invalid argument";
      if (mode === "stall" && pct >= 47) {
        step(47.9, "export");
        for (let i = 0; i < 60; i++) await wait(150);
        throw "The export stopped making progress at 47 %. ffmpeg was ended and nothing was saved. What ffmpeg said last is in the log.";
      }
      step(pct, "export");
    }
  }
  {
    const p = mockProj.make("Three sources (mock)");
    p.clips = ["c2", "c7", "c9"].map((id) => mockProj.keep(clips.find((c) => c.id === id)));
    p.created = p.modified = now - 3600000;
  }
  {
    const p = mockProj.make("Old draft project (mock)");
    const k = (id) => mockProj.keep(clips.find((c) => c.id === id));
    p.clips = [k("c4"), k("c8"), k("c9")];
    p.base = { path: "/__test.mp4?draft=old", duration: MOCK_VIDEO_SECS, joins: [8], join_names: [p.clips[0].title, p.clips[1].title], width: 2160, height: 1440, fps: 60, audio_tracks: 3 };
    p.baseClips = 2;
    p.created = p.modified = now - 7200000;
  }
  let jobs = [];
  const jobAsRustSendsIt = ({ mb, file, drop, project, picked, fromJoin, ...j }) => ({ stage: "", ...j });
  const jobList = () => jobs.map(jobAsRustSendsIt);
  const shareRun = (job, done) => {
    const tick = setInterval(() => {
      if (job.state !== "running") return clearInterval(tick);
      job.pct = Math.min(100, job.pct + 10);
      if (job.pct >= 100) { clearInterval(tick); job.state = "done"; job.result_id = job.clip_id; done(); }
      window.__mockEmit("jobs-changed", jobList());
    }, 200);
  };
  let mockUndo = null;
  const plainAsks = new Map();
  let plainAskSeq = 0;
  const dropPlain = async (id, made) => {
    const wait = window.__mockDropWait ?? 600;
    const kept = async () => {
      if (mockProj.list.some((p) => p.virt && p.clips.some((c) => c.id === id))) return true;
      const ask = "ask" + ++plainAskSeq;
      const said = new Promise((r) => { plainAsks.set(ask, r); setTimeout(() => r(true), 5000); });
      window.__mockEmit("plain-export-dropped", { id, result: made.id, dropped: false, ask });
      return said.finally(() => plainAsks.delete(ask));
    };
    if (await kept()) return;
    await new Promise((r) => setTimeout(r, wait));
    if (await kept()) return;
    const i = clips.findIndex((x) => x.id === id);
    if (i >= 0) { if (clips[i].favorite) made.favorite = true; clips.splice(i, 1); }
    window.__mockEmit("plain-export-dropped", { id, result: made.id, dropped: true });
    window.__mockEmit("clips-changed", made.id);
  };
  const pumpJobs = () => {
    const limit = state.settings.blur_parallel || 2;
    for (const j of jobs) {
      if (j.state !== "queued" || j.kind === "join") continue;
      const squeeze = j.kind === "compress";
      if (jobs.filter((x) => x.state === "running" && (x.kind === "compress") === squeeze).length >= (squeeze ? 1 : limit)) continue;
      j.state = "running";
      let waitTicks = squeeze ? 0 : (window.__mockBlurWait ?? 10);
      if (waitTicks) { j.stage = "start"; window.__mockEmit("blur-progress", { id: j.clip_id, pct: 0, state: "running", message: "", stage: "start" }); }
      const tick = setInterval(() => {
        if (j.state !== "running") { clearInterval(tick); return; }
        if (waitTicks > 0) { waitTicks--; return; }
        j.pct = Math.min(100, j.pct + 5);
        if (j.pct >= 100) {
          clearInterval(tick);
          const src = clips.find((x) => x.id === j.clip_id);
          if (squeeze) {
            const size = Math.round(j.mb * 0.94e6);
            const outPath = (j.file || (src && src.path) || "C:\\Users\\you\\Videos\\Glint\\clip.mp4").replace(/(\.[^.\\]+)?$/, ` (Discord ${j.mb}MB).mp4`);
            const made = j.file ? null : { ...(src || clips[0]), id: "d" + Date.now(), title: j.title + ` (Discord ${j.mb}MB)`, kind: "discord", size, created: Date.now(), path: outPath };
            if (made) clips.push(made);
            j.state = "done";
            j.result_id = made ? made.id : "";
            if (made) window.__mockEmit("clips-changed", made.id);
            window.__mockEmit("clip-compressed", { clip: made, mb: j.mb, size, copied: !window.__mockCopyFails && state.settings.compress?.copy !== false, secs: 4.1, path: outPath, job_id: j.id, source: j.clip_id });
          } else {
            const from = src || clips[0], had = from.made?.length ? from.made : ["trim", "edit"].includes(from.kind) ? [from.kind] : [];
            const made = { ...from, id: "b" + Date.now(), title: j.title + " (blur)", kind: "blur", made: ["trim", "edit", "blur"].filter((m) => m === "blur" || had.includes(m)), created: Date.now() };
            clips.push(made);
            window.__mockEmit("clips-changed", made.id);
            Promise.resolve(j.drop && dropPlain(j.clip_id, made)).then(() => {
              j.state = "done";
              j.result_id = made.id;
              window.__mockEmit("blur-progress", { id: j.clip_id, pct: 100, state: "done", message: made.id });
              pumpJobs();
            });
          }
          pumpJobs();
        } else if (!squeeze) {
          window.__mockEmit("blur-progress", { id: j.clip_id, pct: j.pct, state: "running", message: "" });
        }
        window.__mockEmit("jobs-changed", jobList());
      }, 200);
    }
    window.__mockEmit("jobs-changed", jobList());
  };
  {
    const Real = window.WebSocket;
    const open = (window.__mockChatSockets = []);
    const kick = (window.__mockKickSockets = []);
    window.__mockKick = (event, type = "App\\Events\\ChatMessageEvent") => { for (const ws of kick) for (const ch of ws.subs) if (ch.startsWith("chatrooms.")) ws.__say({ event: type, channel: ch, data: JSON.stringify(event) }); };
    window.WebSocket = function (url) {
      if (/^wss:\/\/ws-[\w-]+\.pusher\.com\//.test(url)) {
        const kws = { url, readyState: 1, onmessage: null, onclose: null, subs: [], close() { this.readyState = 3; const i = kick.indexOf(this); if (i >= 0) kick.splice(i, 1); }, send(x) { const m = JSON.parse(x); if (m.event === "pusher:subscribe") { this.subs.push(m.data.channel); this.__say({ event: "pusher_internal:subscription_succeeded", channel: m.data.channel, data: "{}" }); } } };
        kws.__say = (o) => setTimeout(() => kws.readyState === 1 && kws.onmessage && kws.onmessage({ data: JSON.stringify(o) }), 0);
        kick.push(kws);
        setTimeout(() => kws.__say({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "1.2", activity_timeout: 120 }) }), 30);
        return kws;
      }
      if (!/^wss:\/\/eventsub\.wss\.twitch\.tv\//.test(url)) return new Real(url);
      const ws = { url, readyState: 1, onmessage: null, onclose: null, close() { if (this.readyState === 3) return; this.readyState = 3; const i = open.indexOf(this); if (i >= 0) open.splice(i, 1); }, send() {} };
      const say = (o) => setTimeout(() => ws.readyState === 1 && ws.onmessage && ws.onmessage({ data: JSON.stringify(o) }), 0);
      open.push(ws);
      setTimeout(() => say({ metadata: { message_type: "session_welcome" }, payload: { session: { id: "sess-" + open.length, keepalive_timeout_seconds: 30 } } }), 30);
      ws.__say = say;
      return ws;
    };
    window.__mockChat = (event, type = "channel.chat.message") => { for (const ws of open) ws.__say({ metadata: { message_type: "notification" }, payload: { subscription: { type }, event } }); };
    window.__mockYtChat = (items) => { const yt = (window.__mockYouTube ||= { polls: 0, key: "abcd-efgh-ijkl-mnop-fromyt", up: true, refreshOk: true, title: "Late night ranked", viewers: 12, live: true, calls: [] }); (yt.chatQueue ||= []).push(...items); };
    window.__mockChatDrop = () => { for (const ws of [...open]) { ws.readyState = 3; open.splice(open.indexOf(ws), 1); ws.onclose && ws.onclose({}); } };
  }
  window.__mockTicks = async (n = 40, ms = 100, { clip = clips[0]?.id, exportId, extra = [], imports = false, deps = false, update = false, end = true } = {}) => {
    const job = { id: "tick-" + Date.now(), kind: "blur", clip_id: clip, title: "Ticks (mock)", state: "running", pct: 0, message: "", stage: "", queued: Date.now() };
    const more = extra.map((x, k) => ({ title: "Ticks (mock)", message: "", stage: "", queued: Date.now() + k + 1, ...x, state: "running", pct: 0 }));
    const list = () => [...jobList(), { ...job }, ...more.map((x) => ({ ...x }))];
    const ex = exportId ?? (typeof S !== "undefined" ? S.open : null), run = ++mockExportRuns;
    for (let i = 1; i <= n; i++) {
      job.pct = Math.min(99, Math.round((i * 100) / (n + 1)));
      for (const x of more) x.pct = job.pct;
      window.__mockEmit("blur-progress", { id: clip, pct: job.pct, state: "running", message: "" });
      window.__mockEmit("jobs-changed", list());
      if (ex) window.__mockEmit("export-progress", { id: ex, run, pct: job.pct, stage: "export" });
      if (imports) window.__mockEmit("import-progress", { done: i, total: n, title: "Ticks (mock)" });
      if (deps) window.__mockEmit("deps-progress", { id: "blur", phase: "download", done: i, total: n, error: "" });
      if (update) window.__mockEmit("update-progress", { pct: job.pct });
      window.__mockEmit("status-changed", null);
      await new Promise((r) => setTimeout(r, ms));
    }
    if (!end) return;
    if (ex) window.__mockEmit("export-progress", { id: ex, run, ended: "stopped" });
    job.state = "cancelled";
    for (const x of more) x.state = "cancelled";
    window.__mockEmit("blur-progress", { id: clip, pct: 0, state: "cancelled", message: "" });
    window.__mockEmit("jobs-changed", [...jobList(), ...more.map((x) => ({ ...x }))]);
  };
  const mockUpdate = {
    found: false,
    checked: 0,
    info() {
      const current = state.version, [a, b] = current.split(".").map(Number), latest = this.found ? `${a}.${b + 1}.0` : this.checked ? current : "", blocked = (this.found && window.__mockUpdateBlocked) || "";
      const at = `https://github.com/swamie/glint/releases/download/v${latest}/Glint-windows-x64.zip`, file = this.found && blocked !== "no-file";
      const name = (v) => (typeof verName === "function" ? verName(v) : v);
      return { current, latest, current_name: name(current), latest_name: name(latest), sig_url: file ? `${at}.minisig` : "", skipped: "", skipped_name: "", undone_at: 0, available: this.found && !blocked, notes: this.found ? "- Something new\n- Something fixed" : "", url: file ? at : "", sha_url: file ? `${at}.sha256` : "", size: file ? 14680064 : 0, digest: file ? "sha256:" + "0".repeat(64) : "",
        page: latest ? `https://github.com/swamie/glint/releases/tag/v${latest}` : "", checked: this.checked, error: "", blocked, platform: "Windows" };
    },
  };
  const NOT_FOUND = "ffmpeg.exe was not found. Install ffmpeg or set its path in Settings.";
  const mockDeps = {
    have: { ffmpeg: true, blur: false },
    busy: "",
    cancel: false,
    started: false,
    sync() {
      if (!this.started) {
        this.started = true;
        let off = window.__mockNoFfmpeg;
        try { off = off || localStorage.getItem("glint.mockNoFfmpeg") === "1"; } catch {}
        if (off) this.have.ffmpeg = false;
      }
      state.ffmpeg = this.have.ffmpeg ? "C:\\Users\\you\\AppData\\Local\\Programs\\Glint\\ffmpeg.exe" : null;
      if (!this.have.ffmpeg) state.status.error = NOT_FOUND;
      else if (state.status.error === NOT_FOUND) state.status.error = "";
      state.blur = this.have.blur ? "C:\\Users\\you\\AppData\\Local\\Glint\\blur\\blur-cli.exe" : null;
    },
    items() {
      const f = this.have.ffmpeg, dir = "C:\\Users\\you\\AppData\\Local\\Programs\\Glint\\";
      return [
        { id: "ffmpeg", name: "ffmpeg", required: true, installable: !state.store, state: f ? "ok" : "missing", path: f ? dir + "ffmpeg.exe" : "", version: f ? "8.0.1-essentials_build-www.gyan.dev" : "", note: "Records the replay buffer and saves clips. Required." },
        { id: "ffprobe", name: "ffprobe", required: true, installable: !state.store, state: f ? "ok" : "missing", path: f ? dir + "ffprobe.exe" : "", version: f ? "8.0.1-essentials_build-www.gyan.dev" : "", note: "Reads clip lengths and sizes for the library." },
        { id: "blur", name: "Blur", required: false, installable: true, state: this.have.blur ? "ok" : "missing", path: this.have.blur ? state.blur : "", version: "", note: "Optional. Motion blur for clips. Windows may ask for permission while it installs." },
        { id: "curl", name: "curl.exe", required: false, installable: false, state: "ok", path: "C:\\Windows\\System32\\curl.exe", version: "8.13.0", note: "Only needed to install the parts above." },
        { id: "tar", name: "tar.exe", required: false, installable: false, state: "ok", path: "C:\\Windows\\System32\\tar.exe", version: "3.7.7", note: "Only needed to install the parts above." },
      ];
    },
    async install(id) {
      if (this.busy) throw "Another install is already running.";
      if (!(id in this.have)) throw "Nothing to install for that.";
      this.busy = id;
      this.cancel = false;
      const total = id === "ffmpeg" ? 101e6 : 412e6;
      try {
        for (let i = 1; i <= 15; i++) {
          await new Promise((r) => setTimeout(r, 200));
          if (this.cancel) throw "Cancelled.";
          if (window.__mockOffline && i === 3) throw "The download failed. Check your internet connection and try again.";
          window.__mockEmit("deps-progress", { id, phase: "download", done: Math.round((total * i) / 15), total, error: "" });
        }
        window.__mockEmit("deps-progress", { id, phase: "unpack", done: total, total, error: "" });
        await new Promise((r) => setTimeout(r, 400));
        window.__mockEmit("deps-progress", { id, phase: "install", done: total, total, error: "" });
        await new Promise((r) => setTimeout(r, 300));
        this.have[id] = true;
        this.sync();
        window.__mockEmit("deps-progress", { id, phase: "done", done: 0, total: 0, error: "" });
        return this.items();
      } catch (e) {
        window.__mockEmit("deps-progress", { id, phase: "error", done: 0, total: 0, error: String(e) });
        throw e;
      } finally {
        this.busy = "";
      }
    },
  };
  const mockMusic = (() => {
    const cover = (a, b) => "data:image/svg+xml;base64," + btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="96" height="96" fill="url(#g)"/><circle cx="48" cy="48" r="22" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="3"/><circle cx="48" cy="48" r="5" fill="#fff" fill-opacity=".8"/></svg>`);
    const tracks = [
      { title: "Glass Harbor", artist: "Low Tide Radio", album: "Night Ferry", app: "Spotify", exe: "spotify.exe", source: "session", art: cover("#1db954", "#0b3d2e") },
      { title: "Paper Lanterns", artist: "Mina Park", album: "Paper Lanterns", app: "YouTube Music", exe: "chrome.exe", source: "session", art: cover("#ff4e45", "#3d0b12") },
      { title: "Sunday Tape 04", artist: "Old Rooms", album: "", app: "VLC", exe: "vlc.exe", source: "window", art: "" },
    ];
    const t0 = Date.now();
    let run = null, ticker = null, seen = 0;
    const holders = new Set();
    const tune = [261.63, 329.63, 392, 523.25, 392, 329.63, 293.66, 349.23];
    return {
      now(have) {
        const m = window.__mockMedia;
        const tr = m || tracks[Math.floor((Date.now() - t0) / 25000) % tracks.length];
        if (tr.found === false) return { found: false, title: "", artist: "", album: "", app: "", exe: "", playing: false, source: "", art_key: "", art: "" };
        const art_key = tr.art ? `k${(tr.title || "").length}-${tr.art.length}` : "";
        const out = { found: true, title: tr.title, artist: tr.artist || "", album: tr.album || "", app: tr.app || "", exe: tr.exe || "", playing: tr.playing !== false, source: tr.source || "session", art_key };
        const dur = out.source === "window" ? 0 : Number(tr.dur_ms ?? 214000);
        if (tr._at === undefined || tr._was !== tr.pos_ms) { tr._at = Date.now(); tr._was = tr.pos_ms; }
        out.dur_ms = dur;
        out.pos_ms = dur > 0 ? Math.min(dur, Number(tr.pos_ms ?? (m ? 0 : ((Date.now() - t0) % 25000) + 61000)) + (m && out.playing ? Date.now() - tr._at : 0)) : 0;
        if (have !== art_key) out.art = tr.art || "";
        return out;
      },
      start({ plugin, source, onChunk }) {
        this.stop(plugin);
        const st = { plugin, source, n: 0, frames: 0, began: performance.now() };
        window.__mockAudio = { plugin, source, pieces: 0, running: true };
        seen = Date.now();
        st.timer = setInterval(() => {
          if (Date.now() - seen > 20000) return this.stop(plugin);
          while (st.frames < ((performance.now() - st.began) / 1000) * 48000) {
            const pcm = new Int16Array(1920 * 2);
            for (let i = 0; i < 1920; i++) {
              const at = (st.frames + i) / 48000, note = tune[Math.floor(at * 2.5) % tune.length], env = Math.min(1, ((at * 2.5) % 1) * 30) * (1 - ((at * 2.5) % 1) * 0.7);
              const env2 = env * (window.__mockAudio.gain ?? 1);
              const v = Math.sin(2 * Math.PI * note * at) * 0.25 * env2;
              pcm[i * 2] = v * 32767; pcm[i * 2 + 1] = Math.sin(2 * Math.PI * note * 1.5 * at) * 0.18 * env2 * 32767;
            }
            st.frames += 1920;
            window.__mockAudio.pieces++;
            if (onChunk && onChunk.onmessage) onChunk.onmessage(pcm.buffer);
          }
        }, 20);
        run = st;
        setTimeout(() => window.__mockEmit("plugin-audio", { plugin, source, state: source === "missing.exe" ? "waiting" : "capturing", error: "" }), 50);
        return null;
      },
      keep() { seen = Date.now(); return !!run; },
      stop(plugin) {
        if (!run) return false;
        clearInterval(run.timer);
        const was = run;
        run = null;
        if (window.__mockAudio) window.__mockAudio.running = false;
        window.__mockEmit("plugin-audio", { plugin: was.plugin, source: was.source, state: "stopped", error: "" });
        return true;
      },
      inJam: () => holders.has("party"),
      keepOpen({ plugin, on }) {
        if (on) holders.add(plugin); else holders.delete(plugin);
        window.__mockKeepOpen = holders.size > 0;
        clearInterval(ticker);
        ticker = holders.size ? setInterval(() => window.__mockEmit("plugin-tick", null), 1000) : null;
        return null;
      },
    };
  })();
  let clipsPausedFor = "";
  const clipsBack = (run) => { if (clipsPausedFor !== run) return; clipsPausedFor = ""; state.status.recording = true; window.__mockEmit("status-changed", null); };
  const mockPlugins = (() => {
    const KEY = "glint.mockPlugins";
    const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; } };
    const write = (all) => { try { localStorage.setItem(KEY, JSON.stringify(all)); } catch {} };
    const procs = {}, work = {}, dlRun = {};
    let session = null;
    const DL_KEY = "glint.mockPluginDownloads";
    let dls = {};
    try { dls = JSON.parse(localStorage.getItem(DL_KEY) || "{}"); } catch {}
    const dlSave = () => { try { localStorage.setItem(DL_KEY, JSON.stringify(dls)); } catch {} };
    let loaded = null;
    const running = (all) => Object.values(all).filter((p) => p.enabled).map((p) => `${p.manifest.id} ${p.manifest.version}`).join(",");
    const index = async () => { const r = await fetch("../plugins/index.json", { cache: "no-store" }); if (!r.ok) throw `Could not reach the plugin list: HTTP ${r.status}`; return r.json(); };
    const hex = async (buf) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
    let builtins = null;
    const builtin = () => {
      if (builtins) return builtins;
      builtins = [];
      for (const id of ["recording"]) {
        try {
          const get = (f) => { const x = new XMLHttpRequest(); x.open("GET", `../plugins/builtin/${id}/${f}`, false); x.send(); return x.status === 200 ? x.responseText : ""; };
          const m = JSON.parse(get("plugin.json"));
          builtins.push({ id, name: m.name, version: m.version, author: m.author, js: get(m.ui), css: get(m.css), actions: m.actions || [], builtin: true });
        } catch (e) { console.warn(`mock: built-in ${id} not found (serve the repository's root)`, e); }
      }
      return builtins;
    };
    const api = {
      boot() { api.startAuto(); const all = read(); loaded = running(all); return api.scripts(all).map((p) => (window.__mockStuck?.[p.id]?.version === p.version ? { ...p, js: "", css: "", stuck_at: window.__mockStuck[p.id].at } : p)); },
      scripts(all) { return [...builtin(), ...Object.values(all).filter((p) => p.enabled).map((p) => ({ id: p.manifest.id, name: p.manifest.name, version: p.manifest.version, author: p.manifest.author, js: p.js, css: p.css || "", actions: p.manifest.actions || [] }))]; },
      tryAgain(id) { delete window.__mockStuck?.[id]; return api.scripts(read()).find((p) => p.id === id); },
      state() {
        const all = read();
        return { installed: Object.values(all).map((p) => ({ id: p.manifest.id, name: p.manifest.name, version: p.manifest.version, description: p.manifest.description, author: p.manifest.author, enabled: p.enabled, official: p.official !== false, problem: "", actions: p.manifest.actions || [] })), restart: loaded !== null && loaded !== running(all), glint: state.version };
      },
      async market() {
        try { const i = await index(); return { plugins: i.plugins.map(({ files, ...l }) => ({ ...l, size: files.reduce((n, f) => n + f.size, 0), too_new: false })), error: "", cached: false }; }
        catch (e) { return { plugins: [], error: String(e?.message ?? e), cached: true }; }
      },
      async install(id, code) {
        const l = (await index()).plugins.find((x) => x.id === id);
        if (!l) throw "This plugin is no longer in the marketplace";
        if (l.locked) {
          const tidy = (v) => String(v || "").replace(/\s+/g, "").toUpperCase();
          const got = tidy(code) || tidy(read()[id]?.code);
          if (!got) throw "This plugin needs a code.";
          if (got !== tidy(window.__mockPluginCode || "MOONLIGHT42")) throw "That code is not right.";
          code = got;
        }
        const got = {};
        let done = 0;
        for (const f of l.files) {
          const buf = await (await fetch(`../plugins/${l.locked ? "locked" : "official"}/${id}/${f.path}`, { cache: "no-store" })).arrayBuffer();
          if (buf.byteLength !== f.size || (await hex(buf)) !== f.sha256) throw "The download does not match the marketplace's checksum, so it was not installed. If the plugin was just updated, try again in a few minutes.";
          got[f.path] = new TextDecoder().decode(buf);
          done += f.size;
          window.__mockEmit("plugin-progress", { id, pct: 5 + (85 * done) / l.files.reduce((n, x) => n + x.size, 0) });
          await new Promise((r) => setTimeout(r, 250));
        }
        const manifest = JSON.parse(got["plugin.json"]);
        const all = read();
        all[id] = { manifest, js: got[manifest.ui] || "", css: got[manifest.css] || "", enabled: all[id] ? all[id].enabled : true, official: true, ...(l.locked ? { code } : {}) };
        write(all);
        return api.state();
      },
      busyIds: [],
      newer: (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split("."); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (Number(y[i]) || 0); if (d) return d > 0; } return false; },
      async auto() {
        const all = read();
        if (!Object.values(all).some((p) => p.official !== false)) return { waiting: 0 };
        let idx;
        let retired = [];
        try { const got = await index(); idx = got.plugins; retired = got.retired || []; } catch { return { waiting: 0 }; }
        for (const p of Object.values(all)) {
          const id = p.manifest.id;
          if (p.official !== false && retired.includes(id) && !idx.some((x) => x.id === id)) {
            const now = read(); delete now[id]; write(now);
            window.__mockEmit("plugin-retired", { id });
          }
        }
        let waiting = 0;
        for (const p of Object.values(all)) {
          const id = p.manifest.id, l = idx.find((x) => x.id === id);
          if (!l || p.official === false || !api.newer(l.version, p.manifest.version) || (l.locked && !p.code)) continue;
          if (api.busyIds.includes(id) || Object.entries(procs).some(([k, v]) => k.startsWith(`${id}/`) && v.running)) { waiting++; continue; }
          try {
            await api.install(id, "");
            window.__mockEmit("plugin-updated", { id, name: read()[id].manifest.name, version: read()[id].manifest.version });
          } catch (e) { console.warn("mock: automatic update failed, the old copy stays", e); }
        }
        return { waiting };
      },
      startAuto() {
        const look = async () => {
          let again = 6 * 3600 * 1000;
          if (state.settings?.plugins_auto !== false && (await api.auto()).waiting > 0) again = window.__mockAutoRetry ?? 300000;
          setTimeout(look, again);
        };
        if (!api.autoStarted) { api.autoStarted = true; setTimeout(look, window.__mockAutoDelay ?? 45000); }
      },
      set(id, change) { const all = read(); if (change === null) delete all[id]; else if (all[id]) Object.assign(all[id], change); write(all); },
      /** As web_allowed in plugins.rs: "" when the plugin's manifest names the address's host. */
      webRefused({ plugin, url }) {
        const m = read()[plugin]?.manifest, host = /^https:\/\/([^/?#]*)/.exec(url)?.[1].toLowerCase();
        return !m || (m.hosts || []).some((h) => h.toLowerCase() === host) ? "" : `${m.name} may not reach that address`;
      },
      procStatus: ({ plugin, name }) => ({ plugin, name, running: false, pid: 0, started: 0, error: "", code: null, log: [], ...(procs[`${plugin}/${name}`] || {}) }),
      procStart({ plugin, name, args, tool, program, out }) {
        const k = `${plugin}/${name}`;
        procs[k] = { running: true, pid: 4242, started: Date.now(), error: "", code: null, log: [] };
        const end = (ms, change) => setTimeout(() => { if (!procs[k].running) return; Object.assign(procs[k], { running: false, code: 0 }, change || {}); window.__mockEmit("plugin-proc", api.procStatus({ plugin, name })); }, ms);
        window.__mockPluginRuns = [...(window.__mockPluginRuns || []), { plugin, name, tool: tool || "", args }];
        if (tool) {
          if (!dls[`${plugin}/${tool}`]) throw `${tool} is not downloaded yet`;
          const lines = ["Okay, push them now.", "He is one shot, behind the box!", "Nice, that is the round.", "This subtitle line is long enough that it has to be cut into two lines on the picture, at its comma.", "Let's go again."];
          if (/vad/.test(program || "")) {
            work[`${plugin}/${out}.log`] = "VadModelConfig(silero_vad=SileroVadModelConfig(threshold=0.5))\n" + lines.map((_, i) => `${(0.6 + i * 4.6).toFixed(3)} -- ${(0.6 + i * 4.6 + 2.2).toFixed(3)}`).join("\n") + "\nSaved\n";
            end(300);
          } else {
            const files = args.filter((a) => /\.wav$/.test(a));
            work[`${plugin}/${out}`] = files.map((_, i) => {
              const words = lines[i % lines.length].split(" "), step = Math.min(0.3, 2.1 / words.length);
              return JSON.stringify({ text: words.join(" "), tokens: words.map((w) => " " + w), timestamps: words.map((_, k) => +(0.15 + k * step).toFixed(2)), durations: words.map(() => +(step * 0.8).toFixed(2)), ys_log_probs: words.map(() => -0.01) });
            }).join("\n") + "\n";
            end(1500);
          }
          return api.procStatus({ plugin, name });
        }
        if (args.includes("pcm_s16le")) { end(300); return api.procStatus({ plugin, name }); }
        if (args.includes("-list_devices")) {
          Object.assign(procs[k], { running: false, error: "dummy: Immediate exit requested", log: ['[in#0 @ 000001] "fake_device_0" (video)', '[in#0 @ 000001]   Alternative name "@device_pnp_1"', '[in#0 @ 000001] "Logitech C920" (video)', '[in#0 @ 000001] "Microphone (USB Audio)" (audio)'] });
          setTimeout(() => window.__mockEmit("plugin-proc", api.procStatus({ plugin, name })), 150);
          return api.procStatus({ plugin, name });
        }
        window.__mockPluginArgs = args;
        const tick = setInterval(() => { const p = procs[k]; if (!p.running) return clearInterval(tick); const s = Math.round((Date.now() - p.started) / 1000); p.log.push(`frame=${s * 60} fps= 60 q=21.0 size=${s * 750}KiB time=00:00:${String(s).padStart(2, "0")}.00 bitrate=5998.3kbits/s speed=1x`); p.log = p.log.slice(-40); }, 2000);
        if (/bad/.test(args[args.length - 1])) setTimeout(() => { Object.assign(procs[k], { running: false, error: "rtmp://live.twitch.tv/app/…: Input/output error" }); window.__mockEmit("plugin-proc", api.procStatus({ plugin, name })); }, 2000);
        return api.procStatus({ plugin, name });
      },
      dlState({ plugin }) { return (read()[plugin]?.manifest.downloads || []).map((d) => ({ id: d.id, name: d.name || d.id, size: d.size, installed: !!dls[`${plugin}/${d.id}`], busy: !!dlRun[`${plugin}/${d.id}`] })); },
      async dlGet({ plugin, id }) {
        const d = (read()[plugin]?.manifest.downloads || []).find((x) => x.id === id), k = `${plugin}/${id}`;
        if (!d) throw "The plugin has no such download";
        dlRun[k] = { cancel: false };
        for (let i = 0; i <= 10; i++) {
          if (dlRun[k].cancel) { delete dlRun[k]; window.__mockEmit("plugin-download", { plugin, id, phase: "error", done: 0, total: d.size, error: "Cancelled." }); throw "Cancelled."; }
          window.__mockEmit("plugin-download", { plugin, id, phase: "download", done: (d.size * i) / 10, total: d.size, error: "" });
          await new Promise((r) => setTimeout(r, 120));
        }
        delete dlRun[k];
        dls[k] = true; dlSave();
        window.__mockEmit("plugin-download", { plugin, id, phase: "done", done: d.size, total: d.size, error: "" });
        return api.dlState({ plugin });
      },
      dlCancel({ plugin, id }) { const r = dlRun[`${plugin}/${id}`]; if (r) r.cancel = true; return !!r; },
      dlRemove({ plugin, id }) { delete dls[`${plugin}/${id}`]; dlSave(); return api.dlState({ plugin }); },
      workRead({ plugin, name }) { const x = work[`${plugin}/${name}`]; if (x === undefined) throw "The plugin's process wrote no result"; return x; },
      workClear({ plugin }) { for (const k of Object.keys(work)) if (k.startsWith(plugin + "/")) delete work[k]; return true; },
      liveStart({ plugin, name, spec }) {
        const k = `${plugin}/${name}`;
        if (spec.pause_clips && state.status.recording) { clipsPausedFor = k; state.status.recording = false; window.__mockEmit("status-changed", null); }
        const p = (procs[k] = { running: true, pid: 4243, started: Date.now(), error: "", log: [], live: { state: "starting", note: "", restarts: 0, reconnects: 0, showing: spec.source.kind === "monitor" ? "monitor" : window.__mockNoGame ? "card" : "window", levels: {}, record: { state: "" }, idle: !!spec.idle } });
        window.__mockLiveSpec = spec;
        session = spec.session;
        if (!spec.idle) localStorage.removeItem("glint.mockLeft");
        const emit = () => window.__mockEmit("plugin-proc", api.procStatus({ plugin, name }));
        const meter = setInterval(() => { if (!p.running) return clearInterval(meter); const n = () => +(0.05 + Math.random() * 0.5).toFixed(3); p.live.levels = { desktop: n(), mic: n(), master: n() }; }, 100);
        p.recStart = (args) => {
          if (!args || !args.length) return;
          const at = new Date(), pad = (x) => String(x).padStart(2, "0");
          const file = `C:\\Users\\v\\Videos\\Glint\\Recordings\\Recording ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}.mp4`;
          p.live.record = { state: "starting", file, started: Date.now() };
          window.__mockRecordings = [...(window.__mockRecordings || []), file];
          setTimeout(() => { if (p.running && p.live.record.file === file && p.live.record.state === "starting") { p.live.record = { ...p.live.record, state: "on" }; emit(); } }, 300);
        };
        p.recEnd = () => { if (["starting", "on"].includes(p.live.record.state)) p.live.record = { ...p.live.record, state: "done", ended: Date.now() }; };
        window.__mockRecFail = (note) => {
          p.live.record = { ...p.live.record, state: "failed", ended: Date.now(), note }; emit();
          if (p.live.idle) { p.running = false; p.error = note; clipsBack(k); emit(); }
        };
        p.recStart(spec.record);
        const tick = setInterval(() => { if (!p.running) return clearInterval(tick); const s = Math.round((Date.now() - p.started) / 1000); p.log.push(`frame=${s * 60} fps= 60 q=-1.0 size=${s * 750}KiB time=00:00:${String(s).padStart(2, "0")}.00 bitrate=5998.3kbits/s speed=1x`); p.log = p.log.slice(-40); }, 2000);
        setTimeout(() => { if (p.running) { Object.assign(p.live, { state: "live", fps: 60, frames: 600, percent: 100 }); emit(); } }, 600);
        p.live.outs = {};
        p.outsSet = (outs) => {
          const keep = {};
          for (const o of outs || []) {
            const had = p.live.outs[o.id];
            if (o.keep && !had) continue;
            keep[o.id] = had && (o.keep || had.state !== "failed" || had.again === (o.again || 0)) ? had : { state: "starting", code: "", note: "", started: 0, kbps: 0, again: o.again || 0 };
            if (o.keep) continue;
            const bad = /bad/.test(o.args[o.args.length - 1]);
            if (keep[o.id].state === "starting") setTimeout(() => {
              const x = p.live.outs[o.id]; if (!p.running || !x) return;
              if (bad) Object.assign(x, { state: "failed", code: "refused", note: "Input/output error" }); else Object.assign(x, { state: "live", started: Date.now(), kbps: 6000 });
              emit();
            }, 500);
          }
          p.live.outs = keep;
        };
        p.outsSet(spec.outs);
        window.__mockOut = (id, now) => { Object.assign(p.live.outs[id], now); emit(); };
        window.__mockLive = (now) => { Object.assign(p.live, now); emit(); };
        window.__mockTexts = { ...(spec.texts || {}) };
        window.__mockImages = { ...(spec.images || {}) };
        if (spec.send && /bad/.test(spec.send[spec.send.length - 1])) {
          setTimeout(() => { if (p.running) { p.live.state = "reconnecting"; p.live.note = "rtmp://live.twitch.tv/…: Input/output error"; p.live.reconnects = 1; emit(); } }, 2000);
          setTimeout(() => { if (p.running) { Object.assign(p, { running: false, error: "rtmp://live.twitch.tv/…: Input/output error" }); emit(); } }, 6000);
        }
        return api.procStatus({ plugin, name });
      },
      liveUpdate({ plugin, name, spec }) {
        (window.__mockLiveUpdates ||= []).push(spec);
        const p = procs[`${plugin}/${name}`];
        if (p && p.running && p.live) {
          if (spec.session) session = spec.session;
          if (Array.isArray(spec.send) && spec.send.some((a) => a.includes("{video}"))) { p.live.idle = !!spec.idle; p.log = []; p.live.state = "starting"; setTimeout(() => { if (p.running) { p.live.state = "live"; window.__mockEmit("plugin-proc", api.procStatus({ plugin, name })); } }, 300); }
          if (Array.isArray(spec.record)) { p.recEnd(); p.recStart(spec.record); }
          if (Array.isArray(spec.outs)) p.outsSet(spec.outs);
          if ("idle" in spec) p.live.idle = !!spec.idle;
          if (spec.texts) Object.assign((window.__mockTexts ||= {}), spec.texts);
          if (spec.images) { Object.assign((window.__mockImages ||= {}), spec.images); window.__mockImageN = (window.__mockImageN || 0) + 1; }
          if (spec.marker && p.live.record && p.live.record.state === "on") p.live.record = { ...p.live.record, markers: (p.live.record.markers || 0) + 1 };
        }
        return api.procStatus({ plugin, name });
      },
      /** The stream stops on the way, as in Glint, and is noted for the page that comes back. The PC takes its time. */
      async liveRestart({ pc }) {
        const k = Object.keys(procs).find((x) => procs[x].running && procs[x].live && !procs[x].live.idle);
        if (!k) throw "No stream is running";
        if (window.__mockRestartFails && !pc) throw "Glint could not be restarted. An antivirus program may have blocked it.";
        const [plugin, name] = k.split("/");
        localStorage.setItem("glint.mockLeft", JSON.stringify({ began: procs[k].started, seen: Date.now(), ago: 1000, closed: false, by_itself: true, session }));
        await new Promise((r) => setTimeout(r, 100));
        api.procStop({ plugin, name });
        if (window.__mockRestartFails) throw "Windows did not let Glint restart the PC";
        if (!pc) setTimeout(() => location.reload(), 500);
        return null;
      },
      liveLevels({ plugin, name }) { const p = procs[`${plugin}/${name}`]; return p?.running && p.live ? p.live.levels : {}; },
      underWay() {
        const live = Object.values(procs).filter((p) => p.running && p.live);
        return { stream: live.some((p) => !p.live.idle), recording: live.some((p) => ["starting", "on"].includes(p.live.record.state)) };
      },
      procStop({ plugin, name }) { const p = procs[`${plugin}/${name}`]; if (p && p.recEnd) p.recEnd(); if (p) p.running = false; clipsBack(`${plugin}/${name}`); window.__mockEmit("plugin-proc", api.procStatus({ plugin, name })); return api.procStatus({ plugin, name }); },
    };
    return api;
  })();
  /* What Rust draws below the page (src-tauri/src/stage), as a canvas below everything. Off unless `__mockNative` is set;
     then { lag: frames until a scene is drawn, shows: false to never say so, still: the pattern's number, smooth: without its thin lines }. */
  const mockStage = {
    log: [], scene: null, at: 0, n: 0, told: null,
    paint(g, w, h, n, hue = 210) {
      const gr = g.createLinearGradient(0, 0, w, h);
      gr.addColorStop(0, `hsl(${hue},70%,45%)`); gr.addColorStop(1, `hsl(${hue + 90},60%,25%)`);
      g.fillStyle = gr; g.fillRect(0, 0, w, h);
      if (!window.__mockNative?.smooth) {
        g.fillStyle = "#fff"; for (let x = 0; x < w; x += 16) g.fillRect(x, 0, 1, h);
        g.fillStyle = "#000"; for (let y = 0; y < h; y += 16) g.fillRect(0, y, w, 1);
      }
      g.fillStyle = "#ff0"; g.fillRect((n * 7) % w, h * 0.6, 24, 24);
      g.fillStyle = "#0f0"; g.fillRect(0, 0, 40, 20);
    },
    picture({ quad: { w, h }, crop: [l, t, r, b], flip, colour }) {
      const c = new OffscreenCanvas(w, h), g = c.getContext("2d", { willReadFrequently: true }), W = Math.round(w / (1 - l - r)), H = Math.round(h / (1 - t - b));
      g.translate(flip[0] ? w : 0, flip[1] ? h : 0); g.scale(flip[0] ? -1 : 1, flip[1] ? -1 : 1);
      g.translate(-Math.round(W * l), -Math.round(H * t));
      this.paint(g, W, H, this.n, [210, 140, 25][state.monitors.findIndex((m) => m.id === this.scene.monitor)] ?? 300);
      if (JSON.stringify(colour) !== "[[1,0,0,0,0],[0,1,0,0,0],[0,0,1,0,0]]") {
        const im = g.getImageData(0, 0, w, h), px = im.data;
        for (let i = 0; i < px.length; i += 4) { const [R, G, B] = px.subarray(i, i + 3); colour.forEach((k, j) => { px[i + j] = Math.round(k[0] * R + k[1] * G + k[2] * B + (k[3] + k[4]) * 255); }); }
        g.putImageData(im, 0, 0);
      }
      return c;
    },
    draw() {
      if (!this.scene || !document.body) return;
      let cv = document.getElementById("mock-stage");
      if (!cv) {
        cv = document.createElement("canvas"); cv.id = "mock-stage";
        cv.style.cssText = "position:fixed;left:0;top:0;z-index:-2147483647;pointer-events:none;background:#000";
        document.body.append(cv);
      }
      const k = devicePixelRatio, w = Math.round(innerWidth * k), h = Math.round(innerHeight * k), g = cv.getContext("2d", { willReadFrequently: true });
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; cv.style.width = `${w / k}px`; cv.style.height = `${h / k}px`; }
      g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "#000"; g.fillRect(0, 0, w, h);
      for (const s of this.scene.stages) {
        if (!s.seen) continue;
        const q = s.quad;
        g.setTransform(1, 0, 0, 1, q.x + q.w / 2, q.y + q.h / 2); g.rotate((q.turn * Math.PI) / 180);
        g.drawImage(this.picture(s), -q.w / 2, -q.h / 2);
        g.setTransform(1, 0, 0, 1, 0, 0);
        for (const { quad: b, sigma } of s.blurs) {
          const part = new OffscreenCanvas(b.w, b.h);
          part.getContext("2d").drawImage(cv, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
          g.save(); g.beginPath(); g.rect(b.x, b.y, b.w, b.h); g.clip(); g.filter = `blur(${sigma}px)`; g.drawImage(part, b.x, b.y); g.restore();
        }
      }
    },
    take(scene, opens) {
      const was = this.scene, on = window.__mockNative;
      if (!opens && (!was || scene.seq <= was.seq)) return;
      const say = opens || scene.monitor !== was.monitor || scene.stages.length > was.stages.length;
      const show = (left) => {
        if (left > 0) return void requestAnimationFrame(() => show(left - 1));
        if (this.scene !== scene) return;
        this.draw();
        if (say && on.shows !== false) this.told({ kind: "shown", seq: scene.seq });
      };
      this.scene = scene;
      this.log.push(scene);
      show(on.lag || 0);
    },
    open({ scene, onEvent }) {
      const on = window.__mockNative;
      if (!on) throw "The preview on the graphics card is off";
      this.told = (say) => onEvent.onmessage && onEvent.onmessage(say);
      this.n = on.still || 0;
      clearInterval(this.at);
      if (on.still === undefined) this.at = setInterval(() => { this.n++; this.draw(); }, 100);
      setTimeout(() => this.take(scene, true), 0);
      return null;
    },
    close() {
      clearInterval(this.at);
      this.scene = this.told = null;
      document.getElementById("mock-stage")?.remove();
      return null;
    },
  };
  window.__mockStage = mockStage;
  // WebView2's shared memory, as livepreview.rs posts it; `delete chrome.webview` makes the page a WebKitGTK one.
  const mockShared = [];
  (window.chrome ||= {}).webview = {
    addEventListener: (name, fn) => { if (name === "sharedbufferreceived") mockShared.push(fn); },
    releaseBuffer: (buf) => { const m = window.__mockMov; if (m && m.buf === buf) m.released = true; },
  };
  window.__TAURI__ = {
    core: {
      Channel: class { constructor() { this.onmessage = null; } },
      convertFileSrc: (p) => String(p).replace(/([?&]file=)(.*)$/, (_, key, name) => key + encodeURIComponent(name)),
      invoke: async (cmd, args = {}, options = {}) => {
        if (args instanceof Uint8Array) {
          window.__mockCalls.push([cmd, options.headers]);
          return asJson(await answer(cmd, args, options));
        }
        const sent = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v instanceof window.__TAURI__.core.Channel ? v : asJson(v)]));
        window.__mockCalls.push([cmd, sent]);
        return asJson(await answer(cmd, sent));
      },
    },
    event: {
      listen: async (name, fn) => {
        (listeners[name] ||= []).push(fn);
        return () => { listeners[name] = listeners[name].filter((x) => x !== fn); };
      },
      emitTo: async (target, name, payload) => { (window.__mockSent ||= []).push([target, name, asJson(payload)]); },
    },
  };
  async function answer(cmd, args, options) {
        switch (cmd) {
          case "list_games": return games;
          case "pick_game_icon": return null;
          case "find_game_icon": return null;
          case "reload_app_icon": return { window: true, tray: true };
          case "bug_report_info": return { version: "0.1.6", system: "Glint 0.1.6\nWindows 11 (build 26300)\nNVIDIA GeForce RTX 5060 Ti\nCapture 2560x1440 @ 120 fps, nvenc, wgc, buffer mixed", log: "2026-11-13 09:13:54 hotkey kb-30s -> clip 30s\n2026-11-13 09:13:56 clip 30s: saved 30.4s, 184.2 MB in 1743 ms -> ~\\Videos\\Glint\\<folder>\\<file>.mp4" };
          case "send_bug_report": await new Promise((r) => setTimeout(r, 600)); if (/fail/i.test(args.text)) throw "Discord did not accept the report (HTTP 400)"; return null;
          case "feedback_info": return { version: "0.1.35", language: state.settings.language || "en" };
          case "send_suggestion": await new Promise((r) => setTimeout(r, 600)); if (/offline/i.test(args.text)) throw "Could not reach Discord. Check the internet connection and try again. (no answer)"; return null;
          case "send_feedback": await new Promise((r) => setTimeout(r, 600)); if (/offline/i.test(args.text)) throw "Could not reach Discord. Check the internet connection and try again. (no answer)"; if (/busy/i.test(args.text)) throw "Discord is busy right now (HTTP 429). Try again in a minute."; if (/fail/i.test(args.text)) throw "Discord did not accept the feedback (HTTP 400)."; return null;
          case "editor_prep_cancel": return null;
          case "export_encoders": return { h264: ["nvenc", "cpu"], hevc: ["nvenc", "cpu"], av1: ["nvenc", "cpu"] };
          case "thumbs_refresh": {
            const list = clips.filter((c) => args.all || !c.thumb);
            if (!list.length) return { job: null, count: 0 };
            const failN = Math.min(list.length, +window.__mockThumbFail || 0);
            setTimeout(() => window.__mockEmit("thumbs-done", { all: !!args.all, total: list.length, made: list.length - failN, failed: failN, reasons: failN ? [["the file is missing", failN]] : [], cancelled: false }), 1000);
            return { job: null, count: list.length };
          }
          case "thumb_retry": {
            const c = clips.find((x) => x.id === args.id);
            if (c && window.__mockThumbArrives && !c.thumb) {
              setTimeout(() => { c.thumb = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#2a6"/></svg>')}`; window.__mockEmit("clips-changed", c.id); }, 400);
            }
            return true;
          }
          case "clip_track_names": return ["Mix", "Desktop", "Microphone"];
          case "editor_audio_tracks": if (window.__mockSlow) await new Promise((r) => setTimeout(r, +window.__mockSlow)); return [{ index: 0, title: "Mix", path: "/__test.mp4" }, { index: 1, title: "Desktop", path: "/__test.mp4" }, { index: 2, title: "Microphone", path: "/__test.mp4" }];
          case "editor_waveforms": if (window.__mockSlow) await new Promise((r) => setTimeout(r, +window.__mockSlow)); return [0, 1, 2].map((index) => ({ index, per_second: 50, peaks: Array.from({ length: 1000 }, (_, i) => Math.abs(Math.sin(i / (7 + index * 3))) * (0.25 + 0.75 * Math.abs(Math.sin(i / 90 + index)))) }));
          case "editor_thumbs": if (window.__mockSlow) await new Promise((r) => setTimeout(r, +window.__mockSlow)); return Array.from({ length: args.count }, (_, i) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="hsl(${(i * 37) % 360} 45% 30%)"/><text x="64" y="44" font-size="24" fill="white" text-anchor="middle">${i + 1}</text></svg>`)}`);
          case "editor_audio_info":
            if (/noaudio/.test(args.path)) throw "That file has no audio in it";
            return { path: "/__test.mp4", title: args.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, ""), duration: 8, per_second: 50, peaks: Array.from({ length: 400 }, (_, i) => Math.abs(Math.sin(i / 5)) * 0.8) };
          case "record_status": return { ...(window.__mockRec || { state: "" }), discord: ["discord", "discordptb", "discordcanary", "discorddevelopment", "vesktop", "legcord", "armcord"] };
          case "record_refused": return null;
          case "tested_encoder": return window.__mockTested ?? state.hardware.encoder;
          case "record_toggle": {
            const r = window.__mockRec;
            if (r && r.state === "on") {
              window.__mockRec = { state: "done", file: `C:\\Users\\v\\Videos\\Glint\\Recordings\\Recording.mp4`, folder: state.settings.record_folder || "Recordings", secs: (Date.now() - r.started) / 1000, markers: r.markers };
            } else window.__mockRec = { state: "on", started: Date.now(), secs: 0, markers: 0, file: "Recording.mp4" };
            window.__mockEmitRec();
            return window.__mockRec;
          }
          case "record_marker": {
            const r = window.__mockRec;
            if (!r || r.state !== "on") throw "Nothing is being recorded";
            r.markers += 1;
            window.__mockEmitRec();
            return r.markers;
          }
          case "record_pause": {
            const r = window.__mockRec;
            if (!r || r.state !== "on") throw "Nothing is being recorded";
            r.paused = !r.paused;
            window.__mockEmitRec();
            return r;
          }
          case "record_split": {
            const r = window.__mockRec;
            if (!r || r.state !== "on") throw "Nothing is being recorded";
            window.__mockSplits = (window.__mockSplits || 0) + 1;
            window.__mockRec = { state: "on", started: Date.now(), secs: 0, markers: 0, file: "Recording (2).mp4" };
            window.__mockEmitRec();
            return window.__mockRec;
          }
          case "open_recordings_folder": return null;
          case "plugin_take_actions": return window.__mockActs ? window.__mockActs.splice(0) : [];
          case "screenshot_now": case "screenshot_at": {
            const src = args.id ? clips.find((c) => c.id === args.id) : null;
            const game = src ? src.game : "Overwatch";
            const title = src ? `${src.title} ${Math.floor((args.at || 0) / 60)}-${String(Math.floor(args.at || 0) % 60).padStart(2, "0")}` : `${game} ${new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-")}`;
            const fmt = state.settings.screenshot_format === "jpg" ? "jpg" : "png";
            const made = { ...clip(0, title, game, 0, 0), id: "s" + Date.now(), kind: "shot", path: `C:\\Users\\v\\Videos\\Glint\\${title}.${fmt}`, fps: 0, audio_tracks: 0, size: 1.9e6, created: Date.now(), thumb: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#253"/><circle cx="80" cy="45" r="20" fill="#5cf"/></svg>')}` };
            clips.push(made);
            window.__mockEmit("clips-changed", made.id);
            return made;
          }
          case "screenshot_out": {
            const h = options.headers, to = h["x-to"], pasted = h["x-id"].startsWith("paste");
            const src = pasted ? { ...clip(0, "Pasted picture", "Imported", 0, 0), id: h["x-id"], kind: "shot", fps: 0, audio_tracks: 0 } : clips.find((c) => c.id === h["x-id"]);
            const c = document.createElement("canvas"), w = +h["x-width"], hh = +h["x-height"];
            if (h["x-kind"] === "rgba") {
              if (args.length !== w * hh * 4) throw "The edited picture did not arrive whole";
              c.width = w; c.height = hh;
              c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(args), w, hh), 0, 0);
            }
            if (to === "size") return { size: atob(c.toDataURL("image/png").split(",")[1]).length };
            if (!src) throw "Clip not found";
            const data = h["x-kind"] === "rgba" ? c.toDataURL("image/png") : `data:image/${h["x-format"] === "webp" ? "webp" : "jpeg"};base64,${btoa(args.reduce((s, b) => s + String.fromCharCode(b), ""))}`;
            window.__mockShot = { to, data, w, h: hh, format: h["x-format"], bytes: args.length };
            if (to === "clipboard") return null;
            if (to === "file") return { title: "Saved picture" };
            const title = to === "replace" || pasted ? src.title : `${src.title.replace(/\s*\(edited\)$/, "")} (edited)`;
            const made = { ...src, id: "e" + Date.now(), title, made: ["edit"], path: data, thumb: data, width: w, height: hh, created: to === "replace" ? src.created : Date.now() };
            if (to === "replace") clips.splice(clips.indexOf(src), 1);
            clips.push(made);
            const edits = window.__mockEdits();
            const draft = h["x-layers"] && edits.draft[src.id];
            if (draft) {
              if (draft.name !== h["x-layers"]) throw "The original of this edit is gone";
              if (draft.doc !== "{}") edits.edit[made.id] = { doc: draft.doc, original: draft.original, name: `edit-${made.id}-1` };
              window.__mockDropDraft(edits, src.id);
            }
            if (to === "replace") { delete edits.edit[src.id]; delete edits.draft[src.id]; }
            window.__mockEdits(edits);
            window.__mockEmit("clips-changed", made.id);
            return { ...made, layers: !!edits.edit[made.id] };
          }
          case "shot_draft_put": {
            const edits = window.__mockEdits(), id = options.headers["x-id"], from = options.headers["x-from"], doc = new TextDecoder().decode(args), older = edits.draft[id];
            if (from && from === older?.name) older.doc = doc;
            else {
              if (from && from !== edits.edit[id]?.name) throw "The original of this edit is gone";
              edits.draft[id] = { doc, original: from ? edits.edit[id].original : window.__mockPath || clips.find((c) => c.id === id)?.path, name: `draft-${id}-${older ? `${older.name.split("-").pop()}n` : 1}`, ...(older ? { older } : {}) };
            }
            window.__mockEdits(edits);
            return edits.draft[id].name;
          }
          case "shot_draft_drop": { const edits = window.__mockEdits(); if (!args.name || edits.draft[args.id]?.name === args.name) window.__mockDropDraft(edits, args.id); window.__mockEdits(edits); return null; }
          case "shot_drafts": return Object.keys(window.__mockEdits().draft);
          case "shot_edit_open": { const { draft, edit } = window.__mockEdits(), had = draft[args.id] || edit[args.id]; return had ? { draft: !!draft[args.id], name: had.name, doc: had.doc, changed: !!had.changed } : null; }
          case "shot_original": { const { draft, edit } = window.__mockEdits(); return (await fetch([...Object.values(draft), ...Object.values(edit)].find((x) => x.name === args.name).original)).arrayBuffer(); }
          case "shot_paste": {
            const edits = window.__mockEdits(), id = `paste${Date.now()}`;
            edits.draft[id] = { name: `draft-${id}-1`, doc: "{}", original: `data:image/png;base64,${btoa(args.reduce((s, b) => s + String.fromCharCode(b), ""))}` };
            window.__mockEdits(edits);
            return id;
          }
          case "shot_text": window.__mockRead = { w: +options.headers["x-width"], h: +options.headers["x-height"], lang: options.headers["x-lang"], body: args.slice() }; return window.__mockText || { text: "Player_One\nxX_Sniper_Xx", missing: false };
          case "shot_text_languages": return window.__mockTextLanguages || [{ tag: "en-US", name: "English (United States)" }, { tag: "de-DE", name: "Deutsch" }];
          case "shot_preview": return window.__mockPreview || clips.find((c) => c.kind === "shot");
          case "shot_preview_act": (window.__mockPreviewActs ||= []).push(args); return null;
          case "shot_store_put": (window.__mockStore ||= new Map()).set(options.headers["x-name"], args.slice()); return null;
          case "shot_store_list": return [...(window.__mockStore ||= new Map()).keys()].filter((n) => n.startsWith(`${args.kind}-`));
          case "shot_store_delete": (window.__mockStore ||= new Map()).delete(args.name); return null;
          case "shot_store_get": {
            const bytes = (window.__mockStore ||= new Map()).get(args.name);
            if (!bytes) throw "The picture could not be read";
            return bytes.buffer.slice(0);
          }
          case "pick_audio_file": return "C:\\Music\\victory.mp3";
          case "scene_import": if (typeof window.__mockImport === "string") throw window.__mockImport; return window.__mockImport;
          case "pick_scene_file": return window.__mockSceneFile || null;
          case "pick_media_file": return window.__mockMedia || "/__test.mp4";
          case "pick_sound_file": return window.__mockSound || "C:/Sounds/ding.mp3";
          case "pick_lut_file": return window.__mockLut || "C:/Looks/Teal Orange.cube";
          case "editor_media_info": {
            const p = String(args.path || ""), kind = /^data:image\/gif|\.gif$/i.test(p) ? "gif" : /\.(mp4|mkv|mov|webm)$/i.test(p) ? "video" : "image";
            return { path: p, kind, title: p.startsWith("data:") ? "picture" : p.split(/[\\/]/).pop().replace(/\.[^.]+$/, ""), width: kind === "video" ? 1280 : 320, height: kind === "video" ? 720 : 180, duration: kind === "image" ? 0 : kind === "gif" ? 2 : 20, audio: kind === "video" };
          }
          case "system_fonts": return [
            { family: "Arial", path: "C:\\Windows\\Fonts\\arialbd.ttf", index: 0, weight: 700, italic: false },
            { family: "Comic Sans MS", path: "C:\\Windows\\Fonts\\comicbd.ttf", index: 0, weight: 700, italic: false },
            { family: "DejaVu Sans", path: "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", index: 0, weight: 700, italic: false },
            { family: "Impact", path: "C:\\Windows\\Fonts\\impact.ttf", index: 0, weight: 400, italic: false },
            { family: "Mock Marker", path: "fonts/PermanentMarker-Regular.woff2", index: 0, weight: 400, italic: false },
            { family: "Segoe UI", path: "C:\\Windows\\Fonts\\segoeuib.ttf", index: 0, weight: 700, italic: false },
            { family: "Times New Roman", path: "C:\\Windows\\Fonts\\timesbd.ttf", index: 0, weight: 700, italic: false },
          ];
          case "system_font_bytes":
            if (args.path !== "fonts/PermanentMarker-Regular.woff2") throw "Not an installed font";
            return await (await fetch(args.path)).arrayBuffer();
          case "editor_overlay_png":
            if (!/^data:image\/png;base64,/.test(args.data || "")) throw "The overlay picture is not a PNG";
            return `C:\\Users\\you\\AppData\\Roaming\\Glint\\tmp\\overlays\\mock${window.__mockCalls.length}.png`;
          case "upscale_clips": {
            const h = args.opts?.height || 2160, label = h === 2160 ? "4K" : `${h}p`;
            const made = [];
            let first = "";
            for (const id of args.ids || []) {
              const src = clips.find((x) => x.id === id);
              const why = !src ? "Clip not found" : jobs.some((j) => j.clip_id === id && j.kind === "upscale" && ["queued", "running"].includes(j.state)) ? "That clip is already being upscaled"
                : (src.height || 1080) >= h ? `This clip is already ${src.height || 1080}p, as tall as ${label} or taller, so upscaling would not help` : "";
              if (why) { first = first || why; continue; }
              const job = { id: "j" + Date.now() + jobs.length, clip_id: id, title: src.title, kind: "upscale", state: "running", stage: args.opts?.encoder === "x264" ? "x264" : "nvenc", pct: 0, message: "", result_id: "", queued: Date.now() };
              jobs.push(job);
              made.push({ ...job, state: "queued" });
              const tick = setInterval(() => {
                if (job.state !== "running") return clearInterval(tick);
                job.pct = Math.min(100, job.pct + 5);
                if (job.pct >= 100) {
                  clearInterval(tick);
                  if (window.__mockUpscaleFails) { job.state = "error"; job.message = "Could not upscale the clip: No capable devices found"; }
                  else {
                    const w = Math.round(((src.width || 1920) * h) / (src.height || 1080) / 2) * 2, size = Math.round((src.size || 50e6) * 4);
                    const clip = { ...src, id: "u" + Date.now(), title: `${src.title} (${label})`, kind: "upscale", width: w, height: h, size, created: Date.now(), path: (src.path || "C:\\clip.mp4").replace(/(\.[^.\\]+)?$/, ` (${label}).mp4`) };
                    clips.push(clip);
                    job.state = "done";
                    job.result_id = clip.id;
                    window.__mockEmit("clips-changed", clip.id);
                    window.__mockEmit("clip-upscaled", { clip, size, encoder: job.stage, secs: 4, job_id: job.id, source: id });
                  }
                }
                window.__mockEmit("jobs-changed", jobList());
              }, 200);
            }
            if (!made.length && first) throw first;
            window.__mockEmit("jobs-changed", jobList());
            return made;
          }
          case "gif_export": {
            const made = [];
            for (const id of args.ids || []) {
              const src = clips.find((x) => x.id === id);
              if (!src) { made.missing = true; continue; }
              if (jobs.some((x) => x.clip_id === id && x.kind === "gif" && ["queued", "running"].includes(x.state))) continue;
              const j = { id: "g" + Date.now() + made.length, clip_id: id, title: src.title, kind: "gif", state: "running", pct: 0, message: "", result_id: "", queued: Date.now(), stage: "" };
              jobs.push(j);
              made.push({ ...j });
              const over = !!window.__mockGifOver && args.opts?.max_mb > 0;
              const tick = setInterval(() => {
                if (j.state !== "running") { clearInterval(tick); return; }
                j.pct = Math.min(100, j.pct + 10);
                if (over && j.pct >= 90) j.stage = "smaller";
                if (j.pct >= 100) {
                  clearInterval(tick);
                  const path = (src.path || "C:\\Users\\you\\Videos\\Glint\\clip.mp4").replace(/[^\\]*$/, `${src.title}.gif`);
                  const size = over ? (args.opts.max_mb + 3) * 1e6 : 3.2e6;
                  j.state = "done";
                  j.result_id = path;
                  if (over) j.stage = "over";
                  const made = { ...src, id: "g" + Date.now(), path, kind: "gif", size, audio_tracks: 0, created: Date.now() };
                  clips.push(made);
                  window.__mockEmit("gif-done", { path, size, source: id, job_id: j.id, copied: !!args.opts?.copy, over, max_mb: args.opts?.max_mb || 0, clip: made });
                }
                window.__mockEmit("jobs-changed", jobList());
              }, 200);
            }
            if (!made.length) throw made.missing ? "Clip not found" : "A GIF of that clip is already being made";
            window.__mockEmit("jobs-changed", jobList());
            return made;
          }
          case "rules_run": {
            const rule = (state.settings.rules || []).find((r) => r.id === args.rule);
            if (!rule) throw "That render rule no longer exists";
            if (!rule.steps?.length) throw "This rule has no blocks yet. Add one first.";
            if (rule.steps.some((st) => st.kind === "blur") && !state.blur) throw "blur-cli.exe was not found. Install Blur or set its path under Blur settings.";
            const cvStep = rule.steps.find((st) => st.kind === "canvas"), cvList = state.settings.canvas_presets || [];
            if (cvStep && !cvStep.layout && !cvStep.layout_name) throw "Pick a layout for the Canvas block.";
            if (cvStep && !cvList.some((p) => (cvStep.layout && p.id === cvStep.layout) || (cvStep.layout_name && p.name === cvStep.layout_name))) throw `The canvas layout "${cvStep.layout_name || cvStep.layout}" no longer exists. Pick another one in the rule.`;
            const out = [];
            for (const id of args.ids || []) {
              const src = clips.find((x) => x.id === id);
              if (!src) { out.push({ id: "", clip_id: id, kind: "rule", state: "error", message: "Clip not found", pct: 0, title: "", result_id: "", queued: 0, stage: "" }); continue; }
              if (jobs.some((x) => x.clip_id === id && x.kind === "rule" && ["queued", "running"].includes(x.state))) { out.push({ id: "", clip_id: id, kind: "rule", state: "error", message: "That clip is already going through a render rule", pct: 0, title: src.title, result_id: "", queued: 0, stage: "" }); continue; }
              const j = { id: "r" + Date.now() + out.length, clip_id: id, title: src.title, kind: "rule", state: "running", pct: 0, message: "", result_id: "", queued: Date.now(), stage: rule.steps[0].kind };
              jobs.push(j);
              out.push({ ...j });
              const per = 100 / rule.steps.length;
              const tick = setInterval(() => {
                if (j.state !== "running") { clearInterval(tick); return; }
                j.pct = Math.min(100, j.pct + per / 5);
                const k = Math.min(rule.steps.length - 1, Math.floor(j.pct / per - 1e-6));
                j.stage = rule.steps[k].kind;
                if (window.__mockRuleFail && k === rule.steps.length - 1) { clearInterval(tick); j.state = "error"; j.message = `${j.stage}: ffmpeg stopped with exit code 1`; }
                else if (j.pct >= 100) {
                  clearInterval(tick);
                  const gif = rule.steps.some((st) => st.kind === "gif");
                  const copied = rule.steps.some((st) => st.kind === "copy");
                  const made = { ...src, id: "rr" + Date.now(), title: `${src.title} (${rule.name})`, kind: gif ? "gif" : "rule", created: Date.now(), ...(gif ? { path: (src.path || "C:\\clip.mp4").replace(/[^\\]*$/, `${src.title} (${rule.name}).gif`), audio_tracks: 0 } : {}) };
                  if (made) { clips.push(made); window.__mockEmit("clips-changed", made.id); }
                  j.state = "done";
                  j.result_id = made ? made.id : "";
                  window.__mockEmit("rule-done", { job_id: j.id, source: id, rule: rule.id, name: rule.name, clip: made, path: (src.path || "C:\\clip.mp4").replace(/[^\\]*$/, `${src.title} (${rule.name}).${gif ? "gif" : "mp4"}`), size: 4.2e6, gif, copied, skipped: [], nothing: false, over_limit: false });
                }
                window.__mockEmit("jobs-changed", jobList());
              }, 200);
            }
            if (!out.some((j) => j.id)) throw out[0]?.message || "No clip was picked";
            window.__mockEmit("jobs-changed", jobList());
            return out;
          }
          case "export_clip": {
            const src = clips.find((x) => x.id === args.id) || drafts.find((x) => x.id === args.id);
            if (!src) throw "Clip not found";
            await mockExportRun(args.id, false);
            const made = { ...src, id: "e" + Date.now(), title: `${src.title} (${args.opts?.label || "edit"})`, kind: "edit", created: Date.now(), draft: false, joins: [], join_names: [], ...(args.opts?.canvas ? { width: args.opts.canvas.width, height: args.opts.canvas.height } : {}) };
            window.__mockLastExport = args.opts;
            clips.push(made);
            const proj = src.draft && mockProj.list.find((p) => p.id === src.id);
            if (proj) { proj.exported = true; mockProj.changed(); }
            return made;
          }
          case "import_sources": return [
            { id: "shadowplay", name: "NVIDIA ShadowPlay", path: "C:\\Users\\you\\Videos\\NVIDIA", found: true },
            { id: "medal", name: "Medal", path: "C:\\Users\\you\\Videos\\Medal", found: true },
            { id: "outplayed", name: "Outplayed", path: "C:\\Users\\you\\Videos\\Overwolf\\Outplayed", found: false },
            { id: "steelseries", name: "SteelSeries GG Moments", path: "C:\\Users\\you\\Videos\\SteelSeries Moments", found: true },
          ];
          case "pick_import_folder": return "D:\\Old clips";
          case "import_scan": {
            await new Promise((r) => setTimeout(r, 600));
            if (/empty|SteelSeries/.test(args.path)) return [];
            if (/bad/.test(args.path)) throw "That folder could not be read";
            const gamesFound = ["Overwatch", "Risk of Rain 2", "osu!", "Desktop", "Imported"];
            return Array.from({ length: 14 }, (_, i) => ({ path: `${args.path}\\${gamesFound[i % 5]}\\clip ${i}.mp4`, title: `${gamesFound[i % 5]} clip ${i}`, game: gamesFound[i % 5], size: 4e7 + i * 3e6, modified: now - i * 86400000, known: i === 3 || i === 8 }));
          }
          case "import_run": {
            const n = args.items.length;
            for (let i = 1; i <= n; i++) { await new Promise((r) => setTimeout(r, 100)); window.__mockEmit("import-progress", { done: i, total: n, title: args.items[i - 1].title }); }
            window.__mockEmit("import-progress", { done: n, total: n, title: "", skipped: 1 });
            const place = args.place || (state.settings.game_folders ? "games" : "none");
            const folderFor = (g) => { const f = place === "one" ? String(args.folder || "").trim() : place === "games" ? g : ""; const have = folders.find((x) => x.toLowerCase() === f.toLowerCase()); if (f && !have) folders.push(f); return have || f; };
            args.items.slice(0, n - 1).forEach((it, i) => clips.push(clip(100 + clips.length + i, it.title, it.game, 60 * 24 * (i + 1), 30, { kind: "import", folder: folderFor(it.game) })));
            window.__mockEmit("clips-changed", "");
            return n - 1;
          }
          case "import_files": {
            await new Promise((r) => setTimeout(r, 120));
            const out = [];
            let made = 0;
            for (const path of args.paths || []) {
              const known = clips.find((c) => c.id === clipOfDroppedFile.get(path) || c.path === path);
              if (known) { out.push({ path, clip: { ...known }, known: true, error: "" }); continue; }
              if (!/\.(mp4|mkv|mov|webm|avi|m4v|flv|ts|wmv)$/i.test(path)) { out.push({ path, clip: null, known: false, error: "not a video" }); continue; }
              if (/broken/i.test(path)) { out.push({ path, clip: null, known: false, error: "not a readable video" }); continue; }
              const id = "d" + (++mockProj.seq) + "-" + clips.length;
              const title = path.split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
              const c = clip(0, title, "Imported", 1, 12, { id, kind: "import", path: `/__test.mp4?src=${id}`, folder: String(args.folder || ""), width: 1920, height: 1080 });
              clips.push(c);
              clipOfDroppedFile.set(path, id);
              made++;
              out.push({ path, clip: { ...c }, known: false, error: "" });
            }
            if (made) window.__mockEmit("clips-changed", "");
            return out;
          }
          case "update_state": return mockUpdate.info();
          case "update_check": {
            await new Promise((r) => setTimeout(r, 700));
            window.__mockUpdateChecks = (window.__mockUpdateChecks || 0) + 1;
            mockUpdate.found = !!window.__mockUpdate || window.__mockUpdateChecks > 1;
            mockUpdate.checked = Math.floor(Date.now() / 1000);
            window.__mockEmit("update-changed", mockUpdate.info());
            return mockUpdate.info();
          }
          case "update_install": {
            for (const pct of [10, 35, 60, 85, 100]) { await new Promise((r) => setTimeout(r, 300)); window.__mockEmit("update-progress", { pct }); }
            return null;
          }
          case "list_jobs": return jobList();
          case "plain_export_answer": plainAsks.get(args.ask)?.(args.keep); return null;
          case "cancel_job": {
            const j = jobs.find((x) => x.id === args.id);
            if (!j || !["queued", "running"].includes(j.state)) return false;
            j.state = "cancelled";
            window.__mockEmit("jobs-changed", jobList());
            if (j.kind !== "compress") window.__mockEmit("blur-progress", { id: j.clip_id, pct: 0, state: "cancelled", message: "" });
            pumpJobs();
            return true;
          }
          case "clear_jobs": jobs = jobs.filter((j) => j.state === "queued" || j.state === "running"); window.__mockEmit("jobs-changed", jobList()); return null;
          case "compress_clip": {
            const src = clips.find((x) => x.id === args.id);
            if (!src) throw "Clip not found";
            if (jobs.some((j) => j.clip_id === args.id && j.kind === "compress" && ["queued", "running"].includes(j.state))) throw "That clip is already being compressed";
            if (src.size <= args.mb * 1e6) throw `This clip is already under ${args.mb} MB, so you can send it to Discord as it is`;
            const job = { id: "j" + Date.now() + jobs.length, clip_id: args.id, title: src.title, kind: "compress", state: "queued", pct: 0, message: "", result_id: "", queued: Date.now(), mb: args.mb };
            jobs.push(job);
            const answer = jobAsRustSendsIt(job);
            pumpJobs();
            return answer;
          }
          case "compress_info": return { min_mb: 5, max_mb: 1000, default_sizes: [10, 20, 50, 500], presets: ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow"], default_preset: "veryfast", auto: { audio_kbps: 96, audio_low_kbps: 64, audio_low_below: 600, max_height: 1440, max_fps: 60 } };
          case "pick_compress_files": return ["D:\\Recordings\\match point.mkv"];
          case "compress_copy": case "compress_reveal": return null;
          case "compress_file": {
            if (!(args.mb >= 5 && args.mb <= 1000)) throw "Pick a size from 5 to 1000 MB";
            if (jobs.some((j) => j.clip_id === args.path && ["queued", "running"].includes(j.state))) throw "That clip is already being compressed";
            if (80e6 <= args.mb * 1e6) throw `This clip is already under ${args.mb} MB (it is 80.0 MB)`;
            const title = args.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
            const job = { id: "j" + Date.now() + jobs.length, clip_id: args.path, title, kind: "compress", state: "queued", pct: 0, message: "", result_id: "", queued: Date.now(), mb: args.mb, file: args.path };
            jobs.push(job);
            const answer = jobAsRustSendsIt(job);
            pumpJobs();
            return answer;
          }
          case "compress_plan": {
            const c = state.settings.compress || {};
            const mb = Math.min(1000, Math.max(5, args.mb));
            const plan = (key, id, path, title, size, dur, w, h, fps, tracks) => {
              const row = { key, id, path, title, size, duration: dur, src_w: w, src_h: h, src_fps: fps, audio_tracks: tracks, width: 0, height: 0, fps: 0, video_kbps: 0, audio_kbps: 0, audio_mix: 0, small: size <= mb * 1e6, error: "" };
              const total = ((mb * 1e6 * 0.96 - 30000) * 0.99 * 8) / dur / 1000;
              const audio = tracks ? (c.audio_kbps || (total < 600 ? 64 : 96)) : 0;
              const video = Math.min(40000, total - audio);
              if (video < 150) { row.error = `This clip is too long for ${mb} MB. Trim it or pick a bigger size.`; return row; }
              const ladder = [[12000, 1440, 60], [6000, 1080, 60], [3500, 720, 60], [2000, 720, 30], [1000, 480, 30], [0, 360, 30]];
              for (const [need, lh, cap] of ladder) {
                const hh = Math.min(lh, c.max_height || 1e9), f = Math.min(fps || 60, cap, c.max_fps || 1e9);
                if (video >= need * (hh / lh) ** 2 * f / cap) { const k = Math.min(1, Math.sqrt((hh * hh * 16 / 9) / (w * h))); Object.assign(row, { width: Math.round(w * k / 2) * 2, height: Math.round(h * k / 2) * 2, fps: f }); break; }
              }
              Object.assign(row, { video_kbps: video, audio_kbps: audio, audio_mix: tracks ? (c.audio === "all" ? tracks : 1) : 0 });
              return row;
            };
            const rows = (args.ids || []).map((id) => { const k = clips.find((x) => x.id === id); return k ? plan(id, id, k.path, k.title, k.size, k.duration, k.width, k.height, k.fps, k.audio_tracks) : { key: id, id, error: "Clip not found" }; });
            for (const p of args.paths || []) rows.push(plan(p, "", p, p.split(/[\\/]/).pop().replace(/\.[^.]+$/, ""), 80e6, 45, 1920, 1080, 60, 2));
            await new Promise((r) => setTimeout(r, 150));
            return rows;
          }
          case "join_clips": {
            const picked = [...new Set(args.ids)].map((id) => clips.find((c) => c.id === id)).filter(Boolean);
            if (picked.length < 2) throw "Pick at least two clips to edit together";
            if (picked.length > 500) throw "A project takes at most 500 clips";
            if (picked.reduce((s, c) => s + c.duration, 0) > 14400) throw "A project takes at most 4 hours of clips";
            if (window.__mockJoinMissing) throw `The video file of "${picked[picked.length - 1].title}" is missing`;
            const p = mockProj.make(`${picked[0].title} + ${picked.length - 1} more`);
            p.clips = picked.map(mockProj.keep);
            mockProj.changed();
            return mockProj.view(p);
          }
          case "project_open": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            if (p.virt) { const v = mockProj.virtual(p); if (!v) throw "This project has no clips yet"; return v; }
            const d = drafts.find((x) => x.id === p.id);
            if (!d) throw p.clips.length ? "The working copy of this project is missing" : "This project has no clips yet";
            return { ...d, joins: [...d.joins], join_names: [...d.join_names] };
          }
          case "cancel_export": return mockExportCancel(args.id);
          case "export_project": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            const v = mockProj.virtual(p);
            if (!v) throw "This project has no clips yet";
            const lost = v.sources.find((s) => s.missing);
            if (lost) throw `The clip "${lost.title}" is missing, so the project cannot be exported`;
            await mockExportRun(args.id, v.sources.length > 1);
            const first = clips.find((x) => x.id === v.sources[0].clip) || {};
            const made = { ...first, id: "e" + Date.now(), title: p.name + " (edited)", kind: "edit", created: Date.now(), draft: false, duration: v.duration, path: "/__test.mp4", joins: [], join_names: [] };
            clips.push(made);
            p.exported = true;
            mockProj.changed();
            return made;
          }
          case "delete_project": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p || mockProj.busy(p.id)) return false;
            mockProj.remove(p.id);
            mockProj.changed();
            return true;
          }
          case "list_projects":
            jobs.filter((j) => j.kind === "join" && j.fromJoin && j.state === "cancelled" && !drafts.some((d) => d.id === j.project)).forEach((j) => mockProj.remove(j.project));
            return mockProj.list.map(mockProj.view).sort((a, b) => b.modified - a.modified);
          case "create_project": { const p = mockProj.make(args.name); mockProj.changed(); return mockProj.view(p); }
          case "pick_video_files": return [];
          case "project_add_blank": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            const f = p.clips[0];
            const pc = { id: "blank-" + Date.now() + "-" + mockProj.seq++, title: "Blank canvas", duration: Math.min(+args.secs || 0.2, MOCK_VIDEO_SECS), size: 0, width: f ? f.width : 1920, height: f ? f.height : 1080, fps: f ? f.fps : 60, audio_tracks: 0, game: "", blank: true };
            const at = mockProj.len(p);
            p.virt = true;
            p.clips.push(pc);
            p.modified = Math.max(Date.now(), p.modified + 1);
            mockProj.changed();
            return { project: mockProj.view(p), added: [{ ...pc }], starts: [at], titles: [pc.title], job_id: "", mode: "reference", secs: 0 };
          }
          case "project_add_clips": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            if (args.replaceBlank && p.virt && !p.base && p.clips.length === 1 && p.clips[0].blank) {
              const keep = p.clips;
              p.clips = [];
              try { const res = mockProj.addNow(p, args.ids || []); p.state = null; return { ...res, replaced: true }; }
              catch (e) { p.clips = keep; throw e; }
            }
            const hasDraft = drafts.some((d) => d.id === p.id);
            if (p.virt || (!hasDraft && !p.clips.length && !mockProj.busy(p.id))) return mockProj.addNow(p, args.ids || []);
            if (hasDraft && !mockProj.busy(p.id)) {
              const d = drafts.find((x) => x.id === p.id);
              p.base = { path: d.path, duration: d.duration, joins: d.joins.slice(), join_names: d.join_names.slice(), width: d.width, height: d.height, fps: d.fps, audio_tracks: d.audio_tracks };
              p.baseClips = p.clips.length;
              return mockProj.addNow(p, args.ids || []);
            }
            return mockProj.add(p, args.ids || [], false);
          }
          case "project_save_state": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            p.state = String(args.state);
            p.modified = Math.max(Date.now(), p.modified);
            p.exported = false;
            mockProj.changed();
            return mockProj.view(p);
          }
          case "project_state": { const p = mockProj.list.find((x) => x.id === args.id); return p && p.state != null ? p.state : null; }
          case "duplicate_project": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            if (!p.virt || p.base) throw "This project was made by an older Glint and cannot be duplicated. Export it instead.";
            const q = mockProj.make(String(args.name || "").trim() || p.name);
            Object.assign(q, { clips: p.clips.map((c) => ({ ...c })), state: p.state, virt: true });
            mockProj.changed();
            return mockProj.view(q);
          }
          case "rename_project": {
            const p = mockProj.list.find((x) => x.id === args.id);
            if (!p) throw "Project not found";
            const name = String(args.name || "").trim().slice(0, 100);
            if (!name) throw "Type a name for the project";
            p.name = name;
            const d = drafts.find((x) => x.id === p.id);
            if (d) d.title = name;
            mockProj.changed();
            return mockProj.view(p);
          }
          case "blur_clip": {
            if (jobs.some((j) => j.clip_id === args.id && j.kind !== "compress" && ["queued", "running"].includes(j.state))) throw "That clip is already rendering";
            const src = clips.find((x) => x.id === args.id);
            jobs.push({ id: "j" + Date.now() + jobs.length, clip_id: args.id, title: src?.title || "Clip", kind: "blur", state: "queued", pct: 0, message: "", result_id: "", queued: Date.now(), drop: !!args.dropSource });
            window.__mockEmit("jobs-changed", jobList());
            window.__mockEmit("blur-progress", { id: args.id, pct: 0, state: "queued", message: "" });
            pumpJobs();
            return null;
          }
          case "list_sounds": return [{ id: "chirp", name: "Chirp" }, { id: "ding", name: "Ding" }, { id: "pop", name: "Pop" }];
          case "audio_devices": return {
            outputs: [{ name: "Speakers (Realtek(R) Audio)", default: true }, { name: "Headphones (Arctis 7 Game)", default: false }, { name: "CABLE Input (VB-Audio Virtual Cable)", default: false }, { name: "LG ULTRAGEAR (NVIDIA High Definition Audio)", default: false }],
            inputs: [{ name: "Microphone (Arctis 7 Chat)", default: true }, { name: "Microphone (Realtek(R) Audio)", default: false }, { name: "CABLE Output (VB-Audio Virtual Cable)", default: false }, { name: "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)", default: false }],
          };
          case "audio_levels": { const w = Date.now() / 1000, lvl = (f, top) => top - 14 - 12 * Math.sin(w * f) - 6 * Math.abs(Math.sin(w * f * 3.7)); return { desktop: { left: lvl(1.3, -6), right: lvl(1.5, -7) }, mic: { left: lvl(2.1, -18), right: lvl(2.1, -18) }, game: { left: -120, right: -120 }, apps: { discord: { left: lvl(1.7, -9), right: lvl(1.9, -9) }, a1: { left: lvl(0.9, -16), right: lvl(1.1, -16) } } }; }
          case "record_space": return window.__mockSpace ?? 2.1e11;
          case "mixer_levels": {
            const a = args.audio, w = Date.now() / 1000, lvl = (x, f, top) => (x.on ? +Math.min(1, x.gain * top * (0.75 + 0.25 * Math.sin(w * f))).toFixed(3) : 0);
            const lv = { desktop: lvl(a.desktop, 1.3, 0.3), mic: lvl(a.mic, 2.1, 0.2) };
            for (const [i, x] of a.inputs.entries()) lv[`in:${x.device}`] = lvl(x, 1.7 + i, 0.15);
            for (const [i, x] of a.apps.entries()) if (!x.own) lv[x.exe.toLowerCase()] = lvl(x, 0.9 + i, 0.2);
            return { ...lv, master: Math.min(1, Object.values(lv).reduce((n, v) => n + v, 0)) };
          }
          case "audio_programs": return [{ exe: "spotify", name: "Spotify", playing: true }, { exe: "chrome", name: "Google Chrome", playing: true }, { exe: "steam", name: "Steam", playing: false }, { exe: "obs64", name: "OBS Studio", playing: false }];
          case "set_game": if (!String(args.game).trim()) throw "Type a game name"; clips.forEach((c) => { if (args.ids.includes(c.id)) c.game = args.game; }); return null;
          case "sort_by_game": { let n = 0; clips.forEach((c) => { if (!c.folder) { moveTo(c, c.game); if (!folders.includes(c.game)) folders.push(c.game); n++; } }); return n; }
          case "list_folders": return [...folders];
          case "create_folder": if (folders.includes(args.name)) throw `A folder named "${args.name}" already exists`; folders.push(args.name); return args.name;
          case "rename_folder": folders[folders.indexOf(args.from)] = args.to; clips.forEach((c) => { if (c.folder === args.from) moveTo(c, args.to); }); return args.to;
          case "delete_folder": folders.splice(folders.indexOf(args.name), 1); clips.forEach((c) => { if (c.folder === args.name) moveTo(c, ""); }); return null;
          case "pick_move_folder": return "D:\\Clips archive";
          case "move_clips_to": { let n = 0; clips.forEach((c) => { if (args.ids.includes(c.id)) { const name = String(c.path || "").split(/[\\/]/).pop() || c.title + ".mp4"; const to = args.dir + "\\" + name; if (c.path !== to) { c.path = to; n++; } } }); return n; }
          case "move_clips": { let n = 0; clips.forEach((c) => { if (args.ids.includes(c.id) && c.folder !== args.folder) { moveTo(c, args.folder); n++; } }); return n; }
          case "take_pending_page": { const page = window.__mockPendingPage || null; window.__mockPendingPage = null; return page; }
          case "take_pending_edit": { const id = window.__mockPendingEdit || null; window.__mockPendingEdit = null; return id; }
          case "clipboard_text": return window.__mockClipboard ?? "pasted text";
          case "replace_clips": {
            const made = clips.find((c) => c.id === args.id);
            if (!made) throw "Clip not found";
            window.__mockLastReplace = { ...args };
            if (window.__mockReplaceCheckFails) throw `The exported clip is 2.0 s long instead of ${(+args.expect || 0).toFixed(1)} s, so nothing was replaced`;
            const gone = [...new Set(args.ids)].filter((id) => id !== args.id && clips.some((c) => c.id === id));
            const first = clips.find((c) => c.id === args.ids[0]);
            if (args.adopt && first && gone.includes(first.id)) Object.assign(made, { title: first.title, created: first.created, favorite: first.favorite });
            clips = clips.filter((c) => !gone.includes(c.id));
            window.__mockEmit("clips-changed", "");
            return { clip: { ...made }, replaced: gone, failed: window.__mockReplaceFails ? ["Some clip: it is being rendered"] : [] };
          }
          case "delete_clip": clipOf(args.id); clips = clips.filter((c) => c.id !== args.id); return null;
          case "delete_clips": {
            const mine = args.ids.filter((id) => clips.some((c) => c.id === id)), stuck = mine.slice(0, +window.__mockDeleteFails || 0);
            clips = clips.filter((c) => !mine.includes(c.id) || stuck.includes(c.id));
            if (stuck.length) throw `${stuck.length} of ${args.ids.length} clips could not be moved to the Recycle Bin`;
            return mine.length;
          }
          case "find_duplicates": return window.__mockDupes || [];
          case "copy_clip": case "reveal_clip": clipOf(args.id); return null;
          case "copy_clips": { const n = args.ids.filter((id) => clips.some((c) => c.id === id)).length; if (!n) throw "The clip files no longer exist"; return n; }
          case "set_favorites": clips.forEach((c) => { if (args.ids.includes(c.id)) c.favorite = args.favorite; }); return null;
          case "get_state": mockDeps.sync(); try { state.store = localStorage.getItem("mock.store") === "1"; } catch {} state.monitors = mockMons(); try { state.version = localStorage.getItem("mock.version") || state.version; } catch {} return { ...state, status: syncCaptures() };
          case "startup_state": try { return localStorage.getItem("mock.startup") || "on"; } catch { return "on"; }
          case "launch_id": try { return "mock-run-" + (localStorage.getItem("mock.launch") || "1"); } catch { return "mock-run-1"; }
          case "monitor_preview": await window.__mockStillGate; return mockPreview(args.index, args.width);
          case "stage_open": return mockStage.open(args);
          case "stage_scene": mockStage.take(args.scene); return null;
          case "stage_close": return mockStage.close();
          case "live_preview_start": {
            if (window.__mockMovFails) throw "ddagrab: no Desktop Duplication";
            const prev = window.__mockMov;
            if (prev) clearInterval(prev.timer);
            const step = 4 << 20, buf = new ArrayBuffer(4096 + 4 * step), words = new Uint32Array(buf);
            words[1] = 4; words[2] = step;
            const m = (window.__mockMov = { id: (prev ? prev.id : 0) + 1, frames: 0, stopped: false, released: false, buf });
            m.wish = (want) => {
              const mon = mockMons()[want.monitor] || { width: 1920, height: 1080 }, w = Math.min(want.w, mon.width), h = Math.min(want.h, mon.height);
              const k = Math.min(1, Math.sqrt((want.fps > 60 ? 1920 * 1080 : 2560 * 1440) / (w * h)));
              Object.assign(m, { index: want.monitor, fps: want.fps, w: Math.floor(w * k), h: Math.floor(h * k) });
              clearInterval(m.timer);
              if (!window.__mockMovHold) m.timer = setInterval(send, Math.max(100, 1000 / (want.fps || 1)));
            };
            m.put = (bytes, monitor = m.index, still = 0) => {
              const n = words[0] + 1, i = (4096 + (n % 4) * step) / 4;
              words[i]++; new Uint8Array(buf, i * 4 + 32).set(bytes); words.set([n, monitor, bytes.length, still], i + 1); words[i]++;
              words[0] = n; m.frames++;
              return n;
            };
            const send = () => {
              const c = document.createElement("canvas"), index = m.index; c.width = m.w; c.height = m.h;
              const g = c.getContext("2d"), hue = [210, 140, 25][index] ?? 300, gr = g.createLinearGradient(0, 0, 320, 180);
              g.scale(m.w / 320, m.h / 180);
              gr.addColorStop(0, `hsl(${hue},70%,38%)`); gr.addColorStop(1, `hsl(${hue + 40},60%,18%)`);
              g.fillStyle = gr; g.fillRect(0, 0, 320, 180);
              g.fillStyle = "rgba(255,255,255,.8)"; g.fillRect(((m.frames * 4) % 320), 140, 38, 10);
              g.fillStyle = "rgba(255,255,255,.9)"; g.font = "700 58px sans-serif"; g.textAlign = "center"; g.fillText(String(index + 1), 160, 112);
              c.toBlob((b) => b && b.arrayBuffer().then((jpeg) => { if (!m.stopped && !window.__mockMovHold) m.put(window.__mockMovBroken ? new Uint8Array(64).fill(7) : new Uint8Array(jpeg), index); }), "image/jpeg");
            };
            m.wish(args.want);
            if (!window.__mockMovHold) send();
            setTimeout(() => mockShared.forEach((fn) => fn({ additionalData: { glintPreview: args.tag }, getBuffer: () => buf })), 0);
            return m.id;
          }
          case "live_preview_want": { const m = window.__mockMov, on = !!m && m.id === args.id && !m.stopped; if (on) m.wish(args.want); return on; }
          case "live_preview_keep": { const m = window.__mockMov; if (m && m.id === args.id) m.stats = args.stats; return !!m && m.id === args.id && !m.stopped; }
          case "web_source_open": { if (!/^https?:\/\//.test(args.url)) throw "Only http and https pages can be shown"; (window.__mockWeb ||= {})[args.id] = { ...args }; return 4242 + Object.keys(window.__mockWeb).indexOf(args.id); }
          case "web_source_test": { (window.__mockWebTests ||= []).push(args); return args.ask.event ? "sent" : "sample"; }
          case "web_source_reload": { (window.__mockWebReloads ||= []).push(args.id); return null; }
          case "web_source_close": { for (const id of Object.keys(window.__mockWeb || {})) if (!args.keep.includes(id)) delete window.__mockWeb[id]; return null; }
          case "live_preview_stop": { const m = window.__mockMov; if (m && (!args.id || args.id === m.id)) { m.stopped = true; clearInterval(m.timer); } return null; }
          case "auto_info": return state.auto;
          case "recommended_settings": return {
            input: { gpu: "NVIDIA GeForce RTX 5060 Ti", encoder: "nvenc", width: 2160, height: 1440, hz: 280, ram_gb: 31.9, threads: 12, build: 26300, has_wgc: true, border_ok: true, longest_secs: 120 },
            items: [
              { key: "encoder", value: "auto", why: "{encoder} passed a test encode on this PC", vars: { encoder: "nvenc" } },
              { key: "method", value: "auto", why: "Windows Graphics Capture is smoother at high frame rates", vars: {} },
              { key: "aspect", value: "auto", why: "Widens clips from stretched resolutions", vars: {} },
              { key: "height", value: 0, why: "{encoder} can encode your screen's full size at {fps} fps", vars: { encoder: "nvenc", fps: 120 } },
              { key: "fps", value: 120, why: "Your {hz} Hz screen and {encoder} have room for 120 fps, which suits Blur", vars: { hz: 280, encoder: "nvenc" } },
              { key: "bitrate", value: 0, why: "Calm scenes take less space", vars: {} },
              { key: "quality", value: "high", why: "The graphics card can handle High", vars: {} },
              { key: "buffer", value: "ram", why: "The whole buffer (at most {size} GB) fits in your {ram} GB of RAM", vars: { ram: 32, size: 0.4 } },
            ],
          };
          case "toggle_recording": clipsPausedFor = ""; state.status.recording = !state.status.recording; mockDeps.sync(); return syncCaptures();
          case "get_status": mockDeps.sync(); return syncCaptures();
          case "save_settings":
            state.settings = Object.fromEntries(Object.entries(args.settings).filter(([k]) => SETTINGS.includes(k)));
            for (const k of state.settings.keybinds) for (const f of ["seconds", "hold_seconds"]) k[f] = Math.min(3600, Math.max(5, k[f] ?? (f === "seconds" ? 30 : 60)));
            return syncCaptures();
          case "game_menu": {
            const set = state.settings;
            const rows = [
              { exe: "overwatch.exe", name: "Overwatch", title: "Overwatch", game: true, path: "C:\\Program Files (x86)\\Overwatch\\_retail_\\Overwatch.exe", why: ["known", "library:blizzard", "fullscreen"] },
              { exe: "hades.exe", name: "Hades", title: "Hades", game: true, path: "D:\\SteamLibrary\\steamapps\\common\\Hades\\x64\\Hades.exe", why: ["library:steam", "seen"] },
              { exe: "chrome.exe", name: "chrome", title: "YouTube - Google Chrome", game: false, path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", why: [] },
              { exe: "discord.exe", name: "Discord", title: "#general | Friends - Discord", game: false, path: "C:\\Users\\you\\AppData\\Local\\Discord\\app-1.0.9\\Discord.exe", why: [] },
              { exe: "emu.exe", name: "emu", title: "My Emulator 2.1", game: false, path: "C:\\Tools\\MyEmu\\emu.exe", why: [] },
            ];
            const auto = set.game_auto !== false;
            const never = (r) => (set.not_game_exes || []).includes(r.exe);
            if (window.__mockNoGame) for (const r of rows) { r.game = (set.game_exes || []).includes(r.exe); if (!r.game) r.why = []; }
            const current = set.game_pick || (auto ? rows.find((r) => r.game && !never(r))?.exe || "" : "");
            const out = rows.map((r) => {
              const picked = r.exe === set.game_pick, marked = (set.game_exes || []).includes(r.exe);
              const game = picked || (auto && (r.game || marked) && !never(r));
              const why = picked ? ["pick"] : !game ? [] : r.why.length ? r.why : ["marked"];
              return { ...r, game, why, current: r.exe === current, picked, not_game: never(r) };
            });
            out.sort((a, b) => b.current - a.current || b.picked - a.picked || b.game - a.game || a.name.localeCompare(b.name));
            const st = syncCaptures();
            const decision = set.capture_mode === "game" ? st.capture_why : { code: "desktop", game: "", monitor: 0, evidence: [], detail: "", excluded: false };
            return { mode: set.capture_mode || "desktop", auto, pick: set.game_pick || "", decision, current: out.find((r) => r.current) || null, programs: out };
          }
          case "game_pick_exe": {
            if (window.__mockPickCancel) return null;
            const set = state.settings;
            set.game_pick = "mygame.exe"; set.game_pick_path = "d:\\games\\mygame\\mygame.exe";
            set.not_game_exes = (set.not_game_exes || []).filter((e) => e !== "mygame.exe");
            set.game_exes = [...(set.game_exes || []).filter((e) => e !== "mygame.exe"), "mygame.exe"];
            return JSON.parse(JSON.stringify(set));
          }
          case "program_icons": {
            const tint = { "chrome.exe": "#4285f4", "discord.exe": "#5865f2", "overwatch.exe": "#f99e1a" };
            const out = {};
            for (const p of args.paths || []) {
              const c = tint[String(p).toLowerCase().split(/[\\/]/).pop()];
              out[p] = c ? "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${c}"/></svg>`) : "";
            }
            return out;
          }
          case "game_mark": {
            const raw = String(args.exe || "").toLowerCase(), path = /[\\/]/.test(raw) ? raw.replace(/\//g, "\\") : "";
            const set = state.settings, exe = path ? path.split("\\").pop() : raw;
            const drop = (list) => (list || []).filter((e) => e !== exe);
            if (args.action === "auto-on") set.game_auto = true;
            else if (args.action === "auto-off") set.game_auto = false;
            else if (args.action === "unpick") { set.game_pick = ""; set.game_pick_path = ""; }
            else if (args.action === "pick") { if (path || set.game_pick !== exe) set.game_pick_path = path; set.game_pick = exe; set.not_game_exes = drop(set.not_game_exes); set.game_exes = [...drop(set.game_exes), exe]; }
            else if (args.action === "is-game") { set.not_game_exes = drop(set.not_game_exes); set.game_exes = [...drop(set.game_exes), exe]; }
            else if (args.action === "not-game") { set.game_exes = drop(set.game_exes); if (set.game_pick === exe) { set.game_pick = ""; set.game_pick_path = ""; } set.not_game_exes = [...drop(set.not_game_exes), exe]; }
            else throw `Unknown choice "${args.action}"`;
            return JSON.parse(JSON.stringify(set));
          }
          case "list_clips": case "rescan_library": return clips;
          case "set_favorite": { const c = clipOf(args.id); c.favorite = args.favorite; return c; }
          case "rename_clip": {
            const title = [...String(args.title).trim()].slice(0, 200).join("");
            if (!title) throw "Type a name for the clip";
            if (/^[<>:"/\\|?*.\s]+$/.test(title)) throw "That name has nothing a file name can use. Use letters or digits";
            const c = clipOf(args.id);
            if (isBusy(c.id)) throw "This clip is being rendered. Rename it when the render has finished";
            renameFile(c, title);
            return c;
          }
          case "rename_plan": case "rename_clips": {
            const o = args.opts || {};
            const picked = [...new Set(args.ids)].map((id) => clips.find((x) => x.id === id)).filter(Boolean);
            const mine = new Set(picked.map((c) => c.id));
            const taken = new Set(clips.filter((c) => !mine.has(c.id)).map((c) => `${c.folder}\\${c.title}`.toLowerCase()));
            let n = o.start ?? 1;
            const rows = picked.map((c) => {
              if (isBusy(c.id)) return { id: c.id, old: c.title, new: c.title, clash: false, skip: "This clip is being rendered", title_only: false };
              const name = nmFormat(o.blocks, { game: c.game, when: new Date(c.created), secs: c.duration, number: nmNumber(n++, o.pad || 1), current: c.title });
              let i = 1, cand = name;
              while (taken.has(`${c.folder}\\${cand}`.toLowerCase())) cand = `${name} (${++i})`;
              taken.add(`${c.folder}\\${cand}`.toLowerCase());
              return { id: c.id, old: c.title, new: cand, clash: i > 1, skip: "", title_only: isTheirs(c) };
            });
            if (cmd === "rename_plan") return rows;
            if (window.__mockRenameFails) return { renamed: 0, failed: rows.map((r) => `${r.old} (it is open in another program)`), token: "", clips: [] };
            const changed = rows.filter((r) => !r.skip && r.new !== r.old);
            for (const r of changed) renameFile(clipOf(r.id), r.new);
            const token = changed.length ? "u" + Date.now() : "";
            mockUndo = { token, items: changed.map((r) => [r.id, r.old]) };
            window.__mockEmit("clips-changed", "");
            return { renamed: changed.length, failed: rows.filter((r) => r.skip).map((r) => `${r.old} (${r.skip})`), token, clips: changed.map((r) => clips.find((x) => x.id === r.id)) };
          }
          case "undo_rename_clips": {
            if (!mockUndo || !args.token || mockUndo.token !== args.token) throw "There is nothing to undo";
            for (const [id, title] of mockUndo.items) { const c = clips.find((x) => x.id === id); if (c) renameFile(c, title); }
            const n = mockUndo.items.length;
            mockUndo = null;
            window.__mockEmit("clips-changed", "");
            return { renamed: n, failed: [], token: "", clips: [] };
          }
          case "check_deps": await new Promise((r) => setTimeout(r, 400)); mockDeps.sync(); return { items: mockDeps.items(), installing: mockDeps.busy };
          case "install_dep": return mockDeps.install(args.id);
          case "cancel_dep_install": mockDeps.cancel = true; return !!mockDeps.busy;
          case "polls_list": return state.settings.polls === false ? [] : mockPolls.list();
          case "polls_vote": return mockPolls.vote(args);
          case "window_left": return null;
          case "window_key": {
            const k = state.settings.keybinds.find((x) => x.key === args.code && !(x.ctrl && !args.ctrl) && !(x.shift && !args.shift) && !(x.alt && !args.alt) && !(x.win && !args.win));
            return k ? window.__TAURI__.core.invoke("fire_keybind", { id: args.down ? k.id : `up:${k.id}` }) : null;
          }
          case "fire_keybind": {
            const up = String(args.id).startsWith("up:"), kid = up ? String(args.id).slice(3) : args.id;
            const k = state.settings.keybinds.find((x) => x.id === kid);
            const [kind, plugin, action] = String(k?.action || "").split(":");
            if (kind !== "plugin") return null;
            if (up) { if (plugin === "stream" && action === "ptt") window.__mockEmit("plugin-action", { plugin, action, up: true }); return null; }
            if (plugin === "stream" && action !== "toggle") { window.__mockEmit("plugin-action", { plugin, action }); return null; }
            const name = "live", saved = state.settings.plugins?.[plugin]?.procs?.[name];
            if (mockPlugins.procStatus({ plugin, name }).running) mockPlugins.procStop({ plugin, name });
            else if (saved?.live) mockPlugins.liveStart({ plugin, name, spec: saved.live });
            else if (saved?.args?.length) mockPlugins.procStart({ plugin, name, args: saved.args });
            window.__mockEmit("plugin-action", { plugin, action });
            return null;
          }
          case "plugins_boot": return mockPlugins.boot();
          case "plugin_loading": return window.__pluginLoading?.(args);
          case "plugin_try_again": return mockPlugins.tryAgain(args.id);
          case "plugins_state": return mockPlugins.state();
          case "plugins_market": return mockPlugins.market();
          case "plugin_install": return mockPlugins.install(args.id, args.code);
          case "plugin_busy_set": mockPlugins.busyIds = args.ids || []; window.__mockBusy = mockPlugins.busyIds; return null;
          case "plugins_auto_now": await mockPlugins.auto(); return mockPlugins.state();
          case "plugin_set_enabled": mockPlugins.set(args.id, { enabled: args.on }); return mockPlugins.state();
          case "plugin_uninstall": mockPlugins.set(args.id, null); return mockPlugins.state();
          case "plugins_restart": location.reload(); return null;
          case "plugin_server_times": await window.__mockTimesHeld; return args.hosts.map((h) => (window.__mockTimes || {})[h] ?? 60);
          case "plugin_live_left": return mockPlugins.underWay().stream ? null : JSON.parse(localStorage.getItem("glint.mockLeft") || "null");
          case "plugin_live_forget": localStorage.removeItem("glint.mockLeft"); return null;
          case "plugin_live_restart": return mockPlugins.liveRestart(args);
          case "plugin_open": { const no = mockPlugins.webRefused(args); if (no) throw no; return null; }
          case "media_now": return mockMusic.now(args.have);
          case "media_audio_apps": return [{ exe: "spotify.exe", name: "Spotify" }, { exe: "chrome.exe", name: "Google Chrome" }, { exe: "discord.exe", name: "Discord" }, { exe: "vlc.exe", name: "VLC media player" }];
          case "plugin_audio_start": return mockMusic.start(args);
          case "plugin_audio_keep": return mockMusic.keep();
          case "plugin_audio_stop": return mockMusic.stop(args.plugin);
          case "plugin_keep_open": return mockMusic.keepOpen(args);
          case "plugin_http": {
            const refused = mockPlugins.webRefused(args);
            if (refused) throw refused;
            const u = args.url, body = new URLSearchParams(args.body || ""), ok = (o) => ({ status: 200, body: JSON.stringify(o) });
            const tw = (window.__mockTwitch ||= { polls: 0, key: "live_999_fromtwitch", refreshOk: true });
            const yt = (window.__mockYouTube ||= { polls: 0, key: "abcd-efgh-ijkl-mnop-fromyt", up: true, refreshOk: true, title: "Late night ranked", viewers: 12, live: true, calls: [] });
            const no = (status, o) => ({ status, body: JSON.stringify(o) });
            if (/googleapis\.com|google\.com|\/yt\/token$/.test(u)) yt.calls.push(`${args.method || "GET"} ${u.replace(/^https:\/\/[^/]+/, "")}`);
            if (u.startsWith("https://kick.com/api/v2/channels/")) { window.__mockKickRooms = (window.__mockKickRooms || 0) + 1; if ((window.__mockKickRoomFails || 0) > 0) { window.__mockKickRoomFails--; return no(503, {}); } const slug = decodeURIComponent(u.split("/").pop()); return /nobody/.test(slug) ? no(404, {}) : ok({ id: 7001, slug, chatroom: { id: 5150 } }); }
            if (u.startsWith("https://api.kick.com/")) {
              const kk = (window.__mockKickApi ||= { calls: [] });
              kk.calls.push(`${args.method || "GET"} ${u.replace(/^https:\/\/api\.kick\.com\/public\/v1\//, "")}${args.body ? " " + args.body : ""}`);
              if (u.includes("/v2/categories") && kk.catsFail) return no(500, { message: "Try later" });
              if (u.includes("/v2/categories")) { const q = new URL(u).searchParams.get("name"); return ok({ data: q ? [{ id: 90, name: `${q} from Kick`, thumbnail: "" }] : [] }); }
              if (args.method === "PATCH" && kk.refuses) return no(400, { message: kk.refuses });
              if (/\/users$/.test(u)) return ok({ data: [{ user_id: 7001, name: "NovaKay" }] });
              if (/\/channels$/.test(u) && (args.method || "GET") === "GET") return ok({ data: [{ broadcaster_user_id: 7001, slug: "novakay", stream_title: "Kick title", category: { id: 1, name: "Overwatch 2" }, stream: { custom_tags: kk.tags || [] } }] });
              return ok({ data: {} });
            }
            if (u === "https://ingest.twitch.tv/ingests") { window.__mockIngests = (window.__mockIngests || 0) + 1; return ok({ ingests: [["Default", "ingest.global-contribute"], ["Europe (Paris)", "euw30.contribute"], ["Asia (Seoul)", "apn20.contribute"]].map(([name, h]) => ({ name, availability: 1, url_template_secure: `rtmps://${h}.live-video.net/app/{stream_key}` })) }); }
            if (u.endsWith("/kick/token") && window.__mockKickRefuses) return no(401, { error: window.__mockKickRefuses });
            if (u.includes("id.kick.com/oauth/revoke")) { (window.__mockKickRevoked ||= []).push(new URL(u).searchParams.get("token")); return ok({}); }
            if (u.endsWith("/kick/token")) return ok({ access_token: "kacc1", refresh_token: "kref1", expires_in: 7200 });
            if (u.endsWith("/stream/categories")) return window.__mockCats ? ok(window.__mockCats) : no(503, { error: "none" });
            if (u.endsWith("/yt/token")) {
              const j = JSON.parse(args.body || "{}");
              if (!yt.up) return no(503, { error: "not_set_up" });
              if (j.refresh_token) return yt.refreshOk ? ok({ access_token: "yacc2", expires_in: 3599 }) : no(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
              if (j.device_code) return ++yt.polls < 2 ? no(428, { error: "authorization_pending" }) : ok({ access_token: "yacc1", refresh_token: "yref1", expires_in: 3599, scope: "https://www.googleapis.com/auth/youtube" });
              return no(400, { error: "invalid_request" });
            }
            if (u.endsWith("/yt/chat")) { (yt.chatAsks ||= []).push(Date.now()); return yt.chatUnits === undefined ? { status: 405, body: "Method not allowed" } : ok({ units: Array.isArray(yt.chatUnits) ? yt.chatUnits.shift() || 0 : yt.chatUnits }); }
            if (u.endsWith("/device/code")) { yt.polls = 0; return ok({ device_code: "ydev123", user_code: "GQVQ-JKEC", verification_url: "https://www.google.com/device", expires_in: 1800, interval: 1 }); }
            if (u.endsWith("/revoke")) { yt.revoked = body.get("token"); return ok({}); }
            if (yt.quota === "all" && u.includes("/youtube/v3/")) return no(403, { error: { code: 403, message: 'The request cannot be completed because you have exceeded your <a href="/youtube/v3/getting-started#quota">quota</a>.', errors: [{ reason: "quotaExceeded" }] } });
            if (u.includes("/youtube/v3/channels")) return ok({ items: [{ id: "UCvoid0000000000000000aa", snippet: { title: "NovaKay", customUrl: "@novakay" } }] });
            if (u.includes("/youtube/v3/liveStreams") && args.method !== "POST") return yt.liveOff ? no(403, { error: { code: 403, message: "The user is not enabled for live streaming." } }) : !yt.key ? ok({ items: [] }) : ok({ items: [{ id: "s1", snippet: { title: "Default stream key" }, cdn: { ingestionType: "rtmp", ingestionInfo: { streamName: yt.key, ingestionAddress: "rtmp://a.rtmp.youtube.com/live2" } }, contentDetails: { isReusable: true } }] });
            if (u.includes("/youtube/v3/liveStreams") && args.method === "POST") { if (yt.liveOff) return no(403, { error: { code: 403, message: "The user is not enabled for live streaming." } }); yt.key = "made-by-glint-0000"; (yt.madeStreams ||= []).push(JSON.parse(args.body)); return ok({ id: "s2", snippet: { title: "Glint" }, cdn: { ingestionType: "rtmp", ingestionInfo: { streamName: yt.key } }, contentDetails: { isReusable: true } }); }
            if (u.includes("/youtube/v3/liveBroadcasts/bind")) { const q = new URL(u).searchParams; (yt.binds ||= []).push({ id: q.get("id"), streamId: q.get("streamId") }); if (yt.bindDies) throw "timed out"; return yt.bindFails ? no(403, { error: { code: 403, message: "Stream not found." } }) : ok({ id: q.get("id") }); }
            if (u.includes("/youtube/v3/liveBroadcasts/transition")) { const q = new URL(u).searchParams; (yt.moves ||= []).push({ id: q.get("id"), to: q.get("broadcastStatus") }); return yt.moveFails ? no(yt.moveFails, { error: { message: "Not now" } }) : ok({ id: q.get("id") }); }
            if (u.includes("/youtube/v3/liveBroadcasts") && args.method === "DELETE") { (yt.deleted ||= []).push(new URL(u).searchParams.get("id")); return { status: 204, body: "" }; }
            if (u.includes("/youtube/v3/liveChat/")) {
              if (yt.quota) return no(403, { error: { code: 403, message: "The request cannot be completed because you have exceeded your quota.", errors: [{ reason: "quotaExceeded" }] } });
              const m = args.method || "GET";
              if (yt.chatOver) return no(403, { error: { code: 403, message: "The live chat is no longer live.", errors: [{ reason: "liveChatEnded" }] } });
              if (u.includes("/liveChat/messages") && m === "GET") { (yt.chatPolls ||= []).push(Date.now()); (yt.chatPages ||= []).push(new URL(u).searchParams.get("pageToken") || ""); const items = (yt.chatQueue || []).splice(0); return ok({ items, nextPageToken: "p" + yt.chatPolls.length, pollingIntervalMillis: yt.chatWait || 3000 }); }
              if (u.includes("/liveChat/messages") && m === "POST") { const j = JSON.parse(args.body); (yt.chatSent ||= []).push(j.snippet.textMessageDetails.messageText); (yt.chatQueue ||= []).push({ id: "yme" + Date.now(), snippet: { type: "textMessageEvent", textMessageDetails: { messageText: j.snippet.textMessageDetails.messageText } }, authorDetails: { channelId: "UCvoid0000000000000000aa", displayName: "NovaKay", isChatOwner: true } }); return ok({ id: "yme" }); }
              if (m === "DELETE") return { status: 204, body: "" };
              if (u.includes("/liveChat/bans")) return ok({ id: "ban-" + Date.now(), snippet: JSON.parse(args.body).snippet });
              if (u.includes("/liveChat/moderators")) return ok({ id: "mod-" + Date.now(), snippet: JSON.parse(args.body).snippet });
            }
            if (u.includes("/youtube/v3/liveBroadcasts") && args.method === "POST") {
              const j = JSON.parse(args.body); (yt.inserts ||= []).push(j);
              if (yt.insertFails > 1) return no(yt.insertFails, { error: { code: yt.insertFails, message: "Backend Error" } });
              if (yt.insertFails) return no(403, { error: { code: 403, message: "The user is not enabled for live streaming." } });
              yt.title = j.snippet.title; yt.desc = j.snippet.description; yt.see = j.status.privacyStatus;
              return ok({ id: (yt.ids || []).shift() || "dQw4w9WgXcQ", ...j, snippet: { ...j.snippet, liveChatId: "ytchat-1" } });
            }
            if (u.includes("/youtube/v3/liveBroadcasts")) {
              if (args.method === "PUT") { const j = JSON.parse(args.body); (yt.puts ||= []).push(j); if (/reject/.test(j.snippet.title)) return no(403, { error: { code: 403, message: "The request is not authorized." } }); yt.title = j.snippet.title; yt.desc = j.snippet.description; if (j.status) yt.see = j.status.privacyStatus; return ok(j); }
              if (yt.over) return ok({ items: [] });
              return ok({ items: yt.live ? [{ id: "dQw4w9WgXcQ", snippet: { title: yt.title, description: yt.desc ?? "Come hang out", scheduledStartTime: "2026-11-24T10:00:00Z", liveChatId: "ytchat-1" }, status: { lifeCycleStatus: "live", privacyStatus: yt.see || "public", selfDeclaredMadeForKids: false } }] : [] });
            }
            if (u.includes("/youtube/v3/videoCategories")) return ok({ items: [["20", "Gaming", true], ["24", "Entertainment", true], ["30", "Movies", false]].map(([id, title, assignable]) => ({ id, snippet: { title, assignable } })) });
            if (u.includes("/youtube/v3/videos") && args.method === "PUT") { (yt.videoPuts ||= []).push(JSON.parse(args.body)); return ok({}); }
            if (u.includes("/youtube/v3/videos?part=snippet&")) return ok({ items: [{ id: "dQw4w9WgXcQ", snippet: { title: yt.title, description: yt.desc || "", categoryId: "20", ...yt.lateVideo } }] });
            if (u.includes("/youtube/v3/videos") && (yt.empty || 0) > 0) { yt.empty--; return ok({ items: [] }); }
            if (u.includes("/youtube/v3/videos")) return ok({ items: [{ id: "dQw4w9WgXcQ", snippet: { title: yt.title }, liveStreamingDetails: yt.waits ? { scheduledStartTime: "2026-11-24T10:00:00Z" } : yt.live ? { actualStartTime: "2026-11-24T10:00:00Z", concurrentViewers: String(yt.viewers) } : { actualEndTime: "2026-11-24T11:00:00Z" } }] });
            if (u.endsWith("/oauth2/device")) { tw.polls = 0; return ok({ device_code: "dev123", user_code: "ABCD-EFGH", verification_uri: "https://www.twitch.tv/activate?device-code=ABCD-EFGH", expires_in: 1800, interval: 1 }); }
            if (u.endsWith("/oauth2/token")) {
              const asked = (body.get("scopes") || "").split(" ").filter(Boolean);
              if (body.get("grant_type") === "refresh_token") return tw.refreshOk ? ok({ access_token: "acc2", refresh_token: "ref2", scope: tw.oldScope ? ["channel:read:stream_key"] : tw.scopes || ["channel:read:stream_key", "channel:manage:broadcast"] }) : { status: 400, body: JSON.stringify({ status: 400, message: "Invalid refresh token" }) };
              if (++tw.polls < 2) return { status: 400, body: JSON.stringify({ status: 400, message: "authorization_pending" }) };
              tw.scopes = asked.length ? asked : ["channel:read:stream_key", "channel:manage:broadcast"];
              return ok({ access_token: "acc1", refresh_token: "ref1", scope: tw.scopes });
            }
            if (u.includes("/helix/channels") && !u.includes("/helix/channels/vips")) {
              if (args.method === "PATCH") { tw.channel = { ...(tw.channel || {}), ...JSON.parse(args.body) }; (window.__mockTwitchPatches ||= []).push(JSON.parse(args.body)); return { status: 204, body: "" }; }
              return ok({ data: [{ title: "Ranked grind, come say hi", game_name: "Overwatch 2", game_id: "515025", tags: ["English", "FPS"] }] });
            }
            if (tw.catsFail && /helix\/(games|search)/.test(u)) return no(500, { message: "Try later" });
            if (u.includes("/helix/games")) { const n = new URL(u).searchParams.get("name"); return ok({ data: /overwatch 2|just chatting/i.test(n) ? [{ id: "515025", name: n }] : [] }); }
            if (u.includes("/helix/search/categories")) { const q = new URL(u).searchParams.get("query"); return ok({ data: /zzz/.test(q) ? [] : [{ id: "33214", name: q.replace(/^./, (x) => x.toUpperCase()) }] }); }
            if (u.includes("/helix/videos")) return ok({ data: [{ url: "https://www.twitch.tv/videos/2299887766", created_at: new Date().toISOString() }] });
            if (u.includes("/helix/users")) { const l = new URL(u).searchParams.get("login"); return ok({ data: l ? (/^nobody/.test(l) ? [] : [{ id: `u-${l}`, login: l, display_name: l.replace(/^./, (x) => x.toUpperCase()) }]) : [{ id: "999", login: "novakay", display_name: "NovaKay" }] }); }
            if (u.includes("/helix/streams/key")) return ok({ data: [{ stream_key: tw.key }] });
            if (u.includes("/helix/")) (tw.calls ||= []).push(`${args.method || "GET"} ${u.replace(/^https:\/\/[^/]+\/helix\//, "")}`);
            if (u.includes("/helix/") && args.body) (tw.bodies ||= []).push([`${args.method || "GET"} ${u.replace(/^https:\/\/[^/]+\/helix\//, "")}`, JSON.parse(args.body)]);
            if (u.includes("/helix/eventsub/subscriptions")) { const j = JSON.parse(args.body); if (j.type === "channel.chat.message") { (tw.chatAsks ||= []).push(j.transport.session_id); const not = (tw.subFails || []).shift(); if (not) { await new Promise((next) => setTimeout(next, tw.subSlow || 0)); return no(not, { message: "Not now" }); } } (tw.subs ||= []).push(j.type); return { status: 202, body: JSON.stringify({ data: [{ id: "sub-" + tw.subs.length, status: "enabled", type: j.type }] }) }; }
            if (u.includes("/helix/chat/messages")) {
              const j = JSON.parse(args.body), id = "m-me-" + Date.now();
              if (/blocked/.test(j.message)) return ok({ data: [{ message_id: "", is_sent: false, drop_reason: { code: "msg_rejected", message: "Your message is being checked by mods and has not been sent." } }] });
              setTimeout(() => window.__mockChat?.({ message_id: id, chatter_user_id: "999", chatter_user_login: "novakay", chatter_user_name: "NovaKay", color: "#9146FF", badges: [{ set_id: "broadcaster" }], message: { text: j.message, fragments: [{ type: "text", text: j.message }] }, reply: j.reply_parent_message_id ? { parent_user_name: "viewer" } : null }), 50);
              return ok({ data: [{ message_id: id, is_sent: true }] });
            }
            if (u.includes("/helix/moderation/bans")) return args.method === "DELETE" ? { status: 204, body: "" } : ok({ data: [{ user_id: JSON.parse(args.body).data.user_id }] });
            if (u.includes("/helix/moderation/chat") || u.includes("/helix/moderation/moderators")) return { status: 204, body: "" };
            if (u.includes("/helix/channels/vips") || u.includes("/helix/chat/shoutouts") || u.includes("/helix/chat/announcements") || (u.includes("/helix/raids") && args.method === "DELETE")) return { status: 204, body: "" };
            if (u.includes("/helix/chat/settings")) return ok({ data: [JSON.parse(args.body || "{}")] });
            if (u.includes("/helix/raids")) return ok({ data: [{ created_at: new Date().toISOString(), is_mature: false }] });
            if (u.includes("/helix/moderation/warnings")) return ok({ data: [JSON.parse(args.body).data] });
            if (u.includes("/helix/streams/markers")) return ok({ data: [{ id: "mk1", position_seconds: 120 }] });
            return { status: 404, body: "" };
          }
          case "plugin_file_keep": if (!/\.(png|jpe?g|gif|webp|bmp|cube|3dl|wav|mp3|ogg|m4a|flac|opus)$/i.test(args.path)) throw "Only pictures (PNG, JPEG, GIF, WebP or BMP), sounds (WAV, MP3, OGG, M4A, FLAC or Opus) and LUT files (.cube or .3dl) can be added"; return { path: args.path, name: args.path.split(/[\\/]/).pop(), size: 1234 };
          case "plugin_file_drop": return true;
          case "clip_now": {
            (window.__mockClipNow ||= []).push(args.seconds);
            if (!state.status.recording) throw "Clipping is paused";
            if (syncCaptures().capture_target === "waiting") throw "No game is running";
            const game = state.status.game || "Desktop", stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
            const made = clip(0, `${game} ${stamp}`, game, 0, Math.min(3600, Math.max(5, args.seconds)), { id: `n${Date.now()}-${clips.length}`, created: Date.now(), path: `/__test.mp4?file=/${game} ${stamp}.mp4` });
            clips.push(made);
            window.__mockEmit("clips-changed", made.id);
            return made;
          }
          case "inputview_status": return window.__mockInputView || { on: false };
          case "inputview_start": {
            const sp = args.spec || {};
            if (!/^https:\/\/overlay\.girlglock\.com\//.test(sp.url || "")) throw "Keystrokes may not reach that address";
            return (window.__mockInputView = { on: true, plugin: args.plugin, connected: true, editing: false, x: sp.x ?? 32, y: sp.y ?? 700, width: sp.width, height: sp.height });
          }
          case "inputview_stop": return (window.__mockInputView = { on: false });
          case "inputview_edit": {
            const v = window.__mockInputView;
            if (!v?.on) throw "The overlay is not showing";
            if (!args.on && window.__mockInputMove) Object.assign(v, window.__mockInputMove);
            v.editing = !!args.on;
            return { ...v };
          }
          case "plugin_live_start": return mockPlugins.liveStart(args);
          case "plugin_live_levels": return mockPlugins.liveLevels(args);
          case "plugin_live_update": return mockPlugins.liveUpdate(args);
          case "plugin_windows": return [
            { hwnd: 197342, title: "Overwatch", exe: "Overwatch.exe", minimized: false, excluded: false },
            { hwnd: 263010, title: "#general | Glint - Discord", exe: "Discord.exe", minimized: false, excluded: false },
            { hwnd: 329558, title: "lofi beats - YouTube - Google Chrome", exe: "chrome.exe", minimized: false, excluded: false },
            { hwnd: 461120, title: "Spotify Premium", exe: "Spotify.exe", minimized: true, excluded: false },
          ];
          case "plugin_proc_start": return mockPlugins.procStart(args);
          case "plugin_proc_stop": return mockPlugins.procStop(args);
          case "plugin_proc_status": return mockPlugins.procStatus(args);
          case "plugin_dl_state": return mockPlugins.dlState(args);
          case "plugin_dl_get": return mockPlugins.dlGet(args);
          case "plugin_dl_cancel": return mockPlugins.dlCancel(args);
          case "plugin_dl_remove": return mockPlugins.dlRemove(args);
          case "plugin_work_read": return mockPlugins.workRead(args);
          case "plugin_work_clear": return mockPlugins.workClear(args);
          case "plugin_save_text": window.__mockSavedText = { name: args.name, text: args.text }; return `C:\\Users\\you\\Videos\\${args.name}`;
          case "cfa_status": {
            const on = localStorage.getItem("glint.mockCfa") === "1", dir = "C:\\Users\\you\\AppData\\Local\\Programs\\Glint\\";
            return { glint: dir + "Glint.exe", ffmpeg: dir + "ffmpeg.exe", glint_allowed: false, ffmpeg_allowed: false, seen: false, needed: on };
          }
          case "goes_with_glint": return /\\AppData\\(Roaming|Local)\\Glint(\\|$)/i.test(args.path);
          case "pick_folder": return window.__mockFolder === undefined ? "D:\\Clips" : window.__mockFolder;
          case "quit_ends": {
            const live = mockPlugins.underWay();
            return { stream: live.stream, jam: mockMusic.inJam(), recording: live.recording || window.__mockRec?.state === "on", renders: jobs.filter((j) => ["queued", "running"].includes(j.state)).length + mockExports.length };
          }
          case "clip_preview": return "";
          case "window_waits": return !!window.__mockWaits;
          case "suspend_hotkeys": case "ui_log": case "win_action": case "preview_sound": case "set_app_icon": case "open_clips_dir": case "open_library_window": case "cfa_open_settings": case "plugin:drag|start_drag": return null;
          case "rtc_open": case "rtc_offer": case "rtc_answer": case "rtc_remote": case "rtc_send": case "rtc_mute": case "rtc_volume": throw "WebRTC is the window's own on Windows";
          case "rtc_close": return null;
          case "share_links": return shareLinks;
          case "share_claim_name": {
            const name = String(args.name).trim().split(/\s+/).join(" ");
            if (!/^[\p{L}\p{N} _.-]{2,16}$/u.test(name)) throw "A publisher name is 2 to 16 characters: letters, numbers, spaces, dots, dashes or underscores.";
            return { name, secret: state.settings.share.name_secret || "0".repeat(48) };
          }
          case "share_clip": {
            const c = clipOf(args.id);
            if (c.kind === "gif") throw "A GIF cannot be used for this. Pick a clip";
            if (shareLinks[c.id]) return { url: shareLinks[c.id], copied: true, job: null };
            const job = { id: "s" + Date.now() + jobs.length, clip_id: c.id, title: c.title, kind: "share", state: "running", pct: 0, message: "", result_id: "", queued: Date.now(), stage: "" };
            jobs.push(job);
            shareRun(job, () => {
              const url = (shareLinks[c.id] = `${state.settings.share.url}/${c.id}`);
              window.__mockEmit("clip-shared", { clip: c.id, url, copied: state.settings.share.copy });
            });
            return { url: "", copied: false, job };
          }
          case "share_redownload": {
            const c = clipOf(args.id);
            if (!shareLinks[c.id]) throw "That clip has no share link";
            if (!c.cloud_only) throw "That clip is already on this PC";
            const job = { id: "s" + Date.now() + jobs.length, clip_id: c.id, title: c.title, kind: "share", state: "running", pct: 0, message: "", result_id: "", queued: Date.now(), stage: "" };
            jobs.push(job);
            shareRun(job, () => { delete c.cloud_only; window.__mockEmit("clips-changed", c.id); window.__mockEmit("clip-redownloaded", { clip: c.id }); });
            return job;
          }
          case "share_offload": {
            const c = clipOf(args.id);
            if (!shareLinks[c.id]) throw "Upload the clip first: it has no share link";
            c.cloud_only = true;
            window.__mockEmit("clips-changed", c.id);
            return c;
          }
          case "share_delete": {
            const c = clips.find((x) => x.id === args.id);
            delete shareLinks[args.id];
            if (c?.cloud_only) { clips = clips.filter((x) => x !== c); window.__mockEmit("clips-changed", c.id); }
            return null;
          }
          case "share_open": if (!shareLinks[args.id]) throw "That clip has no share link"; return null;
          case "share_test": return { clips: Object.keys(shareLinks).length, used: Object.keys(shareLinks).length * 48e6, limit: 9e9 };
          default: throw `Command ${cmd} not found`;
        }
  }
  window.__mockEmitRec = () => setTimeout(() => window.__mockEmit("record-changed", { ...window.__mockRec }), 0);
  window.__mockEdits = (now) => {
    if (now) localStorage.setItem("mock.edits", JSON.stringify(now));
    return now || JSON.parse(localStorage.getItem("mock.edits") || '{"draft":{},"edit":{}}');
  };
  window.__mockDropDraft = (edits, id) => { const { older } = edits.draft[id] || {}; if (older) edits.draft[id] = older; else delete edits.draft[id]; };
  window.__mockEmit = (name, payload) => [...(listeners[name] || [])].forEach((fn) => fn({ event: name, payload: asJson(payload) }));
  // 0.1.40: a file drop, as Tauri sends it: window.__mockDrop(["C:\\clips\\a.mp4"], x, y) with x / y in CSS px of the
  // window (Tauri's position is in physical px: multiplied by devicePixelRatio here). Calls the editor's listeners.
  window.__mockDrop = (paths, x = 0, y = 0) => {
    const k = window.devicePixelRatio || 1, position = { x: x * k, y: y * k };
    window.__mockEmit("tauri://drag-enter", { paths, position });
    window.__mockEmit("tauri://drag-over", { position });
    window.__mockEmit("tauri://drag-drop", { paths, position });
  };
}
