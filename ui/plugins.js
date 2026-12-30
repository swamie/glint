"use strict";
// With no plugin installed this file only adds the "Plugins" item to the sidebar. An installed,
// switched-on plugin's script is run once per page load with one argument, `Glint`, and calls
// `Glint.register({ ... })` with what it adds:
//
//   defaults   its settings' first values. They live in S.settings.plugins[<id>] and are saved with Glint's own.
//   lang       { ko: { "English text": "…" }, el: { … } }: its texts in Glint's other languages.
//   pages      [{ id, title, icon, render(ctx), after(ctx, root), badge(ctx) }]: pages under Tools.
//   onDrop(paths, point, ctx)   files were dropped on Glint's window while one of its pages is open
//                          (.plug-dropping is on the page while they hover).
//   settings   [{ title, cat, render(ctx) }]: sections in Settings (cat: a page of SET_SECTIONS in settings.js; without one they are on the page Plugins).
//   actions    { <action id>(ctx, { up, at }) }: run when a keybind with that action fires (at: when, for `at` in ctx.proc.update). The actions themselves
//              (id, label, the process they start) are listed in plugin.json, so a keybind also works while
//              the window is closed: one with a process starts it there; one without opens the window out
//              of sight (2.3, `ctx.woken` is then true until it is shown) and runs here once the page has
//              loaded. An action marked `hold` runs again on the key's release, with `up` true (push to talk).
//   topbar(ctx)            markup for the top bar ("" for nothing): a short status such as "STREAMING: 1080p @ 60".
//                          Build it from Glint's own top bar buttons: .btn, joined with .top-group; .top-dot is a small accent dot.
//   onAct(name, el, ctx)   a click on an element with data-pact="name" inside its page or sections.
//   onSave(ctx)            just before the settings are saved: the place to work out derived values.
//   onProc(status, ctx)    one of its processes started or ended.
//   onDownload(p, ctx)     one of its downloads moved on: { id, phase, done, total, error }. (0.1.66) phase "removed":
//                          the user removed it under Settings → Components → Plugin components (`Glint.hostDownloads` is true there).
//   editor     { title, tab, render(ed, ctx), onOpen(ed, ctx), onSync(ed, what, ctx), onClose(ed, ctx) }: a section in the
//              editor's side pane (tab: "clip", "color" or "overlays"). `ed` is the open editor: see plugEditorHandle below.
//   onAudio(status, ctx)   (0.1.60) the sound it asked for (ctx.audio) changed state: { source, state, error }.
//   onTick(ctx)            (0.1.60) once a second while it holds the window open (ctx.keepOpen): a clock that
//                          keeps its pace while the window is hidden, where the page's own timers are slowed down.
//   busy(ctx)              (0.1.64) true (or a short reason) while something live is going on that an update of the plugin must not cut off:
//                          a party, a stream, a download. Glint updates plugins by itself and waits until this is false.
//   clipMenu(clips, ctx)   (0.1.56) entries for a clip's right-click menu in the library: [{ id, label, icon }] for the
//                          clips it is opened on (one, or the selection). onClipMenu(id, clips, ctx) runs a picked one.
//
// `ctx` (also `Glint.ctx`): { id, s (its settings), key(name) (the data-set path of one), save(rerender),
// row, toggle, select, number, text, t, esc, invoke, flash, fail, saveNow, confirm({ title, text, ok, cancel }), render, chrome (redraw the top bar and sidebar only),
// go(page), glint (Glint's own state),
// proc: { start(name, args, { audio, quiet, tool, program, out }), stop(name), status(name), run(name, args, opts), live(name, spec), update(name, spec) },
// dl: { state(), get(id), cancel(id), remove(id) }, work: { read(name), clear() }, saveText(name, text),
// editor() (the open editor's handle, or null), windows(), copy(text),
// clips: { list(), get(id), open(id), export(id, opts) } (0.1.56),
// media: { now(have), apps() }, audio: { start(source, onChunk), keep(), stop() }, keepOpen(on) (0.1.60) }.

const PLUG = {
  defs: new Map(),
  failed: {},
  stuck: new Map(),
  state: null,
  market: null,
  marketBusy: false,
  busy: {},
  code: "",
  ed: null,
  ready: false,
  busyNow: "",
};
ICON.plug = '<svg viewBox="0 0 24 24"><path d="M9 3v5M15 3v5M6.500 8h11v4.500a5.500 5.500 0 0 1-11 0zM12 18v3"/></svg>';
ICON.lock = '<svg viewBox="0 0 24 24"><rect x="5" y="10.500" width="14" height="9.500" rx="2"/><path d="M8 10.500V7.500a4 4 0 0 1 8 0v3"/></svg>';
ICON.shield = '<svg viewBox="0 0 24 24"><path d="M12 3 5 6v5.500c0 4.300 2.900 7.700 7 9 4.100-1.300 7-4.700 7-9V6z"/><path d="m9 12 2.200 2.200L15.200 10"/></svg>';

const plugPageId = (pluginId, pageId) => `p:${pluginId}:${pageId}`;
const plugSettingsOf = (id) => ((S.settings.plugins ||= {})[id] ||= {});

