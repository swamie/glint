"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8817;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.SHOTS || "";

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && typeof PLUG === "object" && PLUG.ready && PLUG.defs.has("recording"));
  await page.evaluate(() => { S.settings.rec_button = true; S.settings.plugins.recording.rec.video = "clips"; plugBeforeSave(); renderChrome(); });
  check("the top bar's Record button is off by default (2.5)", await page.evaluate(() => { const was = S.settings.rec_button; S.settings.rec_button = undefined; recRender(); const h = $("#btn-rec").hidden; S.settings.rec_button = was; recRender(); return h; }));
  await sleep(800);

  const rec = page.locator("#btn-rec");
  check("Record button shows", await rec.isVisible());
  check("marker button hidden when idle", !(await page.locator("#btn-rec-mark").isVisible()));
  check("keybind actions listed", await page.evaluate(() => { const j = JSON.stringify(typeof kbActions === "function" ? kbActions() : kbActions); return ["record-marker", "record-pause", "record-split"].every((a) => j.includes(a)); }));

  await rec.click();
  await sleep(1300);
  check("recording shows live", await page.evaluate(() => $("#btn-rec").classList.contains("rec-live")));
  const tm = await page.locator("#rec-time").textContent();
  check("time counts", /^0:0[1-2]$/.test(tm), tm);
  check("marker button shows", await page.locator("#btn-rec-mark").isVisible());
  if (SHOTS) await page.locator(".top-actions").screenshot({ path: path.join(SHOTS, "rec-live.png") });
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "rec-window.png") });
  await page.locator("#btn-rec-mark").click();
  await page.locator("#btn-rec-mark").click();
  await sleep(200);
  check("markers counted", await page.evaluate(() => recNow.markers === 2));

  await page.evaluate(() => recPause());
  await sleep(200);
  check("pause shows paused", await page.evaluate(() => recNow.paused === true && $("#btn-rec").classList.contains("rec-paused") && $("#rec-time").classList.contains("rec-paused")));
  const t1 = await page.locator("#rec-time").textContent();
  await sleep(1200);
  check("the time stands still while paused", (await page.locator("#rec-time").textContent()) === t1, t1);
  if (SHOTS) await page.locator(".top-actions").screenshot({ path: path.join(SHOTS, "rec-paused.png") });
  await rec.click({ button: "right" });
  await sleep(200);
  check("a paused recording can be resumed but not split", await page.evaluate(() => !!document.querySelector('#menu [data-m="rec-pause"]') && !document.querySelector('#menu [data-m="rec-split"]')));
  await page.keyboard.press("Escape");
  await page.evaluate(() => recPause());
  await sleep(200);
  check("resume", await page.evaluate(() => recNow.paused === false));
  check("the timer sits in the red record box at the end of the group", await page.evaluate(() => $(".media-group").lastElementChild === $("#btn-rec") && $("#rec-time").parentElement === $("#btn-rec") && !$("#rec-time").hidden));

  await rec.click({ button: "right" });
  await sleep(200);
  check("menu has pause and split", await page.evaluate(() => ["rec-pause", "rec-split"].every((m) => document.querySelector(`#menu [data-m="${m}"]`))));
  await page.locator('#menu [data-m="rec-split"]').click();
  await sleep(200);
  check("split goes on recording", await page.evaluate(() => window.__mockSplits === 1 && recNow.state === "on"));
  await page.locator("#btn-rec-mark").click();
  await page.locator("#btn-rec-mark").click();
  await sleep(200);

  await rec.click({ button: "right" });
  await sleep(200);
  check("menu has marker, folder and remove", await page.evaluate(() => ["rec-mark", "rec-folder", "rec-hide"].every((m) => document.querySelector(`#menu [data-m="${m}"]`))));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "rec-menu.png"), clip: { x: 700, y: 0, width: 700, height: 300 } });
  await page.keyboard.press("Escape");
  await page.mouse.click(10, 500);

  await rec.click();
  await sleep(300);
  check("stopped after second press", await page.evaluate(() => !$("#btn-rec").classList.contains("rec-live") && recNow.state === "done"));
  check("saved message names the folder", await page.evaluate(() => document.body.innerText.includes("Recording saved in Recordings")));

  await rec.click({ button: "right" });
  await sleep(200);
  await page.locator('#menu [data-m="rec-hide"]').click();
  await sleep(300);
  check("button hidden after Remove", !(await rec.isVisible()));
  check("setting saved off", await page.evaluate(() => S.settings.rec_button === false));

  await page.evaluate(() => goPage("settings", "recordings"));
  await sleep(300);
  check("format choice is there", await page.evaluate(() => !!document.querySelector('[data-set="plugins.recording.rec.format"]')));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "rec-settings.png") });
  await page.evaluate(() => goPage("settings", "interface"));
  await page.evaluate(() => { const i = document.querySelector('input[data-set="rec_button"]'); i.scrollIntoView({ block: "center" }); });
  await page.locator('input[data-set="rec_button"]').evaluate((i) => i.click());
  await sleep(300);
  check("button back after the setting", await rec.isVisible() && (await page.evaluate(() => S.settings.rec_button === true)));

  await page.evaluate(async () => { S.status = await invoke("toggle_recording"); renderChrome(); });
  check("disabled while clipping is paused", await page.evaluate(() => $("#btn-rec").disabled));
  await page.evaluate(async () => { S.status = await invoke("toggle_recording"); renderChrome(); });

  const told = () => page.evaluate(() => ($("#flash").hidden ? "" : $("#flash").textContent));
  const quiet = () => page.evaluate(() => { $("#flash").hidden = true; });
  const open = async (rec, focus = true) => {
    await page.addInitScript(([r, f]) => { window.__mockRec = r; let on = f; document.hasFocus = () => on; window.__focus = () => { on = true; window.dispatchEvent(new Event("focus")); }; }, [rec, focus]);
    await page.reload();
    await page.waitForFunction(() => typeof recNow === "object" && recNow.discord);
    await sleep(100);
  };
  const lost = { state: "failed", note: "The drive is almost full", ended: 1700000000001 };
  await open(lost);
  check("a page that opens after a recording ended by itself says so, with the reason", (await told()) === "The recording stopped: The drive is almost full", await told());
  await open(lost);
  check("and only once", (await told()) === "", await told());
  await open({ ...lost, ended: 1700000000002 }, false);
  check("behind a game it is said", /drive is almost full/.test(await told()));
  await quiet();
  await page.evaluate(() => __focus());
  check("and again when the player comes back to the window", /drive is almost full/.test(await told()));
  await quiet();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  check("but not each time", (await told()) === "");
  const scene = (n) => page.evaluate((n) => { const r = { state: "failed", note: "The screen could not be captured: no such window", ended: n }; recFailed(r); recFailed({ ...r }); return $("#flash").textContent; }, n);
  await page.addScriptTag({ url: "/ui/lang/el-rec1.js" });
  await page.evaluate(() => glintSetLanguage("el"));
  check("the Record page's own recording says it in the same place, in the player's language", /Δεν ήταν δυνατή η λήψη της οθόνης: no such window$/.test(await scene(1700000000003)), await told());

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
