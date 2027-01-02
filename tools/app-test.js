"use strict";
// Starts the real Glint window with a small made-up library and uses it as a player would, over the DevTools
// protocol. Run by app-test.ps1, which keeps the PC's own Glint out of it. See docs/dev.md, "The app test".
const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const { spawn, spawnSync, execFileSync } = require("child_process");

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : ""; };
const EXE = path.resolve(arg("exe")), WORK = path.resolve(arg("work")), ID = arg("id"), FF = path.resolve(arg("ff"));
const ONLY = arg("only") ? arg("only").split(",").map(Number) : null;
const PS1 = path.join(__dirname, "app-test.ps1");
const DATA = path.join(WORK, "data"), CLIPS = path.join(WORK, "My clips ü"), LOG = path.join(DATA, "glint.log");
const PIDS = path.join(WORK, "pids.txt");
const ffmpeg = path.join(FF, "ffmpeg.exe"), ffprobe = path.join(FF, "ffprobe.exe");
const LAST_START = Date.now() + 11 * 60e3;
const QUIET = 0.003;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const began = Date.now();
let failed = 0, passed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== "" ? ` (${detail})` : ""}`);
  return !!ok;
}
const note = (text) => console.log(`     ${text}`);

async function until(what, ms, get) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { const v = await get(); if (v) return v; last = undefined; } catch (e) { last = e; }
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}${last ? `: ${last.message}` : ""}`);
    await sleep(100);
  }
}

class Page {
  constructor(name) { this.name = name; this.next = 1; this.waiting = new Map(); this.closed = false; }
  async open(url) {
    this.ws = new WebSocket(url);
    await new Promise((ok, no) => { this.ws.onopen = ok; this.ws.onerror = () => no(new Error("the page's debugger did not answer")); });
    this.ws.onmessage = (e) => this.got(JSON.parse(e.data));
    this.ws.onclose = () => { this.closed = true; for (const w of this.waiting.values()) w.no(new Error("the window closed")); this.waiting.clear(); };
    await Promise.all(["Runtime.enable", "Log.enable", "Page.enable"].map((m) => this.send(m)));
    return this;
  }
  got(m) {
    if (m.id) {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (w) (m.error ? w.no(new Error(m.error.message)) : w.ok(m.result));
      return;
    }
    const p = m.params;
    if (m.method === "Runtime.exceptionThrown") problems.push(`${this.name}: exception: ${p.exceptionDetails.exception?.description || p.exceptionDetails.text}`);
    if (m.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(p.type)) problems.push(`${this.name}: console.error: ${p.args.map((a) => a.description ?? a.value ?? a.type).join(" ")}`);
    if (m.method === "Log.entryAdded" && p.entry.level === "error") problems.push(`${this.name}: ${p.entry.source}: ${p.entry.text} ${p.entry.url || ""}`);
    if (m.method === "Runtime.consoleAPICalled" && p.type === "warning") warnings.push(`${this.name}: ${p.args.map((a) => a.description ?? a.value ?? a.type).join(" ")}`);
  }
  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("the window closed"));
    const id = this.next++;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.waiting.delete(id); no(new Error(`${method} took over 60 s`)); }, 60e3);
      this.waiting.set(id, { ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async run(code) {
    const r = await this.send("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  call(fn, ...args) { return this.run(`(${fn})(...${JSON.stringify(args)})`); }
  until(what, ms, code) { return until(what, ms, () => this.run(code)); }
  async click(selector) {
    const at = await until(`${selector} to be there`, 5000, () => this.call((sel) => {
      const all = [...document.querySelectorAll(sel)];
      let under = "nothing";
      for (const el of all) {
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y);
        if (r.width && top && (el.contains(top) || top.contains(el))) return { x, y };
        if (r.width) under = top ? `${top.tagName}.${top.className} at ${Math.round(x)},${Math.round(y)}` : `the window's edge at ${Math.round(x)},${Math.round(y)}`;
      }
      if (all.length) throw new Error(`it is under ${under}`);
      return null;
    }, selector));
    const mouse = (type, more) => this.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...more });
    await mouse("mouseMoved");
    await mouse("mousePressed", { button: "left", buttons: 1, clickCount: 1 });
    mouse("mouseReleased", { button: "left", clickCount: 1 }).catch(() => {});
    await sleep(80);
  }
  async key(code, key = code, vk = 0) {
    const text = key.length === 1 ? { text: key } : {};
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", code, key, windowsVirtualKeyCode: vk, ...text });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", code, key, windowsVirtualKeyCode: vk });
    await sleep(80);
  }
  async photo(label) {
    for (const quality of [50, 30, 15]) {
      const { data } = await this.send("Page.captureScreenshot", { format: "jpeg", quality });
      if (data.length > 200e3 && quality > 15) continue;
      for (let i = 0; i < data.length; i += 8000) console.log(`JPEG ${label} ${data.slice(i, i + 8000)}`);
      return;
    }
  }
}

const problems = [], warnings = [];
let killed = 0;
let app = null, page = null, everPort = 0;

const debugPort = () => {
  for (const base of [process.env.LOCALAPPDATA, path.join(WORK, "home", "AppData", "Local")]) {
    try { return +fs.readFileSync(path.join(base, ID, "EBWebView", "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { }
  }
  return 0;
};
async function pages() {
  const port = debugPort();
  if (!port) return [];
  everPort = port;
  try { return (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).filter((t) => t.type === "page"); } catch { return []; }
}
const isMain = (t) => /^http:\/\/tauri\.localhost\/(index\.html)?([?#]|$)/.test(t.url);
const isLibrary = (t) => /^http:\/\/tauri\.localhost\/libwin\.html/.test(t.url);
const open = async (which) => (await pages()).find(which);
async function attach(name, which, ms = 40e3) {
  const t = await until(`${name} to open`, ms, () => open(which));
  return new Page(name).open(t.webSocketDebuggerUrl);
}

function start(...args) {
  const home = path.join(WORK, "home"), temp = path.join(WORK, "temp");
  for (const d of [path.join(home, "AppData", "Local"), path.join(home, "AppData", "Roaming"), temp]) fs.mkdirSync(d, { recursive: true });
  const p = spawn(EXE, args, {
    cwd: path.dirname(EXE), stdio: "ignore",
    env: {
      ...process.env, GLINT_DATA_DIR: DATA, GLINT_BIN_DIR: path.join(WORK, "bin"), GLINT_NO_CLIPBOARD: "1",
      USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), TEMP: temp, TMP: temp,
      PATH: `${FF};${process.env.PATH}`,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0 --remote-allow-origins=* --disable-blink-features=AutomationControlled --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling",
    },
  });
  p.gone = new Promise((r) => p.once("exit", (code) => { p.ended = Date.now(); r(code); }));
  fs.appendFileSync(PIDS, `${p.pid}\n`);
  return p;
}
const ended = (p, ms) => Promise.race([p.gone.then(() => true), sleep(ms).then(() => false)]);

const powershell = (...args) => execFileSync("pwsh", ["-NoProfile", "-File", PS1, "-Work", WORK, "-Id", ID, ...args], { encoding: "utf8", timeout: 60e3 }).trim();
const windowsClose = () => powershell("-CloseWindow", String(app.pid));

const ff = (...args) => {
  const r = spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], { maxBuffer: 64e6 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${String(r.stderr).trim().slice(-400)}`);
  return r.stdout;
};
function probe(file) {
  const j = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-count_frames", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,nb_read_frames,avg_frame_rate", "-of", "json", file], { encoding: "utf8" }));
  const v = j.streams.find((s) => s.codec_type === "video") || {};
  return { secs: +j.format.duration, frames: +v.nb_read_frames || 0, width: v.width, height: v.height, audio: j.streams.filter((s) => s.codec_type === "audio").length };
}
function longestGap(file) {
  const t = execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { encoding: "utf8" }).split(/[\r\n,]+/).filter(Boolean).map(Number).sort((a, b) => a - b);
  let gap = t[0], from = 0;
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > gap) { gap = t[i] - t[i - 1]; from = t[i - 1]; }
  return `longest time without a new frame ${gap.toFixed(3)} s, from ${from.toFixed(2)} s on`;
}
const loudness = (file) => {
  const r = spawnSync(ffmpeg, ["-hide_banner", "-nostdin", "-i", file, "-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  return +(/max_volume: (-?[\d.]+) dB/.exec(r.stderr) || [0, -999])[1];
};
const still = (file, at) => ff("-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=64:36", "-f", "rawvideo", "-pix_fmt", "gray", "-");
const apart = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
const near = (px, want) => px.every((v, i) => Math.abs(v - want[i]) < 70);
const GREEN = [0, 200, 0], MAGENTA = [255, 0, 255];
const colours = (raw, w, h, spots) => spots.map(([x, y]) => { const i = (Math.floor(y * h) * w + Math.floor(x * w)) * 3; return [...raw.subarray(i, i + 3)]; });

const SPECIAL = "Ace #1 & 100% ü 한글 [x] 'q' +";
const made = {};
function library() {
  for (const d of [DATA, CLIPS]) fs.mkdirSync(d, { recursive: true });
  const video = (name, id, size, rate, secs, tracks) => {
    const file = path.join(CLIPS, `${name}.mp4`), tones = [440, 660, 880];
    ff("-f", "lavfi", "-i", `testsrc2=s=${size}:r=${rate}:d=${secs}`,
      ...tracks.flatMap((_, i) => ["-f", "lavfi", "-i", `sine=f=${tones[i]}:r=48000:d=${secs},volume=${QUIET * 8}`]),
      "-map", "0:v", ...tracks.flatMap((title, i) => ["-map", `${i + 1}:a`, `-metadata:s:a:${i}`, `title=${title}`, `-metadata:s:a:${i}`, `handler_name=${title}`]),
      "-c:v", "libx264", "-preset", "veryfast", "-g", String(rate * 2), "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", file);
    made[id] = { file, ...probe(file) };
    const [width, height] = size.split("x").map(Number);
    return { id, path: file, title: name, game: "Desktop", created: Date.now() - 60e3 * (Object.keys(made).length + 1), duration: secs, size: fs.statSync(file).size, width, height, fps: rate, kind: "clip", thumb: "", audio_tracks: tracks.length };
  };
  const list = [
    video("Three tracks", "a1a1a1a1", "1280x720", 60, 10, ["Desktop", "Microphone", "Game"]),
    video("Fast screen", "a2a2a2a2", "1280x720", 144, 6, ["Desktop", "Microphone"]),
    video(SPECIAL, "a3a3a3a3", "640x360", 60, 4, ["Desktop"]),
  ];
  const shot = path.join(CLIPS, "Screenshot 1.png"), picture = path.join(WORK, "Overlay ü #1.png");
  ff("-f", "lavfi", "-i", "testsrc2=s=1280x720", "-frames:v", "1", shot);
  ff("-f", "lavfi", "-i", "color=c=0x00c800:s=320x180", "-frames:v", "1", "-pix_fmt", "rgb24", picture);
  list.push({ id: "a4a4a4a4", path: shot, title: "Screenshot 1", game: "Desktop", created: Date.now() - 30e3, duration: 0, size: fs.statSync(shot).size, width: 1280, height: 720, fps: 0, kind: "shot", thumb: "", audio_tracks: 0 });
  fs.writeFileSync(path.join(DATA, "library.json"), JSON.stringify(list));
  const half = { y: 0, w: 0.5, h: 1, visible: true };
  fs.writeFileSync(path.join(DATA, "settings.json"), JSON.stringify({
    clips_dir: CLIPS, ffmpeg_path: ffmpeg, language: "en", autostart: false, close_to_tray: true, game_tray: false, record_on_start: false, keybinds: [],
    update_check: false, update_auto: false, plugins_auto: false, polls: false, sound: false, ui_sounds: false, mic: false, desktop_audio: true, capture_mode: "desktop", fps: 60,
    plugins: { recording: {
      pause_clips: "pause", rec: { video: "own", format: "mp4", tracks: "mixed" }, mix: { desktop: { on: true }, mic: { on: false } },
      scenes: [{ id: "scene-1", name: "Test", sources: [
        { id: "pic", type: "image", file: picture, name: "Overlay", x: 0, ...half },
        { id: "page", type: "web", url: `http://127.0.0.1:${web.address().port}/overlay?a=1&b=2`, pw: 640, ph: 720, x: 0.5, ...half },
      ] }, { id: "scene-2", name: "Screen", sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true }] }],
    } },
  }));
}