/** What a plugin's script works with. */
function plugCtx(info) {
  const id = info.id;
  const key = (name) => `plugins.${id}.${name}`;
  return {
    id,
    get s() { return plugSettingsOf(id); },
    key,
    save: (rerender = false) => saveSettings(rerender),
    /** Save the settings and wait until Glint's backend has them (save() alone sends them a moment later). */
    saveNow: async () => { plugBeforeSave(); clearTimeout(saveTimer); S.status = await invoke("save_settings", { settings: S.settings }); renderChrome(); },
    /** Glint's own question, with a title: "yes", "no" (the other button), or null when it was closed without an answer. */
    confirm: (q) => plugConfirm(q),
    row,
    toggle: (name) => toggle(key(name)),
    select: (name, opts, num = false) => select(key(name), opts, num),
    number: (name, min, max, step = 1) => number(key(name), min, max, step),
    /** A text box bound to one of its settings. opts: { placeholder, password, width }. */
    text: (name, opts = {}) => `<input class="field" type="${opts.password ? "password" : "text"}" data-set="${key(name)}" value="${esc(plugSettingsOf(id)[name] ?? "")}" placeholder="${esc(opts.placeholder || "")}" spellcheck="false" autocomplete="off" style="width:${opts.width || 300}px">`,
    t, esc, invoke, flash, fail,
    render: () => render(),
    chrome: () => renderChrome(),
    go: (page) => goPage(page),
    get glint() { return { settings: S.settings, status: S.status, monitors: S.monitors, hardware: S.hardware, version: S.version }; },
    /** A web request to one of the hosts the plugin's plugin.json names ("hosts"): { method, url, headers: ["Name: value"], body } -> { status, body }. */
    http: (req) => invoke("plugin_http", { plugin: id, method: req.method || "GET", url: req.url, headers: req.headers || [], body: req.body ?? null }),
    /** Open a page on one of those hosts in the user's browser. */
    open: (url) => invoke("plugin_open", { plugin: id, url }),
    /** The address a local file is shown from (an <img>'s src). */
    fileSrc: (path) => fileSrc(path),
    /** The plugin's own copies of pictures the user gave it: keep(path) -> { path, name, size }, drop(path). */
    files: {
      keep: (path) => invoke("plugin_file_keep", { plugin: id, path }),
      drop: (path) => invoke("plugin_file_drop", { plugin: id, path }),
    },
    proc: {
      /** opts.tool: one of the plugin's downloads with a program (plugin.json "downloads"): that runs instead of ffmpeg.
       *  opts.program (0.1.56): another program of that download (its "run_also"). opts.out (0.1.56): a file name in the
       *  work folder that gets what the process prints; what it says (stderr) goes to "<out>.log" beside it. */
      start: (name, args, opts = {}) => invoke("plugin_proc_start", { plugin: id, name, args, audio: !!opts.audio, quiet: !!opts.quiet, tool: opts.tool || null, program: opts.program || null, out: opts.out || null }),
      stop: (name) => invoke("plugin_proc_stop", { plugin: id, name }),
      /** The stream an earlier Glint was cut off from: { began, seen, ago, closed, by_itself, session }, or null. */
      left: () => invoke("plugin_live_left", { plugin: id }),
      forget: () => invoke("plugin_live_forget", { plugin: id }),
      /** Restarts Glint, or the PC, in the middle of a stream that goes on afterwards. */
      restart: (pc) => invoke("plugin_live_restart", { pc: !!pc }),
      status: (name) => invoke("plugin_proc_status", { plugin: id, name }),
      /** Start a process that does one job and wait for its end: its last status ({ code, error, log }).
       *  opts.onTick(status) is called about twice a second while it runs (its last lines are in status.log). */
      async run(name, args, opts = {}) {
        await invoke("plugin_proc_start", { plugin: id, name, args, audio: false, quiet: true, tool: opts.tool || null, program: opts.program || null, out: opts.out || null });
        for (;;) {
          await new Promise((r) => setTimeout(r, 400));
          const st = await invoke("plugin_proc_status", { plugin: id, name });
          if (!st.running) return st;
          if (opts.onTick) plugSafe(id, "onTick", () => opts.onTick(st));
        }
      },
      /** A live stream: one ffmpeg makes the picture, Glint holds the connections. spec: { feed, stand_in, outs, source, audio }, see plugins/README.md. */
      live: (name, spec, opts = {}) => invoke("plugin_live_start", { plugin: id, name, spec, quiet: !!opts.quiet }),
      /** Change a running live stream: { audio } at once, { source } or { feed } with a new feeder. */
      update: (name, spec) => invoke("plugin_live_update", { plugin: id, name, spec }),
      /** A running live stream's meters alone (2.5): { part: peak 0..1 }, without the rest of its status. */
      levels: (name) => invoke("plugin_live_levels", { plugin: id, name }),
    },
    /** The plugin's downloads (plugin.json "downloads"): files it needs but does not carry, checked when they arrive. */
    dl: {
      state: () => invoke("plugin_dl_state", { plugin: id }),
      get: (dl) => invoke("plugin_dl_get", { plugin: id, id: dl }),
      cancel: (dl) => invoke("plugin_dl_cancel", { plugin: id, id: dl }),
      remove: (dl) => invoke("plugin_dl_remove", { plugin: id, id: dl }),
    },
    /** The scratch folder its processes write to ("{work}" in their arguments). */
    work: {
      read: (name) => invoke("plugin_work_read", { plugin: id, name }),
      clear: () => invoke("plugin_work_clear", { plugin: id }),
    },
    /** A save dialog for a text the plugin made (.srt, .vtt, .txt, .csv, .json): the path, or null when cancelled. */
    saveText: (name, text) => invoke("plugin_save_text", { plugin: id, name, text }),
    /** The open editor (plugEditorHandle), or null. */
    editor: () => PLUG.ed?.byId?.[id] || null,
    /** The windows a live stream can show: [{ hwnd, title, exe, minimized }]. */
    windows: () => invoke("plugin_windows"),
    /** Put text on the clipboard. */
    copy: (text) => copyText(text),
    /** What is playing on this PC (0.1.60, src-tauri/src/music.rs). now(have) -> { found, title, artist, album, app, exe, playing,
     *  source, art_key, art }: `art` is the cover as a data URL, left out when the caller already has the one called `have`.
     *  apps() -> [{ exe, name }]: the programs that play sound right now. */
    media: {
      now: (have) => invoke("media_now", { have: have || null }),
      apps: () => invoke("media_audio_apps"),
    },
    /** The live sound of one program ("spotify.exe") or of everything but Glint ("all") (0.1.60). onChunk gets Int16Array
     *  pieces of about 40 ms, 48 kHz stereo; nothing arrives while the source is silent. The sound only ever reaches this
     *  callback. Call keep() every few seconds: without it for 20 seconds the sound stops by itself. One source at a time. */
    audio: {
      start(source, onChunk) {
        const ch = new T.core.Channel();
        ch.onmessage = (data) => {
          const buf = data instanceof ArrayBuffer ? data : ArrayBuffer.isView(data) ? data.buffer : new Uint8Array(data || []).buffer;
          if (buf.byteLength >= 4) plugSafe(id, "audio", () => onChunk(new Int16Array(buf, 0, buf.byteLength >> 1)));
        };
        return invoke("plugin_audio_start", { plugin: id, source, onChunk: ch });
      },
      keep: () => invoke("plugin_audio_keep", { plugin: id }),
      stop: () => invoke("plugin_audio_stop", { plugin: id }),
    },
    /** The live preview that Glint draws below the page (src-tauri/src/stage). open(scene, onEvent) is refused where that does not work. */
    stage: {
      open(scene, onEvent) {
        const ch = new T.core.Channel();
        ch.onmessage = (say) => plugSafe(id, "stage", () => onEvent(say || {}));
        return invoke("stage_open", { scene, onEvent: ch });
      },
      scene: (scene) => invoke("stage_scene", { scene }),
      close: () => invoke("stage_close"),
    },
    /** While on, the X button hides the window instead of closing the page, so live connections in it carry on in the
     *  tray, and the plugin's onTick runs every second (0.1.60). Switch it off as soon as nothing needs the page. */
    keepOpen: (on) => invoke("plugin_keep_open", { plugin: id, on: !!on }),
    /** The window was opened out of sight for a keybind and has not been shown (2.3). */
    get woken() { return PLUG.woken && document.visibilityState === "hidden"; },
    /** WebRTC done by Glint, for a window that has none (Linux: WebKitGTK). null where the page has RTCPeerConnection.
     *  peer({ iceServers }) gives an object shaped like RTCPeerConnection as far as Party uses it (see PlugRtcPeer). */
    rtc: typeof RTCPeerConnection === "function" ? null : { peer: (cfg) => new PlugRtcPeer(cfg) },
    /** The library's clips (0.1.56): list() and get(id) give { id, title, path, width, height, duration, fps, game, folder, draft };
     *  open(id) opens one in the editor; export(id, opts) makes a new clip from one with the editor's export
     *  (`opts`: export_clip's options) and resolves to the new clip. It shows in the renders list while it runs. */
    clips: {
      list: () => (S.clips || []).map(plugClipInfo),
      get: (clipId) => { const k = (S.clips || []).find((x) => x.id === clipId); return k ? plugClipInfo(k) : null; },
      open: (clipId) => openClip(clipId),
      export: (clipId, opts) => plugExportClip(clipId, opts),
    },
  };
}

