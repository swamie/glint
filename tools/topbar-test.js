"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8812;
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
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings);
  await sleep(600);

  check("Pause, Screenshot and Record share one group", await page.evaluate(() => ["btn-toggle", "btn-shot", "btn-rec"].every((id) => document.getElementById(id).parentElement.classList.contains("media-group"))));
  check("toggle shows Pause while clipping", await page.evaluate(() => $("#btn-toggle").dataset.state === "on" && $("#btn-toggle").getAttribute("aria-label") === "Pause" && /^Pause/.test($("#btn-toggle").title)));
  const toggleLook = () => page.evaluate(() => {
    const icon = $("#btn-toggle svg"), p = icon.firstElementChild, box = icon.viewBox.baseVal, b = $("#btn-toggle").getBoundingClientRect();
    const drawn = (x) => { const at = new DOMPoint(box.width * x, box.height / 2); return p.isPointInFill(at) || p.isPointInStroke(at); };
    return { left: drawn(0.1), middle: drawn(0.5), right: drawn(0.9), width: b.width, group: $("#btn-toggle").parentElement.getBoundingClientRect().width, tile: getComputedStyle($("#btn-toggle")).boxShadow };
  });
  const running = await toggleLook();
  check("clipping icon is two bars", running.left && !running.middle && running.right, JSON.stringify(running));
  if (SHOTS) await page.locator(".top-actions").screenshot({ path: path.join(SHOTS, "top-clipping.png") });
  await page.evaluate(async () => { S.status = await invoke("toggle_recording"); renderChrome(); });
  check("toggle shows Resume when paused", await page.evaluate(() => $("#btn-toggle").dataset.state === "off" && $("#btn-toggle").getAttribute("aria-label") === "Resume" && /^Resume/.test($("#btn-toggle").title)));
  await sleep(400);
  if (SHOTS) await page.locator(".top-actions").screenshot({ path: path.join(SHOTS, "top-paused.png") });
  const paused = await toggleLook();
  check("paused icon is a play triangle", paused.left && paused.middle, JSON.stringify(paused));
  check("paused has a frame of its own, clipping has none", running.tile === "none" && paused.tile !== "none");
  check("nothing moves between the two", paused.width === running.width && paused.group === running.group);
  check("Screenshot and Clip are off while paused", await page.evaluate(() => $("#btn-shot").disabled && $("#btn-clip").disabled));
  await page.evaluate(async () => { S.status = await invoke("toggle_recording"); renderChrome(); });
  check("Screenshot has a tooltip", await page.evaluate(() => /^Screenshot/.test($("#btn-shot").title)));
  check("Record has a tooltip", await page.evaluate(() => /^Record/.test($("#btn-rec").title)));

  check("no update button in the top bar", await page.evaluate(() => !document.getElementById("update-slot") && !document.querySelector(".upd-btn")));
  check("no v2 badge", await page.evaluate(() => !document.querySelector(".v2-tag")));
  await page.evaluate(() => { localStorage.removeItem("glint.updateSeen"); updInfo = { ...updInfo, current: "2.4.0", latest: "2.5.0", available: true }; updRender(); });
  check("update puts a dot on the logo", await page.evaluate(() => $("#ver").classList.contains("upd-new") && getComputedStyle($("#ver .upd-dot")).display === "block"));
  await page.locator("#ver").click();
  await sleep(300);
  check("What's new starts with Update to v2.0.8, the name of 2.5.0", await page.evaluate(() => { const r = document.querySelector(".wn-dlg .wn-update"); return r && !r.hidden && /Update to v2\.0\.8/.test(r.textContent); }));
  check("opening What's new clears the dot", await page.evaluate(() => !$("#ver").classList.contains("upd-new")));
  await page.evaluate(() => wnClose());
  await page.evaluate(() => { updInfo = { ...updInfo, latest: "2.5.0", available: false, current: "2.5.0" }; updRender(); wnOpen(); });
  check("no update row when up to date", await page.evaluate(() => document.querySelector(".wn-dlg .wn-update").hidden && !document.querySelector(".wn-dlg .wn-upd-check").hidden));
  await page.evaluate(() => wnClose());

  // Polls: the button only while a poll is open
  await page.evaluate(() => pollsTake([]));
  check("polls button hidden with no poll", await page.evaluate(() => $("#polls-slot").hidden && $("#polls-slot").getBoundingClientRect().width === 0));
  await page.evaluate(async () => pollsTake(await invoke("polls_list", {})));
  check("polls button back when a poll is open", await page.evaluate(() => !$("#polls-slot").hidden));

  check("screenshot button shows by default", await page.locator("#btn-shot").isVisible());
  await page.locator("#btn-shot").click({ button: "right" });
  const item = page.locator('#menu [data-act="shot-hide"], #menu button:has-text("Remove from top bar")').first();
  check("right-click menu has Remove from top bar", await item.isVisible());
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "shot-menu.png"), clip: { x: 700, y: 0, width: 700, height: 360 } });
  await item.click();
  await sleep(400);
  check("button is gone after Remove", !(await page.locator("#btn-shot").isVisible()));
  check("setting saved off", await page.evaluate(() => S.settings.shot_button === false));
  await page.evaluate(() => { goPage("settings", "interface"); });
  await sleep(300);
  await page.evaluate(() => { const i = document.querySelector('input[data-set="shot_button"]'); i.scrollIntoView({ block: "center" }); });
  await sleep(200);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "settings-toggle.png") });
  await page.locator('input[data-set="shot_button"]').evaluate((i) => i.closest("label").click());
  await sleep(400);
  check("Settings toggle brings it back", (await page.locator("#btn-shot").isVisible()) && await page.evaluate(() => S.settings.shot_button === true));

  await page.locator("#sb-load").hover();
  await sleep(200);
  const t1 = await page.evaluate(() => document.getElementById("sb-tip")?.textContent || "");
  check("RAM tooltip opens on hover", /Replay buffer/.test(t1));
  check("no title tooltip on the RAM figure", await page.evaluate(() => !$("#sb-load").title));
  const node = await page.evaluateHandle(() => document.getElementById("sb-tip"));
  await page.evaluate(() => { window.__mockStatus = { buffer_bytes: S.status.buffer_bytes + 5e7 }; });
  await sleep(1300);
  const same = await page.evaluate((n) => n === document.getElementById("sb-tip") && n.isConnected, node);
  const t2 = await page.evaluate(() => document.getElementById("sb-tip")?.textContent || "");
  check("tooltip stays the same box across updates", same);
  check("tooltip text updated live", t2 !== t1 && /Replay buffer/.test(t2));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "ram-tip.png"), clip: { x: 800, y: 600, width: 600, height: 260 } });
  await page.mouse.move(300, 300);
  await sleep(200);
  check("tooltip closes on leave", await page.evaluate(() => !document.getElementById("sb-tip")));

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