const asked = [];
const web = http.createServer((q, r) => {
  asked.push(`${q.url} as ${q.headers["sec-fetch-dest"] || "?"}`);
  r.writeHead(q.url.startsWith("/overlay") ? 200 : 204, { "Content-Type": "text/html" });
  r.end(q.url.startsWith("/overlay") ? "<!doctype html><title>Overlay</title><style>html,body{height:100%;background:#f0f!important}i{position:fixed;bottom:0;left:0;width:9px;height:9px;background:#fff;animation:m 1s linear infinite}@keyframes m{to{left:90%}}</style><i></i>" : "");
});

const logText = () => { try { return fs.readFileSync(LOG, "utf8"); } catch { return ""; } };
const V = "S.player.v";
const PLAYED = `new Promise((ok) => { const v = ${V}, q = v.getVideoPlaybackQuality().totalVideoFrames, a = v.currentTime; setTimeout(() => ok({ secs: ${V}.currentTime - a, frames: ${V}.getVideoPlaybackQuality().totalVideoFrames - q, paused: ${V}.paused, width: ${V}.videoWidth, error: ${V}.error && ${V}.error.message, hidden: document.hidden }), 1500); })`;
const said = (p) => `${p.secs.toFixed(2)} s and ${p.frames} frames in 1.5 s, ${p.width} px wide${p.paused ? ", paused" : ""}${p.hidden ? ", page hidden" : ""}${p.error ? `, ${p.error}` : ""}`;

async function openClip(id) {
  await page.click(`#view .card[data-clip="${id}"] .thumb`);
  await page.until("the viewer", 5000, `S.open === ${JSON.stringify(id)} && !!S.player`);
  await page.until("the video's size", 15e3, `${V}.videoWidth > 0 || (${V}.error && (() => { throw new Error(${V}.error.message); })())`);
}
const shutClip = async () => { await page.click('.v-info [data-v="close"]'); await page.until("the viewer to close", 5000, "!S.open"); };
async function playing(label) {
  await page.run(`${V}.paused && !${V}.ended ? S.player.toggle() : 0`);
  await page.until(`${label} to start`, 10e3, `${V}.currentTime > 0.05 && !${V}.paused`);
  const p = await page.run(PLAYED);
  return check(`${label} plays`, p.secs > 0.8 && p.frames > 20, said(p));
}
async function openEditor(id) {
  await openClip(id);
  await page.click('.v-info [data-v="edit"]');
  await page.until("the editor", 15e3, "S.player.editing && !!S.player.model && !!S.player.tl");
  await page.run("S.player.stop()");
}
async function at(sec) {
  await page.run(`S.player.seek(${sec}, false, true)`);
  await page.until(`the playhead at ${sec} s`, 5000, `Math.abs(S.player.time() - ${sec}) < 0.02 && !${V}.seeking`);
}
const pieces = () => page.run("emPieceList(S.player.model).filter((p) => !p.gap).length");
async function cutOut(from, to) {
  await at(from); await page.key("KeyS", "s", 83);
  await at(to); await page.key("KeyS", "s", 83);
  const split = await pieces();
  await page.run('S.player.tl.select({ row: "video", seg: 1 })');
  await page.key("Delete", "Delete", 46);
  return split;
}
async function exported(label, wantPieces, parts, fps) {
  const before = await page.run("S.clips.map((c) => c.id)"), secs = await page.run("emResultDuration(S.player.model)");
  await page.click('#ws-tab-export');
  await page.click('.e-export [data-v="export"]');
  await page.until("the export to begin", 5000, `S.exports && Object.keys(S.exports).length || S.clips.length > ${before.length}`);
  const clip = await until("the export", 90e3, () => page.call((had) => {
    const e = S.exportErr && Object.values(S.exportErr)[0];
    if (e) return { failed: String(e.message || JSON.stringify(e)) };
    return !Object.keys(S.exports || {}).length && S.clips.find((c) => !had.includes(c.id));
  }, before));
  if (clip.failed) return check(label, false, clip.failed);
  const p = probe(clip.path), want = Math.round(secs * fps);
  check(label, Math.abs(p.secs - secs) < 0.1 && Math.abs(p.frames - want) <= 2, `${wantPieces} pieces, ${secs.toFixed(3)} s and ${want} frames expected, ${p.secs.toFixed(3)} s and ${p.frames} frames made, ${p.audio} sound tracks`);
  return { ...clip, p, parts };
}

async function theWindow() {
  app = start();
  page = await attach("main window", isMain);
  await page.until("the library", 30e3, 'typeof S === "object" && !!S.settings && S.clips.length > 0 && PLUG.ready');
  check("1. the window opens", true, `${((Date.now() - began) / 1000).toFixed(0)} s after the test began, Glint ${await page.run("S.version")}`);
  const tour = await page.until("the tour", 5000, "!!tourCur").catch(() => false);
  check("1. a new player is offered the tour, and can leave it", tour && await page.run("(tourEnd(), !tourCur)"));
  await page.run(`localStorage.setItem("glint.vol", "0.1")`);
  const st = await page.run("({ dir: S.settings.clips_dir, polls: S.settings.polls, updates: S.settings.update_check, start: S.settings.autostart, rec: S.status.recording, hidden: document.hidden, monitors: S.monitors.map((m) => `${m.width}x${m.height}@${m.hz}`) })");
  check("1. it uses the test's own settings", st.dir === CLIPS && !st.polls && !st.updates && !st.start && !st.rec, `monitors ${st.monitors.join(", ")}, page ${st.hidden ? "hidden" : "visible"}`);
}

async function theLibrary() {
  await page.until("4 pictures", 30e3, 'document.querySelectorAll("#view .card img.thumb-img").length === 4 && [...document.querySelectorAll("#view .card img.thumb-img")].every((i) => i.complete)').catch(() => {});
  const cards = await page.run('[...document.querySelectorAll("#view .card")].map((c) => ({ id: c.dataset.clip, title: c.querySelector(".ctitle").textContent, width: c.querySelector("img.thumb-img")?.naturalWidth || 0 }))');
  check("2. the library shows every clip", cards.length === 4, cards.map((c) => c.title).join(" | "));
  for (const id of ["a1a1a1a1", "a2a2a2a2", "a3a3a3a3", "a4a4a4a4"]) { const c = cards.find((x) => x.id === id) || { title: id, width: 0 }; check(`2. picture of "${c.title}"`, c.width > 0, `${c.width} px wide`); }
  check("2. the special characters are kept", cards.some((c) => c.title === SPECIAL));
  await page.photo("main");
}

async function theViewer() {
  for (const [id, secs] of [["a1a1a1a1", 10], ["a2a2a2a2", 6], ["a3a3a3a3", 4]]) {
    const name = `3. "${id === "a3a3a3a3" ? SPECIAL : id === "a2a2a2a2" ? "Fast screen (144 fps)" : "Three tracks"}"`;
    await openClip(id);
    await playing(name);
    await page.run("S.player.stop()");
    for (const [where, t] of [["the middle", secs / 2], ["the end", secs - 0.1]]) {
      await page.run(`S.player.seek(${t}, false, true)`);
      const got = await until("the seek", 8000, () => page.run(`!${V}.seeking && ${V}.readyState >= 2 && Math.abs(${V}.currentTime - ${t}) < 0.1 && { t: ${V}.currentTime }`)).catch(() => page.run(`({ t: ${V}.currentTime, late: true, seeking: ${V}.seeking, ready: ${V}.readyState })`));
      check(`${name} seeks to ${where}`, !got.late, `asked for ${t} s, at ${got.t.toFixed(3)} s${got.late ? `, seeking ${got.seeking}, readyState ${got.ready}` : ""}`);
    }
    await shutClip();
  }
  await page.click('#view .card[data-clip="a4a4a4a4"] .thumb');
  const w = await page.until("the screenshot", 8000, 'Math.max(0, ...[...document.querySelectorAll("#modal img")].map((i) => i.naturalWidth)) >= 1280 && 1280').catch(() => 0);
  check("3. the screenshot opens at its full size", w === 1280);
  await page.key("Escape", "Escape", 27);
  await page.until("the screenshot to close", 5000, "!S.open");
}

async function theEditor() {
  await openEditor("a1a1a1a1");
  const strip = await until("the timeline's pictures", 30e3, () => page.run('S.player.thumbs && S.player.thumbs.length > 0 && Promise.all(S.player.thumbs.map((u) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i.naturalWidth); i.onerror = () => ok(0); i.src = u; })))')).catch((e) => ({ e }));
  check("4. the timeline's pictures load", Array.isArray(strip) && strip.every((w) => w > 0), Array.isArray(strip) ? `${strip.filter((w) => w > 0).length} of ${strip.length}` : strip.e.message);
  const waves = await page.until("the sound's shape", 20e3, "S.player.waves.size >= 3 && [...S.player.waves.values()].filter((w) => w.peaks && w.peaks.length).length").catch(() => 0);
  check("4. the timeline shows the sound of all 3 tracks", waves === 3, `${waves}`);
  await page.run("S.player.seek(0)");
  await page.key("Space", " ", 32);
  await page.until("the editor to play", 10e3, `!${V}.paused && S.player.time() > 0.05`);
  const p = await page.run(PLAYED);
  check("4. the editor plays", p.secs > 0.8 && p.frames > 20, said(p));
  await page.key("Space", " ", 32);
  check("4. Space pauses it", await page.until("the pause", 3000, `${V}.paused`).catch(() => false));

  const split = await cutOut(2, 4);
  const cut = { n: await pieces(), secs: await page.run("emResultDuration(S.player.model)") };
  check("4. S splits, Delete cuts the middle out", split === 3 && cut.n === 2 && Math.abs(cut.secs - 8) < 0.02, `${split} pieces, then ${cut.n} with ${cut.secs.toFixed(3)} s`);
  await at(6);
  await page.key("KeyO", "o", 79);
  const trimmed = await page.run("emResultDuration(S.player.model)");
  check("4. O trims the end", Math.abs(trimmed - 6) < 0.02 && (await pieces()) === 2, `${trimmed.toFixed(3)} s`);
  await at(1);
  await sleep(500);
  await page.photo("editor");

  const out = await exported("4. an export with two pieces", 2, null, 60);
  if (out.path) {
    const src = made.a1a1a1a1.file;
    const diffs = [[1, 1], [3.5, 5.5]].map(([a, b]) => [apart(still(out.path, a), still(src, b)), apart(still(out.path, a), still(src, b + 1))]);
    check("4. it shows the right moments", diffs.every(([same, other]) => same < 4 && other > same * 1.5), diffs.map((d) => d.map((x) => x.toFixed(2)).join(" against ")).join(", "));
    check("4. it has its sound", out.p.audio > 0 && loudness(out.path) > -70, `${loudness(out.path)} dB at most`);
    await page.until("the export in the viewer", 10e3, `S.open === ${JSON.stringify(out.id)} && ${V}.videoWidth > 0`);
    await playing("4. the export");
    const title = "Renamed #2 & 50% ü 한글";
    await page.call((name) => { const i = document.querySelector(".v-info .v-title"); i.focus(); i.value = name; i.dispatchEvent(new Event("change", { bubbles: true })); }, title);
    const now = await page.until("the new name", 10e3, `(() => { const c = S.clips.find((x) => x.id === ${JSON.stringify(out.id)}); return c.title === ${JSON.stringify(title)} && c.path; })()`).catch(() => "");
    check("4. renaming renames the file", !!now && fs.existsSync(now) && path.basename(now, ".mp4") === title && !fs.existsSync(out.path), now ? path.basename(now) : "the title did not change");
    await playing("4. the renamed clip");
    await shutClip();
    check("4. the library shows the new name", await page.call((id, name) => document.querySelector(`#view .card[data-clip="${id}"] .ctitle`)?.textContent === name, out.id, title));
  }

  await openEditor("a2a2a2a2");
  await cutOut(1, 3);
  const fast = await exported("4. an export of the 144 fps clip keeps its frames", 2, null, 144);
  if (fast.path) {
    const src = made.a2a2a2a2.file, d = [[0.5, 0.5], [2, 4]].map(([a, b]) => apart(still(fast.path, a), still(src, b)));
    check("4. it shows the right moments too", d.every((x) => x < 4), d.map((x) => x.toFixed(2)).join(", "));
  }
  await page.until("the viewer again", 10e3, "S.open && !S.player.editing");
  await shutClip();
}