/* ---------- ctx.rtc: WebRTC made by Glint (src-tauri/src/rtc.rs) ----------
 * The Linux window is WebKitGTK, built without WebRTC. These stand in for RTCPeerConnection, its data channel and the
 * listener's <audio>, as far as Party uses them, so the same plugin code runs on both systems and a Linux PC meets a
 * Windows one in the same party. The sound never passes through the page: a host's comes from the plugin's sound tap
 * (ctx.audio) inside Glint, a listener's is played by Glint. Differences from the real thing:
 *   - createOffer / createAnswer return the description complete with its addresses (not trickled), and
 *     setLocalDescription is a no-op: the description is already set, as made.
 *   - addTrack ignores its track: it means "send the party's sound". replaceTrack(null) mutes it for this peer,
 *     replaceTrack(anything) unmutes.
 *   - The host's answer is made with the offer: setRemoteDescription(offer) waits for createAnswer. */
class PlugRtcPeer {
  constructor(cfg) {
    this.connectionState = "new";
    this.iceGatheringState = "new";
    this.localDescription = null;
    this.onconnectionstatechange = this.ondatachannel = this.ontrack = this.onicegatheringstatechange = null;
    this._ls = {};
    this._dc = null;
    this._offer = "";
    this._audio = false;
    this._closed = false;
    const ch = new T.core.Channel();
    ch.onmessage = (e) => this._event(e || {});
    const ice = Array.isArray(cfg?.iceServers) ? cfg.iceServers : [];
    this._id = invoke("rtc_open", { ice, onEvent: ch });
    this._id.catch(() => {});
  }
  addEventListener(name, f) { (this._ls[name] ||= new Set()).add(f); }
  removeEventListener(name, f) { this._ls[name]?.delete(f); }
  _fire(name, ev) {
    for (const f of [this[`on${name}`], ...(this._ls[name] || [])]) {
      if (typeof f === "function") try { f.call(this, ev); } catch (e) { console.error(e); }
    }
  }
  _event(e) {
    if (this._closed) return;
    if (e.t === "state") { this.connectionState = e.s; this._fire("connectionstatechange", {}); }
    else if (e.t === "dc") { this._dc ||= new PlugRtcChannel(this); this._fire("datachannel", { channel: this._dc }); }
    else if (e.t === "open") this._dc?._open();
    else if (e.t === "msg") this._dc?._msg(e.data);
    else if (e.t === "dcclose") this._dc?._closed();
    else if (e.t === "track") this._fire("track", { streams: [], track: { kind: "audio" }, player: new PlugRtcPlayer(this) });
    else if (e.t === "error") console.warn("Glint rtc:", e.e);
  }
  _call(cmd, args = {}) { return this._id.then((id) => invoke(cmd, { id, ...args })); }
  _local(type, sdp) {
    this.localDescription = { type, sdp };
    this.iceGatheringState = "complete";
    this._fire("icegatheringstatechange", {});
    return { type, sdp };
  }
  addTransceiver() { return {}; }
  createDataChannel() { this._dc ||= new PlugRtcChannel(this); return this._dc; }
  addTrack() {
    this._audio = true;
    return {
      getParameters: () => ({ encodings: [] }),
      setParameters: async () => {},
      replaceTrack: (track) => this._call("rtc_mute", { on: !track }),
    };
  }
  async createOffer() { return this._local("offer", await this._call("rtc_offer")); }
  async createAnswer() { return this._local("answer", await this._call("rtc_answer", { sdp: this._offer, audio: this._audio })); }
  async setLocalDescription() {}
  async setRemoteDescription(d) {
    if (d?.type === "offer") this._offer = String(d.sdp || "");
    else await this._call("rtc_remote", { sdp: String(d?.sdp || "") });
  }
  close() {
    if (this._closed) return;
    this._dc?._closed();
    this._closed = true;
    this.connectionState = "closed";
    this._call("rtc_close").catch(() => {});
  }
}

class PlugRtcChannel {
  constructor(pc) { this._pc = pc; this._q = Promise.resolve(); this.readyState = "connecting"; this.onopen = this.onmessage = this.onclose = null; }
  _open() { if (this.readyState !== "connecting") return; this.readyState = "open"; this.onopen?.({}); }
  _msg(data) { if (this.readyState === "open") this.onmessage?.({ data }); }
  _closed() { if (this.readyState === "closed") return; this.readyState = "closed"; setTimeout(() => this.onclose?.({}), 0); }
  send(text) {
    if (this.readyState !== "open") throw new Error("The data channel is not open");
    this._q = this._q.then(() => this._pc._call("rtc_send", { text: String(text) })).catch(() => {});
  }
  close() { this._closed(); }
}

class PlugRtcPlayer {
  constructor(pc) { this._pc = pc; this._v = 1; this._m = false; this.autoplay = true; this.srcObject = null; }
  get volume() { return this._v; }
  set volume(v) { this._v = Math.min(1, Math.max(0, Number(v) || 0)); this._push(); }
  get muted() { return this._m; }
  set muted(m) { this._m = !!m; this._push(); }
  _push() { this._pc._call("rtc_volume", { volume: this._v, muted: this._m }).catch(() => {}); }
  play() { return Promise.resolve(); }
  pause() { this.muted = true; }
}

