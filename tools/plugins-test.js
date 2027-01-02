const { chromium } = require("playwright");
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const jam = require("./music-jam.js");

const root = path.join(__dirname, "..");
const hasJam = jam.isIn(root);
const PIC = path.join(__dirname, ".plugins-test.png");
const COST = process.argv.includes("--cost");
let failed = 0, checked = 0;
const check = (name, ok, detail = "") => { checked++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// As live_args in ffrun.rs: ffmpeg 9.1 refuses "-thread_queue_size" before an input.
const inputQueue = /^\s*-thread_queue_size.*demuxer/m.test(require("child_process").spawnSync("ffmpeg", ["-hide_banner", "-h", "long"], { encoding: "utf8" }).stdout || "");
const liveArgs = (args) => (inputQueue ? args : args.filter((a, i) => a !== "-thread_queue_size" && args[i - 1] !== "-thread_queue_size"));

function pluginFiles(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
  return { manifest: m, js: fs.readFileSync(path.join(dir, m.ui), "utf8"), css: m.css ? fs.readFileSync(path.join(dir, m.css), "utf8") : "", enabled: true, official: true };
}
const ALL = {
  vertical: pluginFiles(path.join(root, "plugins/official/vertical")),
  subtitles: pluginFiles(path.join(root, "plugins/official/subtitles")),
  stream: pluginFiles(path.join(root, "plugins/official/stream")),
  party: hasJam ? pluginFiles(path.join(root, jam.FOLDER)) : { manifest: JSON.parse(jam.STAND_IN["plugin.json"]), js: jam.STAND_IN["party.js"], css: jam.STAND_IN["party.css"], enabled: true, official: true },
  keystrokes: pluginFiles(path.join(root, "plugins/official/keystrokes")),
};

const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";
async function stSettings(page, tab) {
  if (!(await page.$(".st-set-dlg"))) await page.click('.st-obs-ctl [data-pact="rp-settings"]');
  if (tab) await page.click(`.st-set-tab[data-pane="${tab}"]`);
  await page.waitForSelector(".st-set-pane");
}
async function stClose(page) { if (await page.$(".st-modal")) await page.click('.st-dlg [data-pact="rp-close"]'); }
async function stAdd(page, act) {
  await stClose(page);
  await page.click('.st-obs-tools [data-pact="rp-add"]');
  await page.click(`.st-add-list [data-pact="${act}"]`);
}

async function open(browser, ids, errors, ua = WIN_UA, viewport = { width: 1400, height: 900 }) {
  const ctx = await browser.newContext({ viewport, userAgent: ua });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource|ERR_|Not allowed to load local resource/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => { const st = document.createElement("style"); st.textContent = "#polls-card { display: none !important; }"; document.head.append(st); }));
  await page.addInitScript(() => {
    const MOVED = ["source", "source_picked", "window_hwnd", "window_exe", "window_title", "monitor", "height", "fps", "bitrate", "encoder", "audio", "mix", "preview", "camera_access", "scene", "scenes", "scene_live", "scene_edit", "transition", "rec"];
    window.__stSet = (o) => { for (const [k, v] of Object.entries(o)) (MOVED.includes(k) ? S.settings.plugins.recording : (S.settings.plugins.stream ||= {}))[k] = v; };
    window.__stSrc = () => { const s = S.settings.plugins.recording; return s.scenes.find((x) => x.id === s.scene_live).sources; };
  });
  await page.goto("http://127.0.0.1:4173/ui/index.html");
  await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready);
  await page.evaluate((plugs) => {
    localStorage.setItem("glint.mockPlugins", JSON.stringify(plugs));
    localStorage.setItem("glint.seenVersion", S.version);
    localStorage.setItem("glint.tourDone", "1");
  }, Object.fromEntries(ids.map((id) => [id, ALL[id]])));
  await page.reload();
  await page.waitForFunction((n) => typeof PLUG !== "undefined" && PLUG.ready && PLUG.defs.size === n && S.settings, ids.length + 1);
  await page.evaluate(() => { (S.settings.plugins.recording ||= {}).pause_clips = "keep"; });
  return page;
}
/** The arguments of a feed as they run here: any capture in place of Glint's, and the encoders on the processor as Glint swaps them. */
function runFeed(spec, capture, frames, ...more) {
  let args = [...spec.feed];
  for (const s of spec.on_cpu || []) { const at = args.findIndex((_, i) => s.from.every((x, k) => args[i + k] === x)); if (at >= 0) args.splice(at, s.from.length, ...s.to); }
  args = liveArgs(args).map((a) => a.replace("{source}", capture).replace(/\{t0\}/g, String(Date.now() * 1000)).replace(/\{kbps(?:@\d+)?:(\d+)\}/g, "$1"));
  const out = args.findIndex((a, i) => a === "-f" && args[i + 1] === "mpegts");
  return require("child_process").spawnSync("ffmpeg", ["-y", ...args.slice(0, out), "-frames:v", String(frames), ...more], { encoding: "utf8", timeout: 90000 });
}
/** Which encoder a recording and a stream take, what they ask of it, and what is ready for when it fails. */
async function encoderTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (fn, arg) => page.evaluate(fn, arg);
  const set = (o) => S_((o) => { __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, camera_access: "allow", encoder: "auto", transition: "cut", scenes: null, rec: null, ...o }); saveSettings(true); }, o);
  const spec = (withRec) => S_((r) => { const G = window.GlintStudio; if (!r) return G.spec(); G.ctx.s.rec = { ...(G.ctx.s.rec || {}), auto: true }; return G.spec(); }, withRec);
  const has = (args, ...pair) => args.some((a, i) => pair.every((p, k) => args[i + k] === p));
  await S_(() => { window.__mockTested = "amf"; });
  await set({});
  await S_(() => goPage("p:recording:record"));
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "tested_encoder"), null, { timeout: 5000 }).catch(() => {});
  await sleep(100);
  check("encoder: Auto takes the one that passed Glint's test, not the one of the card's brand", (await spec()).source.encoder === "amf");
  await S_(() => { window.__mockTested = "x264"; });
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockLiveSpec, null, { timeout: 5000 }).catch(() => {});
  const cpu = await S_(() => window.__mockLiveSpec);
  check("encoder: the start of a recording asks once more, and goes with a card that has none", !!cpu && has(cpu.feed, "-c:v:0", "libx264") && !cpu.on_cpu.length, JSON.stringify(cpu && cpu.on_cpu));
  await page.click('.st-obs-ctl [data-pact="rec-stop"]');
  await S_(() => { window.__mockTested = "amf"; });
  await set({ encoder: "nvenc" });
  const nv = await spec();
  check("encoder: one picked by hand is never changed", nv.source.encoder === "nvenc" && has(nv.feed, "-c:v", "h264_nvenc"));
  check("encoder: NVENC spends the bits as in OBS", ["-spatial-aq 1", "-aq-strength 8", "-multipass qres", "-profile high"].every((x) => has(nv.feed, ...x.split(" "))) && has(nv.feed, "-bf", "0"), nv.feed.join(" ").slice(-420));
  check("encoder: the same arguments on the processor are ready", nv.on_cpu.length === 1 && nv.on_cpu[0].encoder === "nvenc" && nv.on_cpu[0].width === 1920 && nv.on_cpu[0].to.includes("libx264") && nv.on_cpu[0].to.join(" ").includes("scenecut=0"), JSON.stringify(nv.on_cpu));
  await set({ encoder: "amf" });
  const amf = await spec();
  check("encoder: AMF keeps to the bitrate, without what makes it send more", ["-rc cbr", "-profile high", "-quality balanced"].every((x) => has(amf.feed, ...x.split(" "))) && !/vbaq|preencode|enforce_hrd/.test(amf.feed.join(" ")), amf.feed.join(" ").slice(-420));
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "glint-enc-")), at = (n) => path.join(dir, n), cp = require("child_process");
  const recorded = async (more) => {
    await set(more);
    const n = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length);
    await page.click('.st-obs-ctl [data-pact="rec-start"]');
    await page.waitForFunction((n) => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length > n, n, { timeout: 5000 }).catch(() => {});
    const feed = await S_(() => window.__mockLiveSpec.feed);
    await page.click('.st-obs-ctl [data-pact="rec-stop"]');
    return feed;
  };
  const [byNv, byAmf] = [await recorded({ encoder: "amf", rec: { encoder: "nvenc" } }), await recorded({ encoder: "nvenc", rec: { encoder: "amf" } })];
  check("encoder: a plain recording is tagged for its own encoder, not for the stream's", has(byNv, "-c:v:0", "h264_nvenc") && has(byNv, "-color_primaries", "bt709") && has(byNv, "-cq:v:0", "22") && has(byNv, "-spatial-aq:v:0", "1") && has(byAmf, "-c:v:0", "h264_amf") && has(byAmf, "-quality:v:0", "balanced") && !byAmf.includes("-color_primaries"), `${byNv.join(" ").slice(-300)} | ${byAmf.join(" ").slice(-300)}`);
  await set({ encoder: "nvenc", rec: { rc: "cbr", kbps: 50000, codec: "hevc", encoder: "amf" } });
  await S_(() => { S.settings.plugins.recording.scenes[0].sources.push({ id: "t", type: "text", text: "x", x: 0.4, y: 0.4, w: 0.1, h: 0.1, visible: true }); });
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction((n) => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length > n, 3, { timeout: 5000 }).catch(() => {});
  const hevc = await S_(() => window.__mockLiveSpec);
  check("encoder: a recording in HEVC stays one on the processor", hevc.on_cpu.length === 1 && hevc.on_cpu[0].encoder === "amf" && hevc.on_cpu[0].to.includes("libx265"), JSON.stringify(hevc.on_cpu));
  const ran = runFeed(hevc, "testsrc2=s=1920x1080:r=60,format=bgra", 5, "-f", "mpegts", at("hevc.ts"));
  const tags = (cp.spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,color_space,color_range", "-of", "csv=p=0", at("hevc.ts")], { encoding: "utf8" }).stdout || "").trim().split(/\r?\n/)[0];
  check("encoder: ffmpeg runs a scene made for the card on the processor, in the same colours", ran.status === 0 && tags === "hevc,tv,bt709", `${tags} ${(ran.stderr || "").trim().slice(-200)}`);
  await page.click('.st-obs-ctl [data-pact="rec-stop"]');
  await S_(() => goPage("p:stream:stream"));
  await page.waitForSelector('.st-obs[data-mode="stream"]');
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.GlintStudio.status().running, null, { timeout: 5000 }).catch(() => {});
  await sleep(900);
  await S_(() => { const G = window.GlintStudio; G.run().live.on_cpu = "NVIDIA NVENC"; G.ctx.render(); });
  check("encoder: the page says when the processor stands in for the card", /NVIDIA NVENC did not start, so the processor does its work/.test(await page.textContent(".st-obs-status")), await page.textContent(".st-obs-status"));
  check("encoder: no errors", errors.length === 0, errors.join(" | "));
  fs.rmSync(dir, { recursive: true, force: true });
  await page.context().close();
}

/** What a player of 2.7.7 is told once, and a plugin's own words before the app's. */
async function toldTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (fn, arg) => page.evaluate(fn, arg);
  const note = /Monitoring plays only videos and alerts now/, flash = () => page.textContent("#flash").catch(() => "");
  const recorded = async (mix) => {
    await S_((mix) => { const r = S.settings.plugins.recording; Object.assign(r, { source_picked: true, encoder: "x264" }); Object.assign((r.mix ||= {}), mix); saveSettings(true); goPage("p:recording:record"); document.querySelector("#flash").textContent = ""; }, mix);
    await page.waitForSelector('.st-obs-ctl [data-pact="rec-start"]');
    await sleep(200);
    await page.click('.st-obs-ctl [data-pact="rec-start"]');
    await page.waitForSelector('.st-obs-ctl [data-pact="rec-stop"]', { timeout: 5000 }).catch(() => {});
    await sleep(200);
    const said = await flash();
    await page.click('.st-obs-ctl [data-pact="rec-stop"]');
    await sleep(200);
    return said;
  };
  const mic = (mon) => ({ desktop: { on: true, vol: 100 }, mic: { on: true, vol: 100, mon }, monitor: { device: "", vol: 100 } });
  check("told: nobody who monitors nothing is told", !note.test(await recorded(mic(false))));
  const first = await recorded(mic(true));
  check("told: who listened to a microphone on the recorded output is told that it is silent there now", note.test(first), first);
  check("told: once", !note.test(await recorded(mic(true))));
  await page.click('.st-obs-ctl [data-pact="studio"]').catch(() => {});
  await S_(() => { glintLang = "ko"; glintAddLanguage("ko", "한국어", { Mono: "흑백" }); S.settings.plugins.recording.mix.mic.on = true; render(); });
  await page.click('.st-strip [data-pact="fx-open"][data-k="mic"]');
  const words = await page.textContent(".st-fx");
  check("told: a plugin's own word goes before the app's, which means another thing", words.includes("모노") && !words.includes("흑백"), words.slice(0, 80));
  check("told: no errors", !errors.length, errors.join(" | "));
  await page.context().close();
}

async function stillTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (fn, arg) => page.evaluate(fn, arg), cp = require("child_process");
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "glint-still-")), at = (n) => path.join(dir, n);
  cp.spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=640x360,format=rgba,geq=r=255:g=X/3:b=0:a=255*lt(X\\,320)", "-frames:v", "1", at("frame.png")]);
  await S_(() => { __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", scenes: null }); goPage("p:recording:record"); });
  await S_((file) => { S.settings.plugins.recording.scenes[0].sources = [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true }, { id: "i", type: "image", file, name: "frame", x: 0, y: 0, w: 1, h: 1, visible: true }]; }, at("frame.png"));
  const still = await S_(() => window.GlintStudio.spec()), graph = still.feed[still.feed.indexOf("-filter_complex") + 1];
  check("still: a picture is read once", !still.feed.includes("-loop") && !still.feed.includes("-framerate") && /overlay=[^;]*eof_action=repeat/.test(graph), graph.slice(0, 600));
  const shown = runFeed(still, "color=white:s=1920x1080:r=60,format=bgra", 150, "-f", "mpegts", at("still.ts"));
  const last = cp.spawnSync("ffmpeg", ["-v", "error", "-i", at("still.ts"), "-vf", "crop=2:2:400:500,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-"], { maxBuffer: 1 << 24 }).stdout;
  check("still: and stays to the end", shown.status === 0 && last.length === 150 * 12 && last[last.length - 12] > 200 && last[last.length - 10] < 60, `${last.length / 12} pictures, the last ${[...last.subarray(-12, -9)]} ${(shown.stderr || "").trim().slice(-200)}`);
  check("still: the screen under a scene is not turned into a see-through picture first", !graph.includes("yuva420p"), graph.slice(0, 200));
  check("still: no errors", errors.length === 0, errors.join(" | "));
  fs.rmSync(dir, { recursive: true, force: true });
  await page.context().close();
}

async function bitrateTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => { __stSet({ key: "", service: "twitch", dests: { twitch: { on: true, key: "live_999" }, kick: { on: true, key: "k" }, youtube: { on: true, key: "y" } }, source_picked: true, bitrate: 15000 }); saveSettings(true); goPage("p:stream:stream"); });
  await page.waitForSelector(".st-obs");
  await stSettings(page, "stream");
  const over = () => S_(() => document.querySelector('[data-pact^="bitrate-"]')?.parentNode.textContent || ""), use = () => page.click('[data-pact^="bitrate-"]', { timeout: 3000 }).catch(() => {});
  const set = (kbps) => S_((n) => { S.settings.plugins.recording.bitrate = n; window.GlintStudio.ctx.render(); }, kbps);
  check("bitrate: more than Twitch takes is told where the sites are chosen", /Twitch recommends up to 6000 kbps\. You send 15000/.test(await over()), await over());
  check("bitrate: the upload that all sites need together counts it", /needs about 45\.5 Mbps/.test(await page.textContent(".st-sites-sum")), await page.textContent(".st-sites-sum"));
  await use();
  check("bitrate: one press sets what it takes", (await S_(() => S.settings.plugins.recording.bitrate)) === 6000 && !(await over()));
  await S_(() => { S.settings.plugins.stream.dests.twitch.on = false; });
  await set(9000);
  check("bitrate: Kick has its own limit, YouTube takes it all", /Kick takes up to 8000 kbps\. You send 9000/.test(await over()), await over());
  await S_(() => { S.settings.plugins.stream.dests.kick.on = false; });
  await set(9000);
  check("bitrate: nothing is said where it fits", !(await over()));
  check("bitrate: no errors", errors.length === 0, errors.join(" | "));
  await page.context().close();
}
/** Runs in the page: whether the popup over the preview hides what is behind it, and all its parts lie in it, none on another. */
const popupFits = () => {
  const win = document.querySelector(".st-obs-win"), box = win.getBoundingClientRect(), css = getComputedStyle(win), wrong = [];
  const solid = glintCssColor(css.backgroundColor).a === 1;
  const parts = [...win.querySelectorAll(".name, .st-p > span, .range, .range-val, .dd-btn, .switch, button, .st-n, .st-tx, .st-color")].filter((el) => el.checkVisibility()).filter((el, i, all) => !all.some((o) => o !== el && o.contains(el)));
  const at = parts.map((el) => el.getBoundingClientRect());
  at.forEach((a, i) => {
    if (a.left < box.left || a.right > box.right) wrong.push(`${parts[i].className} sticks out`);
    at.slice(i + 1).forEach((b) => { if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) wrong.push(`${parts[i].className} is covered`); });
  });
  return `${solid ? "solid" : "see-through"}, ${wrong.join(", ") || "fits"}`;
};
const act = (page, id, name, data = {}) => page.evaluate(([id, name, data]) => {
  const p = PLUG.defs.get(id), el = document.createElement("button");
  Object.assign(el.dataset, data);
  return p.def.onAct(name, el, p.ctx);
}, [id, name, data]);
async function editor(page, id, tab) {
  await page.evaluate((id) => openClip(id), id);
  await page.waitForFunction(() => S.player && S.player.setEdit, null, { timeout: 15000 });
  await page.evaluate(() => S.player.setEdit(true));
  await page.waitForFunction(() => S.player.model, null, { timeout: 15000 });
  await page.click(`[data-ws-tab="${tab}"]`).catch(() => {});
}
const jsClick = (page, sel) => page.evaluate((sel) => { const el = document.querySelector(sel); if (!el) throw new Error(`no ${sel}`); el.click(); }, sel);
const jsPick = (page, sel, value) => page.evaluate(([sel, value]) => { const el = document.querySelector(sel); if (!el) throw new Error(`no ${sel}`); el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); }, [sel, value]);
const set = (page, id, values) => page.evaluate(([id, v]) => { Object.assign(S.settings.plugins[id], v); }, [id, values]);

async function vertical(browser) {
  const errors = [];
  const page = await open(browser, ["vertical", "subtitles"], errors);
  await page.evaluate(() => goPage("p:vertical:vertical"));
  check("vertical: the page draws", await page.isVisible(".vx-diagram"));
  await page.selectOption('.plug-page select[data-vx="layout"]', "fit");
  check("vertical: picking a layout saves it", (await page.evaluate(() => S.settings.plugins.vertical.layout)) === "fit");
  check("vertical: the fit layout shows zoom and background", await page.isVisible('.plug-page input[data-vx="zoom"]') && await page.isVisible('.plug-page select[data-vx="bg"]'));
  await page.selectOption('.plug-page select[data-vx="layout"]', "fill");
  await page.selectOption('.plug-page select[data-vx="platform"]', "shorts");
  check("vertical: the platform's limit is named", /3:00/.test(await page.textContent(".plug-page")));
  const menu = await page.evaluate(() => { const p = PLUG.defs.get("vertical"); return p.def.clipMenu([p.ctx.clips.get("c2")], p.ctx).map((x) => x.id); });
  check("vertical: the clip menu offers export and open", menu.join() === "export,edit");
  const before = await page.evaluate(() => S.clips.length);
  await page.evaluate(() => { const p = PLUG.defs.get("vertical"); p.def.onClipMenu("export", [p.ctx.clips.get("c2")], p.ctx); });
  await page.waitForFunction((n) => S.clips.length > n, before, { timeout: 15000 }).catch(() => {});
  const made = await page.evaluate(() => { const c = S.clips.find((k) => /vertical/.test(k.title)) || {}; return { title: c.title, call: window.__mockCalls.filter(([c]) => c === "export_clip").pop()?.[1] }; });
  check("vertical: export vertical makes a new clip", /vertical/.test(made.title), made.title);
  check("vertical: with a 9:16 canvas and the preset's cap", made.call?.opts?.canvas?.width === 1080 && made.call?.opts?.canvas?.height === 1920 && made.call?.opts?.max_kbps > 0, JSON.stringify(made.call?.opts?.canvas || {}).slice(0, 80));
  await set(page, "vertical", { layout: "follow" });
  const n2 = await page.evaluate(() => S.clips.length);
  await page.evaluate(() => { const p = PLUG.defs.get("vertical"); p.def.onClipMenu("export", [p.ctx.clips.get("c2")], p.ctx); });
  await page.waitForFunction((n) => S.clips.length > n, n2, { timeout: 60000 }).catch(() => {});
  check("vertical: follow the action exports too", (await page.evaluate(() => S.clips.length)) > n2);
  await set(page, "vertical", { layout: "fill" });
  await editor(page, "c2", "clip");
  await page.waitForSelector('.e-plug[data-plugin="vertical"] [data-pact="apply"]', { state: "attached", timeout: 15000 });
  await jsClick(page, '.e-plug[data-plugin="vertical"] [data-pact="apply"]');
  const cv = await page.evaluate(() => PLUG.ed.byId.vertical.model.canvas);
  check("vertical: make it vertical puts a 1080 x 1920 canvas on the clip", cv && cv.width === 1080 && cv.height === 1920 && cv.pieces.length === 1);
  check("vertical: the section shows export and back", (await page.locator('.e-plug[data-plugin="vertical"] [data-pact="export"], .e-plug[data-plugin="vertical"] [data-pact="off"]').count()) === 2);
  await page.evaluate(() => PLUG.ed.byId.vertical.change((m) => { m.overlays = [...(m.overlays || []), { id: "s1", kind: "text", from: 1, to: 3, x: 0.5, y: 0.85, text: "this is a fairly long subtitle line that needs wrapping", color: "#ffffff", size: 0.05, outline: true, align: "center", tag: "subtitles" }]; }));
  await page.evaluate(() => PLUG.ed.byId.vertical.redraw());
  await jsClick(page, '.e-plug[data-plugin="vertical"] [data-pact="subs"]');
  const sub = await page.evaluate(() => PLUG.ed.byId.vertical.model.overlays.find((o) => o.id === "s1"));
  check("vertical: fit the subtitles wraps them and lifts them above the buttons", sub.text.includes("\n") && sub.y < 0.8 && sub.size === 0.03, JSON.stringify({ y: sub.y, size: sub.size }));
  await jsPick(page, '.e-plug[data-plugin="vertical"] select[data-vx="layout"]', "follow");
  await page.waitForFunction(() => { const c = PLUG.ed.byId.vertical.model.canvas; return !document.querySelector('.e-plug[data-plugin="vertical"] .vx-look') && c && c.pieces[0]; }, null, { timeout: 60000 }).catch(() => {});
  check("vertical: follow in the editor finishes with a note", /crop|action/i.test(await page.textContent('.e-plug[data-plugin="vertical"]')));
  await jsClick(page, '.e-plug[data-plugin="vertical"] [data-pact="off"]');
  check("vertical: back to the clip's own shape", (await page.evaluate(() => PLUG.ed.byId.vertical.model.canvas)) === null);
  check("vertical: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function subtitles(browser) {
  const errors = [];
  const page = await open(browser, ["subtitles"], errors);
  await editor(page, "c2", "overlays");
  await page.waitForSelector('.e-plug[data-plugin="subtitles"] [data-pact="make"]', { state: "attached", timeout: 15000 });
  check("subtitles: the section says what the first run downloads", /download/i.test(await page.textContent('.e-plug[data-plugin="subtitles"]')));
  await jsClick(page, '.e-plug[data-plugin="subtitles"] [data-pact="make"]');
  await page.waitForFunction(() => PLUG.ed.byId.subtitles.texts("subtitles").length > 0, null, { timeout: 60000 }).catch(() => {});
  const lines = await page.evaluate(() => PLUG.ed.byId.subtitles.texts("subtitles"));
  check("subtitles: make subtitles puts lines on the picture", lines.length > 0, `${lines.length} lines`);
  check("subtitles: the lines are listed", (await page.locator('.e-plug[data-plugin="subtitles"] .sub-line').count()) === lines.length);
  const dls = await page.evaluate(() => window.__mockCalls.filter(([c]) => c === "plugin_dl_get").map(([, a]) => a.id));
  check("subtitles: the engine, the voice detector and the model were fetched", ["sherpa", "vad", "model-parakeet"].every((d) => dls.includes(d)), dls.join());
  await jsPick(page, '.e-plug[data-plugin="subtitles"] select[data-sub-set="place"]', "top");
  check("subtitles: place top moves every line up", (await page.evaluate(() => PLUG.ed.byId.subtitles.texts("subtitles").every((o) => o.y < 0.2))));
  await jsClick(page, '.e-plug[data-plugin="subtitles"] [data-pact="color"][data-color="#ffe14d"]');
  check("subtitles: a colour restyles every line", (await page.evaluate(() => PLUG.ed.byId.subtitles.texts("subtitles").every((o) => o.color === "#ffe14d"))));
  const first = lines[0].id;
  await page.evaluate((id) => { const el = document.querySelector(`.sub-text[data-sub-line="${id}"]`); el.focus(); el.value = "Hello there"; el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); }, first);
  check("subtitles: a retyped line takes the new words", (await page.evaluate((id) => PLUG.ed.byId.subtitles.model.overlays.find((o) => o.id === id)?.text, first)) === "Hello there");
  await jsClick(page, `.e-plug[data-plugin="subtitles"] [data-pact="del"][data-id="${first}"]`);
  check("subtitles: a deleted line goes", !(await page.evaluate((id) => PLUG.ed.byId.subtitles.model.overlays.some((o) => o.id === id), first)));
  await jsClick(page, '.e-plug[data-plugin="subtitles"] [data-pact="srt"]');
  await sleep(300);
  const srt = await page.evaluate(() => window.__mockSavedText);
  check("subtitles: save .srt writes the lines with times", !!srt && /^1\n\d\d:\d\d:\d\d,\d{3} --> /.test(srt.text) && srt.name.endsWith(".srt"));
  await jsClick(page, '.e-plug[data-plugin="subtitles"] [data-pact="clear"]');
  check("subtitles: remove all", (await page.evaluate(() => PLUG.ed.byId.subtitles.texts("subtitles").length)) === 0);
  check("subtitles: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function party(browser) {
  if (!hasJam) { console.log(jam.SKIPPED); return; }
  await require("./closed/music-jam-page.js")({ browser, open, check });
}

async function stream(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await set(page, "recording", { camera_access: "allow" });
  await page.evaluate(() => goPage("p:stream:stream"));
  await page.waitForSelector(".st-stage");
  check("stream: the page and its preview draw", await page.isVisible(".st-stage canvas[data-shot]"));
  await page.waitForFunction(shotDrawn, null, { timeout: 5000 }).catch(() => {});
  check("stream: the screen's picture arrives", await page.evaluate(shotDrawn));
  check("stream: the page opens as a studio (preview, scenes, sources, mixer, controls)", (await Promise.all([".st-obs-preview .st-stage", '[data-dock="scenes"] .st-plist', ".st-obs-mix .st-mixer", ".st-obs-ctl"].map((x) => page.$(x)))).every(Boolean));
  const ctl = await page.$$eval(".st-obs-ctl .st-obs-pad button", (b) => b.map((x) => x.textContent.trim()));
  check("stream: controls are Start Streaming, Studio Mode, Settings (no recording)", ctl.join("|") === "Start Streaming|Studio Mode|Settings", ctl.join(" | "));
  check("stream: no Studio / Record / Go live buttons in a page head", !(await page.$(".st-head, .st-rec-btn, .st-go")));
  await page.click('.st-obs-ctl [data-pact="go"]');
  check("stream: Start Streaming with nowhere to go opens Settings on Stream", (await page.getAttribute(".st-set-pane", "data-pane").catch(() => "")) === "stream" && !(await S_(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"))));
  const tabs = await page.$$eval(".st-set-tab", (b) => b.map((x) => x.textContent.trim()));
  check("stream: Settings has Stream, Output, Video, Audio, Hotkeys (no recording)", tabs.join("|") === "Stream|Output|Video|Audio|Hotkeys", tabs.join(" | "));
  await stSettings(page, "output");
  const outText = await page.textContent(".st-set-pane");
  check("stream: Output has the stream's bitrate and encoder, not the recording's", outText.includes("Bitrate") && outText.includes("Encoder") && !outText.includes("Rate control") && !outText.includes("Start recording"));
  check("stream: settings rows are compact, the long words in a tooltip", !(await page.$(".st-set-pane .hint")) && !!(await page.$('.st-set-pane .txt[title*="upload speed"]')));
  await page.keyboard.press("Escape");
  check("stream: Escape closes Settings", !(await page.$(".st-modal")));
  await stAdd(page, "cam-add");
  check("stream: Add Source is a window and closes once a source is picked", !(await page.$(".st-modal")));
  await page.click('.st-obs-bar [data-pact="rp-props"]');
  await page.waitForFunction(() => document.querySelectorAll('.st-props select[data-st="device"] option').length > 1, null, { timeout: 5000 }).catch(() => {});
  const cam = await page.evaluate(() => __stSrc().find((x) => x.type === "camera"));
  check("stream: a camera is added with the first free device", !!cam && !!cam.device, cam && cam.device);
  await page.waitForFunction(() => !!document.querySelector(".st-stage video[data-cam]")?.srcObject, null, { timeout: 8000 }).catch(() => {});
  check("stream: the camera shows in the preview", await page.evaluate(() => !!document.querySelector(".st-stage video[data-cam]")?.srcObject));
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
  check("stream: a hidden window lets go of the camera", await page.evaluate(() => !document.querySelector(".st-stage video[data-cam]")?.srcObject));
  const hid = await S_(() => ({ stopped: window.__mockMov.stopped, released: window.__mockMov.released, id: window.__mockMov.id }));
  check("stream: a hidden window ends the moving preview and lets go of its memory", hid.stopped && hid.released, JSON.stringify(hid));
  const asked = () => S_(() => window.__mockCalls.filter(([c]) => c === "live_preview_start").length), askedBefore = await asked();
  await S_(() => render());
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.waitForTimeout(500);
  check("stream: drawn again or resized while hidden, it asks for no pictures", (await asked()) === askedBefore, `${askedBefore} ${await asked()}`);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForFunction((id) => window.__mockMov.id !== id && window.__mockMov.frames > 1, hid.id, { timeout: 5000 }).catch(() => {});
  check("stream: shown again, the moving preview starts again", await S_((id) => window.__mockMov.id !== id && !window.__mockMov.stopped, hid.id));
  const noWv = await S_(async () => {
    const wv = window.chrome.webview, starts = () => window.__mockCalls.filter(([c]) => c === "live_preview_start").length, stills = () => window.__mockCalls.filter(([c]) => c === "monitor_preview").length;
    __stSet({ preview: false });
    await new Promise((r) => setTimeout(r, 700));
    delete window.chrome.webview;
    __stSet({ preview: true });
    goPage("p:stream:stream");
    await new Promise((r) => setTimeout(r, 700));
    const s0 = starts(), p0 = stills();
    await new Promise((r) => setTimeout(r, 1300));
    const got = { stopped: window.__mockMov.stopped, starts: starts() - s0, stills: stills() - p0 };
    window.chrome.webview = wv;
    return got;
  });
  check("stream: without WebView2's shared memory (Linux) the preview is still pictures", noWv.stopped && noWv.starts === 0 && noWv.stills >= 2, JSON.stringify(noWv));
  fs.writeFileSync(PIC, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHElEQVR42mP8z8DwnwEJMDEgASYGNIBdBQMDAwBOOAL9qBA0WAAAAABJRU5ErkJggg==", "base64"));
  await page.evaluate(() => { const st = document.querySelector(".st-stage").getBoundingClientRect(), p = PLUG.defs.get("stream"); p.def.onDrop(["/tools/.plugins-test.png"], { x: st.left + st.width / 2, y: st.top + st.height / 2 }, p.ctx); });
  await page.waitForFunction(() => __stSrc().some((x) => x.type === "image"), null, { timeout: 5000 }).catch(() => {});
  check("stream: a picture can be added", await page.evaluate(() => __stSrc().some((x) => x.type === "image")));
  await stAdd(page, "blur-add");
  const order = await page.evaluate(() => __stSrc().map((x) => x.type).join());
  check("stream: a blur box goes on top", order.endsWith("blur"), order);
  const blurId = await page.evaluate(() => __stSrc().find((x) => x.type === "blur").id);
  await page.click('.st-obs-tools [data-pact="src-down"]');
  check("stream: send back moves a layer down", (await page.evaluate(() => __stSrc().map((x) => x.type).join())).split(",").indexOf("blur") === 2);
  await page.click('.st-obs-bar [data-pact="rp-props"]');
  await page.fill('.st-props input[data-st="strength"]', "80");
  await page.dispatchEvent('.st-props input[data-st="strength"]', "change");
  check("stream: a prop typed in is kept", (await page.evaluate((id) => __stSrc().find((x) => x.id === id).strength, blurId)) === 80);
  const box = await page.locator(`.st-src[data-src="${blurId}"]`).boundingBox();
  const x0 = await page.evaluate((id) => __stSrc().find((x) => x.id === id).x, blurId);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  check("stream: dragging a box moves it", (await page.evaluate((id) => __stSrc().find((x) => x.id === id).x, blurId)) > x0);
  await page.click('[data-src-row="screen"]');
  const cropped = await page.evaluate(() => {
    const x = __stSrc().find((x) => x.type === "screen"), was = JSON.parse(JSON.stringify(x));
    const el = document.querySelector(`.st-stage .st-src[data-src="${x.id}"]`), pic = el.querySelector("[data-shot]"), h = document.querySelector('.st-stage .st-sel [data-h="-1,0"]');
    const send = (to, type, clientX) => to.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, clientY: 100, altKey: true, buttons: type === "pointerup" ? 0 : 1 }));
    const before = pic && pic.style.cssText;
    send(h, "pointerdown", 100); send(window, "pointermove", 160);
    const now = pic && pic.style.cssText, crop = x.crop[0];
    send(window, "pointerup", 160);
    Object.assign(__stSrc().find((v) => v.id === x.id), was);
    PLUG.defs.get("recording").ctx.save(); render();
    return { before, now, crop };
  });
  check("stream: cropping the screen with Alt shows in its picture while dragging", !!cropped.before && cropped.crop > 0 && cropped.now !== cropped.before, JSON.stringify(cropped));
  await page.click('.st-obs-win [data-pact="rp-close"]');
  await page.evaluate(() => { S.settings.plugins.stream.dests.twitch = { on: true, key: "live_123" }; plugBeforeSave(); render(); });
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForSelector("#confirm:not([hidden]) [data-c]", { timeout: 3000 }).catch(() => {});
  const ask = await page.$("#confirm:not([hidden])");
  check("stream: going live asks what viewers see", !!ask && /only the game/i.test(await ask.textContent()));
  if (ask) await page.click('#confirm [data-c="yes"]');
  await page.waitForFunction(() => S.settings.plugins.recording.source === "game", null, { timeout: 3000 }).catch(() => {});
  check("stream: only the game is picked", (await page.evaluate(() => S.settings.plugins.recording.source)) === "game");
  await page.waitForFunction(() => !!document.querySelector(".st-obs-ctl [data-pact=\"stop\"]"), null, { timeout: 5000 }).catch(() => {});
  const live = await page.evaluate(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]);
  check("stream: go live starts the live stream with the scene", !!live && live.spec.feed.join(" ").includes("gblur") && (live.spec.outs || []).some((o) => o.id === "twitch" && o.args.join(" ").includes("rtmps://ingest.global-contribute.live-video.net/app/live_123")), JSON.stringify(live && live.spec.outs));
  check("stream: nothing in the top bar while live (0.11)", !(await page.$('.top-group [data-pact="stop"]')) && await page.isVisible('.st-obs-ctl [data-pact="stop"]'));
  await page.evaluate(() => { S.settings.plugins.recording.mix.mic.vol = 50; plugBeforeSave(); });
  check("stream: a sound change goes to the running stream", (await page.evaluate(() => (window.__mockLiveUpdates || []).length)) > 0);
  await page.click('.st-obs-ctl [data-pact="stop"]');
  await page.waitForFunction(() => !document.querySelector('.st-obs-ctl [data-pact="stop"]'), null, { timeout: 5000 }).catch(() => {});
  check("stream: stop ends it", !(await page.$('.st-obs-ctl [data-pact="stop"]')));
  check("stream: the keybind's arguments are saved", await page.evaluate(() => !!GlintStudio.spec()));
  await page.evaluate(() => goPage("settings", "plugins"));
  check("stream: its settings show on the Settings page", !!(await page.$('#view .st-site[data-site="twitch"]')) && /Keep reconnecting for/.test(await page.textContent("#view")));
  check("stream: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function studioTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const all = "channel:read:stream_key channel:manage:broadcast user:read:chat user:write:chat moderator:manage:banned_users moderator:manage:chat_messages channel:manage:moderators".split(" ");
  await S_((scope) => {
    __stSet({ scenes: null, scene_live: "", scene_edit: "", scene: { sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1 }, { id: "blur-old", type: "blur", x: 0.1, y: 0.1, w: 0.2, h: 0.2, strength: 30 }] },
      camera_access: "allow", key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", twitch: { access: "acc1", refresh: "ref1", id: "999", login: "novakay", name: "NovaKay", scope: scope.join(" "), key: "live_999" } });
    window.__mockTwitch = { polls: 0, key: "live_999", refreshOk: true, scopes: scope };
    goPage("p:stream:stream");
  }, all);
  await page.waitForSelector(".st-stage");
  const { scenes, old } = await S_(() => ({ scenes: S.settings.plugins.recording.scenes, old: S.settings.plugins.recording.scene }));
  check("studio: an old single scene becomes Scene 1", scenes.length === 1 && scenes[0].name === "Scene 1" && scenes[0].sources.some((x) => x.id === "blur-old") && !old, JSON.stringify(scenes.map((x) => x.name)));
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  check("studio: opens over the window with a Preview and a Live picture", (await page.$$(".st-studio .st-stage")).length === 2 && await page.isVisible('.st-stage[data-role="live"]'));
  await page.click('[data-pact="sc-add"]');
  await page.waitForSelector(".st-rename");
  await page.fill(".st-rename", "Be right back");
  await page.press(".st-rename", "Enter");
  await page.waitForFunction(() => S.settings.plugins.recording.scenes.length === 2 && S.settings.plugins.recording.scenes[1].name === "Be right back", null, { timeout: 3000 }).catch(() => {});
  const two = await S_(() => { const s = S.settings.plugins.recording; return { names: s.scenes.map((x) => x.name), edit: s.scene_edit, live: s.scene_live, ids: s.scenes.map((x) => x.id) }; });
  check("studio: a new scene is added, renamed and put in the Preview", two.names.join() === "Scene 1,Be right back" && two.edit === two.ids[1] && two.live === two.ids[0], two.names.join());
  await page.click('.st-studio [data-pact="txt-add"]');
  await page.fill('.st-props input[data-st="text"]', "Back in 5: grab a snack, chat");
  await page.dispatchEvent('.st-props input[data-st="text"]', "change");
  const scr = await S_(() => S.settings.plugins.recording.scenes[1].sources.find((x) => x.type === "screen").id);
  await page.click(`.st-studio [data-pact="src-del"][data-id="${scr}"]`);
  await page.click('#confirm [data-c="yes"]');
  const brb = await S_(() => S.settings.plugins.recording.scenes[1].sources);
  check("studio: the new scene has the text and no screen", brb.length === 1 && brb[0].type === "text" && brb[0].text === "Back in 5: grab a snack, chat" && brb[0].w > 0.05, JSON.stringify(brb.map((x) => [x.type, x.w && +x.w.toFixed(3)])));
  check("studio: the text shows in the Preview", (await page.textContent('.st-stage[data-role="edit"]')).includes("Back in 5"));
  check("studio: a scene without a screen can add it back", await page.isVisible('.st-studio [data-pact="scr-add"]'));
  const tid = brb[0].id;
  await page.click(`.st-studio [data-pact="src-lock"][data-id="${tid}"]`);
  const tb = await page.locator(`.st-stage[data-role="edit"] .st-src[data-src="${tid}"]`).boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2); await page.mouse.down(); await page.mouse.move(tb.x + tb.width / 2 + 80, tb.y + 40, { steps: 4 }); await page.mouse.up();
  const after = await S_((id) => S.settings.plugins.recording.scenes[1].sources.find((x) => x.id === id), tid);
  check("studio: a locked source stays where it is", after.locked && Math.abs(after.x - brb[0].x) < 1e-9);
  await page.click('.st-studio [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const started = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("studio: go live sends Scene 1", !!started && started.feed.join(" ").includes("gblur") && !started.feed.join(" ").includes("drawtext"));
  await page.waitForSelector(".st-studio .st-air:not(.off)", { timeout: 5000 }).catch(() => {});
  check("studio: the bar says it is live", await page.isVisible(".st-studio .st-air:not(.off)"));
  const before = await S_(() => (window.__mockLiveUpdates || []).length);
  await page.click('[data-pact="sc-switch"]');
  await page.waitForFunction((n) => (window.__mockLiveUpdates || []).length > n, before, { timeout: 3000 }).catch(() => {});
  const upd = await S_(() => (window.__mockLiveUpdates || []).slice(-1)[0]);
  const feed = upd && upd.feed ? upd.feed.join(" ") : "";
  check("studio: switch sends the new scene to the running stream", feed.includes("drawtext") && !feed.includes("{source}") && (await S_(() => S.settings.plugins.recording.scene_live)) === two.ids[1], feed.slice(0, 120));
  check("studio: the Live picture shows the new scene", (await page.textContent('.st-stage[data-role="live"]')).includes("Back in 5"));
  await page.selectOption('.st-studio select[data-studio="transition"]', "fade");
  await page.waitForFunction(() => ((window.__mockLiveUpdates || []).slice(-1)[0]?.feed || []).join(" ").includes("{fade:"), null, { timeout: 3000 }).catch(() => {});
  const fadeFeed = await S_(() => ((window.__mockLiveUpdates || []).slice(-1)[0]?.feed || []));
  check("studio: Fade is left to Glint, which knows when the scene changes", /\{fade:30:[\w-]+\}format=/.test(fadeFeed.join(" ")) && !fadeFeed.join(" ").includes("fade=t"));
  const font = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((f) => fs.existsSync(f));
  if (font) {
    const args = fadeFeed.map((a) => a.replace(/\{fade:(\d+):[^}]*\}/, "fade=t=in:s=0:n=$1,").replace(/C\\\\:\/Windows\/Fonts\/[\w.]+/g, font).replace("{source}", "testsrc2=s=1920x1080:r=60,format=bgra").replace("{t0}", String(Date.now() * 1000)).replace(/\{kbps@\d+:(\d+)\}/g, "$1"));
    const out = args.findIndex((a, i) => a === "-f" && args[i + 1] === "mpegts"), run = require("child_process").spawnSync("ffmpeg", [...args.slice(0, out), "-frames:v", "60", "-f", "null", "-"], { encoding: "utf8", timeout: 30000, killSignal: "SIGKILL" });
    if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, "feed.json"), JSON.stringify(args));
    check("studio: ffmpeg runs the scene with text and fade", run.status === 0, (run.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | "));
  }
  await page.click('.st-studio [data-pact="mix-mute"][data-k="mic"]');
  check("studio: the mixer mutes the microphone", await S_(() => { const m = S.settings.plugins.recording.mix.mic; return m.on && m.muted; }));
  await page.click(".st-bar .st-title");
  await page.keyboard.press("Digit1");
  check("studio: key 1 puts Scene 1 in the Preview", (await S_(() => S.settings.plugins.recording.scene_edit)) === two.ids[0]);
  await S_(() => { const p = PLUG.defs.get("recording"); p.def.actions["scene-1"](p.ctx); });
  check("studio: the scene 1 keybind switches live", (await S_(() => S.settings.plugins.recording.scene_live)) === two.ids[0]);
  await page.waitForFunction(() => !document.querySelector(".st-chat-in")?.disabled, null, { timeout: 5000 }).catch(() => {});
  const subs = await S_(() => window.__mockTwitch.subs || []);
  check("studio: the chat connects and asks Twitch for the channel's messages", subs.includes("channel.chat.message") && !(await page.isDisabled(".st-chat-in")), subs.join());
  await S_(() => window.__mockChat({ message_id: "m1", chatter_user_id: "42", chatter_user_login: "viewer1", chatter_user_name: "Viewer1", color: "#1E90FF", badges: [{ set_id: "subscriber" }], message: { text: "gg Kappa", fragments: [{ type: "text", text: "gg " }, { type: "emote", text: "Kappa", emote: { id: "25" } }] } }));
  await page.waitForSelector(".st-msg-row", { timeout: 3000 }).catch(() => {});
  check("studio: a message shows with its emote", /Viewer1/.test(await page.textContent(".st-chat-list")) && !!(await page.$('.st-chat-list img.st-emote[alt="Kappa"]')));
  await page.click('.st-who[data-mid="m1"]');
  check("studio: a name opens the moderator's tools", await page.isVisible('[data-pact="chat-ban"][data-mid="m1"]') && await page.isVisible('[data-pact="chat-mod"][data-mid="m1"]'));
  await page.click('[data-pact="chat-timeout"][data-secs="600"][data-mid="m1"]');
  await page.waitForFunction(() => (window.__mockTwitch.calls || []).some((x) => x.startsWith("POST moderation/bans")), null, { timeout: 3000 }).catch(() => {});
  check("studio: timeout asks Twitch for a 10 minute ban", await S_(() => (window.__mockTwitch.calls || []).some((x) => x.startsWith("POST moderation/bans"))));
  await page.click('.st-who[data-mid="m1"]');
  await page.click('[data-pact="chat-ban"][data-mid="m1"]');
  await page.waitForSelector("#confirm .plug-confirm", { timeout: 3000 }).catch(() => {});
  check("studio: ban asks first, over the studio", await page.isVisible("#confirm .plug-confirm"));
  await page.click('#confirm [data-c="yes"]');
  await page.waitForFunction(() => (window.__mockTwitch.calls || []).filter((x) => x.startsWith("POST moderation/bans")).length === 2, null, { timeout: 3000 }).catch(() => {});
  await page.click('.st-who[data-mid="m1"]');
  check("studio: a banned viewer can be unbanned", await page.isVisible('[data-pact="chat-unban"][data-mid="m1"]'));
  await page.click('[data-pact="chat-mod"][data-mid="m1"]');
  await page.waitForFunction(() => (window.__mockTwitch.calls || []).some((x) => x.startsWith("POST moderation/moderators")), null, { timeout: 3000 }).catch(() => {});
  check("studio: make mod asks Twitch", await S_(() => (window.__mockTwitch.calls || []).some((x) => x.startsWith("POST moderation/moderators"))));
  await page.click('.st-who[data-mid="m1"]');
  await page.click('[data-pact="chat-reply"][data-mid="m1"]');
  check("studio: reply says who to", /Viewer1/.test(await page.textContent(".st-chat-reply")));
  await page.fill(".st-chat-in", "thanks for watching");
  await page.press(".st-chat-in", "Enter");
  await page.waitForFunction(() => /thanks for watching/.test(document.querySelector(".st-chat-list")?.textContent || ""), null, { timeout: 3000 }).catch(() => {});
  check("studio: a sent reply shows in the chat", /thanks for watching/.test(await page.textContent(".st-chat-list")) && (await page.inputValue(".st-chat-in")) === "");
  await S_(() => window.__mockChat({ message_id: "m1" }, "channel.chat.message_delete"));
  await page.waitForFunction(() => document.querySelector(".st-msg-row.gone"), null, { timeout: 3000 }).catch(() => {});
  check("studio: a deleted message is greyed out", await page.isVisible(".st-msg-row.gone"));
  await S_(() => window.__mockChatDrop());
  await page.waitForFunction(() => window.__mockChatSockets.length === 1 && !document.querySelector(".st-chat-in")?.disabled, null, { timeout: 6000 }).catch(() => {});
  check("studio: a lost chat connection comes back", await S_(() => window.__mockChatSockets.length === 1));
  if (process.env.SHOTS) {
    await page.click(".st-bar .st-title");
    await page.keyboard.press("Digit2");
    await S_(() => { for (const [i, [n, txt]] of [["Mia_plays", "that flick was insane"], ["nightowl", "W stream"], ["Rexx", "what sens do you use?"]].entries()) window.__mockChat({ message_id: "x" + i, chatter_user_id: "5" + i, chatter_user_login: n.toLowerCase(), chatter_user_name: n, color: ["#FF7F50", "#2E8B57", "#DAA520"][i], badges: i === 1 ? [{ set_id: "moderator" }] : i === 2 ? [{ set_id: "vip" }] : [], message: { text: txt, fragments: [{ type: "text", text: txt }] } }); });
    await sleep(800);
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.SHOTS, "studio.png") });
  }
  await page.click('.st-studio [data-pact="stop"]');
  await page.click('[data-pact="studio-close"]');
  check("studio: close goes back to the Stream page and its Chat dock", !(await page.$(".st-studio")) && await page.isVisible(".st-obs") && !!(await page.$('.st-dk-area > [data-dock="chat"] .st-chat-dock')));
  await S_(() => goPage("library"));
  await page.waitForFunction(() => window.__mockChatSockets.length === 0, null, { timeout: 8000 }).catch(() => {});
  check("studio: with no chat shown and not live, the chat is dropped", (await S_(() => window.__mockChatSockets.length)) === 0);
  await S_(() => goPage("p:stream:stream"));
  await page.waitForSelector(".st-obs");
  check("studio: the Stream page offers the scenes", (await page.$$('[data-dock="scenes"] [data-pact="sc-edit"]')).length > 1);
  await S_(() => { S.settings.plugins.stream.twitch.scope = "channel:read:stream_key channel:manage:broadcast"; });
  await page.click('.st-obs-ctl [data-pact="studio"]');
  check("studio: an older Twitch connection is asked to connect again for chat", await page.isVisible('.st-chat [data-pact="tw-on"]'));
  await page.click('[data-pact="studio-close"]');
  check("studio: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function recPageTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    __stSet({ key: "", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow", mix: { desktop: { on: true, vol: 100 }, mic: { on: true, vol: 100 } } });
    renderChrome && renderChrome();
  });
  await S_(() => { const st = document.createElement("style"); st.textContent = "#polls-card, #polls-slot { display: none !important; }"; document.head.append(st); });
  check("record page: Record is in the sidebar", await page.$('[data-page="p:recording:record"]') !== null);
  await page.click('[data-page="p:recording:record"]');
  await page.waitForSelector(".st-obs .st-stage");
  const has = async (q) => !!(await page.$(q));
  check("record page: OBS layout (preview, source bar, scenes, sources, mixer, transitions, controls)", (await Promise.all([".st-obs-preview .st-stage", ".st-obs-bar", '[data-dock="scenes"] .st-plist', ".st-obs-mix .st-mixer", ".st-obs-trans select", ".st-obs-ctl"].map(has))).every(Boolean));
  check("record page: no source picked says so", (await page.textContent(".st-obs-bar")).includes("No source selected"));
  const tools = await page.$$eval(".st-obs-ctl .st-obs-pad button", (b) => b.map((x) => x.textContent.trim()));
  check("record page: controls like OBS, recording only", ["Start Recording", "Add Marker", "Studio Mode", "Settings"].every((w) => tools.some((x) => x.startsWith(w))) && !tools.some((x) => x.includes("Streaming")), tools.join(" | "));
  await page.click('.st-obs [data-pact="sc-add"]');
  await page.keyboard.press("Enter");
  const two = await S_(() => { const s = S.settings.plugins.recording; return { n: s.scenes.length, live: s.scene_live, last: s.scenes[s.scenes.length - 1].id }; });
  check("record page: a new scene is the recorded one", two.n === 2 && two.live === two.last, JSON.stringify(two));
  await page.click(`.st-obs [data-pact="sc-edit"][data-id="${await S_(() => S.settings.plugins.recording.scenes[0].id)}"]`);
  check("record page: picking a scene switches the recorded scene", await S_(() => S.settings.plugins.recording.scene_live === S.settings.plugins.recording.scenes[0].id));
  await page.click('.st-obs [data-pact="rp-add"]');
  check("record page: + opens the Add Source window", await has('.st-modal .st-add-dlg .st-add-list [data-pact="txt-add"]'));
  await page.click('.st-add-list [data-pact="txt-add"]');
  check("record page: adding closes the window", !(await has(".st-modal")) && await S_(() => window.__stSrc().some((x) => x.type === "text")));
  await page.click('.st-obs [data-pact="src-sel"][data-id="screen"]');
  await page.click('.st-obs-bar [data-pact="rp-props"]');
  check("record page: Properties opens over the preview", (await page.textContent(".st-obs-win")).includes("Position") && !(await page.textContent(".st-obs-win")).includes("Chroma key"));
  await page.click('.st-obs-bar [data-pact="rp-filters"]');
  check("record page: Filters shows the source's video filters", (await page.textContent(".st-obs-win")).includes("Chroma key"));
  await page.click('.st-obs-win [data-pact="rp-close"]');
  check("record page: the window closes", !(await has(".st-obs-win")));
  await page.click('.st-obs-ctl [data-pact="rp-settings"]');
  const box0 = await page.locator(".st-set-dlg").boundingBox(), hb = await page.locator(".st-set-dlg .st-dlg-drag").boundingBox();
  await page.mouse.move(hb.x + 60, hb.y + hb.height / 2); await page.mouse.down(); await page.mouse.move(hb.x + 160, hb.y + hb.height / 2 - 30, { steps: 5 }); await page.mouse.up();
  const box1 = await page.locator(".st-set-dlg").boundingBox();
  check("record page: Settings moves by its title bar", Math.abs(box1.x - box0.x - 100) < 3 && Math.abs(box1.y - box0.y + 30) < 3, `${box1.x - box0.x},${box1.y - box0.y}`);
  await page.click('.st-set-tab[data-pane="video"]');
  const box2 = await page.locator(".st-set-dlg").boundingBox();
  check("record page: Settings stays where it was moved", Math.abs(box2.x - box1.x) < 1 && Math.abs(box2.y - box1.y) < 1);
  const hb2 = await page.locator(".st-set-dlg .st-dlg-drag").boundingBox();
  await page.mouse.move(hb2.x + 60, hb2.y + 10); await page.mouse.down(); await page.mouse.move(hb2.x + 3000, hb2.y - 3000, { steps: 5 }); await page.mouse.up();
  const box3 = await page.locator(".st-set-dlg").boundingBox(), area = await page.locator(".st-modal").boundingBox();
  check("record page: Settings stays inside the page", box3.x + box3.width <= area.x + area.width + 1 && box3.y >= area.y - 1, JSON.stringify([box3, area]));
  await page.click('.st-set-tab[data-pane="output"]');
  const rtabs = await page.$$eval(".st-set-tab", (b) => b.map((x) => x.textContent.trim()));
  check("record page: Settings has Output, Video, Audio, Hotkeys (no stream sites)", rtabs.join("|") === "Output|Video|Audio|Hotkeys", rtabs.join(" | "));
  const set = await page.textContent(".st-set-pane");
  await stSettings(page, "video");
  const vidRates = await page.$$eval('.st-set-pane select[data-set$="rec.fps"] option', (o) => o.map((x) => x.value));
  await stSettings(page, "audio");
  const aud = await page.textContent(".st-set-pane");
  check("record page: Settings has the recording and sound settings", set.includes("Audio tracks") && aud.includes("Microphone"));
  check("record page: one Frame rate, in Video, up to 144 fps", !set.includes("Frame rate") && vidRates.join() === "30,60,120,144", vidRates.join());
  await stSettings(page, "hotkeys");
  check("record page: Hotkeys lists the recording keys", (await page.textContent(".st-set-pane")).includes("Start / stop recording"));
  await page.click('.st-dlg [data-pact="rp-close"]');
  const tall = await page.$eval(".st-obs-mix .st-strip:not(.st-master) .range", (r) => { const b = r.getBoundingClientRect(); return b.height > b.width * 2; });
  check("record page: mixer faders are vertical", tall);
  await page.click('.st-obs [data-pact="fx-open"][data-k="mic"]');
  check("record page: a mixer strip's filters open as a window", (await page.textContent(".st-obs-win")).includes("Noise suppression"));
  await S_(() => { window.__themeWas = S.settings.theme; S.settings.theme = "morning"; applyGlintTheme("morning", ""); });
  await page.locator('.st-obs-win input[type=checkbox][data-set$="mix.mic.fx.comp"]').evaluate((i) => i.click());
  await page.waitForFunction(() => /Ratio/.test(document.querySelector(".st-obs-win")?.textContent || ""), null, { timeout: 3000 }).catch(() => {});
  const popups = [await S_(popupFits)];
  check("record page: in a low preview the sound filters scroll, none is cut off", await S_(() => {
    const win = document.querySelector(".st-obs-win"), rows = win.querySelector(".st-fx");
    win.style.maxHeight = "120px";
    const ok = rows.scrollHeight - rows.clientHeight < 2 && win.scrollHeight > win.clientHeight + 40;
    win.style.maxHeight = "";
    return ok;
  }));
  await page.locator('.st-obs-win input[type=checkbox][data-set$="mix.mic.fx.comp"]').evaluate((i) => i.click());
  await page.click('.st-obs-win [data-pact="fx-close"]');
  for (const pane of ["filters", "props"]) { await page.click(`.st-obs-bar [data-pact="rp-${pane}"]`); popups.push(await S_(popupFits)); await page.click('.st-obs-win [data-pact="rp-close"]'); }
  check("record page: in a see-through theme the popups are solid and hold all of their rows", popups.every((p) => p === "solid, fits"), popups.join(" | "));
  await S_(() => { S.settings.theme = window.__themeWas; applyGlintTheme(window.__themeWas, ""); });
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  await page.waitForSelector(".st-rp-time", { timeout: 4000 }).catch(() => {});
  check("record page: Start Recording becomes Stop Recording with the time", (await page.textContent('.st-obs-ctl [data-pact="rec-stop"]').catch(() => "")).includes("Stop Recording"));
  check("record page: no recording pill in the top bar", !(await page.$eval("body", (b) => [...b.querySelectorAll(".top-group")].some((g) => /Recording/.test(g.textContent)))));
  check("record page: Add Marker works while recording", await page.$eval('.st-obs-ctl [data-pact="rec-mark"]', (b) => !b.disabled));
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.evaluate(() => { const st = document.createElement("style"); st.textContent = "#polls-slot, .pl-card, [aria-label=\"Poll from the developer\"] { display: none !important; }"; document.head.append(st); }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(process.env.SHOTS, "record-page.png") }); if ((await page.textContent(".st-obs-sel")).trim() !== "Screen") await page.click('.st-obs [data-pact="src-sel"][data-id="screen"]'); await page.click('.st-obs-bar [data-pact="rp-filters"]'); await page.waitForTimeout(200); await page.screenshot({ path: path.join(process.env.SHOTS, "record-page-filters.png") }); await page.click('.st-obs-ctl [data-pact="rp-settings"]'); await page.waitForTimeout(200); await page.screenshot({ path: path.join(process.env.SHOTS, "record-page-settings.png") }); await page.click('.st-dlg [data-pact="rp-close"]'); }
  await page.click('.st-obs-ctl [data-pact="rec-stop"]');
  await page.waitForTimeout(300);
  await S_(() => goPage("p:stream:stream"));
  await page.waitForSelector(".st-obs");
  check("record page: no errors", errors.length === 0, errors.join(" | "));
  await page.close();
}

async function soundTracksTest(browser) {
  const errors = [];
  const page = await open(browser, [], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => goPage("p:recording:record"));
  await page.waitForSelector(".st-obs");
  const record = async (glint, mix = {}, rec = {}) => {
    await S_(([glint, mix, rec]) => {
      Object.assign(S.settings, { split_audio: false, game_audio: false, discord_audio: false, app_sources: [], game_gain_db: 0, discord_gain_db: 0 }, glint);
      const off = { on: false, vol: 100 };
      Object.assign(S.settings.plugins.recording, { source_picked: true, encoder: "x264", rec, mix: { desktop: { on: true, vol: 100 }, mic: { on: true, vol: 100 }, game: off, discord: off, ...mix } });
      window.__mockLiveSpec = null;
      GlintStudio.toggleRecord();
    }, [glint, mix, rec]);
    await page.waitForFunction(() => window.__mockLiveSpec && GlintStudio.recording(), null, { timeout: 5000 });
    return S_(() => window.__mockLiveSpec);
  };
  const stop = async () => { await S_(() => GlintStudio.toggleRecord()); await page.waitForFunction(() => !GlintStudio.recording() && !GlintStudio.run().running, null, { timeout: 5000 }); };
  const id = (part) => part.replace(/\.exe$/, "");
  const inMix = (a) => [a.desktop.on && "desktop", a.mic.on && "mic", a.game.on && !a.game.own && "game", ...a.apps.filter((x) => x.on && !x.own).map((x) => id(x.exe.toLowerCase()))].filter(Boolean);
  const discordAll = ["discord", "discordptb", "discordcanary", "discorddevelopment", "vesktop", "legcord", "armcord"];
  const one = (ids) => ids.filter((x) => !discordAll.slice(1).includes(x));

  const table = JSON.parse(fs.readFileSync(path.join(__dirname, "audio-layout.json"), "utf8")).cases;
  const wrong = [];
  // Where a program plays is not known while a scene is recorded: its own track is only ever beside the mix.
  const cases = table.filter((x) => !x.sources.some((y) => y.other_output));
  for (const k of cases) {
    const has = (kind) => k.sources.some((x) => x.kind === kind), apps = k.sources.filter((x) => x.kind === "app"), desktop = has("desktop");
    const mix = { desktop: { on: desktop, vol: 100 }, mic: { on: has("mic"), vol: 100 } };
    const glint = desktop ? { game_audio: has("game"), app_sources: apps.map((x) => ({ id: x.id, name: x.title, exe: x.id, on: true, gain_db: 0 })) } : {};
    if (!desktop) Object.assign(mix, { game: { on: has("game"), vol: 100 }, discord: { on: apps.some((x) => x.id === "discord"), vol: 100 }, apps: apps.filter((x) => x.id !== "discord").map((x) => ({ exe: `${x.title}.exe`, on: true, vol: 100 })) });
    const spec = await record(glint, mix, { tracks: k.separate ? "separate" : "mixed" });
    await stop();
    const mixed = one(inMix(spec.audio)), text = (list) => list.map((x) => `${x.title}: ${x.parts.join("+")}`).join(" | ");
    const got = spec.record_tracks.length ? spec.record_tracks.map((x) => ({ title: x.title, parts: x.parts[0] === "*" ? mixed : one(x.parts.map(id)) })) : mixed.length ? [{ title: "Mix", parts: mixed }] : [];
    // Glint calls a source without a name by its program before the table is asked.
    const want = k.tracks.map((x) => ({ ...x, title: x.title === "App" ? x.parts[0] : x.title }));
    if (text(got) !== text(want)) wrong.push(`${k.name}: ${text(got)} instead of ${text(want)}`);
  }
  check(`sound tracks: names, order and mix as a clip's, in ${cases.length} cases`, cases.length > 10 && !wrong.length, wrong.join("\n"));

  const glint = { game_audio: true, game_gain_db: 6, discord_audio: true, discord_gain_db: -20, app_sources: [{ id: "a1", name: "Spotify", exe: "spotify", on: true, gain_db: 12 }, { id: "a2", name: "Music", exe: "C:\\X\\Spotify.EXE", on: true, gain_db: 0 }, { id: "a3", name: "Browser", exe: "chrome", on: false, gain_db: 0 }] };
  const used = { game: { on: true, vol: 50, mon: true }, apps: [{ exe: "Notes.exe", on: true, vol: 100, mon: true }] };
  let spec = await record(glint, used);
  const { game, apps, monitor } = spec.audio, near = (a, b) => Math.abs(a - b) < 0.01;
  check("sound tracks: the game and the programs of the Audio settings are apart from every mix", game.on && game.own && apps.length === 8 && apps.every((x) => x.own && x.on) && !monitor.parts.length, JSON.stringify(spec.audio));
  check("sound tracks: at the volumes of the Audio settings", near(game.gain, 1.995) && near(apps[0].gain, 0.1) && near(apps[7].gain, 3.981), JSON.stringify([game.gain, ...apps.map((x) => x.gain)]));
  check("sound tracks: all of Discord's programs, as Glint names them", spec.record_tracks.find((x) => x.title === "Discord").parts.join() === discordAll.map((x) => `${x}.exe`).join(), JSON.stringify(spec.record_tracks));
  check("sound tracks: a program listed twice has one track, one that is off has none", spec.record_tracks.map((x) => x.title).join() === "Mix,Desktop,Microphone,Game,Discord,Spotify", spec.record_tracks.map((x) => x.title).join());
  const flashed = () => page.$$eval(".toast, #toast, .flash", (e) => e.map((x) => x.textContent).join(" | "));
  await page.waitForTimeout(400);
  await S_(() => { window.__said = []; const f = PLUG.defs.get("recording").ctx; const was = f.flash; f.flash = (m, bad) => { window.__said.push(m); return was(m, bad); }; });
  await S_(() => { window.__mockLive({ unsplit: ["Game"] }); window.__mockLive({ unsplit: ["Game", "Discord"] }); window.__mockLive({ unsplit: ["Game", "Discord"] }); });
  await page.waitForTimeout(200);
  const said = await S_(() => window.__said);
  check("sound tracks: what could not be separated is said once in a recording", said.join("|") === "Game audio couldn't be separated|Discord audio couldn't be separated", said.join("|") + (await flashed()));
  await S_(() => { S.settings.plugins.recording.rec.tracks = "mixed"; PLUG.defs.get("recording").ctx.save(); });
  check("sound tracks: a recording keeps the tracks it began with", await S_(() => window.__mockLiveUpdates.filter((x) => x.audio).pop().audio.game.own === true));
  await S_(() => { S.settings.plugins.recording.rec.tracks = "separate"; Object.assign(S.settings, { game_audio: false, discord_audio: false, app_sources: [] }); PLUG.defs.get("recording").ctx.save(); });
  const last = await S_(() => window.__mockLiveUpdates.filter((x) => x.audio).pop().audio);
  check("sound tracks: a source switched off while recording is let go at once", !last.game.on && !last.apps.length, JSON.stringify(last));
  await stop();
  spec = await record({}, { ...used, discord: { on: true, vol: 100 } });
  check("sound tracks: with desktop audio on, only the Audio settings decide, never the mixer's own rows", !spec.audio.game.on && !spec.audio.apps.length && spec.record_tracks.map((x) => x.title).join() === "Mix,Desktop,Microphone", JSON.stringify([spec.audio.game, spec.audio.apps]));
  await stop();
  spec = await record(glint, { desktop: { on: false, vol: 100 }, ...used, discord: { on: true, vol: 100 }, apps: [{ exe: "Notes.exe", on: true, vol: 100 }, { exe: "notes.exe", on: true, vol: 40 }] });
  check("sound tracks: without desktop audio, the mixer's own programs and volumes", !spec.audio.game.own && spec.audio.game.gain === 0.5 && spec.audio.apps.every((x) => !x.own) && spec.record_tracks.map((x) => x.title).join() === "Mix,Microphone,Game,Discord,Notes", spec.record_tracks.map((x) => x.title).join());
  await stop();
  for (const mic of [true, false]) {
    spec = await record({ split_audio: true, app_sources: [{ id: "a1", name: "Other", exe: "spotify", on: true, gain_db: 0 }] }, { desktop: { on: true, vol: 50 }, mic: { on: mic, vol: 100 } });
    const a = spec.audio, names = spec.record_tracks.map((x) => x.title).join();
    check(`separate tracks${mic ? "" : ", no microphone"}: the game, Discord, an added program and all others, beside Desktop until the end`, names === `Mix,Desktop,${mic ? "Microphone," : ""}Game,Discord,Other (2),Other` && spec.record_tracks.at(-1).parts.join() === "rest", names);
    check(`separate tracks${mic ? "" : ", no microphone"}: none of them is in the mix, and all others are as loud as Desktop`, a.game.own && a.rest.own && a.rest.on && a.rest.gain === 0.5 && a.apps.length === 8 && a.apps.every((x) => x.own && x.exe !== "rest") && !a.monitor.parts.length, JSON.stringify(a));
    await stop();
  }
  spec = await record({ split_audio: true }, { desktop: { on: false, vol: 100 } });
  check("separate tracks: without desktop audio there is nothing to take apart", !spec.audio.rest && spec.record_tracks.map((x) => x.title).join() === "Microphone", JSON.stringify(spec.record_tracks));
  await stop();
  spec = await record({ split_audio: true }, {}, { tracks: "mixed" });
  check("separate tracks: a recording with one mix stays one", !spec.audio.rest && !spec.record_tracks.length, JSON.stringify(spec.record_tracks));
  await stop();
  await S_(() => { S.settings.split_audio = false; });
  const usb = "Microphone (Realtek(R) Audio)";
  spec = await record({}, { inputs: [{ device: usb, on: false, vol: 100 }, { device: usb, on: true, vol: 70 }, { device: usb, on: true, vol: 30 }] });
  check("sound tracks: an input in several rows is opened once, as the first that is on", spec.audio.inputs.length === 1 && spec.audio.inputs[0].gain === 0.7 && spec.record_tracks.filter((x) => x.title === usb).length === 1, JSON.stringify(spec.audio.inputs));
  await stop();

  const texts = async (glint, mix) => {
    await S_(([glint, mix]) => { Object.assign(S.settings, glint); S.settings.plugins.recording.mix = mix; PLUG.defs.get("recording").ctx.render(); }, [glint, mix]);
    await stSettings(page, "audio");
    const html = await page.$eval(".st-set-pane", (e) => e.innerHTML);
    await stClose(page);
    return html;
  };
  const on = await texts({ game_audio: true, discord_audio: false }, { desktop: { on: true, vol: 100 } });
  check("sound tracks: the page says which sources have their own track", on.split("Part of desktop audio, and on its own track").length === 2 && on.split("Part of desktop audio").length === 3 && on.includes("Programs from Glint's Audio settings get a track of their own"), on.slice(0, 900));
  check("sound tracks: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function nativeRecTest(browser) {
  const errors = [];
  const page = await open(browser, [], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    const g = S.settings;
    g.plugins.stream = { key: "live_1", source: "game", source_picked: true, encoder: "x264", camera_access: "allow", rec: { fps: 120, format: "mkv" },
      scenes: [{ id: "sc-a", name: "Gaming", sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1 }] }, { id: "sc-b", name: "BRB", sources: [] }], scene_live: "sc-a", scene_edit: "sc-a" };
    g.plugins.recording = { moved: 0, pause_clips: "keep" };
    g.keybinds.push({ id: "kb-r", key: "F9", action: "plugin:stream:record" }, { id: "kb-m", key: "F10", action: "plugin:stream:mute-mic" }, { id: "kb-s", key: "F11", action: "plugin:stream:scene-2" }, { id: "kb-t", key: "F12", action: "plugin:stream:toggle" });
    const p = PLUG.defs.get("recording"); p.def.start(p.ctx);
  });
  const moved = await S_(() => ({ r: S.settings.plugins.recording, k: S.settings.keybinds.filter((k) => /^kb-[rmst]$/.test(k.id)).map((k) => k.action) }));
  check("native: the Stream plugin's scenes and recording settings move to the Recording page", moved.r.scenes.map((x) => x.name).join() === "Gaming,BRB" && moved.r.source === "game" && moved.r.rec.fps === 120 && moved.r.moved === 1, JSON.stringify(moved.r.scenes));
  check("native: its keybinds follow (record is the top bar's, Start / stop streaming stays)", moved.k.join() === "record,plugin:recording:mute-mic,plugin:recording:scene-2,plugin:stream:toggle", moved.k.join());
  await S_(() => { const p = PLUG.defs.get("recording"); S.settings.plugins.recording.scenes[1].name = "Changed"; p.def.start(p.ctx); });
  check("native: it moves only once", (await S_(() => S.settings.plugins.recording.scenes[1].name)) === "Changed");
  await S_(() => render());
  const live = await page.$$eval("#nav-live .nav-item", (b) => b.map((x) => x.dataset.page));
  check("native: Recording is in the Streaming group, without any plugin", live.join() === "p:recording:record", live.join());
  await page.click('[data-page="p:recording:record"]');
  await page.waitForSelector('.st-obs[data-mode="record"]');
  const ctl = await page.$$eval(".st-obs-ctl .st-obs-pad button", (b) => b.map((x) => x.textContent.trim()));
  check("native: the page's controls record (no streaming)", ctl.join("|") === "Start Recording|Add Marker|Studio Mode|Settings", ctl.join(" | "));
  await stSettings(page);
  const tabs = await page.$$eval(".st-set-tab", (b) => b.map((x) => x.dataset.pane));
  check("native: Settings has Output, Video, Audio, Hotkeys", tabs.join() === "output,video,audio,hotkeys", tabs.join());
  await stSettings(page, "output");
  const out = await page.textContent(".st-set-pane");
  check("native: Output offers settings of its own or the clips' (no stream)", !!(await page.$('.st-set-pane [data-pact="rec-same"]')) && /Same settings as clips/.test(out) && !/Same as the stream/.test(out));
  await stClose(page);
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  check("native: the studio has no chat or Go live without the Stream plugin", await page.$(".st-studio.no-side") !== null && !(await page.$(".st-studio .st-chat")) && !(await page.$('.st-studio [data-pact="go"]')));
  await page.click('[data-pact="studio-close"]');
  await S_(() => { S.settings.rec_button = true; renderChrome(); });
  await page.waitForSelector("#btn-rec:not([disabled])");
  await page.click("#btn-rec");
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const run = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]);
  check("native: the Record button starts the page's recording, owned by Glint's Recording", !!run && run.plugin === "recording" && run.spec.idle === true && run.spec.record.includes("{file}") && run.spec.record_folder === "Recordings", JSON.stringify(run && { plugin: run.plugin, folder: run.spec.record_folder }));
  check("native: not Glint's capture recording", !(await S_(() => window.__mockCalls.some(([c]) => c === "record_toggle"))));
  await page.waitForFunction(() => /^\d+:\d\d$/.test(document.querySelector("#rec-time").textContent), null, { timeout: 5000 }).catch(() => {});
  const shows = await S_(() => ({ live: document.querySelector("#btn-rec").classList.contains("rec-live"), mark: !document.querySelector("#btn-rec-mark").hidden, pause: !!document.querySelector("#btn-rec-pause:not([hidden])"), time: document.querySelector("#rec-time").textContent }));
  check("native: the button shows it records, with its time, a marker button and no pause", shows.live && shows.mark && !shows.pause && /^\d+:\d\d$/.test(shows.time), JSON.stringify(shows));
  await page.click("#btn-rec-mark");
  await page.waitForTimeout(300);
  check("native: the marker button marks the scene recording", await S_(() => (window.__mockLiveUpdates || []).some((u) => u.marker === true)));
  await page.click("#btn-rec");
  await page.waitForFunction(() => !document.querySelector("#btn-rec").classList.contains("rec-live"), null, { timeout: 5000 }).catch(() => {});
  check("native: a second press stops it", await S_(() => !document.querySelector("#btn-rec").classList.contains("rec-live") && window.__mockCalls.some(([c]) => c === "plugin_proc_stop")));
  await S_(() => { S.settings.plugins.recording.rec.video = "clips"; plugBeforeSave(); render(); });
  await page.click("#btn-rec");
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "record_toggle"), null, { timeout: 4000 }).catch(() => {});
  check("native: with Same as clips the button records Glint's capture", await S_(() => window.__mockCalls.some(([c]) => c === "record_toggle")));
  await page.waitForTimeout(400);
  const ctl2 = await page.$$eval(".st-obs-ctl .st-obs-pad button", (b) => b.map((x) => x.textContent.trim()));
  check("native: the page shows that recording too", /Stop Recording/.test(ctl2.join("|")), ctl2.join(" | "));
  await page.click("#btn-rec");
  await page.waitForTimeout(400);
  check("native: the recording settings are once in Settings", await S_(() => { goPage("settings", "recordings"); return document.querySelectorAll('#view [data-set$="rec.format"]').length === 1; }));
  check("native: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

/** The docks of the page: what is where, and a mouse that drags them. */
function dockHands(page, mode = "record") {
  const boxes = () => page.evaluate(() => {
    const area = document.querySelector(".st-dk-area").getBoundingClientRect(), out = {};
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x - area.x), y: Math.round(r.y - area.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    for (const el of document.querySelectorAll(".st-dk-area > .st-dk:not([hidden])")) out[el.dataset.dock] = { ...box(el), up: el.classList.contains("st-dk-float") };
    const land = document.querySelector(".st-dk-land");
    return { page: { w: Math.round(area.width), h: Math.round(area.height), left: area.x, top: area.y }, view: box(document.querySelector(".st-obs-view")), land: land.hidden ? null : box(land), ...out };
  });
  const row = async () => { const b = await boxes(); return Object.entries(b).filter(([k, v]) => !["page", "view", "land"].includes(k) && !v.up).sort((a, c) => a[1].x - c[1].x || a[1].y - c[1].y).map(([k]) => k).join(); };
  const grab = async (id) => { const b = await boxes(); await page.mouse.move(b.page.left + b[id].x + 40, b.page.top + b[id].y + 14); await page.mouse.down(); };
  /** To a place in the area; the last step twice, so that the frame that draws it has come. */
  const to = async (x, y) => { const { page: p } = await boxes(); await page.mouse.move(p.left + x, p.top + y, { steps: 6 }); await page.waitForTimeout(60); };
  const drag = async (id, x, y) => { await grab(id); await to(x, y); const at = await boxes(); await page.mouse.up(); await page.waitForTimeout(40); return at; };
  /** Onto the middle of another dock, where that is once the others have closed the gap. */
  const dragOn = async (id, by) => { await grab(id); await to(500, 200); const b = (await boxes())[by]; await to(b.x + b.w / 2, b.y + b.h / 2); const at = await boxes(); await page.mouse.up(); await page.waitForTimeout(40); return at; };
  const lay = () => page.evaluate((m) => S.settings.plugins.recording.docks[m], mode);
  /** What sticks out of the page, is covered by a neighbour or leaves a gap. */
  const wrong = async () => {
    const b = await boxes(), { page: p, view, land, ...docks } = b, all = Object.entries({ view, ...docks }).filter(([, r]) => !r.up), bad = [];
    const tabs = await page.$$eval(".st-dk-tabs", (e) => e.map((x) => x.offsetWidth * x.offsetHeight).reduce((a, c) => a + c, 0)), lines = await page.$$eval(".st-dk-split", (e) => e.map((x) => x.offsetWidth * x.offsetHeight).reduce((a, c) => a + c, 0));
    all.forEach(([k, r], i) => {
      if (r.x < 0 || r.y < 0 || r.x + r.w > p.w || r.y + r.h > p.h) bad.push(`${k} sticks out`);
      for (const [o, q] of all.slice(i + 1)) if (Math.min(r.x + r.w, q.x + q.w) > Math.max(r.x, q.x) && Math.min(r.y + r.h, q.y + q.h) > Math.max(r.y, q.y)) bad.push(`${k} covers ${o}`);
    });
    const used = all.reduce((a, [, r]) => a + r.w * r.h, 0) + tabs + lines;
    if (used !== p.w * p.h) bad.push(`${p.w * p.h - used} px are empty`);
    return bad.join(", ");
  };
  const reset = async () => { await page.click('.st-obs-bar [data-pact="dock-menu"]'); await page.click('.st-dk-menu [data-pact="dock-reset"]'); };
  return { boxes, row, grab, to, drag, dragOn, lay, wrong, reset };
}
const sameBox = (a, b, by = 1) => !!a && !!b && ["x", "y", "w", "h"].every((k) => Math.abs(a[k] - b[k]) <= by);
const DOCK = (id, more = "") => `.st-dk-area > [data-dock="${id}"]${more}`;

async function dockTest(browser) {
  const errors = [];
  const page = await open(browser, [], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const { boxes, row, grab, to, drag, dragOn, lay, wrong, reset } = dockHands(page);
  const STANDARD = "scenes,sources,mixer,transitions,controls";
  await S_(() => goPage("p:recording:record"));
  await page.waitForSelector(DOCK("scenes"));
  const head = await page.$eval(DOCK("scenes", " > h3"), (h) => { const s = getComputedStyle(h); return { tt: s.textTransform, h: h.offsetHeight, bb: s.borderBottomStyle }; });
  const capitals = await page.evaluate(() => [...document.querySelectorAll(".st-obs *")].filter((el) => getComputedStyle(el).textTransform === "uppercase" && el.textContent.trim()).map((el) => el.textContent.trim().slice(0, 20)));
  check("docks: no label is in capitals", !capitals.length, capitals.join(", "));
  check("docks: a slim title bar, drawn without the Stream plugin", head.tt === "none" && head.h === 28 && head.bb === "solid", JSON.stringify(head));
  const at0 = await boxes();
  check("docks: Scenes, Sources, Audio Mixer, Scene Transitions, Controls in one row under the preview", (await row()) === STANDARD && at0.scenes.y > at0.view.h && !(await wrong()), `${await row()} ${await wrong()}`);
  const bars = await page.$$eval(".st-dk-area > .st-dk > h3", (e) => e.map((h) => [...h.querySelectorAll(".st-dk-btns button")].filter((b) => b.checkVisibility()).map((b) => b.dataset.pact).join()));
  check("docks: a title bar has the name and one button, Pop out", bars.length === 5 && bars.every((b) => b === "dock-pop"), bars.join(" | "));

  const lifted = async (id) => ({ up: await page.$eval(DOCK(id), (e) => e.classList.contains("st-dk-lift")), ...(await boxes()) });
  await grab("mixer");
  await to(650, 200);
  const out = await lifted("mixer");
  check("drag: the dock floats under the pointer at once, as large as it was", out.up && out.mixer.w === at0.mixer.w && out.mixer.h === at0.mixer.h && out.mixer.x === 610 && out.mixer.y === 186, JSON.stringify(out.mixer));
  check("drag: the others close the gap", out.sources.x + out.sources.w + 1 === out.transitions.x && out.controls.x + out.controls.w === out.page.w);
  check("drag: nowhere to land over the middle of the preview", out.land === null);
  const t = out.transitions;
  await to(t.x + t.w * 0.83, t.y + t.h * 0.8);
  const over = await lifted("mixer");
  check("drag: over the middle of a dock the whole dock is filled", sameBox(over.land, t, 0), JSON.stringify([over.land, t]));
  const fill = await page.$eval(".st-dk-land", (e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).borderTopColor, getComputedStyle(document.querySelector(".btn.on") || e).color]);
  check("drag: the place is filled with the accent colour, see-through", /\/ 0\.45\)|, 0\.45\)/.test(fill[0]) && (await S_(() => { const d = document.createElement("i"); d.style.color = "var(--accent)"; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })) === fill[1], fill.join(" | "));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(40);
  const back = await boxes();
  check("Esc: puts it back where it was", ["scenes", "sources", "mixer", "transitions", "controls", "view"].every((k) => sameBox(back[k], at0[k], 0)) && back.land === null && !back.mixer.up, JSON.stringify(back.mixer));
  await page.mouse.up();
  check("Esc: letting go afterwards changes nothing", (await row()) === STANDARD && !(await lay()).up.length);

  const lands = async (what, id, x, y, order) => {
    const seen = await drag(id, x, y), now = await boxes(), bad = await wrong();
    const place = now[id];
    check(`land: ${what}, in the very place that was filled`, sameBox(seen.land, place, 0) && !place.up && !bad && (!order || (await row()) === order), `${JSON.stringify(seen.land)} -> ${JSON.stringify(place)} ${bad} ${await row()}`);
    return now;
  };
  const c = at0.scenes;
  await lands("left of another dock", "controls", c.x + 16, c.y + 120, "controls,scenes,sources,mixer,transitions");
  let b = await boxes();
  await lands("right of another dock", "controls", b.mixer.x + b.mixer.w - 5, b.mixer.y + 120, "scenes,sources,mixer,controls,transitions");
  b = await boxes();
  let now = await lands("above another dock", "transitions", b.scenes.x + b.scenes.w / 2, b.scenes.y + 8);
  check("land: above splits that dock's place", now.transitions.w === now.scenes.w && now.transitions.y < now.scenes.y && now.transitions.x === now.scenes.x);
  await reset();
  b = await boxes();
  now = await lands("below another dock", "transitions", b.sources.x + b.sources.w / 2, b.sources.y + b.sources.h - 22);
  check("land: below splits that dock's place", now.transitions.w === now.sources.w && now.transitions.y > now.sources.y);
  await reset();
  now = await lands("left of the preview", "scenes", 60, 250);
  check("land: at the left, as tall as the preview", now.scenes.x === 0 && now.scenes.h === now.view.h && now.view.x === now.scenes.w + 1, JSON.stringify(now.scenes));
  now = await lands("right of the preview", "sources", now.page.w - 50, 250);
  check("land: at the right, as tall as the preview", now.sources.x + now.sources.w === now.page.w && now.sources.h === now.view.h);
  now = await lands("above the preview", "transitions", now.view.x + now.view.w / 2, 40);
  check("land: at the top, over the whole width", now.transitions.y === 0 && now.transitions.w === now.page.w);
  now = await lands("below the preview", "controls", now.view.x + now.view.w / 2, now.view.y + now.view.h - 40);
  check("land: at the bottom, above the row that is there", now.controls.w === now.page.w && now.controls.y + now.controls.h + 1 === now.mixer.y);
  await reset();
  now = await lands("the bottom edge of the page", "mixer", 700, at0.page.h - 3);
  check("land: at the edge it is below the whole row", now.mixer.w === now.page.w && now.mixer.y + now.mixer.h === now.page.h && now.mixer.y > now.scenes.y);
  await reset();
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  await page.click('.st-dk-menu [data-pact="dock-full"][data-side="right"]');
  await page.keyboard.press("Escape");
  now = await lands("the right edge of the page, full height", "controls", at0.page.w - 3, 600);
  check("full height: the dock is as tall as the page, the row ends beside it", now.controls.h === now.page.h && now.transitions.x + now.transitions.w + 1 === now.controls.x, JSON.stringify(now.controls));
  await reset();

  const seen = await dragOn("mixer", "transitions");
  now = await boxes();
  const tabs = () => page.$$eval(".st-dk-tab", (e) => e.map((x) => `${x.textContent}:${x.getAttribute("aria-selected")}:${x.tabIndex}`).join());
  check("tabs: dropped on the middle of a dock the two share its place", (await tabs()) === "Scene Transitions:false:-1,Audio Mixer:true:0" && !now.transitions && now.mixer.x === seen.land.x && now.mixer.h === seen.land.h - 26 && !(await wrong()), `${await tabs()} ${await wrong()}`);
  const roles = await page.$eval(".st-dk-tabs", (e) => `${e.getAttribute("role")} ${e.children[1].getAttribute("role")} ${document.getElementById(e.children[1].getAttribute("aria-controls"))?.getAttribute("role")}`);
  check("tabs: real tabs for a screen reader", roles === "tablist tab tabpanel", roles);
  await page.click('.st-dk-tab[data-tab="transitions"]');
  check("tabs: a click switches", !!(await boxes()).transitions && !(await boxes()).mixer && (await tabs()) === "Scene Transitions:true:0,Audio Mixer:false:-1");
  await page.focus('.st-dk-tab[data-tab="transitions"]');
  await page.keyboard.press("ArrowRight");
  check("tabs: the arrow keys switch and take the focus along", !!(await boxes()).mixer && await S_(() => document.activeElement.dataset.tab) === "mixer");
  await S_(() => PLUG.defs.get("recording").ctx.render());
  check("tabs: drawn again, the tab, its focus and its place stay", !!(await boxes()).mixer && !(await wrong()) && await S_(() => document.activeElement.dataset.tab) === "mixer");
  const tab = await page.locator('.st-dk-tab[data-tab="transitions"]').boundingBox();
  await page.mouse.move(tab.x + 20, tab.y + 10); await page.mouse.down(); await to(500, 200);
  const tabOut = await boxes();
  check("tabs: a tab dragged out takes that dock out", tabOut.transitions && tabOut.transitions.up && tabOut.mixer && !tabOut.mixer.up && !(await page.$(".st-dk-tabs")), JSON.stringify(tabOut.transitions));
  await page.mouse.up();
  now = await boxes();
  check("float: let go over the preview it stays floating there", now.transitions.up && sameBox(now.transitions, tabOut.transitions, 0) && (await lay()).up.join() === "transitions" && !(await wrong()));
  check("float: a floating dock has a close button too", await page.isVisible(DOCK("transitions", " .st-dk-x")) && !(await page.isVisible(DOCK("mixer", " .st-dk-x"))));
  await S_(() => PLUG.defs.get("recording").ctx.render());
  check("float: drawn again it is where it was", sameBox((await boxes()).transitions, now.transitions, 0));
  const g = now.transitions;
  await page.mouse.move(now.page.left + g.x + g.w - 3, now.page.top + g.y + g.h - 3); await page.mouse.down(); await to(g.x + g.w + 77, g.y + g.h + 47); await page.mouse.up();
  check("float: its corner makes it larger", Math.abs((await boxes()).transitions.w - g.w - 80) <= 3 && Math.abs((await boxes()).transitions.h - g.h - 50) <= 3, JSON.stringify((await boxes()).transitions));
  await page.click(DOCK("transitions", " .st-dk-x"));
  check("float: Close hides it", !(await boxes()).transitions && (await lay()).off.includes("transitions"));
  await reset();

  const twice = async (id) => { const p = await boxes(); await page.mouse.dblclick(p.page.left + p[id].x + 40, p.page.top + p[id].y + 14); await page.waitForTimeout(40); return boxes(); };
  now = await twice("sources");
  check("double click: the dock floats and the others close the gap", now.sources.up && (await row()) === "scenes,mixer,transitions,controls" && !(await wrong()));
  now = await twice("sources");
  check("double click: again puts it back where it was", ["scenes", "sources", "mixer", "view"].every((k) => sameBox(now[k], at0[k], 0)), JSON.stringify(now.sources));

  const pull = async (key, dx, dy) => { const s = await page.locator(`.st-dk-split[data-border="${key}"]`).boundingBox(), x = s.x + (dx ? 0 : s.width / 3), y = s.y + (dy ? 0 : s.height / 3); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 5 }); await page.waitForTimeout(40); await page.mouse.up(); return boxes(); };
  now = await pull("1:0", 80, 0);
  check("border: between two docks they share the change, the others stay", now.scenes.w === at0.scenes.w + 80 && now.sources.w === at0.sources.w - 80 && now.mixer.x === at0.mixer.x && now.controls.w === at0.controls.w, `${at0.scenes.w} -> ${now.scenes.w}`);
  await S_(() => PLUG.defs.get("recording").ctx.render());
  check("border: kept when drawn again", (await boxes()).scenes.w === now.scenes.w);
  now = await pull("1:0", 1500, 0);
  check("border: a dock never gets smaller than its content needs", now.sources.w === 150 && now.mixer.x === at0.mixer.x, `${now.sources.w}`);
  now = await pull(":0", 0, -60);
  check("border: at the preview it moves the whole row", now.view.h === at0.view.h - 60 && now.scenes.h === at0.scenes.h + 60);
  now = await pull(":0", 0, -2000);
  check("border: the preview keeps a sensible least size", now.view.h === 230 && !(await wrong()), `${now.view.h}`);
  await reset();
  await page.focus('.st-dk-split[data-border="1:1"]');
  await page.keyboard.press("ArrowLeft"); await page.keyboard.press("Shift+ArrowLeft");
  const val = await page.$eval('.st-dk-split[data-border="1:1"]', (e) => `${e.getAttribute("role")} ${e.getAttribute("aria-orientation")} ${+e.getAttribute("aria-valuenow") > 0} ${document.activeElement === e}`);
  now = await boxes();
  check("border: the arrow keys move it", now.sources.w === at0.sources.w - 60 && now.mixer.w === at0.mixer.w + 60 && val === "separator vertical true true", `${at0.sources.w} -> ${now.sources.w} ${val}`);
  await page.focus('.st-dk-split[data-border=":0"]');
  await page.keyboard.press("ArrowUp");
  check("border: up and down for the one under the preview", (await boxes()).view.h === at0.view.h - 10);
  await S_(() => PLUG.defs.get("recording").ctx.render());
  check("border: keeps the focus when the page is drawn again", await S_(() => document.activeElement.dataset.border) === ":0");
  await reset();

  await page.focus(DOCK("scenes", " .st-dk-name"));
  await page.keyboard.press("Enter");
  const items = await page.$$eval(".st-dk-menu [role=menuitem]", (e) => e.map((x) => x.textContent.trim()));
  check("keyboard: Enter on a title opens its menu", items.join() === "Move to the left,Move to the right,Move to the top,Move to the bottom,Float" && await S_(() => document.activeElement.dataset.to) === "left", items.join());
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter");
  now = await boxes();
  check("keyboard: Move to the right", now.scenes.x + now.scenes.w === now.page.w && now.scenes.h === now.view.h && !(await wrong()) && !(await page.$(".st-dk-menu")));
  check("keyboard: the focus is back on the title", await S_(() => document.activeElement.matches('[data-dock="scenes"] .st-dk-name')));
  for (const [n, name, fits] of [[1, "left", (d, p) => d.x === 0 && d.h === p.view.h], [3, "top", (d) => d.y === 0], [4, "bottom", (d, p) => d.y + d.h === p.page.h && d.w === p.page.w]]) {
    await page.keyboard.press("Enter");
    for (let i = 1; i < n; i++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    now = await boxes();
    check(`keyboard: Move to the ${name}`, fits(now.scenes, now) && !(await wrong()), JSON.stringify(now.scenes));
  }
  await page.keyboard.press("Enter"); await page.keyboard.press("End"); await page.keyboard.press("Enter");
  check("keyboard: Float", (await boxes()).scenes.up);
  await page.click(DOCK("scenes", " .st-dk-name"), { button: "right" });
  check("title: a right-click opens the same menu, which now says Dock", (await page.textContent('.st-dk-menu [data-to="float"]')).trim() === "Dock");
  await page.keyboard.press("Escape");
  check("title: Esc closes it", !(await page.$(".st-dk-menu")));
  await reset();

  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  const list = await page.$$eval(".st-dk-menu [data-pact=dock-toggle]", (e) => e.map((x) => `${x.dataset.dock}:${x.getAttribute("aria-checked")}`));
  check("menu: every dock with its check mark", list.join() === "scenes:true,sources:true,mixer:true,transitions:true,controls:true,stats:false,notes:false", list.join());
  const rest = await page.$$eval(".st-dk-menu button:not([data-pact=dock-toggle])", (e) => e.map((x) => x.textContent.trim()));
  check("menu: then Lock docks, Reset docks and full height", rest.join() === "Lock docks,Reset docks,Full-height docks on the left,Full-height docks on the right", rest.join());
  await page.keyboard.press("End"); await page.keyboard.press("ArrowUp"); await page.keyboard.press("Enter");
  check("menu: with the keyboard the focus stays on the line that was used", await S_(() => document.activeElement.dataset.side) === "left" && (await lay()).full.left);
  await page.keyboard.press("Enter");
  await page.click('.st-dk-menu [data-dock="transitions"]');
  check("menu: a click hides the dock, the menu stays open", !(await page.$(DOCK("transitions"))) && !!(await page.$(".st-dk-menu")) && !(await wrong()));
  await page.click('.st-dk-menu [data-dock="transitions"]');
  check("menu: again shows it where it was", sameBox((await boxes()).transitions, at0.transitions, 0));
  await page.click('.st-dk-menu [data-pact="dock-lock"]');
  await page.keyboard.press("Escape");
  await drag("mixer", 650, 200);
  await page.click(DOCK("mixer", " > h3"), { button: "right" });
  check("lock: no drag, no buttons, no menu", (await row()) === STANDARD && !(await page.$(".st-dk-area .st-dk-btns button")) && !(await page.$(".st-dk-menu")));
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  check("lock: has its check mark", (await page.getAttribute('.st-dk-menu [data-pact="dock-lock"]', "aria-checked")) === "true");
  await page.click('.st-dk-menu [data-pact="dock-lock"]');
  await page.mouse.click(at0.page.left + 300, at0.page.top + 300);
  check("menu: a click elsewhere closes it", !(await page.$(".st-dk-menu")));

  const [pop] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("mixer", ' [data-pact="dock-pop"]'))]);
  await pop.waitForSelector('.st-obs-pop [data-dock="mixer"] .st-mixer', { timeout: 5000 }).catch(() => {});
  check("pop out: the mixer is in its own window", !!(await pop.$('.st-obs-pop [data-dock="mixer"] .st-strip')), await pop.evaluate(() => document.body.innerHTML.slice(0, 200)));
  check("pop out: and no longer on the page, which closes the gap", !(await page.$(DOCK("mixer"))) && !(await wrong()));
  check("pop out: the window's title names the dock", (await pop.title()) === "Audio Mixer - Glint", await pop.title());
  const accent = async (pg) => pg.evaluate(() => getComputedStyle(document.querySelector(".st-dk-h")).getPropertyValue("color") + "|" + getComputedStyle(document.documentElement).getPropertyValue("--accent").trim());
  check("pop out: the window has the page's theme", (await accent(pop)).split("|")[1] === (await accent(page)).split("|")[1], `${await accent(pop)} vs ${await accent(page)}`);
  const loud = () => S_(() => { const m = S.settings.plugins.recording.mix.mic; return m.on && !m.muted; });
  const was = await loud();
  await pop.click('[data-pact="mix-mute"][data-k="mic"]');
  await page.waitForTimeout(300);
  check("pop out: its buttons work (the microphone muted from the window)", (await loud()) === !was);
  check("pop out: the window shows it at once", await pop.$eval(".st-strip:has([data-k=\"mic\"])", (e) => e.classList.contains("muted")).catch(() => false) === was);
  await S_(() => { S.settings.theme = "ember"; window.applyGlintTheme("ember", S.settings.custom_css); Object.assign(S.settings.plugins.recording.mix.mic, { on: true, muted: false }); PLUG.defs.get("recording").ctx.render(); });
  await page.waitForTimeout(300);
  await S_(() => { S.settings.keybinds.push({ id: "kb-pop", key: "F7", action: "plugin:recording:mute-mic", ctrl: false, shift: false, alt: false, win: false }); window.__mockCalls.length = 0; });
  await pop.keyboard.press("F7");
  await pop.evaluate(() => window.dispatchEvent(new Event("blur")));
  const keysTold = await S_(() => window.__mockCalls.filter(([c]) => c === "window_key" || c === "window_left").map(([c, x]) => (c === "window_key" ? `${x.code} ${x.down}` : "left")).join());
  check("pop out: a keybind works while the window has the focus", keysTold === "F7 true,F7 false,left", keysTold);
  await S_(() => { S.settings.keybinds.pop(); Object.assign(S.settings.plugins.recording.mix.mic, { on: true, muted: false }); PLUG.defs.get("recording").ctx.render(); });
  check("pop out: a new theme reaches the window", (await accent(pop)).split("|")[1] === (await accent(page)).split("|")[1] && !(await pop.$(".st-strip.muted:has([data-k=\"mic\"])")), `${await accent(pop)} vs ${await accent(page)}`);
  await pop.close();
  await page.waitForSelector(DOCK("mixer"), { timeout: 3000 }).catch(() => {});
  check("pop out: closing the window docks it again where it was", sameBox((await boxes()).mixer, at0.mixer, 0));

  await page.click(DOCK("mixer", ' [data-pact="rp-audio"]'));
  await page.waitForSelector(".st-aud-dlg .st-aud-dev[data-dev]", { timeout: 3000 }).catch(() => {});
  const devs = await page.$$eval(".st-aud-dlg .st-aud-dev", (e) => e.map((x) => `${x.dataset.out}:${x.dataset.dev}`));
  check("audio: the + lists inputs and outputs, virtual cables too", devs.includes("0:CABLE Output (VB-Audio Virtual Cable)") && devs.includes("0:Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)") && devs.includes("1:CABLE Input (VB-Audio Virtual Cable)"), devs.join(" | "));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "audio-add.png") });
  await page.click('.st-aud-dlg [data-dev="CABLE Output (VB-Audio Virtual Cable)"]');
  check("audio: picking one closes the window and adds a fader", !(await page.$(".st-aud-dlg")) && !!(await page.$(DOCK("mixer", ' .st-strip [title="CABLE Output (VB-Audio Virtual Cable)"]'))));
  await page.click(DOCK("mixer", ' [data-pact="rp-audio"]'));
  check("audio: one already in the mixer cannot be added twice", await page.$eval('.st-aud-dlg [data-dev="CABLE Output (VB-Audio Virtual Cable)"][data-out="0"]', (e) => e.disabled));
  await page.click('.st-aud-dlg [data-dev="CABLE Input (VB-Audio Virtual Cable)"]');
  const ins = await S_(() => S.settings.plugins.recording.mix.inputs.map((x) => `${x.out ? 1 : 0}:${x.device}`));
  check("audio: kept as an input and an output capture", ins.join() === "0:CABLE Output (VB-Audio Virtual Cable),1:CABLE Input (VB-Audio Virtual Cable)", ins.join());
  await page.click('[data-pact="rp-add"]');
  await page.click('.st-add-dlg [data-pact="rp-audio"][data-out="1"]');
  check("audio: Add Source opens the same window", !!(await page.$(".st-aud-dlg")));
  await page.click('.st-aud-dlg [data-pact="rp-close"]');
  await S_(() => { S.settings.plugins.recording.mix.inputs = []; PLUG.defs.get("recording").ctx.render(); });

  await page.selectOption(DOCK("transitions", " select"), "fade");
  await page.fill(DOCK("transitions", ' [data-studio="fade_ms"]'), "300");
  await page.press(DOCK("transitions", ' [data-studio="fade_ms"]'), "Tab");
  check("transitions: Fade has its duration", await S_(() => S.settings.plugins.recording.fade_ms) === 300);
  await page.selectOption(DOCK("transitions", " select"), "cut");
  check("transitions: Cut has none", !(await page.$('[data-studio="fade_ms"]')));
  check("docks: no errors", errors.length === 0, errors.join(" | "));
  await page.context().close();
}

async function dockKeepTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const { boxes, row, grab, to, drag, dragOn, lay, wrong, reset } = dockHands(page, "stream");
  const redraw = () => S_(() => PLUG.defs.get("recording").ctx.render());
  await S_(() => { __stSet({ camera_access: "allow" }); goPage("p:stream:stream"); });
  await page.waitForSelector('.st-obs[data-mode="stream"] .st-dk-area');
  check("stream: Chat at the right of the row of OBS", (await row()) === "scenes,sources,mixer,transitions,controls,chat" && !(await wrong()), await row());
  check("chat: the Stream page has a Chat dock", !!(await page.$(DOCK("chat", " .st-chat-dock .st-chat-send"))));

  await S_(() => { window.__stSrc().push({ id: "web-t", type: "web", url: "http://127.0.0.1:4173/tools/fixtures/none.html", x: 0.1, y: 0.1, w: 0.3, h: 0.3, pw: 400, ph: 300, css: "", crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true },
    { id: "vid-t", type: "video", file: "/tools/player_test.mp4", name: "v", loop: true, x: 0.5, y: 0.5, w: 0.3, h: 0.3, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true }); });
  await redraw();
  const plays = fs.existsSync(path.join(__dirname, "player_test.mp4"));
  if (plays) await page.waitForFunction(() => { const v = document.querySelector(".st-stage video"); return v && v.currentTime > 0.3; }, null, { timeout: 8000 }).catch(() => {});
  await S_(() => { window.__web = document.querySelector(".st-webpg"); window.__loads = 0; window.__web.addEventListener("load", () => window.__loads++); window.__vid = document.querySelector(".st-stage video"); window.__at = window.__vid.currentTime; });
  await redraw(); await redraw();
  await page.waitForTimeout(300);
  const runs = await S_(() => ({ web: document.querySelector(".st-webpg") === window.__web, loads: window.__loads, vid: document.querySelector(".st-stage video") === window.__vid, on: !window.__vid.paused, at: window.__at, now: window.__vid.currentTime, left: document.querySelectorAll(".st-kept").length }));
  check("redraw: a web page on the preview is not loaded again", runs.web && runs.loads === 0 && runs.left === 0, JSON.stringify(runs));
  if (plays) check("redraw: a video goes on where it was", runs.vid && runs.on && runs.now >= runs.at && runs.now - runs.at < 5, JSON.stringify(runs));
  await S_(() => { const k = window.__stSrc(); k.splice(k.findIndex((x) => x.id === "web-t"), 1); });
  await redraw();
  check("redraw: a source that is gone is gone", !(await page.$(".st-webpg")) && !(await page.$(".st-kept")));

  await S_(() => { const s = S.settings.plugins.recording; for (let i = 2; i < 30; i++) s.scenes.push({ id: `s${i}`, name: `Number ${i}`, sources: [] }); });
  await redraw();
  await page.$eval(DOCK("scenes", " .st-plist"), (e) => { e.scrollTop = 200; });
  await redraw();
  check("redraw: a list stays scrolled", (await page.$eval(DOCK("scenes", " .st-plist"), (e) => e.scrollTop)) === 200);
  await page.click('.st-obs-bar [data-pact="dock-menu"]'); await page.click('.st-dk-menu [data-dock="notes"]'); await page.keyboard.press("Escape");
  await page.fill(".st-notes", "one two three");
  await page.$eval(".st-notes", (e) => { e.focus(); e.setSelectionRange(3, 5); });
  await redraw();
  check("redraw: a text keeps the focus and the caret", await S_(() => { const e = document.activeElement; return e.matches(".st-notes") && e.selectionStart === 3 && e.selectionEnd === 5 && e.value === "one two three"; }));

  await grab("mixer");
  await to(650, 200);
  await redraw(); await S_(() => render());
  await to(500, 260);
  const mid = await boxes();
  check("redraw: a drag goes on through it", mid.mixer.up && mid.mixer.x === 460 && !!(await page.$(".st-dk-lift")), JSON.stringify(mid.mixer));
  await page.mouse.up();
  await page.waitForTimeout(100);
  check("redraw: and it ends where the dock was let go", sameBox((await boxes()).mixer, mid.mixer, 0) && (await lay()).up.join() === "mixer" && !(await page.$(".st-dk-lift, .st-dk-moving")));
  const h0 = (await boxes()).view.h, sp = await page.locator('.st-dk-split[data-border=":0"]').boundingBox();
  await page.mouse.move(sp.x + 900, sp.y); await page.mouse.down(); await page.mouse.move(sp.x + 900, sp.y - 20, { steps: 3 });
  await redraw();
  await page.mouse.move(sp.x + 900, sp.y - 50, { steps: 3 }); await page.waitForTimeout(60);
  const h1 = (await boxes()).view.h;
  await page.mouse.up(); await page.waitForTimeout(100);
  check("redraw: a border goes on being dragged through it", h1 === h0 - 50 && (await boxes()).view.h === h1, `${h0} -> ${h1}`);
  const calls = await S_(async () => {
    let n = 0;
    const seen = new MutationObserver((l) => { n += l.length; });
    seen.observe(document.querySelector(".st-stage"), { subtree: true, childList: true });
    await new Promise((r) => setTimeout(r, 200));
    seen.disconnect(); return n;
  });
  check("drag: the preview itself is not built anew", calls === 0, `${calls}`);

  await page.evaluate(() => goPage("p:recording:record"));
  await page.waitForSelector('.st-obs[data-mode="record"]');
  check("two pages: Record has a layout of its own", (await row()) === "scenes,sources,mixer,transitions,controls" && !(await page.$(DOCK("chat"))));
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  await page.click('[data-pact="studio-close"]');
  await page.evaluate(() => goPage("p:stream:stream"));
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  check("Studio Mode: its own page, no dock left over", !(await page.$(".st-dk-area, .st-dk-float")));
  await page.click('[data-pact="studio-close"]');
  await page.waitForSelector(".st-dk-area");
  check("Studio Mode: afterwards the docks are where they were, the floating one too", sameBox((await boxes()).mixer, mid.mixer, 0) && !(await wrong()));
  await reset();

  const [cw] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("chat", ' [data-pact="dock-pop"]'))]);
  await cw.waitForSelector(".st-chat-dock .st-chat-in", { timeout: 5000 }).catch(() => {});
  check("chat: popped out into its own window, with its box to type in", !!(await cw.$(".st-chat-dock .st-chat-in")) && !(await page.$(DOCK("chat"))));
  await page.evaluate(() => goPage("p:recording:record"));
  await cw.click('[data-pact="dock-in"]');
  await page.evaluate(() => goPage("p:stream:stream"));
  await page.waitForSelector(DOCK("chat"), { timeout: 3000 }).catch(() => {});
  check("chat: Dock in the window puts it back", cw.isClosed() && (await row()).endsWith("controls,chat"));

  const put = async (docks) => { await S_((d) => { S.settings.plugins.recording.docks = d; goPage("library"); goPage("p:stream:stream"); }, docks); await page.waitForSelector(".st-dk-area"); return boxes(); };
  let b = await put({ stream: { made: 1, order: ["mixer", "scenes"], hidden: ["transitions"], w: { mixer: 3, chat: 1, feed: 2 }, at: {}, side: ["chat", "feed"], extra: ["feed"], sw: 400, h: 320, mix: "h" } });
  check("old layout: opens as the same picture", b.chat.x + b.chat.w === b.page.w && b.chat.w === 400 && b.chat.y === 0 && b.feed.y + b.feed.h === b.page.h && Math.abs(b.feed.h / b.chat.h - 2) < 0.02 && b.mixer.h === 320 && (await row()) === "mixer,sources,scenes,controls,chat,feed" && !(await wrong()), `${await row()} ${JSON.stringify(b)}`);
  check("old layout: the mixer still lies down", !!(await page.$(DOCK("mixer", ".st-obs-mixh"))));
  b = await put({ stream: { v: 2, tree: { dir: "row", kids: [{ ids: ["chat"], on: "chat" }], sizes: [1] } } });
  check("a broken layout opens as the standard one", (await row()) === "scenes,sources,mixer,transitions,controls,chat" && !(await wrong()), await row());

  await page.setViewportSize({ width: 980, height: 620 });
  await page.waitForTimeout(150);
  await drag("chat", (await boxes()).page.w - 40, 120);
  await drag("scenes", 40, 120);
  b = await boxes();
  check("narrow window: nothing sticks out, is covered or gets too small", !(await wrong()) && b.view.w >= 380 && b.view.h >= 200 && Object.entries(b).every(([k, r]) => ["page", "land"].includes(k) || r.w >= 120), `${await wrong()} ${JSON.stringify(b)}`);
  const bar = await page.$eval(".st-obs-bar", (e) => ({ wide: e.scrollWidth - e.clientWidth, out: [...e.querySelectorAll("button")].filter((x) => x.getBoundingClientRect().right > e.getBoundingClientRect().right + 1).length }));
  check("narrow window: the bar under the preview fits", bar.wide <= 1 && !bar.out, JSON.stringify(bar));
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  const menu = await page.$eval(".st-dk-menu", (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; });
  check("narrow window: the menu is all on the screen", menu);
  await page.keyboard.press("Escape");
  const fits = (sel_) => page.$$eval(sel_, (e) => e.flatMap((bar) => [...bar.querySelectorAll("button")].filter((b) => { const r = b.getBoundingClientRect(), q = bar.getBoundingClientRect(); return r.width && (r.right > q.right + 1 || r.bottom > q.bottom + 1 || r.left < q.left); }).map((b) => b.title || b.textContent)));
  await S_(() => { S.settings.plugins.stream.dests = { tiktok: { on: true, url: "rtmp://x", key: "y" } }; });
  await redraw();
  const cutBar = await fits(".st-obs-bar, .st-dk-area .st-obs-tools");
  check("narrow window: with Widescreen and Vertical too, every button of the bars is on the screen", !!(await page.$('.st-obs-bar [data-pact="layout-tall"]')) && !cutBar.length, cutBar.join(" | "));
  await S_(() => { S.settings.plugins.stream.dests = null; });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.waitForTimeout(150);
  check("narrow window: made wide again the docks fill it", !(await wrong()));

  await page.evaluate(() => localStorage.setItem("mock.settings", JSON.stringify({ language: "el" })));
  await page.reload();
  await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && PLUG.defs.size === 2 && S.settings);
  await S_(() => { (S.settings.plugins.recording ||= {}).pause_clips = "keep"; goPage("p:stream:stream"); });
  await page.waitForSelector(".st-dk-area");
  await dragOn("mixer", "transitions");
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  const words = `${await page.textContent(".st-dk-menu")} ${await page.textContent(".st-dk-tabs")}`;
  check("Greek: the menu and the tabs are in Greek", /Κλείδωμα πάνελ/.test(words) && /Πάνελ σε όλο το ύψος δεξιά/.test(words) && !/dock|Audio Mixer/i.test(words), words);
  const cut = await page.$$eval(".st-dk-menu .st-dk-mi, .st-obs-ctl .st-obs-c", (e) => e.filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent.trim()));
  check("Greek: no menu line or button is cut off", !cut.length && !(await wrong()), cut.join(" | "));
  check("docks on both pages: no errors", errors.length === 0, errors.join(" | "));
  await page.context().close();
}

/** The Record page with a text and a web page in its scene, and a count of what is saved. */
async function dockPage(browser, errors) {
  const page = await open(browser, [], errors);
  page.setDefaultTimeout(5000);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    goPage("p:recording:record");
    const at = { x: 0.1, y: 0.1, w: 0.3, h: 0.3, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
    window.__stSrc().push({ id: "txt-t", type: "text", text: "Hello", font: "sans", color: "#ffffff", size: 0.1, ...at }, { id: "web-t", type: "web", url: "http://127.0.0.1:4173/tools/fixtures/none.html", pw: 400, ph: 300, css: "", ...at });
    S.settings.plugins.recording.scenes.push({ id: "other", name: "Other", sources: [] });
    const c = PLUG.defs.get("recording").ctx, save = c.save;
    window.__saves = 0;
    // A dock's own window saves where it stands a moment after it opened (popWatch), whatever the test does then.
    c.save = (...a) => { if (!/\bpopWatch\b/.test(new Error().stack)) window.__saves++; return save(...a); };
    c.render();
  });
  /** As something else in Glint does it, whose error nobody but the crash report sees. */
  const redraw = async () => { const bad = await S_(() => { try { PLUG.defs.get("recording").ctx.render(); return ""; } catch (e) { return e.message; } }); if (bad) errors.push(bad); };
  const saves = async (act) => { await S_(() => { window.__saves = 0; }); await act(); await page.waitForTimeout(60); return S_(() => window.__saves); };
  const type = async (sel_, text) => { await page.focus(sel_); await page.keyboard.press("Control+A"); await page.keyboard.type(text.slice(0, -1)); await redraw(); await page.keyboard.type(text.slice(-1)); await redraw(); await redraw(); };
  const fade = () => S_(() => S.settings.plugins.recording.fade_ms), names = () => S_(() => S.settings.plugins.recording.scenes.map((x) => x.name).join());
  return { page, S_, redraw, saves, type, fade, names };
}
const FADE = '[data-studio="fade_ms"]';
/** How many listeners of a kind something in a window has. */
async function ears(page, what, type) {
  const cdp = await page.context().newCDPSession(page);
  const { result } = await cdp.send("Runtime.evaluate", { expression: what });
  const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
  await cdp.detach();
  return listeners.filter((l) => l.type === type).length;
}

async function dockTypeTest(browser) {
  const errors = [], { page, S_, redraw, saves, type, fade, names } = await dockPage(browser, errors);
  const src = (id) => S_((v) => { const x = window.__stSrc().find((y) => y.id === v); return { text: x.text, label: x.label || "", x: Math.round(x.x * 1920), css: x.css, bright: x.vf && x.vf.bright }; }, id);
  const src0 = () => S_(() => S.settings.plugins.recording.scenes[0].sources.find((x) => x.id === "txt-t").text);
  const pane = async (id, pact) => {
    if (await page.$(".st-obs-win")) await page.click('.st-obs-win [data-pact="rp-close"]');
    if (await page.getAttribute(DOCK("sources", ` [data-src-row="${id}"]`), "aria-pressed") !== "true") await page.click(DOCK("sources", ` [data-src-row="${id}"]`));
    await page.click(`.st-obs-bar [data-pact="${pact}"]`);
  };
  const TEXT = '.st-obs-win [data-st="text"]';
  const leave = { "a click elsewhere": () => page.click(".st-obs-status, .st-obs-sel"), Tab: () => page.keyboard.press("Tab"), Enter: () => page.keyboard.press("Enter"), "Close of the popup": () => page.click('.st-obs-win [data-pact="rp-close"]') };
  for (const [how, act] of Object.entries(leave)) {
    await pane("txt-t", "rp-props");
    const text = `Typed, then ${how}`;
    const n = await saves(async () => { await type(TEXT, text); await act(); });
    const once = (await src("txt-t")).text === text && n === 1;
    const more = await saves(async () => { if (await page.$(TEXT)) { await page.keyboard.press("Tab"); await page.click(".st-obs-sel"); } await redraw(); });
    check(`typing: a redraw in between, then ${how}: saved, once`, once && more === 0, `${JSON.stringify(await src("txt-t"))}, ${n} and ${more} saves`);
  }
  await pane("txt-t", "rp-props");
  const kept = (await src("txt-t")).text;
  let n = await saves(async () => { await type(TEXT, "not this"); await page.keyboard.press("Escape"); });
  check("typing: Esc puts back what was there", n === 0 && await page.inputValue(TEXT) === kept, `${n} saves, ${await page.inputValue(TEXT)}`);
  n = await saves(() => page.keyboard.press("Tab"));
  check("typing: and leaving the box then saves nothing", n === 0 && (await src("txt-t")).text === kept, `${n} saves, ${(await src("txt-t")).text}`);
  n = await saves(async () => { await type(TEXT, "something"); await type(TEXT, kept); await page.keyboard.press("Tab"); });
  check("typing: the same text as before saves nothing", n === 0 && (await src("txt-t")).text === kept, `${n} saves`);
  n = await saves(async () => { await type('.st-obs-win [data-st="x"]', "345"); await page.keyboard.press("Tab"); });
  check("typing: a number box too", n === 1 && (await src("txt-t")).x === 345, `${n} saves, ${(await src("txt-t")).x}`);
  await page.focus('.st-obs-win [data-st="x"]');
  await page.keyboard.press("End"); await page.keyboard.press("Backspace"); await redraw(); await page.keyboard.type("9"); await redraw();
  check("typing: the caret of a number box stays", await page.inputValue('.st-obs-win [data-st="x"]') === "349", await page.inputValue('.st-obs-win [data-st="x"]'));
  await page.keyboard.press("Escape");
  await pane("web-t", "rp-props");
  n = await saves(async () => { await type('.st-obs-win [data-st="css"]', "body{}"); await page.keyboard.press("Tab"); });
  check("typing: a box of several lines too", n === 1 && (await src("web-t")).css === "body{}", `${n} saves, ${(await src("web-t")).css}`);
  const URL_ = '.st-obs-win [data-st="url"]';
  await type(URL_, "https://streamlabs.com/alert-box/v3/0123456789ABCDEF");
  check("typing: a secret address stays hidden through a redraw", await page.getAttribute(URL_, "type") === "password", await page.getAttribute(URL_, "type"));
  await page.keyboard.press("Escape");
  check("typing: and Esc shows the plain address from before", await page.getAttribute(URL_, "type") === "text" && (await page.inputValue(URL_)).endsWith("none.html"), await page.inputValue(URL_));
  await pane("web-t", "rp-filters");
  await page.click('.st-obs-win [data-pact="vf-cc"]');
  n = await saves(async () => { await type('.st-obs-win [data-st="vf-bright"]', "25"); await page.keyboard.press("Tab"); });
  check("typing: Filters too", n === 1 && (await src("web-t")).bright === 25, `${n} saves, ${(await src("web-t")).bright}`);
  await page.click('.st-obs-win [data-pact="rp-close"]');
  await page.selectOption(DOCK("transitions", " select"), "fade");
  n = await saves(async () => { await type(DOCK("transitions", ` ${FADE}`), "450"); await page.keyboard.press("Tab"); });
  check("typing: the duration of Fade too", n === 1 && await fade() === 450, `${n} saves, ${await fade()}`);
  n = await saves(async () => { await type(DOCK("transitions", ` ${FADE}`), "700"); await page.keyboard.press("Escape"); await page.keyboard.press("Tab"); });
  check("typing: Esc there puts back what was saved last", n === 0 && await fade() === 450 && await page.inputValue(DOCK("transitions", ` ${FADE}`)) === "450", `${n} saves, ${await page.inputValue(DOCK("transitions", ` ${FADE}`))}`);
  await page.click(DOCK("scenes", ' [data-pact="sc-rename"]'));
  n = await saves(async () => { await page.keyboard.type("My sce"); await redraw(); await page.keyboard.type("ne"); await redraw(); await page.keyboard.press("Enter"); });
  check("typing: a new name for a scene goes through a redraw", n === 1 && (await names()) === "My scene,Other", `${n} saves, ${await names()}`);
  const stage = await page.locator(".st-stage").boundingBox(), into = {
    "the empty preview": () => page.mouse.click(stage.x + stage.width * 0.9, stage.y + stage.height * 0.9),
    "another source on the preview": async () => { const b = await page.locator('.st-stage .st-src[data-src="web-t"]').boundingBox(); await page.mouse.click(b.x + b.width - 10, b.y + b.height - 10); },
    "another source in the list": () => page.click(DOCK("sources", ' [data-src-row="web-t"]')),
  };
  await S_(() => { window.__stSrc().find((x) => x.id === "web-t").x = 0.5; });
  for (const [what, act] of Object.entries(into)) {
    await pane("txt-t", "rp-props");
    const web = JSON.stringify(await src("web-t"));
    n = await saves(async () => { await page.fill('.st-obs-win [data-st="label"]', `Left for ${what}`); await act(); });
    check(`typing: a click on ${what} saves it, with the source it was typed for`, n === 1 && (await src("txt-t")).label === `Left for ${what}` && JSON.stringify(await src("web-t")) === web, `${n} saves, ${JSON.stringify(await src("txt-t"))}, ${JSON.stringify(await src("web-t"))}`);
    await redraw();
  }
  await pane("txt-t", "rp-props");
  await type(TEXT, "Before the switch");
  await S_(() => window.GlintStudio.switchLive("other"));
  check("typing: a key that switches the scene closes the popup and saves it", !(await page.$(".st-obs-win")) && await S_(() => S.settings.plugins.recording.scenes[0].sources.find((x) => x.id === "txt-t").text) === "Before the switch", await S_(() => S.settings.plugins.recording.scenes[0].sources.map((x) => x.text).join()));
  await S_((v) => window.GlintStudio.switchLive(v), await S_(() => S.settings.plugins.recording.scenes[0].id));
  if (await page.$(".st-obs-win")) await page.click('.st-obs-win [data-pact="rp-close"]');
  await page.click(DOCK("sources", ' [data-src-row="txt-t"]'), { button: "right" });
  await page.click('.st-srcmenu [data-pact="src-rename"]');
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Half a name");
  await S_(() => window.GlintStudio.switchLive("other"));
  const first = () => S_(() => S.settings.plugins.recording.scenes[0]);
  check("typing: a source's new name is kept when a key switches the scene", (await first()).sources.find((x) => x.id === "txt-t").label === "Half a name" && !(await page.$(".st-rename")), JSON.stringify((await first()).sources.map((x) => x.label)));
  await S_((v) => window.GlintStudio.switchLive(v), (await first()).id);
  check("typing: and its box does not open again", !(await page.$(".st-rename")));
  await page.click(DOCK("sources", ' [data-src-row="screen"]'), { button: "right" });
  await page.click('.st-srcmenu [data-pact="src-rename"]');
  await page.keyboard.press("Control+A");
  await page.keyboard.type("My game");
  await S_(() => window.GlintStudio.switchLive("other"));
  const screens = await S_(() => S.settings.plugins.recording.scenes.map((s) => (s.sources.find((x) => x.id === "screen") || {}).label || ""));
  check("typing: the screen has the same id in every scene, and only the first gets the name", screens[0] === "My game" && screens.slice(1).every((n) => n !== "My game") && !(await page.$(".st-rename")), JSON.stringify(screens));
  await S_((v) => window.GlintStudio.switchLive(v), (await first()).id);
  await S_(() => { S.settings.plugins.recording.transition = "fade"; PLUG.defs.get("recording").ctx.render(); });
  await page.fill(FADE, "820");
  await S_(() => { const s = S.settings.plugins.recording; s.transition = "cut"; PLUG.defs.get("recording").ctx.render(); });
  check("typing: a duration is kept when its box goes away", (await fade()) === 820, String(await fade()));
  check("typing: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await pane("txt-t", "rp-props");
  await type(TEXT, "Before the library");
  await page.click('.side [data-page="library"]');
  check("typing: a click on another page saves it", (await src0()) === "Before the library", await src0());
  await page.context().close();
}

async function dockPopTest(browser) {
  const errors = [], { page, S_, redraw, saves, fade, names } = await dockPage(browser, errors);
  let n = 0;
  await page.selectOption(DOCK("transitions", " select"), "fade");
  const [pop] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("transitions", ' [data-pact="dock-pop"]'))]);
  await pop.waitForSelector(`.st-obs-pop ${FADE}`);
  const popEars = async () => [await ears(pop, 'document.querySelector(".st-obs-pop")', "change"), await ears(pop, "document", "change")].join();
  const ears0 = await popEars();
  for (let i = 0; i < 8; i++) await redraw();
  check("pop out: redraws add no listeners to its window", await popEars() === ears0, `${ears0} -> ${await popEars()}`);
  const each = [];
  for (const v of ["cut", "fade", "cut", "fade"]) each.push(await saves(() => pop.selectOption("select", v)));
  check("pop out: each switch of Cut and Fade saves once", each.join() === "1,1,1,1", each.join());
  await S_(() => goPage("library"));
  await pop.selectOption("select", "cut");
  await page.waitForTimeout(60);
  const gone = !(await pop.$(FADE));
  await pop.selectOption("select", "fade");
  await page.waitForTimeout(60);
  check("pop out: Duration comes and goes while Glint shows another page", gone && !!(await pop.$(FADE)));
  await S_(() => goPage("p:recording:record"));
  n = await saves(async () => { await pop.fill(FADE, "800"); await redraw(); await pop.press(FADE, "Enter"); await pop.press(FADE, "Tab"); });
  check("pop out: a typed duration is saved, once", n === 1 && await fade() === 800, `${n} saves, ${await fade()}`);
  n = await saves(async () => { await pop.fill(FADE, "900"); await pop.press(FADE, "Escape"); await pop.press(FADE, "Tab"); });
  check("pop out: Esc saves nothing", n === 0 && await fade() === 800, `${n} saves, ${await fade()}`);
  await pop.fill(FADE, "600");
  await Promise.all([pop.waitForEvent("close"), pop.close({ runBeforeUnload: true })]);
  await page.waitForSelector(DOCK("transitions"), { timeout: 3000 }).catch(() => {});
  check("pop out: what was typed is saved when its window is closed", await fade() === 600, `${await fade()}`);
  const [pop2] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("scenes", ' [data-pact="dock-pop"]'))]);
  await pop2.waitForSelector(".st-obs-pop .st-plist");
  await pop2.click('[data-pact="sc-rename"]');
  await pop2.waitForSelector(".st-rename");
  await pop2.keyboard.press("Control+A"); await pop2.keyboard.type("Again");
  await redraw(); await page.waitForTimeout(60);
  await pop2.keyboard.press("Enter");
  await page.waitForTimeout(60);
  check("pop out: a name being typed goes through a redraw", (await names()).startsWith("Again,") && !(await pop2.$(".st-rename")), await names());
  check("pop out: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function dockEndTest(browser) {
  const errors = [], { page, S_, redraw } = await dockPage(browser, errors);
  const { boxes, row, grab, to, lay, reset, dragOn } = dockHands(page);
  const devtools = await page.context().newCDPSession(page);
  const STANDARD = "scenes,sources,mixer,transitions,controls", at0 = await boxes();
  const still = async () => !(await page.$(".st-dk-lift, .st-dk-moving, .st-dk-pulling, .st-dk-split.dragging")) && await page.$eval(".st-dk-land", (e) => e.hidden);
  const loose = (x, y) => devtools.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(x), y: Math.round(y), buttons: 0 });
  const drawn = () => S_(() => { const was = document.querySelector(".st-obs"); PLUG.defs.get("recording").ctx.render(); return document.querySelector(".st-obs") !== was; });
  const p = at0.page;
  await grab("mixer");
  await loose(p.left + 650, p.top + 200);
  await page.waitForTimeout(60);
  await loose(p.left + 660, p.top + 210);
  await page.waitForTimeout(60);
  check("drag: a button let go where nobody saw it lifts nothing", await still() && (await row()) === STANDARD, await row());
  check("drag: and the page is drawn again", await drawn());
  await page.mouse.up();
  const ends = {
    "the button is no longer held": async () => { await loose(p.left + 660, p.top + 210); },
    "the pointer is taken away": () => S_(() => document.querySelector(".st-dk-area").releasePointerCapture(window.__pid)),
    Esc: () => page.keyboard.press("Escape"),
    "the window loses the focus": () => S_(() => window.dispatchEvent(new Event("blur"))),
  };
  await S_(() => document.addEventListener("pointerdown", (e) => { window.__pid = e.pointerId; }, true));
  for (const [when, act] of Object.entries(ends)) {
    await grab("mixer"); await to(650, 200);
    const up = !!(await page.$(".st-dk-lift"));
    await act();
    await page.waitForTimeout(60);
    const ended = await still();
    await page.mouse.move(p.left + 500, p.top + 260);
    await page.waitForTimeout(60);
    check(`drag: ends when ${when}, and the dock is back`, up && ended && await still() && sameBox((await boxes()).mixer, at0.mixer, 0), JSON.stringify((await boxes()).mixer));
    await page.mouse.up();
    await redraw();
  }
  await dragOn("mixer", "transitions");
  const tabs = () => page.$$eval(".st-dk-tab", (e) => e.filter((x) => x.checkVisibility()).map((x) => x.dataset.tab).join());
  for (const [when, act] of Object.entries(ends)) {
    const tab = await page.locator('.st-dk-tab[data-tab="mixer"]').boundingBox();
    await page.mouse.move(tab.x + 20, tab.y + 10); await page.mouse.down(); await to(500, 200);
    await act();
    // The browser says that a pointer was taken away with the pointer's next move.
    await page.mouse.move(p.left + 505, p.top + 204);
    await page.waitForTimeout(60);
    check(`tab: back in its place when ${when}`, await still() && (await tabs()) === "transitions,mixer", await tabs());
    await page.mouse.up();
    await redraw();
  }
  /** A finger that is gone before the first frame: the browser then refuses to hold the pointer. */
  const flick = (sel_, dx, dy) => S_(([s, x, y]) => {
    const el = document.querySelector(s), r = el.getBoundingClientRect(), a = { bubbles: true, cancelable: true, pointerId: 77, pointerType: "touch", isPrimary: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...a, button: 0, buttons: 1 }));
    const b = { ...a, clientX: a.clientX + x, clientY: a.clientY + y };
    el.dispatchEvent(new PointerEvent("pointermove", { ...b, button: -1, buttons: 1 }));
    el.dispatchEvent(new PointerEvent("pointerup", { ...b, button: 0, buttons: 0 }));
  }, [sel_, dx, dy]);
  await flick('.st-dk-tab[data-tab="mixer"]', 0, -400);
  await page.waitForTimeout(60);
  check("tab: a quick flick with a finger takes the dock out", (await lay()).up.join() === "mixer" && await still() && !!(await boxes()).mixer, `${(await lay()).up.join()} ${errors.join(" | ")}`);
  const was = (await boxes()).mixer;
  await flick(DOCK("mixer", " .st-dk-rs-se"), 40, 30);
  await page.waitForTimeout(60);
  check("corner: a quick flick sizes the dock", (await boxes()).mixer.w === was.w + 40 && (await boxes()).mixer.h === was.h + 30, JSON.stringify([was, (await boxes()).mixer]));
  const h = (await boxes()).view.h;
  await flick('.st-dk-split[data-border=":0"]', 0, -30);
  await page.waitForTimeout(60);
  check("border: a quick flick moves it", (await boxes()).view.h === h - 30 && await still(), `${h} -> ${(await boxes()).view.h}`);
  const order = () => page.evaluate(() => [".st-dk-lift", ".st-dk-land"].map((s) => +getComputedStyle(document.querySelector(s)).zIndex));
  await grab("mixer"); await to(60, 250);
  const z = await order();
  check("drag: a dock that already floated is over the place it would land in", z[0] > z[1], z.join());
  await page.keyboard.press("Escape"); await page.mouse.up();
  await grab("scenes"); await to(400, 250);
  await S_(() => goPage("library"));
  await page.mouse.up();
  await page.waitForTimeout(100);
  const left = await page.evaluate(() => S.page === "library" && !document.querySelector(".st-obs, .st-dk-lift, .st-kept"));
  await S_(() => goPage("p:recording:record"));
  check("drag: leaving the page in the middle of one leaves nothing behind", left && await still() && !!(await boxes()).scenes);
  await reset();

  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  for (const id of ["mixer", "transitions", "controls"]) await page.click(`.st-dk-menu [data-dock="${id}"]`);
  await page.click('.st-dk-menu [data-side="left"]');
  await page.keyboard.press("Escape");
  const turned = () => page.$$eval(".st-dk-split", (e) => e.map((x) => `${x.dataset.border} ${x.getAttribute("aria-orientation")} ${getComputedStyle(x).cursor} ${x.offsetHeight > x.offsetWidth ? "|" : "-"}`));
  const right = (l) => l.length === 2 && l.every((x) => /vertical (col-resize|grabbing) \|$|horizontal (row-resize|grabbing) -$/.test(x));
  await grab("scenes"); await to(3, 600);
  const one = await turned();
  // Straight on: a stop in between would draw the borders anew.
  await page.mouse.move(p.left + 30, p.top + 600); await page.waitForTimeout(60); await page.mouse.up(); await page.waitForTimeout(60);
  const two = await turned();
  check("border: each one points the way it can be dragged, after a move too", right(one) && right(two) && one.join() !== two.join() && (await row()) === "scenes,sources", `${one.join(", ")} -> ${two.join(", ")} ${await row()}`);
  await reset();

  const heard = await ears(page, "document", "pointerdown");
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  for (let i = 0; i < 6; i++) await redraw();
  const open6 = await ears(page, "document", "pointerdown");
  await page.keyboard.press("Escape");
  const shut = await ears(page, "document", "pointerdown");
  check("menu: redraws while it is open add no listeners", open6 - heard <= 1 && shut === heard, `${heard}, ${open6} open, ${shut} closed`);
  check("docks let go: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function alertLayTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const scope = "channel:read:stream_key channel:manage:broadcast user:read:chat user:write:chat moderator:manage:banned_users moderator:manage:chat_messages channel:manage:moderators moderator:read:followers channel:read:subscriptions bits:read channel:read:redemptions channel:manage:vips moderator:manage:chat_settings moderator:manage:shoutouts moderator:manage:announcements channel:manage:raids moderator:manage:warnings".split(" ");
  await S_((scope) => {
    __stSet({ camera_access: "allow", key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", twitch: { access: "acc1", refresh: "ref1", id: "999", login: "novakay", name: "NovaKay", scope: scope.join(" "), key: "live_999" } });
    window.__mockTwitch = { polls: 0, key: "live_999", refreshOk: true, scopes: scope };
    goPage("p:stream:stream");
  }, scope);
  await page.waitForSelector(".st-obs");
  await stAdd(page, "alertbox-add");
  await page.waitForSelector(".st-al-dlg", { timeout: 3000 }).catch(() => {});
  check("alerts: adding an Alerts box opens the alert window", !!(await page.$(".st-al-dlg")));
  check("alerts: the Alerts box draws on a canvas in the preview", !!(await page.$(".st-stage .st-alertcv")));
  const tabs = await page.$$eval(".st-al-nav [data-pact=alert-tab]", (e) => e.map((x) => x.dataset.kind));
  check("alerts: General Settings, then an event per kind", tabs.join() === "general,follow,sub,gift,bits,raid", tabs.join());
  check("alerts: General Settings has the alert delay", !!(await page.$('.st-al-pane input[data-set$="alerts.delay"]')));
  await page.click('.st-al-navi input[data-set$="alerts.raid.on"]');
  check("alerts: the tick beside an event turns it off", await S_(() => S.settings.plugins.stream.alerts.raid.on === false));
  await page.click('.st-al-nav [data-kind="follow"]');
  const pane = ".st-al-pane";
  await page.fill(`${pane} input[data-set$="alerts.follow.text"]`, "{name} just followed!");
  await page.press(`${pane} input[data-set$="alerts.follow.text"]`, "Tab");
  await S_(() => { window.__mockMedia = "/src-tauri/icons/128x128.png"; window.__mockSound = "/__ding.mp3"; });
  await page.click(`${pane} [data-pact="alert-img"]`);
  await page.waitForSelector(`${pane} .st-al-file`, { timeout: 3000 }).catch(() => {});
  await page.click(`${pane} [data-pact="alert-snd"]`);
  await page.waitForFunction(() => document.querySelectorAll(".st-al-pane .st-al-file").length === 2, null, { timeout: 3000 }).catch(() => {});
  await page.selectOption(`${pane} select[data-set$="alerts.follow.anim"]`, "pop");
  for (const [f, v] of [["secs", "4"], ["fade_in", "1.5"], ["fade_out", "0.2"]]) {
    await page.fill(`${pane} input[data-set$="alerts.follow.${f}"]`, v);
    await page.press(`${pane} input[data-set$="alerts.follow.${f}"]`, "Tab");
  }
  const fol = await S_(() => S.settings.plugins.stream.alerts.follow);
  check("alerts: own text, picture, sound and entrance are kept", fol.text === "{name} just followed!" && fol.image === "/src-tauri/icons/128x128.png" && fol.sound === "/__ding.mp3" && fol.anim === "pop" && fol.on === true, JSON.stringify(fol));
  check("alerts: duration, fade in and fade out are kept", fol.secs === 4 && fol.fade_in === 1.5 && fol.fade_out === 0.2, JSON.stringify(fol));
  await page.click('.st-al-nav [data-kind="bits"]');
  check("alerts: bits has a smallest amount", !!(await page.$(`${pane} input[data-set$="alerts.bits.min"]`)));
  await page.fill(`${pane} input[data-set$="alerts.bits.min"]`, "100");
  await page.press(`${pane} input[data-set$="alerts.bits.min"]`, "Tab");
  await page.click('.st-al-nav [data-kind="follow"]');
  if (process.env.SHOT) await page.screenshot({ path: "/tmp/shots/alert-window.png" });
  await page.click(`${pane} [data-pact="alert-test"]`);
  await page.waitForTimeout(300);
  const litAt = () => S_(() => { const cv = document.querySelector(".st-stage .st-alertcv"); if (!cv || !cv.width) return 0; const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data; let n = 0, a = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) { n++; a += d[i]; } return n ? a / n : 0; });
  const early = await litAt();
  await page.waitForTimeout(1500);
  const lit = await litAt();
  check("alerts: Test plays it on the preview, fading in over its fade in time", lit > 150 && early < lit - 40, `${Math.round(early)} -> ${Math.round(lit)}`);
  await stClose(page);
  await stSettings(page, "inter");
  await page.click('.st-set-pane [data-pact="x-open"][data-id="alerts"]');
  check("alerts: Edit alerts in Settings opens the window", !!(await page.$(".st-al-dlg")) && !(await page.$(".st-set-dlg")));
  await page.click('.st-al-dlg [data-pact="rp-close"]');
  check("alerts: Back returns to Settings", !!(await page.$(".st-set-dlg")) && !(await page.$(".st-al-dlg")));
  await stClose(page);
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("alerts: the feeder reads the alert's picture", !!spec && spec.feed.includes("{textpath}/alert.png") && /^data:image\/png/.test((spec.images || {}).alert || "") && !spec.feed.join(" ").includes("alert.txt"));
  await page.waitForFunction(() => window.__mockChatSockets.length >= 1, null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(6000);
  const n0 = await S_(() => window.__mockImageN || 0);
  await S_(() => window.__mockChat({ user_name: "Rexx", user_login: "rexx" }, "channel.follow"));
  await page.waitForFunction(() => /Rexx just followed!/.test((window.__mockTexts || {}).alert || ""), null, { timeout: 3000 }).catch(() => {});
  check("alerts: own words with the name", await S_(() => window.__mockTexts.alert === "Rexx just followed!"), await S_(() => window.__mockTexts.alert));
  await page.waitForTimeout(600);
  const n1 = await S_(() => window.__mockImageN || 0);
  check("alerts: new pictures go to the stream while it shows", n1 - n0 >= 5, `${n1 - n0}`);
  const au = await S_(() => ((window.__mockLiveUpdates || []).filter((u) => u.audio && u.audio.media.some((m) => /^alertsnd-/.test(m.id))).pop() || {}).audio || { media: [], monitor: { parts: [] } });
  const snd = au.media.find((m) => /^alertsnd-/.test(m.id));
  check("alerts: its sound plays once in the mix, and on the monitor", !!snd && snd.file === "/__ding.mp3" && snd.loop === false && au.monitor.parts.includes(`media:${snd.id}`), JSON.stringify(au.media));
  await page.waitForFunction(() => (window.__mockTexts || {}).alert === "", null, { timeout: 9000 }).catch(() => {});
  await S_(() => window.__mockChat({ user_name: "Tiny", user_login: "tiny", bits: 50 }, "channel.cheer"));
  await page.waitForTimeout(500);
  check("alerts: under the smallest amount, no alert", await S_(() => !/Tiny/.test(window.__mockTexts.alert || "")));
  const menu = async () => { if (!(await page.$(".st-dk-menu"))) await page.click('.st-obs-bar [data-pact="dock-menu"]'); };
  await menu();
  const offList = await page.$$eval('.st-dk-menu [data-pact="dock-toggle"][aria-checked="false"]', (e) => e.map((x) => x.dataset.dock));
  check("docks: the extra docks are off at first", offList.join() === "feed,session,stats,notes", offList.join());
  for (const id of ["feed", "stats", "notes"]) await page.click(`.st-dk-menu [data-dock="${id}"]`);
  await page.keyboard.press("Escape");
  const row = await S_(() => [...document.querySelectorAll(".st-dk-area > .st-dk")].sort((a, b) => a.offsetLeft - b.offsetLeft).map((x) => x.dataset.dock));
  check("docks: ticked ones come into the row, after Chat", row.join() === "scenes,sources,mixer,transitions,controls,chat,feed,stats,notes", row.join());
  await page.click('[data-dock="mixer"] [data-pact="dock-mix"]');
  check("docks: the mixer lies down", !!(await page.$(".st-dk-area > .st-obs-mixh .st-mixer")) && !(await page.$(".st-dk-area > .st-obs-mix")));
  const feedText = await page.textContent('.st-dk-area > [data-dock="feed"]');
  check("feed: the follow and the small cheer are in the Mini Feed", /Rexx/.test(feedText) && /Tiny/.test(feedText), feedText.slice(0, 200));
  await page.waitForFunction(() => /fps|–/.test(document.querySelector(".st-stats")?.textContent || ""), null, { timeout: 3000 }).catch(() => {});
  check("stats: the Stats dock shows streaming and CPU", /Streaming/.test(await page.textContent(".st-stats")) && /CPU/.test(await page.textContent(".st-stats")));
  await page.fill(".st-notes", "say hi to raiders");
  check("notes: kept as typed", await S_(() => S.settings.plugins.recording.notes === "say hi to raiders"));
  await page.waitForFunction(() => (window.__mockTexts || {}).alert === "", null, { timeout: 9000 }).catch(() => {});
  await page.click('.st-dk-area > [data-dock="feed"] .st-feed-i:has-text("Rexx") [data-pact="feed-replay"]');
  await page.waitForFunction(() => /Rexx just followed!/.test((window.__mockTexts || {}).alert || ""), null, { timeout: 3000 }).catch(() => {});
  check("feed: Play the alert again", await S_(() => window.__mockTexts.alert === "Rexx just followed!"));
  await menu();
  await page.click('.st-dk-menu [data-pact="dock-reset"]');
  check("docks: Reset puts the page back", !(await page.$('.st-dk-area > [data-dock="stats"]')) && !(await page.$('.st-dk-area > [data-dock="feed"]')) && !!(await page.$('.st-dk-area > [data-dock="chat"]')));
  check("alerts and layout: no errors", errors.length === 0, errors.join(" | "));
  await page.close();
}

async function modTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const scope = await S_(() => "channel:read:stream_key channel:manage:broadcast user:read:chat user:write:chat moderator:manage:banned_users moderator:manage:chat_messages channel:manage:moderators moderator:read:followers channel:read:subscriptions bits:read channel:read:redemptions channel:manage:vips moderator:manage:chat_settings moderator:manage:shoutouts moderator:manage:announcements channel:manage:raids moderator:manage:warnings".split(" "));
  await S_((scope) => {
    __stSet({ camera_access: "allow", key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", twitch: { access: "acc1", refresh: "ref1", id: "999", login: "novakay", name: "NovaKay", scope: scope.join(" "), key: "live_999" } });
    window.__mockTwitch = { polls: 0, key: "live_999", refreshOk: true, scopes: scope };
    goPage("p:stream:stream");
  }, scope);
  const box = '.st-dk-area > [data-dock="chat"] .st-chat-in';
  await page.waitForSelector(box);
  await page.waitForFunction(() => window.__mockChatSockets.length === 1, null, { timeout: 6000 }).catch(() => {});
  const calls = () => S_(() => window.__mockTwitch.calls || []);
  const body = (start) => S_((start) => ((window.__mockTwitch.bodies || []).filter((b) => b[0].startsWith(start)).pop() || [])[1], start);
  await page.fill(box, "/");
  const list = await page.$$eval('[data-dock="chat"] .st-slash [data-cmd]', (e) => e.map((x) => x.dataset.cmd));
  check("slash: / lists the commands", list.includes("ban") && list.includes("timeout") && list.length === 8, list.join());
  await page.fill(box, "/ti");
  const ti = await page.$$eval('[data-dock="chat"] .st-slash [data-cmd]', (e) => e.map((x) => x.dataset.cmd));
  check("slash: the list follows what is typed", ti.join() === "timeout,title", ti.join());
  await page.press(box, "Tab");
  check("slash: Tab finishes the command", (await page.inputValue(box)) === "/timeout ");
  const run = async (text) => { await page.fill(box, text); await page.press(box, "Enter"); await page.waitForTimeout(250); };
  await S_(() => window.__mockChat({ message_id: "v1", chatter_user_id: "42", chatter_user_login: "viewer1", chatter_user_name: "Viewer1", badges: [], message: { text: "hi", fragments: [{ type: "text", text: "hi" }] } }));
  await page.waitForSelector('[data-dock="chat"] .st-who[data-mid="v1"]', { timeout: 3000 }).catch(() => {});
  await run("/timeout @Viewer1 5m being rude");
  const tb = await body("POST moderation/bans");
  check("slash: /timeout name 5m reason times them out for 5 minutes", !!tb && tb.data.user_id === "42" && tb.data.duration === 300 && tb.data.reason === "being rude", JSON.stringify(tb));
  check("slash: the command is not sent as a message, the box empties", !(await calls()).some((x) => x.startsWith("POST chat/messages")) && (await page.inputValue(box)) === "");
  check("slash: a line in the chat says what was done", /Viewer1 is timed out for 5 minutes/.test(await page.textContent('[data-dock="chat"] .st-chat-list')));
  await run("/ban someone spam bot");
  const bb = await body("POST moderation/bans");
  check("slash: /ban looks the name up on Twitch", !!bb && bb.data.user_id === "u-someone" && bb.data.reason === "spam bot" && bb.data.duration === undefined, JSON.stringify(bb));
  await run("/slow 20");
  check("slash: /slow 20", JSON.stringify(await body("PATCH chat/settings")) === JSON.stringify({ slow_mode: true, slow_mode_wait_time: 20 }));
  await run("/followers 10m");
  check("slash: /followers 10m", JSON.stringify(await body("PATCH chat/settings")) === JSON.stringify({ follower_mode: true, follower_mode_duration: 10 }));
  await run("/emoteonly");
  check("slash: /emoteonly", JSON.stringify(await body("PATCH chat/settings")) === JSON.stringify({ emote_mode: true }));
  await run("/vip viewer1");
  check("slash: /vip", (await calls()).some((x) => x === "POST channels/vips?broadcaster_id=999&user_id=42"), (await calls()).slice(-2).join(" | "));
  await run("/so Friend");
  check("slash: /so is a shoutout", (await calls()).some((x) => x.startsWith("POST chat/shoutouts") && x.includes("to_broadcaster_id=u-friend")));
  await run("/announceblue Giveaway at 9!");
  check("slash: /announceblue", JSON.stringify(await body("POST chat/announcements")) === JSON.stringify({ message: "Giveaway at 9!", color: "blue" }));
  await run("/game minecraft");
  check("slash: /game finds the category and sets it", (await S_(() => window.__mockTwitchPatches.slice(-1)[0].game_id)) === "33214" && (await S_(() => S.settings.plugins.stream.tw_category)) === "Minecraft");
  await run("/raid otherstreamer");
  check("slash: /raid", (await calls()).some((x) => x.startsWith("POST raids") && x.includes("to_broadcaster_id=u-otherstreamer")));
  await run("/warn viewer1 keep it friendly");
  check("slash: /warn", JSON.stringify(await body("POST moderation/warnings")) === JSON.stringify({ data: { user_id: "42", reason: "keep it friendly" } }));
  await run("/clear");
  check("slash: /clear clears the chat", (await calls()).some((x) => x === "DELETE moderation/chat?broadcaster_id=999&moderator_id=999") && !!(await page.$('[data-dock="chat"] .st-msg-row.gone')));
  const n = (await calls()).length;
  await run("/ban nobodyhere");
  await run("/foo");
  check("slash: an unknown name or command does nothing on Twitch", (await calls()).filter((x) => !x.startsWith("GET users")).length === n - 0 || (await calls()).slice(n).every((x) => x.startsWith("GET users")), (await calls()).slice(n).join());
  await S_(() => { S.settings.plugins.stream.twitch.scope = S.settings.plugins.stream.twitch.scope.replace(" moderator:manage:chat_settings", ""); });
  const n2 = (await calls()).length;
  await run("/slow 30");
  check("slash: without the permission it asks to connect again", (await calls()).length === n2 && /Connect Twitch once more/.test(await S_(() => document.querySelector(".toast, #toast, .flash")?.textContent || document.body.textContent)));
  await S_((scope) => { S.settings.plugins.stream.twitch.scope = scope.join(" "); }, scope);
  await page.click('[data-dock="chat"] .st-who[data-mid="v1"]', { button: "right" });
  check("tools: a right-click on a name opens them", await page.isVisible('[data-dock="chat"] [data-pact="chat-timeout"][data-secs="3600"][data-mid="v1"]') && await page.isVisible('[data-dock="chat"] [data-pact="chat-vip"][data-mid="v1"]') && await page.isVisible('[data-dock="chat"] [data-pact="chat-so"][data-mid="v1"]'));
  await page.click('[data-dock="chat"] [data-pact="chat-timeout"][data-secs="86400"][data-mid="v1"]');
  await page.waitForTimeout(250);
  check("tools: Timeout 1 day", (await body("POST moderation/bans")).data.duration === 86400);
  const said = () => S_(() => (window.__mockTwitch.bodies || []).filter((b) => b[0].startsWith("POST chat/messages")).map((b) => b[1].message));
  const chatAs = (name, text, badges = []) => S_(([name, text, badges]) => window.__mockChat({ message_id: "c" + Math.random(), chatter_user_id: "id-" + name, chatter_user_login: name.toLowerCase(), chatter_user_name: name, badges: badges.map((b) => ({ set_id: b })), message: { text, fragments: [{ type: "text", text }] } }), [name, text, badges]);
  await S_(() => { S.settings.plugins.stream.commands = [{ cmd: "!hug", reply: "$(user) hugs $(touser)! Hug number $(count). $(randnum 7,7)", cd: 30 }, { cmd: "!secret", reply: "mods only", level: "moderator" }, { cmd: "!old", reply: "hi {user}" }]; });
  await chatAs("Mia", "!hug @Bob");
  await chatAs("Mia", "!hug @Bob");
  await chatAs("Rex", "!old");
  await page.waitForTimeout(400);
  let out = await said();
  check("nightbot: $(user), $(touser), $(count), $(randnum)", out.includes("Mia hugs Bob! Hug number 1. 7"), out.join(" | "));
  check("nightbot: the cooldown holds the second", out.filter((x) => x.startsWith("Mia hugs")).length === 1);
  check("nightbot: {user} still works", out.includes("hi Rex"));
  await chatAs("Mia", "!secret");
  await page.waitForTimeout(300);
  check("nightbot: a moderators' command does not answer a viewer", !(await said()).includes("mods only"));
  await chatAs("Nightowl", "!secret", ["moderator"]);
  await page.waitForTimeout(300);
  check("nightbot: and answers a moderator", (await said()).includes("mods only"));
  await chatAs("Nightowl", "!commands add !discord -cd=10 -a=!dc Join us at discord.gg/glint, $(user)", ["moderator"]);
  await page.waitForTimeout(300);
  const added = await S_(() => S.settings.plugins.stream.commands.find((x) => x.cmd === "!discord"));
  check("nightbot: !commands add with -cd and -a", !!added && added.cd === 10 && added.alias === "!dc" && /discord\.gg/.test(added.reply) && (await said()).includes("!discord added"), JSON.stringify(added));
  await chatAs("Sam", "!dc");
  await page.waitForTimeout(300);
  check("nightbot: the alias answers", (await said()).includes("Join us at discord.gg/glint, Sam"));
  await chatAs("Sam", "!commands add !hack lol");
  await page.waitForTimeout(300);
  check("nightbot: a viewer cannot add commands", !(await S_(() => S.settings.plugins.stream.commands.some((x) => x.cmd === "!hack"))));
  await chatAs("Nightowl", "!editcom !discord New link: discord.gg/new", ["moderator"]);
  await chatAs("Nightowl", "!commands delete !old", ["moderator"]);
  await page.waitForTimeout(300);
  check("nightbot: !editcom and !commands delete", (await S_(() => S.settings.plugins.stream.commands.find((x) => x.cmd === "!discord").reply)) === "New link: discord.gg/new" && !(await S_(() => S.settings.plugins.stream.commands.some((x) => x.cmd === "!old"))));
  await chatAs("Sam", "!commands");
  await page.waitForTimeout(300);
  check("nightbot: !commands lists them", (await said()).some((x) => /^Commands: .*!hug.*!discord/.test(x)), (await said()).slice(-1)[0]);
  await S_(() => { const c = S.settings.plugins.stream.commands.find((x) => x.cmd === "!hug"); c.cd = 0; });
  await run("!hug @Mia");
  await page.waitForTimeout(400);
  check("nightbot: the streamer's own command typed in Glint is answered", (await said()).some((x) => /^NovaKay hugs Mia!/.test(x)), (await said()).slice(-2).join(" | "));
  await S_(() => { S.settings.plugins.stream.tw_title = "Ranked grind"; });
  await chatAs("Sam", "!title");
  await page.waitForTimeout(300);
  check("nightbot: !title says the title", (await said()).includes("Title: Ranked grind"));
  await stSettings(page, "inter");
  const row = await page.$$eval(".st-inter .st-irow", (rows) => rows.map((r) => r.querySelectorAll("select, input").length));
  check("ui: each command has who can use it, a cooldown and other names", row[0] >= 5, JSON.stringify(row));
  check("mod: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function vfTest(browser) {
  const errors = [];
  const cp = require("child_process");
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "glint-vf-"));
  const N = 2, rows = [];
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) rows.push(`${b} ${g} ${r}`);
  const lut = path.join(dir, "swap.cube");
  fs.writeFileSync(lut, `LUT_3D_SIZE ${N}\n${rows.join("\n")}\n`);
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_((lut) => {
    window.__mockLut = lut;
    __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow", fps: 30, mix: { desktop: { on: false, vol: 100 }, mic: { on: false, vol: 100 } } });
    goPage("p:stream:stream");
  }, lut);
  await page.waitForSelector(".st-stage");
  const spec = () => S_(() => GlintStudio.spec());
  await page.click('.st-obs [data-pact="src-sel"][data-id="screen"]');
  await page.click('.st-obs-bar [data-pact="rp-filters"]');
  const props = await page.textContent(".st-obs-win");
  check("vf: the picked source shows color correction, LUT and chroma key", ["Color correction", "LUT", "Chroma key", "Add a LUT file"].every((w) => props.includes(w)));
  await page.click('.st-obs [data-pact="vf-cc"]');
  await page.fill('.st-obs [data-st="vf-sat"]', "150");
  await page.dispatchEvent('.st-obs [data-st="vf-sat"]', "change");
  await page.fill('.st-obs [data-st="vf-hue"]', "30");
  await page.dispatchEvent('.st-obs [data-st="vf-hue"]', "change");
  const css = await page.$eval('.st-stage .st-src[data-src="screen"] .st-pic', (e) => `${getComputedStyle(e).filter} ${e.querySelector("filter") && e.querySelector("filter").id}`);
  check("vf: the preview shows the color correction", /url\("#(st-vf-[\w-]+)"\) \1$/.test(css), css);
  let f = (await spec()).feed.join(" ");
  check("vf: color correction goes in the scene's graph", f.includes("eq=brightness=0:contrast=1:saturation=1.5:gamma=1") && f.includes("hue=h=30"), f.slice(0, 400));
  await page.click('.st-obs [data-pact="vf-cc"]');
  await page.click('.st-obs [data-pact="vf-lut-pick"]');
  await page.waitForFunction(() => window.__stSrc().find((x) => x.id === "screen").vf.lut, null, { timeout: 3000 }).catch(() => {});
  await page.click('.st-obs [data-pact="vf-key"]');
  const x = await S_(() => window.__stSrc().find((x) => x.id === "screen"));
  check("vf: the LUT file is kept and the key is on", x.vf.lut === lut && x.vf.lut_name === "swap.cube" && x.vf.key && !x.vf.cc, JSON.stringify(x.vf));
  check("vf: the preview says the LUT and key show on the stream only", (await page.textContent(".st-obs-win")).includes("not on this preview"));
  f = (await spec()).feed;
  check("vf: the LUT and key are in the graph, in that order", /lut3d=.*chromakey=color=0x00ff00:similarity=0\.28:blend=0\.06/.test(f.join(" ")), f.join(" ").slice(0, 500));
  const pix = (feed, name) => {
    const args = feed.map((a) => a.replace("{source}", "color=c=0x00ff00:s=1920x1080:r=30:d=1,drawbox=x=760:y=340:w=400:h=400:color=0xff0000:t=fill,format=bgra").replace("r=30,format=yuv420p,setparams=", "r=30:d=1,format=yuv420p,setparams=").replace(/setpts='st\(1,\(RTCTIME[^']*'/g, "setpts=PTS").replace(/\{kbps@\d+:(\d+)\}/g, "$1"));
    const png = path.join(dir, `${name}.rgb`);
    const r = cp.spawnSync("ffmpeg", ["-y", ...args.slice(0, args.indexOf("[v]", args.indexOf("-map")) + 1), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "16x9", png], { encoding: "utf8", timeout: 60000 });
    if (r.status !== 0) return { err: (r.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | ") };
    const b = fs.readFileSync(png), at2 = (cx, cy) => [...b.slice((cy * 16 + cx) * 3, (cy * 16 + cx) * 3 + 3)];
    return { mid: at2(8, 4), corner: at2(1, 1) };
  };
  const p1 = pix(f, "full");
  check("vf: in ffmpeg, the key removes the green and the LUT turns red into blue", !p1.err && p1.corner.every((v) => v < 40) && p1.mid[2] > 180 && p1.mid[0] < 60, JSON.stringify(p1));
  await page.fill('.st-obs [data-st="vf-lut_mix"]', "50");
  await page.dispatchEvent('.st-obs [data-st="vf-lut_mix"]', "change");
  const p2 = pix((await spec()).feed, "half");
  check("vf: in ffmpeg, half the LUT mixes red and blue", !p2.err && p2.mid[0] > 80 && p2.mid[2] > 80, JSON.stringify(p2));
  await page.click('.st-obs [data-pact="vf-cc"]');
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.locator(".st-obs-win").screenshot({ path: path.join(process.env.SHOTS, "video-filters.png") }); }
  await page.click('.st-obs [data-pact="vf-lut-drop"]');
  check("vf: Remove drops the LUT", await S_((lut) => !window.__stSrc().find((x) => x.id === "screen").vf.lut && window.__mockCalls.some(([c, a]) => c === "plugin_file_drop" && a.path === lut), lut));
  check("vf: no errors", errors.length === 0, errors.join(" | "));
  await page.close();
}

async function webTest(browser) {
  const errors = [];
  const page = await open(browser, [], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => { S.settings.plugins.recording.rec = { video: "own" }; goPage("p:recording:record"); });
  await page.waitForSelector(".st-obs");
  await stAdd(page, "web-add");
  await page.waitForSelector('.st-props input[data-st="url"]', { timeout: 3000 }).catch(() => {});
  check("browser: adding a Browser source opens its Properties at the address", !!(await page.$('.st-props input[data-st="url"]')));
  await page.fill('.st-props input[data-st="url"]', "127.0.0.1:4173/src-tauri/icons/128x128.png");
  await page.press('.st-props input[data-st="url"]', "Tab");
  await page.fill('.st-props input[data-st="pw"]', "1280");
  await page.press('.st-props input[data-st="pw"]', "Tab");
  const web = await S_(() => __stSrc().find((x) => x.type === "web"));
  check("browser: the address gets https and the page size is kept", web && web.url === "https://127.0.0.1:4173/src-tauri/icons/128x128.png" && web.pw === 1280 && web.ph === 600 && /background-color: rgba\(0, 0, 0, 0\)/.test(web.css), JSON.stringify(web));
  await S_(() => { __stSrc().find((x) => x.type === "web").url = "http://127.0.0.1:4173/src-tauri/icons/128x128.png"; plugBeforeSave(); render(); });
  await page.waitForTimeout(300);
  const fr = await S_(() => { const f = document.querySelector(".st-stage iframe.st-webpg"); if (!f) return null; const r = f.getBoundingClientRect(), box = f.parentNode.getBoundingClientRect(); return { src: f.getAttribute("src"), w: Math.round(r.width), bw: Math.round(box.width) }; });
  if (process.env.SHOT) { await page.waitForTimeout(300); await page.screenshot({ path: "/tmp/shots/browser-source.png" }); }
  check("browser: the preview shows the page, scaled into its box", !!fr && fr.src === "http://127.0.0.1:4173/src-tauri/icons/128x128.png" && Math.abs(fr.w - fr.bw) <= 2, JSON.stringify(fr));
  await stClose(page);
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  const opened = await S_(() => Object.values(window.__mockWeb || {}));
  check("browser: recording opens the page in its own window at its size", opened.length === 1 && opened[0].width === 1280 && opened[0].height === 600 && opened[0].url === "http://127.0.0.1:4173/src-tauri/icons/128x128.png", JSON.stringify(opened));
  const feed = spec ? spec.feed.join(" ") : "";
  check("browser: the window is asked for more than it needs, so that a 144 Hz screen gives 60", /max_framerate=126:/.test(feed) && /,select='if\(gte\(t\+1\/240,ld\(0\)\)/.test(feed), feed.slice(0, 400));
  check("browser: the recording captures that window", /-f lavfi -i gfxcapture=hwnd=4242:max_framerate=\d+:capture_cursor=0:width=1280:height=600/.test(feed) && /format=rgba/.test(feed), feed.slice(0, 400));
  await S_(() => { const s = S.settings.plugins.recording, sc = s.scenes.find((x) => x.id === s.scene_live); sc.sources = sc.sources.filter((x) => x.type !== "web"); plugBeforeSave(); render(); });
  await page.waitForFunction(() => !Object.keys(window.__mockWeb || {}).length, null, { timeout: 3000 }).catch(() => {});
  check("browser: removing it while recording closes its window", await S_(() => !Object.keys(window.__mockWeb || {}).length));
  await page.click('.st-obs-ctl [data-pact="rec-stop"]').catch(() => {});
  check("browser: no errors", errors.length === 0, errors.join(" | "));
  await page.context().close();
}
async function recFixesTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream", "keystrokes", "party"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => { S.settings.mic = "Mic"; goPage("p:recording:record"); });
  await page.waitForSelector(".st-obs");
  const nav = await S_(() => ({ live: [...document.querySelectorAll("#nav-live [data-page]")].map((b) => b.dataset.page), tools: [...document.querySelectorAll("#nav-tools [data-page]")].map((b) => b.dataset.page), min: document.querySelector("#app").classList.contains("side-min") }));
  check("sidebar: Recording has its own Streaming group, out of Tools", nav.live.includes("p:recording:record") && !nav.tools.some((p) => nav.live.includes(p)), JSON.stringify(nav));
  check("sidebar: opening Recording folds the sidebar", nav.min);
  check("sidebar: Recording, Stream, Keystrokes and Music Jam in that order", nav.live.join() === "p:recording:record,p:stream:stream,p:keystrokes:keystrokes,p:party:party", nav.live.join());
  if (process.env.SHOT) { await S_(() => goPage("library")); await page.locator(".side").screenshot({ path: "/tmp/shots/side.png" }); await S_(() => goPage("p:recording:record")); await page.waitForTimeout(400); await page.screenshot({ path: "/tmp/shots/recpage.png" }); }
  check("sidebar: leaving unfolds it again", await S_(() => { goPage("clips"); const back = !document.querySelector("#app").classList.contains("side-min"); goPage("p:recording:record"); return back; }));
  await page.waitForSelector(".st-obs");
  await page.waitForTimeout(600);
  const idleMeters = await page.$$eval('.st-obs .st-meter[data-meter]', (els) => els.map((m) => m.style.getPropertyValue("--off")));
  check("meters: move while nothing is recorded", idleMeters.some((o) => o && parseFloat(o) < 100), idleMeters.join());
  await stSettings(page, "audio");
  await page.click('.st-set-pane [data-pact="fx-open"][data-k="mic"]');
  await page.waitForSelector(".st-fx");
  const sw = (k) => `.st-fx input[type=checkbox][data-set$="mix.mic.fx.${k}"]`;
  if (process.env.SHOT) { await page.locator(".st-set-dlg").screenshot({ path: "/tmp/shots/audio.png" }); await stSettings(page, "output"); await page.locator(".st-set-dlg").screenshot({ path: "/tmp/shots/output.png" }); await stSettings(page, "audio"); }
  const libTab = await S_(() => S.tab);
  for (const k of ["mono", "denoise", "gate", "comp", "limit"]) await page.click(sw(k));
  const fx = await S_(() => S.settings.plugins.recording.mix.mic.fx);
  check("fx: mono, noise suppression, gate, compressor and limiter switch on", fx.mono && fx.denoise && fx.gate && fx.comp && fx.limit, JSON.stringify(fx));
  const shown = await page.$$eval(".st-fx input[type=checkbox]", (els) => els.map((e) => e.checked));
  check("fx: the switches show on", shown.every(Boolean), shown.join());
  check("fx: clicks in Settings leave the library's tab alone", await S_(() => S.tab) === libTab);
  await S_(() => { S.settings.plugins.recording.rec.rc = "cbr"; });
  await stSettings(page, "output");
  await page.fill('.st-set-pane input[data-set$="rec.kbps"]', "65500");
  await page.press('.st-set-pane input[data-set$="rec.kbps"]', "Tab");
  check("bitrate: any recording bitrate can be typed", await S_(() => S.settings.plugins.recording.rec.kbps) === 65500);
  await stClose(page);
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  const dockText = await page.textContent(".st-dk-menu");
  check("docks: the Recording page's menu says nothing about chat or the stream", !/chat|stream/i.test(dockText), dockText);
  await page.keyboard.press("Escape");
  const box = await page.locator('.st-stage[data-role="edit"] .st-src[data-src="screen"]').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await page.waitForSelector(".st-srcmenu");
  const menuText = await page.textContent(".st-srcmenu");
  if (process.env.SHOT) { await page.hover('.st-srcmenu .has-sub:has(> .submenu [data-pact="tf-rot-cw"]) > button'); await page.waitForTimeout(200); await page.screenshot({ path: "/tmp/shots/menu.png" }); }
  check("canvas menu: right-click a source opens Transform, Filters, Properties", ["Transform", "Fit to Screen", "Rotate 90 Degrees CW", "Flip Vertical", "Properties", "Remove"].every((w) => menuText.includes(w)), menuText.slice(0, 200));
  check("canvas menu: only one menu on screen", (await page.$$("#menu:not([hidden]), .st-srcmenu")).length === 1);
  await page.hover('.st-srcmenu .has-sub:has(> .submenu [data-pact="tf-rot-cw"]) > button');
  await page.click('.st-srcmenu [data-pact="tf-rot-cw"]');
  const turned = await S_(() => window.__stSrc().find((x) => x.id === "screen"));
  check("canvas menu: Rotate 90 Degrees CW turns the source", turned.rot === 90 && !(await page.$(".st-srcmenu")), JSON.stringify({ rot: turned.rot }));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await page.hover('.st-srcmenu .has-sub:has(> .submenu [data-pact="tf-flip-v"]) > button');
  await page.click('.st-srcmenu [data-pact="tf-flip-v"]');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await page.hover('.st-srcmenu .has-sub:has(> .submenu [data-pact="tf-reset"]) > button');
  await page.click('.st-srcmenu [data-pact="tf-reset"]');
  const reset = await S_(() => window.__stSrc().find((x) => x.id === "screen"));
  check("canvas menu: Reset Transform puts it back", reset.rot === 0 && !reset.vflip && reset.w === 1 && reset.x === 0, JSON.stringify(reset));
  await page.keyboard.press("Escape");
  await S_(() => { window.__stSrc().push({ id: "col-t", type: "color", color: "#ff0000", x: 0.1, y: 0.1, w: 0.2, h: 0.2, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true }); S.settings.plugins.recording.scenes = [...S.settings.plugins.recording.scenes]; render(); });
  await page.click('[data-src-row="col-t"]', { button: "right" });
  await page.hover('.st-srcmenu .has-sub:has(> .submenu [data-pact="tf-center"]) > button');
  await page.click('.st-srcmenu [data-pact="tf-center"]');
  const centered = await S_(() => window.__stSrc().find((x) => x.id === "col-t"));
  check("canvas menu: from the Sources list too, Center on Screen centers it", Math.abs(centered.x - 0.4) < 1e-9 && Math.abs(centered.y - 0.4) < 1e-9, JSON.stringify(centered));
  await page.click('[data-src-row="col-t"]', { button: "right" });
  await page.click('.st-srcmenu [data-pact="src-dup"]');
  check("canvas menu: Duplicate adds a copy", await S_(() => window.__stSrc().filter((x) => x.type === "color").length) === 2);
  await page.click('[data-src-row="col-t"]', { button: "right" });
  await page.click('.st-srcmenu [data-pact="src-rename"]');
  await page.fill(".st-rename", "Red box");
  await page.keyboard.press("Enter");
  check("canvas menu: Rename names the source", await S_(() => window.__stSrc().find((x) => x.id === "col-t").label) === "Red box");
  await S_(() => { S.status.recording = true; S.settings.plugins.recording.pause_clips = "ask"; S.settings.plugins.recording.rec.video = "own"; render(); });
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForSelector("#confirm:not([hidden]) .plug-confirm");
  check("pause clips: starting a recording asks to pause clipping", (await page.textContent("#confirm")).includes("Pause clipping"));
  await page.click('#confirm [data-c="yes"]');
  await page.waitForTimeout(500);
  check("pause clips: yes pauses clipping", await S_(() => S.status.recording === false && window.__mockLiveSpec.pause_clips === true));
  await page.click('.st-obs-ctl [data-pact="rec-stop"]').catch(() => {});
  await page.waitForTimeout(1500);
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.click('#confirm [data-c="yes"]');
  await page.waitForFunction(() => GlintStudio.recording(), null, { timeout: 3000 }).catch(() => {});
  await again(page, "recording");
  await again(page, "stream");
  await page.waitForFunction(() => GlintStudio.recording(), null, { timeout: 3000 }).catch(() => {});
  await S_(() => PLUG.defs.get("recording").ctx.save());
  await page.waitForTimeout(500);
  const sent = await S_(() => (window.__mockLiveUpdates || []).filter((u) => u.feed).slice(-1)[0]?.feed || []);
  check("a page opened while recording keeps the recording's own picture", sent.includes("0:258"), sent.filter((a, i) => sent[i - 1] === "-streamid").join());
  await S_(() => { const p = PLUG.defs.get("recording"); p.def.actions.record(p.ctx); });
  await page.waitForFunction(() => !GlintStudio.run().running, null, { timeout: 3000 }).catch(() => {});
  check("pause clips: clipping resumes also when the page was closed and opened again meanwhile", await S_(() => !GlintStudio.run().running && S.status.recording === true));
  check("pause clips: clipping resumes when the recording ends, by Glint and not by the page", await S_(() => S.status.recording === true && !window.__mockCalls.some(([c]) => c === "toggle_recording")));
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.click('#confirm [data-c="yes"]');
  await page.waitForFunction(() => GlintStudio.recording() && !S.status.recording, null, { timeout: 3000 }).catch(() => {});
  await S_(() => window.__mockRecFail("No space left on device"));
  await page.waitForTimeout(500);
  check("pause clips: clipping resumes when the recording fails", await S_(() => S.status.recording === true && !GlintStudio.recording() && !GlintStudio.run().running));
  check("a recording that failed does not say that a stream stopped", await S_(() => GlintStudio.run().error === "No space left on device" && GlintStudio.status().error === ""));
  check("fx: no errors", !errors.length, errors.join(" | "));
  await page.context().close();
}
async function outOfSightTest(browser) {
  const errors = [];
  const fire = (page, plugin, action) => page.evaluate(([plugin, action]) => window.__mockEmit("plugin-action", { plugin, action }), [plugin, action]);
  const opened = async (how) => {
    const page = await open(browser, ["stream"], errors);
    await page.evaluate((how) => {
      S.settings.plugins.recording.pause_clips = "ask";
      __stSet({ key: "live_999", service: "twitch", dests: null, source: "monitor", source_picked: false, encoder: "x264" });
      if (how === "tray") Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      if (how === "behind") document.hasFocus = () => false;
    }, how);
    return page;
  };
  const spec = async (page) => { await page.waitForFunction(() => window.__mockLiveSpec, null, { timeout: 3000 }).catch(() => {}); return page.evaluate(() => window.__mockLiveSpec); };
  for (const how of ["tray", "behind"]) {
    let page = await opened(how);
    await fire(page, "recording", "record");
    let sp = await spec(page);
    check(`out of sight (${how}): the record key records without a question, clipping goes on`, !!sp && sp.idle && sp.record.includes("{file}") && sp.pause_clips === false && (await page.isHidden("#confirm")));
    await page.context().close();
    page = await opened(how);
    await fire(page, "stream", "toggle");
    sp = await spec(page);
    check(`out of sight (${how}): the stream key goes live without a question, with the game and not the whole screen`, !!sp && sp.outs.length === 1 && sp.pause_clips === false && sp.source.kind === "game" && (await page.isHidden("#confirm")), JSON.stringify(sp && sp.source));
    await page.context().close();
  }
  const page = await opened("tray");
  await set(page, "recording", { pause_clips: "pause" });
  await fire(page, "recording", "record");
  const sp = await spec(page);
  check("out of sight: \"Pause it\" pauses clipping", !!sp && sp.pause_clips === true);
  await page.evaluate(() => { document.hasFocus = () => false; window.__mockEmit("plugin-proc", { plugin: "recording", name: "live", running: false, started: 1, error: "x", log: [], live: { idle: true, record: { state: "failed", file: "", ended: 5, note: "The drive is almost full" } } }); });
  await page.waitForTimeout(100);
  const said = () => page.evaluate(() => { const f = document.querySelector("#flash"), x = f.hidden ? "" : f.textContent; f.hidden = true; return x; });
  const first = await said();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const back = await said();
  check("out of sight: why a recording ended by itself is said again when the player is back", first === "The recording stopped: The drive is almost full" && back === first, `${first} | ${back}`);
  await page.context().close();
  const none = await opened("tray");
  await set(none, "recording", { source: "window", window_hwnd: 0, window_exe: "" });
  await fire(none, "recording", "record");
  await none.waitForFunction(() => window.__mockCalls.some(([c]) => c === "record_refused"), null, { timeout: 3000 }).catch(() => {});
  check("out of sight: a record key that cannot begin, with no window picked, is heard", await none.evaluate(() => window.__mockCalls.filter(([c]) => c === "record_refused").length === 1 && !window.__mockLiveSpec));
  await none.context().close();
  const seen = await opened("");
  await fire(seen, "stream", "toggle");
  await seen.waitForSelector("#confirm:not([hidden]) .plug-confirm", { timeout: 3000 }).catch(() => {});
  check("in sight: the whole screen is still asked about", (await seen.textContent("#confirm")).includes("whole screen"));
  await seen.context().close();
  check("out of sight: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}
const again = (page, id) => page.evaluate((id) => { plugLoad(PLUG.defs.get(id).info); const p = PLUG.defs.get(id); p.def.start(p.ctx); }, id);
async function signInTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const from = await S_(() => {
    window.__mockTwitch = { polls: 0, key: "live_new", refreshOk: true };
    __stSet({ key: "", service: "twitch", dests: { twitch: { on: true, key: "" } }, source: "game", source_picked: true, encoder: "x264", twitch: { access: "acc1", refresh: "ref1", id: "999", login: "novakay", name: "NovaKay", scope: "", key: "live_999" } });
    return window.__mockCalls.length;
  });
  await again(page, "stream");
  await page.waitForFunction(() => S.settings.plugins.stream.twitch.key === "live_new", null, { timeout: 3000 }).catch(() => {});
  const order = await S_((from) => window.__mockCalls.slice(from).map(([c, a]) => (c === "plugin_http" ? a.url.replace(/^https:\/\/[^/]+\/(helix\/)?/, "").replace(/\?.*/, "") : c)).filter((x) => /oauth2|users|streams|save_settings/.test(x)), from);
  check("sign-in: a new refresh token is saved before anything else is asked", order.slice(0, 3).join() === "oauth2/token,save_settings,users" && (await S_(() => S.settings.plugins.stream.twitch.refresh)) === "ref2", order.join());
  await S_(() => { const p = PLUG.defs.get("stream"); p.def.actions.toggle(p.ctx); });
  await page.waitForFunction(() => GlintStudio.status().running, null, { timeout: 3000 }).catch(() => {});
  await S_(() => { window.__mockTwitch.refreshOk = false; });
  await again(page, "stream");
  await page.waitForFunction(() => S.settings.plugins.stream.twitch.expired, null, { timeout: 3000 }).catch(() => {});
  await sleep(500);
  check("sign-in: one that ran out leaves the running stream alone", await S_(() => S.settings.plugins.stream.twitch.expired === true && GlintStudio.status().running && !window.__mockCalls.some(([c]) => c === "plugin_proc_stop")));
  check("sign-in: the stream key still works then", (await S_(() => (GlintStudio.spec()?.outs || []).map((o) => o.key).join())) === "live_new");
  await S_(() => { S.settings.plugins.stream.dests.twitch.key = "live_pasted"; });
  check("sign-in: a pasted key goes before it", (await S_(() => (GlintStudio.spec()?.outs || []).map((o) => o.key).join())) === "live_pasted");
  const once = await S_(async () => {
    const p = PLUG.defs.get("stream"), http = p.ctx.http, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const server = { n: 1, renewals: 0, refused: 0 };
    p.ctx.http = async (req) => {
      const answer = (status, data) => ({ status, body: JSON.stringify(data) });
      if (req.url.endsWith("/oauth2/token")) {
        await wait(50);
        if (new URLSearchParams(req.body).get("refresh_token") !== `R${server.n}`) { server.refused++; return answer(400, { message: "Invalid refresh token" }); }
        server.n++; server.renewals++;
        return answer(200, { access_token: `A${server.n}`, refresh_token: `R${server.n}` });
      }
      if (req.url.endsWith("/oauth2/validate")) return answer(200, { expires_in: 14000 });
      if (!req.headers.includes(`Authorization: Bearer A${server.n}`)) { await wait(100); return answer(401, {}); }
      await wait(300);
      return answer(200, { data: [/streams\/key/.test(req.url) ? { stream_key: "live_new" } : { id: "999", login: "novakay", display_name: "NovaKay" }] });
    };
    S.settings.plugins.stream.twitch = { access: "A0", refresh: "R1", id: "999", login: "novakay", name: "NovaKay", key: "live_new", scope: "channel:manage:broadcast" };
    S.settings.plugins.stream.tw_title = "A new title";
    p.def.start(p.ctx);
    p.def.onAct("tw-info", document.createElement("button"), p.ctx);
    await wait(1800);
    p.ctx.http = http;
    const saved = S.settings.plugins.stream.twitch;
    return { ...server, saved: saved.refresh, access: saved.access, expired: !!saved.expired };
  });
  check("sign-in: a call that meets a renewal does not spend the new token", once.renewals === 1 && once.refused === 0 && once.saved === `R${once.n}` && once.access === `A${once.n}` && !once.expired, JSON.stringify(once));
  await S_(() => { const p = PLUG.defs.get("stream"); if (GlintStudio.status().running) p.def.actions.toggle(p.ctx); });
  await page.waitForFunction(() => !GlintStudio.status().running, null, { timeout: 3000 }).catch(() => {});
  const old = await S_(async () => {
    const docs = GlintStudio.docs, chosen = GlintStudio.chosen;
    GlintStudio.docs = undefined; GlintStudio.chosen = () => false;
    const p = PLUG.defs.get("stream");
    p.def.actions.toggle(p.ctx);
    await new Promise((r) => setTimeout(r, 400));
    const asked = !document.querySelector("#confirm").hidden || GlintStudio.status().running;
    GlintStudio.docs = docs; GlintStudio.chosen = chosen;
    return { asked, flash: document.querySelector("#flash")?.innerText || "" };
  });
  check("stream: it goes live on a Glint without docks (2.6.0)", old.asked, JSON.stringify(old));
  check("sign-in: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}
async function heldTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream", "party"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const held = (want) => page.waitForFunction((want) => !!window.__mockKeepOpen === want, want, { timeout: 3000 }).then(() => true, () => false);
  const rec = (name) => S_((name) => { const p = PLUG.defs.get("recording"); return p.def.onAct(name, document.createElement("button"), p.ctx); }, name);
  await S_(() => { S.settings.plugins.recording.pause_clips = "keep"; __stSet({ key: "live_999", service: "twitch", dests: null, source: "game", source_picked: true, encoder: "x264" }); goPage("p:stream:stream"); });
  await page.waitForSelector(".st-obs");
  await rec("rec-start");
  await page.waitForFunction(() => GlintStudio.recording(), null, { timeout: 3000 }).catch(() => {});
  check("window: a plain recording lets it close", await S_(() => GlintStudio.recording() && !window.__mockKeepOpen));
  await S_(() => { GlintStudio.liveScene().sources.push({ id: "web-1", type: "web", url: "https://example.com/box", x: 0, y: 0, w: 0.2, h: 0.2 }); PLUG.defs.get("recording").ctx.save(); });
  check("window: one with a browser source holds it", await held(true));
  await rec("rec-stop");
  check("window: and lets go when it ends", await held(false));
  await S_(() => { const s = GlintStudio.liveScene().sources; s.splice(s.findIndex((x) => x.id === "web-1"), 1); });
  await S_(() => { const p = PLUG.defs.get("stream"); p.def.actions.toggle(p.ctx); });
  check("window: a stream started on its page holds it", await held(true) && await S_(() => GlintStudio.status().running && !GlintStudio.studio()));
  await S_(() => PLUG.defs.get("party").ctx.keepOpen(true));
  await S_(() => { const p = PLUG.defs.get("stream"); p.def.actions.toggle(p.ctx); });
  await page.waitForFunction(() => !GlintStudio.run().running, null, { timeout: 3000 }).catch(() => {});
  check("window: a stream that ends leaves a jam its hold", await S_(() => !GlintStudio.run().running && window.__mockKeepOpen === true));
  await S_(() => PLUG.defs.get("party").ctx.keepOpen(false));
  check("window: free once nobody needs it", await held(false));
  check("window: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}
/** What the preview's picture holds, "" while nothing is drawn. */
function shotDrawn() {
  const cv = document.querySelector(".st-stage canvas[data-shot]"), d = cv && cv.width && cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
  if (!d || !d[3]) return "";
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum = (sum * 31 + d[i]) >>> 0;
  return `${cv.width} ${sum}`;
}
/** Pictures the test makes itself, read back from the canvas when each is drawn. */
function previewTools() {
  window.__mockMovHold = true;
  const DIGITS = 12, jpeg = (c) => new Promise((ok) => c.toBlob((b) => b.arrayBuffer().then((x) => ok(new Uint8Array(x))), "image/jpeg", 1));
  const made = (w, h, paint) => { const c = document.createElement("canvas"); c.width = w; c.height = h; paint(c.getContext("2d")); return jpeg(c); };
  const canvases = () => [...document.querySelectorAll(".st-stage canvas[data-shot]")];
  window.__pv = {
    canvases,
    numbered: (n) => made(DIGITS * 16, 16, (g) => { for (let i = 0; i < DIGITS; i++) { g.fillStyle = (n >> i) & 1 ? "#fff" : "#000"; g.fillRect(i * 16, 0, 16, 16); } }),
    board: (w, h) => made(w, h, (g) => { const im = g.createImageData(w, h), px = new Uint32Array(im.data.buffer); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = (x + y) & 1 ? 0xffffffff : 0xff000000; g.putImageData(im, 0, 0); }),
    plain: (w, h, colour) => made(w, h, (g) => { g.fillStyle = colour; g.fillRect(0, 0, w, h); }),
    frame: () => new Promise(requestAnimationFrame),
    frames: async (n) => { for (let i = 0; i < n; i++) await __pv.frame(); },
    box: (cv = canvases()[0]) => new Promise((ok) => new ResizeObserver((e, o) => { o.disconnect(); ok([e[0].devicePixelContentBoxSize[0].inlineSize, e[0].devicePixelContentBoxSize[0].blockSize]); }).observe(cv, { box: "device-pixel-content-box" })),
    asked: () => { const c = window.__mockCalls.filter(([k]) => k === "live_preview_start" || k === "live_preview_want").pop(); return c && c[1].want; },
    starts: () => window.__mockCalls.filter(([k]) => k === "live_preview_start").length,
    corner: (cv = canvases()[0]) => (cv.width && cv.height ? [...cv.getContext("2d").getImageData(cv.width >> 1, cv.height >> 1, 1, 1).data].join() : ""),
    drawn: [],
  };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (pic, ...at) {
    draw.call(this, pic, ...at);
    if (!this.canvas.matches("[data-shot]") || this.canvas.width !== DIGITS * 16) return;
    const px = this.getImageData(0, 8, DIGITS * 16, 1).data;
    let n = 0;
    for (let i = 0; i < DIGITS; i++) if (px[(i * 16 + 8) * 4] > 128) n |= 1 << i;
    if (__pv.drawn[__pv.drawn.length - 1] !== n) __pv.drawn.push(n);
  };
}
async function previewPage(browser, errors, viewport) {
  const page = await open(browser, ["stream"], errors, WIN_UA, viewport);
  await page.evaluate(previewTools);
  await page.evaluate(() => { __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", fps: 60 }); goPage("p:stream:stream"); });
  await page.waitForFunction(() => window.__mockMov && document.querySelector(".st-stage canvas[data-shot]"), null, { timeout: 8000 });
  await page.waitForTimeout(700);
  return page;
}
async function previewTest(browser) {
  const errors = [];
  for (const scale of [1, 1.25, 1.5]) {
    const own = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, "--window-size=1380,860"] });
    const page = await previewPage(own, errors, null);
    const got = await page.evaluate(async () => {
      const m = window.__mockMov, box = await __pv.box(), asked = __pv.asked();
      m.put(await __pv.board(m.w, m.h));
      await __pv.frames(20);
      const cv = __pv.canvases()[0], r = cv.getBoundingClientRect(), k = devicePixelRatio;
      return { ratio: k, box, asked: [asked.w, asked.h], canvas: [cv.width, cv.height], at: [r.left * k, r.top * k] };
    });
    check(`preview at ${scale}: the size asked for and delivered is the canvas's own in screen pixels`, got.ratio === scale && String(got.box) === String(got.asked) && String(got.box) === String(got.canvas), JSON.stringify(got));
    const png = (await page.screenshot()).toString("base64");
    const off = await page.evaluate(async ({ png, at, canvas }) => {
      const pic = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob()), c = new OffscreenCanvas(pic.width, pic.height), g = c.getContext("2d");
      g.drawImage(pic, 0, 0);
      const x0 = Math.round(at[0]), y0 = Math.round(at[1]), [w, h] = canvas, px = g.getImageData(x0, y0, w, h).data;
      let wrong = 0, all = 0;
      for (let y = 12; y < h - 12; y++) for (let x = 12; x < w - 12; x++) { all++; if (Math.abs(px[(y * w + x) * 4] - ((x + y) & 1 ? 255 : 0)) > 16) wrong++; }
      return { wrong, all };
    }, { png, ...got });
    check(`preview at ${scale}: a checkerboard of single pixels reaches the screen pixel for pixel`, off.all > 100000 && off.wrong === 0, JSON.stringify(off));
    await own.close();
  }

  const page = await previewPage(browser, errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const even = await S_(async () => {
    const m = window.__mockMov, first = m.frames + 1, pics = await Promise.all(Array.from({ length: 180 }, (_, i) => __pv.numbered(first + i)));
    for (const pic of pics) { m.put(pic); await __pv.frame(); }
    await __pv.frames(20);
    return { first, drawn: __pv.drawn.splice(0) };
  });
  const gaps = even.drawn.filter((n, i) => n !== even.first + i).length;
  check("preview: at one picture a frame every number is drawn, in order", even.drawn.length === 180 && !gaps, `${even.drawn.length} of 180, ${gaps} out of place`);
  const burst = await S_(async () => {
    const m = window.__mockMov, first = m.frames + 1, pics = await Promise.all(Array.from({ length: 12 }, (_, i) => __pv.numbered(first + i)));
    for (const pic of pics) m.put(pic);
    await __pv.frames(30);
    return { last: m.frames, drawn: __pv.drawn.splice(0) };
  });
  check("preview: of twelve at once the newest three are drawn, in order", burst.drawn.join() === [2, 1, 0].map((k) => burst.last - k).join(), JSON.stringify(burst));
  await page.waitForFunction((n) => { const s = window.__mockMov.stats; return s && s.drawn + s.skipped === n; }, burst.last, { timeout: 6000 }).catch(() => {});
  const stats = await S_(() => window.__mockMov.stats);
  check("preview: the page says what it drew and what it left out", stats.drawn === 183 && stats.skipped === 9 && stats.late_ms >= 0 && stats.late_ms < 1500, JSON.stringify(stats));
  const quiet = await S_(async () => {
    const m = window.__mockMov, drawn = async () => { m.put(await __pv.numbered(m.frames + 1), m.index, still); await __pv.frames(20); return performance.now(); };
    let still = 60000;
    const t0 = await drawn();
    await new Promise((r) => setTimeout(r, 2500));
    still = Math.round(performance.now() - t0);
    await drawn();
    await new Promise((r) => setTimeout(r, 2300));
    return m.stats;
  });
  check("preview: the time the screen stood still is not counted as late", quiet.drawn === 185 && quiet.late_ms < 1500, JSON.stringify(quiet));

  const before = await S_(() => ({ starts: __pv.starts(), n: window.__mockCalls.length }));
  for (let i = 0; i < 30; i++) await page.setViewportSize({ width: 1390 - i * 9, height: 890 - i * 5 });
  await page.waitForTimeout(400);
  const sized = await S_(async (before) => {
    const m = window.__mockMov, cv = __pv.canvases()[0], box = await __pv.box(), old = [cv.width, cv.height], kept = __pv.corner();
    m.put(await __pv.plain(m.w, m.h, "#0f0"));
    await __pv.frames(20);
    return { starts: __pv.starts() - before.starts, wants: window.__mockCalls.slice(before.n).filter(([k]) => k === "live_preview_want").length, id: m.id, box, asked: [__pv.asked().w, __pv.asked().h], old, kept, now: [cv.width, cv.height], corner: __pv.corner() };
  }, before);
  check("preview: 30 sizes in a row start nothing new, and the last one is asked for", sized.starts === 0 && sized.wants > 0 && String(sized.asked) === String(sized.box), JSON.stringify(sized));
  check("preview: the last picture stays until the first of the new size, which fits", sized.kept !== "0,0,0,0" && String(sized.now) === String(sized.box) && /^\d,2\d\d,\d,255$/.test(sized.corner), JSON.stringify(sized));

  const cropped = await S_(async () => {
    const src = __stSrc().find((x) => x.type === "screen"); src.crop = [0.475, 0.475, 0.475, 0.475];
    goPage("p:stream:stream");
    await new Promise((r) => setTimeout(r, 600));
    const m = window.__mockMov, box = await __pv.box();
    m.put(await __pv.plain(m.w, m.h, "#0f0"));
    await __pv.frames(20);
    const cv = __pv.canvases()[0], got = { box, asked: [__pv.asked().w, __pv.asked().h], canvas: [cv.width, cv.height], made: [m.w, m.h] };
    src.crop = [0, 0, 0, 0];
    goPage("p:stream:stream");
    await new Promise((r) => setTimeout(r, 600));
    return got;
  });
  check("preview: a source cropped to a twentieth has a huge box, its canvas is no larger than the picture", cropped.box[0] > 8000 && String(cropped.canvas) === String(cropped.made) && cropped.canvas[0] * cropped.canvas[1] <= 2560 * 1440, JSON.stringify(cropped));

  const moved = await S_(async () => {
    const m = window.__mockMov, id = m.id, seen = {};
    m.put(await __pv.plain(m.w, m.h, "#0f0"));
    await __pv.frames(20);
    seen.old = __pv.corner();
    const other = S.monitors.find((x) => x.index !== m.index).index, green = await __pv.plain(m.w, m.h, "#0f0"), was = m.index;
    __stSet({ monitor: other });
    goPage("p:stream:stream");
    seen.atOnce = __pv.corner();
    m.put(green, was);
    await __pv.frames(20);
    seen.late = __pv.corner();
    seen.under = getComputedStyle(__pv.canvases()[0]).backgroundColor;
    seen.asked = __pv.asked().monitor === other;
    m.put(await __pv.plain(m.w, m.h, "#f00"), other);
    await __pv.frames(20);
    seen.first = __pv.corner();
    __stSet({ monitor: was });
    goPage("p:stream:stream");
    return { ...seen, same: window.__mockMov.id === id };
  });
  const empty = (c) => !c || c === "0,0,0,0";
  check("preview: another monitor is black until its first picture, a late one of the old monitor is not shown", !empty(moved.old) && empty(moved.atOnce) && empty(moved.late) && moved.under === "rgb(0, 0, 0)" && moved.asked && /^25\d,/.test(moved.first) && moved.same, JSON.stringify(moved));

  const still = await S_(async () => {
    let open;
    window.__mockStillGate = new Promise((r) => { open = r; });
    const stills = () => window.__mockCalls.filter(([k]) => k === "monitor_preview").length, n = stills(), until = Date.now() + 6000;
    while (stills() === n && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    const m = window.__mockMov, asked = stills() - n;
    m.put(await __pv.plain(m.w, m.h, "#0f0"));
    await __pv.frames(20);
    open();
    await new Promise((r) => setTimeout(r, 700));
    return { asked, corner: __pv.corner(), width: __pv.canvases()[0].width === m.w, more: stills() - n };
  });
  check("preview: a still picture that comes late does not replace the moving ones", still.asked === 1 && /^\d,2\d\d,\d,255$/.test(still.corner) && still.width && still.more === 1, JSON.stringify(still));

  const two = async () => S_(async () => {
    const m = window.__mockMov, boxes = await Promise.all(__pv.canvases().map((cv) => __pv.box(cv)));
    m.put(await __pv.plain(m.w, m.h, "#0f0"));
    await __pv.frames(20);
    return { boxes, asked: [__pv.asked().w, __pv.asked().h], made: [m.w, m.h], canvases: __pv.canvases().map((cv) => [cv.width, cv.height]), corners: __pv.canvases().map((cv) => __pv.corner(cv)) };
  });
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  await S_(() => { const p = document.querySelector(".st-studio .st-screen.live .st-stage"); p.style.width = "60%"; });
  await page.waitForTimeout(500);
  const studio = await two(), widest = studio.boxes.slice().sort((a, b) => b[0] - a[0]);
  check("preview: Studio mode asks for the larger of its two canvases, the browser scales the smaller one once", studio.boxes.length === 2 && widest[0][0] > widest[1][0] && String(studio.asked) === String(widest[0]) && studio.canvases.every((c) => String(c) === String(studio.made)) && studio.corners.every((c) => /^\d,2\d\d,/.test(c)), JSON.stringify(studio));
  await page.click('.st-studio [data-pact="studio-close"]');
  await page.waitForSelector(".st-studio", { state: "detached" });

  await S_(() => { S.settings.plugins.stream.dests = { twitch: { on: true, key: "live_999" }, tiktok: { on: true, url: "rtmp://push.tiktok.example/live/", key: "tk" } }; goPage("p:stream:stream"); });
  await page.waitForSelector('.st-obs-bar [data-pact="layout-tall"]');
  await page.click('.st-obs-bar [data-pact="layout-tall"]');
  await page.waitForSelector(".st-stage.tall canvas[data-shot]");
  await page.waitForTimeout(500);
  const tall = await two();
  check("preview: the tall canvas gets a picture of its own screen's size", tall.boxes.length === 1 && String(tall.asked) === String(tall.boxes[0]) && String(tall.canvases[0]) === String(tall.made), JSON.stringify(tall));
  check("preview: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}
/** The screen drawn by Rust below the page: the mock's canvas #mock-stage stands for it, under everything. */
function belowTools() {
  const shots = {}, stages = () => [...document.querySelectorAll(".st-stage")], frame = () => new Promise(requestAnimationFrame);
  const frames = async (n) => { for (let i = 0; i < n; i++) await frame(); };
  const until = async (ok, ms = 6000) => { for (const t0 = performance.now(); !ok() && performance.now() - t0 < ms;) await frame(); return ok(); };
  // Only the pictures that the test paints or sends itself.
  window.__mockMovHold = window.__mockPreviewFails = true;
  window.__below = {
    stages, frame, frames, until,
    scene: () => window.__mockStage.log.at(-1),
    names: (from = 0) => window.__mockCalls.slice(from).map(([k]) => k).filter((k) => /^(stage_|live_preview_|monitor_preview)/.test(k)),
    opened: () => until(() => document.querySelector(".st-stage[data-nat-open]")),
    /** Nothing on the page moves by itself while two pictures of it are compared. */
    still() {
      if (!document.getElementById("below-still")) document.head.insertAdjacentHTML("beforeend", "<style id=below-still>.st-meter, .st-stats, .statusbar, #flash, .topbar { visibility: hidden !important; } *, ::before, ::after { transition: none !important; animation: none !important; caret-color: transparent !important; }</style>");
      bdOnBlur();
    },
    /** The old way with the same picture: what the page looked like before. */
    old() {
      window.__mockStage.told({ kind: "lost", why: "for the test" });
      for (const el of stages()) {
        const cv = el.querySelector("canvas[data-shot]"), k = devicePixelRatio, w = cv.offsetWidth, r = cv.getBoundingClientRect();
        if (!w) continue;
        const turned = /rotate\((?!0deg)/.test(cv.closest(".st-src").style.transform);
        cv.width = turned ? Math.round(parseFloat(getComputedStyle(cv).width) * k) : Math.round(r.right * k) - Math.round(r.left * k);
        cv.height = turned ? Math.round(parseFloat(getComputedStyle(cv).height) * k) : Math.round(r.bottom * k) - Math.round(r.top * k);
        window.__mockStage.paint(cv.getContext("2d"), cv.width, cv.height, window.__mockStage.n);
      }
    },
    async keep(name, png) {
      const pic = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob()), c = new OffscreenCanvas(pic.width, pic.height), g = c.getContext("2d");
      g.drawImage(pic, 0, 0);
      shots[name] = g.getImageData(0, 0, pic.width, pic.height);
    },
    /** `corners`: pixels that differ near the round corners of a stage, where soft edges meet. `else`: anywhere else. */
    differ(a, b, most = 3) {
      const [p, q] = [shots[a], shots[b]], k = devicePixelRatio, out = { corners: 0, worst: 0, else: 0, elseWorst: 0, box: null };
      const round = stages().flatMap((el) => { const r = el.getBoundingClientRect(); return [[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]].map(([x, y]) => [x * k, y * k]); });
      for (let i = 0; i < p.data.length; i += 4) {
        const d = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
        if (d <= most) continue;
        const x = (i / 4) % p.width, y = Math.floor(i / 4 / p.width);
        if (round.some(([cx, cy]) => Math.abs(x - cx) < 8 * k && Math.abs(y - cy) < 8 * k)) { out.corners++; out.worst = Math.max(out.worst, d); continue; }
        out.else++; out.elseWorst = Math.max(out.elseWorst, d);
        const b = out.box || [x, y, x, y];
        out.box = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
      }
      return out;
    },
    /** Counts what lets the window through: `clear` with alpha 0, `half` with an alpha between. */
    through(name) {
      const { data, width } = shots[name];
      let clear = 0, half = 0, box = [1e9, 1e9, -1, -1];
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] === 255) continue;
        if (data[i]) { half++; continue; }
        const x = ((i - 3) / 4) % width, y = Math.floor((i - 3) / 4 / width);
        clear++; box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)];
      }
      return { clear, half, box };
    },
  };
}
const PIC_CSS = `:root { --bg: rgba(12, 16, 28, .55); --panel: rgba(20, 24, 40, .6); } body { background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='90' height='70'%3E%3Crect width='90' height='70' fill='%23246'/%3E%3Ccircle cx='45' cy='35' r='28' fill='%23c63'/%3E%3C/svg%3E") 10px 6px / 90px 70px #135; } #view { background: rgba(255, 255, 255, .06); }`;
const BELOW_LOOKS = { plain: ["glint", "", ""], blend: ["tidepool", "", ""], light: ["sorbet", "", ""], moving: ["nord", "", "aurora"], picture: ["glint", PIC_CSS, ""] };
/** At most 25 pixels a corner that are a little darker. Elsewhere the edge of a letter or an icon may be rounded the other way. */
const sameLook = (d, most = 12) => d.corners <= 100 && d.worst < 90 && d.elseWorst <= most && d.else <= 10000;
async function belowPage(browser, errors, native = { still: 3 }, viewport = undefined) {
  const page = await open(browser, ["stream"], errors, WIN_UA, viewport);
  await page.evaluate(belowTools);
  await page.evaluate((native) => { window.__mockNative = native; __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", fps: 60 }); goPage("p:stream:stream"); }, native);
  return page;
}
const belowShot = async (page, name, clear = false) => {
  if (clear) await page.evaluate(() => { document.getElementById("mock-stage").style.visibility = "hidden"; });
  await page.evaluate(([name, png]) => __below.keep(name, png), [name, (await page.screenshot({ omitBackground: clear })).toString("base64")]);
  if (clear) await page.evaluate(() => { document.getElementById("mock-stage").style.visibility = ""; });
};
const belowLook = (page, [theme, css, backdrop]) => page.evaluate(async ([theme, css, backdrop]) => {
  await __below.frame();
  Object.assign(S.settings, { theme, custom_css: css, backdrop });
  applyGlintTheme(theme, css);
  __below.still();
  await __below.frames(3);
}, [theme, css, backdrop]);
/** The selected source stays in its layer; its outline and handles lie over all of them. */
async function selectedTest(browser) {
  const errors = [], page = await belowPage(browser, errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const scene = async (locked = false) => {
    await S_(async (locked) => {
      const own = { crop: [0, 0, 0, 0], rot: 0, opacity: 100, visible: true };
      S.settings.plugins.recording.scenes[0].sources = [{ ...own, id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, locked }, { ...own, id: "cam", type: "color", color: "#cc0000", x: -0.1, y: -0.1, w: 0.5, h: 0.5 }];
      goPage("p:stream:stream");
      await __below.frames(3);
    }, locked);
    await page.click('[data-src-row="screen"]');
    await S_(async () => { __below.still(); await __below.frames(5); });
  };
  const at = async (x, y) => {
    const png = (await page.screenshot()).toString("base64");
    return S_(async ([png, x, y]) => {
      const pic = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob()), g = new OffscreenCanvas(pic.width, pic.height).getContext("2d"), r = __below.stages()[0].getBoundingClientRect();
      g.drawImage(pic, 0, 0);
      return [...g.getImageData(r.left + r.width * x, r.top + r.height * y, 1, 1).data].slice(0, 3).join();
    }, [png, x, y]);
  };
  const corner = () => S_(() => { const r = __below.stages()[0].getBoundingClientRect(), el = document.elementFromPoint(r.left + 3, r.top + 3); return el.dataset.h || el.className; });
  const accent = () => S_(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().match(/\w\w/g).map((v) => parseInt(v, 16)).join());
  const drag = async (x, y, dx) => {
    const r = await S_(() => { const b = __below.stages()[0].getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; }), px = r[0] + r[2] * x, py = r[1] + r[3] * y;
    await page.mouse.move(px, py); await page.mouse.down();
    for (let i = 1; dx && i <= 6; i++) await page.mouse.move(px + (dx * i) / 6, py, { steps: 1 });
    await page.mouse.up();
    return S_(() => ({ picked: document.querySelector(".st-item.sel [data-src-row]").dataset.srcRow, x: Object.fromEntries(__stSrc().map((s) => [s.id, +s.x.toFixed(2)])) }));
  };

  await S_(() => __below.opened());
  await scene();
  const ways = {};
  for (const way of ["below", "old"]) {
    if (way === "old") await S_(async () => { __below.old(); await __below.frames(3); });
    ways[way] = { open: await S_(() => !!document.querySelector(".st-stage[data-nat-open]")), source: await at(0.2, 0.25), edge: await at(0.25, 0.0025), corner: await corner() };
  }
  const colour = await accent(), right = (w) => w.source === "204,0,0" && w.edge === colour && w.corner === "-1,-1";
  check("selected: a source over the selected one stays visible, with the picture below the page and without", ways.below.open && !ways.old.open && right(ways.below) && right(ways.old), `${JSON.stringify(ways)}, the outline is ${colour}`);
  const moved = await drag(0.2, 0.25, 60);
  check("selected: a drag that begins on it moves the selected one, also under another", moved.picked === "screen" && moved.x.screen > 0.05 && moved.x.cam === -0.1, JSON.stringify(moved));
  await scene();
  const clicked = await drag(0.2, 0.25, 0);
  check("selected: a click picks the source that is seen there", clicked.picked === "cam" && clicked.x.screen === 0, JSON.stringify(clicked));
  await scene(true);
  const locked = await drag(0.2, 0.25, 60);
  check("selected: a locked one lets the drag through to the source above it", locked.picked === "cam" && locked.x.cam > -0.1 && locked.x.screen === 0, JSON.stringify(locked));
  check("selected: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}
/** Scenes with things under, over and in the picture: today's page and the one with the picture below it, pixel by pixel. */
async function belowScenes(errors) {
  const scr = (o = {}) => ({ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true, ...o });
  const box = (id, color, x, y, w, h, o = {}) => ({ id, type: "color", color, x, y, w, h, crop: [0, 0, 0, 0], rot: 0, opacity: 100, visible: true, ...o });
  const text = { id: "t1", type: "text", text: "Over the picture", x: 0.3, y: 0.4, size: 0.1, color: "#ffffff", font: "segoeb", bg: true, visible: true };
  const vf = (o) => ({ cc: true, bright: 0, contrast: 100, sat: 100, gamma: 100, hue: 0, ...o });
  // `most`: the soft edge of a turned box, and the edge of a blur, are a little different.
  const SCENES = {
    "sources above and below": { list: [box("c1", "#aa2200", -0.1, 0.1, 0.5, 0.5, { rot: 20 }), box("c2", "#00aa22", 0.7, 0.7, 0.3, 0.3), scr({ x: 0.2, y: 0.15, w: 0.7, h: 0.7 }), text, box("c3", "#2200aa", 0.6, 0.1, 0.35, 0.3, { opacity: 60, rot: -15 })], most: 60 },
    "the picture selected, with handles": { list: [scr({ x: 0.1, y: 0.1, w: 0.7, h: 0.7 }), text], sel: "screen" },
    "the picture selected under other sources": { list: [scr(), text, box("c3", "#2200aa", -0.1, -0.1, 0.35, 0.3), { id: "b1", type: "blur", x: 0.6, y: 0.6, w: 0.2, h: 0.2, strength: 40, visible: true }], sel: "screen", smooth: true, most: 90 },
    "a picture larger than the stage": { list: [scr({ x: -0.25, y: -0.35, w: 1.6, h: 1.6 }), text] },
    "a turned picture": { list: [box("c1", "#aa2200", 0, 0, 0.6, 0.6), scr({ x: 0.2, y: 0.2, w: 0.5, h: 0.5, rot: 27 }), text], smooth: true, most: 185 },
    "a cropped picture": { list: [scr({ x: 0.1, y: 0.1, w: 0.6, h: 0.7, crop: [0.25, 0.1, 0.125, 0.3] })], smooth: true, most: 60 },
    "a mirrored picture at half opacity": { list: [scr({ x: 0.1, y: 0.1, w: 0.8, h: 0.8, flip: true, opacity: 50 }), text], smooth: true, most: 70 },
    "a mirrored picture with uneven crop": { list: [scr({ x: 0.1, y: 0.1, w: 0.6, h: 0.7, flip: true, vflip: true, crop: [0.4, 0.05, 0.1, 0.3] })], smooth: true, most: 60 },
    "a brighter picture": { list: [scr({ vf: vf({ bright: -40 }) })] },
    "a picture in other colours": { list: [scr({ vf: vf({ bright: -60, contrast: 60, sat: 80, hue: 35 }) }), text] },
    "a popup over the picture": { list: [scr(), text], sel: "t1", act: "rp-props" },
    "a dialog over the picture": { list: [scr(), text], act: "rp-add", most: 40 },
    "blur over the picture": { list: [scr(), { id: "b1", type: "blur", x: 0.3, y: 0.3, w: 0.4, h: 0.35, strength: 40, visible: true }], smooth: true, most: 90 },
  };
  for (const scale of [1, 1.25, 1.5]) {
    const own = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, "--window-size=1380,860", "--disable-lcd-text"] });
    const page = await belowPage(own, errors, { still: 3 }, null);
    for (const [name, { list, sel, act: does, most = 12, smooth }] of Object.entries(SCENES)) {
      await page.evaluate(async ([list, smooth]) => {
        window.__mockNative.smooth = smooth;
        goPage("library");
        await new Promise((r) => setTimeout(r, 700));
        S.settings.plugins.recording.scenes[0].sources = list;
        goPage("p:stream:stream");
        await __below.opened();
      }, [list, !!smooth]);
      if (sel) await page.evaluate((sel) => document.querySelector(`[data-src-row="${sel}"]`).click(), sel);
      if (does) await page.evaluate((does) => document.querySelector(`[data-pact="${does}"]`).click(), does);
      await page.evaluate(async () => { __below.still(); await __below.frames(4); });
      const open = await page.evaluate(() => !!document.querySelector(".st-stage[data-nat-open]"));
      await belowShot(page, "below");
      await page.evaluate(async () => { __below.old(); await __below.frames(4); });
      await belowShot(page, "old");
      const d = await page.evaluate(() => __below.differ("below", "old"));
      check(`below at ${scale}: ${name} looks as before`, open && sameLook(d, most), JSON.stringify(d));
      await page.evaluate((sel) => { const b = document.querySelector('.st-modal [data-pact="rp-close"], .st-obs-win [data-pact="rp-close"]'); if (b) b.click(); if (sel) document.querySelector(".st-stage").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })); }, sel);
    }
    await own.close();
  }
}
/** In every frame the hole is where the stage is, whatever moves it, and Rust hears of it once in a frame at most. */
async function belowMoves(errors) {
  for (const scale of [1, 1.25, 1.5]) {
    const own = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, "--window-size=1400,900"] });
    const page = await belowPage(own, errors, { still: 3 }, null), cdp = await page.context().newCDPSession(page), { windowId } = await cdp.send("Browser.getWindowForTarget");
    await page.evaluate(async () => {
      await __below.opened();
      // Looked at after each frame was painted.
      const w = (window.__watch = { frames: 0, away: [], bare: [], places: new Set(), told: 0, most: 0, on: true }), box = (path) => {
        const at = path.split("Z")[1].match(/-?[\d.]+/g).map(Number), x = at.filter((_, i) => i % 2 === 0), y = at.filter((_, i) => i % 2);
        return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
      };
      // What a timer of the page changed after the frame was made is not on the screen yet.
      let fresh = false;
      new MutationObserver(() => { fresh = true; }).observe(document.head, { subtree: true, childList: true, characterData: true });
      const beat = document.body.appendChild(document.createElement("i"));
      beat.style.cssText = "position:fixed;visibility:hidden;width:1px";
      new ResizeObserver(() => { fresh = false; }).observe(beat);
      const look = () => {
        if (fresh) return;
        const el = __below.stages()[0], plate = document.querySelector("body > .st-plate");
        const r = el.getBoundingClientRect(), hole = plate ? box(plate.style.clipPath) : [];
        for (let e = el.parentElement; e !== document.documentElement; e = e.parentElement) {
          const css = getComputedStyle(e);
          if ((!/^rgba\(.*, 0\)$/.test(css.backgroundColor) || css.backgroundImage !== "none") && !e.querySelector(":scope[data-nat-held] > .st-plate")) w.bare.push(e.id || e.className || e.tagName);
        }
        w.frames++; w.places.add(hole.join());
        if (!plate || [r.left, r.top, r.right, r.bottom].some((v, i) => Math.abs(v - hole[i]) > 1.5)) w.away.push([w.frames, r.left, r.top, r.right, r.bottom, ...hole].map(Math.round).join());
      };
      const port = new MessageChannel();
      port.port1.onmessage = look;
      const tell = window.__mockStage.log.push.bind(window.__mockStage.log);
      window.__mockStage.log.push = (scene) => { w.most = Math.max(w.most, ++w.told); return tell(scene); };
      const step = () => { if (!w.on) return; w.told = 0; beat.style.width = beat.style.width === "1px" ? "2px" : "1px"; port.port2.postMessage(0); requestAnimationFrame(step); };
      step();
    });
    const watched = async (what, least) => {
      const w = await page.evaluate(async () => { await __below.frames(4); const w = window.__watch, out = { frames: w.frames, places: w.places.size, most: w.most, away: w.away.splice(0).slice(0, 3), bare: w.bare.splice(0).slice(0, 3) }; Object.assign(w, { frames: 0, most: 0 }); w.places.clear(); return out; });
      check(`below at ${scale}: ${what}, the hole is on the stage in every frame`, w.places >= least && !w.away.length && !w.bare.length, JSON.stringify(w));
      check(`below at ${scale}: ${what}, Rust is told once in a frame at most`, w.most <= 1, String(w.most));
    };
    const drag = async (sel, dx, dy) => {
      const b = await (await page.$(sel)).boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
      await page.mouse.move(x, y); await page.mouse.down();
      for (let i = 1; i <= 25; i++) await page.mouse.move(x + (dx * i) / 25, y + (dy * i) / 25);
      return () => page.mouse.up();
    };
    const drop = await drag(".st-dk-hsplit", 0, -140);
    await belowShot(page, "mid", true);
    const mid = await page.evaluate(() => { const r = __below.stages()[0].getBoundingClientRect(), k = devicePixelRatio, b = Math.round(parseFloat(getComputedStyle(__below.stages()[0]).borderLeftWidth) * k), at = [r.left, r.top, r.right, r.bottom].map((v) => Math.round(Math.round(v * k * 64) / 64)); return { got: __below.through("mid"), want: [at[0] + b, at[1] + b, at[2] - b, at[3] - b], quad: __below.scene().stages[0].quad }; });
    check(`below at ${scale}: in the middle of pulling a dock's edge the hole and the picture are the stage's own place`, Math.max(...mid.want.map((v, i) => Math.abs(v - mid.got.box[i]))) === 0 && String([mid.quad.x, mid.quad.y, mid.quad.x + mid.quad.w, mid.quad.y + mid.quad.h]) === String(mid.got.box), JSON.stringify(mid));
    await drop();
    await watched("pulling a dock's edge", 8);
    await (await drag('[data-dock="sources"] .st-dk-name', 500, -300))();
    await watched("carrying a dock over the page", 1);
    for (let i = 0; i < 20; i++) await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: 1400 - i * 12, height: 900 - i * 6 } }).then(() => page.evaluate(() => __below.frame()));
    await watched("sizing the window", 5);
    await page.click("#side-toggle");
    await page.waitForTimeout(400);
    await watched("folding the sidebar", 2);
    for (const look of Object.values(BELOW_LOOKS)) await belowLook(page, look);
    await watched("changing the theme", 1);
    await belowLook(page, BELOW_LOOKS.picture);
    await page.evaluate(async () => { await __below.frame(); __stSrc()[0].w = 0.6; __stSrc()[0].h = 0.6; goPage("p:stream:stream"); });
    const quads = await page.evaluate(() => window.__mockStage.log.length);
    await (await drag('.st-src[data-src="screen"]', 60, 40))();
    await watched("dragging the picture in its scene", 1);
    const moved = await page.evaluate((n) => { const log = window.__mockStage.log.slice(n).map((s) => s.stages[0].quad); return { told: log.length, dx: log.at(-1).x - log[0].x }; }, quads);
    check(`below at ${scale}: Rust hears of each step of it`, moved.told >= 10 && moved.dx > 40 * scale, JSON.stringify(moved));
    await page.evaluate(() => { window.__watch.on = false; });
    const idle = await page.evaluate(async () => { const n = window.__mockCalls.filter(([k]) => k === "stage_scene").length; await new Promise((r) => setTimeout(r, 1500)); return window.__mockCalls.filter(([k]) => k === "stage_scene").length - n; });
    check(`below at ${scale}: nothing is told while nothing moves`, idle === 0, String(idle));
    await own.close();
  }
}
async function belowOrder(browser, errors) {
  const marks = () => ({ plates: document.querySelectorAll(".st-plate").length, marks: document.querySelectorAll("[data-nat-held], [data-nat-open], [data-nat-soft], .st-beat").length, cut: [...document.querySelectorAll("*")].filter((el) => /path\(/.test(el.style.clipPath)).length });
  const none = (m) => !m.plates && !m.marks && !m.cut;

  const off = await belowPage(browser, errors, null);
  await off.waitForFunction(() => window.__mockMov);
  await off.waitForTimeout(1200);
  const html = await off.evaluate(() => document.querySelector(".plug-page").innerHTML);
  const refused = { ...(await off.evaluate(marks)), names: await off.evaluate(() => __below.names()) };
  check("below, refused: the page has nothing of a hole, and after the one question asks for the same as before", none(refused) && refused.names.slice(0, 2).join() === "stage_open,live_preview_start" && refused.names.slice(2).every((k) => k === "live_preview_want" || k === "live_preview_keep"), JSON.stringify(refused));
  const again = await off.evaluate(async () => {
    goPage("library"); await new Promise((r) => setTimeout(r, 700));
    const n = window.__mockCalls.length;
    goPage("p:stream:stream"); await new Promise((r) => setTimeout(r, 700));
    return __below.names(n);
  });
  check("below, refused: it does not ask again", again[0] === "live_preview_start" && !again.some((k) => k.startsWith("stage_")), again.join());
  await off.context().close();

  const page = await belowPage(browser, errors, { still: 3, shows: false });
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await page.waitForTimeout(1200);
  const same = await S_(() => document.querySelector(".plug-page").innerHTML);
  check("below, not shown yet: the page is the one without it", same.replace(/style="[^"]*"/g, "") === html.replace(/style="[^"]*"/g, ""), `${same.length} and ${html.length} characters`);
  const early = await S_(() => __below.names());
  await page.waitForFunction(() => __below.names().includes("live_preview_start"), null, { timeout: 5000 }).catch(() => {});
  const late = { ...(await S_(marks)), names: await S_(() => __below.names()) };
  check("below, never shown: no hole, and after a moment the old way starts", early.join() === "stage_open" && !late.plates && late.names.includes("live_preview_start"), JSON.stringify(late));
  await S_(async () => { window.__mockStage.told({ kind: "shown", seq: __below.scene().seq }); await __below.frames(5); });
  const then = { open: await S_(() => !!document.querySelector(".st-stage[data-nat-open]")), last: (await S_(() => __below.names())).at(-1) };
  check("below, shown after all: the hole opens and the old way ends", then.open && then.last === "live_preview_stop", JSON.stringify(then));

  const lost = await S_(async () => {
    const n = window.__mockCalls.length;
    window.__mockStage.told({ kind: "lost", why: "the graphics driver" });
    const at = document.querySelectorAll(".st-plate").length;
    await __below.frames(30);
    PLUG.defs.get("stream").ctx.render();
    await new Promise((r) => setTimeout(r, 900));
    return { at, names: __below.names(n) };
  });
  check("below, lost: the hole closes at once, the old way starts, and it is not tried again on this visit", lost.at === 0 && lost.names.includes("live_preview_start") && !lost.names.includes("stage_open") && lost.names.includes("stage_close"), JSON.stringify(lost));
  const next = await S_(async () => {
    window.__mockNative = { still: 3 };
    goPage("library"); await new Promise((r) => setTimeout(r, 700));
    const n = window.__mockCalls.length;
    goPage("p:stream:stream");
    return { open: await __below.opened(), names: __below.names(n) };
  });
  check("below: the next visit tries again, and the old way is not started", next.open && next.names.join() === "stage_open", JSON.stringify(next));

  const left = await S_(async () => {
    const n = window.__mockCalls.length, closed = () => window.__mockCalls.slice(n).some(([k]) => k === "stage_close");
    goPage("library");
    await __below.frame(); await __below.frame();
    const out = { plates: document.querySelectorAll(".st-plate").length, early: closed() };
    await __below.until(closed);
    return { ...out, closed: closed() };
  });
  check("below, leaving the page: the hole is gone with the next frame, and only then Rust's picture", !left.plates && !left.early && left.closed && none(await S_(marks)), JSON.stringify(left));

  await S_(async () => { goPage("p:stream:stream"); await __below.opened(); });
  const monitor = await S_(async () => {
    const n = window.__mockCalls.length, was = __below.scene().monitor;
    window.__mockNative.lag = 12;
    __stSet({ monitor: 1 }); goPage("p:stream:stream");
    await __below.frames(3);
    const black = !document.querySelector(".st-plate");
    await __below.opened();
    window.__mockNative.lag = 0;
    return { black, names: __below.names(n), other: __below.scene().monitor !== was };
  });
  check("below, another monitor: no hole until its own picture is there", monitor.black && monitor.other && monitor.names.join() === "stage_close,stage_open", JSON.stringify(monitor));
  await S_(async () => { __stSet({ monitor: 0 }); goPage("p:stream:stream"); await __below.frames(20); await __below.opened(); });

  await S_(() => { window.__mockNative.lag = 12; });
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio", { state: "attached" });
  const studio = await S_(async () => {
    const open = () => __below.stages().map((el) => "natOpen" in el.dataset), first = (await __below.frames(3), open());
    await __below.until(() => open()[1]);
    return { first, then: open(), stages: __below.scene().stages.length, quads: __below.scene().stages.map((s) => [s.quad.x, s.quad.w]) };
  });
  check("below, Studio mode: the first stage goes on, the second opens when its picture is there", studio.first.join() === "true,false" && studio.then.join() === "true,true" && studio.stages === 2 && studio.quads[0][0] < studio.quads[1][0], JSON.stringify(studio));
  await belowShot(page, "two", true);
  const two = await S_(() => ({ ...__below.through("two"), want: __below.scene().stages.reduce((n, s) => n + s.quad.w * s.quad.h, 0) }));
  check("below, Studio mode: both let the window through, and nothing else does", Math.abs(two.clear - two.want) < 120 && two.half < 120, JSON.stringify(two));
  await page.click('.st-studio [data-pact="studio-close"]');
  await page.waitForSelector(".st-studio", { state: "detached" });
  check("below, back from Studio mode: one stage", await S_(async () => { window.__mockNative.lag = 0; await __below.frames(3); return __below.scene().stages.length === 1 && !!document.querySelector(".st-stage[data-nat-open]"); }));

  const odd = await S_(async () => {
    const n = window.__mockCalls.length;
    __stSrc().push({ id: "t1", type: "text", text: "Hidden", x: 0.3, y: 0.4, size: 0.1, color: "#ffffff", visible: true }, { id: "b1", type: "blur", x: 0.2, y: 0.3, w: 0.5, h: 0.4, strength: 40, visible: true });
    goPage("p:stream:stream");
    await __below.until(() => __below.names(n).includes("live_preview_start"));
    await __below.frames(5);
    const out = { stays: !!document.querySelector(".st-stage[data-nat-open]"), blurs: __below.scene().stages[0].blurs.length };
    const c = document.createElement("canvas"); c.width = 640; c.height = 360; c.getContext("2d").fillStyle = "#0f0"; c.getContext("2d").fillRect(0, 0, 640, 360);
    window.__mockMov.put(new Uint8Array(await (await new Promise((ok) => c.toBlob(ok, "image/jpeg"))).arrayBuffer()));
    await __below.until(() => !document.querySelector(".st-plate"));
    const cv = document.querySelector("canvas[data-shot]");
    out.drawn = cv.getContext("2d").getImageData(9, 9, 1, 1).data[1] > 200;
    await __below.until(() => __below.names(n).includes("stage_close"));
    out.closed = __below.names(n).includes("stage_close") && !document.querySelector(".st-plate");
    __stSrc().splice(-2);
    goPage("p:stream:stream");
    out.back = await __below.opened();
    await __below.frames(5);
    out.last = __below.names(n).at(-1);
    return out;
  });
  check("below, a blur over a text: the picture stays until the old way has one, and comes back when the scene allows it", odd.stays && odd.blurs === 1 && odd.drawn && odd.closed && odd.back && odd.last === "live_preview_stop", JSON.stringify(odd));

  const gone = await S_(async () => {
    const n = window.__mockCalls.length, hide = (on) => { for (const [k, v] of [["hidden", on], ["visibilityState", on ? "hidden" : "visible"]]) Object.defineProperty(document, k, { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); };
    hide(true);
    const at = document.querySelectorAll(".st-plate").length;
    await new Promise((r) => setTimeout(r, 900));
    const names = __below.names(n);
    hide(false);
    return { at, names, back: await __below.opened() };
  });
  check("below, the window hidden: the hole closes and Rust stops, and both come back", gone.at === 0 && gone.names.join() === "stage_close" && gone.back, JSON.stringify(gone));

  const colours = {};
  for (const [name, o] of Object.entries({ gamma: { gamma: 150 }, "brighter at half opacity": { bright: 60, opacity: 50 }, brighter: { bright: 60 } })) colours[name] = await S_(async ({ opacity = 100, ...vf }) => {
    goPage("library"); await new Promise((r) => setTimeout(r, 1200));
    Object.assign(__stSrc()[0], { opacity, vf: { cc: true, ...vf } });
    const n = window.__mockCalls.length;
    goPage("p:stream:stream"); await __below.until(() => __below.names(n).some((k) => /start|open/.test(k)));
    return __below.names(n).find((k) => /start|open/.test(k));
  }, o);
  check("below, colours that are no matrix: the old way draws them", Object.values(colours).join() === "live_preview_start,live_preview_start,stage_open", JSON.stringify(colours));
  await page.context().close();
}
async function stageBelowTest(browser) {
  const errors = [];
  for (const scale of [1, 1.25, 1.5]) {
    // Letters are drawn with coloured edges only where nothing shows through.
    const own = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, "--window-size=1380,860", "--disable-lcd-text"] });
    const page = await belowPage(own, errors, { still: 3 }, null);
    await page.evaluate(() => __below.opened());
    for (const [name, look] of Object.entries(BELOW_LOOKS)) {
      await belowLook(page, look);
      await belowShot(page, `${name} below`);
      await belowShot(page, `${name} clear`, true);
    }
    const quad = await page.evaluate(async () => { const s = __below.scene().stages[0].quad, cv = __below.stages()[0].querySelector("canvas[data-shot]"); return { quad: s, canvas: await new Promise((ok) => new ResizeObserver((e, o) => { o.disconnect(); ok([e[0].devicePixelContentBoxSize[0].inlineSize, e[0].devicePixelContentBoxSize[0].blockSize]); }).observe(cv, { box: "device-pixel-content-box" })) }; });
    check(`below at ${scale}: the size told to Rust is the canvas's own in screen pixels`, String([quad.quad.w, quad.quad.h]) === String(quad.canvas), JSON.stringify(quad));
    await page.evaluate(() => __below.old());
    for (const [name, look] of Object.entries(BELOW_LOOKS)) {
      await belowLook(page, look);
      await belowShot(page, `${name} old`);
      const got = await page.evaluate((name) => ({ same: __below.differ(`${name} below`, `${name} old`), clear: __below.through(`${name} clear`) }), name), { x, y, w, h } = quad.quad;
      check(`below at ${scale}, ${name}: the whole page looks the same with the picture below it`, sameLook(got.same), JSON.stringify(got.same));
      check(`below at ${scale}, ${name}: only the picture's place lets the window through`, String(got.clear.box) === String([x, y, x + w, y + h]) && got.clear.clear > w * h - 45 * scale ** 2 && got.clear.half < 100, JSON.stringify(got.clear));
    }
    await own.close();
  }
  check("below: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}
async function stageScenesTest() {
  const errors = [];
  await belowScenes(errors);
  check("below, scenes: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}
async function stageMovesTest() {
  const errors = [];
  await belowMoves(errors);
  check("below, moving: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}
async function stageOrderTest(browser) {
  const errors = [];
  await belowOrder(browser, errors);
  check("below, in order: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}
async function obsTest(browser) {
  const errors = [];
  const cp = require("child_process");
  const page = await open(browser, ["stream"], errors);
  await page.evaluate(() => { window.__mockActs = [{ plugin: "recording", action: "mute-mic" }]; });
  await page.reload();
  await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && PLUG.defs.size === 2 && S.settings);
  await page.waitForTimeout(500);
  check("keys: the page asks for the keys pressed before it loaded", await page.evaluate(() => window.__mockCalls.some(([c]) => c === "plugin_take_actions")));
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow", fps: 60, rec: { fps: 144 }, mix: { desktop: { on: true, vol: 100 }, mic: { on: true, vol: 100, fx: { denoise: true } } } });
    S.settings.plugins.recording.pause_clips = "keep";
    goPage("p:recording:record");
  });
  await page.waitForSelector(".st-obs");
  await page.waitForFunction(() => window.__mockMov && window.__mockMov.frames > 2, null, { timeout: 5000 }).catch(() => {});
  const mv = await S_(() => ({ fps: window.__mockMov?.fps, frames: window.__mockMov?.frames })), one = await S_(shotDrawn);
  await page.waitForTimeout(400);
  const two = await S_(shotDrawn);
  check("preview: the Recording page's preview moves at the recording's 144 fps", mv.fps === 144 && mv.frames > 2 && !!one && !!two && one !== two, JSON.stringify({ ...mv, one, two }));
  await stSettings(page, "video");
  const body = await page.textContent(".st-set-pane");
  const fpsTip = await page.$$eval(".st-set-pane .row .txt", (els) => els.map((e) => e.title).find((x) => x.includes("stays at")) || "");
  check("fps: the recording offers 120 and 144 fps", body.includes("144 fps") && body.includes("120 fps") && (fpsTip || "").includes("The stream stays at 60 fps"), `${body.includes("144 fps")} ${body.includes("120 fps")} ${fpsTip}`);
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.locator(".st-set-dlg").screenshot({ path: path.join(process.env.SHOTS, "stream-recording.png") }); }
  await stSettings(page, "audio");
  const aud = await page.textContent(".st-set-pane");
  check("ui: push to talk and monitoring in Settings, Audio", aud.includes("Push to talk") && aud.includes("Monitoring"));
  await stClose(page);
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("fps: recording alone captures at its own rate", !!spec && spec.source.fps === 144 && !spec.feed.join(" ").includes("fps=60"), spec && String(spec.source.fps));
  check("filters: the microphone's filters go to the mixer", !!spec && spec.audio.mic.fx && spec.audio.mic.fx.denoise === true && spec.audio.mic.fx.gate === false, JSON.stringify(spec && spec.audio.mic));
  await page.waitForTimeout(500);
  await page.waitForSelector('.st-obs-ctl [data-pact="rec-mark"]:not([disabled])', { timeout: 3000 }).catch(() => {});
  await page.click('.st-obs-ctl [data-pact="rec-mark"]');
  await page.waitForTimeout(300);
  check("markers: the button asks for a marker and counts it", await S_(() => (window.__mockLiveUpdates || []).some((u) => u.marker === true)) && (await page.textContent(".st-obs-ctl")).includes("Add Marker (1)"));
  await S_(() => goPage("p:stream:stream"));
  await page.waitForSelector('.st-obs[data-mode="stream"]');
  await page.waitForFunction(() => window.__mockMov && window.__mockMov.fps === 60 && !window.__mockMov.stopped, null, { timeout: 5000 }).catch(() => {});
  const mv2 = await S_(() => ({ fps: window.__mockMov?.fps, stopped: window.__mockMov?.stopped }));
  check("preview: the Stream page's preview moves at the stream's 60 fps, no longer at 144", mv2.fps === 60 && !mv2.stopped, JSON.stringify(mv2));
  const stills = () => S_(() => window.__mockCalls.filter(([c]) => c === "monitor_preview").length), before = await stills();
  const calls = () => S_(() => ({ n: window.__mockCalls.length, frames: window.__mockMov.frames })), c0 = await calls(), shot0 = await S_(shotDrawn);
  await page.waitForTimeout(1200);
  const c1 = await calls(), asked = await S_((from) => window.__mockCalls.slice(from).map(([c]) => c).filter((c) => /preview/.test(c) && c !== "live_preview_keep"), c0.n);
  check("preview: the pictures are read from shared memory, Glint is asked nothing for them", c1.frames - c0.frames >= 5 && !asked.length && (await S_(shotDrawn)) !== shot0 && (await stills()) === before, JSON.stringify({ frames: c1.frames - c0.frames, asked }));
  const ended = await S_(() => { const m = window.__mockMov; m.stopped = true; clearInterval(m.timer); window.__mockOldMov = m; return m.id; });
  await page.waitForFunction((id) => window.__mockMov.id !== id && window.__mockMov.frames > 1, ended, { timeout: 6000 }).catch(() => {});
  const again = await S_(() => ({ id: window.__mockMov.id, fps: window.__mockMov.fps, released: window.__mockOldMov.released, frames: window.__mockMov.frames }));
  check("preview: pictures that ended on Glint's side start again, the old memory is let go", again.id !== ended && again.fps === 60 && again.released && again.frames > 1, JSON.stringify(again));
  await S_(() => { window.__mockMovBroken = true; const m = window.__mockMov; m.stopped = true; clearInterval(m.timer); });
  await page.waitForFunction((id) => window.__mockMov.id !== id && window.__mockMov.stopped && window.__mockMov.released, again.id, { timeout: 12000 }).catch(() => {});
  const mid = await stills();
  await page.waitForTimeout(1300);
  const broken = await S_(() => ({ stopped: window.__mockMov.stopped, released: window.__mockMov.released, starts: window.__mockCalls.filter(([c]) => c === "live_preview_start").length, shown: document.querySelector(".st-stage canvas[data-shot]")?.width === 640 })), more = (await stills()) - mid;
  await page.waitForTimeout(600);
  check("preview: when its pictures cannot be read, it ends and still ones take over", broken.stopped && broken.released && more >= 2 && broken.shown && (await S_(() => window.__mockCalls.filter(([c]) => c === "live_preview_start").length)) === broken.starts, JSON.stringify({ ...broken, more }));
  await S_(() => { window.__mockMovBroken = false; });
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => ((window.__mockLiveUpdates || []).slice(-1)[0]?.outs || []).length > 0, null, { timeout: 3000 }).catch(() => {});
  const up = await S_(() => (window.__mockLiveUpdates || []).filter((u) => u.feed).slice(-1)[0]);
  const feed = (up && up.feed) || [];
  check("fps: live and recording, the stream's picture takes 60 of the 144", !!up && up.source.fps === 144 && feed.join(" ").includes("fps=60") && feed.join(" ").includes("-g:v:1 288"), feed.join(" ").slice(0, 300));
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "glint-obs-"));
  const ts = path.join(dir, "feed.ts");
  // A 2 s test picture with plain times (the real feed's wall-clock times would run as fast as ffmpeg can).
  const fargs = liveArgs(feed).map((a) => a.replace("{source}", "testsrc2=s=640x360:r=144:d=2,format=bgra").replace(/r=144\[bg\]/, "r=144:d=2[bg]").replace(/setpts='st\(1,\(RTCTIME[^']*'/g, "setpts=PTS").replace(/\{kbps@\d+:(\d+)\}/g, "$1"));
  const at = fargs.findIndex((a, i) => a === "-f" && fargs[i + 1] === "mpegts");
  const f = cp.spawnSync("ffmpeg", ["-y", ...fargs.slice(0, at), "-t", "2", "-f", "mpegts", ts], { encoding: "utf8", timeout: 120000 });
  const count = (sel) => +(cp.spawnSync("ffprobe", ["-v", "error", "-select_streams", sel, "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", ts], { encoding: "utf8" }).stdout || "0").trim().split(/\s+/)[0];
  const nw = count("i:256"), nr = count("i:258");
  check("fps: in ffmpeg, the stream's picture has 60 a second and the recording's 144", f.status === 0 && Math.abs(nw - 120) <= 6 && Math.abs(nr - 288) <= 10, `${f.status} ${nw} ${nr} ${(f.stderr || "").split("\n").filter(Boolean).slice(-1)}`);
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  await page.click('.st-studio .st-strip [data-pact="fx-open"][data-k="mic"]');
  await page.waitForSelector(".st-studio .st-fx");
  const fxText = await page.textContent(".st-studio .st-fx");
  check("mixfx: the filters have their full height in Studio Mode", await page.$eval(".st-studio .st-fx", (el) => el.clientHeight > 150 && el.clientHeight >= el.scrollHeight - 1));
  check("filters: a microphone can be made mono, and its sync offset can bring it forward", await page.$eval(".st-studio .st-fx", (el) => !!el.querySelector('[data-set$="mix.mic.fx.mono"]') && el.querySelector('[data-set$="mix.mic.fx.delay_ms"]').min === "-150"));
  check("filters: the panel has noise suppression, gate, compressor, limiter, sync offset", ["Noise suppression", "Noise gate", "Compressor", "Limiter", "Sync offset"].every((x) => fxText.includes(x)));
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.locator(".st-studio .st-mixer").screenshot({ path: path.join(process.env.SHOTS, "obs-filters.png") }); }
  const n0 = await S_(() => (window.__mockLiveUpdates || []).length);
  await S_(() => { S.settings.mic_mono = true; });
  await page.locator(`.st-studio .st-fx input[type=checkbox][data-set$="mix.mic.fx.gate"]`).evaluate((i) => i.click());
  await page.waitForFunction((n) => (window.__mockLiveUpdates || []).slice(n).some((u) => u.audio && u.audio.mic.fx.gate), n0, { timeout: 3000 }).catch(() => {});
  check("filters: a filter switched on reaches the mixer at once", await S_((n) => (window.__mockLiveUpdates || []).slice(n).some((u) => u.audio && u.audio.mic.fx.gate === true && u.audio.mic.fx.gate_db === -45), n0));
  check("filters: the mono microphone of the Audio settings is mono here too, and nothing else is", await S_((n) => { const a = (window.__mockLiveUpdates || []).slice(n).find((u) => u.audio).audio; return a.mic.fx.mono === true && !a.desktop.fx.mono; }, n0));
  const phones = '.st-studio .st-strip [data-pact="mix-mon"][data-k="mic"]';
  const mon = await page.$eval(phones, (b) => ({ off: b.disabled, why: b.title }));
  check("monitor: on the output that Desktop records, the microphone is not to be heard, and the button says why", mon.off && mon.why.includes("heard twice"), JSON.stringify(mon));
  await S_(() => { S.settings.plugins.recording.mix.desktop.muted = true; saveSettings(); render(); });
  check("monitor: with Desktop muted it is", !(await page.$eval(phones, (b) => b.disabled)));
  await S_(() => { const m = S.settings.plugins.recording.mix; m.desktop.muted = false; m.monitor.device = "Other headphones"; saveSettings(); render(); });
  check("monitor: a device that is not there is Windows' default", await page.$eval(phones, (b) => b.disabled));
  await S_(async () => { S.settings.plugins.recording.mix.monitor.device = (await T.core.invoke("audio_devices")).outputs.find((o) => !o.default).name; saveSettings(); render(); });
  await page.click(phones);
  await page.waitForTimeout(300);
  check("monitor: the headphones button puts the microphone on the monitor", await S_(() => { const u = (window.__mockLiveUpdates || []).filter((x) => x.audio).slice(-1)[0]; return !!u && u.audio.monitor.parts.includes("mic") && !u.audio.monitor.parts.includes("desktop"); }));
  await S_(() => { S.settings.plugins.recording.mix.mic.ptt = true; saveSettings(); });
  await page.waitForTimeout(300);
  const sent = () => S_(() => (window.__mockLiveUpdates || []).filter((x) => x.audio).slice(-1)[0]);
  const act = async (action, more = {}) => { await S_((a) => window.__mockEmit("plugin-action", { plugin: "recording", ...a }), { action, ...more }); await page.waitForTimeout(300); return sent(); };
  const micNow = (u) => `${u.audio.mic.on ? "open" : "gone"} ${u.audio.mic.closed ? "closed" : "heard"}`;
  check("ptt: with push to talk the microphone is not heard, and its device stays open", micNow(await sent()) === "open closed", micNow(await sent()));
  const held = await act("ptt", { at: 12.5 }), let_go = await act("ptt", { up: true, at: 13.25 });
  check("ptt: heard while the key is held, and not after it", micNow(held) === "open heard" && micNow(let_go) === "open closed", `${micNow(held)}, ${micNow(let_go)}`);
  check("ptt: the mixer hears when the key went down and up", held.at === 12.5 && let_go.at === 13.25, `${held.at} ${let_go.at}`);
  const n1 = await S_(() => window.__mockLiveUpdates.length);
  await S_(() => { for (const up of [false, true]) window.__mockEmit("plugin-action", { plugin: "recording", action: "ptt", up, at: up ? 15 : 14 }); });
  await page.waitForTimeout(300);
  const quick = await S_((n) => window.__mockLiveUpdates.slice(n).filter((x) => x.audio).map((x) => `${x.at} ${x.audio.mic.closed}`).join(), n1);
  check("ptt: a press and a release at once arrive both and in order", quick === "14 false,15 true", quick);
  await S_(() => { const m = S.settings.plugins.recording.mix; m.apps = [{ exe: "music.exe", on: true, vol: 100 }]; m.desktop.on = true; m.desktop.muted = false; Object.assign(S.settings, { game_audio: true }); saveSettings(); });
  await page.waitForTimeout(300);
  const unmuted = (await sent()).audio;
  const n2 = await S_(() => window.__mockLiveUpdates.length), a = (await act("mute-desktop", { at: 20 })).audio;
  check("keys: the mixer hears of the mute first, with the time of the key", await S_((n) => { const u = window.__mockLiveUpdates.slice(n).find((x) => x.audio); return u.at === 20 && u.audio.desktop.muted; }, n2));
  const loud = [a.desktop, a.game, a.web, ...a.apps].filter((x) => x.on && !x.muted);
  check("keys: muting desktop audio is silence, not the game and Discord on their own", a.desktop.on && a.desktop.muted && !loud.length, JSON.stringify(loud).slice(0, 300));
  check("keys: a mute opens and closes nothing", [["desktop", a.desktop, unmuted.desktop], ["game", a.game, unmuted.game]].every(([, x, y]) => x.on === y.on) && a.apps.map((x) => x.exe + x.on).join() === unmuted.apps.map((x) => x.exe + x.on).join());
  check("keys: after the second press all is as before", JSON.stringify((await act("mute-desktop")).audio) === JSON.stringify(unmuted));
  await S_(() => { S.settings.plugins.recording.mix.mic.on = false; saveSettings(); });
  await page.waitForTimeout(300);
  const back = (await act("mute-mic")).audio.mic;
  check("keys: a microphone that 2.7.7 saved as muted is switched on by the key", back.on && !back.muted, JSON.stringify(back));
  check("keys: the new actions are in the keybind list", await S_(() => { const j = JSON.stringify(plugKbActions()); return ["plugin:recording:mute-mic", "plugin:recording:mute-desktop", "plugin:recording:ptt"].every((a) => j.includes(a)) && !j.includes("plugin:recording:marker"); }));
  check("obs: no errors", errors.length === 0, errors.join(" | "));
  await page.close();
}

async function recSettingsTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow", rec: null });
    goPage("p:recording:record");
  });
  await page.waitForSelector(".st-obs");
  await stSettings(page, "output");
  const body = await page.textContent(".st-set-pane");
  await stClose(page);
  const streamSet = await S_(() => { goPage("p:stream:stream"); return 1; }).then(() => stSettings(page)).then(() => page.$$eval(".st-set-tab", (b) => b.map((x) => x.dataset.pane)));
  await stSettings(page, "output");
  const streamOut = await page.textContent(".st-set-pane");
  check("recset: the Stream page's Settings have no recording settings", !streamSet.includes("record") && !streamOut.includes("Audio tracks") && !streamOut.includes("Start recording when going live"), streamSet.join());
  await stClose(page);
  await S_(() => goPage("p:recording:record"));
  await page.waitForSelector('.st-obs[data-mode="record"]');
  check("recset: the Record page's Settings have the recording's settings", ["Own settings", "Rate control", "Quality level", "Audio tracks", "Start recording when going live"].every((x) => body.includes(x)));
  const rec = await S_(() => S.settings.plugins.recording.rec);
  check("recset: defaults are own picture, CQP 20, MP4, separate tracks, no auto record", !!rec && rec.video === "own" && rec.rc === "cqp" && rec.cq === 20 && rec.format === "mp4" && rec.tracks === "separate" && rec.auto === false, JSON.stringify(rec));
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  const feed = (spec && spec.feed.join(" ")) || "";
  check("recset: recording alone makes only its own picture", feed.includes("[vr]") && feed.includes("-streamid 0:258") && !feed.includes(":256") && feed.includes("-crf:v:0 20"), feed.slice(-400));
  const graphIn = (args) => (args || [])[(args || []).indexOf("-filter_complex") + 1] || "";
  check("recset: a screen with nothing on it goes to the encoder as it is captured", !!spec && graphIn(spec.feed).startsWith("{source},settb=") && spec.source.raw === false && spec.source.encoder === "x264", graphIn(spec && spec.feed).slice(0, 80));
  check("recset: the way through the memory is in reserve", !!spec && spec.spare_source.raw === true && /^\{source\},scale=/.test(graphIn(spec.spare_feed)) && spec.spare_feed.join(" ").includes("-streamid 0:258"), graphIn(spec && spec.spare_feed).slice(0, 80));
  check("recset: the recorder takes that picture, its sound as tracks", !!spec && spec.record.includes("1:i:258") && spec.record.includes("{audio_channels}") && spec.record_tracks.length >= 2 && spec.record_tracks[0].title === "Mix" && spec.record_ext === "mp4", JSON.stringify(spec && spec.record_tracks));
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "glint-rec-"));
  const ts = path.join(dir, "feed.ts"), out = path.join(dir, "rec.mp4");
  const fargs = liveArgs(spec.feed).map((a) => a.replace("{source}", "testsrc2=s=1920x1080:r=60,format=bgra").replace(/\{t0\}/g, String(Date.now() * 1000)));
  const at = fargs.findIndex((a, i) => a === "-f" && fargs[i + 1] === "mpegts");
  const cp = require("child_process");
  const f = cp.spawnSync("ffmpeg", ["-y", ...fargs.slice(0, at), "-frames:v", "90", "-f", "mpegts", ts], { encoding: "utf8", timeout: 60000 });
  check("recset: ffmpeg runs the feeder with the recording's picture", f.status === 0, (f.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | "));
  const lateSecond = fargs.slice(0, at).map((a) => a.replace(/setpts='st\(1,\(RTCTIME[^']*'/g, "setpts='if(eq(N,0),PTS,PTS+0.7/TB)'"));
  const late = cp.spawnSync("ffmpeg", ["-y", ...lateSecond, "-frames:v", "40", "-f", "mpegts", ts], { encoding: "utf8", timeout: 60000 });
  const times = (cp.spawnSync("ffprobe", ["-v", "error", "-show_entries", "packet=pts_time", "-of", "csv=p=0", ts], { encoding: "utf8" }).stdout || "").match(/\d+\.\d+/g).map(Number);
  check("recset: an encoder that starts slowly does not leave a still picture at the start", late.status === 0 && times.length === 40 && Math.abs(times[1] - times[0] - 1 / 60) < 0.002 && times[1] > 0.7, `${times.length} pictures, ${times.slice(0, 3)} ${(late.stderr || "").trim().slice(-200)}`);
  // The moments when the pictures leave the graph, in microseconds, in place of the PC's clock.
  const leaving = (clock, frames) => {
    const to = path.join(dir, "stamps.ts");
    const f = cp.spawnSync("ffmpeg", ["-y", ...fargs.slice(0, at).map((a) => a.replace(/RTCTIME-\d+/g, clock)), "-frames:v", String(frames), "-f", "mpegts", "-muxdelay", "0", "-muxpreload", "0", to], { encoding: "utf8", timeout: 60000 });
    const kept = ((cp.spawnSync("ffprobe", ["-v", "error", "-show_entries", "packet=pts_time", "-of", "csv=p=0", to], { encoding: "utf8" }).stdout || "").match(/\d+\.\d+/g) || []).map(Number).sort((a, b) => a - b);
    const steps = kept.slice(2).map((t, i) => t - kept[i + 1]);
    return { kept, most: Math.max(...steps), log: (f.stderr || "").trim(), ok: f.status === 0 && kept.length === frames, said: `${kept.length} pictures, ${kept[0]} to ${kept[kept.length - 1]} s, ${(Math.min(...steps) * 1000).toFixed(1)} to ${(Math.max(...steps) * 1000).toFixed(1)} ms apart` };
  };
  // A page or a video in the scene holds the picture up: four at a time leave the graph together.
  const four = leaving("floor(N/4)*66667", 120);
  check("recset: pictures that leave together all stay, a frame apart", four.ok && four.most < 0.02, four.said);
  const fifty = leaving("N*20000", 300);
  check("recset: a PC that makes 50 of the 60 pictures does not leave them behind the sound", fifty.ok && fifty.kept[299] > 5.98 - 0.15 && fifty.kept[299] < 6, fifty.said);
  const caught = leaving("if(eq(N,0),0,max(700000+N*5000,N*16667))", 100);
  check("recset: made-up pictures that catch up after a slow encoder are not stamped into the past", caught.ok && caught.kept[0] > 0.68 && caught.most < 0.02, caught.said);
  check("recset: the feed's log tells when the first picture was taken, not where its stamp moved", /^\[[^\]]+ @ [^\]]+\] 0\.000000$/m.test(caught.log) && (caught.log.match(/\] [\d.]+$/gm) || []).length === 1, caught.log.slice(-200));
  const n = spec.record_tracks.length;
  const pcm = Buffer.alloc(48000 * 2 * 2 * n * 2);
  for (let i = 0; i < 96000; i++) for (let t = 0; t < n; t++) { const v = Math.round(Math.sin(i / (10 + t)) * 8000); pcm.writeInt16LE(v, (i * n * 2 + t * 2) * 2); pcm.writeInt16LE(v, (i * n * 2 + t * 2 + 1) * 2); }
  const rargs = liveArgs(spec.record).map((a) => a.replace("{video}", ts).replace("{audio_rate}", "48000").replace("{offset}", "0").replace("{audio_channels}", String(n * 2)).replace("{file}", out)).filter((a) => a !== "-stats_period" && a !== "2" || true);
  const r = cp.spawnSync("ffmpeg", rargs, { input: pcm, encoding: "utf8", timeout: 60000 });
  check("recset: ffmpeg runs the recorder", r.status === 0 && fs.existsSync(out), (r.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | "));
  const pr = cp.spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:stream_tags", "-of", "csv=p=0", out], { encoding: "utf8" });
  const lines = (pr.stdout || "").trim().split("\n");
  check("recset: the file has the picture and one track per part, with names", lines.some((l) => l.startsWith("video,1920,1080")) && lines.filter((l) => l.startsWith("audio")).length === n && lines.some((l) => l.includes("Mix")) && lines.some((l) => l.includes("Microphone") || l.includes("Desktop")), lines.join(" | "));
  await S_(() => goPage("p:stream:stream"));
  await page.waitForSelector('.st-obs[data-mode="stream"]');
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => ((window.__mockLiveUpdates || []).slice(-1)[0]?.outs || []).length > 0, null, { timeout: 3000 }).catch(() => {});
  const up = await S_(() => (window.__mockLiveUpdates || []).slice(-1)[0]);
  const ufeed = (up && up.feed || []).join(" ");
  check("recset: going live adds the stream's picture beside the recording's", ufeed.includes("-streamid 0:256") && ufeed.includes("-streamid 1:258") && ufeed.includes("-c:v:0 libx264") && ufeed.includes("-crf:v:1 20"), ufeed.slice(-300));
  check("recset: with two pictures the capture goes through the memory", !!up && up.source.raw === true && !(up.spare_feed || []).length);
  check("recset: the plain picture in reserve has the recording's picture too", !!up && (up.stand_in || []).join(" ").includes("-streamid 0:256 -streamid 1:258"), JSON.stringify(up && up.stand_in));
  check("recset: the site takes the stream's picture", !!up && (up.outs || [])[0] && up.outs[0].args.includes("1:i:256"));
  check("recset: no errors while recording", errors.length === 0, errors.join(" | "));
  await page.close();
  const page2 = await open(browser, ["stream"], errors);
  const S2 = (fn, arg) => page2.evaluate(fn, arg);
  await S2(() => {
    __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow", rec: { rc: "cbr", kbps: 50000, codec: "hevc", format: "mkv", tracks: "mixed", auto: true } });
    goPage("p:stream:stream");
  });
  await page2.waitForSelector(".st-obs");
  const calls = await S2(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length);
  await page2.click('.st-obs-ctl [data-pact="go"]');
  await page2.waitForFunction((k) => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length > k, calls, { timeout: 5000 }).catch(() => {});
  const auto = await S2(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  const afeed = (auto && auto.feed.join(" ")) || "";
  check("recset: auto record starts the recording with the stream", !!auto && auto.record.includes("{file}") && auto.record_ext === "mkv" && auto.idle === false);
  check("recset: CBR HEVC on the CPU, MKV, one mixed track", afeed.includes("-c:v:1 libx265") && afeed.includes("-b:v:1 50000k") && auto.record.join(" ").includes("-f matroska") && auto.record.includes("0:a") && auto.record_tracks.length === 0, afeed.slice(-300));
  fs.rmSync(dir, { recursive: true, force: true });
  check("recset: no errors", errors.length === 0, errors.join(" | "));
  await page2.close();
}

async function recordTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow" });
    goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-obs");
  check("record: the Stream page has no Record button (recording is on the Record page)", !(await page.$('.st-obs [data-pact="rec-start"]')));
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  check("meters: a master meter and one per sound part", (await page.$$(".st-studio .st-meter")).length >= 5 && await page.isVisible('.st-meter[data-meter="master"]'));
  check("meters: no \"only while live\" note, they always move", !(await page.textContent(".st-master")).includes("while live or recording"));
  await page.click('.st-studio [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("record: alone, the run only records", !!spec && spec.idle === true && !spec.outs.length && spec.record.includes("{file}") && spec.record.includes("{video}") && spec.record_folder === "Recordings", JSON.stringify(spec && { idle: spec.idle, outs: spec.outs }));
  check("record: the sound sits on the run's clock", !!spec && spec.record.join(" ").includes("-itsoffset {offset} -i pipe:0") && spec.record.join(" ").includes("-output_ts_offset -{offset}"));
  check("record: an MP4 that stays playable if the PC stops", !!spec && spec.record.join(" ").includes("+frag_keyframe+empty_moov") && spec.record.includes("-n"));
  await page.waitForSelector(".st-studio .st-air.rec", { timeout: 3000 }).catch(() => {});
  check("record: the studio bar says REC and not live", await page.isVisible(".st-studio .st-air.rec") && await page.isVisible(".st-studio .st-air.off"));
  check("record: no recording pill in the top bar (it shows on the Record page)", !(await page.$$eval(".top-group", (gs) => gs.some((g) => /Recording/.test(g.textContent)))));
  await sleep(700);
  const widths = await S_(() => [...document.querySelectorAll('.st-meter[data-meter="master"], .st-meter[data-meter="mic"]')].map((b) => parseFloat(b.style.getPropertyValue("--off"))));
  check("meters: they move while recording", widths.length === 2 && widths.every((w) => w < 100), JSON.stringify(widths));
  check("record: the stream's buttons still say Go live", await page.isVisible('.st-studio [data-pact="go"]'));
  const starts = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length);
  await page.click('.st-studio [data-pact="go"]');
  await page.waitForFunction(() => ((window.__mockLiveUpdates || []).slice(-1)[0]?.outs || []).length > 0, null, { timeout: 3000 }).catch(() => {});
  const up = await S_(() => (window.__mockLiveUpdates || []).slice(-1)[0]);
  const upOut = up && (up.outs || [])[0];
  check("record: going live while recording adds a site, not a run", !!upOut && up.idle === false && upOut.args.includes("flv") && upOut.args.join(" ").includes("-itsoffset {offset}") && (await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").length)) === starts, JSON.stringify(up && { idle: up.idle, outs: (up.outs || []).map((o) => o.id) }));
  check("record: the recording goes on", (await S_(() => window.__mockRecordings.length)) === 1);
  await page.waitForSelector(".st-studio .st-air:not(.off):not(.rec)", { timeout: 3000 }).catch(() => {});
  check("record: the bar says live and REC", await page.isVisible(".st-studio .st-air:not(.off):not(.rec)") && await page.isVisible(".st-studio .st-air.rec"));
  await page.click('.st-studio [data-pact="stop"]');
  await page.waitForFunction(() => (window.__mockLiveUpdates || []).slice(-1)[0]?.idle === true, null, { timeout: 3000 }).catch(() => {});
  check("record: ending the stream keeps recording", (await S_(() => (window.__mockLiveUpdates || []).slice(-1)[0]?.idle)) === true && !(await S_(() => window.__mockCalls.some(([c]) => c === "plugin_proc_stop"))) && await page.isVisible(".st-studio .st-air.rec"));
  await page.click('.st-studio [data-pact="rec-stop"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_proc_stop"), null, { timeout: 3000 }).catch(() => {});
  await page.waitForFunction(() => /Recording saved/.test(document.body.textContent), null, { timeout: 3000 }).catch(() => {});
  check("record: stopping ends the run and says it was saved", (await S_(() => window.__mockCalls.some(([c]) => c === "plugin_proc_stop"))) && (await page.textContent("body")).includes("Recording saved in Recordings"));
  await page.click('.st-studio [data-pact="go"]');
  await page.waitForSelector(".st-studio .st-air:not(.off):not(.rec)", { timeout: 5000 }).catch(() => {});
  const lastRec = () => S_(() => (window.__mockLiveUpdates || []).filter((u) => Array.isArray(u.record)).slice(-1)[0]?.record);
  await page.click('.st-studio [data-pact="rec-start"]');
  await page.waitForFunction(() => ((window.__mockLiveUpdates || []).filter((u) => Array.isArray(u.record)).slice(-1)[0]?.record || []).includes("{file}"), null, { timeout: 3000 }).catch(() => {});
  check("record: while live, recording joins the running stream", ((await lastRec()) || []).includes("{file}") && (await S_(() => window.__mockRecordings.length)) === 2);
  await page.click('.st-studio [data-pact="rec-stop"]');
  await page.waitForFunction(() => (window.__mockLiveUpdates || []).filter((u) => Array.isArray(u.record)).slice(-1)[0]?.record.length === 0, null, { timeout: 3000 }).catch(() => {});
  check("record: stopping while live leaves the stream up", ((await lastRec()) || [1]).length === 0 && await page.isVisible(".st-studio .st-air:not(.off):not(.rec)"));
  const pics = () => S_(() => { const f = (window.__mockLiveUpdates || []).filter((u) => u.feed).slice(-1)[0]?.feed || []; return f.filter((a, i) => f[i - 1] === "-streamid").join(); });
  check("record: its own picture is not encoded any more then", (await pics()) === "0:256", await pics());
  await page.click('.st-studio [data-pact="rec-start"]');
  await page.waitForFunction(() => GlintStudio.recOf().state === "on", null, { timeout: 3000 }).catch(() => {});
  const both = await pics();
  await S_(() => window.__mockRecFail("No space left on device"));
  await page.waitForFunction(() => GlintStudio.recOf().state === "failed", null, { timeout: 3000 }).catch(() => {});
  check("record: nor after it failed, and the stream goes on", both === "0:256,1:258" && (await pics()) === "0:256" && (await S_(() => GlintStudio.status().running)), `${both} ${await pics()}`);
  if (process.env.SHOTS) {
    await page.click('.st-studio [data-pact="rec-start"]');
    await sleep(1200);
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.SHOTS, "studio-record.png") });
  }
  await page.click('.st-studio [data-pact="stop"]');
  await page.click('[data-pact="studio-close"]');
  check("record: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function sourcesTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    __stSet({ key: "live_999", service: "twitch", dests: null, source_picked: true, encoder: "x264", camera_access: "allow", mix: { desktop: { on: false, vol: 100 }, mic: { on: true, vol: 100 }, app: { exe: "Spotify.exe", on: true, vol: 80 } } });
    goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-stage");
  const spec = () => S_(() => GlintStudio.spec());
  const apps0 = await S_(() => { const m = S.settings.plugins.recording.mix; return { apps: m.apps, app: m.app }; });
  check("mixer: the old other program becomes the first of the list", apps0.apps.length === 1 && apps0.apps[0].exe === "Spotify.exe" && apps0.apps[0].vol === 80 && !apps0.app, JSON.stringify(apps0));
  await stAdd(page, "vid-add");
  await page.waitForFunction(() => window.__stSrc().some((x) => x.type === "video"), null, { timeout: 3000 }).catch(() => {});
  const vid = await S_(() => window.__stSrc().find((x) => x.type === "video"));
  check("video: added from the file picker, with its sound on", !!vid && vid.file === "/__test.mp4" && vid.sound && vid.loop, JSON.stringify(vid));
  check("video: it plays in the preview", !!(await page.$('.st-stage video[data-vid][src*="__test.mp4"]')));
  await stAdd(page, "txt-add");
  await S_(() => PLUG.defs.get("stream").ctx.save());
  let sp = await spec();
  check("video: the feed loops the file from its start", /-stream_loop -1( -threads 1)? -re -i \/__test\.mp4/.test(sp.feed.join(" ")), sp.feed.join(" ").slice(0, 200));
  const threads = (w, h) => S_(([id, aw, ah]) => { const x = window.__stSrc().find((v) => v.id === id), was = [x.aw, x.ah]; [x.aw, x.ah] = [aw, ah]; const on = GlintStudio.spec().feed.join(" ").includes("-threads 1 -re -i /__test.mp4"); [x.aw, x.ah] = was; return on; }, [vid.id, w, h]);
  check("video: its decoder holds no pictures back, except where one thread is too slow", (await threads(1920, 1080)) && !(await threads(3840, 2160)));
  check("video: its sound goes to Glint's mixer", sp.audio.media.length === 1 && sp.audio.media[0].id === vid.id && sp.audio.media[0].loop === true && sp.audio.media[0].on === true, JSON.stringify(sp.audio.media));
  await page.click(`.st-obs [data-pact="src-sel"][data-id="${vid.id}"]`);
  await page.click('.st-obs-bar [data-pact="rp-props"]');
  await page.click('.st-obs-win [data-pact="vid-loop"]');
  await page.click('.st-obs-win [data-pact="rp-close"]');
  sp = await spec();
  check("video: Loop off plays it once", !/-stream_loop -1( -threads 1)? -re/.test(sp.feed.join(" ")) && sp.feed.join(" ").includes("-re -i /__test.mp4") && sp.audio.media[0].loop === false);
  await stAdd(page, "color-add");
  await S_(() => PLUG.defs.get("stream").ctx.save());
  sp = await spec();
  check("colour: a coloured box in the scene", sp.feed.join(" ").includes("color=c=0x1f6feb:s=16x16") && (await page.$(".st-stage .st-fillbox .st-fill")) !== null, sp.feed.join(" ").match(/color=[^,]*/g) + " " + (await page.$$eval(".st-stage .st-src", (els) => els.map((e) => e.className + ":" + e.innerHTML.slice(0, 60)).join(" | "))));
  await page.click('.st-obs [data-pact="src-sel"][data-id="screen"]');
  await page.click('.st-obs-tools [data-pact="src-del"]');
  await page.click('#confirm [data-c="yes"]');
  sp = await spec();
  check("scene: without the screen, the background keeps time", sp.feed.join(" ").includes(",realtime,format=yuv420p,setparams=") && !sp.feed.join(" ").includes("{source}"));
  const font = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((f) => fs.existsSync(f));
  if (font) {
    const vfile = path.join(__dirname, "player_test.mp4");
    const args = sp.feed.map((a) => a.replace(/C\\\\:\/Windows\/Fonts\/[\w.]+/g, font).replace("/__test.mp4", vfile).replace("{source}", "testsrc2=s=1920x1080:r=60,format=bgra").replace("{t0}", String(Date.now() * 1000)).replace(/\{kbps@\d+:(\d+)\}/g, "$1"));
    const out = args.findIndex((a, i) => a === "-f" && args[i + 1] === "mpegts");
    const t0 = Date.now(), run = require("child_process").spawnSync("ffmpeg", [...args.slice(0, out), "-frames:v", "60", "-f", "null", "-"], { encoding: "utf8", timeout: 30000 });
    check("scene: ffmpeg runs a scene of a video, a colour and text, in real time", run.status === 0 && Date.now() - t0 > 800, `${Date.now() - t0} ms ${(run.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | ")}`);
  }
  await S_(() => { const p = PLUG.defs.get("stream"); p.def.onAct("mix-app-add", document.createElement("button"), p.ctx); p.def.onAct("mix-in-add", document.createElement("button"), p.ctx); });
  await S_(() => { const m = S.settings.plugins.recording.mix; m.apps[1].exe = "chrome.exe"; m.inputs[0].device = "Microphone (Realtek(R) Audio)"; m.inputs[0].vol = 70; PLUG.defs.get("stream").ctx.save(); });
  sp = await spec();
  check("mixer: two programs and another input go to Glint", sp.audio.apps.some((x) => x.exe === "Spotify.exe" && x.gain === 0.8) && sp.audio.apps.some((x) => x.exe === "chrome.exe") && sp.audio.inputs.length === 1 && sp.audio.inputs[0].device === "Microphone (Realtek(R) Audio)" && sp.audio.inputs[0].gain === 0.7, JSON.stringify({ apps: sp.audio.apps, inputs: sp.audio.inputs }));
  await S_(() => goPage("p:recording:record"));
  await stSettings(page, "audio");
  const setHtml = await page.$eval(".st-set-pane", (e) => e.innerHTML);
  await stClose(page);
  check("mixer: the settings list each program and input with Add buttons", setHtml.includes('data-pact="mix-app-add"') && setHtml.includes('data-pact="mix-in-add"') && setHtml.includes("mix.apps.1.exe") && setHtml.includes("mix.inputs.0.device"));
  await S_(() => { const p = PLUG.defs.get("stream"), b = document.createElement("button"); b.dataset.i = "0"; p.def.onAct("mix-app-del", b, p.ctx); });
  check("mixer: a program can be removed", (await S_(() => S.settings.plugins.recording.mix.apps.map((x) => x.exe).join())) === "chrome.exe");
  await S_(() => goPage("p:stream:stream"));
  await page.waitForSelector(".st-obs");
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  check("mixer: the studio has strips for the program, the input and the video", !!(await page.$('.st-meter[data-meter="app:chrome.exe"]')) && !!(await page.$('.st-meter[data-meter="in:Microphone (Realtek(R) Audio)"]')) && !!(await page.$(`.st-meter[data-meter="media:${vid.id}"]`)));
  await page.click(`.st-studio [data-pact="mix-mute"][data-k="video:${vid.id}"]`);
  check("mixer: the video's sound can be muted from the studio", await S_((id) => { const v = window.__stSrc().find((x) => x.id === id); return v.sound && v.muted; }, vid.id));
  if (process.env.SHOTS) { await sleep(500); fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.SHOTS, "studio-sources.png") }); }
  await page.click('[data-pact="studio-close"]');
  check("sources: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function multiTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  const scope = "channel:read:stream_key channel:manage:broadcast user:read:chat user:write:chat moderator:manage:banned_users moderator:manage:chat_messages channel:manage:moderators moderator:read:followers channel:read:subscriptions bits:read channel:read:redemptions".split(" ");
  await S_((scope) => {
    __stSet({ source_picked: true, encoder: "x264", camera_access: "allow", dests: null, key: "", service: "twitch",
      twitch: { access: "acc1", refresh: "ref1", id: "999", login: "novakay", name: "NovaKay", scope: scope.join(" "), key: "live_999" } });
    window.__mockTwitch = { polls: 0, key: "live_999", refreshOk: true, scopes: scope };
    goPage("p:stream:stream");
  }, scope);
  await page.waitForSelector(".st-obs");
  await stSettings(page, "stream");
  await page.waitForSelector(".st-sites");
  const logos = await S_(() => [...document.querySelectorAll(".st-site .st-site-head .st-logo")].map((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), fill: (() => { const cs = getComputedStyle(el), paint = cs.fill !== "none" ? cs.fill : [...el.querySelectorAll("*")].map((k) => getComputedStyle(k)).map((k) => (k.fill !== "none" ? k.fill : k.stroke)).find((v) => v && v !== "none"); return paint === cs.color; })(), site: el.closest(".st-site").dataset.site }; }));
  check("sites: five sites, each with a logo of one size", logos.length === 5 && logos.every((l) => l.w === logos[0].w && l.h === logos[0].h && l.w >= 14), JSON.stringify(logos.map((l) => [l.site, l.w, l.h])));
  check("sites: each logo is drawn in its text colour (no brand colours)", logos.every((l) => l.fill === true), JSON.stringify(logos.map((l) => [l.site, l.fill])));
  check("sites: an old Twitch setup is switched on and ready", await S_(() => S.settings.plugins.stream.dests.twitch.on === true) && /Signed in as NovaKay/.test(await page.textContent('.st-site[data-site="twitch"]')));
  check("sites: Kick sign-in waits for Glint's Kick app (key and channel only)", !(await page.$('[data-pact="kk-on"]')));
  await S_(() => { const d = S.settings.plugins.stream.dests; Object.assign(d.kick, { on: true, key: "sk_us-west-2_kick", channel: "https://kick.com/NovaKay" }); Object.assign(d.tiktok, { on: true, url: "rtmp://push-rtmp-l11-va01.tiktokcdn.com/game/", key: "stream-123?expire=1" }); plugBeforeSave(); render(); });
  check("sites: a pasted Kick link becomes the channel name", (await S_(() => S.settings.plugins.stream.dests.kick.channel)) === "NovaKay");
  check("sites: going live on three says what upload it needs", /3 sites at once/.test(await page.textContent(".st-sites-sum")));
  await stClose(page);
  check("sites: Start Streaming names the sites", /Twitch, Kick, TikTok/.test(await page.getAttribute('.st-obs-ctl [data-pact="go"]', "title")));
  check("tiktok: a Widescreen / Vertical switch shows over the scene", await page.isVisible('.st-obs-bar [data-pact="layout-tall"]'));
  await page.click('.st-obs-bar [data-pact="layout-tall"]');
  await page.waitForSelector(".st-stage.tall");
  const box = await page.locator(".st-stage.tall").boundingBox();
  check("tiktok: the vertical preview is tall", box.height > box.width * 1.5, `${Math.round(box.width)}x${Math.round(box.height)}`);
  await stAdd(page, "txt-add");
  const tx = await S_(() => __stSrc().find((x) => x.type === "text"));
  const tb = await page.locator(`.st-stage.tall .st-src[data-src="${tx.id}"]`).boundingBox();
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2); await page.mouse.down(); await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2 + 60, { steps: 4 }); await page.mouse.up();
  const moved = await S_((id) => __stSrc().find((x) => x.id === id), tx.id);
  check("tiktok: a drag on the vertical layout moves only its tall place", !!moved.v && moved.v.y > (tx.v ? tx.v.y : 0) && Math.abs(moved.y - tx.y) < 1e-9, JSON.stringify({ y: moved.y, v: moved.v }));
  const at = await page.locator(`.st-stage.tall .st-src[data-src="${tx.id}"]`).boundingBox(), mx = at.x + at.width / 2, my = at.y + at.height / 2;
  await page.mouse.move(mx, my); await page.mouse.down(); await page.mouse.move(mx, my - 20, { steps: 3 });
  await S_(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 5, clientY: 5, buttons: 0 })));
  const left = await S_((id) => __stSrc().find((x) => x.id === id).v.y, tx.id);
  await page.mouse.move(mx, my + 80, { steps: 3 });
  check("drag: a release Glint did not hear about ends the drag", left < moved.v.y && (await S_((id) => __stSrc().find((x) => x.id === id).v.y, tx.id)) === left, `${moved.v.y} ${left}`);
  await page.mouse.up();
  await page.click('.st-obs-bar [data-pact="layout-wide"]');
  await stAdd(page, "chatbox-add");
  await stAdd(page, "alertbox-add");
  await stClose(page);
  await page.click('.st-obs-tools [data-pact="rp-add"]');
  check("overlay: a chat box and an alert box are added, once each", (await S_(() => __stSrc().filter((x) => x.type === "chat" || x.type === "alert").length)) === 2 && !(await page.$('.st-add-list [data-pact="chatbox-add"]')) && !!(await page.$('.st-add-list [data-pact="txt-add"]')));
  await stClose(page);
  await S_(() => { const s = S.settings.plugins.stream; s.commands = [{ cmd: "discord", reply: "Join us, {user}: discord.gg/glint" }]; s.rewards = [{ title: "Clip that", act: "clip" }]; plugBeforeSave(); render(); });
  await stSettings(page, "inter");
  check("interactions: Settings, Interactions shows commands and rewards", /discord/.test(await page.inputValue('.st-set-pane .st-irow input[data-set$="commands.0.cmd"]').catch(() => "")) && /Chat commands/.test(await page.textContent(".st-set-pane")));
  await stClose(page);
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  const out = (id) => ((spec && spec.outs) || []).find((o) => o.id === id);
  check("multi: one sender per site", !!spec && spec.outs.map((o) => o.id).join() === "twitch,kick,tiktok", JSON.stringify(spec && spec.outs.map((o) => o.id)));
  check("multi: no sender besides them, and a plain picture in reserve", !!spec && !spec.send && spec.idle === false && spec.stand_in.join(" ").includes("-streamid 0:256 -streamid 1:257") && spec.stand_in.includes("libx264") && !spec.stand_in.join(" ").includes("{source}"));
  check("multi: each site gets its own address and key", out("twitch").args.join(" ").includes("rtmps://ingest.global-contribute.live-video.net/app/live_999") && out("kick").args.join(" ").includes("rtmps://fa723fc1b171.global-contribute.live-video.net/app/sk_us-west-2_kick") && out("tiktok").args.join(" ").includes("rtmp://push-rtmp-l11-va01.tiktokcdn.com/game/stream-123?expire=1"));
  check("tiktok: the feed makes a second, tall picture", spec.feed.join(" ").includes("[vv]") && spec.feed.join(" ").includes("-b:v:1"));
  check("tiktok: its sender takes the tall picture, the others the wide one", out("tiktok").args.includes("1:i:257") && out("twitch").args.includes("1:i:256") && out("kick").args.includes("1:i:256") && spec.feed.join(" ").includes("-streamid 1:257"));
  const rates = (args) => [0, 1].map((i) => ["b", "maxrate", "bufsize"].map((o) => (args[args.indexOf(`-${o}:v:${i}`) + 1])).join());
  check("tiktok: each picture has a bitrate Glint can lower by itself, and a buffer of one second", [spec.feed, spec.stand_in].every((a) => rates(a).every((r, i) => { const k = `{kbps@${256 + i}:${out(i ? "tiktok" : "twitch").kbps}}k`; return r === [k, k, k].join(); })), JSON.stringify([rates(spec.feed), rates(spec.stand_in)]));
  check("overlay: chat text is read from a file Glint keeps, the alert from a picture it keeps", spec.feed.join(" ").includes("{textdir}/chat.txt") && spec.feed.join(" ").includes("{textpath}/alert.png") && spec.feed.includes("-stream_loop") && "chat" in (spec.texts || {}) && /^data:image\/png;base64,/.test((spec.images || {}).alert || ""));
  const font = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find((f) => fs.existsSync(f));
  if (font) {
    const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "glint-texts-"));
    fs.writeFileSync(path.join(dir, "chat.txt"), "Viewer1: hello\nMia: gg");
    fs.writeFileSync(path.join(dir, "alert.txt"), "Rexx followed");
    fs.writeFileSync(path.join(dir, "alert.png"), Buffer.from(spec.images.alert.split(",")[1], "base64"));
    const args = spec.feed.map((a) => a.replace(/C\\\\:\/Windows\/Fonts\/[\w.]+/g, font).replace(/\{textpath\}/g, dir).replace(/\{textdir\}/g, dir).replace("{source}", "testsrc2=s=1920x1080:r=60,format=bgra").replace(/\{t0\}/g, String(Date.now() * 1000)).replace(/\{kbps@\d+:(\d+)\}/g, "$1"));
    const at = args.findIndex((a, i) => a === "-f" && args[i + 1] === "mpegts");
    const outFile = path.join(dir, "two.mkv");
    const run = require("child_process").spawnSync("ffmpeg", ["-y", ...args.slice(0, at), "-frames:v", "30", "-f", "matroska", outFile], { encoding: "utf8", timeout: 60000 });
    check("multi: ffmpeg runs the scene with both pictures and the text boxes", run.status === 0, (run.stderr || "").split("\n").filter(Boolean).slice(-2).join(" | "));
    if (run.status === 0) {
      const probe = require("child_process").spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", outFile], { encoding: "utf8" });
      const sizes = probe.stdout.trim().split("\n");
      check("tiktok: the second picture is 9:16", sizes.length === 2 && sizes[0] === "1920,1080" && sizes[1] === "1080,1920", sizes.join(" / "));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await page.waitForFunction(() => document.querySelectorAll(".st-live-sites .st-live-site.live").length === 3, null, { timeout: 5000 }).catch(() => {});
  check("multi: the Stream page shows each site live", (await page.$$(".st-live-sites .st-live-site.live")).length === 3);
  await page.waitForFunction(() => window.__mockKickSockets.length === 1 && window.__mockKickSockets[0].subs.includes("chatrooms.5150.v2"), null, { timeout: 5000 }).catch(() => {});
  check("kick: its chat is read from the channel's chat room", await S_(() => window.__mockKickSockets.length === 1 && window.__mockKickSockets[0].subs.includes("chatrooms.5150.v2")));
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  await page.waitForFunction(() => (window.__mockTwitch.subs || []).includes("channel.follow"), null, { timeout: 5000 }).catch(() => {});
  check("alerts: Twitch is asked for follows, subs, gifts, bits, raids and rewards", await S_(() => ["channel.follow", "channel.subscribe", "channel.subscription.gift", "channel.cheer", "channel.raid", "channel.channel_points_custom_reward_redemption.add"].every((x) => (window.__mockTwitch.subs || []).includes(x))));
  check("multi: the studio bar shows a chip per site", (await page.$$(".st-studio .st-site-chip")).length === 3);
  await S_(() => window.__mockKick({ id: "k1", content: "hi from kick [emote:37226:KEKW]", sender: { id: 77, username: "KickFan", slug: "kickfan", identity: { color: "#53FC18", badges: [] } } }));
  await S_(() => window.__mockChat({ message_id: "t1", chatter_user_id: "42", chatter_user_login: "viewer1", chatter_user_name: "Viewer1", badges: [], message: { text: "hello", fragments: [{ type: "text", text: "hello" }] } }));
  await page.waitForFunction(() => document.querySelectorAll(".st-msg-row").length >= 2, null, { timeout: 3000 }).catch(() => {});
  check("kick: its messages show beside Twitch's, each marked with its site", (await page.$$('.st-msg-row .st-msite')).length >= 2 && /KickFan/.test(await page.textContent(".st-chat-list")) && !!(await page.$('.st-chat-list img.st-emote[alt="KEKW"]')));
  await page.waitForFunction(() => /KickFan: hi from kick/.test((window.__mockTexts || {}).chat || ""), null, { timeout: 3000 }).catch(() => {});
  check("overlay: chat goes to the stream's chat box", await S_(() => /Viewer1: hello/.test(window.__mockTexts.chat) && /KickFan: hi from kick/.test(window.__mockTexts.chat)), JSON.stringify(await S_(() => window.__mockTexts.chat)));
  await S_(() => { S.settings.plugins.stream.alerts.follow.secs = 2; window.__mockChat({ user_name: "Rexx", user_login: "rexx" }, "channel.follow"); });
  await page.waitForFunction(() => /Rexx followed/.test((window.__mockTexts || {}).alert || ""), null, { timeout: 3000 }).catch(() => {});
  check("alerts: a follow shows on the stream", await S_(() => /Rexx followed/.test(window.__mockTexts.alert)));
  await page.waitForFunction(() => (window.__mockTexts || {}).alert === "", null, { timeout: 5000 }).catch(() => {});
  check("alerts: and goes after its seconds", await S_(() => window.__mockTexts.alert === ""));
  await S_(() => window.__mockChat({ message_id: "t2", chatter_user_id: "43", chatter_user_login: "mia", chatter_user_name: "Mia", badges: [], message: { text: "!discord", fragments: [{ type: "text", text: "!discord" }] } }));
  await page.waitForFunction(() => /Join us, Mia/.test(document.querySelector(".st-chat-list")?.textContent || ""), null, { timeout: 3000 }).catch(() => {});
  check("commands: !discord answers with its reply", /Join us, Mia: discord\.gg\/glint/.test(await page.textContent(".st-chat-list")));
  await S_(() => window.__mockChat({ message_id: "t3", chatter_user_id: "44", chatter_user_login: "rando", chatter_user_name: "Rando", badges: [], message: { text: "!clip", fragments: [{ type: "text", text: "!clip" }] } }));
  await sleep(300);
  check("!clip: a viewer cannot save a clip", !(await S_(() => (window.__mockClipNow || []).length)));
  await S_(() => window.__mockChat({ message_id: "t4", chatter_user_id: "45", chatter_user_login: "modguy", chatter_user_name: "ModGuy", badges: [{ set_id: "moderator" }], message: { text: "!clip", fragments: [{ type: "text", text: "!clip" }] } }));
  await page.waitForFunction(() => (window.__mockClipNow || []).length === 1, null, { timeout: 3000 }).catch(() => {});
  check("!clip: a moderator saves a clip", (await S_(() => (window.__mockClipNow || []).length)) === 1);
  await S_(() => window.__mockChat({ user_name: "Mia", user_login: "mia", reward: { title: "Clip That" } }, "channel.channel_points_custom_reward_redemption.add"));
  await page.waitForFunction(() => (window.__mockClipNow || []).length === 2, null, { timeout: 3000 }).catch(() => {});
  check("rewards: a reward set to clip saves a clip", (await S_(() => (window.__mockClipNow || []).length)) === 2);
  if (process.env.SHOTS) {
    for (const [i, [n, txt]] of [["Mia_plays", "that flick was insane"], ["nightowl", "W stream"]].entries()) await S_(([i, n, txt]) => window.__mockChat({ message_id: "s" + i, chatter_user_id: "6" + i, chatter_user_login: n.toLowerCase(), chatter_user_name: n, color: ["#FF7F50", "#2E8B57"][i], badges: [], message: { text: txt, fragments: [{ type: "text", text: txt }] } }), [i, n, txt]);
    await S_(() => window.__mockKick({ id: "k2", content: "kick chat says hi", sender: { id: 78, username: "GreenGuy", slug: "greenguy", identity: { color: "#53FC18", badges: [] } } }));
    await sleep(700);
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.SHOTS, "studio-multi.png") });
    await page.click('.st-studio [data-pact="layout-tall"]').catch(() => {});
    await sleep(400);
    await page.screenshot({ path: path.join(process.env.SHOTS, "studio-vertical.png") });
    await page.click('.st-studio [data-pact="layout-wide"]').catch(() => {});
  }
  await page.click('[data-pact="studio-close"]');
  await S_(() => { S.settings.plugins.stream.dests.kick.on = false; plugBeforeSave(); });
  await page.waitForFunction(() => { const u = (window.__mockLiveUpdates || []).slice(-1)[0]; return u && Array.isArray(u.outs) && u.outs.length === 2; }, null, { timeout: 3000 }).catch(() => {});
  check("multi: a site switched off while live leaves, the rest stay", await S_(() => { const u = (window.__mockLiveUpdates || []).slice(-1)[0]; return u.outs.map((o) => o.id).join() === "twitch,tiktok"; }));
  if (process.env.SHOTS) { await sleep(800); await page.screenshot({ path: path.join(process.env.SHOTS, "stream-sites.png"), fullPage: true }); }
  await page.click('.st-obs-ctl [data-pact="stop"]');
  await S_(() => { const d = S.settings.plugins.stream.dests; for (const id of Object.keys(d)) d[id].on = false; Object.assign(d.custom, { on: true, url: "rtmp://bad.example/live", key: "bad" }); plugBeforeSave(); render(); });
  await sleep(300);
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => !!document.querySelector(".st-live-site.bad"), null, { timeout: 5000 }).catch(() => {});
  const bad = await S_(() => { const el = document.querySelector(".st-live-site.bad"); return el ? `${el.textContent} | ${el.title}` : ""; });
  check("multi: a site that fails says so (and why, on hover)", /Offline/.test(bad) && /Input\/output/.test(bad), bad);
  check("multi: the sites sit in the status bar, as in OBS", await S_(() => !!document.querySelector(".st-obs-status .st-live-sites")));
  await page.click('.st-obs-ctl [data-pact="stop"]').catch(() => {});
  check("multi: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

/** What the page shows and does when a connection breaks. */
async function lineTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (f, a) => page.evaluate(f, a);
  const updates = () => S_(() => (window.__mockLiveUpdates || []).length);
  const chip = (id) => S_((id) => { const el = document.querySelector(`.st-live-site [data-word="${id}"]`); return el ? el.textContent : ""; }, id);
  await S_(() => {
    window.__mockYouTube = { polls: 0, key: "yt-key", up: true, refreshOk: true, title: "x", viewers: 1, live: true, calls: [], insertFails: true };
    window.__mockTimes = { "euw30.contribute.live-video.net": 18, "ingest.global-contribute.live-video.net": 95 };
    __stSet({ source_picked: true, encoder: "x264", yt_title: "Mine", retry_secs: 600, dests: { twitch: { on: true, key: "live_1" }, kick: { on: true, key: "sk_1" }, youtube: { on: true, key: "" } },
      youtube: { access: "a", refresh: "r", until: Date.now() + 3600000, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() } });
    window.__mockTimesHeld = new Promise((done) => { window.__mockTimesCome = done; });
    plugBeforeSave(); goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-obs");
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_server_times")).catch(() => {});
  await stSettings(page, "stream");
  await page.click('.st-site[data-site="twitch"] [data-pact="site-fold"]');
  const finder = () => page.$eval('[data-pact="tw-server"]', (b) => [b.textContent, b.disabled].join());
  const testing = await finder();
  await S_(() => window.__mockTimesCome());
  await sleep(300);
  check("line: the button for the fastest server can be pressed again after a look by itself", testing === "Testing…,true" && (await finder()) === "Find the fastest,false", `${testing} ${await finder()}`);
  await page.click('.st-site[data-site="twitch"] [data-pact="site-fold"]');
  await stClose(page);
  const note = await page.textContent(".st-protect").catch(() => "");
  check("line: before going live it asks to check Disconnect Protection, for Twitch and Kick", /Disconnect Protection/.test(note) && /Twitch, Kick/.test(note), note);
  await page.click('.st-protect [data-pact="protect"][data-site="twitch"]');
  check("line: its button opens Twitch's own settings", await S_(() => window.__mockCalls.some(([c, a]) => c === "plugin_open" && a.url === "https://link.twitch.tv/myStreamSettings")));
  await page.click('.st-protect [data-pact="protect-on"][data-site="twitch"]');
  check("line: once it is on it is not asked again", !/Twitch/.test(await page.textContent(".st-protect")) && (await S_(() => S.settings.plugins.stream.protect_twitch)) === true);

  await page.waitForFunction(() => !!S.settings.plugins.stream.tw_server).catch(() => {});
  check("line: the nearest Twitch server is found before going live, and kept", (await S_(() => S.settings.plugins.stream.tw_server.name)) === "Europe (Paris)" && (await S_(() => window.__mockIngests)) === 1);
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("line: YouTube that does not set up its stream does not hold up the others", !!spec && spec.outs.map((o) => o.id).join() === "twitch,kick", JSON.stringify(spec && spec.outs.map((o) => o.id)));
  const tw = spec.outs[0];
  check("line: the server and the key go apart, with the picture's size", tw.server === "rtmps://euw30.contribute.live-video.net/app" && tw.backup === "rtmps://ingest.global-contribute.live-video.net/app" && tw.key === "live_1" && tw.pid === 256 && tw.width === 1920 && tw.kbps === 6000, JSON.stringify({ ...tw, args: 0 }));
  check("line: the settings for a broken connection go along", spec.retry_secs === 600 && spec.fixed_rate === false && spec.drop_sounds === true && spec.feed.includes("{kbps@256:6000}k"));
  await page.waitForFunction(() => document.querySelectorAll(".st-live-site.live").length === 2, null, { timeout: 5000 }).catch(() => {});

  await S_(() => window.__mockOut("kick", { state: "reconnecting", code: "stalled", lost_at: Date.now(), next_at: Date.now() + 5000, drops: 1 }));
  await sleep(300);
  const first = await chip("kick");
  await sleep(2100);
  const later = await chip("kick"), secs = (x) => +(/in (\d) s/.exec(x) || [])[1];
  check("line: a broken connection counts down to its next try", secs(first) === 5 && [3, 4].includes(secs(later)), `${first} | ${later}`);
  check("line: the other site still shows as live", (await page.$$(".st-live-site.live")).length === 1);
  await S_(() => window.__mockOut("kick", { next_at: 0, lost_at: Date.now() - 61000 }));
  await sleep(300);
  check("line: past the time Kick holds a stream it says so", /Kick may see a new stream/.test(await page.textContent(".st-obs-status")));

  let n = await updates();
  await S_(() => { const s = S.settings.plugins.stream; s.dests.twitch.key = ""; s.dests.kick.key = ""; s.twitch = { expired: true }; s.tw_title = "typed"; plugBeforeSave(); });
  await sleep(400);
  const kept = await S_((n) => (window.__mockLiveUpdates || []).slice(n).map((u) => u.outs), n);
  check("line: a site without a key any more stays on the air", kept.length > 0 && kept.every((o) => o.map((x) => x.id).join() === "twitch,kick") && !(await S_(() => window.__mockCalls.some(([c]) => c === "plugin_proc_stop"))), JSON.stringify(kept));
  await S_(() => { const s = S.settings.plugins.stream; s.dests.twitch.key = "live_1"; s.dests.kick.key = "sk_1"; plugBeforeSave(); });
  await sleep(300);
  n = await updates();
  await S_(() => { __stSet({ bitrate: 9000, height: 720 }); S.settings.plugins.stream.tw_title = "other"; plugBeforeSave(); });
  await sleep(400);
  const u = await S_((n) => (window.__mockLiveUpdates || []).slice(n).pop(), n);
  check("line: what is live is told again without its key", !!u && u.outs.every((o) => o.keep === true && !o.key && !o.args), JSON.stringify(u && u.outs));
  check("line: size and bitrate stay as they began", !!u && u.source.width === 1920 && u.feed.includes("{kbps@256:6000}k") && !u.feed.includes("{kbps@256:9000}k"));

  await S_(() => window.__mockOut("kick", { state: "failed", code: "refused", note: "no such key", next_at: 0 }));
  await sleep(300);
  check("line: a refused one is offline and says why", (await chip("kick")) === "Offline" && /Kick refused the stream/.test(await page.textContent(".st-obs-status")));
  await page.click('.st-live-site [data-pact="site-again"][data-site="kick"]');
  await page.waitForFunction(() => document.querySelectorAll(".st-live-site.live").length === 2, null, { timeout: 5000 }).catch(() => {});
  check("line: Try again starts it anew", (await page.$$(".st-live-site.live")).length === 2 && (await S_(() => (window.__mockLiveUpdates || []).slice(-1)[0].outs.find((o) => o.id === "kick").again)) === 1);
  await S_(() => window.__mockLive({ percent: 55 }));
  await sleep(300);
  check("line: a lowered bitrate is told", /bitrate is at 55%/.test(await page.textContent(".st-obs-status")));

  await S_(() => { window.__mockYouTube.insertFails = false; const d = S.settings.plugins.stream.dests; d.youtube.on = false; plugBeforeSave(); d.youtube.on = true; plugBeforeSave(); });
  await page.waitForFunction(() => (window.__mockYouTube.inserts || []).length === 2, null, { timeout: 5000 }).catch(() => {});
  check("line: YouTube joins when it is switched on again, and does not end by itself", await S_(() => { const all = window.__mockYouTube.inserts || []; return all.length === 2 && all[1].contentDetails.enableAutoStop === false && !!S.settings.plugins.stream.yt_open; }), JSON.stringify(await S_(() => [(window.__mockYouTube.inserts || []).map((x) => x.contentDetails), S.settings.plugins.stream.yt_open, S.settings.plugins.stream.dests.youtube.on, (window.__mockLiveUpdates || []).slice(-3).map((u) => (u.outs || []).map((o) => o.id))])));
  await page.click('.st-obs-ctl [data-pact="stop"]');
  await page.waitForFunction(() => (window.__mockYouTube.moves || []).length > 0, null, { timeout: 5000 }).catch(() => {});
  await sleep(200);
  check("line: End stream ends the YouTube stream", await S_(() => { const m = window.__mockYouTube.moves || []; return m.length === 1 && m[0].to === "complete" && !S.settings.plugins.stream.yt_open; }), JSON.stringify(await S_(() => [window.__mockYouTube.moves, S.settings.plugins.stream.yt_open])));
  await S_(() => { window.__mockYouTube.inserts = []; });
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => document.querySelectorAll(".st-live-site.live").length === 3, null, { timeout: 5000 }).catch(() => {});
  await sleep(300);
  check("line: going live makes one YouTube broadcast, not two", (await S_(() => window.__mockYouTube.inserts.length)) === 1);
  await page.click('.st-obs-ctl [data-pact="stop"]');
  await stSettings(page, "stream");
  check("line: the settings are there", /Keep reconnecting for/.test(await page.textContent(".st-set-pane")) && /Adapt the bitrate/.test(await page.textContent(".st-set-pane")) && /Connection sounds/.test(await page.textContent(".st-set-pane")));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "line-settings.png") });
  await stClose(page);

  const windows = () => S_(() => Object.keys(window.__mockWeb || {}).length);
  await S_(() => {
    window.__mockYouTube.insertFails = true;
    const d = S.settings.plugins.stream.dests; d.twitch.on = d.kick.on = false; d.youtube.on = true;
    GlintStudio.liveScene().sources.push({ id: "web-1", type: "web", url: "https://example.com/box", x: 0, y: 0, w: 0.2, h: 0.2 });
    plugBeforeSave(); PLUG.defs.get("recording").ctx.save(); render();
  });
  const opens = () => S_(() => window.__mockCalls.filter(([c]) => c === "web_source_open").length), had = await opens();
  await page.click('.st-obs-ctl [data-pact="go"]');
  await sleep(1000);
  check("line: a stream that does not come about leaves no browser window open", (await opens()) > had && (await windows()) === 0 && !(await S_(() => GlintStudio.status().running)), `${had} ${await opens()} ${await windows()}`);
  check("line: no errors on the page", !errors.length, errors.join(" | "));
  await page.context().close();
}

/** Going on with a stream after a crash or a restart. */
async function comebackTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  page.setDefaultTimeout(6000);
  const S_ = (f, a) => page.evaluate(f, a);
  const starts = () => S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").map(([, a]) => a.spec));
  const cutOff = async (left, yt = {}, change = {}) => {
    await S_((left) => localStorage.setItem("glint.mockLeft", JSON.stringify(left)), { began: Date.now() - 3600000, seen: Date.now() - left.ago, closed: false, by_itself: false, session: { sites: ["twitch", "youtube"], scene: "", yt: "bc1" }, ...left });
    await page.addInitScript((yt) => { const later = window.__later ||= window.setTimeout; window.setTimeout = (f, ms, ...a) => later(f, yt.hurry && ms === 600000 ? 700 : ms, ...a); window.__mockActs = yt.acts || []; window.__mockYouTube = { polls: 0, key: "yt-key", up: true, refreshOk: true, title: "Mine", viewers: 1, live: true, calls: [], ...yt }; }, yt);
    await S_((change) => {
      __stSet({ source_picked: true, encoder: "x264", yt_title: "Mine", yt_open: "bc1", yt_ends: [], dests: { twitch: { on: true, key: "live_1" }, youtube: { on: true, key: "" } }, youtube: { access: "a", refresh: "r", until: Date.now() + 3600000, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() }, ...change });
      S.settings.plugins.recording.on_air = { size: { w: 1280, h: 720, scaled: true }, fps: 30, enc: "x264", kbps: 4000, pause: false, run: 1 };
      localStorage.setItem("mock.settings", JSON.stringify({ plugins: S.settings.plugins }));
    }, change);
    await page.reload();
    await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && PLUG.defs.has("stream"));
    await sleep(300);
    const shown = await S_(() => S.page);
    await S_(() => goPage("p:stream:stream"));
    await page.waitForSelector(".st-obs");
    await sleep(500);
    return shown;
  };
  const moves = () => S_(() => (window.__mockYouTube.moves || []).map((m) => `${m.id} ${m.to}`).join());
  const open_ = () => S_(() => S.settings.plugins.stream.yt_open);
  const kept = () => S_(() => (window.__mockCalls.filter(([c, a]) => c === "plugin_keep_open" && a.plugin === "stream").pop() || [0, { on: false }])[1].on);
  const restart = async (answer) => {
    await page.click('.st-obs-ctl [data-pact="air-restart"]');
    await page.waitForSelector("#confirm:not([hidden])");
    await page.click(`#confirm [data-c="${answer}"]`);
  };
  const note = () => page.textContent(".st-obs-status").catch(() => "");

  const shown = await cutOff({ ago: 100000 });
  check("comeback: the question is what Glint opens with, and the page stays for it", shown === "p:stream:stream" && (await kept()), shown);
  const said = await note();
  check("comeback: after a restart it asks, and says that Twitch starts anew", /Twitch, YouTube was cut off/.test(said) && /A new stream starts on Twitch\./.test(said) && !(await starts()).length, said);
  await page.click('[data-pact="left-back"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = (await starts())[0];
  check("comeback: one click goes live on the same sites", !!spec && spec.outs.map((o) => o.id).join() === "twitch,youtube", JSON.stringify(spec && spec.outs.map((o) => o.id)));
  check("comeback: with the size and bitrate it had", !!spec && spec.source.width === 1280 && spec.source.fps === 30 && spec.feed.includes("{kbps@256:4000}k"));
  check("comeback: YouTube goes on with the same broadcast", await S_(() => !(window.__mockYouTube.inserts || []).length && !(window.__mockYouTube.moves || []).length && S.settings.plugins.stream.yt_open === "bc1"), JSON.stringify(await S_(() => [window.__mockYouTube.inserts, window.__mockYouTube.moves, S.settings.plugins.stream.yt_open, S.settings.plugins.stream.youtube])));
  check("comeback: what is kept of a stream has no key in it", !!spec && spec.session.sites.join() === "twitch,youtube" && spec.session.yt === "bc1" && !/live_1|yt-key/.test(JSON.stringify(spec.session)), JSON.stringify(spec && spec.session));
  await S_(() => { window.__before = true; });
  await restart("yes");
  await sleep(300);
  check("comeback: Restart and resume restarts Glint, and does not end the stream", await S_(() => window.__mockCalls.some(([c, a]) => c === "plugin_live_restart" && a.pc === false) && !window.__mockCalls.some(([c]) => c === "plugin_proc_stop") && !(window.__mockYouTube.moves || []).length && S.settings.plugins.stream.yt_open === "bc1" && !!localStorage.getItem("glint.mockLeft")));
  await page.waitForFunction(() => !window.__before && (window.__mockCalls || []).some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  check("comeback: and Glint goes on with it after that", (await starts()).length === 1 && !(await moves()) && (await open_()) === "bc1", JSON.stringify([(await starts()).length, await moves(), await open_()]));
  await cutOff({ ago: 5000, by_itself: true });
  await restart("no");
  await sleep(1200);
  check("comeback: until the PC restarts the broadcast stays open, and the player can go on or end it", (await starts()).length === 1 && !(await moves()) && (await open_()) === "bc1" && /cut off/.test(await note()), JSON.stringify([(await starts()).length, await moves(), await open_(), await note()]));
  await page.click('[data-pact="left-end"]').catch(() => {});
  await sleep(300);
  check("comeback: ended there, YouTube ends too, and the page need not stay", (await moves()) === "bc1 complete" && !(await kept()));
  for (const [what, answer, runs] of [["the PC", "no", 2], ["Glint", "yes", 1]]) {
    await cutOff({ ago: 5000, by_itself: true });
    await S_(() => { window.__mockRestartFails = true; });
    await restart(answer);
    await sleep(1500);
    check(`comeback: when ${what} cannot be restarted the stream goes on`, (await starts()).length === runs && !(await moves()) && (await open_()) === "bc1" && (await page.$$('.st-obs-ctl [data-pact="stop"]')).length === 1, JSON.stringify([(await starts()).length, await moves(), await open_()]));
  }

  await cutOff({ ago: 5000 });
  await S_(() => { document.querySelector('[data-pact="left-back"]').click(); document.querySelector('.st-obs-ctl [data-pact="go"]').click(); });
  await sleep(1000);
  check("comeback: Start Streaming during it makes no second broadcast", (await starts()).length === 1 && (await open_()) === "bc1" && !(await moves()) && (await S_(() => (window.__mockYouTube.inserts || []).length)) === 0, JSON.stringify([(await starts()).length, await open_(), await moves(), await S_(() => (window.__mockYouTube.inserts || []).length)]));
  await cutOff({ ago: 5000, by_itself: true }, { acts: [{ plugin: "stream", action: "toggle" }] });
  await sleep(500);
  check("comeback: a keybind that opens Glint and goes live leaves no broadcast behind", (await starts()).length === 1 && (await open_()) === "dQw4w9WgXcQ" && (await moves()) === "bc1 complete", JSON.stringify([(await starts()).length, await open_(), await moves()]));
  const off = { twitch: { on: false, key: "live_1" }, youtube: { on: false, key: "" } };
  await cutOff({ ago: 5000, by_itself: true }, { hurry: true }, { dests: off });
  await sleep(600);
  check("comeback: with every site switched off nothing starts, and the broadcast ends in time", !(await starts()).length && (await moves()) === "bc1 complete" && !(await open_()), JSON.stringify([(await starts()).length, await moves(), await open_()]));
  await cutOff({ ago: 5000, by_itself: true }, {}, { youtube: { access: "a", refresh: "r", until: Date.now() + 3600000, id: "UC1", name: "Mia", key: "", stream: "", read: Date.now() } });
  check("comeback: YouTube without its key by now is ended, the rest goes on", (await starts()).map((s) => s.outs.map((o) => o.id).join()).join("|") === "twitch" && (await moves()) === "bc1 complete" && !(await open_()), JSON.stringify([(await starts()).length, await moves(), await open_()]));

  await cutOff({ ago: 5000, by_itself: true });
  check("comeback: after a crash it goes on by itself", (await starts()).length === 1 && !/cut off/.test(await note()));
  await cutOff({ ago: 5000, by_itself: true }, { over: true });
  check("comeback: by itself it makes no new broadcast for one that has ended", (await starts()).map((s) => s.outs.map((o) => o.id).join()).join("|") === "twitch" && !(await S_(() => (window.__mockYouTube.inserts || []).length)) && /YouTube has ended this stream/.test(await note()), JSON.stringify([(await starts()).length, await S_(() => window.__mockYouTube.inserts), await note()]));
  await cutOff({ ago: 5000 }, { over: true });
  await page.click('[data-pact="left-back"]');
  await sleep(500);
  check("comeback: a broadcast that YouTube has ended is replaced when the player resumes", (await starts()).length === 1 && (await S_(() => (window.__mockYouTube.inserts || []).length)) === 1, JSON.stringify(await S_(() => [window.__mockYouTube.inserts, S.settings.plugins.stream.yt_open, S.settings.plugins.stream.youtube])));
  await cutOff({ ago: 5000 }, { over: true, insertFails: 503 });
  await page.click('[data-pact="left-back"]');
  await page.click('#confirm [data-c="yes"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  await sleep(200);
  check("comeback: a stream that goes on by its stream key does not hold on to the broadcast that has ended", (await starts()).map((s) => s.outs.map((o) => o.id).join()).join("|") === "twitch,youtube" && !(await open_()), JSON.stringify([(await starts()).length, await open_()]));
  await cutOff({ ago: 5000 }, { over: true, bindDies: true });
  await page.click('[data-pact="left-back"]');
  await page.waitForFunction(() => (window.__mockYouTube.moves || []).length, null, { timeout: 4000 }).catch(() => {});
  check("comeback: a broadcast that YouTube made and then did not answer about is not left behind", (await S_(() => (window.__mockYouTube.moves || []).map((m) => m.id).sort().join())) === "bc1,dQw4w9WgXcQ" && !(await S_(() => S.settings.plugins.stream.yt_open)), JSON.stringify(await S_(() => [window.__mockYouTube.moves, S.settings.plugins.stream.yt_open])));
  await cutOff({ ago: 5000 });
  await page.click('[data-pact="left-end"]');
  await page.waitForFunction(() => (window.__mockYouTube.moves || []).length, null, { timeout: 4000 }).catch(() => {});
  check("comeback: End stream there ends the broadcast, and it is not asked again", (await S_(() => (window.__mockYouTube.moves || []).map((m) => `${m.id} ${m.to}`).join())) === "bc1 complete" && (await S_(() => localStorage.getItem("glint.mockLeft"))) === null && !(await starts()).length);
  await cutOff({ ago: 5000 }, { moveFails: 503 });
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  check("comeback: a new stream instead ends the old broadcast, and keeps at it when YouTube does not answer", await S_(() => { const s = S.settings.plugins.stream, m = window.__mockYouTube.moves || []; return m.length >= 1 && m.every((x) => x.id === "bc1") && s.yt_ends.join() === "bc1" && s.yt_open === "dQw4w9WgXcQ"; }), JSON.stringify(await S_(() => [window.__mockYouTube.moves, S.settings.plugins.stream.yt_ends, S.settings.plugins.stream.yt_open])));
  for (const [why, left] of [["Glint was quit", { ago: 5000, closed: true }], ["it is from yesterday", { ago: 20 * 3600000, by_itself: true }]]) {
    await cutOff(left);
    await page.waitForFunction(() => (window.__mockYouTube.moves || []).length, null, { timeout: 4000 }).catch(() => {});
    check(`comeback: when ${why} the broadcast ends and nothing starts`, (await S_(() => (window.__mockYouTube.moves || []).length)) === 1 && !(await starts()).length && !/cut off/.test(await note()));
  }
  check("comeback: no errors on the page", !errors.length, errors.join(" | "));
  await page.context().close();
}

/** Title, category and tags: the menus on the preview and the same fields in the settings. */
/** A test of each Streamlabs widget, against pages that listen as Streamlabs' do: a socket whose messages begin with 42. */
async function widgetPlayTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (f, a) => page.evaluate(f, a);
  const shot = (n) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `wid-${n}.png`) }) : null), flash = () => page.textContent("#flash").catch(() => "");
  let sentOut = 0;
  await page.routeWebSocket(/sockets\.streamlabs\.com/, (ws) => { ws.send("40"); ws.onMessage(() => { sentOut++; }); });
  await page.addInitScript(fs.readFileSync(path.join(__dirname, "../src-tauri/src/widgettest.js"), "utf8").replace('"tauri://localhost"', JSON.stringify(await S_(() => location.origin))));
  // As Streamlabs' own worker does it: one for all widgets of an account, and each event goes to all of them.
  const SHARED = `const ports = []; let has = []; const by = { onIOEvent(e) { if (e.for && !has.includes(e.for)) return; const m = e.message[0], name = "on" + e.type[0].toUpperCase() + e.type.slice(1); ports.forEach((p) => p.postMessage({ type: "event", for: e.for || "streamlabs", method: name, arguments: [[{ from: m.name, isTest: m.isTest, payload: m }], e.for] })); }, setConfig(c) { has = Object.keys(c.platforms); } };
    self.addEventListener("connect", (e) => { const p = e.ports[0]; ports.push(p); p.postMessage({ type: "connected", id: "x" }); p.addEventListener("message", (m) => by[m.data.method] && by[m.data.method](m.data.arguments)); p.start(); });`;
  const inWorker = `<title>Widget</title><body><script>window.got = []; const w = new SharedWorker("data:text/javascript," + ${JSON.stringify(encodeURIComponent(SHARED))}); w.port.start(); w.port.postMessage({ method: "setConfig", arguments: { platforms: { youtube_account: {} } } });
    w.port.addEventListener("message", (e) => { if (e.data.type !== "event") return; got.push(e.data); document.body.append(e.data.method); });</script></body>`;
  await page.route("https://streamlabs.com/**", (r) => {
    const u = new URL(r.request().url());
    if (u.pathname.includes("SHARED")) return void r.fulfill({ contentType: "text/html", body: inWorker });
    const sample = u.searchParams.get("simulate") === "1", dead = u.pathname.includes("DEAD"), deaf = u.pathname.includes("goal"), cut = u.pathname.includes("wheel");
    r.fulfill({ contentType: "text/html", body: `<title>${dead ? "Oops! / Streamlabs" : "Widget"}</title><style>body{margin:0;font:700 34px sans-serif;color:#fff}@keyframes in{from{transform:translateY(-60px);opacity:0}}#a{animation:in .4s}</style><body>${sample ? '<div id="sample">viewer1: sample</div>' : ""}<script>
      window.got = [];
      if (${!dead && !cut}) { const s = new WebSocket("wss://sockets.streamlabs.com/socket.io/?EIO=3&transport=websocket&token=x"); s.onmessage = (m) => { if (!m.data.startsWith("42")) return; const [name, e] = JSON.parse(m.data.slice(2)); got.push([name, e]); if (${deaf}) return; const d = document.createElement("div"); d.id = "a"; d.textContent = e.message[0].name + " " + e.type + "!"; document.body.replaceChildren(d); }; }
    </script></body>` });
  });
  await page.route("https://example.com/", (r) => r.fulfill({ contentType: "text/html", body: `<iframe src="https://streamlabs.com/alert-box/v3/ZZZ"></iframe><script>window.said = 0; addEventListener("message", (e) => { if (e.data && e.data.glintWidgetSaid) said++; }); setInterval(() => frames[0].postMessage({ glintWidgetTest: { id: "x", event: { type: "follow", message: [{ name: "Stranger" }] } } }, "*"), 100);</script>` }));
  await page.reload();
  await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && S.settings);
  await S_(() => {
    const at = (x, y) => ({ x, y, w: 0.3, h: 0.3, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true, css: "", pw: 600, ph: 300 });
    const web = (id, label, url, x, y) => ({ id, type: "web", label, url: "https://streamlabs.com/" + url, ...at(x, y) });
    __stSet({ source_picked: true, encoder: "x264", scenes: [{ id: "s", name: "Scene 1", sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true },
      web("alert", "Alert box", "alert-box/v3/AAA", 0, 0), web("one", "Shared one", "alert-box/v3/SHARED1", 0.1, 0.7), web("two", "Shared two", "widgets/event-list/v1/SHARED2", 0.4, 0.7), web("chat", "Chat box", "widgets/chat-box/v1/BBB", 0.35, 0), web("goal", "Tip goal", "widgets/donation-goal?token=CCC", 0.7, 0), web("old", "Event list", "widgets/event-list/v1/DEAD", 0, 0.5), web("wheel", "Wheel", "widgets/wheel?token=EEE", 0.35, 0.5), web("poll", "Poll", "widgets/poll/FFF", 0.7, 0.5),
      { ...web("other", "Page", "", 0.7, 0.7), url: "https://example.com/" }] }], scene_live: "s", scene_edit: "s" });
    plugBeforeSave(); goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-obs .st-stage iframe.st-webpg");
  await sleep(600);
  const frame = (id) => page.locator(`.st-stage .st-src[data-src="${id}"] iframe.st-webpg`).first().elementHandle().then((h) => h.contentFrame());
  const pick = async (id) => { await page.click(`[data-src-row="${id}"]`); if (!(await page.$(".st-obs-win"))) await page.click('.st-obs-bar [data-pact="rp-props"]'); await page.waitForSelector('.st-obs-win [data-pact="wid-test"]', { timeout: 1500 }).catch(() => {}); };
  await pick("alert");
  const words = await page.$$eval('.st-obs-win [data-pact="wid-test"]', (l) => l.map((b) => b.textContent));
  check("widget test: an alert box can be tried with each kind", words.join() === "Follow,Subscription,Tip,Bits,Raid,Super Chat", words.join());
  await shot("props");
  for (const kind of ["follow", "subscription", "donation", "bits", "raid", "superchat"]) {
    await page.click(`.st-obs-win [data-pact="wid-test"][data-kind="${kind}"]`);
    await sleep(kind === "donation" ? 700 : 120);
    if (kind === "donation") await shot("playing");
    const f = await frame("alert"), shown = await f.evaluate(() => document.querySelector("#a")?.textContent || ""), [name, e] = await f.evaluate(() => got[got.length - 1] || []);
    const m = e && e.message[0], own = { follow: m && m.created_at, subscription: m && m.months === 3 && m.sub_plan === "1000", donation: m && m.formattedAmount === "$5.00" && !e.for, bits: m && m.amount === "100", raid: m && m.raiders === 25, superchat: m && e.for === "youtube_account" }[kind];
    check(`widget test: ${kind} plays in the widget, on the preview`, name === "event" && shown === `Glint ${kind}!` && m.isTest === true && !!own, JSON.stringify([shown, e]).slice(0, 300));
  }
  check("widget test: and nothing is sent to Streamlabs", sentOut === 0, String(sentOut));
  await pick("one");
  for (const kind of ["follow", "donation"]) { await page.click(`.st-obs-win [data-pact="wid-test"][data-kind="${kind}"]`); await sleep(200); }
  const shared = await (await frame("one")).evaluate(() => got.map((d) => [d.method, d.for, d.arguments[0][0].from, d.arguments[0][0].isTest].join(" "))), other = await (await frame("two")).evaluate(() => got.length);
  check("widget test: a widget with a shared worker plays its own test", shared.join() === "onFollow youtube_account Glint true,onDonation streamlabs Glint true", shared.join());
  check("widget test: and the others on that worker stay still", other === 0, String(other));
  await (await frame("one")).evaluate(() => { setInterval(() => document.body.toggleAttribute("data-tick"), 300); });
  await page.click('.st-obs-win [data-pact="wid-test"][data-kind="raid"]');
  await sleep(4400);
  check("widget test: one of an account that is not connected is named, whatever else moves in the widget", /Shared one did not move/.test(await flash()), await flash());
  await pick("chat");
  await page.click('.st-obs-win [data-pact="wid-test"][data-kind="sample"]');
  await sleep(500);
  const has = async () => (await frame("chat")).evaluate(() => [!!document.querySelector("#sample"), location.search]);
  const sample = await has();
  check("widget test: a chat box shows its sample", sample[0], JSON.stringify(sample));
  await pick("goal");
  await page.click('.st-obs-win [data-pact="wid-test"][data-kind="donation"]');
  await sleep(4600);
  check("widget test: one that does not move is named", /Tip goal did not move/.test(await flash()), await flash());
  await pick("old"); await page.click('.st-obs-win [data-pact="wid-test"][data-kind="follow"]'); await sleep(200);
  check("widget test: a link that is no longer valid is named", /Event list: this link is no longer valid/.test(await flash()), await flash());
  await pick("wheel"); await page.click('.st-obs-win [data-pact="wid-test"][data-kind="follow"]'); await sleep(200);
  check("widget test: one without a line to Streamlabs is named", /Wheel is not connected/.test(await flash()), await flash());
  await pick("poll"); await page.click('.st-obs-win [data-pact="wid-test"]'); await sleep(150);
  check("widget test: one that cannot be tried here opens Streamlabs", (await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_open").pop()?.[1].url || "")).startsWith("https://streamlabs.com/dashboard"));
  await page.click('[data-src-row="other"]'); await sleep(600);
  const stranger = await frame("other"), inside = stranger.childFrames()[0];
  check("widget test: a page that shows a widget in itself cannot ask for a test", !!inside && (await inside.evaluate(() => got.length)) === 0 && (await stranger.evaluate(() => said)) === 0, JSON.stringify([!!inside, inside && await inside.evaluate(() => got), await stranger.evaluate(() => said)]));
  check("widget test: another web page has no test", !(await page.$('.st-obs-win [data-pact="wid-test"]')));
  await page.keyboard.press("Escape");
  await S_(() => PLUG.defs.get("recording").def.onAct("wid-open", document.createElement("button"), PLUG.defs.get("recording").ctx));
  await page.waitForSelector(".st-wid-here");
  const here = await page.$$eval(".st-wid-here .st-wid", (l) => l.map((x) => x.textContent));
  check("widget test: the Streamlabs window lists each widget of the scene with its test", here.join() === "Alert boxTest,Shared oneTest,Shared twoTest,Chat boxTest,Tip goalTest,Event listTest,WheelTest,PollTest in Streamlabs", here.join());
  await shot("window");
  const before = await (await frame("alert")).evaluate(() => got.length);
  await page.click('.st-wid-here .st-wid-h [data-pact="wid-test"]');
  await sleep(300);
  check("widget test: the window makes way for the preview", !(await page.$(".st-dlg")) && (await (await frame("alert")).evaluate(() => document.querySelector("#a").textContent)) === "Glint follow!");
  check("widget test: Test all plays them all at once", (await (await frame("alert")).evaluate(() => got.length)) === before + 1 && (await (await frame("goal")).evaluate(() => got.length)) === 2);
  // Live: the stream has a copy of its own, and nobody shows viewers a test without having said so.
  await S_(() => { const G = window.GlintStudio; G.prepare(); });
  await sleep(300);
  await S_(() => { const run = window.GlintStudio.run(); run.running = true; run.live = { idle: false }; });
  await S_(() => PLUG.defs.get("recording").def.onAct("wid-test", Object.assign(document.createElement("button"), {}), PLUG.defs.get("recording").ctx));
  const asked = await page.waitForSelector("#confirm:not([hidden])", { timeout: 2000 }).then(() => page.textContent("#confirm"), () => "");
  const ask = () => S_(() => { PLUG.defs.get("recording").def.onAct("wid-test", document.createElement("button"), PLUG.defs.get("recording").ctx); }), shownTo = async () => [(await S_(() => (window.__mockWebTests || []).length)), await (await frame("alert")).evaluate(() => got.length)].join();
  const played = await shownTo();
  await page.click('#confirm [data-c="no"]'); await sleep(200);
  const afterNo = await shownTo();
  await ask(); await page.waitForSelector("#confirm:not([hidden])"); await page.keyboard.press("Escape"); await sleep(200);
  check("widget test: Cancel and Escape play nothing", played === afterNo && (await shownTo()) === played, `${played} ${afterNo} ${await shownTo()}`);
  const none = await S_(() => (window.__mockWebTests || []).length);
  await ask(); await page.waitForSelector("#confirm:not([hidden])");
  await page.click('#confirm [data-c="yes"]').catch(() => {});
  await sleep(200);
  const live = await S_(() => (window.__mockWebTests || []).map((x) => [x.id, x.ask.event ? x.ask.event.type : x.ask.sample]));
  check("widget test: while live it asks first, and then plays in the stream's copy too", /viewers will see and hear/.test(asked) && none === 0 && live.length === 7 && live[0].join() === "alert,follow" && live[3].join() === "chat,15000", JSON.stringify([asked.slice(0, 80), none, live]));
  check("widget test: no errors", !errors.length, errors.join(" | "));
  await page.context().close();
}

/** The numbers of a source, in every window that shows them: the word beside each is not on it, and the longest number fits. */
async function numBoxTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (f, a) => page.evaluate(f, a);
  await page.setViewportSize({ width: 1280, height: 760 });
  const shot = (n) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `num-${n}.png`) }) : null);
  await S_(() => {
    const at = { x: 0.1, y: 0.1, w: 0.4, h: 0.16, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 95, visible: true };
    __stSet({ source_picked: true, encoder: "x264", scenes: [{ id: "s", name: "Scene 1", sources: [{ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, visible: true }, { id: "alert", type: "alert", font: "segoeb", color: "#ffffff", size: 0.05, ...at }, { id: "text", type: "text", text: "Your text", font: "sans", color: "#ffffff", size: 0.1, ...at }, { id: "color", type: "color", color: "#3b82f6", ...at }, { id: "image", type: "image", file: "C:/a.png", name: "a", ...at }] }], scene_live: "s", scene_edit: "s" });
    plugBeforeSave(); goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-obs");
  const wrong = () => S_(() => {
    const say = [], boxes = [...document.querySelectorAll(".st-n")].filter((b) => b.checkVisibility());
    for (const b of boxes) {
      const word = b.querySelector("span").getBoundingClientRect(), input = b.querySelector("input"), css = getComputedStyle(input), r = input.getBoundingClientRect(), box = b.getBoundingClientRect(), key = input.dataset.st;
      const from = r.left + parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth), to = r.right - parseFloat(css.paddingRight) - parseFloat(css.borderRightWidth);
      if (Math.min(word.right, to) - Math.max(word.left, from) > 0.5) say.push(`${key}: the word is on the number`);
      if (word.left < box.left || word.right > box.right || to > box.right) say.push(`${key}: sticks out of its frame`);
      const pen = document.createElement("canvas").getContext("2d"); pen.font = css.font;
      const longest = Number(input.min) < -1000 ? "-15360" : input.min < 0 ? input.min : input.max;
      if (pen.measureText(longest).width > to - from) say.push(`${key}: ${longest} needs ${pen.measureText(longest).width.toFixed(0)} of ${(to - from).toFixed(0)}`);
    }
    return `${boxes.length} | ${say.join(", ")}`;
  });
  for (const lang of ["en", "ko", "el"]) for (const id of ["alert", "text", "color", "image"]) {
    await S_(([l, id]) => { glintLang = l; const c = PLUG.defs.get("recording").ctx; c.render(); }, [lang, id]);
    await page.click(`[data-src-row="${id}"]`);
    if (!(await page.$(".st-obs-win"))) await page.click('.st-obs-bar [data-pact="rp-props"]');
    await sleep(60);
    const window_ = await wrong();
    check(`numbers: ${id} in ${lang}, in the window over the preview`, /^[1-9]\d* \| $/.test(window_), window_);
    if (lang === "en") await shot(`window-${id}`);
  }
  await S_(() => { glintLang = "en"; render(); });
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.click('.st-studio [data-src-row="image"]');
  await page.waitForSelector(".st-studio .st-props .st-n");
  await sleep(100);
  const studio = await wrong();
  check("numbers: in Studio Mode", /^[1-9]\d* \| $/.test(studio), studio);
  await shot("studio");
  const X = '.st-studio .st-n > input[data-st="x"]';
  await page.fill(X, "300"); await page.press(X, "Enter"); await sleep(100);
  check("numbers: a typed one is taken", await S_(() => { const s = S.settings.plugins.recording; return Math.abs(s.scenes[0].sources.find((v) => v.id === "image").x * 1920 - 300) < 1; }), await page.inputValue(X));
  // Narrow, and with the longest words: nothing is squeezed away or sticks out, and a change leaves the list where it was.
  await page.setViewportSize({ width: 1230, height: 640 });
  await S_(() => { glintLang = "el"; const s = S.settings.plugins.recording.scenes[0].sources; s.push({ ...s[4], id: "video", type: "video", file: "C:/a.mp4", name: "a", sound: true, loop: true, vol: 100, aw: 1280, ah: 720, duration: 5 }); s[4].vf = { lut: "C:/film.cube", lut_name: "A look with a long name.cube", lut_mix: 100 }; render(); });
  for (const id of ["alert", "text", "color", "image", "video"]) {
    await page.click(`.st-studio [data-src-row="${id}"]`); await sleep(80);
    const bad = await S_(() => { const pane = document.querySelector(".st-studio .st-props"), r = pane.getBoundingClientRect(), say = []; for (const e of pane.querySelectorAll(".st-n, .st-n input, .st-tx, .dd-btn, .btn, .st-color")) { if (!e.checkVisibility()) continue; const b = e.getBoundingClientRect(), least = e.matches(".st-n") ? 80 : e.matches(".st-n input") ? 38 : e.matches(".st-tx, .dd-btn") ? 60 : 12; if (b.width < least - 0.5 || b.right > r.right + 0.5) say.push(`${e.dataset.st || e.className || e.tagName} ${b.width.toFixed(0)} wide, ${(b.right - r.right).toFixed(0)} out`); } for (const row of pane.querySelectorAll(".st-p")) { const word = document.createRange(); word.selectNodeContents(row.firstElementChild); if (word.getBoundingClientRect().right > row.children[1].getBoundingClientRect().left + 0.5) say.push(`"${row.firstElementChild.textContent}" runs into what it names`); } return say.join("; ") + (pane.scrollWidth > pane.clientWidth ? " scrolls sideways" : ""); });
    check(`numbers: ${id} in a narrow Studio Mode, in Greek`, !bad, bad);
  }
  await shot("narrow");
  await page.click('.st-studio [data-src-row="image"]'); await sleep(80);
  const at = await page.$eval(".st-studio .st-props", (p) => { p.scrollTop = 90; return p.scrollTop; });
  await S_(() => PLUG.defs.get("recording").ctx.render()); await sleep(80);
  check("numbers: Studio Mode stays where it was scrolled", at > 20 && (await page.$eval(".st-studio .st-props", (p) => p.scrollTop)) === at, `${at} ${await page.$eval(".st-studio .st-props", (p) => p.scrollTop)}`);
  check("numbers: no errors", !errors.length, errors.join(" | "));
  await page.context().close();
}

/** The menu of a site on the preview: a value chosen in one of its lists is taken, and nothing in it is wider than it is. */
async function infoMenuTest(browser) {
  const errors = [], page = await open(browser, ["stream"], errors), S_ = (f, a) => page.evaluate(f, a);
  page.setDefaultTimeout(3000);
  const st = (k) => S_((k) => S.settings.plugins.stream[k], k), shot = (n) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `menu-${n}.png`) }) : null);
  await S_(() => {
    window.__mockYouTube = { polls: 0, key: "yt-key", up: true, refreshOk: true, title: "Old", viewers: 1, live: true, calls: [] };
    const cats = ["Film & Animation", "Autos & Vehicles", "Music", "Pets & Animals", "Sports", "Travel & Events", "Gaming", "People & Blogs", "Comedy", "Entertainment", "News & Politics", "Howto & Style", "Education", "Science & Technology", "Nonprofits & Activism"];
    __stSet({ source_picked: true, encoder: "x264", yt_title: "Morning ranked", yt_tags: "", yt_cat: "", yt_privacy: "public", yt_cats: { at: Date.now(), list: cats.map((n, i) => [String(i + 1), n]) }, tw_title: "Morning ranked", tw_tags: "English, FPS",
      twitch: { access: "a", refresh: "r", id: "999", login: "novakay", name: "NovaKay", key: "live_1", scope: "channel:manage:broadcast" }, kick: { access: "a", refresh: "r", until: Date.now() + 3600000, scope: "channel:write", name: "NovaKay", slug: "novakay" },
      youtube: { access: "a", refresh: "r", until: Date.now() + 3600000, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() },
      dests: { twitch: { on: true, key: "" }, youtube: { on: true, key: "" }, kick: { on: true, key: "sk_1" }, tiktok: { on: true, key: "", url: "" } } });
    plugBeforeSave(); goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-pv-top");
  const MENU = ".st-pv-menu", list = (key) => `${MENU} select[data-set$="${key}"] + .dd-btn`;
  const choose = async (key, words) => {
    await page.click(list(key));
    await page.waitForSelector(".dd-list .dd-opt");
    await page.locator(".dd-list .dd-opt", { hasText: words }).first().scrollIntoViewIfNeeded();
    const at = await page.locator(".dd-list .dd-opt", { hasText: words }).first().boundingBox();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2); await page.mouse.down(); await sleep(60); await page.mouse.up();
    await sleep(150);
  };
  await page.click('.st-pv-chip[data-site="youtube"]');
  await page.waitForSelector(MENU);
  await shot("youtube");
  for (const [key, words, value] of [["yt_privacy", "Unlisted", "unlisted"], ["yt_cat", "Nonprofits & Activism", "15"], ["yt_privacy", "Private", "private"]]) {
    await choose(key, words);
    const kept = await st(key), open_ = !!(await page.$(MENU)), shown = open_ ? await page.$eval(`${list(key)} .on`, (e) => e.textContent) : "";
    check(`menu: ${words} is taken, and the menu stays`, kept === value && open_ && shown === words && !(await page.$(".dd-list")), JSON.stringify([kept, open_, shown]));
    if (!open_) await page.click('.st-pv-chip[data-site="youtube"]');
  }
  await page.click(list("yt_privacy"));
  await page.waitForSelector(".dd-list");
  await shot("list");
  await page.keyboard.press("Escape");
  await sleep(100);
  check("menu: Escape closes the list first, not the menu", !(await page.$(".dd-list")) && !!(await page.$(MENU)));
  const wide = () => page.$eval(MENU, (m) => { const r = m.getBoundingClientRect(); return { side: m.scrollWidth - m.clientWidth, out: [...m.querySelectorAll("*")].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && !e.closest(".dd-val") && (e.getBoundingClientRect().right > r.right - 10 || e.getBoundingClientRect().left < r.left + 10)).map((e) => e.className || e.tagName), left: r.left, right: innerWidth - r.right, bottom: innerHeight - r.bottom }; });
  for (const [w, h] of [[1280, 720], [1000, 640], [760, 560]]) for (const lang of ["en", "ko", "el"]) {
    await page.setViewportSize({ width: w, height: h });
    await S_((l) => { glintLang = l; render(); }, lang);
    await sleep(120);
    for (const site of ["youtube", "twitch", "kick", "tiktok", "all"]) {
      if ((await S_(() => document.querySelector(".st-pv-menu")?.dataset.menu || "")) !== site) await S_((s) => document.querySelector(`.st-pv-chip[data-site="${s}"]`).click(), site);
      await page.waitForSelector(`${MENU}[data-menu="${site}"]`);
      const m = await wide();
      if (m.side > 0 || m.out.length || m.left < 0 || m.right < 0 || m.bottom < 0) check(`menu: ${site} in ${lang} fits at ${w}x${h}`, false, JSON.stringify(m));
      if (site === "youtube" && w !== 1000) await shot(`${lang}-${w}`);
    }
  }
  check("menu: every site's menu was looked at in three sizes and languages", true);
  await page.setViewportSize({ width: 1280, height: 720 });
  await S_(() => { glintLang = "en"; render(); });
  await page.mouse.click(400, 650);
  await sleep(120);
  check("menu: a click beside it still closes it", !(await page.$(MENU)));

  // The same fields in the settings: each choice draws the window anew.
  await page.setViewportSize({ width: 1280, height: 620 });
  await S_(() => { GlintStudio.settings("stream"); });
  await page.waitForSelector(".st-set-pane");
  const tabs = await page.$$eval(".st-set-tab", (l) => l.map((x) => x.dataset.pane));
  for (const tab of tabs) {
    await page.click(`.st-set-tab[data-pane="${tab}"]`);
    if (await page.$('.st-set-pane select[data-set$="yt_privacy"]')) break;
    const open_ = await page.$('.st-set-pane .st-site-fold[data-site="youtube"], .st-set-pane [data-site="youtube"] .st-site-fold');
    if (open_) { await open_.click(); await sleep(150); if (await page.$('.st-set-pane select[data-set$="yt_privacy"]')) break; }
  }
  const PANE = ".st-set-pane", scrolled = () => page.$eval(PANE, (p) => Math.round(p.scrollTop));
  for (const [key, words, value] of [["yt_privacy", "Unlisted", "unlisted"], ["yt_cat", "Comedy", "9"]]) {
    await page.locator(`${PANE} select[data-set$="${key}"] + .dd-btn`).scrollIntoViewIfNeeded();
    const before = await scrolled(), at = await page.locator(`${PANE} select[data-set$="${key}"] + .dd-btn`).boundingBox();
    await page.click(`${PANE} select[data-set$="${key}"] + .dd-btn`);
    await page.locator(".dd-list .dd-opt", { hasText: words }).first().scrollIntoViewIfNeeded();
    await page.locator(".dd-list .dd-opt", { hasText: words }).first().click();
    await sleep(200);
    const now = await page.locator(`${PANE} select[data-set$="${key}"] + .dd-btn`).boundingBox();
    check(`menu: ${words} in the settings is taken, and the page stays where it is`, before > 20 && (await st(key)) === value && (await scrolled()) === before && Math.abs(now.y - at.y) < 1, JSON.stringify([before, await scrolled(), at.y, now.y, await st(key)]));
  }
  check("menu: nothing in the settings sticks out sideways", await page.$eval(PANE, (p) => p.scrollWidth <= p.clientWidth));
  await page.click(`.st-set-tab:not(.on)`);
  await sleep(100);
  check("menu: another part of the settings begins at its top", (await scrolled()) === 0);
  check("menu: no errors", !errors.length, errors.join(" | "));
  await page.context().close();
}

async function infoTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  page.setDefaultTimeout(3000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const S_ = (f, a) => page.evaluate(f, a);
  const shot = (n) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `info-${n}.png`) }) : null);
  const st = (k) => S_((k) => S.settings.plugins.stream[k], k);
  const names = (n = 5) => page.$$eval(".st-pv-menu .st-cat-i span:last-child", (l, n) => l.slice(0, n).map((x) => x.textContent), n);
  await S_(() => {
    const real = ["Just Chatting", "League of Legends", "Grand Theft Auto V", "Counter-Strike", "VALORANT", "Fortnite", "Minecraft", "Overwatch", "World of Warcraft", "Apex Legends", "Dota 2", "Call of Duty: Warzone", "Teamfight Tactics", "Baldur's Gate 3", "Tom Clancy's Rainbow Six Siege", "Rocket League", "Path of Exile 2", "Pokémon Scarlet/Violet"];
    const many = (site) => [...real.map((n, i) => [String(100 + i), n, `https://img.example/${site}/${i}-{width}x{height}.jpg`]), ...Array.from({ length: 2000 }, (_, i) => [String(5000 + i), `Quiet Game ${i} of the Long List`, ""])];
    window.__mockCats = { at: Date.now(), twitch: many("t"), kick: many("k") };
    window.__mockYouTube = { polls: 0, key: "yt-key", up: true, refreshOk: true, title: "Old", viewers: 1, live: true, calls: [] };
    __stSet({ source_picked: true, encoder: "x264", tw_title: "Morning ranked", tw_category: "", tw_tags: "English, FPS", kk_title: "Morning ranked", yt_title: "Morning ranked",
      twitch: { access: "a", refresh: "r", id: "999", login: "novakay", name: "NovaKay", key: "live_1", scope: "channel:manage:broadcast" },
      kick: { access: "a", refresh: "r", until: Date.now() + 3600000, scope: "channel:write", name: "NovaKay", slug: "novakay" },
      youtube: { access: "a", refresh: "r", until: Date.now() + 3600000, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() },
      dests: { twitch: { on: true, key: "" }, youtube: { on: true, key: "" }, kick: { on: true, key: "sk_1" }, tiktok: { on: true, key: "", url: "" }, custom: { on: true, url: "rtmp://my.example/live", key: "x" } } });
    S.status.game = "Overwatch 2";
    plugBeforeSave(); goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-pv-top");
  const chips = await page.$$eval(".st-pv-chip", (l) => l.map((x) => { const r = x.getBoundingClientRect(); return [x.textContent.trim(), Math.round(r.top), Math.round(r.left), Math.round(r.right), x.className]; }));
  check("info: one button for each site and Edit all, on one line at 1280x720", chips.map((x) => x[0]).join() === "Twitch,YouTube,Kick,TikTok,Custom server,Edit all" && new Set(chips.map((x) => x[1])).size === 1 && chips.every((x) => x[2] >= 60 && x[3] <= 1280), JSON.stringify(chips.map((x) => x.slice(0, 4))));
  check("info: a site that misses something has a red dot, the others a quiet one", /bad/.test(chips[3][4]) && /idle/.test(chips[0][4]), chips.map((x) => x[4]).join(" | "));
  const stage = await page.locator(".st-obs-preview .st-stage").boundingBox(), prev = await page.locator(".st-obs-preview").boundingBox();
  check("info: the preview still fits under them", stage.y >= chips[0][1] + 30 && stage.y + stage.height <= prev.y + prev.height, JSON.stringify([stage, prev]));

  await page.click('.st-pv-chip[data-site="twitch"]');
  await page.waitForSelector(".st-pv-menu");
  const menu = await page.locator(".st-pv-menu").boundingBox();
  check("info: the menu fits in the window", menu.y + menu.height <= 720 && menu.x >= 60 && menu.x + menu.width <= 1280, JSON.stringify(menu));
  await page.click('.st-pv-menu [data-cat-q="twitch"]');
  await page.waitForFunction(() => document.querySelectorAll(".st-pv-menu .st-cat-i").length > 10);
  check("info: the game that is running comes first, then the popular ones", (await names(3)).join() === "Overwatch,Just Chatting,League of Legends" && /Playing now/.test(await page.textContent(".st-pv-menu .st-cat-list")), (await names(3)).join());
  await shot("category");
  const typed = async (q) => { await page.fill('.st-pv-menu [data-cat-q="twitch"]', q); return (await names(1))[0]; };
  const want = { ow2: "Overwatch", cs: "Counter-Strike", gta: "Grand Theft Auto V", "gta 5": "Grand Theft Auto V", lol: "League of Legends", valorent: "VALORANT", "leauge of": "League of Legends", minecarft: "Minecraft", wow: "World of Warcraft", warzone: "Call of Duty: Warzone", pokemon: "Pokémon Scarlet/Violet", bg3: "Baldur's Gate 3", rainbow: "Tom Clancy's Rainbow Six Siege", tft: "Teamfight Tactics", "baldurs gate": "Baldur's Gate 3" };
  const got = {};
  for (const q of Object.keys(want)) got[q] = await typed(q);
  check("info: short names and typing mistakes find the game", Object.keys(want).every((q) => got[q] === want[q]), JSON.stringify(Object.keys(want).filter((q) => got[q] !== want[q]).map((q) => [q, got[q]])));
  const ms = await S_(() => { const el = document.querySelector('.st-pv-menu [data-cat-q="twitch"]'), all = []; for (const q of ["q", "qu", "quiet game 19", "ow2", "valorent", "xqzv"]) { const t0 = performance.now(); el.value = q; el.dispatchEvent(new Event("input", { bubbles: true })); void document.body.offsetHeight; all.push(performance.now() - t0); } return all.map((x) => +x.toFixed(1)); });
  check("info: typing answers in under 50 ms over 2,000 categories, without the network", Math.max(...ms) < 50, `${ms.join(", ")} ms`);
  await typed("overw");
  const before = await names(9);
  await page.waitForFunction(() => /More results/.test(document.querySelector(".st-pv-menu .st-cat-list").textContent), null, { timeout: 3000 }).catch(() => {});
  const after = await names(9);
  check("info: what Twitch adds comes below, and nothing moves", after.length > before.length && after.slice(0, before.length).join() === before.join(), `${before} | ${after}`);
  await typed("gta");
  await page.keyboard.press("Enter");
  await sleep(150);
  check("info: Enter takes it, with its id and picture", (await st("tw_cat")).id === "102" && (await st("tw_category")) === "Grand Theft Auto V" && !(await page.isVisible(".st-pv-menu .st-cat-list")) && (await page.getAttribute(".st-pv-menu .st-cat > .st-cat-pic", "style")).includes("https://img.example/t/2-72x96.jpg"), JSON.stringify(await st("tw_cat")));

  const tag = '.st-pv-menu [data-tag-in="twitch"]';
  await page.click(tag);
  await page.keyboard.type("new player!");
  check("info: a sign in a Twitch tag is dropped and said while typing", (await st("tw_tags")) === "English, FPS, new" && (await page.inputValue(tag)) === "player" && /No spaces or special/.test(await page.textContent('.st-pv-menu [data-tag-why="twitch"]')), JSON.stringify([await st("tw_tags"), await page.inputValue(tag)]));
  await page.keyboard.press("Enter");
  for (let i = 0; i < 7; i++) { await page.fill(tag, `t${i}`); await page.keyboard.press("Enter"); await sleep(30); }
  check("info: ten tags at most, with a counter", (await st("tw_tags")).split(",").length === 10 && /10\/10/.test(await page.textContent(".st-pv-menu")) && /Up to 10 tags/.test(await page.textContent(".st-pv-menu")), await st("tw_tags"));
  await page.click('.st-pv-menu .st-tag >> nth=9 >> [data-pact="tag-del"]');
  check("info: a chip can be taken out", (await st("tw_tags")).split(",").length === 9);
  await page.fill('.st-pv-menu [data-info-title="tw_title"]', "Heist night");
  check("info: the title counts its letters", /11\/140/.test(await page.textContent('.st-pv-menu [data-left="tw_title"]')));
  await page.click('.st-pv-menu [data-pact="info-send"]');
  await page.waitForFunction(() => /Saved/.test(document.querySelector(".st-pv-menu .st-f-said").textContent));
  const sent = await S_(() => (window.__mockTwitchPatches || []).pop());
  check("info: Update sends the title, the category's id and the tags, before a stream too", sent.title === "Heist night" && sent.game_id === "102" && sent.tags.length === 9 && !(await S_(() => window.__mockCalls.some(([c, a]) => c === "plugin_http" && /helix\/games\?name/.test(a.url)))), JSON.stringify(sent));
  await shot("twitch");

  await page.click('.st-pv-chip[data-site="all"]');
  check("info: Edit all begins with what is set", (await page.inputValue(".st-pv-menu [data-all-title]")) === "Heist night");
  await page.fill(".st-pv-menu [data-all-title]", "One title for all");
  await page.fill('.st-pv-menu [data-cat-q="all"]', "minecraft");
  await page.keyboard.press("Enter");
  await S_(() => { (window.__mockKickApi ||= { calls: [] }).refuses = "Title is too rude"; });
  await page.click('.st-pv-menu [data-pact="all-send"]');
  await page.waitForFunction(() => /too rude/.test(document.querySelector(".st-pv-menu").textContent));
  await sleep(100);
  const all = await page.$$eval(".st-pv-menu .st-all-sites span", (l) => l.map((x) => x.textContent));
  check("info: Edit all sets the title and game everywhere, and each site says how it went", (await st("kk_title")) === "One title for all" && (await st("yt_title")) === "One title for all" && (await st("kk_cat")).id === "106" && /TwitchSaved/.test(all[0]) && /KickTitle is too rude/.test(all.find((x) => x.startsWith("Kick"))), JSON.stringify(all));
  await shot("all");
  await S_(() => { window.__mockKickApi.refuses = ""; });

  await page.click('.st-pv-chip[data-site="youtube"]');
  await page.waitForFunction(() => /Gaming/.test(document.querySelector(".st-pv-menu").textContent));
  const ytBox = await page.locator(".st-pv-menu").boundingBox();
  check("info: YouTube has its own fields, says that it has none for a game, and fits", /Description/.test(await page.textContent(".st-pv-menu")) && /no field for a single game/.test(await page.textContent(".st-pv-menu")) && !/Movies/.test(await page.textContent(".st-pv-menu")) && ytBox.y + ytBox.height <= 720, JSON.stringify(ytBox));
  await S_(() => { const s = S.settings.plugins.stream; s.yt_cat = "20"; s.yt_tags = "ranked, late night"; plugBeforeSave(); render(); });
  const quiet = await S_(() => window.__mockYouTube.calls.filter((x) => /PUT|videos\?part=snippet/.test(x)).length);
  check("info: nothing goes to YouTube before Update or going live", quiet === 0);
  await shot("youtube");
  await page.keyboard.press("Escape");
  check("info: Escape closes the menu", !(await page.$(".st-pv-menu")));
  await page.click('.st-pv-chip[data-site="tiktok"]');
  check("info: TikTok offers its own page", /Open LIVE Center/.test(await page.textContent(".st-pv-menu")));
  await page.mouse.click(700, 600);
  await sleep(100);
  check("info: a click beside it closes it", !(await page.$(".st-pv-menu")));

  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => (window.__mockYouTube.videoPuts || []).length > 0, null, { timeout: 5000 }).catch(() => {});
  const put = await S_(() => [(window.__mockYouTube.puts || []).pop(), (window.__mockYouTube.videoPuts || []).pop(), (window.__mockYouTube.inserts || []).length]);
  check("info: going live gives YouTube the category and the tags, once", !!put[0] && put[0].snippet.categoryId === "20" && !!put[1] && put[1].snippet.tags.join() === "ranked,late night" && put[2] === 1, JSON.stringify(put));
  await page.waitForFunction(() => document.querySelectorAll(".st-pv-chip.live").length >= 3, null, { timeout: 5000 }).catch(() => {});
  check("info: live sites have a green dot", (await page.$$(".st-pv-chip.live")).length >= 3);
  await page.click('.st-pv-chip[data-site="youtube"]');
  const cheap = await page.textContent(".st-pv-menu .st-f-end");
  await S_(() => { S.settings.plugins.stream.yt_tags = "ranked"; plugBeforeSave(); render(); });
  check("info: YouTube's Update says what it costs", /2 units/.test(cheap) && /53 units/.test(await page.textContent(".st-pv-menu .st-f-end")), cheap);
  await page.keyboard.press("Escape");
  await page.click('.st-obs-ctl [data-pact="stop"]');

  await S_(() => { const s = S.settings.plugins.stream; s.tw_title = "Something else"; plugBeforeSave(); render(); });
  await page.click('.st-pv-chip[data-site="twitch"]');
  check("info: what was set for this game is offered again", /^Last time in Overwatch.*One title for all$/.test(await page.textContent(".st-pv-menu .st-last")), await page.textContent(".st-pv-menu .st-last"));
  await page.click(".st-pv-menu .st-last");
  await sleep(100);
  check("info: and taken with one click", (await st("tw_title")) === "One title for all" && !(await page.$(".st-pv-menu .st-last")));
  await page.keyboard.press("Escape");

  await stSettings(page, "stream");
  const row = (id) => page.textContent(`.st-site[data-site="${id}"] .st-site-sub`);
  check("info: the settings begin closed, with one short status", !(await page.$(".st-site-body")) && (await row("twitch")) === "Signed in as NovaKay" && (await row("youtube")) === "Signed in as Mia" && (await row("tiktok")) === "Needs attention", JSON.stringify([await row("twitch"), await row("youtube"), await row("tiktok")]));
  await shot("settings");
  await page.click('.st-site[data-site="kick"] .st-switch, .st-site[data-site="kick"] .toggle, .st-site[data-site="kick"] .switch');
  await sleep(150);
  check("info: the switch only switches", (await S_(() => S.settings.plugins.stream.dests.kick.on)) === false && !(await page.$(".st-site-body")));
  await page.click('.st-site[data-site="twitch"] [data-pact="site-fold"]');
  await page.waitForSelector('.st-site[data-site="twitch"] .st-site-body');
  check("info: the arrow opens the same fields, and stays open", !!(await page.$('.st-site-body [data-cat-q="twitch"]')) && (await st("site_open")).twitch === true && (await S_(() => S.settings.plugins.stream.dests.twitch.on)) === true);
  await shot("settings-open");
  await S_(() => { const s = S.settings.plugins.stream; s.youtube = { ...s.youtube, key: "", stream: "" }; plugBeforeSave(); render(); });
  check("info: YouTube without a key says one thing, not two", (await row("youtube")) === "Needs attention");
  await S_(() => { const s = S.settings.plugins.stream; s.youtube = { expired: true }; plugBeforeSave(); render(); });
  check("info: a sign-in that ran out says so", (await row("youtube")) === "Needs sign in");
  check("info: no errors on the page", !errors.length, errors.join(" | "));
  await page.context().close();
}

/** Widgets of Streamlabs and StreamElements, scene sets, and scenes from other programs. */
async function widgetTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  page.setDefaultTimeout(3000);
  const S_ = (f, a) => page.evaluate(f, a);
  const rec = (k) => S_((k) => S.settings.plugins.recording[k], k);
  const said = [];
  page.on("console", (m) => said.push(m.text()));
  await page.route(/streamlabs\.com|streamelements\.com/, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<body style='background:#0c0'>widget</body>" }));
  await S_(() => { __stSet({ camera_access: "allow", source_picked: true, encoder: "x264", dests: { twitch: { on: true, key: "live_1" } }, protect_twitch: true }); plugBeforeSave(); goPage("p:stream:stream"); });
  await page.waitForSelector(".st-obs");
  await page.click('.st-obs-tools [data-pact="rp-add"]');
  await page.click('.st-add-list [data-pact="wid-open"]');
  const urls = ["https://streamlabs.com/alert-box/v3/SECRET1?events=a", "https://streamlabs.com/widgets/chat-box/v1/SECRET2", "https://streamlabs.com/widgets/follower-goal?token=SECRET3", "https://streamlabs.com/widgets/brand-new/SECRET4", "https://streamelements.com/overlay/65f/SECRET5"];
  await page.fill("[data-wid-in]", [...urls, "https://streamelements.com/overlay/65f/editor", "https://example.com/x", "nonsense"].join("\n"));
  const list = await page.$$eval(".st-wid", (l) => l.map((x) => [x.textContent.replace(/\s+/g, " ").trim(), x.classList.contains("bad")]));
  check("widgets: each link says what it is and how large, and wrong ones why", ["Alert box800 × 600", "Chat box600 × 600", "Follower goal600 × 200", "Streamlabs800 × 600", "StreamElements1920 × 1080"].every((x, i) => list[i][0] === x && !list[i][1]) && list.slice(5).length === 3 && list.slice(5).every((x) => x[1]), JSON.stringify(list));
  check("widgets: links are hidden like a password while they are pasted", (await page.$eval("[data-wid-in]", (el) => getComputedStyle(el).webkitTextSecurity)) === "disc");
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "wid-paste.png") });
  await page.click('[data-pact="wid-take"]');
  const added = (await S_(() => __stSrc())).filter((x) => x.type === "web");
  const box = added[0];
  check("widgets: all are added with their page's size, and their links are not touched", added.length === 5 && added.map((x) => x.url).join() === urls.join() && added.map((x) => `${x.pw}x${x.ph}`).join() === "800x600,600x600,600x200,800x600,1920x1080", JSON.stringify(added.map((x) => [x.pw, x.ph, x.label])));
  check("widgets: one pixel of the page is one of a 1920x1080 picture, at its usual place", Math.abs(box.w - 800 / 1920) < 1e-6 && Math.abs(box.h - 600 / 1080) < 1e-6 && Math.abs(box.x - (1 - box.w) / 2) < 1e-6 && box.y === 0 && added[4].w === 1 && added[4].h === 1, JSON.stringify([box.x, box.y, box.w, box.h]));
  await page.click('.st-obs-bar [data-pact="rp-props"]');
  const url = () => page.getAttribute('.st-props [data-st="url"]', "type");
  const hidden = await url();
  await page.click('.st-props [data-pact="url-show"]');
  check("widgets: the link is hidden in Properties until Show", hidden === "password" && (await url()) === "text");
  await page.click('.st-obs-win [data-pact="rp-close"]');
  await page.click('.st-obs-bar [data-pact="rp-props"]');
  const reopened = await url();
  await page.click('.st-props [data-pact="url-show"]');
  await page.click(`.st-obs [data-pact="src-sel"][data-id="${added[0].id}"]`);
  check("widgets: Show is for one look at one link", reopened === "password" && (await url()) === "password", reopened);
  await page.click(`.st-obs [data-pact="src-sel"][data-id="${added[4].id}"]`);
  const typed = async (text) => { await page.focus('.st-props [data-st="url"]'); await page.keyboard.press("Control+A"); await page.keyboard.insertText(text); return url(); };
  check("widgets: a link is hidden while it is pasted into Properties", (await typed("https://example.com/")) === "text" && (await typed("streamlabs.com/alert-box/v3/SECRET6")) === "password" && (await typed("https://StreamLabs.com:443/alert-box/v3/SECRET6")) === "password");
  await page.keyboard.press("Tab");
  const pasted = await S_((id) => __stSrc().find((x) => x.id === id).url, added[4].id);
  check("widgets: a link pasted there is kept", pasted === "https://StreamLabs.com:443/alert-box/v3/SECRET6" && (await url()) === "password", pasted.length);
  await page.fill('.st-props [data-st="url"]', added[4].url);
  await page.click('.st-props [data-pact="wid-test"]');
  check("widgets: Test alert opens the service's own page", await S_(() => window.__mockCalls.some(([c, a]) => c === "plugin_open" && a.url === "https://streamelements.com/dashboard/overlays")));
  const visible = await S_(() => { const el = document.querySelector("#view").cloneNode(true); el.querySelectorAll("iframe, input, textarea").forEach((x) => x.remove()); return el.outerHTML; });
  check("widgets: no link is shown anywhere else or written down", !/SECRET/.test(visible) && !said.some((x) => /SECRET/.test(x)));
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("widgets: the stream's commands and its note for a restart have no link either", !!spec && !/SECRET/.test(JSON.stringify(spec)));
  await page.click('.st-obs-ctl [data-pact="stop"]');

  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
  const item = (name, o = {}) => ({ name, source_uuid: name, visible: true, locked: false, pos: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rot: 0, align: 5, bounds_type: 0, bounds: { x: 0, y: 0 }, bounds_align: 0, crop_left: 0, crop_top: 0, crop_right: 0, crop_bottom: 0, ...o });
  const src = (name, id, settings, o = {}) => ({ name, uuid: name, id, versioned_id: id, settings, ...o });
  const obs = {
    name: "Friday show", resolution: { x: 1280, y: 720 }, scene_order: [{ name: "Game" }, { name: "Break" }], current_transition: "Swipe", transitions: [{ name: "Swipe", id: "swipe_transition" }], DesktopAudioDevice1: { name: "Desktop Audio" },
    sources: [
      src("Break", "scene", { items: [item("Card"), item("Hello", { pos: { x: 640, y: 360 }, align: 0 }), item("Game", { pos: { x: 640, y: 0 }, scale: { x: 0.5, y: 0.5 } })] }),
      src("Game", "scene", { items: [item("Capture"), item("Screen 2"), item("Goal", { pos: { x: 100, y: 200 }, scale: { x: 0.5, y: 0.5 }, crop_left: 80, locked: true }), item("Turned", { pos: { x: 400, y: 300 }, rot: 90 }), item("Fit", { pos: { x: 0, y: 0 }, bounds_type: 2, bounds: { x: 200, y: 200 } }), item("Gone"), item("Mic"), item("Weird"), item("Off", { visible: false, scale: { x: -1, y: 1 } })] }),
      src("Capture", "game_capture", {}), src("Screen 2", "monitor_capture", {}),
      src("Goal", "browser_source", { url: "https://streamlabs.com/widgets/tip-jar/v1/SECRET9", width: 400, height: 200, css: "body { color: red }" }, { filters: [{ name: "Glow", id: "x_filter" }] }),
      src("Turned", "color_source", { color: 0xff0000ff, width: 100, height: 40 }), src("Fit", "color_source", { color: 0x80ff0000, width: 400, height: 100 }), src("Off", "color_source", { color: 0xffffffff, width: 10, height: 10 }),
      src("Card", "image_source", { file: "C:/art/card.png" }), src("Gone", "ffmpeg_source", { local_file: "D:/old/intro.mp4" }),
      src("Hello", "text_gdiplus", { text: "Back soon", font: { face: "Comic Sans MS", size: 72, flags: 1 }, color: 0x00ff00 }, { versioned_id: "text_gdiplus_v3" }),
      src("Mic", "wasapi_input_capture", {}), src("Weird", "some_plugin", {}),
    ],
  };
  await S_(([obs, png]) => { window.__mockImport = { kind: "obs", name: "Friday show", config: obs, files: { "C:/art/card.png": "C:/art/card.png" } }; const was = PLUG.defs.get("recording").ctx.fileSrc; PLUG.defs.get("recording").ctx.fileSrc = (p) => (/card|1\.png/.test(p) ? png : was(p)); }, [obs, png]);
  const mine = JSON.stringify(await rec("scenes"));
  await S_(() => PLUG.defs.get("stream").def.onDrop(["C:/x/Friday.json"], { x: 1, y: 1 }));
  await page.waitForSelector(".st-imp-dlg", { timeout: 5000 });
  const scenes = await rec("scenes"), [game, brk] = scenes, by = (sc, label) => sc.sources.find((x) => x.label === label) || {};
  const near = (x, w) => Object.entries(w).every(([k, v]) => Math.abs(x[k] - v) < 0.002);
  check("import: OBS scenes come in their order, into a set of their own", scenes.map((x) => x.name).join() === "Game,Break" && (await rec("scene_set")).name === "Friday show" && JSON.stringify((await rec("scene_sets"))[0].scenes) === mine);
  check("import: place, size, crop and lock of a page, with its link and CSS", near(by(game, "Goal"), { x: 100 / 1280, y: 200 / 720, w: 160 / 1280, h: 100 / 720 }) && Math.abs(by(game, "Goal").crop[0] - 0.2) < 1e-6 && by(game, "Goal").locked && by(game, "Goal").pw === 400 && by(game, "Goal").css.includes("red") && by(game, "Goal").url.endsWith("SECRET9"), JSON.stringify(by(game, "Goal")));
  check("import: a turned source keeps its place, though Glint turns it around its middle", near(by(game, "Turned"), { x: (400 - 20 - 50) / 1280, y: (300 + 50 - 20) / 720, w: 100 / 1280, h: 40 / 720 }) && by(game, "Turned").rot === 90 && by(game, "Turned").color === "#ff0000", JSON.stringify(by(game, "Turned")));
  check("import: a box to fit in, half see-through, mirrored and hidden", near(by(game, "Fit"), { x: 0, y: 75 / 720, w: 200 / 1280, h: 50 / 720 }) && by(game, "Fit").opacity === 50 && by(game, "Off").flip === true && by(game, "Off").visible === false, JSON.stringify([by(game, "Fit"), by(game, "Off")]));
  check("import: a picture, text at its middle, and the scene inside the scene", brk.sources.some((x) => x.type === "image") && by(brk, "Hello").text === "Back soon" && by(brk, "Hello").color === "#00ff00" && Math.abs(by(brk, "Hello").size - 0.1) < 1e-6 && Math.abs(by(brk, "Hello").y + by(brk, "Hello").h / 2 - 0.5) < 0.002 && near(by(brk, "Goal"), { x: (640 + 50) / 1280, y: 100 / 720, w: 80 / 1280 }) && game.sources.filter((x) => x.type === "screen").length === 1 && game.sources[0].kind === "game", JSON.stringify(brk.sources.map((x) => [x.type, x.label, x.x, x.y, x.w])));
  const left = await page.textContent(".st-imp-dlg");
  const must = [/Screen 2.*one screen/, /Glow/, /intro\.mp4 is not on this PC/, /Mic.*mixer/, /Weird.*some_plugin/, /Comic Sans MS/, /swipe.*Fade is used/, /Desktop Audio/];
  check("import: everything that was left out is listed with its reason", must.every((x) => x.test(left)) && !/SECRET/.test(left), must.filter((x) => !x.test(left)).join(" ") || left.length);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "wid-import.png") });
  await page.click('.st-imp-dlg [data-pact="rp-close"]');
  check("sets: a list to change between them appears", (await page.$$eval("[data-set-use] option", (l) => l.map((x) => x.textContent).join())) === "Friday show,My scenes");
  await page.selectOption("[data-set-use]", { label: "My scenes" });
  await sleep(150);
  check("sets: the own scenes are back as they were", JSON.stringify((await rec("scenes")).map((x) => [x.name, x.sources.length])) === JSON.stringify(JSON.parse(mine).map((x) => [x.name, x.sources.length])) && (await rec("scene_sets")).length === 1);

  const slot = (name, content, o = {}) => ({ name, sceneNodeType: "item", x: 0.25, y: 0.5, scaleX: 1 / 1920, scaleY: 1 / 1080, crop: { left: 0, top: 0, right: 0, bottom: 0 }, rotation: 0, filters: { items: [] }, content, ...o });
  const theme = { nodeType: "RootNode", schemaVersion: 1, transition: { data: {}, type: "obs_stinger_transition" }, scenes: { nodeType: "ScenesNode", items: [{ name: "Live", slots: { items: [
    slot("Art", { nodeType: "ImageNode", data: { filename: "1.png" } }, { scaleX: 960 / 1920, scaleY: 540 / 1080 }), slot("Alerts", { nodeType: "WidgetNode", data: { type: 0, settings: { width: 800, height: 600 } } }), slot("Cam", { nodeType: "WebcamNode", data: { width: 0.2, height: 0.3 } }),
    slot("Latest", { nodeType: "StreamlabelNode", data: {} }), slot("Tall", { nodeType: "ImageNode", data: { filename: "2.png" } }, { display: "vertical" }), slot("Lost", { nodeType: "ImageNode", data: { filename: "9.png" } }), slot("Loop", { nodeType: "VideoNode", data: { filename: "3.mp4", settings: {} } }) ] } }] } };
  await S_((theme) => { window.__mockImport = { kind: "overlay", name: "Neon", config: theme, files: { "1.png": "C:/kept/theme-1.png", "2.png": "C:/kept/theme-2.png", "3.mp4": "C:/kept/theme-3.mp4" } }; window.__mockSceneFile = "C:/x/Neon.overlay"; }, theme);
  await page.click('.st-obs-tools [data-pact="rp-add"]');
  await page.click('.st-add-list [data-pact="wid-open"]');
  await page.click('[data-pact="wid-import"]');
  await page.waitForSelector(".st-imp-dlg", { timeout: 5000 });
  const [neon] = await rec("scenes"), told = await page.textContent(".st-imp-dlg");
  check("import: a Streamlabs theme, its places are parts of the picture", neon.name === "Live" && near(by(neon, "Art"), { x: 0.25, y: 0.5, w: 0.5, h: 0.5 }) && near(by(neon, "Cam"), { x: 0.25, y: 0.5, w: 0.2, h: 0.3 }) && near(by(neon, "Alerts"), { w: 800 / 1920, h: 600 / 1080 }) && !neon.sources.some((x) => x.label === "Tall"), JSON.stringify(neon.sources.map((x) => [x.label, x.x, x.y, x.w, x.h])));
  check("import: it asks for the widget's link and the camera, and says what a theme never holds", /Alerts.*Paste yours/.test(told) && /Cam.*Pick your camera/.test(told) && /Latest.*Streamlabs fills/.test(told) && /9\.png/.test(told) && /leaves browser sources/.test(told), told);
  await page.click('.st-imp-dlg [data-pact="rp-close"]');
  const dropped = () => S_(() => window.__mockCalls.filter(([c]) => c === "plugin_file_drop").map(([, a]) => a.path).join());
  check("import: a theme's file that no scene shows is deleted, the others stay", (await dropped()) === "C:/kept/theme-2.png", await dropped());
  const loop = by(neon, "Loop").id;
  await page.click(`.st-obs [data-pact="src-sel"][data-id="${loop}"]`);
  await page.click('.st-obs-tools [data-pact="src-del"]');
  await page.click('#confirm [data-c="yes"]');
  await S_(() => window.dispatchEvent(new Event("beforeunload")));
  check("import: a theme's video goes with its source", (await dropped()).endsWith(",C:/kept/theme-3.mp4"), await dropped());
  await page.click('[data-pact="set-del"]');
  await page.click('#confirm [data-c="yes"]');
  await sleep(150);
  check("sets: one can be deleted, the others stay", (await rec("scene_sets")).length === 1 && (await rec("scene_set")).name !== "Neon");
  await S_(() => { window.__mockImport = "This is not a scene collection"; });
  const before = JSON.stringify(await rec("scenes"));
  await S_(() => PLUG.defs.get("stream").def.onDrop(["C:/x/other.json"], { x: 1, y: 1 }));
  await sleep(200);
  check("import: a wrong file changes nothing and says why", JSON.stringify(await rec("scenes")) === before && /not a scene collection/.test(await page.textContent("body")));
  await S_(() => { window.__mockImport = { kind: "overlay", name: "Empty", config: {}, files: { "1.png": "C:/kept/empty-1.png" } }; });
  await S_(() => PLUG.defs.get("stream").def.onDrop(["C:/x/Empty.overlay"], { x: 1, y: 1 }));
  await sleep(200);
  check("import: a theme without scenes leaves no file behind", (await dropped()).endsWith(",C:/kept/empty-1.png"), await dropped());

  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.click('.st-studio [data-pact="wid-open"]');
  check("studio: Streamlabs opens its window there too", !!(await page.waitForSelector(".st-studio .st-wid-dlg").catch(() => null)));
  await page.keyboard.press("Escape");
  check("studio: Escape closes it, and the studio stays", !(await page.$(".st-wid-dlg")) && !!(await page.$(".st-studio")));
  const self = { sources: [src("S0", "scene", { items: Array(25).fill(item("S0")) }), src("S1", "scene", { items: [] })] };
  await S_((config) => { window.__mockImport = { kind: "obs", name: "Round", config, files: {} }; setTimeout(() => PLUG.defs.get("stream").def.onDrop(["C:/x/Round.json"], { x: 1, y: 1 })); }, self);
  const round = await page.waitForSelector(".st-studio .st-imp-dlg", { timeout: 8000 }).catch((e) => String(e).slice(0, 80));
  check("import: a scene that shows itself does not stop Glint, and the studio says what came over", typeof round !== "string", String(round));
  const live = await rec("scene_live");
  await S_(() => { const s = S.settings.plugins.recording; s.scene_edit = s.scenes[1].id; });
  await page.keyboard.press("Enter");
  check("studio: Enter does not switch the scene behind a window", (await rec("scene_live")) === live);
  await page.click('.st-imp-dlg [data-pact="rp-close"]');
  await page.selectOption(".st-studio [data-set-use]", { label: "My scenes" });
  check("studio: the scene set can be changed there", (await rec("scene_set")).name === "My scenes");
  check("widgets: no errors on the page", !errors.length, errors.join(" | "));
  await page.context().close();
}
async function infoSitesTest(browser) {
  const errors = [];
  /** A page with these sites signed in and switched on, and a clock that can be put forward. */
  const fresh = async (sites, more = {}, cats = {}) => {
    const page = await open(browser, ["stream"], errors);
    page.setDefaultTimeout(4000);
    await page.evaluate(([sites, more, cats]) => {
      const real = Date.now, on = (id) => sites.includes(id), names = ["Just Chatting", "Minecraft"];
      window.__ahead = 0; Date.now = () => real() + window.__ahead;
      window.__mockCats = { at: Date.now(), twitch: names.map((n, i) => [String(100 + i), n, ""]), kick: names.map((n, i) => [String(15 + i), n, ""]), ...cats };
      window.__mockYouTube = { polls: 0, key: "yt-key", up: true, refreshOk: true, title: "Old", viewers: 1, live: true, calls: [] };
      __stSet({ source_picked: true, encoder: "x264",
        twitch: on("twitch") ? { access: "a", refresh: "r", id: "999", login: "novakay", name: "NovaKay", key: "live_1", scope: "channel:manage:broadcast" } : null,
        kick: on("kick") ? { access: "a", refresh: "r", until: Date.now() + 36000000, scope: "channel:write", name: "NovaKay", slug: "novakay" } : null,
        youtube: on("youtube") ? { access: "a", refresh: "r", until: Date.now() + 36000000, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() } : null,
        dests: { twitch: { on: on("twitch"), key: "" }, youtube: { on: on("youtube"), key: "" }, kick: { on: on("kick"), key: "sk_1" } }, ...more });
      plugBeforeSave(); goPage("p:stream:stream");
    }, [sites, more, cats]);
    await page.waitForSelector(".st-pv-top");
    const S_ = (f, a) => page.evaluate(f, a);
    const until = (f) => page.waitForFunction(f, null, { timeout: 5000 }).catch(() => {});
    return { page, S_, until, st: (k) => S_((k) => S.settings.plugins.stream[k], k), menu: async (id) => { await page.click(`.st-pv-chip[data-site="${id}"]`); await page.waitForSelector(".st-pv-menu"); },
      kick: () => S_(() => ((window.__mockKickApi || {}).calls || []).filter((x) => x.startsWith("PATCH")).map((x) => JSON.parse(x.slice(x.indexOf("{"))))),
      send: async (id) => { await page.click(`.st-pv-menu [data-pact="${id === "all" ? "all-send" : "info-send"}"]`); await until(() => { const m = document.querySelector(".st-pv-menu"); return m && !/Saving/.test(m.textContent) && /Saved|\.st-f-said\.bad/.test(m.textContent + (m.querySelector(".bad") ? ".st-f-said.bad" : "")); }); },
      said: () => page.textContent(".st-pv-menu .st-f-said"), end: () => page.context().close() };
  };
  const drawn = (p) => p.until(() => document.querySelectorAll(".st-pv-menu .st-cat-i").length > 0);

  let p = await fresh(["twitch", "kick"], { tw_title: "Hi", kk_title: "Hi", kk_category: "Just Chatting", kk_cat: { id: "15", name: "Just Chatting", box: "" } });
  await p.menu("all");
  await p.page.click('.st-pv-menu [data-cat-q="all"]');
  await drawn(p);
  await p.page.keyboard.press("Escape");
  await p.send("all");
  const patch = await p.S_(() => (window.__mockTwitchPatches || []).pop());
  check("info: Edit all gives Twitch its own id for Kick's category", patch && patch.game_id === "100" && (await p.st("tw_cat")).id === "100" && (await p.kick()).pop().category_id === 15, JSON.stringify([patch, await p.st("tw_cat")]));
  await p.end();

  p = await fresh(["youtube", "kick"], { yt_title: "Hi", kk_title: "Hi" }, { twitch: [] });
  await p.menu("all");
  await p.page.click('.st-pv-menu [data-cat-q="all"]');
  await drawn(p);
  await p.page.fill('.st-pv-menu [data-cat-q="all"]', "minecraft");
  const first = await p.page.$$eval(".st-pv-menu .st-cat-i", (l) => l.map((x) => x.dataset.id));
  await p.page.keyboard.press("Enter");
  await p.send("all");
  check("info: without Twitch, Edit all searches Kick", first[0] === "16" && ((await p.kick()).pop() || {}).category_id === 16 && ((await p.st("cat_recent")).kick || []).length === 1, JSON.stringify([first, await p.st("cat_recent")]));
  await p.S_(() => { window.__ahead = 61000; render(); });
  await sleep(200);
  const reads = () => p.S_(() => window.__mockCalls.filter(([c, a]) => c === "plugin_http" && /stream\/categories$/.test(a.url)).length);
  await p.page.click('.st-pv-chip[data-site="kick"]');
  await sleep(300);
  check("info: a list that is empty on the server is not read again and again", (await reads()) === 1, String(await reads()));
  await p.end();

  p = await fresh(["kick"], { kk_title: "Hi" }, { twitch: [], kick: [["15", "Just Chatting", "https://img.example/Just%20Chatting-{width}x{height}.jpg"], ["16", "Odd", "https://img.example/a b');x:url('y"]] });
  await p.menu("kick");
  await p.page.click('.st-pv-menu [data-cat-q="kick"]');
  await drawn(p);
  const art = await p.page.$$eval(".st-pv-menu .st-cat-i .st-cat-pic", (l) => l.map((x) => x.style.backgroundImage));
  check("info: a cover's address stays as it is, and cannot leave its quotes", art[0] === 'url("https://img.example/Just%20Chatting-48x64.jpg")' && art[1] === 'url("https://img.example/a%20b%27%29;x:url%28%27y")', JSON.stringify(art));
  await p.S_(() => { window.__mockCats = null; Object.assign(S.settings.plugins.stream, { twitch: { access: "a", refresh: "r", id: "999", login: "novakay", name: "NovaKay", key: "live_1", scope: "channel:manage:broadcast" } }); S.settings.plugins.stream.dests.twitch.on = true; plugBeforeSave(); render(); });
  const tops = () => p.S_(() => ((window.__mockTwitch || {}).calls || []).filter((x) => x.includes("games/top")).length);
  await p.page.keyboard.press("Escape");
  await p.menu("twitch");
  await sleep(300);
  check("info: a site that was just signed in gets its list at once", (await tops()) > 0 || (await p.S_(() => window.__mockCalls.some(([c, a]) => c === "plugin_http" && /helix\/games\/top/.test(a.url)))));
  await p.end();

  p = await fresh(["kick"], { kk_title: "Hi", kk_category: "Lost Game" });
  await p.S_(() => { (window.__mockKickApi ||= { calls: [] }).catsFail = true; });
  await p.menu("kick");
  await p.send("kick");
  check("info: a look-up that failed on Kick is not called a missing category", /Try later/.test(await p.said()), await p.said());
  await p.S_(() => { window.__mockKickApi.catsFail = false; const s = S.settings.plugins.stream; s.kk_category = "Just Chatting"; plugBeforeSave(); render(); });
  await p.send("kick");
  check("info: Kick's own tags stay when none were set in Glint", (await p.kick()).length === 1 && !("custom_tags" in (await p.kick())[0]), JSON.stringify(await p.kick()));
  for (const x of ["one", "one", ""]) {
    await p.S_((x) => { window.__ahead += 10000; S.settings.plugins.stream.kk_tags = x; plugBeforeSave(); render(); }, x);
    await p.send("kick");
  }
  check("info: tags set in Glint are sent once, and taken away again", JSON.stringify((await p.kick()).slice(1).map((x) => x.custom_tags || 0)) === '[["one"],0,[]]', JSON.stringify(await p.kick()));
  await p.page.click('.st-pv-menu [data-cat-q="kick"]');
  await p.page.fill('.st-pv-menu [data-cat-q="kick"]', "");
  await p.page.keyboard.press("Escape");
  check("info: Escape keeps the category", (await p.st("kk_category")) === "Just Chatting" && (await p.page.inputValue('.st-pv-menu [data-cat-q="kick"]')) === "Just Chatting");
  await p.end();

  p = await fresh(["kick"], { kick: null });
  await p.S_(() => { (window.__mockKickApi ||= { calls: [] }).tags = ["cozy", "late night"]; });
  await act(p.page, "stream", "kk-on");
  await p.page.waitForFunction(() => (S.settings.plugins.stream.kick || {}).slug, null, { timeout: 12000 }).catch(() => {});
  check("info: signing in to Kick reads its tags", (await p.st("kk_tags")) === "cozy, late night", String(await p.st("kk_tags")));
  await p.end();

  p = await fresh(["twitch"], { tw_title: "Hi", tw_category: "Lost Game" });
  await p.S_(() => { (window.__mockTwitch ||= { polls: 0, key: "live_1", refreshOk: true }).catsFail = true; });
  await p.menu("twitch");
  await p.send("twitch");
  check("info: nor on Twitch", /Try later/.test(await p.said()), await p.said());
  await p.S_(() => { window.__mockTwitch.catsFail = false; const s = S.settings.plugins.stream; s.tw_category = "Minecraft"; s.tw_cat = { id: "101", name: "Minecraft", box: "https://img.example/m.jpg" }; plugBeforeSave(); render(); });
  await p.page.click('.st-pv-menu [data-cat-q="twitch"]');
  await p.page.fill('.st-pv-menu [data-cat-q="twitch"]', "");
  await p.page.click('.st-pv-menu [data-info-title="tw_title"]');
  const none = !!(await p.page.$(".st-pv-menu .st-cat > .st-cat-none"));
  await p.send("twitch");
  const cleared = await p.S_(() => (window.__mockTwitchPatches || []).pop());
  check("info: an emptied category is taken away", none && !!cleared && cleared.game_id === "" && (await p.st("tw_cat")) === null && (await p.page.inputValue('.st-pv-menu [data-cat-q="twitch"]')) === "", JSON.stringify([cleared, await p.st("tw_cat")]));
  await p.end();

  const puts = (p) => p.S_(() => (window.__mockYouTube.puts || []).map((x) => [x.snippet.title, x.snippet.categoryId || ""].join()));
  p = await fresh(["youtube"], { yt_cat: "20", yt_tags: "ranked" });
  await p.S_(() => { window.__mockYouTube.lateVideo = { title: "Before", description: "Before", categoryId: "24" }; });
  await p.page.click('.st-obs-ctl [data-pact="go"]');
  await p.until(() => (window.__mockYouTube.videoPuts || []).length > 0);
  const vid = await p.S_(() => ((window.__mockYouTube.videoPuts || [])[0] || {}).snippet);
  check("info: without a title, YouTube still gets the category and the tags", (await puts(p)).join("|") === "Mia live,20" && !!vid && vid.tags.join() === "ranked" && !(await p.st("yt_title")), JSON.stringify([await puts(p), vid, await p.st("yt_title")]));
  check("info: the tags do not bring back texts YouTube has not caught up with", !!vid && vid.title === "Mia live" && vid.description === "" && vid.categoryId === "20", JSON.stringify(vid));
  await p.end();

  p = await fresh(["twitch", "youtube"], { yt_title: "Mine", yt_cat: "20", dests: { twitch: { on: true, key: "" }, youtube: { on: false, key: "" } } });
  await p.page.click('.st-obs-ctl [data-pact="go"]');
  await p.until(() => document.querySelector(".st-pv-chip.live"));
  await p.S_(() => { S.settings.plugins.stream.dests.youtube.on = true; plugBeforeSave(); render(); });
  await p.until(() => (window.__mockYouTube.puts || []).length > 0);
  check("info: YouTube switched on while live gets its category too", (await puts(p)).join("|") === "Mine,20", JSON.stringify(await puts(p)));
  await p.end();

  p = await fresh(["twitch", "youtube"], { yt_title: "First", dests: { twitch: { on: true, key: "" }, youtube: { on: true, key: "pasted-key" } } });
  await p.S_(() => { Object.assign(S.settings.plugins.stream.youtube, { key: "", stream: "" }); plugBeforeSave(); render(); });
  await p.page.click('.st-obs-ctl [data-pact="go"]');
  await p.until(() => document.querySelector(".st-pv-chip.live"));
  await sleep(2500);
  await p.S_(() => { window.__ahead = 25000; });
  await p.until(() => (window.__mockYouTube.puts || []).length > 0);
  check("info: a broadcast Glint did not make is found", (await puts(p)).join() === "First,", JSON.stringify(await puts(p)));
  const stop = async () => { await p.page.click('.st-obs-ctl [data-pact="stop"]'); await p.page.waitForSelector('.st-obs-ctl [data-pact="go"]'); };
  await stop();
  await p.S_(() => { S.settings.plugins.stream.dests.youtube.on = false; S.settings.plugins.stream.yt_title = "Second"; plugBeforeSave(); render(); });
  await p.page.click('.st-obs-ctl [data-pact="go"]');
  await p.until(() => document.querySelector(".st-pv-chip.live"));
  await act(p.page, "stream", "info-send", { site: "youtube" });
  await sleep(200);
  check("info: the next stream does not change the broadcast of the one before", (await puts(p)).join() === "First,", JSON.stringify(await puts(p)));
  await p.end();
  check("info: no errors with some of the sites", !errors.length, errors.join(" | "));
}

async function ytChatTest(browser) {
  const errors = [];
  const page = await open(browser, ["stream"], errors);
  const S_ = (fn, arg) => page.evaluate(fn, arg);
  await S_(() => {
    __stSet({ source_picked: true, encoder: "x264", camera_access: "allow", dests: { youtube: { on: true } }, key: "", service: "youtube",
      youtube: { access: "yacc1", refresh: "yref1", until: Date.now() + 3600e3, id: "UCvoid0000000000000000aa", name: "NovaKay", key: "abcd-efgh-ijkl-mnop-fromyt", stream: "s1", read: Date.now() } });
    window.__mockYouTube = { polls: 0, key: "abcd-efgh-ijkl-mnop-fromyt", up: true, refreshOk: true, title: "Late night ranked", viewers: 12, live: true, calls: [] };
    goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-obs");
  await stSettings(page, "stream");
  await page.waitForSelector(".st-sites");
  await page.click('.st-site[data-site="youtube"] [data-pact="site-fold"]');
  await page.waitForSelector('.st-site[data-site="youtube"] .st-site-body');
  check("ytchat: the switch is there and off by default", await S_(() => S.settings.plugins.stream.yt_chat === false) && /Chat in Glint/.test(await page.textContent('.st-site[data-site="youtube"]')));
  await stClose(page);
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  check("ytchat: while off, the chat says how to switch it on", /YouTube chat is off/.test(await page.textContent(".st-chat")));
  check("ytchat: while off, nothing asks YouTube for chat", !(await S_(() => (window.__mockYouTube.chatPolls || []).length)));
  await page.click('[data-pact="studio-close"]');
  await S_(() => { S.settings.plugins.stream.yt_chat = true; plugBeforeSave(); render(); });
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  await sleep(600);
  check("ytchat: before going live it waits, without asking YouTube", /once you are live on YouTube/.test(await page.textContent(".st-chat")) && !(await S_(() => (window.__mockYouTube.chatPolls || []).length)));
  await S_(() => window.__mockYtChat([{ id: "y0", snippet: { type: "textMessageEvent", textMessageDetails: { messageText: "first!" } }, authorDetails: { channelId: "UCa", displayName: "EarlyBird" } },
    { id: "y0b", snippet: { type: "newSponsorEvent" }, authorDetails: { channelId: "UCb", displayName: "OldMember" } }]));
  await page.click('.st-studio [data-pact="go"]');
  await page.waitForFunction(() => /EarlyBird/.test(document.querySelector(".st-chat-list")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
  check("ytchat: live, the chat Glint made for the broadcast is read", /EarlyBird/.test(await page.textContent(".st-chat-list")) && (await S_(() => window.__mockYouTube.calls.some((x) => x.includes("liveChat/messages?liveChatId=ytchat-1")))));
  check("ytchat: what came before Glint was reading is not an alert", !/OldMember/.test(await page.textContent(".st-chat-list")));
  check("ytchat: the send box can write to YouTube", !(await page.isDisabled(".st-chat-in")));
  await S_(() => window.__mockYtChat([
    { id: "y1", snippet: { type: "superChatEvent", superChatDetails: { amountDisplayString: "$5.00", userComment: "love the stream" } }, authorDetails: { channelId: "UCc", displayName: "BigFan" } },
    { id: "y2", snippet: { type: "newSponsorEvent" }, authorDetails: { channelId: "UCd", displayName: "NewMember", isChatSponsor: true } },
    { id: "y3", snippet: { type: "textMessageEvent", textMessageDetails: { messageText: "!discord" } }, authorDetails: { channelId: "UCe", displayName: "Asker" } }]));
  await S_(() => { S.settings.plugins.stream.commands = [{ cmd: "discord", reply: "Join us, {user}" }]; });
  await page.waitForFunction(() => /BigFan sent a Super Chat/.test(document.querySelector(".st-chat-list")?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
  const list = await page.textContent(".st-chat-list");
  check("ytchat: polls no faster than every 10 seconds", await S_(() => { const p = window.__mockYouTube.chatPolls || []; return p.length >= 2 && p.slice(1).every((t, i) => t - p[i] >= 9500); }));
  check("ytchat: a Super Chat is an alert, its comment a message", /BigFan sent a Super Chat \(\$5\.00\)/.test(list) && /love the stream/.test(list));
  check("ytchat: a new member is an alert", /NewMember became a member/.test(list));
  await page.waitForFunction(() => (window.__mockYouTube.chatSent || []).some((x) => /Join us, Asker/.test(x)), null, { timeout: 3000 }).catch(() => {});
  check("ytchat: a command answers on YouTube", await S_(() => (window.__mockYouTube.chatSent || []).some((x) => /Join us, Asker/.test(x))));
  await page.click('.st-who[data-mid="y3"]');
  check("ytchat: a name opens the moderator's tools", await page.isVisible('[data-pact="chat-ban"][data-mid="y3"]') && await page.isVisible('[data-pact="chat-mod"][data-mid="y3"]'));
  await page.click('[data-pact="chat-reply"][data-mid="y3"]');
  await page.fill(".st-chat-in", "hi there");
  await page.press(".st-chat-in", "Enter");
  await page.waitForFunction(() => (window.__mockYouTube.chatSent || []).includes("@Asker hi there"), null, { timeout: 3000 }).catch(() => {});
  check("ytchat: a reply goes as @name", await S_(() => (window.__mockYouTube.chatSent || []).includes("@Asker hi there")));
  await page.click('.st-who[data-mid="y3"]');
  await page.click('[data-pact="chat-timeout"][data-secs="600"][data-mid="y3"]');
  await page.waitForFunction(() => window.__mockYouTube.calls.some((x) => x.startsWith("POST /youtube/v3/liveChat/bans")), null, { timeout: 3000 }).catch(() => {});
  check("ytchat: timeout asks YouTube for a 10 minute ban", await S_(() => window.__mockYouTube.calls.some((x) => x.startsWith("POST /youtube/v3/liveChat/bans"))));
  await S_(() => { window.__mockYouTube.quota = true; });
  await page.waitForFunction(() => /allowance for today is used up/.test(document.querySelector(".st-chat-list")?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
  check("ytchat: a used-up allowance says so", /allowance for today is used up/.test(await page.textContent(".st-chat-list")));
  const n = await S_(() => window.__mockYouTube.chatPolls.length);
  await sleep(11000);
  check("ytchat: and stops asking", (await S_(() => window.__mockYouTube.chatPolls.length)) === n);
  if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.SHOTS, "studio-ytchat.png") }); }
  await page.click('.st-studio [data-pact="stop"]');
  await page.click('[data-pact="studio-close"]');
  check("ytchat: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

/** A Stream page with a YouTube account and the platforms' fakes, ready to go live. */
const streamer = (browser, errors) => async (youtube = {}, more = {}) => {
  const page = await open(browser, ["stream"], errors), S_ = (f, a) => page.evaluate(f, a);
  page.setDefaultTimeout(5000);
  await S_(([youtube, more]) => {
    window.__mockYouTube = { polls: 0, key: "yt-key", up: true, refreshOk: true, title: "Mine", viewers: 3, live: true, calls: [], ...youtube };
    __stSet({ source_picked: true, encoder: "x264", camera_access: "allow", yt_title: "Mine", dests: { youtube: { on: true, key: "" } },
      youtube: { access: "a", refresh: "r", until: Date.now() + 3600000, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() }, ...more });
    plugBeforeSave(); goPage("p:stream:stream");
  }, [youtube, more]);
  await page.waitForSelector(".st-obs");
  const st = {
    page, S_,
    s: (k) => S_((k) => S.settings.plugins.stream[k], k),
    yt: (k) => S_((k) => window.__mockYouTube[k] || [], k),
    calls: (re) => S_((re) => window.__mockYouTube.calls.filter((x) => new RegExp(re).test(x)).length, re),
    until: (f, a) => page.waitForFunction(f, a).then(() => true, () => false),
    save: () => S_(() => plugBeforeSave()),
    note: () => page.textContent(".st-obs-status").catch(() => ""),
    flash: () => page.textContent("#flash").catch(() => ""),
    answer: async (a) => { const up = await st.until(() => !document.querySelector("#confirm").hidden); const text = await page.textContent("#confirm"); if (up) await page.click(`#confirm [data-c="${a}"]`); return up ? text : ""; },
    go: async () => { await page.click('.st-obs-ctl [data-pact="go"]'); },
    live: () => st.until(() => document.querySelectorAll(".st-live-site.live").length > 0),
    stop: async () => { await page.click('.st-obs-ctl [data-pact="stop"]'); await st.until(() => !GlintStudio.status().running); },
    after: async (secs) => { for (let i = 0; i < secs; i += 5) { await page.clock.fastForward(Math.min(5, secs - i) * 1000); await sleep(20); } },
    sent: () => S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1].spec.outs.map((o) => o.id).join()),
    end: () => page.context().close(),
  };
  return st;
};

/** A YouTube broadcast begins, goes on and ends as the player means it. */
async function platformsTest(browser) {
  const errors = [], fresh = streamer(browser, errors);

  let p = await fresh();
  const opened = () => p.S_(() => window.__mockCalls.filter(([c]) => c === "plugin_open").map(([, a]) => a.url));
  await act(p.page, "stream", "yt-privacy");
  await p.S_(() => { S.settings.plugins.stream.youtube = null; });
  await act(p.page, "stream", "yt-on");
  for (const b of ["yt-terms", "g-privacy", "privacy"]) { await p.page.click(`#st-pop [data-yp="${b}"]`); await sleep(50); }
  check("platforms: every legal link of the YouTube sign-in may open", (await opened()).length === 4 && !/may not reach/.test(await p.flash()), `${await opened()} | ${await p.flash()}`);
  await p.end();

  // A broadcast that is over on YouTube does not come back by itself.
  p = await fresh({ ids: ["bc1", "bc2", "bc3"] });
  await p.page.clock.install();
  await p.go(); await p.after(4); await p.live();
  await p.S_(() => { window.__mockYouTube.empty = 1; });
  await p.after(70);
  await p.save(); await p.after(4);
  check("platforms: one empty answer from YouTube is not the end of the stream", (await p.yt("inserts")).length === 1 && (await p.s("yt_open")) === "bc1" && !/has ended/.test(await p.note()), JSON.stringify([(await p.yt("inserts")).length, await p.s("yt_open"), await p.note()]));
  await p.S_(() => { window.__mockYouTube.live = false; });
  await p.after(70);
  await p.save(); await p.save(); await p.after(130);
  check("platforms: a stream ended on YouTube makes no new one", (await p.yt("inserts")).length === 1, JSON.stringify(await p.yt("inserts")));
  check("platforms: and Glint says so", /YouTube has ended this stream/.test(await p.note()) && (await p.page.$$(".st-live-site.bad")).length === 1 && !/kbps/.test(await p.page.textContent(".st-live-site")), await p.note());
  await p.S_(() => { window.__mockYouTube.live = true; });
  await jsClick(p.page, '[data-pact="yt-new"]');
  await sleep(50); await p.after(4);
  const anew = await p.S_(() => (window.__mockLiveUpdates || []).slice(-1)[0]?.outs?.map((o) => [o.id, o.again]).join());
  check("platforms: a new one starts when the player says so, and the video starts anew for it", (await p.yt("inserts")).length === 2 && (await p.s("yt_open")) === "bc2" && (await p.s("yt_ends")).join() === "bc1" && anew === "youtube,1" && !/has ended/.test(await p.note()), JSON.stringify([(await p.yt("inserts")).length, await p.s("yt_open"), await p.s("yt_ends"), anew]));
  await p.end();

  p = await fresh({ waits: true });
  await p.page.clock.install();
  await p.go(); await p.after(4); await p.live();
  await p.after(130);
  check("platforms: a broadcast that YouTube does not start is told", /has not started this stream yet/.test(await p.note()) && !!(await p.page.$('[data-pact="yt-studio"]')), await p.note());
  await jsClick(p.page, '[data-pact="yt-studio"]');
  check("platforms: with a way to it in YouTube Studio", (await p.S_(() => window.__mockCalls.filter(([c]) => c === "plugin_open").pop()?.[1].url)) === "https://studio.youtube.com/video/dQw4w9WgXcQ/livestreaming" && !/may not reach/.test(await p.flash()));
  await p.S_(() => { window.__mockYouTube.waits = false; });
  await p.after(70);
  check("platforms: until it has", !/has not started/.test(await p.note()));
  await p.end();

  // The plugin starts anew in the middle of a stream, and the next save makes no second broadcast.
  p = await fresh({ ids: ["bc1", "bc2"] });
  await p.go(); await p.live();
  await again(p.page, "stream");
  await sleep(300); await p.save(); await sleep(300);
  check("platforms: a page that opens in the middle of a stream goes on with its broadcast", (await p.yt("inserts")).length === 1 && (await p.s("yt_open")) === "bc1", JSON.stringify([await p.yt("inserts"), await p.s("yt_open")]));
  await p.end();

  // YouTube joins a stream that runs: it gets the video only once the broadcast is made.
  p = await fresh({}, { yt_privacy: "private", dests: { twitch: { on: true, key: "live_1" }, youtube: { on: false, key: "" } } });
  await p.go(); await p.live();
  await p.S_(() => {
    const own = PLUG.defs.get("stream").ctx, http = own.http;
    own.http = async (r) => { if (r.method === "POST" && r.url.includes("liveBroadcasts?")) await new Promise((next) => { window.__made = next; }); return http(r); };
    S.settings.plugins.stream.dests.youtube.on = true; plugBeforeSave();
  });
  await sleep(300);
  const outs = () => p.S_(() => (window.__mockLiveUpdates || []).filter((u) => u.outs).slice(-1)[0].outs.map((o) => o.id).join());
  const early = await outs();
  await p.S_(() => window.__made());
  await sleep(300);
  check("platforms: YouTube gets no video before its broadcast is made", early === "twitch" && (await outs()) === "twitch,youtube" && (await p.yt("inserts"))[0].status.privacyStatus === "private", `${early} | ${await outs()}`);
  await p.stop();
  await p.end();

  // A broadcast that cannot be ended is told, and Glint keeps at it.
  p = await fresh({ moveFails: 503 });
  await p.page.clock.install();
  await p.go(); await p.after(4); await p.live();
  await p.stop();
  await p.after(15);
  check("platforms: a broadcast that stays open is told", /still shows your stream as open/.test(await p.note()) && !!(await p.page.$('[data-pact="yt-studio"]')), await p.note());
  await p.after(300);
  const tries = (await p.yt("moves")).length;
  await p.after(620);
  check("platforms: and tried again every ten minutes", tries === 8 && (await p.yt("moves")).length === 9, `${tries} ${(await p.yt("moves")).length}`);
  await p.S_(() => { window.__mockYouTube.moveFails = 0; });
  await p.after(620);
  check("platforms: until it is over", !(await p.s("yt_ends")).length && !/still shows/.test(await p.note()), await p.note());
  await p.end();
  p = await fresh({}, { yt_ends: ["bc7"], youtube: { expired: true } });
  await again(p.page, "stream");
  await sleep(300);
  const alone = await p.note();
  if (process.env.SHOTS) await p.page.screenshot({ path: path.join(process.env.SHOTS, "stream-yt-open.png") });
  await jsClick(p.page, '[data-pact="yt-ended"]');
  check("platforms: without an account the player ends it on YouTube", /End it in YouTube Studio/.test(alone) && !/still shows/.test(await p.note()) && !(await p.s("yt_ends")).length, alone);
  await p.end();

  check("platforms: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}

/** Going live on YouTube when YouTube's API cannot be asked. */
async function byKeyTest(browser) {
  const errors = [], fresh = streamer(browser, errors);
  let p;
  // Going live does not depend on YouTube's allowance.
  for (const [why, youtube, more] of [["the allowance is used up", { quota: "all" }], ["YouTube has a fault", { insertFails: 503 }], ["Glint's server does not answer", { up: false }, { youtube: { access: "a", refresh: "r", until: 0, id: "UC1", name: "Mia", key: "yt-key", stream: "st1", read: Date.now() } }]]) {
    p = await fresh(youtube, more);
    await p.go();
    const text = await p.answer("yes");
    await p.live();
    const spec = await p.S_(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1].spec.outs.map((o) => [o.id, o.key]).join());
    check(`platforms: when ${why} it asks, and goes live with the stream key`, /ones set on YouTube/.test(text) && spec === "youtube,yt-key" && (await p.S_(() => GlintStudio.status().running)), `${text} | ${spec}`);
    if (youtube.quota) check("platforms: and says plainly that the allowance is used up", /allowance for today is used up/.test(text) && !/<a|quota/.test(text), text);
    await p.S_(() => { window.__mockYouTube.quota = ""; window.__mockYouTube.insertFails = 0; window.__mockYouTube.up = true; });
    await p.save(); await sleep(300);
    check(`platforms: when ${why} no broadcast is made later on`, (await p.calls("POST .*liveBroadcasts")) <= 1 && !(await p.s("yt_open")), String(await p.calls("POST .*liveBroadcasts")));
    await p.end();
  }
  p = await fresh({ quota: "all" }, { dests: { twitch: { on: true, key: "live_1" }, youtube: { on: true, key: "" } } });
  await p.go(); await p.answer("no"); await p.live();
  check("platforms: a no leaves only YouTube out", (await p.sent()) === "twitch" && /allowance for today is used up/.test(await p.flash()), await p.flash());
  await p.end();
  // A broadcast that YouTube has ended, while its API cannot make the next one.
  const over = async (youtube) => {
    p = await fresh({ ids: ["bc1", "bc2"], ...youtube });
    await p.page.clock.install();
    await p.go(); await p.after(4); await p.live();
    await p.S_(() => { window.__mockYouTube.live = false; });
    await p.after(130);
  };
  await over();
  await p.S_(() => { window.__mockYouTube.quota = "all"; });
  await jsClick(p.page, '[data-pact="yt-new"]');
  await p.answer("yes"); await sleep(50); await p.after(4); await p.save(); await p.after(4);
  const anew = await p.S_(() => (window.__mockLiveUpdates || []).flatMap((u) => u.outs || []).filter((o) => o.again).map((o) => `${o.id},${o.again}`).join(" "));
  check("platforms: a new start by the stream key starts the video anew and counts as live", anew === "youtube,1" && !/has ended/.test(await p.note()) && !(await p.page.$(".st-live-site.bad")), `${anew} | ${await p.note()}`);
  check("platforms: and does not hold on to the broadcast that has ended", !(await p.s("yt_open")), await p.s("yt_open"));
  await p.end();
  await over();
  await p.S_(() => {
    window.__mockYouTube.live = true;
    const own = PLUG.defs.get("stream").ctx, http = own.http;
    own.http = async (r) => { if (r.method === "POST" && r.url.includes("liveBroadcasts?")) await new Promise((next) => { window.__made = next; }); return http(r); };
  });
  await jsClick(p.page, '[data-pact="yt-new"]');
  await p.until(() => !!window.__made);
  await p.S_(() => { S.settings.plugins.stream.dests.youtube.on = false; plugBeforeSave(); });
  await p.after(4);
  await p.S_(() => window.__made());
  await p.after(8);
  check("platforms: YouTube switched off while its new broadcast is made ends a stream that has no other place", await p.S_(() => !GlintStudio.status().running));
  await p.end();
  // Beside another platform the stream goes on, and YouTube switched on again gets a broadcast of its own.
  p = await fresh({ ids: ["bc1", "bc2", "bc3"] }, { dests: { twitch: { on: true, key: "live_1" }, youtube: { on: true, key: "" } } });
  await p.page.clock.install();
  await p.go(); await p.after(4); await p.live();
  await p.S_(() => { window.__mockYouTube.live = false; });
  await p.after(130);
  await p.S_(() => {
    window.__mockYouTube.live = true;
    const own = PLUG.defs.get("stream").ctx, http = own.http;
    own.http = async (r) => { if (r.method === "POST" && r.url.includes("liveBroadcasts?")) await new Promise((next) => { window.__made = next; }); return http(r); };
  });
  await jsClick(p.page, '[data-pact="yt-new"]');
  await p.until(() => !!window.__made);
  await p.S_(() => { S.settings.plugins.stream.dests.youtube.on = false; plugBeforeSave(); });
  await p.after(4);
  await p.S_(() => { const go = window.__made; window.__made = null; go(); });
  await p.after(4);
  await p.S_(() => { S.settings.plugins.stream.dests.youtube.on = true; plugBeforeSave(); });
  await p.until(() => !!window.__made);
  await p.after(4);
  const early = await p.S_(() => (window.__mockLiveUpdates || []).filter((u) => u.outs).slice(-1)[0].outs.map((o) => o.id).join());
  await p.S_(() => window.__made && window.__made());
  await p.after(8);
  const both = await p.S_(() => (window.__mockLiveUpdates || []).filter((u) => u.outs).slice(-1)[0].outs.map((o) => o.id).join());
  check("platforms: YouTube switched off and on again beside another platform gets no video before its own broadcast", early === "twitch" && both === "twitch,youtube", `${early} | ${both}`);
  await p.end();
  p = await fresh({ insertFails: true });
  await p.go(); await sleep(500);
  check("platforms: a channel that may not stream is not asked about its key", (await p.S_(() => document.querySelector("#confirm").hidden && !GlintStudio.status().running)) && /not enabled for live streaming/.test(await p.flash()), await p.flash());
  await p.end();
  p = await fresh({ quota: "all" });
  await p.S_(() => { document.hasFocus = () => false; });
  await p.go(); await sleep(500);
  check("platforms: with nobody there to ask it does not go live with other settings", await p.S_(() => document.querySelector("#confirm").hidden && !GlintStudio.status().running));
  await p.end();

  p = await fresh();
  await p.page.clock.install();
  await p.go(); await p.after(4); await p.live();
  const looks = async (secs) => { const n = await p.calls("GET .*/videos"); await p.after(secs); return (await p.calls("GET .*/videos")) - n; };
  const inSight = await looks(600);
  await p.S_(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }));
  const hidden = await looks(1200);
  check("platforms: YouTube is asked about the stream once a minute, and every five while nobody sees it", inSight >= 8 && inSight <= 10 && hidden >= 3 && hidden <= 4, `${inSight} ${hidden}`);
  await p.end();
  check("platforms: no errors by the key", !errors.length, errors.slice(0, 3).join(" | "));
}

/** The day's YouTube allowance, which all of Glint's users share. */
async function allowanceTest(browser) {
  const errors = [], fresh = streamer(browser, errors);
  const talk = async (p, text, more = {}) => p.S_(([text, more]) => window.__mockYtChat([{ id: "t" + Math.random(), snippet: { type: "textMessageEvent", textMessageDetails: { messageText: text } }, authorDetails: { channelId: "UCv", displayName: "Viewer", ...more } }]), [text, more]);
  const polls = async (p, secs) => { const n = (await p.yt("chatPolls")).length; await p.after(secs); return (await p.yt("chatPolls")).length - n; };
  const box = (p) => p.page.$$eval(".st-chat-list", (els) => els.map((e) => e.textContent).join());
  let q = await fresh({}, { yt_chat: true });
  await q.page.clock.install(); await act(q.page, "stream", "chat-retry"); // its timers from before are real ones
  await q.go(); await q.after(4); await q.live();
  const first = await polls(q, 100);
  await q.S_(() => { S.settings.plugins.stream.yt_units.used = 1600; });
  await q.after(60);
  const last = await polls(q, 600);
  check("allowance: the chat is read every 10 seconds at first, and once a minute in the last quarter of the share", first >= 7 && first <= 11 && last >= 8 && last <= 11, `${first} ${last}`);
  const again_ = (await q.yt("chatPolls")).length;
  await act(q.page, "stream", "chat-retry"); await act(q.page, "stream", "chat-retry");
  await q.after(10);
  check("allowance: a chat that starts again asks no sooner and goes on where it was", (await q.yt("chatPolls")).length === again_ && !(await q.yt("chatPages")).slice(1).includes(""), JSON.stringify((await q.yt("chatPages")).slice(-3)));
  await q.S_(() => { window.__mockYouTube.chatWait = 120000; S.settings.plugins.stream.yt_units.used = 0; });
  await q.after(30);
  check("allowance: never sooner than YouTube says", (await polls(q, 80)) === 0);
  await q.S_(() => { window.__mockYouTube.chatWait = 0; });
  await q.after(130);
  await q.S_(() => { S.settings.plugins.stream.yt_units.used = 2000; });
  await q.after(30);
  const end = await polls(q, 300), said = await box(q);
  check("allowance: at the end of its share the chat stops and says so", end === 0 && /YouTube chat limit for today is reached/.test(said), `${end} ${said}`);
  await jsClick(q.page, '[data-pact="yt-pop"]');
  check("allowance: YouTube's own chat is one click away", (await q.S_(() => window.__mockCalls.filter(([c]) => c === "plugin_open").pop()?.[1].url)) === "https://www.youtube.com/live_chat?is_popout=1&v=dQw4w9WgXcQ" && !/may not reach/.test(await q.flash()));
  check("allowance: the stream goes on without its chat", await q.S_(() => GlintStudio.status().running));
  await q.S_(() => { S.settings.plugins.stream.yt_units.day = "2020-01-01"; });
  await act(q.page, "stream", "chat-retry");
  check("allowance: and the next day it is back", (await polls(q, 30)) >= 2);
  await q.end();

  q = await fresh({ chatUnits: [500, 0] }, { yt_chat: true });
  await q.page.clock.install(); await act(q.page, "stream", "chat-retry");
  await q.go(); await q.after(4); await q.live(); await q.after(20);
  const asks = (await q.yt("chatAsks")).length, u = await q.s("yt_units");
  await q.S_(() => { S.settings.plugins.stream.yt_units.used = 500; });
  await q.after(60);
  check("allowance: Glint's server hands out the units, and its no stops the chat", asks === 1 && u.got === 500 && (await q.yt("chatAsks")).length === 2 && (await polls(q, 120)) === 0 && /chat limit for today is reached/.test(await box(q)), JSON.stringify([asks, u, await box(q)]));
  await q.end();

  q = await fresh({ chatOver: true }, { yt_chat: true });
  await q.page.clock.install(); await act(q.page, "stream", "chat-retry");
  await q.go(); await q.after(4); await q.live(); await q.after(20);
  const ended = await box(q);
  await q.stop();
  await q.S_(() => { window.__mockYouTube.chatOver = false; });
  await talk(q, "hello again");
  await q.go(); await q.after(4); await q.live(); await q.after(20);
  check("allowance: the next stream reads its own chat after the last one's ended", /YouTube chat has ended/.test(ended) && /hello again/.test(await box(q)), `${ended} | ${await box(q)}`);
  await q.end();

  // Nobody shows the chat: nothing is asked. What the stream itself needs is read once a minute.
  q = await fresh({}, { yt_chat: true });
  await q.page.clock.install(); await act(q.page, "stream", "chat-retry");
  await q.go(); await q.after(4); await q.live(); await q.after(20);
  await q.S_(() => goPage("library"));
  await q.after(10);
  const away = await polls(q, 600);
  await talk(q, "!clip", { isChatModerator: true }); await talk(q, "still here");
  await q.S_(() => goPage("p:stream:stream"));
  await q.after(15);
  check("allowance: nobody shows the chat, nobody asks YouTube", away === 0, String(away));
  check("allowance: shown again it has what was missed, and does nothing for an old command", /still here/.test(await box(q)) && !(await q.S_(() => (window.__mockClipNow || []).length)), await box(q));
  await q.S_(() => { S.settings.plugins.stream.commands = [{ cmd: "discord", reply: "Join us" }]; goPage("library"); });
  await q.after(60);
  const needed = await polls(q, 600);
  await talk(q, "!discord");
  await q.after(65);
  check("allowance: a command is still answered then, with one look a minute", needed >= 8 && needed <= 10 && (await q.yt("chatSent")).includes("Join us"), `${needed} ${await q.yt("chatSent")}`);
  await q.end();

  check("allowance: no errors", !errors.length, errors.slice(0, 3).join(" | "));
}

/** Chats and sign-ins when the platforms, or the viewers, do not behave. */
async function chatFaultsTest(browser) {
  const errors = [], fresh = streamer(browser, errors);
  const twitch = { twitch: { access: "acc", refresh: "ref", id: "999", login: "novakay", name: "NovaKay", key: "live_1", scope: "user:read:chat user:write:chat moderator:manage:banned_users moderator:manage:chat_messages channel:manage:moderators channel:manage:broadcast" }, youtube: null, dests: { twitch: { on: true, key: "" }, youtube: { on: false, key: "" } } };
  const tw = (p, k) => p.S_((k) => (window.__mockTwitch || {})[k] || [], k);
  const state = (p) => p.page.$$eval(".st-chat-list", (els) => els.map((e) => e.textContent).join());

  let p = await fresh({}, { ...twitch, commands: [] });
  await p.until(() => (window.__mockTwitch?.subs || []).length >= 11);
  const says = (text, badges = []) => p.S_(([text, badges]) => window.__mockChat({ message_id: "m" + Math.random(), chatter_user_id: "5", chatter_user_login: "v", chatter_user_name: "V", badges: badges.map((set_id) => ({ set_id })), message: { text } }), [text, badges]);
  const sent = (re) => p.S_((re) => (window.__mockTwitch.bodies || []).filter(([u, b]) => u.includes("chat/messages") && new RegExp(re).test(b.message)).length, re);
  for (const w of ["!commands", "!title", "!game"]) for (let i = 0; i < 10; i++) await says(w);
  await sleep(400);
  const answers = [await sent("No commands yet"), await sent("^Title:"), await sent("^Category:")];
  check("chat: a viewer who repeats !commands, !title and !game gets one answer to each", answers.join() === "1,1,1", answers.join());
  await says("!commands add !one 1", ["moderator"]); await says("!commands add !two 2", ["moderator"]);
  await sleep(300);
  check("chat: a moderator is not held up by it", (await p.s("commands")).map((x) => x.cmd).join() === "!one,!two", JSON.stringify(await p.s("commands")));
  await p.end();

  for (const fail of [503, 429, 400]) {
    p = await fresh({}, { twitch: null, youtube: null, dests: twitch.dests });
    await p.S_(([fail, tw]) => { window.__mockTwitch = { polls: 0, key: "live_1", refreshOk: true, subFails: [fail] }; Object.assign(S.settings.plugins.stream, { twitch: tw }); plugBeforeSave(); render(); }, [fail, twitch.twitch]);
    await p.until(() => (window.__mockTwitch.subs || []).length >= 11);
    check(`chat: Twitch's chat comes back by itself after a ${fail}`, (await tw(p, "subs")).includes("channel.follow") && !/Try again/.test(await state(p)), `${(await tw(p, "subs")).length} ${await state(p)}`);
    await p.end();
  }
  p = await fresh({}, { twitch: null, youtube: null, dests: twitch.dests });
  await p.S_((tw) => { window.__mockTwitch = { polls: 0, key: "live_1", refreshOk: true, subFails: [403] }; Object.assign(S.settings.plugins.stream, { twitch: tw }); plugBeforeSave(); render(); }, twitch.twitch);
  await sleep(600);
  check("chat: a refusal of the account is told", /Twitch did not open the chat: Not now/.test(await state(p)) && (await tw(p, "chatAsks")).length === 1, await state(p));
  await p.end();
  // The answer for a connection that is gone comes after the next one is open.
  p = await fresh({}, { twitch: null, youtube: null, dests: twitch.dests });
  await p.S_((tw) => { window.__mockTwitch = { polls: 0, key: "live_1", refreshOk: true, subFails: [403], subSlow: 1800 }; Object.assign(S.settings.plugins.stream, { twitch: tw }); plugBeforeSave(); render(); }, twitch.twitch);
  await p.until(() => (window.__mockTwitch.chatAsks || []).length === 1);
  await p.S_(() => window.__mockChatDrop());
  await p.until(() => (window.__mockTwitch.subs || []).length >= 11);
  await sleep(1500);
  check("chat: a late answer for a lost connection does no harm to the new one", (await p.S_(() => window.__mockChatSockets.length)) === 1 && !/Try again/.test(await state(p)), await state(p));
  await p.end();

  p = await fresh({}, { youtube: null, dests: { youtube: { on: false, key: "" } } });
  await p.S_(() => { window.__mockKickRoomFails = 1; S.settings.plugins.stream.dests.kick = { on: true, key: "sk_1", channel: "novakay" }; plugBeforeSave(); render(); render(); });
  await p.until(() => window.__mockKickSockets.some((ws) => ws.subs.length));
  await sleep(300);
  check("chat: Kick's chat comes back by itself too, with one connection", (await p.S_(() => window.__mockKickSockets.length)) === 1 && !/Try again/.test(await state(p)) && (await p.S_(() => window.__mockKickRooms)) === 2, `${await p.S_(() => [window.__mockKickSockets.length, window.__mockKickRooms])} ${await state(p)}`);
  await p.S_(() => { S.settings.plugins.stream.dests.kick.channel = "nobody"; plugBeforeSave(); render(); });
  await sleep(500);
  check("chat: a Kick channel that does not exist is told", /Kick has no channel called nobody/.test(await state(p)), await state(p));
  await p.end();

  // Disconnect in the middle of a renewal.
  const kick = { access: "a", refresh: "r", until: 0, id: "7001", name: "NovaKay", slug: "novakay" };
  p = await fresh({}, { kick, dests: { youtube: { on: false, key: "" }, kick: { on: false, key: "" } } });
  const late = await p.S_(async () => {
    const own = PLUG.defs.get("stream").ctx, http = own.http, wait = (ms) => new Promise((next) => setTimeout(next, ms)), s = S.settings.plugins.stream;
    own.http = async (r) => { if (/\/(yt|kick)\/token$/.test(r.url)) await wait(200); return http(r); };
    s.youtube.until = 0;
    const press = (name) => PLUG.defs.get("stream").def.onAct(name, document.createElement("button"), own);
    PLUG.defs.get("stream").def.start(own); // renews YouTube's
    s.kk_title = "Hi";
    const el = document.createElement("button"); el.dataset.site = "kick";
    PLUG.defs.get("stream").def.onAct("info-send", el, own); // and Kick's
    await wait(50);
    press("yt-off"); press("kk-off");
    await wait(600);
    own.http = http;
    return { yt: s.youtube, kick: s.kick, revoked: window.__mockKickRevoked };
  }).catch((e) => ({ error: e.message }));
  check("sign-in: disconnected during a renewal stays disconnected", late.yt === null && late.kick === null && (late.revoked || []).join() === "a,kacc1", JSON.stringify(late));
  await p.end();
  for (const [error, stays] of [["invalid_client", true], ["invalid_grant", false]]) {
    p = await fresh({}, { kick, kk_title: "Hi", dests: { youtube: { on: false, key: "" }, kick: { on: true, key: "sk_1" } } });
    await p.S_((error) => { window.__mockKickRefuses = error; }, error);
    await act(p.page, "stream", "info-send", { site: "kick" });
    await sleep(300);
    check(`sign-in: ${error} from Kick ${stays ? "is about Glint's server, and the account stays" : "ends the sign-in"}`, !!(await p.s("kick")).refresh === stays, JSON.stringify(await p.s("kick")));
    await p.end();
  }

  p = await fresh({}, { ...twitch, dests: { twitch: { on: true, key: "live_1" }, youtube: { on: false, key: "" } } });
  await p.S_(() => { S.settings.plugins.recording.bitrate = 15000; render(); });
  await stSettings(p.page, "stream");
  const over = await p.page.textContent(".st-set-pane");
  if (process.env.SHOTS) await p.page.screenshot({ path: path.join(process.env.SHOTS, "stream-bitrate.png") });
  await jsClick(p.page, '[data-pact="bitrate-twitch"]');
  const now = await p.page.textContent(".st-set-pane");
  check("bitrate: more than Twitch recommends is told, with a button that sets it", /Twitch recommends up to 6000 kbps\. You send 15000/.test(over) && !/Twitch recommends/.test(now) && (await p.S_(() => S.settings.plugins.recording.bitrate)) === 6000, now.slice(0, 200));
  await p.S_(() => { S.settings.plugins.recording.bitrate = 15000; Object.assign(S.settings.plugins.stream.dests, { twitch: { on: false, key: "live_1" }, kick: { on: true, key: "sk_1" }, custom: { on: true, url: "rtmp://a/b", key: "" } }); plugBeforeSave(); render(); });
  const without = await p.page.textContent(".st-set-pane");
  check("bitrate: without Twitch it is not, and the upload is counted with the real one", !/Twitch recommends/.test(without) && /about 30\.3 Mbps/.test(without), without.slice(0, 300));
  await p.end();

  check("chat: no errors with faults", !errors.length, errors.slice(0, 3).join(" | "));
}

async function keystrokes(browser) {
  const errors = [];
  const page = await open(browser, ["keystrokes"], errors);
  const starts = () => page.evaluate(() => window.__mockCalls.filter(([c]) => c === "inputview_start").map(([, a]) => a));
  const ks = () => page.evaluate(() => S.settings.plugins.keystrokes);
  const view = () => page.evaluate(() => window.__mockInputView || { on: false });
  await page.evaluate(() => goPage("p:keystrokes:keystrokes"));
  await page.waitForSelector(".ks-shown span", { timeout: 10000 }).catch(() => {});
  const shown = await page.$$eval(".ks-shown span", (els) => els.map((e) => e.textContent));
  check("keystrokes: the page lists what the layout shows", ["W", "A", "S", "D", "LEFT SHIFT", "SPACE", "Mouse buttons", "Mouse wheel", "Mouse movement"].every((k) => shown.includes(k)) && shown.length === 20, shown.join(" "));
  check("keystrokes: hidden until asked", (await page.textContent(".ks-state")) === "Hidden" && (await starts()).length === 0 && !(await view()).on);
  await jsClick(page, '.plug-page [data-pact="toggle"]');
  await page.waitForFunction(() => window.__mockInputView?.on, null, { timeout: 10000 }).catch(() => {});
  const first = (await starts())[0] || {};
  const url = new URL(first.spec?.url || "https://x.invalid/");
  check("keystrokes: show asks for the overlay's own page", first.plugin === "keystrokes" && url.origin === "https://overlay.girlglock.com" && !url.hash, first.spec?.url?.slice(0, 60));
  check("keystrokes: without a packed part, an address or a token of the link's own", !url.searchParams.has("cfg") && !url.searchParams.has("ws") && !url.searchParams.has("wsauth") && url.searchParams.get("key_active_bg_color") === "47bd61" && JSON.parse(url.searchParams.get("keyLayout")).length === 22);
  check("keystrokes: only the layout's keys and mouse parts", JSON.stringify(first.spec.keys) === "[9,32,49,50,51,52,65,68,69,70,81,82,83,87,160,162,164]" && JSON.stringify(first.spec.buttons) === "[1,2]" && first.spec.moves === true && first.spec.wheel === true, JSON.stringify(first.spec.keys));
  await page.waitForFunction(() => document.querySelector(".ks-state")?.textContent === "Showing", null, { timeout: 5000 }).catch(() => {});
  const s1 = await ks();
  check("keystrokes: the page says it shows, and it is kept for Glint's start", (await page.textContent(".ks-state")) === "Showing" && /Hide overlay/.test(await page.textContent('.plug-page [data-pact="toggle"]')) && s1.on === true && s1.inputview?.on === true && s1.inputview.spec.url === first.spec.url);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "keystrokes-page.png") });
  await jsClick(page, '.plug-page [data-pact="move"]');
  await page.waitForFunction(() => window.__mockInputView?.editing, null, { timeout: 5000 }).catch(() => {});
  check("keystrokes: Move puts the overlay in its frame", (await view()).editing === true && /Done/.test(await page.textContent('.plug-page [data-pact="move"]')) && (await page.textContent(".ks-state")) === "Being moved");
  await page.evaluate(() => { window.__mockInputMove = { x: -800, y: 120, width: 900, height: 380 }; });
  await jsClick(page, '.plug-page [data-pact="move"]');
  await page.waitForFunction(() => S.settings.plugins.keystrokes.x === -800, null, { timeout: 5000 }).catch(() => {});
  await sleep(700);
  const s2 = await ks();
  check("keystrokes: Done keeps where it was left", s2.x === -800 && s2.y === 120 && s2.width === 900 && s2.height === 380 && s2.inputview.spec.x === -800 && s2.inputview.spec.width === 900 && !(await view()).editing);
  check("keystrokes: and does not show it anew", (await starts()).length === 1, String((await starts()).length));
  await page.evaluate(() => { const el = document.querySelector('.plug-page input[data-set="plugins.keystrokes.size"]'); el.value = "150"; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForFunction(() => window.__mockCalls.filter(([c]) => c === "inputview_start").length === 2, null, { timeout: 5000 }).catch(() => {});
  const second = (await starts())[1]?.spec || {};
  check("keystrokes: Size draws the page larger in a window of the same shape", second.zoom === 1.5 && second.width === 1350 && second.height === 570 && second.x === -800, JSON.stringify([second.zoom, second.width, second.height, second.x]));
  await page.evaluate(() => { const el = document.querySelector('.plug-page input[data-set="plugins.keystrokes.opacity"]'); el.value = "60"; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForFunction(() => window.__mockCalls.filter(([c]) => c === "inputview_start").length === 3, null, { timeout: 5000 }).catch(() => {});
  check("keystrokes: Opacity too", (await starts())[2]?.spec?.opacity === 0.6);
  const link = (v) => page.evaluate((v) => { const el = document.querySelector('.plug-page input[data-set="plugins.keystrokes.link"]'); el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); }, v);
  await link("https://example.com/?cfg=abc");
  await page.waitForSelector(".plug-page .note.bad", { timeout: 5000 }).catch(() => {});
  check("keystrokes: a link from another site is refused", /overlay\.girlglock\.com/.test((await page.textContent(".plug-page .note.bad").catch(() => "")) || "") && !(await view()).on && (await starts()).length === 3 && (await ks()).inputview.on === false);
  await jsClick(page, '.plug-page [data-pact="default"]');
  await page.waitForFunction(() => window.__mockInputView?.on, null, { timeout: 5000 }).catch(() => {});
  await sleep(700);
  const s3 = await ks();
  check("keystrokes: Restore brings the default layout back", (await view()).on && /^https:\/\/overlay\.girlglock\.com\/\?cfg=/.test(s3.link) && s3.inputview.on === true && (await page.locator(".plug-page .note.bad").count()) === 0);
  await jsClick(page, '.plug-page [data-pact="configure"]');
  await jsClick(page, '.plug-page [data-pact="project"]');
  await sleep(200);
  const opened = await page.evaluate(() => window.__mockCalls.filter(([c]) => c === "plugin_open").map(([, a]) => a.url));
  check("keystrokes: the configurator opens with this layout, the credit opens girlglock's project", opened.length === 2 && opened[0] === s3.link && opened[1] === "https://github.com/girlglock/input-overlay" && ALL.keystrokes.manifest.hosts.includes(new URL(opened[0]).hostname) && ALL.keystrokes.manifest.hosts.includes("github.com"), opened.join(" ").slice(0, 80));
  check("keystrokes: the credit is on the page", /girlglock/.test(await page.textContent(".ks-credit")) && /GPL-3\.0/.test(await page.textContent(".ks-credit")));
  await page.evaluate(() => { const p = PLUG.defs.get("keystrokes"); p.def.actions.toggle(p.ctx, {}); });
  await page.waitForFunction(() => !window.__mockInputView?.on, null, { timeout: 5000 }).catch(() => {});
  await sleep(300);
  const s4 = await ks();
  check("keystrokes: the keybind hides it, and it stays hidden at Glint's next start", !(await view()).on && s4.on === false && s4.inputview.on === false && ALL.keystrokes.manifest.actions.some((a) => a.id === "toggle" && !a.process));
  await page.evaluate(() => { const p = PLUG.defs.get("keystrokes"); p.def.actions.toggle(p.ctx, {}); });
  await page.waitForFunction(() => window.__mockInputView?.on, null, { timeout: 5000 }).catch(() => {});
  check("keystrokes: and shows it again", (await view()).on && (await ks()).on === true);
  await jsClick(page, '.plug-page [data-pact="reset"]');
  await page.waitForFunction(() => S.settings.plugins.keystrokes.x === null, null, { timeout: 5000 }).catch(() => {});
  await sleep(700);
  const last = (await starts()).pop()?.spec || {};
  check("keystrokes: Reset forgets the place and the size", last.x === null && last.y === null && last.width > 600 * 1.5 && last.zoom === 1.5, JSON.stringify([last.x, last.width]));
  for (const code of ["ko", "el"]) {
    const missing = Object.keys(ALL.keystrokes.js.match(/lang: \{/) ? {} : { x: 1 });
    const texts = [...ALL.keystrokes.js.split("\n  lang: {")[0].matchAll(/(?<![\w$.])t\("((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`));
    const dict = await page.evaluate((code) => window.GLINT_LANGS[code]?.dict || {}, code);
    const none = [...new Set([...texts, ALL.keystrokes.manifest.description, ALL.keystrokes.manifest.name, ...ALL.keystrokes.manifest.actions.map((a) => a.label)])].filter((k) => !(k in dict) || !dict[k]);
    check(`keystrokes: every text has its ${code} wording`, texts.length > 30 && none.length === 0 && missing.length === 0, none.slice(0, 3).join(" | "));
  }
  check("keystrokes: no errors in the page", errors.length === 0, errors.slice(0, 2).join(" | "));
  await page.context().close();
}

async function linux(browser) {
  const errors = [];
  const page = await open(browser, ["subtitles", "stream"], errors, LINUX_UA);
  await editor(page, "c2", "overlays");
  await page.waitForSelector('.e-plug[data-plugin="subtitles"] .small', { state: "attached", timeout: 15000 });
  check("linux: subtitles say they need Windows, with no make button", /needs Windows/.test(await page.textContent('.e-plug[data-plugin="subtitles"]')) && !(await page.$('.e-plug[data-plugin="subtitles"] [data-pact="make"]')));
  check("linux: subtitles download nothing", !(await page.evaluate(() => window.__mockCalls.some(([c]) => c === "plugin_dl_get"))));
  await page.evaluate(() => { closeClip?.(); });
  await page.evaluate(() => { __stSrc().push({ id: "cam-x", type: "camera", device: "Logitech C920", x: 0.7, y: 0.7, w: 0.25, h: 0.25, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true }); S.settings.plugins.stream.dests = { twitch: { on: true, key: "k" } }; S.settings.plugins.recording.source_picked = true; goPage("p:stream:stream"); });
  await page.waitForSelector(".st-stage");
  check("linux: stream offers no camera button", !(await page.$('[data-pact="cam-add"]')));
  check("linux: a camera box says cameras need Windows", /Cameras need Windows/.test(await page.textContent(".st-stage")));
  await page.click('.st-obs-ctl [data-pact="go"]');
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"), null, { timeout: 5000 }).catch(() => {});
  const spec = await page.evaluate(() => window.__mockCalls.filter(([c]) => c === "plugin_live_start").pop()?.[1]?.spec);
  check("linux: the stream goes live without the camera", !!spec && !spec.feed.join(" ").includes("dshow"));
  await page.click('.st-obs-ctl [data-pact="stop"]').catch(() => {});
  check("linux: no errors", !errors.length, errors.slice(0, 3).join(" | "));
  await page.context().close();
}

async function cost(browser, id, pageId) {
  const errors = [];
  const page = await open(browser, [id], errors);
  await page.evaluate(() => {
    const st = (window.__cost = { timers: 0 });
    const wrap = (name) => { const f = window[name]; window[name] = (fn, ms, ...a) => f((...x) => { st.timers++; return typeof fn === "function" ? fn(...x) : undefined; }, ms, ...a); };
    wrap("setTimeout"); wrap("setInterval");
  });
  if (pageId) await page.evaluate((p) => goPage(p), pageId);
  else await page.evaluate(() => goPage("clips"));
  await sleep(2000);
  const run = async (hidden) => {
    if (hidden) await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
    const n0 = await page.evaluate(() => [window.__mockCalls.length, window.__cost.timers]);
    await sleep(20000);
    return page.evaluate(([c, tm]) => { const calls = {}; for (const [k] of window.__mockCalls.slice(c)) calls[k] = (calls[k] || 0) + 1; return { calls, timers: window.__cost.timers - tm }; }, n0);
  };
  const shown = await run(false), hidden = await run(true);
  console.log(`COST ${id}${pageId ? " (its page open)" : ""}: shown ${JSON.stringify(shown)}  hidden ${JSON.stringify(hidden)}`);
  await page.context().close();
}

const FADER = (key) => DOCK("mixer", ` input[type="range"][data-set$="mix.${key}"], .st-dk-area > [data-dock="mixer"] input[data-fader$="mix.${key}"]`);
/** Drags a slider from where its knob is to `to` (0 to 1 of its way); `half` runs on the way, while the button is down. */
async function dragFader(page, win, sel_, to, half) {
  const el = win.locator(sel_).first();
  let b = null;
  // A redraw can take the slider away between finding and measuring it.
  for (let i = 0; i < 20 && !b; i++) { b = await el.boundingBox().catch(() => null); if (!b) await page.waitForTimeout(50); }
  const up = b.height > b.width, at = await el.evaluate((i) => (i.value - i.min) / (i.max - i.min));
  const go = (f) => win.mouse.move(up ? b.x + b.width / 2 : b.x + 8 + (b.width - 16) * f, up ? b.y + 8 + (b.height - 16) * (1 - f) : b.y + b.height / 2);
  await go(at); await win.mouse.down(); await go((at + to) / 2);
  await half();
  await page.waitForTimeout(120);
  await go(to); await win.mouse.up();
  await page.waitForTimeout(120);
}
async function faderTest(browser) {
  const errors = [], { page, S_, redraw } = await dockPage(browser, errors);
  const vol = () => S_(() => S.settings.plugins.recording.mix.desktop.vol);
  const reset = () => S_(() => { S.settings.plugins.recording.mix.desktop.vol = 100; PLUG.defs.get("recording").ctx.render(); });
  await dragFader(page, page, FADER("desktop.vol"), 0, async () => {});
  check("fader: a drag to the bottom is silence", await vol() === 0, `${await vol()}`);
  for (const [name, half] of [["the page is drawn again", redraw], ["the docks are drawn again", () => S_(() => GlintStudio.redrawDocks())], ["the stream's state changes", () => S_(() => window.__mockEmit("plugin-proc", { plugin: "recording", name: "live", running: false }))]]) {
    await reset();
    await dragFader(page, page, FADER("desktop.vol"), 0, half);
    check(`fader: it stays in the hand while ${name}`, await vol() === 0, `${await vol()}`);
  }
  await reset();
  await dragFader(page, page, FADER("desktop.vol"), 0, () => S_(() => { S.settings.plugins.recording.mix.mic.on = false; PLUG.defs.get("recording").ctx.render(); }));
  check("fader: what changed meanwhile shows after the release", /Muted/.test(await page.textContent(DOCK("mixer", ' .st-strip:has([data-k="mic"])'))));
  await reset();
  const [pop] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("mixer", ' [data-pact="dock-pop"]'))]);
  await pop.waitForSelector(".st-obs-pop .st-strip");
  const inPop = '.st-obs-pop .st-strip:has([data-k="desktop"]) .st-strip-row input[type="range"]';
  await dragFader(page, pop, inPop, 0, redraw);
  check("fader: in a window of its own it stays in the hand too", await vol() === 0, `${await vol()}`);
  await dragFader(page, pop, inPop, 1, () => S_(() => { S.settings.plugins.recording.mix.mic.on = true; PLUG.defs.get("recording").ctx.render(); }));
  check("fader: that window shows what changed after the release", await vol() === 150 && !/Muted/.test(await pop.textContent('.st-strip:has([data-k="mic"])')), `${await vol()}`);
  await pop.close({ runBeforeUnload: true });
  await page.waitForSelector(FADER("desktop.vol"));
  const at = (v) => S_(([s, x]) => { const el = document.querySelector(s); el.value = x; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }, [FADER("desktop.vol"), v]);
  const label = () => page.textContent(DOCK("mixer", ' .st-strip:has([data-k="desktop"]) .st-strip-top b'));
  await S_(() => { S.settings.plugins.recording.mix.desktop.vol = 75; const c = PLUG.defs.get("recording").ctx; c.save(); c.render(); });
  check("fader: a volume saved by 2.7.7 stays as it was, in dB", await vol() === 75 && await label() === "-2.5 dB", `${await vol()} ${await label()}`);
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForFunction(() => window.__mockLiveSpec, null, { timeout: 5000 }).catch(() => {});
  const gain = () => S_(() => [...window.__mockLiveUpdates || []].reverse().find((u) => u.audio)?.audio.desktop.gain ?? window.__mockLiveSpec?.audio.desktop.gain);
  check("fader: and is as loud as before in a recording", await gain() === 0.75, `${await gain()}`);
  const steps = [];
  for (const v of [200, 62, 63, 20, 0]) { await at(v); steps.push(`${await label()} ${20 * Math.log10(await gain()) > -200 ? (20 * Math.log10(await gain())).toFixed(1) : "off"}`); }
  check("fader: fine steps down to quiet, 0 dB can be hit", steps.join() === "0.0 dB 0.0,-30.5 dB -30.5,-30.1 dB -30.1,-60.0 dB -60.0,-inf dB off", steps.join());
  await at(200);
  let mid = null;
  await dragFader(page, page, FADER("desktop.vol"), 0, async () => { await page.waitForTimeout(150); mid = [await gain(), await label()]; });
  check("fader: it is heard and read while it is dragged", mid[0] > 0 && mid[0] < 1 && /^-\d+\.\d dB$/.test(mid[1]), mid.join());
  await page.locator(FADER("desktop.vol")).first().focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowUp");
  check("fader: the arrow keys move it step by step", await page.locator(FADER("desktop.vol")).first().inputValue() === "3", await page.locator(FADER("desktop.vol")).first().inputValue());
  await page.click(DOCK("mixer", ' [data-pact="fx-open"][data-k="mic"]'));
  const boost = '.st-fx [data-set$="mix.mic.fx.gain_db"]';
  await page.waitForSelector(boost, { timeout: 2000 }).catch(() => {});
  if (await page.$(boost)) await page.locator(boost).evaluate((el) => { el.value = 20; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(120);
  const fx = await S_(() => [...window.__mockLiveUpdates || []].reverse().find((u) => u.audio)?.audio.mic.fx);
  check("gain: a quiet microphone gets up to 30 dB more in its filters", fx.gain_db === 20 && !fx.gate && await page.$eval(boost, (el) => `${el.min} ${el.max}`).catch(() => "") === "-30 30", JSON.stringify(fx));
  check("gain: it counts as a filter", /\(1\)/.test(await page.getAttribute(DOCK("mixer", ' [data-pact="fx-open"][data-k="mic"]'), "title")));
  check("fader: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function meterTest(browser) {
  const errors = [], { page, S_ } = await dockPage(browser, errors);
  const mix = (change) => S_((x) => { const m = S.settings.plugins.recording.mix, c = PLUG.defs.get("recording").ctx; for (const [k, v] of Object.entries(x)) if (Array.isArray(v)) m[k] = v; else Object.assign(m[k], v); c.save(); c.render(); }, change);
  const shows = async (key) => { await page.waitForTimeout(2600); return S_((k) => 100 - parseFloat(document.querySelector(`.st-meter[data-meter="${k}"]`)?.style.getPropertyValue("--off") || "100"), key); };
  await mix({ desktop: { on: true, vol: 100 }, mic: { on: true, vol: 100 } });
  check("meters: before a recording the desktop, the microphone and the output move", await shows("desktop") > 0 && await shows("mic") > 0 && await shows("master") > 0);
  await mix({ mic: { on: false } });
  check("meters: a muted microphone shows nothing before a recording", await shows("mic") === 0 && await shows("master") > 0, `${await shows("mic")}`);
  await mix({ desktop: { vol: 0 } });
  check("meters: a fader at the bottom too, and the output is quiet then", await shows("desktop") === 0 && await shows("master") === 0, `${await shows("desktop")} ${await shows("master")}`);
  await mix({ inputs: [{ device: "CABLE Output (VB-Audio Virtual Cable)", on: true, vol: 100 }] });
  check("meters: an added input has its own level", await shows("in:CABLE Output (VB-Audio Virtual Cable)") > 0 && await shows("master") > 0);
  const asked = async () => { await page.waitForTimeout(200); await S_(() => { window.__mockCalls.length = 0; }); await page.waitForTimeout(400); return S_(() => window.__mockCalls.filter(([c]) => /_levels$/.test(c)).length); };
  const open_ = await asked();
  await page.$eval(DOCK("mixer", ' [data-pact="dock-hide"]'), (el) => el.click());
  check("meters: no device is listened to while the mixer is not shown", open_ > 2 && await asked() === 0, `${open_} ${await asked()}`);
  check("meters: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function studioSwapTest(browser) {
  const errors = [], { page, S_ } = await dockPage(browser, errors);
  const at = () => S_(() => { const s = S.settings.plugins.recording, n = (id) => s.scenes.find((x) => x.id === id).name; return `${n(s.scene_live)} live, ${n(s.scene_edit)} in the Preview`; });
  await S_(() => S.settings.plugins.recording.scenes.push({ id: "third", name: "Third", sources: [] }));
  await page.click('.st-obs-ctl [data-pact="studio"]');
  await page.waitForSelector(".st-studio");
  const start = await at();
  await page.keyboard.press("Digit2");
  await page.click('[data-pact="sc-switch"]');
  check("studio: Switch puts the scene that was live into the Preview", start === "Scene 1 live, Scene 1 in the Preview" && await at() === "Other live, Scene 1 in the Preview", `${start} -> ${await at()}`);
  await page.click(".st-bar .st-title");
  await page.keyboard.press("Enter");
  check("studio: Enter swaps them too", await at() === "Scene 1 live, Other in the Preview", await at());
  await S_(() => { const p = PLUG.defs.get("recording"); p.def.actions["scene-3"](p.ctx); });
  check("studio: a scene's key leaves the one being prepared in the Preview", await at() === "Third live, Other in the Preview", await at());
  await S_(() => { const p = PLUG.defs.get("recording"); p.def.actions["scene-2"](p.ctx); });
  check("studio: unless it is that one", await at() === "Other live, Third in the Preview", await at());
  await page.focus('.st-studio [data-pact="mix-mute"][data-k="mic"]');
  const mic = () => S_(() => { const m = S.settings.plugins.recording.mix.mic; return m.on && !m.muted; }), was = await mic(), before = await at();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(60);
  check("studio: Enter on a focused button presses that button", await mic() === !was && await at() === before, `${was} -> ${await mic()}, ${await at()}`);
  await page.focus('.st-studio [data-pact="sc-edit"][data-id="third"]');
  await page.keyboard.press("Enter");
  check("studio: Enter on the name of the scene in the Preview still switches", await at() === "Third live, Other in the Preview", await at());
  check("studio swap: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function removeTest(browser) {
  const errors = [], { page, S_ } = await dockPage(browser, errors);
  await S_(() => {
    const at = { y: 0.1, w: 0.3, h: 0.3, crop: [0, 0.1, 0, 0], rot: 5, flip: true, opacity: 80, visible: true };
    window.__stSrc().splice(1, 0, { id: "img-a", type: "image", file: "C:/kept/a.png", name: "a.png", x: 0.1, vf: { lut: "C:/kept/a.cube" }, ...at }, { id: "img-b", type: "image", file: "C:/kept/b.png", name: "b.png", x: 0.5, ...at });
    PLUG.defs.get("recording").ctx.render();
  });
  const list = () => S_(() => JSON.stringify(window.__stSrc())), ids = () => S_(() => window.__stSrc().map((x) => x.id).join());
  const dropped = () => S_(() => window.__mockCalls.filter(([c]) => c === "plugin_file_drop").map(([, a]) => a.path).join());
  const remove = async (id, answer) => {
    if (!(await page.$(`.st-item.sel [data-pact="src-sel"][data-id="${id}"]`))) await page.click(`.st-obs [data-pact="src-sel"][data-id="${id}"]`);
    await page.click('.st-obs-tools [data-pact="src-del"]');
    if (!(await page.waitForSelector("#confirm .plug-confirm", { timeout: 1500 }).catch(() => null))) return "no question";
    const text = await page.textContent("#confirm");
    await page.click(`#confirm [data-c="${answer}"]`);
    await page.waitForTimeout(60);
    return text;
  };
  const before = await list(), all = await ids();
  const asked = await remove("img-a", "no");
  check("remove: it asks first, and No keeps the source", /Remove a\.png\?/.test(asked) && await list() === before, asked);
  await remove("img-a", "yes");
  check("remove: Yes takes it away, its files stay for now", await ids() === all.replace("img-a,", "") && await dropped() === "", `${await ids()} ${await dropped()}`);
  await S_(() => { const s = S.settings.plugins.recording; s.scene_live = s.scene_edit = "other"; PLUG.defs.get("recording").ctx.render(); });
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(60);
  await S_(() => { const s = S.settings.plugins.recording; s.scene_live = s.scene_edit = s.scenes[0].id; PLUG.defs.get("recording").ctx.render(); });
  check("remove: Ctrl+Z puts it back as it was, at its place, in its scene", await list() === before && await dropped() === "", `${await ids()} ${await dropped()}`);
  await page.keyboard.press("Control+z");
  check("remove: Ctrl+Z puts it back once", await list() === before);
  await remove("img-a", "yes");
  await remove("img-b", "yes");
  check("remove: its files go when it cannot come back any more", await dropped() === "C:/kept/a.png,C:/kept/a.cube", await dropped());
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(60);
  check("remove: the last one comes back", await ids() === all.replace("img-a,", ""), await ids());
  await remove("img-b", "yes");
  await S_(() => window.dispatchEvent(new Event("beforeunload")));
  check("remove: a page that closes leaves no files behind", (await dropped()).endsWith("C:/kept/b.png"), await dropped());
  check("remove: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function statsTest(browser) {
  const errors = [], { page, S_ } = await dockPage(browser, errors);
  await S_(() => { const c = PLUG.defs.get("recording").ctx; Object.assign(c.s, { source_picked: true, encoder: "x264" }); c.s.rec.fps = 60; c.s.mix && c.save(); });
  await page.click('.st-obs-bar [data-pact="dock-menu"]');
  await page.click('.st-dk-menu [data-dock="stats"]');
  await page.keyboard.press("Escape");
  const row = (name) => page.$$eval(".st-stat", (els, n) => { const e = els.find((x) => x.firstChild.textContent === n); return e ? `${e.lastChild.textContent}|${e.className.replace("st-stat", "").trim()}` : "not there"; }, name);
  const shows = async (now) => { await S_((v) => window.__mockLive(v), now); await page.waitForTimeout(1300); return row("Frame rate"); };
  check("stats: nothing runs, no dropped frames to tell", await row("Frame rate") === "–|" && await row("Dropped frames (network)") === "not there", `${await row("Frame rate")} ${await row("Dropped frames (network)")}`);
  await page.click('.st-obs-ctl [data-pact="rec-start"]');
  await page.waitForTimeout(900);
  const seen = [await shows({ fps: 60 }), await shows({ fps: 55 }), await shows({ fps: 41 })];
  check("stats: the frame rate beside the wanted one, yellow under 95 %, red under 80 %", seen.join() === "60 of 60 fps|,55 of 60 fps|warn,41 of 60 fps|bad", seen.join());
  check("stats: a recording alone drops nothing on the network", await row("Dropped frames (network)") === "not there");
  await S_(() => { S.settings.plugins.recording.source = "game"; });
  check("stats: a game that is slower than that itself is no warning", await shows({ fps: 41 }) === "41 of 60 fps|", await row("Frame rate"));
  const space = [];
  for (const gb of [200, 3, 0.5]) { await S_((v) => { window.__mockSpace = v * 2 ** 30; const now = Date.now; Date.now = () => now() + 11000; }, gb); await page.waitForTimeout(2300); space.push((await row("Disk space")).replace(/^[^|]*/, "")); }
  check("stats: the free space of the recordings' disk, yellow under 5 GB, red under 1 GB", space.join() === "|,|warn,|bad", space.join());
  check("stats: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

async function dockOutTest(browser) {
  const errors = [], { page, S_ } = await dockPage(browser, errors);
  const [first] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("mixer", ' [data-pact="dock-pop"]'))]);
  await first.waitForSelector(".st-obs-pop .st-mixer");
  const [notes] = await Promise.all([page.waitForEvent("popup"), page.click(DOCK("scenes", ' [data-pact="dock-pop"]'))]);
  await notes.waitForSelector(".st-obs-pop .st-plist");
  await Promise.all([notes.waitForEvent("close"), notes.close({ runBeforeUnload: true })]);
  await page.waitForSelector(DOCK("scenes"));
  await page.waitForTimeout(400);
  const kept = await S_(() => S.settings);
  const came = [];
  page.on("popup", (p) => came.push(p));
  await page.reload();
  await page.waitForFunction(() => typeof PLUG !== "undefined" && PLUG.ready && S.settings);
  await S_((s) => { S.settings = s; }, kept);
  check("docks: the one whose window was closed is not kept as out", JSON.stringify(kept.plugins.recording.docks.record.out) === '["mixer"]', JSON.stringify(kept.plugins.recording.docks.record.out));
  await page.waitForTimeout(400);
  check("docks: no window comes up before its page is opened", came.length === 0, `${came.length}`);
  await S_(() => goPage("p:recording:record"));
  await page.waitForTimeout(800);
  const back = came.length === 1 && await came[0].waitForSelector(".st-obs-pop .st-mixer", { timeout: 3000 }).catch(() => null);
  check("docks: after a start the mixer has its own window again, the others are in the page", !!back && !(await page.$(DOCK("mixer"))) && !!(await page.$(DOCK("scenes"))), `${came.length}`);
  if (back) await came[0].click('[data-pact="dock-in"]');
  await page.waitForSelector(DOCK("mixer"), { timeout: 3000 }).catch(() => {});
  await S_(() => { goPage("library"); goPage("p:recording:record"); });
  await page.waitForTimeout(300);
  check("docks: docked again, it stays", came.length === 1 && !!(await page.$(DOCK("mixer"))) && (await S_(() => S.settings.plugins.recording.docks.record.out.length)) === 0, `${came.length}`);
  check("docks out: no errors", errors.length === 0, [...new Set(errors)].join(" | "));
  await page.context().close();
}

(async () => {
  const video = path.join(__dirname, "player_test.mp4");
  if (!fs.existsSync(video)) require("child_process").execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=20", "-f", "lavfi", "-i", "sine=f=440:d=20", "-c:v", "libvpx-vp9", "-b:v", "1M", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus", "-shortest", video]);
  const server = spawn(process.execPath, [path.join(__dirname, "serve.js"), root], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok) => server.stdout.once("data", ok));
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
  try {
    if (COST) {
      if (!hasJam) console.log(jam.SKIPPED);
      for (const [id, pg] of [...(hasJam ? [["party", ""], ["party", "p:party:party"]] : []), ["stream", ""], ["stream", "p:stream:stream"], ["subtitles", ""], ["vertical", ""]]) await cost(browser, id, pg);
    }
    else if (process.env.ONLY) {
      for (const name of process.env.ONLY.split(",")) await ({ toldTest, infoMenuTest, numBoxTest, widgetPlayTest, soundTracksTest, webTest, recFixesTest, vertical, subtitles, party, stream, nativeRecTest, outOfSightTest, heldTest, signInTest, dockTest, dockKeepTest, modTest, alertLayTest, studioTest, recordTest, recSettingsTest, obsTest, previewTest, stageBelowTest, stageScenesTest, stageMovesTest, stageOrderTest, selectedTest, vfTest, recPageTest, sourcesTest, multiTest, lineTest, comebackTest, infoTest, infoSitesTest, widgetTest, ytChatTest, keystrokes, linux, dockTypeTest, dockPopTest, dockEndTest, faderTest, meterTest, studioSwapTest, removeTest, statsTest, dockOutTest, platformsTest, byKeyTest, allowanceTest, chatFaultsTest, encoderTest, stillTest, bitrateTest })[name](browser);
    }
    else {
      await vertical(browser);
      await subtitles(browser);
      await party(browser);
      await stream(browser);
      await soundTracksTest(browser);
      await nativeRecTest(browser);
      await outOfSightTest(browser);
      await heldTest(browser);
      await signInTest(browser);
      await dockTest(browser);
      await dockKeepTest(browser);
      await dockTypeTest(browser);
      await dockPopTest(browser);
      await dockEndTest(browser);
      await modTest(browser);
      await alertLayTest(browser);
      await studioTest(browser);
      await recordTest(browser);
      await recSettingsTest(browser);
      await obsTest(browser);
      await previewTest(browser);
      await stageBelowTest(browser);
      await stageScenesTest(browser);
      await stageMovesTest(browser);
      await stageOrderTest(browser);
      await selectedTest(browser);
      await vfTest(browser);
      await recPageTest(browser);
      await sourcesTest(browser);
      await multiTest(browser);
      await lineTest(browser);
      await comebackTest(browser);
      await infoTest(browser);
      await infoMenuTest(browser);
      await numBoxTest(browser);
      await widgetPlayTest(browser);
      await infoSitesTest(browser);
      await widgetTest(browser);
      await ytChatTest(browser);
      await platformsTest(browser);
      await byKeyTest(browser);
      await allowanceTest(browser);
      await chatFaultsTest(browser);
      await keystrokes(browser);
      await webTest(browser);
      await linux(browser);
      await encoderTest(browser);
      await toldTest(browser);
      await stillTest(browser);
      await bitrateTest(browser);
      await faderTest(browser);
      await meterTest(browser);
      await studioSwapTest(browser);
      await removeTest(browser);
      await statsTest(browser);
      await dockOutTest(browser);
    }
  } finally {
    await browser.close();
    server.kill();
    fs.rmSync(PIC, { force: true });
  }
  console.log(failed ? `${failed} FAILED` : checked || COST ? "all passed" : "nothing was checked");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