async function theLibraryWindow() {
  await openEditor("a3a3a3a3");
  await page.click('[data-v="library-window"]');
  const lib = await attach("library window", isLibrary, 20e3);
  const videos = await page.run('S.clips.filter((c) => c.kind !== "shot").length');
  await lib.until("its pictures", 15e3, `document.querySelectorAll("#lw-view .card").length === ${videos} && [...document.querySelectorAll("#lw-view .card")].every((c) => c.querySelector("img.lw-img")?.naturalWidth > 0)`).catch(() => {});
  const w = await lib.run('[...document.querySelectorAll("#lw-view .card")].map((c) => c.querySelector("img.lw-img")?.naturalWidth || 0)');
  check("6. the library window shows every video with its picture", w.length === videos && w.every((x) => x > 0), `${w.length} of ${videos} videos, pictures ${w.join(", ")} px wide`);
  await lib.click('[data-win="close"]');
  check("6. the library window closes", await until("it to close", 6000, async () => !(await open(isLibrary))).catch(() => false));
  await page.run("S.player.setEdit(false)");
  await shutClip();
}

// A closed window waits out of sight with a fresh page for some minutes (warm.rs).
async function seen() {
  const t = await open(isMain);
  if (!t) return false;
  const p = await new Page("look").open(t.webSocketDebuggerUrl).catch(() => null);
  const hidden = p && await p.run("document.hidden").catch(() => false);
  p?.ws.close();
  return !hidden;
}
const mainGone = (ms) => until("the window to close", ms, async () => !(await seen())).then(() => true, () => false);
const DIALOG = '!document.querySelector("#confirm").hidden && !!document.querySelector("#confirm .ed-unsaved")';
async function reopen() {
  const second = start();
  const over = await ended(second, 15e3);
  page = await attach("main window", isMain, 30e3);
  await page.until("the library", 20e3, "!document.hidden && !!S.settings && S.clips.length > 0 && PLUG.ready");
  return over;
}
async function closing(label, close) {
  await openEditor("a1a1a1a1");
  await cutOut(3, 5);
  const EDIT = "`${emPieceList(S.player.model).filter((p) => !p.gap).length} pieces, ${emResultDuration(S.player.model).toFixed(2)} s`";
  const edit = await page.run(EDIT);
  await close();
  const how = await until("an answer", 8000, async () => {
    if (!(await seen())) return "closed";
    return (await page.run(DIALOG).catch(() => false)) && "asked";
  }).catch(() => "nothing");
  if (how === "nothing") {
    check(`5. ${label} with an unsaved edit`, false, "neither a question nor a closed window after 8 s");
  } else if (how === "asked") {
    check(`5. ${label} with an unsaved edit asks first`, true);
    await page.click('#confirm [data-c="back"]');
    await sleep(800);
    check(`5. ${label}, "back" keeps the window and the edit`, !!(await open(isMain)) && (await page.run(EDIT)) === edit, edit);
    await close();
    await page.until("the question again", 8000, DIALOG);
    await page.click('#confirm [data-c="leave"]');
    check(`5. ${label}, "lose the edit" closes the window`, await mainGone(8000));
  } else {
    await reopen();
    await openEditor("a1a1a1a1");
    await sleep(500);
    const now = await page.run(EDIT), kept = now === edit;
    check(`5. ${label} with an unsaved edit does not lose it silently`, kept, kept ? "the window closed without a question, and the edit was there again" : `the window closed without a question, and the edit was gone when the clip was opened again: ${edit} before, ${now} after`);
    await page.run("S.player.destroy(); S.player = null; closeClip()");
    await page.click('[data-win="close"]');
    await mainGone(8000);
  }
  if (await seen()) await windowsClose();
}

async function theClosing() {
  const count = 'document.querySelectorAll("#view .card").length', before = await page.run(count);
  await closing("X", () => page.click('[data-win="close"]'));
  check("5. Glint goes on in the tray", !app.ended && !(await seen()));
  const over = await reopen();
  check("5. starting Glint again opens the window of the running one", over && !app.ended, over ? "" : "the second Glint did not end");
  const n = await page.run(count);
  check("5. it shows the library again", n === before, `${n} of ${before} clips`);
  await page.run('goPage("settings")');
  await page.click('[data-win="close"]');
  await mainGone(8000);
  await sleep(1500);
  const asked = Date.now();
  await reopen();
  const took = Date.now() - asked, where = await page.run('[S.page, S.open, document.hidden].join()');
  check("5. a window opened again soon is a fresh one", where === "library,,false", `${where}, open after ${took} ms`);

  await closing("Alt+F4 or the taskbar", windowsClose);
  await reopen();
  page.run("(() => { const t = Date.now() + 25000; while (Date.now() < t); })()").catch(() => {});
  await sleep(300);
  const t = Date.now();
  await windowsClose();
  const gone = await mainGone(15e3);
  check("5. a window whose page hangs can be closed", gone, gone ? `${((Date.now() - t) / 1000).toFixed(1)} s` : "still open after 15 s");
  if (!gone) await mainGone(20e3);
  await reopen();
}