const plugClipInfo = (k) => ({ id: k.id, title: k.title, path: k.path || "", width: k.width || 0, height: k.height || 0, duration: k.duration || 0, fps: k.fps || 0, game: k.game || "", folder: k.folder || "", draft: !!k.draft, cloud_only: !!k.cloud_only });

async function plugExportClip(id, opts) {
  if (!edClaimExport(id)) throw t("This clip is already being exported");
  const repaint = () => { if (S.open === id) S.player?.ed?.renderExport?.(); };
  repaint();
  try {
    try { await edListen(); } catch { }
    const meta = await invoke("export_clip", { id, opts });
    replaceClip(meta);
    return meta;
  } catch (e) {
    throw projExpAlreadyRuns(e) ? projExpMessage(e) : e;
  } finally { edReleaseExport(id); repaint(); }
}

function plugMenuItem(clips) {
  let html = "";
  for (const [id, p] of PLUG.defs) {
    if (!p.def.clipMenu) continue;
    const items = plugSafe(id, "clipMenu", () => p.def.clipMenu(clips.map(plugClipInfo), p.ctx) || [], []);
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || !it.id || !it.label) continue;
      html += `<button data-plugm="${esc(id)}" data-item="${esc(it.id)}" data-arg="${esc(clips.map((k) => k.id).join(","))}">${it.icon || ICON.plug}<span>${esc(it.label)}</span></button>`;
    }
  }
  return html;
}

function plugEnsureSettings() {
  if (!S.settings) return;
  S.settings.plugins ||= {};
  for (const [id, p] of PLUG.defs) S.settings.plugins[id] = { ...(p.def.defaults || {}), ...(S.settings.plugins[id] || {}) };
}

function plugLoad(info) {
  const ctx = plugCtx(info);
  let def = null;
  const api = { register: (d) => { def = d || {}; }, ctx, version: S.version || "", t: (text, vars) => t(text, vars, def?.lang?.[glintLang]), esc, invoke, keyText: comboText, hostDownloads: true };
  if (info.css) {
    const st = document.createElement("style");
    st.dataset.plugin = info.id;
    st.textContent = info.css;
    document.head.appendChild(st);
  }
  if (!info.js) return;
  try {
    new Function("Glint", info.js)(api);
  } catch (e) {
    console.error(`Glint plugin ${info.id} failed to load`, e);
    PLUG.failed[info.id] = String(e?.message ?? e);
    return;
  }
  if (!def) return;
  for (const [code, dict] of Object.entries(def.lang || {})) {
    const lang = window.GLINT_LANGS[code];
    if (lang) glintAddLanguage(code, lang.name, Object.fromEntries(Object.entries(dict).filter(([k]) => !(k in lang.dict))));
  }
  for (const pg of def.pages || []) ICON[plugPageId(info.id, pg.id)] = pg.icon || ICON.plug;
  PLUG.defs.set(info.id, { info, def, ctx });
}

const plugAtWork = (info) => Promise.race([invoke("plugin_loading", { id: info?.id || null, version: info?.version || "" }), new Promise((r) => setTimeout(r, 1500))]).catch((e) => console.warn("Glint: plugin_loading failed", e));

async function plugLoadAll(list) {
  for (const info of list) {
    if (info.stuck_at) { PLUG.stuck.set(info.id, info); continue; }
    if (info.js) await plugAtWork(info);
    plugLoad(info);
  }
  await plugAtWork();
  plugEnsureSettings();
}

const plugStuckTitle = (info) => t("{name} was left out", { name: t(info.name) });
const plugStuckText = (info) => [
  t("Glint's window froze the last time {name} {version} loaded.", { name: t(info.name), version: info.version }),
  info.builtin ? t("Clips are still saved, but the Record page, the Record button and recording keybinds stop working. The next version of Glint turns it on again.") : t("A newer version of it loads by itself."),
].join(" ");
const plugStuckNow = () => [...PLUG.stuck.values()].filter((x) => x.builtin || !PLUG.state || (plugInstalled(x.id)?.enabled && plugInstalled(x.id).version === x.version));

const PLUG_STUCK_KEY = "glint.pluginStuckTold";
async function plugTellStuck() {
  if (document.hidden) return;
  if (!$("#confirm").hidden) { setTimeout(plugTellStuck, 2000); return; }
  let told = [];
  try { told = (localStorage.getItem(PLUG_STUCK_KEY) || "").split(" "); } catch {}
  const key = (x) => `${x.id}@${x.stuck_at}`;
  const info = plugStuckNow().find((x) => !told.includes(key(x)));
  if (!info) return;
  const answer = await plugConfirm({ title: plugStuckTitle(info), text: plugStuckText(info), ok: t("OK"), cancel: t("Try again") });
  try { localStorage.setItem(PLUG_STUCK_KEY, [...told, key(info)].filter(Boolean).slice(-20).join(" ")); } catch {}
  if (answer === "no") await plugTryAgain(info.id).catch(fail);
  plugTellStuck();
}

async function plugTryAgain(id) {
  await saveNow();
  const info = await invoke("plugin_try_again", { id });
  PLUG.stuck.delete(id);
  await plugLoadAll([info]);
  const p = PLUG.defs.get(id);
  if (p?.def.start) plugSafe(id, "start", () => p.def.start(p.ctx));
  render();
}

function plugSafe(id, what, fn, fallback = "") {
  try { return fn(); } catch (e) { console.error(`Glint plugin ${id}: ${what} failed`, e); return fallback; }
}


const LIVE_PAGES = ["p:recording:record", "p:stream:stream", "p:keystrokes:keystrokes", "p:party:party"];
const plugNavItem = (navItem, id, p, pg) => navItem(plugPageId(id, pg.id), esc(t(pg.title)), plugPageId(id, pg.id), pg.badge ? plugSafe(id, "badge", () => esc(pg.badge(p.ctx) || "")) : 0);

function plugNavLive(navItem) {
  const items = [];
  for (const [id, p] of PLUG.defs) for (const pg of p.def.pages || []) if (LIVE_PAGES.includes(plugPageId(id, pg.id))) items.push([plugPageId(id, pg.id), plugNavItem(navItem, id, p, pg)]);
  return items.sort(([a], [b]) => LIVE_PAGES.indexOf(a) - LIVE_PAGES.indexOf(b)).map(([, html]) => html).join("");
}

function plugNavBuiltin(navItem) {
  let html = "";
  for (const [id, p] of PLUG.defs) {
    if (!p.info.builtin) continue;
    for (const pg of p.def.pages || []) if (!LIVE_PAGES.includes(plugPageId(id, pg.id))) html += plugNavItem(navItem, id, p, pg);
  }
  return html;
}

