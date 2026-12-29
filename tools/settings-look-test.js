"use strict";
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const from = process.argv[2] || "HEAD";
let old = from;
if (!fs.existsSync(path.join(from, "ui", "index.html"))) {
  old = fs.mkdtempSync(path.join(os.tmpdir(), "glint-look-"));
  const tar = path.join(old, "old.tar");
  execFileSync("git", ["-C", root, "archive", "-o", tar, from, "ui", "plugins"]);
  execFileSync("tar", ["-xf", "old.tar"], { cwd: old });
}

const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".woff2": "font/woff2" };
const serve = (dir) => new Promise((ready) => {
  const server = http.createServer((req, res) => {
    const file = path.join(dir, decodeURIComponent(req.url.split("?")[0]));
    if (!file.startsWith(path.resolve(dir))) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end()) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }), res.end(data))));
  }).listen(0, "127.0.0.1", () => ready(server));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

async function walk(browser, dir) {
  const server = await serve(path.resolve(dir));
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, userAgent: UA });
  const errors = [], looks = new Map();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date("2026-06-01T12:00:00"));
  await page.addInitScript(() => { Math.random = () => 0.5; });
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length && typeof PLUG === "object" && PLUG.ready);
  await page.evaluate(() => {
    window.__calls = [];
    const core = window.__TAURI__.core, inv = core.invoke.bind(core);
    const skip = ["get_status", "audio_levels", "auto_info", "get_state", "audio_devices"];
    core.invoke = (cmd, args) => { if (!skip.includes(cmd)) window.__calls.push(`${cmd} ${JSON.stringify(args || {})}`); return inv(cmd, args); };
  });
  await sleep(700);

  const look = async (name) => {
    await sleep(450);
    looks.set(name, await page.evaluate(() => {
      const plain = (sel) => {
        const el = document.querySelector(sel).cloneNode(true);
        for (const bar of el.querySelectorAll(".aud-bar *, .mp-pic, canvas, img")) bar.removeAttribute("style");
        for (const pic of el.querySelectorAll("img[src]")) pic.removeAttribute("src");
        return el.innerHTML;
      };
      const calls = window.__calls.splice(0).filter((c) => !/^(monitor_preview|editor_audio_info|clip_preview)/.test(c));
      return [plain("#view"), plain("#side-set"), plain("#confirm"), ...calls].join("\n").replace(/kb-[a-z0-9]{8}/g, "kb-NEW").replace(/127\.0\.0\.1:\d+/g, "HOST").replace(/></g, ">\n<");
    }));
  };
  const open = (p, cat = "") => page.evaluate(([p, cat]) => goPage(p, cat), [p, cat]);
  const set = (values) => page.evaluate((v) => { for (const [k, x] of Object.entries(v)) setPath(S.settings, k, x); render(); }, values);
  const use = (sel, value) => page.evaluate(([sel, value]) => {
    const el = document.querySelector(sel);
    if (!el) return;
    if (value === undefined) return el.click();
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, [sel, value]);
  const search = async (text) => {
    await page.evaluate((v) => { const q = $("#set-q"); q.value = v; q.dispatchEvent(new Event("input", { bubbles: true })); }, text);
  };

  const cats = await page.evaluate(() => setCats().map(([id]) => id));
  for (const cat of cats) { await open("settings", cat); await look(`settings: ${cat}`); }
  await open("recording"); await look("capture");
  await open("keybinds"); await look("keybinds");

  for (const q of ["sound", "monitor", "ffmpeg", "capture", "no such setting", ""]) { await search(q); await look(`search: "${q}"`); }
  await search("folder"); await open("keybinds"); await look("a page after a search");
  await page.evaluate(() => $(".set-back").click()); await look("back to the app");
  await open("settings"); await look("settings again");

  await open("settings", "audio");
  await use('[data-set="sound"]'); await look("clip sound off");
  await use('[data-act="sound-play"]'); await use('[data-act="sfx-try"]'); await look("sounds played");
  await use('[data-set="sound_volume"]', "60"); await look("clip sound volume");
  await use('[data-set="sound_name"]', "custom"); await use('[data-act="sound-pick"]'); await look("a sound file");
  await use('[data-set="shot_sound_name"]', "custom"); await use('[data-act="shot-sound-pick"]'); await look("a screenshot sound file");
  await open("settings", "look");
  await use('[data-act="tag-kind"]'); await look("clip tags");
  await use('[data-act="css-prompt"]'); await look("theme prompt");
  await open("settings", "general");
  await use('[data-set="close_to_tray"]', "false"); await look("quit on close");
  await use('[data-act="pick-dir"]'); await look("clips folder");
  await use('[data-act="sort-games"]'); await look("sort by game");
  await page.keyboard.press("Escape");
  await use("[data-lang]", "ko"); await look("Korean");
  for (const cat of cats) { await open("settings", cat); await look(`Korean settings: ${cat}`); }
  await open("keybinds"); await look("Korean keybinds");
  await open("recording"); await look("Korean capture");
  await use("[data-lang]", "en");
  await page.evaluate(async () => { S.settings.language = glintSetLanguage("en"); await saveSettings(true); });

  await open("recording");
  await use('[data-set="buffer"]', "disk"); await look("buffer on disk");
  await use('[data-act="pick-buffer-dir"]'); await look("buffer folder");
  await use('[data-act="reset-buffer-dir"]'); await look("buffer folder default");
  await use('[data-set="buffer"]', "ram"); await look("buffer in RAM");
  await use('[data-set="bitrate"]', "20"); await look("fixed bitrate");
  await use('[data-set="height"]', "720"); await use('[data-set="fps"]', "30"); await look("resolution and frame rate");
  await use('[data-set="encoder"]', "x264"); await look("the processor as encoder");
  await use('#confirm [data-c="yes"]'); await look("the processor as encoder, confirmed");
  await use('[data-act="rec-use"]'); await look("use recommended");
  await set({ method: "dda", capture_mode: "game" }); await look("game mode, desktop duplication");
  await page.evaluate(() => { S.status.error = "test error"; S.status.encoder_note = "test note"; render(); }); await look("capture problems");

  await open("keybinds");
  await use('[data-act="kb-add"]'); await look("a new keybind");
  await page.evaluate(() => $$('[data-act="capture"]').at(-1).click()); await look("listening");
  await page.keyboard.press("Control+F9"); await look("a key is set");
  await page.evaluate(() => $$('[data-act="capture"]').at(-1).click());
  await page.evaluate(() => { const k = S.settings.keybinds[0]; window.dispatchEvent(new KeyboardEvent("keydown", { code: k.key, ctrlKey: k.ctrl, shiftKey: k.shift, altKey: k.alt, metaKey: k.win })); });
  await look("a key that is taken"); await use('#confirm [data-c="yes"]'); await look("the key is moved");
  await page.evaluate(() => { const s = $$('[data-kbf="action"]').at(-1); s.value = "tray"; s.dispatchEvent(new Event("change", { bubbles: true })); }); await look("another action");
  await page.evaluate(() => { const s = $('[data-kbf="seconds"]'); s.value = "120"; s.dispatchEvent(new Event("change", { bubbles: true })); }); await look("another length");
  await use('[data-act="kb-del"]'); await look("a keybind removed");
  await use('[data-set="clip_press"]', "hold"); await look("hold to clip");
  await use('[data-set="clip_press"]', "double"); await look("double tap to clip");
  await page.evaluate(() => { S.settings.clip_press = "single"; S.settings.keybinds = [{ id: "t", ctrl: false, shift: false, alt: false, win: false, key: "F9", action: "clip", seconds: 30, monitor: -1 }]; goPage("library"); });
  await page.keyboard.press("F9"); await look("the key in Glint's window");
  await page.evaluate(() => { S.monitors = S.monitors.slice(0, 1); goPage("keybinds"); }); await look("keybinds, one monitor");
  await open("settings", "general"); await look("general, one monitor");
  await page.evaluate(() => { S.store = true; S.startup = "blocked"; S.ffmpeg = ""; render(); }); await look("Store version, no ffmpeg");
  await open("settings", "program"); await look("Store version, updates");

  await page.close();
  server.close();
  return { looks, errors };
}

(async () => {
  const browser = await chromium.launch();
  let failed = 0;
  const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? `\n${extra}` : ""}`); };
  const [before, now] = await Promise.all([walk(browser, old), walk(browser, root)]);
  for (const [name, html] of before.looks) {
    const got = now.looks.get(name);
    let extra = "";
    if (got !== html) {
      const a = html.split("\n"), b = String(got).split("\n"), at = a.findIndex((l, i) => l !== b[i]);
      extra = `  old ${a[at]?.slice(0, 300)}\n  new ${b[at]?.slice(0, 300)}`;
    }
    check(name, got === html && html.length > 500, extra);
  }
  check("no page errors", !before.errors.length && !now.errors.length, [...before.errors, ...now.errors].join(" | "));
  await browser.close();
  if (old !== from) fs.rmSync(old, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed || !before.looks.size ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