const clipping = () => page.run('invoke("get_status").then((s) => s.recording)');
async function setClipping(on) {
  if ((await clipping()) !== on) await page.click("#btn-toggle");
  await until(`clipping to be ${on ? "on" : "off"}`, 15e3, async () => (await clipping()) === on);
}
const REC = "GlintStudio.refresh().then(() => GlintStudio.recOf().state)";
async function record(secs) {
  const folder = path.join(CLIPS, "Recordings"), had = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  await page.click('[data-pact="rec-start"]');
  // One that does not start must not run on under the steps after this one.
  await page.until("the recording to start", 25e3, `${REC}.then((s) => s === "on")`).catch(async (e) => { await page.click('[data-pact="rec-stop"]').catch(() => {}); await sleep(3000); throw e; });
  await sleep(1000);
  const during = await clipping();
  await sleep(secs * 1000 - 1000);
  await page.click('[data-pact="rec-stop"]');
  await page.until("the recording to stop", 25e3, `${REC}.then((s) => !["on", "starting"].includes(s))`);
  const file = await until("the recording's file", 15e3, () => { const f = fs.readdirSync(folder).find((x) => !had.includes(x)); return f && path.join(folder, f); });
  await until("the recording in the library", 20e3, () => page.call((p) => S.clips.some((c) => c.path.toLowerCase() === p.toLowerCase()), file));
  return { file, during };
}
async function theRecording() {
  await page.click('#side-main [data-page="p:recording:record"], [data-page="p:recording:record"]');
  await page.until("the scene", 10e3, '!!document.querySelector(".st-stage .st-image img") && !!document.querySelector(".st-stage iframe")');
  const pic = await page.until("the picture", 8000, 'document.querySelector(".st-stage .st-image img").naturalWidth').catch(() => 0);
  check("7. the scene shows its picture", pic === 320, `${pic} px wide`);
  await sleep(1500);
  const box = await page.run('(({ x, y, width, height }) => ({ x, y, width, height }))(document.querySelector(".st-stage").getBoundingClientRect())');
  const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
  const png = path.join(WORK, "stage.png");
  fs.writeFileSync(png, Buffer.from(data, "base64"));
  const spots = [[0.25, 0.3], [0.75, 0.3]];
  const shown = colours(ff("-i", png, "-vf", "scale=160:90", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"), 160, 90, spots);
  check("7. the scene shows the web page", near(shown[1], MAGENTA) && near(shown[0], GREEN), `picture ${shown[0]}, page ${shown[1]}; the server was asked for ${[...new Set(asked)].join(", ") || "nothing"}`);
  await page.photo("recording");

  await setClipping(true);
  await page.until("the replay buffer to fill", 30e3, 'invoke("get_status").then((s) => s.buffer_secs > 2)');
  await page.run(`(() => { const a = (window.testTone = new AudioContext()), o = a.createOscillator(), g = a.createGain(); g.gain.value = ${QUIET}; o.connect(g).connect(a.destination); o.start(); return a.resume(); })()`);
  const one = await record(5);
  await page.run("testTone.close()");
  const p = probe(one.file), db = loudness(one.file);
  check("7. a recording of 5 seconds is a whole file", p.secs > 4 && p.secs < 9 && p.frames > p.secs * 45, `${p.secs.toFixed(2)} s, ${p.frames} frames, ${p.width}x${p.height}, ${longestGap(one.file)}`);
  check("7. it has sound", p.audio > 0 && db > -80, `${p.audio} sound tracks, ${db} dB at most, the test's tone is ${(20 * Math.log10(QUIET)).toFixed(0)} dB`);
  const inside = colours(ff("-ss", "2", "-i", one.file, "-frames:v", "1", "-vf", "scale=160:90", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"), 160, 90, spots);
  check("7. it holds the picture and the web page", near(inside[0], GREEN) && near(inside[1], MAGENTA), `picture ${inside[0]}, page ${inside[1]}`);
  check("7. clipping pauses while it records, as set", !one.during);
  check("7. clipping is on again after it", await until("clipping", 15e3, clipping).catch(() => false));
  await setClipping(false);
  await page.click('[data-pact="sc-edit"][data-id="scene-2"]');
  const live = await page.until("the screen in the scene", 10e3, '(() => { const c = document.querySelector(".st-stage canvas[data-shot]"); return c && c.getContext("2d").getImageData(0, 0, 1, 1).data[3] && c.width; })()').catch(() => 0);
  check("7. the screen shows in the scene", live > 300, `${live} px wide`);
  const two = await record(3), q = probe(two.file);
  check("7. a recording of the screen is a whole file", q.secs > 2 && q.secs < 7 && q.frames > 60 && q.audio > 0, `${q.secs.toFixed(2)} s, ${q.frames} frames, ${q.width}x${q.height}, ${longestGap(two.file)}`);
  await sleep(2500);
  check("7. clipping that was off stays off", !two.during && !(await clipping()));
  await page.click('[data-page="library"]');
  await openClip(await page.call((f) => S.clips.find((c) => c.path.toLowerCase() === f.toLowerCase()).id, one.file));
  await playing("7. the recording");
  await shutClip();
}

/** What the Record button writes, with the sound of three programs that rain softly (raintest.rs). It can be heard. */
async function theRecordButton() {
  const rain = path.join(WORK, "app", "rain"), out = path.join(WORK, "look.txt");
  await page.run(`(async () => { Object.assign(S.settings, { split_audio: true, desktop_audio: true, mic: false, game_audio: false, discord_audio: false, app_sources: [{ id: "rain-chat", exe: "guilded.exe", name: "Chat", on: true, gain_db: 0 }] });
    Object.assign(S.settings.plugins.recording, { source: "monitor", source_picked: true, scene_live: "scene-2", height: 480, fps: 30, rec: { video: "own", format: "mp4", tracks: "separate" }, mix: { desktop: { on: true }, mic: { on: false } } });
    await invoke("save_settings", { settings: S.settings }); })()`);
  await page.run("setTimeout(() => location.reload(), 50)");
  await sleep(2500);
  page = await attach("main window", isMain, 30e3);
  await page.until("the library", 25e3, "!!S.settings && PLUG.ready");
  let programs = null, seen = "";
  try {
    for (let i = 0; i < 4 && !seen; i++) {
      programs?.kill();
      programs = spawn(EXE, ["--rain-programs", rain], { cwd: path.dirname(EXE), stdio: "ignore" });
      fs.appendFileSync(PIDS, `${programs.pid}\n`);
      seen = await page.until("the game to be found", 15e3, 'invoke("get_status").then((s) => s.game)').catch(() => "");
    }
    check("18. Glint finds the test's game", !!seen, seen);
    await page.run('goPage("p:recording:record")');
    await page.until("the Record button", 10e3, `!!document.querySelector('[data-pact="rec-start"]')`);
    await sleep(2000);
    const { file } = await record(9);
    await sleep(6000);
    spawnSync(EXE, ["--rain-look", ffmpeg, file, out], { cwd: path.dirname(EXE), timeout: 60e3 });
    const got = fs.readFileSync(out, "utf8").trim().split("\n");
    const right = ["Mix: game + Chat + browser", "Game: game", "Chat: Chat", "Other: browser"];
    check("18. a recording made with the Record button: the Mix has all, and every program is on one track only", right.join() === got.join(), got.join(" | "));
  } finally { programs?.kill(); }
}

async function theBuffer() {
  await page.run('goPage("library")');
  // A still screen gives the replay buffer no new pictures (recorder.rs), so something has to move on it.
  await page.run(`(() => { const d = document.createElement("div"); d.id = "test-moves"; d.style.cssText = "position:fixed;left:0;bottom:60px;width:160px;height:160px;background:#f80;z-index:99999;pointer-events:none"; document.body.append(d); d.animate([{ transform: "none" }, { transform: "translateX(900px)" }], { duration: 1500, iterations: Infinity, direction: "alternate" }); })()`);
  await setClipping(true);
  const st = await page.until("7 seconds in the buffer", 40e3, 'invoke("get_status").then((s) => s.buffer_secs >= 7 && s)');
  note(`replay buffer: ${st.width}x${st.height} at ${st.fps} fps (${st.fps_actual.toFixed(0)} measured), ${st.encoder}, ${st.method}${st.error ? `, ${st.error}` : ""}`);
  const had = await page.run("S.clips.map((c) => c.id)");
  await page.run('invoke("clip_now", { seconds: 5 })');
  const c = await until("the clip in the library", 20e3, () => page.call((ids) => S.clips.find((x) => !ids.includes(x.id)), had));
  await page.run('document.querySelector("#test-moves").remove()');
  const p = probe(c.path);
  check("8. a clip of the last 5 seconds is saved", p.secs > 4 && p.secs < 8 && p.frames > p.secs * 45, `${p.secs.toFixed(2)} s, ${p.frames} frames, ${p.width}x${p.height}, ${p.audio} sound tracks, ${longestGap(c.path)}`);
  const w = await page.until("its picture", 15e3, `document.querySelector('#view .card[data-clip="${c.id}"] img.thumb-img')?.naturalWidth`).catch(() => 0);
  check("8. it appears in the library with its picture", w > 0, `${w} px wide`);
  await openClip(c.id);
  await playing("8. the clip");
  await shutClip();
}

async function theExit() {
  await page.run("(() => { S.settings.close_to_tray = false; saveSettings(); })()");
  await until("the setting to be saved", 5000, () => JSON.parse(fs.readFileSync(path.join(DATA, "settings.json"), "utf8")).close_to_tray === false);
  const t = Date.now();
  await page.click('[data-win="close"]');
  const over = await ended(app, 15e3), code = over ? await app.gone : null, secs = ((over ? app.ended : Date.now()) - t) / 1000;
  check("9. Glint ends by itself, with clipping on", over && code === 0 && secs < 8, over ? `${secs.toFixed(1)} s, exit code ${code}` : "still running after 15 s");
  check("9. it closed normally", /exit: closed normally\s*(\n[^\n]* Preview: [^\n]*\s*)?$/.test(logText()) && !fs.existsSync(path.join(DATA, "running")));
  const left = await until("its programs to end", 8000, () => powershell("-List") === "" && "none").catch(() => powershell("-List"));
  check("9. it leaves no program behind", left === "none", left);
}

function memoryLine(when) {
  let rows;
  try { rows = JSON.parse(powershell("-Memory")); } catch (e) { return note(`memory, ${when}: could not be read: ${e.message}`); }
  const sum = (list) => list.reduce((n, r) => n + r.mb, 0).toFixed(1);
  const parts = rows.filter((r) => r.window).sort((a, b) => b.mb - a.mb).map((r) => `${r.kind} ${r.mb}`).join(", ");
  console.log(`INFO memory, ${when}: window ${sum(rows.filter((r) => r.window))} MB (${parts}), Glint ${sum(rows.filter((r) => /^glint/i.test(r.kind)))} MB (private working set)`);
}
async function theMemory() {
  await page.run('goPage("library")');
  await sleep(30e3);
  memoryLine("library open and idle for 30 s");
}
async function theMemoryAfterEditing() {
  for (const id of ["a1a1a1a1", "a2a2a2a2", "a3a3a3a3"]) { await openEditor(id); await sleep(1500); await page.run("closeClip()"); }
  await sleep(30e3);
  memoryLine("30 s after three clips were edited and closed");
  await page.run('invoke("win_action", { action: "rest" })');
  await sleep(10e3);
  memoryLine("then 10 s at rest (2.7.1 has no rest, and there the window must not be in front)");
}

/** A streaming platform on this PC: what it is sent, by connection. */
const platform = { list: [], port: 0 };
const rtmp = net.createServer((s) => {
  const c = { at: Date.now(), key: "", pictures: 0, first: 0, over: false, gone: false, cut: () => s.destroy() };
  let left = Buffer.alloc(0), size = 128, wants = 1537, stage = 0;
  const open = new Map();
  const say = (name, id, code) => {
    const text = (t) => Buffer.concat([Buffer.from([t.length >> 8, t.length & 255]), Buffer.from(t)]), num = (n) => { const b = Buffer.alloc(9); b.writeDoubleBE(n, 1); return b; };
    const body = Buffer.concat([Buffer.from([2]), text(name), num(id), Buffer.from([5]), code ? Buffer.concat([Buffer.from([3]), text("level"), Buffer.from([2]), text("status"), text("code"), Buffer.from([2]), text(code), Buffer.from([0, 0, 9])]) : num(1)]);
    s.write(Buffer.concat([Buffer.from([3, 0, 0, 0, 0, 0, body.length, 20, 0, 0, 0, 0]), body]));
  };
  const message = (kind, body) => {
    if (kind === 1) size = body.readUInt32BE(0);
    if (kind === 9 && body[1] === 1) { c.pictures++; c.first ||= Date.now(); }
    if (kind !== 20) return;
    const n = body.readUInt16BE(1), name = body.toString("latin1", 3, 3 + n), id = body.readDoubleBE(4 + n);
    if (name === "connect") { platform.list.push(c); say("_result", id, "NetConnection.Connect.Success"); }
    if (name === "createStream") say("_result", id);
    if (name === "publish") { const k = 3 + n + 9 + 1; c.key = body.toString("latin1", k + 3, k + 3 + body.readUInt16BE(k + 1)); say("onStatus", 0, "NetStream.Publish.Start"); }
    if (name === "deleteStream") c.over = true;
  };
  const parse = () => {
    if (stage < 2) {
      if (left.length < wants) return false;
      if (!stage) { s.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(1536, 7), left.subarray(1, 1537)])); wants = 1536; }
      left = left.subarray(stage ? 1536 : 1537); stage++;
      return true;
    }
    if (!left.length) return false;
    const form = left[0] >> 6, id = left[0] & 63, head = [11, 7, 3, 0][form], m = open.get(id) || { len: 0, kind: 0, parts: [], got: 0 };
    if (left.length < 1 + head) return false;
    const len = form < 2 ? left.readUIntBE(4, 3) : m.len, kind = form < 2 ? left[7] : m.kind, part = Math.min(size, len - m.got);
    if (left.length < 1 + head + part) return false;
    m.len = len; m.kind = kind; m.parts.push(left.subarray(1 + head, 1 + head + part)); m.got += part;
    left = left.subarray(1 + head + part); open.set(id, m);
    if (m.got >= m.len) { const body = Buffer.concat(m.parts); m.parts = []; m.got = 0; message(kind, body); }
    return true;
  };
  s.on("data", (d) => { left = Buffer.concat([left, d]); while (parse()); });
  s.on("error", () => {}); s.on("close", () => { c.gone = true; });
});
/** The Glint that another one started: only its number is known. */
function adopt(pid) {
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const p = { pid, gone: null, ended: 0 };
  p.gone = new Promise((ok) => { const t = setInterval(() => { if (!alive()) { clearInterval(t); p.ended = Date.now(); ok(0); } }, 100); });
  fs.appendFileSync(PIDS, `${pid}\n`);
  return p;
}
const glints = () => powershell("-List").split(", ").map((x) => x.split(" ")).filter(([n]) => /^glint/i.test(n)).map(([, pid]) => +pid);
async function theStream() {
  const from = path.join(__dirname, "../../src/plugins/official/stream"), to = path.join(DATA, "plugins", "stream"), AIR = path.join(DATA, "on-air.json");
  await new Promise((ok) => rtmp.listen(0, "127.0.0.1", ok));
  fs.mkdirSync(to, { recursive: true });
  for (const f of ["plugin.json", "stream.js", "stream.css"]) fs.writeFileSync(path.join(to, f), fs.readFileSync(path.join(from, f), "utf8").replace(/"min_glint": "[^"]*"/, '"min_glint": "2.7.0"'));
  await page.run(`(async () => { const s = S.settings.plugins; s.stream = { dests: { custom: { on: true, url: "rtmp://127.0.0.1:${rtmp.address().port}/app", key: "test-stream-key" } } }; Object.assign(s.recording, { source: "monitor", source_picked: true, scene_live: "scene-2", height: 720, bitrate: 3000, pause_clips: "keep", moved: true }); await invoke("save_settings", { settings: S.settings }); })()`);
  await page.run("setTimeout(() => location.reload(), 50)");
  await sleep(2500);
  page = await attach("main window", isMain, 30e3);
  await page.until("the Stream plugin", 25e3, 'typeof PLUG !== "undefined" && PLUG.ready && PLUG.defs.has("stream")');
  await page.run('goPage("p:stream:stream")');
  await page.until("the Stream page", 10e3, `!!document.querySelector('.st-obs-ctl [data-pact="go"]')`);
  await sleep(2000);
  const live = platform.list, last = () => live[live.length - 1], on = (n, ms) => until(`stream ${n} to arrive`, ms, () => live.length >= n && live[n - 1].pictures > 30);
  const click = Date.now();
  await page.click('.st-obs-ctl [data-pact="go"]');
  await on(1, 20e3);
  check("14. Go live: the first picture is at the platform within 3 s of the click", live[0].first - click < 3000, `${((live[0].first - click) / 1000).toFixed(2)} s`);
  check("14. with the key that was typed", live[0].key === "test-stream-key");
  // Never the preview: it shows the real screen of whoever owns this PC.
  await page.run('document.querySelector(".st-obs-preview").style.visibility = "hidden"');
  await page.photo("stream");
  await page.run('document.querySelector(".st-obs-preview").style.visibility = ""');
  const noted = fs.readFileSync(AIR, "utf8");
  check("14. what is kept for a crash holds no key", /"sites":\["custom"\]/.test(noted) && !noted.includes("test-stream-key"));
  await sleep(9000);

  let t = Date.now();
  last().cut();
  await on(2, 15e3);
  check("14. a cut connection is back by itself", !live[0].over, `${((live[1].first - t) / 1000).toFixed(2)} s until the next picture`);
  await sleep(3000);

  const old = app.pid;
  t = Date.now();
  process.kill(old); killed++;
  await on(3, 45e3);
  check("14. Glint is killed: another one starts and goes on, and the platform hears no end", !live[1].over && live[2].key === "test-stream-key", `${((live[2].first - t) / 1000).toFixed(2)} s until the next picture`);
  const now = await until("one Glint and its watcher", 10e3, () => { const l = glints().filter((p) => p !== old); return l.length === 2 && l; }).catch(() => glints());
  check("14. there is one Glint and one watcher", now.length === 2, now.join(", "));
  page = await attach("main window", isMain, 30e3);
  await page.until("the page to know the stream", 20e3, 'typeof GlintStudio !== "undefined" && GlintStudio.status().running');
  await sleep(4000);

  t = Date.now();
  page.run("GlintStudio.ctx.proc.restart(false)").catch(() => {});
  await on(4, 60e3);
  check("14. Restart and resume goes on by itself", !live[2].over, `${((live[3].first - t) / 1000).toFixed(2)} s until the next picture`);
  await sleep(3000);
  page = await attach("main window", isMain, 30e3);
  await page.until("the page to know the stream", 20e3, 'typeof GlintStudio !== "undefined" && GlintStudio.status().running && !document.hidden');
  await page.run('goPage("p:stream:stream")');
  await page.until("Stop Streaming", 10e3, `!!document.querySelector('.st-obs-ctl [data-pact="stop"]')`);
  await page.click('.st-obs-ctl [data-pact="stop"]');
  await until("the end to be told", 8000, () => live[3].over).catch(() => {});
  await sleep(6000);
  check("14. Stop Streaming tells the platform, and nothing starts again", live[3].over && live.length === 4 && !fs.existsSync(AIR), `${live.length} connections, ended ${live[3].over}, note left ${fs.existsSync(AIR)}`);
  const rest = glints();
  check("14. the watcher is gone too", rest.length === 1, rest.join(", "));
  app = adopt(rest[0]);
  rtmp.close();
}

const shotOf = (title) => page.until(`"${title}" in the library`, 20e3, `S.clips.find((c) => c.title === ${JSON.stringify(title)} && c.thumb !== undefined)`);
const raw = (file, ...more) => ff("-i", file, ...more, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-");
async function editShot(id) {
  const ms = await page.call(async (clip) => {
    const t = performance.now();
    seOpen(S.clips.find((c) => c.id === clip));
    while (!SE?.env.src) { if (performance.now() - t > 20000) throw new Error("the editor did not open"); await new Promise((r) => setTimeout(r, 4)); }
    SE.stage.drawNow();
    SE.stage.pic.getContext("2d").getImageData(0, 0, 1, 1);
    return Math.round(performance.now() - t);
  }, id);
  await sleep(300);
  return ms;
}
/** Runs `code`, and says how long it took and for how long the window stood still at worst. */
const timed = (code) => page.run(`(async () => { let last = performance.now(), worst = 0, on = true; const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick); const t = performance.now(), value = await (async () => { ${code} })(); const ms = performance.now() - t; await new Promise((r) => requestAnimationFrame(r)); on = false; return { ms: Math.round(ms), worst: Math.round(worst), value }; })()`);
const steps60 = (make) => page.run(`(async () => { const all = [], make = ${make}; let last = await new Promise(requestAnimationFrame); for (let i = 0; i < 60; i++) { SE.live(make(i)); const n = await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); all.push(n - last); last = n; } SE.drop(); all.sort((a, b) => a - b); return { median: Math.round(all[30]), p95: Math.round(all[57]) }; })()`);
const saveCopy = async (how = 'SE.save("copy")') => {
  const had = await page.run("S.clips.map((c) => c.id)");
  const t = await timed(`${how}; const end = performance.now() + 30000; while (SE && performance.now() < end) await new Promise((r) => setTimeout(r, 5)); if (SE) throw new Error("the copy was not saved");`);
  const clip = await until("the copy", 10e3, () => page.call((ids) => S.clips.find((c) => !ids.includes(c.id)), had));
  return { ...t, clip };
};
const kept = () => { try { return fs.readdirSync(path.join(DATA, "shot-editor")); } catch { return []; } };
const RECT = '{ id: "box", type: "rect", x: 400, y: 300, w: 900, h: 500, stroke: "#ff3b30", sw: 17 }';

async function theShotEditor() {
  for (const [name, size] of [["Shot 4K", "3840x2160"], ["Shot of all monitors", "7680x2160"]]) ff("-f", "lavfi", "-i", `testsrc2=s=${size}`, "-vf", "noise=alls=12:allf=t", "-frames:v", "1", "-pix_fmt", "rgb24", path.join(CLIPS, `${name}.png`));
  await page.run('goPage("library")');
  await page.run('(async () => { await invoke("rescan_library"); await refreshClips(); })()');
  const big = await shotOf("Shot 4K"), all = await shotOf("Shot of all monitors");
  memoryLine("before the screenshot editor");
  const first = await editShot(big.id);
  await page.run("closeClip()");
  const again = [];
  for (let i = 0; i < 5; i++) { again.push(await editShot(big.id)); await page.run("closeClip()"); await sleep(200); }
  again.sort((a, b) => a - b);
  check("12. a 4K screenshot opens in under 0.5 s", again[2] < 500, `${first} ms the first time, then ${again.join(", ")} ms`);
  await editShot(big.id);
  const scale = await page.run("devicePixelRatio");
  const spot = (x, y) => page.call((cx, cy) => { const b = SE.stage.root.getBoundingClientRect(), p = SE.stage.toScreen(cx, cy), k = b.width / SE.stage.root.clientWidth; return { x: b.left + p[0] * k, y: b.top + p[1] * k }; }, x, y);
  const mouse = (type, at, more) => page.send("Input.dispatchMouseEvent", { type, ...at, ...more });
  await page.key("KeyR", "r", 82);
  const a = await spot(1000, 700), b = await spot(2000, 1300);
  await mouse("mouseMoved", a);
  await mouse("mousePressed", a, { button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) await mouse("mouseMoved", { x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 }, { button: "left", buttons: 1 });
  await mouse("mouseReleased", b, { button: "left", clickCount: 1 });
  await sleep(200);
  const l = await page.run("SE.doc.layers[0]"), px = await page.run("1 / SE.stage.view.s");
  check("12. a box lands where the mouse drew it", !!l && Math.abs(l.x - 1000) <= px * 1.5 && Math.abs(l.y - 700) <= px * 1.5 && Math.abs(l.x + l.w - 2000) <= px * 1.5 && Math.abs(l.y + l.h - 1300) <= px * 1.5, `${JSON.stringify(l && [l.x, l.y, l.w, l.h])}, display scaling ${Math.round(scale * 100)} %, one screen pixel is ${px.toFixed(1)}`);
  const move = await steps60("(i) => ({ ...SE.doc, layers: SE.doc.layers.map((l) => ({ ...l, x: l.x + i * 10 })) })");
  const look = await steps60("(i) => ({ ...SE.doc, adjust: { exposure: i, contrast: 20, sharpness: 20 } })");
  const back = await steps60('(i) => ({ ...SE.doc, adjust: { exposure: i }, frame: { kind: "blur", pad: 6, radius: 20, shadow: true } })');
  check("12. dragging and sliders stay smooth on 4K", move.p95 < 50 && look.p95 < 50 && back.p95 < 70, `ms per step, median and 95 %: a layer ${move.median} / ${move.p95}, Exposure ${look.median} / ${look.p95}, with a blurred background ${back.median} / ${back.p95}`);
  note(`graphics: ${await page.run('(() => { const g = document.createElement("canvas").getContext("webgl2"), e = g?.getExtension("WEBGL_debug_renderer_info"); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : "no WebGL2"; })()')}`);

  await page.run(`SE.set({ ...SE.doc, layers: [${RECT}, { id: "h", type: "hide", mode: "solid", color: "#102030", x: 2000, y: 1000, w: 600, h: 400 }, { id: "p", type: "hide", mode: "pixelate", strength: 1, x: 2800, y: 1000, w: 600, h: 400 }] })`);
  const one = await saveCopy(), p = probe(one.clip.path);
  check("12. a 4K PNG is saved in under 1 s", one.ms < 1000 && p.width === 3840 && p.height === 2160, `${one.ms} ms, ${(fs.statSync(one.clip.path).size / 1e6).toFixed(1)} MB`);
  check("12. the window does not freeze meanwhile", one.worst < 400, `stood still for ${one.worst} ms at worst`);
  const solid = raw(one.clip.path, "-vf", "crop=600:400:2000:1000"), bytes = fs.readFileSync(one.clip.path).toString("latin1");
  let off = 0;
  for (let i = 0; i < solid.length; i += 3) if (solid[i] !== 16 || solid[i + 1] !== 32 || solid[i + 2] !== 48) off++;
  check("12. nothing is left under a solid box, and no layers are in the file", off === 0 && !/"layers"|"hide"|pixelate|tEXt|iTXt|eXIf/.test(bytes), `${off} other pixels`);
  await page.run("closeClip()");

  await editShot(big.id);
  const plain = await saveCopy();
  const before = raw(big.path), after = raw(plain.clip.path);
  check("12. a copy without edits has every pixel of the original", before.equals(after), `${before.length} bytes compared`);
  await page.run("closeClip()");

  await editShot(one.clip.id);
  check("12. the saved copy opens again with its layers", (await page.run("SE.doc.layers.length")) === 3 && !(await page.run("SE.dirty")) && kept().some((f) => f.startsWith(`edit-${one.clip.id}-`)), kept().map((f) => f.slice(0, 5)).join(" "));
  await page.run("closeClip()");

  await editShot(big.id);
  await page.run(`SE.set({ ...SE.doc, layers: [${RECT}] })`);
  const small = await page.run('(async () => { const { makePicture } = await import("./shot/io.js"); const out = []; for (const [format, limit] of [["webp", 2e6], ["jpg", 5e6], ["png", 5e6]]) { const m = await makePicture(SE.doc, SE.env, { format, quality: 95, limit }); out.push([format, limit, m.size, m.w, m.quality]); } window.made = await makePicture(SE.doc, SE.env, { format: "webp", quality: 80, scale: 0.5 }); return out; })()');
  check("12. Fit under keeps the limit in every format", small.every(([, limit, size]) => size <= limit), small.map(([f, limit, size, w, q]) => `${f} ${(size / 1e6).toFixed(2)} of ${limit / 1e6} MB, ${w} px, ${q} %`).join("; "));
  const webp = await saveCopy('SE.save("copy", made)');
  const w = await page.until("the picture of the WebP file", 15e3, `S.clips.find((c) => c.id === ${JSON.stringify(webp.clip.id)}).thumb`).catch(() => "");
  check("12. a WebP copy is a screenshot of the library", /\.webp$/i.test(webp.clip.path) && webp.clip.width === 1920 && !!w, `${path.extname(webp.clip.path)}, ${webp.clip.width} px, picture ${w ? "made" : "missing"}`);
  await page.run("closeClip()");

  const wide = await editShot(all.id);
  await page.run(`SE.set({ ...SE.doc, layers: [${RECT}] })`);
  memoryLine("with a 7680 x 2160 screenshot in the editor");
  const three = await saveCopy(), q = probe(three.clip.path);
  check("12. a screenshot of all monitors is edited and saved whole", q.width === 7680 && q.height === 2160, `opened in ${wide} ms, saved in ${three.ms} ms, stood still for ${three.worst} ms at worst`);
  await page.run("closeClip()");

  const had = await page.run("S.clips.length");
  await page.run(`seBatch(S.clips.filter((c) => [${JSON.stringify(big.id)}, "a4a4a4a4"].includes(c.id)))`);
  await page.click('.sx-dlg [data-x="format"][data-val="jpg"]');
  await page.click('.sx-dlg [data-do="run"]');
  const batch = await page.until("the batch", 30e3, `document.querySelector("#confirm").hidden && S.clips.length === ${had + 2} && S.clips.slice(-2).map((c) => c.path)`).catch((e) => e.message);
  check("12. a batch makes a copy of each", Array.isArray(batch) && batch.every((f) => /\.jpe?g$/i.test(f)), String(batch.length));
  await page.run('goPage("library")');
  await sleep(20e3);
  memoryLine("20 s after the screenshot editor was closed");

  await editShot(big.id);
  await page.run(`SE.set({ ...SE.doc, layers: [${RECT}, { id: "t", type: "text", text: "Kept", px: 90, font: "", color: "#ffffff", align: "left", x: 300, y: 300, w: 200, h: 108 }] })`);
  await sleep(2500);
  killed++;
  app.kill();
  await ended(app, 10e3);
  powershell("-List").split(", ").filter(Boolean).forEach((x) => { try { process.kill(+x.split(" ").pop()); } catch {} });
  await sleep(1500);
  app = start();
  page = await attach("main window", isMain);
  await page.until("the library", 30e3, 'typeof S === "object" && !!S.settings && S.clips.length > 0 && PLUG.ready');
  const offer = await page.until("the offer", 10e3, 'document.querySelector("#shot-done")?.textContent').catch(() => "");
  check("12. after a crash Glint offers the edit", /Unsaved screenshot edit/.test(offer), offer);
  await editShot(big.id);
  check("12. and it is there with every layer", (await page.run("SE.doc.layers.length")) === 2 && (await page.run("SE.dirty")));
  await page.run("(async () => { await SE.auto.drop(); closeClip(); })()");
}

async function theShotPreview() {
  const list = await page.run('invoke("shot_text_languages")');
  await editShot("a4a4a4a4");
  const read = await page.run(`(async () => {
    const copy = navigator.clipboard.writeText;
    navigator.clipboard.writeText = async () => {};
    try {
      SE.set({ ...SE.doc, layers: [{ id: "b", type: "rect", x: 0, y: 0, w: 1280, h: 300, fill: "#ffffff" }, { id: "t", type: "text", text: "Hello Glint 12345", px: 60, font: "", color: "#111111", align: "left", x: 60, y: 90, w: 700, h: 72 }] });
      await SE.reader.read({ x: 20, y: 40, w: 1000, h: 180 });
      const text = SE.reader.text, note = SE.reader.note;
      SE.reader.lang = "zu-ZA";
      await SE.reader.read({ x: 20, y: 40, w: 1000, h: 180 });
      return { text, note, missing: SE.reader.note };
    } finally { navigator.clipboard.writeText = copy; }
  })()`);
  check("13. Windows reads the text in a picture", list.length ? /hello\s*glint\s*12345/i.test(read.text) : /not installed/.test(read.note), `languages: ${list.map((l) => l.tag).join(", ") || "none"}; read: ${read.text || read.note}`);
  check("13. a language that is missing is named plainly", /not installed/.test(read.missing), read.missing);
  await page.run("(async () => { await SE.auto.drop(); closeClip(); })()");

  await page.run('(() => { S.settings.keybinds = [{ id: "kb-test", key: "F14", ctrl: false, shift: false, alt: false, win: false, action: "screenshot", seconds: 0, monitor: -1 }]; saveSettings(); })()');
  await sleep(1500);
  const isPreview = (t) => /\/shotpop\.html/.test(t.url), windows = () => JSON.parse(powershell("-Windows", String(app.pid)));
  const game = await page.run('invoke("get_status").then((s) => (s.game && s.game !== "Desktop" ? "yes" : ""))');
  const was = windows(), count = await page.run("S.clips.length");
  powershell("-PressKey", "125");
  await until("the screenshot", 20e3, () => page.run(`S.clips.length > ${count}`));
  const t = await until("the preview", 10e3, () => open(isPreview)).catch(() => null);
  if (!t) return check("13. the corner preview comes up", !!game, game ? "a game is running on this PC, so none is right" : "none came up, and Glint sees no game");
  const pop = await new Page("preview").open(t.webSocketDebuggerUrl);
  const size = await pop.until("its picture", 10e3, 'document.querySelector("#sp img")?.naturalWidth');
  await sleep(300);
  const now = windows(), mine = now.windows.find((x) => !was.windows.some((y) => y.h === x.h));
  check("13. the corner preview comes up with the picture", size > 0 && !!mine, mine ? `${mine.w}x${mine.ht} at ${mine.x},${mine.y}` : "no window of it");
  check("13. it leaves the focus where it was", now.front === was.front && now.front !== mine?.h);
  check("13. it can not take the focus, stays on top and is left out of captures", !!mine && (mine.ex & 0x08000000) !== 0 && (mine.ex & 8) !== 0 && mine.affinity === 0x11, mine ? `style ${mine.ex.toString(16)}, affinity ${mine.affinity.toString(16)}` : "");
  const since = Date.now();
  await until("the preview to go", 15e3, async () => !(await open(isPreview)));
  check("13. it goes away by itself", true, `${((Date.now() - since) / 1000).toFixed(1)} s later`);

  const shots = await page.run("S.clips.length");
  powershell("-PressKey", "125");
  await until("the second screenshot", 20e3, () => page.run(`S.clips.length > ${shots}`));
  const next = await until("the second preview", 10e3, () => open(isPreview)), pop2 = await new Page("preview").open(next.webSocketDebuggerUrl);
  await pop2.until("its picture", 10e3, 'document.querySelector("#sp img")?.naturalWidth');
  await pop2.click('.sp-row [data-sp="edit"]');
  const edits = await page.until("the editor", 15e3, "!!SE?.env.src && SE.clip.id === S.clips.at(-1).id").catch((e) => e.message);
  check("13. Edit opens that screenshot in the editor", edits === true, String(edits));
  await page.run("closeClip()");
  await page.run("(() => { S.settings.keybinds = []; saveSettings(); })()");
}

/** The number drawn into every picture of `file` in the 16 fields of `rect` (parts of the picture), in ms, and when each picture is shown. */
function evenness(file, rect, fps) {
  const { width: W, height: H } = probe(file), crop = `crop=${Math.round(rect.w * W)}:${Math.round(rect.h * H)}:${Math.round(rect.x * W)}:${Math.round(rect.y * H)}`;
  const raw = execFileSync(ffmpeg, ["-v", "error", "-i", file, "-map", "0:v:0", "-vf", `${crop},scale=16:1:flags=area,format=gray`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"], { maxBuffer: 64e6 });
  const at = execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { encoding: "utf8" }).split(/[\r\n,]+/).filter(Boolean).map((x) => x * 1000).sort((a, b) => a - b);
  const shown = [];
  let top = 0, last = -1;
  for (let i = 0; i + 16 <= raw.length; i += 16) { let v = 0; for (let b = 0; b < 16; b++) if (raw[i + b] > 127) v |= 1 << b; if (v < last - 30000) top += 65536; last = v; shown.push((v + top) / 8); }
  const want = 1000 / fps, use = shown.slice(fps, -5), steps = use.slice(1).map((x, i) => x - use[i]), stamps = at.slice(fps + 1, -5).map((x, i) => x - at[fps + i]);
  const mean = (l) => l.reduce((a, x) => a + Math.abs(x - want), 0) / Math.max(1, l.length), most = (l) => Math.max(0, ...l.map((x) => Math.abs(x - want)));
  const r = { rate: (at.length - 1) / ((at[at.length - 1] - at[0]) / 1000), repeated: steps.filter((x) => x < 0.5).length, steps: steps.length, off: mean(steps), most: most(steps), stampOff: mean(stamps), stampMost: most(stamps) };
  r.text = `${r.rate.toFixed(1)} a second, ${W}x${H}, repeated ${r.repeated} of ${r.steps}; the movement is ${r.off.toFixed(2)} ms from even (most ${r.most.toFixed(1)}), the times ${r.stampOff.toFixed(2)} (most ${r.stampMost.toFixed(1)})`;
  return r;
}
/** Real recordings and a clip of something that changes at every refresh, and a window that stands still under a video. */
async function theEvenPictures() {
  const setUp = async (settings, sources, fps, more = {}) => {
    await page.run(`(async () => { const r = S.settings.plugins.recording; Object.assign(r, ${JSON.stringify({ source: "monitor", source_picked: true, height: 1080, fps: 60, pause_clips: "keep", mix: { desktop: { on: false }, mic: { on: false }, game: { on: false }, discord: { on: false }, apps: [], inputs: [] }, scene_live: "g", scenes: [{ id: "g", name: "G", sources }], ...settings })}); r.rec = { ...(r.rec || {}), video: "own", format: "mp4", height: 0, fps: ${fps}, ...${JSON.stringify(more)} }; await invoke("save_settings", { settings: S.settings }); })()`);
    await page.run("setTimeout(() => location.reload(), 50)");
    await sleep(2500);
    page = await attach("main window", isMain, 30e3);
    await page.until("the plugins", 25e3, 'typeof PLUG !== "undefined" && PLUG.ready');
    await page.run('goPage("p:recording:record")');
    await page.until("the record button", 15e3, `!!document.querySelector('[data-pact="rec-start"]')`);
    await page.run(`(() => { const c = document.createElement("canvas"); c.id = "test-moves"; c.width = 512; c.height = 64; c.style.cssText = "position:fixed;left:20px;bottom:20px;z-index:99999;pointer-events:none"; document.body.append(c); const g = c.getContext("2d"), t0 = performance.now(); const f = (t) => { if (!c.isConnected) return; const n = Math.round((t - t0) * 8); for (let i = 0; i < 16; i++) { g.fillStyle = n >> i & 1 ? "#fff" : "#000"; g.fillRect(i * 32, 0, 32, 64); } requestAnimationFrame(f); }; requestAnimationFrame(f); })()`);
    await sleep(1500);
  };
  const place = () => page.run('(() => { const b = document.querySelector("#test-moves").getBoundingClientRect(), k = devicePixelRatio; return { x: b.left, y: b.top, w: 512, h: 64, iw: innerWidth, ih: innerHeight, sx: screenX, sy: screenY, sw: screen.width, sh: screen.height, k }; })()');
  const screen = [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true }], text = { id: "t", type: "text", text: "x", x: 0.9, y: 0.05, w: 0.05, h: 0.05, visible: true };
  const onScreen = (p) => ({ x: (p.sx + p.x) / p.sw, y: (p.sy + p.y) / p.sh, w: p.w / p.sw, h: p.h / p.sh });
  // Windows of the test's own, so that no window of the owner is captured: one shows a number that goes up 240 times a second, one a single picture.
  const window = async (title, picture) => {
    const p = spawn(path.join(FF, "ffplay.exe"), ["-hide_banner", "-loglevel", "error", "-an", "-x", "640", "-y", "360", "-left", "60", "-top", "60", "-window_title", title, "-f", "lavfi", "-i", picture], { cwd: WORK, stdio: "ignore" });
    fs.appendFileSync(PIDS, `${p.pid}\n`);
    const w = await until(`the window "${title}"`, 10e3, async () => (await page.run('invoke("plugin_windows")')).find((x) => /^ffplay/i.test(x.exe) && x.title === title));
    return { p, set: { source: "window", window_hwnd: w.hwnd, window_exe: w.exe, window_title: w.title } };
  };
  const moving = await window("it moves", "color=s=16x1:r=240,format=gray,geq=lum='255*mod(floor(floor(N*33.3333)/pow(2,X)),2)',scale=512:64:flags=neighbor,pad=640:360:64:148"), inWindow = () => ({ x: 64 / 640, y: 148 / 360, w: 512 / 640, h: 64 / 360 });
  const ways = [["the screen", {}, screen, 60, onScreen], ["the screen", {}, screen, 120, onScreen], ["the screen in a scene", {}, [...screen, text], 60, onScreen]];
  ways.push(["a window", moving.set, screen, 60, inWindow], ["a window", moving.set, screen, 120, inWindow], ["a window in a scene", moving.set, [...screen, text], 60, inWindow]);
  for (const [name, settings, sources, fps, rect] of ways) {
    await setUp(settings, sources, fps);
    const { file } = await record(8), r = evenness(file, rect(await place()), fps);
    note(`EVEN ${fps} ${name}: ${r.text}`);
    check(`40. ${name} at ${fps}: every picture is there and moves evenly`, r.rate > fps * 0.97 && r.repeated < r.steps * 0.03 && r.off < (rect === inWindow ? 400 : 250) / fps, r.text);
  }
  moving.p.kill();
  for (const l of logText().split("\n").filter((x) => /'s stream: .* fps, showing|slower, sure way|gives no picture/.test(x)).slice(-8)) note(l.slice(0, 220));
  await setUp({}, screen, 60);
  await setClipping(true);
  await page.until("7 seconds in the buffer", 40e3, 'invoke("get_status").then((s) => s.buffer_secs >= 7 && s)');
  const had = await page.run("S.clips.map((c) => c.id)");
  await page.run('invoke("clip_now", { seconds: 5 })');
  const clip = await until("the clip in the library", 20e3, () => page.call((ids) => S.clips.find((x) => !ids.includes(x.id)), had));
  const c = evenness(clip.path, onScreen(await place()), 60);
  note(`EVEN 60 clip: ${c.text}`);
  check("40. a clip: every picture is there, moves evenly and has an even time", c.rate > 57 && c.repeated < c.steps * 0.03 && c.stampOff < 1, c.text);
  await setClipping(false);

  for (const [name, src] of [["Desktop Duplication as in 2.7.7", "ddagrab=output_idx=0:framerate=60"], ["Desktop Duplication at every refresh", "ddagrab=output_idx=0:framerate=660,fps=60"], ["Graphics Capture at every refresh", "gfxcapture=monitor_idx=0:max_framerate=1000,fps=60"]]) {
    const p = spawn(ffmpeg, ["-v", "error", "-nostdin", "-filter_complex", `${src}[v]`, "-map", "[v]", "-t", "9", "-f", "null", "-"], { stdio: "ignore", windowsHide: true });
    const use = [];
    for (let i = 0; i < 7; i++) { await sleep(1000); try { use.push(execFileSync("nvidia-smi", ["--query-gpu=utilization.gpu,utilization.memory", "--format=csv,noheader,nounits"], { encoding: "utf8" }).trim().split(/, */).map(Number)); } catch { break; } }
    await new Promise((r) => (p.exitCode !== null ? r() : p.on("exit", r)));
    const mean = (k) => (use.slice(1).reduce((a, x) => a + x[k], 0) / Math.max(1, use.length - 1)).toFixed(1);
    note(`CARD ${name}: ${use.length ? `graphics card ${mean(0)} %, its memory ${mean(1)} %` : "nvidia-smi does not answer"}`);
  }

  const still = await window("stands still", "color=c=0x406080:s=640x360:r=10:d=1");
  await sleep(2500);
  const film = path.join(WORK, "moves.mp4");
  ff("-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", film);
  await setUp(still.set, [...screen, { id: "v", type: "video", file: film, name: "moves", loop: true, sound: false, x: 0, y: 0, w: 0.25, h: 0.25, aw: 320, ah: 180, visible: true }], 60);
  const { file } = await record(8), secs = execFileSync(ffmpeg, ["-v", "error", "-i", file, "-map", "0:v:0", "-vf", "crop=iw/4:ih/4:0:0,scale=160:90:flags=area", "-f", "framemd5", "-"], { encoding: "utf8", maxBuffer: 64e6 }).split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").map((x) => x.trim()));
  const different = new Set(secs.map((l) => l[5])).size;
  note(`EVEN a video over a window that may stand still: ${secs.length} pictures in 8 s, ${different} different ones of the video`);
  check("40. a video goes on over a window that stands still", secs.length > 380 && different > 100, `${secs.length} pictures, ${different} different`);
  const blue = colours(ff("-ss", "3", "-i", file, "-frames:v", "1", "-vf", "scale=160:90", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"), 160, 90, [[0.7, 0.7]])[0];
  check("40. and the window shows its only picture", near(blue, [0x40, 0x60, 0x80]), blue.join(","));
  fs.unlinkSync(file);
  await setUp(still.set, screen, 60);
  const alone = await record(4), a = probe(alone.file);
  check("40. a recording of that window alone is a whole file", a.secs > 3 && a.frames > a.secs * 55, `${a.secs.toFixed(2)} s, ${a.frames} frames`);
  execFileSync("pwsh", ["-NoProfile", "-Command", `Add-Type -Namespace A -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'; [void][A.W]::ShowWindow([IntPtr]${still.set.window_hwnd}, 6)`]);
  await sleep(1000);
  const small = await record(4), m = probe(small.file);
  check("40. a minimised window does not keep a recording from starting", m.secs > 3 && m.frames > m.secs * 55, `${m.secs.toFixed(2)} s, ${m.frames} frames`);
  still.p.kill();
}

/** encoder-lab.js on this PC: 41 is NVENC, 42 the rest. */
const theLab = (only) => async () => {
  const work = path.join(WORK, "lab");
  fs.mkdirSync(work, { recursive: true });
  try { await require("./encoder-lab.js").lab({ ff: FF, work, only, note, check: (name, ok, detail) => check(`41. ${name}`, ok, detail) }); } finally { fs.rmSync(work, { recursive: true, force: true }); }
};
const theNvidiaLab = theLab(["nvenc", "rec"]), theOtherLab = theLab(["amf", "x264", "colour", "cards"]);
/** Recordings with an encoder that the screen's card does not have: the pictures go through the memory, or the processor takes over. */
async function theOtherCard() {
  for (const [encoder, codec] of [["auto", "h264"], ["nvenc", "h264"], ["amf", "h264"], ["amf", "hevc"], ["qsv", "h264"]]) {
    await page.run(`(async () => { const r = S.settings.plugins.recording; Object.assign(r, ${JSON.stringify({ source: "monitor", source_picked: true, height: 1080, fps: 60, encoder: "auto", pause_clips: "keep", mix: { desktop: { on: false }, mic: { on: false }, game: { on: false }, discord: { on: false }, apps: [], inputs: [] }, scene_live: "g", scenes: [{ id: "g", name: "G", sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true }] }] })}); r.rec = { video: "own", format: "mp4", height: 0, fps: 60, encoder: "${encoder}", codec: "${codec}" }; await invoke("save_settings", { settings: S.settings }); })()`);
    await page.run("setTimeout(() => location.reload(), 50)");
    await sleep(2500);
    page = await attach("main window", isMain, 30e3);
    await page.until("the plugins", 25e3, 'typeof PLUG !== "undefined" && PLUG.ready');
    await page.run('goPage("p:recording:record")');
    await page.until("the record button", 15e3, `!!document.querySelector('[data-pact="rec-start"]')`);
    await sleep(500);
    const had = logText().length, { file } = await record(7);
    const got = JSON.parse(execFileSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,color_space,color_range,nb_frames,duration", "-of", "json", file], { encoding: "utf8" })).streams[0];
    const light = execFileSync(ffmpeg, ["-v", "error", "-ss", "3", "-i", file, "-frames:v", "1", "-vf", "scale=1:1:flags=area,format=gray", "-f", "rawvideo", "-"])[0], said = logText().slice(had).split("\n").filter((l) => /'s stream|encoder/.test(l)).map((l) => l.slice(0, 260));
    note(`OTHER ${encoder} ${codec}: ${JSON.stringify(got)}, mean ${light}`);
    for (const l of said) note(`     ${l}`);
    check(`43. ${encoder}, ${codec}: the recording is there with every picture`, got.codec_name === codec && got.nb_frames / got.duration > 57 && +got.duration > 5, `${got.nb_frames} pictures in ${got.duration} s`);
    fs.unlinkSync(file);
  }
}

/** Streamlabs' own site in the preview and in the stream's copy: a link nobody has, which Glint has to name once a test is asked for. */
async function theWidgets() {
  const src = { id: "wid", type: "web", label: "Alert box", url: `https://streamlabs.com/alert-box/v3/${"0".repeat(40)}`, pw: 800, ph: 600, css: "", x: 0, y: 0, w: 0.4, h: 0.4, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
  await page.run(`(async () => { const r = S.settings.plugins.recording; Object.assign(r, ${JSON.stringify({ source: "monitor", source_picked: true, scene_live: "g", scene_edit: "g", scenes: [{ id: "g", name: "G", sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true }, src] }] })}); await invoke("save_settings", { settings: S.settings }); })()`);
  await page.run("setTimeout(() => location.reload(), 50)");
  await sleep(2500);
  page = await attach("main window", isMain, 30e3);
  await page.until("the plugins", 25e3, 'typeof PLUG !== "undefined" && PLUG.ready');
  await page.run('goPage("p:recording:record")');
  await page.until("the widget on the preview", 15e3, `!!document.querySelector(".st-stage iframe.st-webpg")`);
  await sleep(6000);
  await page.run(`PLUG.defs.get("recording").def.onAct("wid-test", Object.assign(document.createElement("button"), {}), PLUG.defs.get("recording").ctx)`);
  const said = await page.until("Glint's word about it", 8000, `(document.querySelector("#flash")?.textContent || "").trim()`).catch(() => "");
  check("48. the preview's copy of a widget answers", /no longer valid/.test(said), said);
  await page.run(`invoke("web_source_open", { id: "wid", url: ${JSON.stringify(src.url)}, width: 800, height: 600, css: "" })`);
  await sleep(6000);
  const copy = await page.run('invoke("web_source_test", { id: "wid", ask: { event: { type: "follow", message: [{ name: "Glint" }] } } })');
  check("48. and so does the stream's copy", copy === "dead", JSON.stringify(copy));
  await page.run('invoke("web_source_close", { keep: [] })');
}

/** Asked for again and again while its window is being made, as a double click or a hotkey does. Two windows of one name break each other. */
async function theOpenings() {
  process.kill(app.pid); killed++;
  await ended(app, 8000);
  await sleep(1500);
  app = start();
  for (let i = 0; i < 10; i++) { await sleep(100); start(); }
  page = await attach("main window", isMain, 40e3);
  await sleep(6000);
  const all = (await pages()).filter(isMain);
  check("50. asked for ten times while it starts, Glint has one window", all.length === 1, `${all.length}`);
  const each = [];
  for (const [i, t] of all.entries()) each.push(await new Page(`window ${i + 1}`).open(t.webSocketDebuggerUrl));
  if (each.length > 1) {
    // Pages that do not answer: Glint then closes the window it knows.
    for (const p of each) { await p.send("Debugger.enable"); await p.send("Debugger.pause"); }
    await windowsClose();
    await sleep(8000);
    for (const p of each) await Promise.race([p.send("Debugger.disable"), sleep(2000)]).catch(() => {});
  }
  for (const [i, p] of each.entries()) {
    const said = await Promise.race([p.run('invoke("get_state").then(() => "works", (e) => String(e))'), sleep(5000).then(() => "no answer")]).catch((e) => e.message);
    check(`50. window ${i + 1} of ${each.length} works`, said === "works", said);
  }
  await page.until("the library", 20e3, "!!S.settings && S.clips.length > 0 && PLUG.ready");
}

/** A project as long as players make them: 1080p at 120 fps, clips of very different lengths, each zoomed. A white frame around every picture shows when the zoom is gone. */
async function theBigProject() {
  const dir = path.join(WORK, "Big"), LENS = [12, 2.5, 6, 3.1, 9], HUES = [0, 70, 140, 210, 280];
  fs.mkdirSync(dir, { recursive: true });
  const base = LENS.map((secs, i) => {
    const f = path.join(dir, `base${i}.mp4`), args = (enc) => ["-f", "lavfi", "-i", `testsrc2=s=1920x1080:r=120:d=${secs}`, "-f", "lavfi", "-i", `sine=f=${300 + i * 90}:r=48000:d=${secs},volume=${QUIET * 8}`, "-vf", `hue=h=${HUES[i]},drawbox=0:0:1920:1080:white:60`, ...enc, "-g", "240", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", f];
    try { ff(...args(["-c:v", "h264_nvenc", "-preset", "p4", "-b:v", "40M", "-maxrate", "60M"])); } catch { ff(...args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "20"])); }
    return f;
  });
  const many = (count, name) => Array.from({ length: count }, (_, k) => { const f = path.join(dir, `${name} ${String(k + 1).padStart(2, "0")}.mp4`); try { fs.linkSync(base[k % 5], f); } catch { fs.copyFileSync(base[k % 5], f); } return f; });
  await page.run(`(() => { if (S.open) closeClip(); window.__made = 0; const Was = Image; window.Image = class extends Was { constructor(...a) { super(...a); __made++; } }; window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) __long.push(e.duration); }).observe({ entryTypes: ["longtask"] }); })()`);
  const make = async (name, files) => {
    await page.run(`(async () => { if (S.open) closeClip(); await new Promise((r) => setTimeout(r, 600)); const p = await invoke("create_project", { name: ${JSON.stringify(name)} }); projUpsert(p); projOpen(p.id); })()`);
    await page.until("the empty project", 15e3, "S.player && S.player.editing && !!S.player.model");
    await page.run(`projDropClips(${JSON.stringify(files)})`);
    await page.until(`${files.length} clips in the project`, 60e3, `S.player && S.player.sources && S.player.sources() && S.player.sources().filter((s) => !s.blank).length >= ${files.length} && !!S.player.model`);
  };
  const quiet = async () => { let was = -1, n = 0; const t = Date.now(); while (Date.now() - t < 90e3) { const now = await page.run("__made"); n = now === was ? n + 1 : 0; was = now; if (n >= 6) break; await sleep(500); } return (Date.now() - t) / 1000 - 3; };
  const zoomAll = () => page.run(`S.player.edit("zoom", (m) => { m.canvas = zmNewCanvas({ w: 1920, h: 1080 }); for (const p of m.parts) if (!p.gap) p.zm = { z: 2, cx: 0.5, cy: 0.5 }; })`);
  const tasks = () => page.run(`(() => { const l = __long.splice(0); return { n: l.length, sum: Math.round(l.reduce((a, b) => a + b, 0)), worst: Math.round(Math.max(0, ...l)) }; })()`);

  await make("Small", many(7, "small"));
  await quiet();
  await zoomAll();
  await sleep(500);
  const out = await exported("51. a project of zoomed clips is exported", 7, 7, 120);
  if (out && out.path) {
    const edge = ffbytes(out.path, "crop=40:40:0:ih/2,scale=1:1:flags=area,format=gray"), white = [...edge].filter((v) => v > 215).length;
    check("51. no frame of the export loses the zoom", edge.length > 1000 && white === 0, `${white} of ${edge.length} frames`);
  }

  await tasks();
  await page.run("__made = 0");
  await make("Big", many(50, "clip"));
  const secs = await quiet(), load = await tasks();
  note(`BIG opening 50 clips: pictures for ${secs.toFixed(1)} s, ${await page.run("__made")} loaded, page busy ${load.sum} ms in ${load.n} long tasks, worst ${load.worst} ms`);
  await page.run("__made = 0");
  for (const f of many(3, "late")) { await page.run(`projDropClips([${JSON.stringify(f)}])`); await sleep(2500); }
  const late = await tasks();
  note(`BIG three more, one by one: ${await page.run("__made")} pictures loaded, page busy ${late.sum} ms in ${late.n} long tasks, worst ${late.worst} ms`);
  await zoomAll();
  await sleep(1000); await tasks();
  const run = await page.run(`(async () => {
    const P = S.player, hold = document.querySelector(".e-hold"), gaps = [], q = () => [...document.querySelectorAll(".player video")].map((v) => v.getVideoPlaybackQuality()).reduce((a, x) => [a[0] + x.totalVideoFrames, a[1] + x.droppedVideoFrames], [0, 0]);
    P.seek(0); await new Promise((r) => setTimeout(r, 1200)); P.cutLog.length = 0;
    const a = q(), from = P.time(); let on = true, last = performance.now(), held = 0;
    const f = () => { const n = performance.now(); gaps.push(n - last); last = n; if (hold && !hold.hidden) held++; if (on) requestAnimationFrame(f); };
    P.toggle(); requestAnimationFrame(f); await new Promise((r) => setTimeout(r, 40000)); on = false; const b = q(), to = P.time(); P.stop();
    return { secs: to - from, frames: b[0] - a[0], dropped: b[1] - a[1], held, raf: gaps.length, over33: gaps.filter((x) => x > 33).length, worst: Math.round(Math.max(...gaps.slice(2))), cuts: P.cutLog.map((c) => c.how + c.gapMs + (c.skipMs === undefined ? "" : "+" + c.skipMs)) };
  })()`);
  const busy = await tasks();
  note(`BIG 40 s of playing: ${JSON.stringify(run)}, page busy ${busy.sum} ms in ${busy.n} long tasks, worst ${busy.worst} ms`);
  check("51. the preview plays at full speed over the cuts", run.secs > 38.5, `${run.secs.toFixed(1)} s in 40 s`);
  check("51. the raw picture never stands in for a zoomed one", run.held === 0, `${run.held} of ${run.raf} looks`);
  await page.run("closeClip()");
  fs.rmSync(dir, { recursive: true, force: true });
}
const ffbytes = (file, vf) => ff("-i", file, "-vf", vf, "-f", "rawvideo", "-pix_fmt", "gray", "-");

const STEPS = [[1, theWindow], [10, theMemory], [2, theLibrary], [3, theViewer], [4, theEditor], [11, theMemoryAfterEditing], [13, theShotPreview], [12, theShotEditor], [6, theLibraryWindow], [5, theClosing], [7, theRecording], [8, theBuffer], [18, theRecordButton], [14, theStream], [40, theEvenPictures], [43, theOtherCard], [41, theNvidiaLab], [42, theOtherLab], [48, theWidgets], [50, theOpenings], [51, theBigProject], [9, theExit]];
(async () => {
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  library();
  note(`library made in ${((Date.now() - began) / 1000).toFixed(0)} s`);
  for (const [n, step] of STEPS) {
    if (ONLY ? n !== 1 && n !== 9 && !ONLY.includes(n) : n === 41 || n === 42 || n === 48) continue;
    if (Date.now() > LAST_START && n !== 9) { check(`${n}. ${step.name}`, false, "not run, the time was up"); continue; }
    const t = Date.now();
    try { await step(); } catch (e) {
      check(`${n}. ${step.name}`, false, e.message);
      if (n === 1) break;
      try {
        if (!(await seen())) await reopen();
        note(`page: ${await page.run('JSON.stringify({ page: S.page, open: S.open, editing: !!S.player?.editing, flash: document.querySelector("#flash")?.textContent, confirm: document.querySelector("#confirm")?.textContent, hidden: document.hidden })')}`);
        await page.run('(() => { document.querySelector("#confirm").hidden = true; if (S.open) closeClip(); goPage("library"); })()');
      } catch (e2) { note(`it could not go on: ${e2.message}`); }
    }
    note(`step ${n} took ${((Date.now() - t) / 1000).toFixed(0)} s`);
  }
  const log = logText().split("\n");
  const bad = log.filter((l) => /window: refused|panic:|crash: exception|did not close normally|could not be (saved|made)/.test(l));
  for (let i = 0; i < killed; i++) { const at = bad.findIndex((l) => /did not close normally/.test(l)); if (at >= 0) bad.splice(at, 1); }
  check("1. no error in the page", problems.length === 0, problems.length ? `${problems.length}: ${[...new Set(problems)].slice(0, 12).join(" || ").slice(0, 3000)}` : "");
  check("1. no refused window, panic or crash in glint.log", log.length > 5 && bad.length === 0, bad.length ? bad.join(" || ") : `${log.length} lines`);
  if (warnings.length) note(`console warnings: ${[...new Set(warnings)].slice(0, 12).join(" || ").slice(0, 2000)}`);
  if (failed) { console.log("--- glint.log"); console.log(log.slice(-150).join("\n")); }
  console.log(`${passed} passed, ${failed} failed, ${((Date.now() - began) / 1000).toFixed(0)} s`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { check("the test itself", false, `${e.stack} (DevTools port ${everPort})`); process.exit(1); });