function plugNavHtml(navItem) {
  let html = "";
  for (const [id, p] of PLUG.defs) {
    if (p.info.builtin) continue;
    for (const pg of p.def.pages || []) if (!LIVE_PAGES.includes(plugPageId(id, pg.id))) html += plugNavItem(navItem, id, p, pg);
  }
  const updates = plugUpdates().length;
  return html + navItem("plugins", t("Plugins"), "plug", updates || 0);
}

function plugTopbarRender() {
  const el = $("#plugin-slot");
  if (!el) return;
  const seen = new Set();
  for (const [id, p] of PLUG.defs) {
    const part = p.def.topbar ? plugSafe(id, "topbar", () => p.def.topbar(p.ctx) || "") : "";
    if (!part) continue;
    seen.add(id);
    let w = [...el.children].find((x) => x.dataset.plugin === id);
    if (!w) { w = document.createElement("span"); w.className = "plug-top"; w.dataset.plugin = id; el.appendChild(w); }
    if (w._html !== part) { w._html = part; w.innerHTML = part; }
  }
  for (const w of [...el.children]) if (!seen.has(w.dataset.plugin)) w.remove();
}

function plugConfirm({ title = "", text = "", ok, cancel } = {}) {
  return new Promise((resolve) => {
    const el = $("#confirm");
    el.innerHTML = `<div class="confirm-box plug-confirm">${title ? `<h3>${esc(title)}</h3>` : ""}<p>${esc(text)}</p><div class="confirm-row"><button class="btn" data-c="no">${esc(cancel || t("Cancel"))}</button><button class="btn primary" data-c="yes">${esc(ok || t("OK"))}</button></div></div>`;
    el.hidden = false;
    const done = (answer) => { el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(answer); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done("yes"); else if (e.code === "Escape") done(null); };
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c); else if (e.target === el) done(null); };
  });
}

function plugDrop(ev, payload) {
  const host = $("#view .plug-page");
  const p = host && PLUG.defs.get(host.dataset.plugin);
  if (!p?.def.onDrop) return;
  host.classList.toggle("plug-dropping", ev.endsWith("drag-enter"));
  if (!ev.endsWith("drag-drop") || !payload.paths?.length) return;
  const k = window.devicePixelRatio || 1, at = payload.position || { x: 0, y: 0 };
  plugSafe(host.dataset.plugin, "onDrop", () => p.def.onDrop(payload.paths, { x: at.x / k, y: at.y / k }, p.ctx));
}

function plugRenderPage(page) {
  if (page === "plugins") { renderPluginsPage(); return true; }
  const m = /^p:([^:]+):(.+)$/.exec(page || "");
  const p = m && PLUG.defs.get(m[1]);
  const pg = p && (p.def.pages || []).find((x) => x.id === m[2]);
  if (!pg) return false;
  $("#view").innerHTML = `<div class="plug-page" data-plugin="${esc(m[1])}">${plugSafe(m[1], "render", () => pg.render(p.ctx), `<div class="note bad">${esc(t("This plugin's page could not be drawn."))}</div>`)}</div>`;
  if (pg.after) plugSafe(m[1], "after", () => pg.after(p.ctx, $("#view .plug-page")));
  return true;
}

const plugSetPage = (sec) => (SET_SECTIONS[sec.cat] ? sec.cat : "plugins");
function plugSettingsHtml(page) {
  let html = "";
  for (const [id, p] of PLUG.defs) {
    for (const sec of (p.def.settings || []).filter((x) => plugSetPage(x) === page)) {
      html += `<div class="section" data-plugin="${esc(id)}"><h2>${esc(t(sec.title))}</h2>${plugSafe(id, "settings", () => sec.render(p.ctx))}</div>`;
    }
  }
  return html;
}
const plugHasPage = (page) => [...PLUG.defs.values()].some((p) => (p.def.settings || []).some((s) => plugSetPage(s) === page));
const plugSetCats = () => (plugHasPage("plugins") ? [["plugins", t("Plugins")]] : []);

const plugKbActions = () => [...PLUG.defs.values()].flatMap((p) => (p.info.actions || []).filter((a) => !a.unlisted).map((a) => [`plugin:${p.info.id}:${a.id}`, t(a.label || a.id)]));
function plugKbMissing(action) {
  if (!String(action).startsWith("plugin:") || plugKbActions().some(([v]) => v === action)) return null;
  const id = action.split(":")[1] || "";
  const name = (PLUG.state?.installed || []).find((x) => x.id === id)?.name || id;
  return [action, t("{name} (plugin is off or not installed)", { name })];
}

function plugBeforeSave() {
  for (const [id, p] of PLUG.defs) if (p.def.onSave) plugSafe(id, "onSave", () => p.def.onSave(p.ctx));
}

/**
 * What a plugin's `editor` works with: the editor that is open on clip `c` (player `P`, ui/editor.js).
 *   clip                    { id, title, path, width, height, duration, virtual }
 *   model                   the edit model (ui/editmodel.js), to read. Change it only inside change().
 *   editing                 the editor's tools are showing
 *   time(), seek(sec)       the playhead, in timeline seconds
 *   change(fn)              one undo step: fn(model) changes the model; the timeline and the picture follow. False if nothing changed.
 *   redraw()                draw the plugin's section again
 *   footage()               what the main row shows, in timeline order: [{ at, len, speed, path, from, tracks, missing }]:
 *                           `len` timeline seconds from `at` show the file `path` from its second `from`, at `speed`;
 *                           tracks: that file's audio streams [{ index, title }]. Gaps are left out.
 *   removedAt(sec)          true when timeline second `sec` is cut out of the result
 *   outRange(from, to)      a timeline range in seconds of the finished clip ({ from, to }), or null when none of it is kept
 *   picture()               { width, height } of the result's picture
 *   textWidth(text, size)   a line's width as a fraction of the picture's width (`size`: its height as a fraction of the picture's)
 *                           A third argument { width, height } measures on a picture of that size instead (0.1.56).
 *   texts(tag)              the text items on the picture that carry `tag`, in time order
 *   export(extra)           the editor's Export (0.1.56); extra: { fps_cap, max_kbps, label } for the result
 *   exporting               true while this clip is being exported
 *   select(id)              select an item on the picture (null: none)
 * A text item: { id, kind: "text", from, to, x, y, text, color, size, outline, align: "center" (x is its middle), tag }.
 */
