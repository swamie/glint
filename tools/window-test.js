// Questions, keys, and edits that must not get lost, in the page with the mock backend.
//   node tools/window-test.js
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end()) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  const errors = [];
  let loads = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("load", () => loads++);
  await page.addInitScript(() => { try { localStorage.setItem("glint.tour", "done"); localStorage.setItem("glint.seenVersion", "99.0.0"); } catch {} });
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips?.length);
  await sleep(500);
  await page.evaluate(() => { if (document.querySelector(".wn-dlg")) wnClose(); });
  const E = (fn, arg) => page.evaluate(fn, arg);
  const asked = () => E(() => !$("#confirm").hidden);

  await E(() => { window.__got = null; ask("Sure?", "Yes").then((v) => { window.__got = v; }); });
  await page.locator('#confirm [data-c="no"]').focus();
  await page.keyboard.press("Enter");
  await sleep(100);
  check("Enter on Cancel cancels", (await E(() => window.__got)) === false);
  await E(() => { window.__got = null; ask("Sure?", "Yes").then((v) => { window.__got = v; }); });
  await page.keyboard.press("Enter");
  await sleep(100);
  check("Enter on a fresh question confirms", (await E(() => window.__got)) === true);

  const before = loads;
  for (const k of ["F5", "Control+R", "Control+P"]) await page.keyboard.press(k);
  await sleep(300);
  check("F5, Ctrl+R and Ctrl+P do not reload or print", loads === before);

  await E(() => window.__mockEmit("clip-failed", "No game is running"));
  check("a clip that failed says so", /No game is running/.test(await E(() => $("#flash").textContent)));

  await E(() => { jobsSet([{ id: "j1", clip_id: "x", kind: "compress", name: "a", title: "a", state: "running", progress: 10 }]); goPage("settings"); });
  await sleep(200);
  await E(() => jobsOpen());
  const page0 = await E(() => S.page);
  await page.keyboard.press("Escape");
  await sleep(150);
  check("Escape closes only the renders list", await E((p) => !jobsIsOpen() && S.page === p, page0));

  await E(() => { goPage("library"); S.clips.forEach((c) => { c.path = c.path || "x.mp4"; }); });
  const ids = await E(() => visibleClips().list.filter((c) => !c.draft && !c.cloud_only).slice(0, 2).map((c) => c.id));
  const edit = async (id) => {
    await E(async (id) => { openClip(id); await S.player.setEdit(true); }, id);
    await sleep(400);
    await E(() => { emTrimPiece(S.player.model, 0, "end", S.player.model.duration * 0.6); });
  };
  await edit(ids[0]);
  check("a trimmed clip counts as unsaved", await E(() => edUnsaved(S.player)));
  await E(() => S.player.setEdit(false));
  await sleep(200);
  for (const [name, sel] of [["next", '[data-v="next"], [data-v="prev"]'], ["close", '[data-v="close"]']]) {
    await E((sel) => document.querySelector(sel).click(), sel);
    await sleep(200);
    check(`${name} asks before an edit is lost`, await asked());
    await page.keyboard.press("Escape");
    await sleep(150);
    check(`${name}: Escape keeps the clip open`, await E((id) => S.open === id && edUnsaved(S.player), ids[0]));
  }

  const renamed = await E(async () => {
    const f = document.querySelector(".v-title, #v-title, [data-v-title]") || [...document.querySelectorAll("#modal input")].find((x) => x.value === S.clips.find((c) => c.id === S.open).title);
    f.value = "A new name";
    f.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    const c = S.clips.find((x) => x.id === S.open);
    return { title: c.title, same: S.player.model.clipPath === c.path, head: document.querySelector(".ws-name")?.textContent };
  });
  check("a rename reaches the open editor", renamed.title === "A new name" && renamed.same && (renamed.head === undefined || renamed.head === "A new name"), JSON.stringify(renamed));

  await E(async () => { const P = S.player; const done = edExport(false); await new Promise((r) => setTimeout(r, 60)); emTrimPiece(P.model, 0, "end", P.model.duration * 0.4); await done; });
  await sleep(500);
  check("an edit made during an export stays open and unsaved", await E((id) => S.open === id && edUnsaved(S.player), ids[0]));
  await E(() => closeClip());

  await E(() => goPage("settings", "components"));
  await sleep(200);
  const typed = await E(() => {
    const el = [...document.querySelectorAll('#view input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"])')].find((x) => x.offsetParent && !x.disabled && x.type !== "search");
    if (!el) return null;
    el.focus();
    el.value = "77";
    renderAfterTyping();
    const kept = el.isConnected && document.activeElement === el && el.value === "77";
    el.value = el.defaultValue;
    return kept;
  });
  check("a redraw waits for the field being typed in", typed === true, String(typed));

  await E(() => { setUiPref("glint.cssOpen", true); goPage("settings", "look"); });
  await sleep(300);
  await page.click("[data-cp-css]");
  await page.keyboard.type("p{left:0} b{");
  await E(() => { const c = { ...S.clips[0], id: "made" }; window.__mockEmit("clips-changed", "made"); window.__mockEmit("clip-compressed", { clip: c, size: 1e6 }); });
  await sleep(500);
  await page.keyboard.type("top:0}");
  const css = await E(() => [document.activeElement.matches("[data-cp-css]"), document.activeElement.value, S.settings.custom_css]);
  check("a finished compression leaves the field being typed in alone", css[0] && css[1] === "p{left:0} b{top:0}" && !css[2], JSON.stringify(css));

  await edit(ids[0]);
  await E(() => { const P = S.player; P.model.canvas = zmNewCanvas({ w: 1920, h: 1080 }); P.model.canvas.width = 1080; P.model.canvas.pieces = []; P.edSync("canvas"); });
  const zoom = await E(() => {
    const r = document.querySelector(".zm-range"), before = emState(S.player.model);
    r.value = "200";
    r.dispatchEvent(new Event("input", { bubbles: true }));
    r.dispatchEvent(new Event("change", { bubbles: true }));
    S.player.zm.menuAct("zm-in", 100, 100);
    return { off: r.disabled && document.querySelector(".zm-num").disabled, same: emState(S.player.model) === before };
  });
  check("without a piece on the canvas the zoom is off", zoom.off && zoom.same, JSON.stringify(zoom));
  await E(() => closeClip());

  const pick = (dir, own) => page.evaluate(async ([dir, own]) => {
    const core = window.__TAURI__.core, real = core.invoke;
    core.invoke = async (cmd, args) => (cmd === "pick_folder" ? dir : cmd === "goes_with_glint" ? own : real(cmd, args));
    const b = document.body.appendChild(document.createElement("button"));
    b.dataset.act = "pick-dir";
    b.click();
    await new Promise((r) => setTimeout(r, 300));
    core.invoke = real;
    b.remove();
    return { dir: S.settings.clips_dir, said: $("#flash").hidden ? "" : $("#flash").textContent };
  }, [dir, own]);
  const inside = await pick("C:\\Users\\you\\AppData\\Local\\Glint\\clips", true);
  const outside = await pick("D:\\Clips", false);
  check("the clips folder cannot be one that is deleted with Glint", !/AppData/.test(inside.dir) && /Pick another folder/.test(inside.said) && outside.dir === "D:\\Clips", JSON.stringify([inside, outside]));

  const rest = await E(async () => {
    const said = () => window.__mockCalls.filter(([cmd, args]) => cmd === "win_action" && ["rest", "awake"].includes(args.action)).map(([, args]) => args.action).join();
    const away = (on) => { document.hasFocus = () => !on; window.dispatchEvent(new Event(on ? "blur" : "focus")); };
    lastUse = -REST_AFTER_MS;
    window.__mockCalls.length = 0;
    restCheck();
    const front = said();
    away(true);
    const video = document.body.appendChild(document.createElement("video"));
    Object.defineProperty(video, "paused", { value: false, configurable: true });
    restCheck();
    const plays = said();
    video.remove();
    restCheck();
    restCheck();
    const left = said();
    window.dispatchEvent(new WheelEvent("wheel"));
    restCheck();
    const scrolled = said();
    lastUse -= REST_AFTER_MS;
    restCheck();
    const later = said();
    window.__mockCalls.length = 0;
    away(false);
    delete document.hasFocus;
    return { front, plays, left, scrolled, later, back: said() };
  });
  check("a window left alone rests, one in front, in use or with a playing clip does not", rest.front === "" && rest.plays === "" && rest.left === "rest" && rest.scrolled === "rest,awake" && rest.later === "rest,awake,rest" && rest.back === "awake", JSON.stringify(rest));

  const icon = await E(async () => {
    const colors = () => window.__mockCalls.filter(([cmd]) => cmd === "set_app_icon").map(([, args]) => args.accent);
    S.settings.icon_theme = true;
    window.__mockCalls.length = 0;
    window.applyGlintTheme("glint", '@import url("data:text/css,%3Aroot%7B--accent%3A%23ff0000%7D");');
    for (let i = 0; i < 40 && !colors().length; i++) await new Promise((r) => setTimeout(r, 50));
    const first = colors();
    window.__mockCalls.length = 0;
    window.applyGlintTheme("glint", '@import url("/not-there.css"); :root { --accent: #00ff00; }');
    for (let i = 0; i < 60 && !colors().length; i++) await new Promise((r) => setTimeout(r, 50));
    const offline = colors();
    window.applyGlintTheme("glint", "");
    await new Promise((r) => setTimeout(r, 100));
    S.settings.icon_theme = false;
    return { first, offline, last: colors().at(-1) };
  });
  check("the icon waits for the color of a theme that is still loading", icon.first.join() === "#ff0000" && icon.offline.join() === "#00ff00" && icon.last === "#62b6f7", JSON.stringify(icon));

  const offline = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  await offline.addInitScript(() => {
    const css = '@import url("/not-there.css"); :root { --accent: #00ff00; }';
    localStorage.setItem("glint.css", css);
    localStorage.setItem("mock.settings", JSON.stringify({ icon_theme: true, custom_css: css, theme_presets: [] }));
  });
  await offline.goto(page.url());
  await offline.waitForFunction(() => window.__mockCalls?.some(([cmd, args]) => cmd === "set_app_icon" && args.accent === "#00ff00"), null, { timeout: 6000 }).catch(() => {});
  check("a start with a theme import that fails still gives the icon its color", await offline.evaluate(() => window.__mockCalls.some(([cmd, args]) => cmd === "set_app_icon" && args.accent === "#00ff00")));
  await offline.close();

  const slow = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  await slow.route("**/slow-theme.css", async (route) => { await sleep(2500); await route.fulfill({ contentType: "text/css", body: ":root { --accent: #ff00aa; }" }); });
  await slow.addInitScript(() => {
    const css = '@import url("/slow-theme.css");';
    localStorage.setItem("glint.css", css);
    localStorage.setItem("mock.settings", JSON.stringify({ icon_theme: true, custom_css: css, theme_presets: [] }));
  });
  await slow.goto(page.url(), { waitUntil: "domcontentloaded" });
  await sleep(4500);
  const sent = await slow.evaluate(() => window.__mockCalls.filter(([cmd]) => cmd === "set_app_icon").map(([, args]) => args.accent).join());
  check("a start with a slow theme import waits for its color", sent === "#ff00aa", sent);
  await slow.close();

  const late = await browser.newPage({ viewport: { width: 1100, height: 700 } }), early = [];
  late.on("pageerror", (e) => early.push(e.message));
  await late.route("**/polish.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\ndocument.getElementById("custom-css").dispatchEvent(new Event("load"));` });
  });
  await late.goto(page.url());
  check("a theme that arrives before the rest of the page does no harm", !early.length, early.join(" | "));
  await late.close();

  const tray = await browser.newPage({ viewport: { width: 1400, height: 860 } }), trayErrors = [];
  tray.on("pageerror", (e) => trayErrors.push(e.message));
  await tray.addInitScript(() => {
    window.__mockWaits = true;
    try { localStorage.removeItem("glint.tour"); localStorage.setItem("mock.settings", JSON.stringify({ ui_sounds: true })); } catch {}
  });
  await tray.goto(page.url());
  await tray.waitForFunction(() => window.__mockCalls?.some(([cmd, args]) => cmd === "win_action" && args.action === "drawn"));
  await sleep(1200);
  const now = () => tray.evaluate(() => ({ cards: document.querySelectorAll("#view .card").length > 0, plugins: PLUG.ready, dialogs: document.querySelectorAll(".wn-dlg, .tour, .poll-card").length + (localStorage.getItem("glint.polls.introSeen") ? 1 : 0), sound: !!sfxCtx }));
  await tray.evaluate(() => { sfxPlay("success"); window.__mockEmit("clips-changed", "new"); });
  const waits = await now();
  check("a page that waits in the tray has drawn the library and starts nothing", waits.cards && !waits.plugins && !waits.dialogs && !waits.sound, JSON.stringify(waits));
  const again = await tray.evaluate(async () => { const n = window.__mockCalls.length; window.__mockEmit("window-wanted"); await new Promise((r) => setTimeout(r, 1500)); return window.__mockCalls.slice(n).map(([cmd]) => cmd); });
  const wanted = await now();
  check("it reads everything again and starts its plugins when the window is wanted", wanted.plugins && again.includes("get_state") && again.includes("list_clips") && again.indexOf("plugins_boot") > again.indexOf("list_clips") && !trayErrors.length, JSON.stringify([wanted, [...new Set(again)], trayErrors]));
  await tray.close();

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