function plugEditorHandle(root, c, P, redraw) {
  const pic = () => {
    const cs = P.cv?.size?.(), v = root.querySelector(".player video");
    return cs ? { width: cs.width, height: cs.height } : { width: (c.virtual ? c.width : v?.videoWidth) || c.width || 1920, height: (c.virtual ? c.height : v?.videoHeight) || c.height || 1080 };
  };
  return {
    clip: { id: c.id, title: c.title, path: c.path || "", width: c.width, height: c.height, duration: c.duration, virtual: !!c.virtual },
    get model() { return P.model; },
    get editing() { return !!P.editing; },
    time: () => P.time(),
    seek: (sec) => P.seek(sec, false, true),
    change: (fn) => P.edit("overlay", fn),
    redraw,
    footage() {
      const m = P.model;
      if (!m) return [];
      const VS = P.sources?.();
      const own = (m.tracksAll && m.tracksAll.length ? m.tracksAll : m.audio.filter((r) => r.kind === "track")).map((x) => ({ index: x.index, title: x.title || "" }));
      return emSrcSpans(m, 0, m.duration).filter((sp) => !sp.gap).map((sp) => {
        const speed = sp.speed || 1;
        if (!VS) return { at: sp.tl, len: sp.len, speed, path: c.path || "", from: sp.src, tracks: own, missing: !c.path };
        const k = emSourceAt(VS, sp.src + 1e-4), src = VS[k] || {};
        return { at: sp.tl, len: sp.len, speed, path: src.path || "", from: Math.max(0, sp.src - (src.start || 0)), tracks: (src.tracksAll || src.tracks || []).map((x) => ({ index: x.index, title: x.title || "" })), missing: !!src.missing || !src.path };
      });
    },
    removedAt(sec) { const m = P.model; return !!m && !!m.removed[emSegmentAt(m, sec)]; },
    outRange(from, to) { const m = P.model; return m ? emOutRange(m, from, to) : null; },
    picture: pic,
    textWidth(text, size, on) { const { width, height } = on && on.width > 0 && on.height > 0 ? on : pic(); return ovMeasure(String(text), size * height) / width; },
    texts(tag) { return (P.model?.overlays || []).filter((o) => o.kind === "text" && o.tag === tag).sort((a, b) => a.from - b.from); },
    select: (id) => P.ov?.select?.(id),
    /** The editor's Export, with a preset's own extras (0.1.56): { fps_cap, max_kbps, label }. */
    export: (extra) => edExport(false, extra),
    /** True while this clip or project is being exported. */
    get exporting() { return !!S.exports?.[c.id]; },
  };
}

function plugEditorMount(root, c, P) {
  const pane = root.querySelector(".v-edit"), before = pane?.querySelector(".e-export");
  const list = [...PLUG.defs].filter(([, p]) => p.def.editor);
  if (!pane || !list.length) return null;
  const mine = { dead: false };
  const parts = list.map(([id, p]) => {
    const sec = document.createElement("section");
    sec.className = "e-sec e-plug";
    sec.dataset.plugin = id;
    const tab = ["color", "overlays"].includes(p.def.editor.tab) ? p.def.editor.tab : "clip";
    sec.dataset.tab = tab;
    pane.insertBefore(sec, (tab === "overlays" && pane.querySelector(":scope > .e-ov")) || before);
    const draw = () => {
      if (mine.dead) return;
      if (sec.contains(document.activeElement) && document.activeElement.matches("input[type=text], textarea")) { sec._late = true; return; }
      sec._late = false;
      const top = sec.querySelector("[data-keep-scroll]")?.scrollTop || 0;
      sec.innerHTML = `<div class="e-title">${esc(t(p.def.editor.title || p.info.name))}</div>` + plugSafe(id, "editor", () => p.def.editor.render(ed, p.ctx) || "", "");
      const sc = sec.querySelector("[data-keep-scroll]");
      if (sc) sc.scrollTop = top;
    };
    const ed = plugEditorHandle(root, c, P, draw);
    sec.addEventListener("focusout", () => setTimeout(() => { if (sec._late) draw(); }, 0));
    return { id, p, sec, ed, draw };
  });
  mine.byId = Object.fromEntries(parts.map((x) => [x.id, x.ed]));
  PLUG.ed = mine;
  for (const x of parts) { x.draw(); if (x.p.def.editor.onOpen) plugSafe(x.id, "editor.onOpen", () => x.p.def.editor.onOpen(x.ed, x.p.ctx)); }
  return {
    sync(what) { for (const x of parts) { if (x.p.def.editor.onSync) plugSafe(x.id, "editor.onSync", () => x.p.def.editor.onSync(x.ed, what, x.p.ctx)); x.draw(); } },
    destroy() {
      for (const x of parts) { if (x.p.def.editor.onClose) plugSafe(x.id, "editor.onClose", () => x.p.def.editor.onClose(x.ed, x.p.ctx)); x.sec.remove(); }
      mine.dead = true;
      if (PLUG.ed === mine) PLUG.ed = null;
    },
  };
}

function plugBusyReport() {
  const ids = [];
  for (const [id, p] of PLUG.defs) if (p.def.busy && plugSafe(id, "busy", () => p.def.busy(p.ctx), false)) ids.push(id);
  const key = ids.sort().join(",");
  if (key === PLUG.busyNow) return;
  PLUG.busyNow = key;
  invoke("plugin_busy_set", { ids }).catch(() => { PLUG.busyNow = ""; });
}

const plugInstalled = (id) => (PLUG.state?.installed || []).find((x) => x.id === id) || null;
const plugVer = (v) => String(v || "").split(".").map((n) => parseInt(n, 10) || 0);
const plugNewer = (a, b) => { const x = plugVer(a), y = plugVer(b); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const plugUpdates = () => (PLUG.market?.plugins || []).filter((m) => { const i = plugInstalled(m.id); return i && i.official && plugNewer(m.version, i.version); });

async function plugRefresh(market = false) {
  try { PLUG.state = await invoke("plugins_state"); } catch (e) { console.warn("Glint: plugins_state failed", e); }
  if (market && !PLUG.marketBusy) {
    PLUG.marketBusy = true;
    if (S.page === "plugins") render();
    try { PLUG.market = await invoke("plugins_market"); } catch (e) { PLUG.market = { plugins: PLUG.market?.plugins || [], error: String(e?.message ?? e), cached: true }; }
    PLUG.marketBusy = false;
  }
  if (S.page === "plugins") render(); else renderChrome();
}

function plugCard(m, inst) {
  const id = m ? m.id : inst.id;
  const src = m || inst;
  const official = !!m || !!inst?.official;
  const pct = PLUG.busy[id];
  const update = m && inst && inst.official && plugNewer(m.version, inst.version);
  const problem = inst?.problem || (!m?.too_new ? "" : verName(m.min_glint) === m.min_glint ? t("Needs a newer Glint") : t("Needs Glint {version} or newer", { version: verName(m.min_glint) }));
  const icon = m?.icon ? `<svg viewBox="0 0 24 24"><path d="${esc(m.icon)}"/></svg>` : ICON[Object.keys(ICON).find((k) => k.startsWith(`p:${id}:`))] || ICON.plug;
  const by = official
    ? `<span class="plug-by official" title="${esc(t("Published by Glint's developers"))}">${ICON.shield}${esc(src.author || t("Glint developers"))} · ${t("Official")}</span>`
    : `<span class="plug-by" title="${esc(t("This plugin was put in the plugins folder by hand. Glint has not checked it."))}">${esc(src.author || t("Unknown author"))} · ${t("Not from the marketplace")}</span>`;
  let actions;
  if (pct !== undefined) actions = `<div class="plug-bar"><i style="width:${Math.round(pct)}%"></i></div><span class="small muted">${t("Installing…")}</span>`;
  else if (m?.locked && PLUG.code === id) actions = `<input class="field plug-code" type="text" maxlength="80" spellcheck="false" autocomplete="off" data-pm-code="${esc(id)}" placeholder="${esc(t("Code"))}" aria-label="${esc(t("The code for {name}", { name: src.name }))}"><button class="btn primary" data-pm="install-code" data-id="${esc(id)}">${t("Install")}</button><button class="btn" data-pm="code-close">${t("Cancel")}</button>`;
  else if (!inst && m.locked) actions = `<button class="btn primary" data-pm="code-open" data-id="${esc(id)}"${m.too_new ? " disabled" : ""}>${ICON.lock}${t("Enter code")}</button>`;
  else if (!inst) actions = `<button class="btn primary" data-pm="install" data-id="${esc(id)}"${m.too_new ? " disabled" : ""}>${ICON.plus}${t("Install")}</button>`;
  else {
    actions = `${update ? `<button class="btn primary sm" data-pm="install" data-id="${esc(id)}">${t("Update to {version}", { version: esc(m.version) })}</button>` : ""}
      <button class="btn sm danger" data-pm="remove" data-id="${esc(id)}">${ICON.trash}${t("Remove")}</button>
      <label class="switch" title="${esc(inst.enabled ? t("On") : t("Off"))}"><input type="checkbox" data-pm-toggle="${esc(id)}" ${inst.enabled ? "checked" : ""} aria-label="${esc(t("Switch {name} on or off", { name: src.name }))}"><i></i></label>`;
  }
  return `<article class="plug-card${inst && !inst.enabled ? " off" : ""}">
    <div class="plug-icon">${icon}</div>
    <div class="plug-main">
      <h3>${esc(t(src.name))}${m?.tag ? `<span class="plug-tag">${esc(t(m.tag))}</span>` : ""}${m?.locked && !inst ? `<span class="plug-tag lock" title="${esc(t("Anyone can see this plugin. It installs only with a code from its maker."))}">${ICON.lock}${t("Needs a code")}</span>` : ""}${inst ? `<span class="plug-tag on">${inst.enabled ? t("Installed") : t("Installed, off")}</span>` : ""}</h3>
      ${by}
      <p>${esc(t(src.description || ""))}</p>
      ${problem ? `<p class="plug-problem">${ICON.warn}${esc(problem)}</p>` : ""}
      ${PLUG.failed[id] ? `<p class="plug-problem">${ICON.warn}${esc(t("Its script did not load: {error}", { error: PLUG.failed[id] }))}</p>` : ""}
      <div class="plug-meta">${t("Version {version}", { version: esc(inst ? inst.version : m.version) })}${m?.size ? ` · ${fmtSize(m.size)}` : ""}</div>
    </div>
    <div class="plug-actions">${actions}</div>
  </article>`;
}

function renderPluginsPage() {
  if (!PLUG.market && !PLUG.marketBusy) plugRefresh(true);
  const market = PLUG.market?.plugins || [];
  const installed = PLUG.state?.installed || [];
  const byHand = installed.filter((i) => !market.some((m) => m.id === i.id));
  const head = pageHead(t("Plugins")).replace(/<\/div>$/, () => `<div class="head-actions"><button class="btn" data-pm="refresh"${PLUG.marketBusy ? " disabled" : ""}>${ICON.refresh}${t("Refresh")}</button></div></div>`);
  $("#view").innerHTML = head + `
    ${PLUG.state?.restart ? `<div class="note plug-restart"><span><b>${t("Restart Glint to finish.")}</b> ${t("Plugins you installed, removed or switched take effect when Glint starts again.")}</span><button class="btn primary sm" data-pm="restart">${ICON.refresh}${t("Restart Glint")}</button></div>` : ""}
    ${plugStuckNow().map((x) => `<div class="note bad plug-stuck" data-stuck="${esc(x.id)}"><span><b>${esc(plugStuckTitle(x))}.</b> ${esc(plugStuckText(x))}</span><button class="btn sm" data-pm="try-again" data-id="${esc(x.id)}">${t("Try again")}</button></div>`).join("")}
    ${PLUG.market?.error ? `<div class="note bad"><b>${t("The marketplace could not be reached.")}</b> ${esc(t(PLUG.market.error))}${market.length ? " " + t("Showing the list as it was last time.") : ""}</div>` : ""}
    ${row(t("Update plugins automatically"), t("Updates marketplace plugins when they are not in use"), toggle("plugins_auto"))}
    <div class="plug-label">${t("Marketplace")}</div>
    ${market.length ? `<div class="plug-grid">${market.map((m) => plugCard(m, plugInstalled(m.id))).join("")}</div>`
      : `<div class="plug-empty">${PLUG.marketBusy || !PLUG.market ? t("Loading the marketplace…") : PLUG.market.error ? t("Check the internet connection, then press Refresh.") : t("No plugins are published yet.")}</div>`}
    ${byHand.length ? `<div class="plug-label">${t("Installed by hand")}</div><div class="plug-grid">${byHand.map((i) => plugCard(null, i)).join("")}</div>` : ""}
    <p class="plug-foot">${t("Plugins come from Glint's page on GitHub, or from Glint's server when they need a code. Nothing about you or this PC is sent.")}</p>`;
}

function plugCodeOpen(id) {
  PLUG.code = id;
  render();
  document.querySelector(`[data-pm-code="${CSS.escape(id)}"]`)?.focus();
}

async function plugInstall(id, code = "") {
  if (PLUG.busy[id] !== undefined) return;
  const m = (PLUG.market?.plugins || []).find((x) => x.id === id);
  if (m?.locked && PLUG.code === id && !code.trim()) return document.querySelector(`[data-pm-code="${CSS.escape(id)}"]`)?.focus();
  PLUG.busy[id] = 1;
  PLUG.code = "";
  render();
  let again = false;
  try {
    PLUG.state = await invoke("plugin_install", { id, code: code.trim() || null });
    sfx("success");
    flash(t("{name} is installed. Restart Glint to start using it.", { name: m?.name || id }));
  } catch (e) {
    fail(e);
    again = !!m?.locked && /^(That code is not right|This plugin needs a code)/.test(String(e?.message ?? e));
  }
  delete PLUG.busy[id];
  await plugRefresh();
  if (again && S.page === "plugins") plugCodeOpen(id);
}

document.addEventListener("keydown", (e) => {
  const box = e.target.closest?.("[data-pm-code]");
  if (!box) return;
  if (e.key === "Enter") plugInstall(box.dataset.pmCode, box.value);
  if (e.key === "Escape") { PLUG.code = ""; render(); }
});

document.addEventListener("click", async (e) => {
  const pm = e.target.closest("[data-pm]");
  if (pm) {
    const id = pm.dataset.id || "";
    try {
      switch (pm.dataset.pm) {
        case "refresh": return await plugRefresh(true);
        case "install": return await plugInstall(id);
        case "code-open": return plugCodeOpen(id);
        case "code-close": PLUG.code = ""; return render();
        case "install-code": return await plugInstall(id, document.querySelector(`[data-pm-code="${CSS.escape(id)}"]`)?.value || "");
        case "try-again": return await plugTryAgain(id);
        case "remove": {
          const name = plugInstalled(id)?.name || id;
          if (!(await ask(t("Remove {name}? Its settings are kept in case you install it again.", { name }), t("Remove")))) return;
          PLUG.state = await invoke("plugin_uninstall", { id });
          return render();
        }
        case "restart":
          try { localStorage.setItem("glint.pageAfterRestart", "plugins"); } catch {}
          await saveNow();
          if (!(await restartWith("plugins_restart"))) localStorage.removeItem("glint.pageAfterRestart");
          return;
      }
    } catch (err) { fail(err); }
    return;
  }
  const pmi = e.target.closest("[data-plugm]");
  if (pmi) {
    const p = PLUG.defs.get(pmi.dataset.plugm);
    const ids = (pmi.dataset.arg || "").split(",").filter(Boolean);
    const clips = (S.clips || []).filter((k) => ids.includes(k.id)).map(plugClipInfo);
    closeMenu();
    if (p?.def.onClipMenu && clips.length) plugSafe(p.info.id, "onClipMenu", () => p.def.onClipMenu(pmi.dataset.item, clips, p.ctx));
    return;
  }
  const act = e.target.closest("[data-pact]");
  const host = act?.closest("[data-plugin]");
  const p = host && PLUG.defs.get(host.dataset.plugin);
  if (p?.def.onAct) plugSafe(p.info.id, "onAct", () => p.def.onAct(act.dataset.pact, act, p.ctx));
});

document.addEventListener("change", async (e) => {
  if (e.target.dataset?.set === "plugins_auto" && e.target.checked) {
    try { PLUG.state = await invoke("plugins_auto_now"); await plugRefresh(true); } catch (err) { console.warn("Glint: plugins_auto_now failed", err); }
    return;
  }
  const id = e.target.dataset?.pmToggle;
  if (!id) return;
  try { PLUG.state = await invoke("plugin_set_enabled", { id, on: e.target.checked }); } catch (err) { fail(err); }
  render();
});

(async function plugBoot() {
  await pageWanted;
  let list = [];
  try { list = (await invoke("plugins_boot")) || []; } catch (e) { console.warn("Glint: plugins_boot failed", e); }
  for (let i = 0; i < 400 && !S.settings; i++) await new Promise((r) => setTimeout(r, 25));
  await plugLoadAll(list);
  PLUG.ready = true;
  T.event.listen("plugin-progress", ({ payload: p }) => {
    if (!p || PLUG.busy[p.id] === undefined) return;
    PLUG.busy[p.id] = p.pct;
    if (S.page === "plugins") renderAfterTyping();
  });
  const runAction = (a) => {
    const p = a && PLUG.defs.get(a.plugin);
    const fn = p?.def.actions?.[a.action];
    if (fn) plugSafe(a.plugin, "action", () => fn(p.ctx, { up: !!a.up, at: a.at }));
  };
  T.event.listen("plugin-action", ({ payload: a }) => runAction(a));
  invoke("plugin_take_actions").then((list) => {
    if (Array.isArray(list) && list.length) PLUG.woken = document.visibilityState === "hidden";
    for (const a of list || []) runAction(a);
  }).catch(() => {});
  for (const ev of ["tauri://drag-enter", "tauri://drag-leave", "tauri://drag-drop"]) T.event.listen(ev, ({ payload }) => plugDrop(ev, payload || {}));
  T.event.listen("plugin-updated", ({ payload: u }) => {
    if (!u) return;
    flash(t("{name} updated to {version}. It loads the next time Glint's window opens.", { name: u.name || u.id, version: u.version }));
    plugRefresh(true);
  });
  T.event.listen("plugin-retired", () => plugRefresh(true));
  plugBusyReport();
  setInterval(plugBusyReport, 3000);
  T.event.listen("plugin-download", ({ payload: d }) => {
    const p = d && PLUG.defs.get(d.plugin);
    if (p?.def.onDownload) plugSafe(d.plugin, "onDownload", () => p.def.onDownload(d, p.ctx));
  });
  T.event.listen("plugin-audio", ({ payload: st }) => {
    const p = st && PLUG.defs.get(st.plugin);
    if (p?.def.onAudio) plugSafe(st.plugin, "onAudio", () => p.def.onAudio(st, p.ctx));
  });
  T.event.listen("plugin-tick", () => {
    for (const [id, p] of PLUG.defs) if (p.def.onTick) plugSafe(id, "onTick", () => p.def.onTick(p.ctx));
  });
  T.event.listen("plugin-proc", ({ payload: st }) => {
    const p = st && PLUG.defs.get(st.plugin);
    if (p?.def.onProc) plugSafe(st.plugin, "onProc", () => p.def.onProc(st, p.ctx));
  });
  for (const [id, p] of PLUG.defs) if (p.def.start) plugSafe(id, "start", () => p.def.start(p.ctx));
  let after = "";
  try { after = localStorage.getItem("glint.pageAfterRestart") || ""; localStorage.removeItem("glint.pageAfterRestart"); } catch {}
  await plugRefresh();
  if (after) goPage(after); else render();
  plugTellStuck();
  document.addEventListener("visibilitychange", plugTellStuck);
})();
