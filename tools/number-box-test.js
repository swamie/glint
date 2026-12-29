"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8823;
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

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length);
  await page.evaluate(() => { S.settings.blur.advanced = true; S.page = "blur"; render(); $$("details.bp-group").forEach((d) => { d.open = true; }); });

  const type = async (name, text) => {
    const box = page.locator(`input[type="number"][data-set="blur.${name}"]`);
    await box.fill(text);
    await box.blur();
    return page.evaluate((name) => ({ saved: S.settings.blur[name], shown: $(`input[type="number"][data-set="blur.${name}"]`).value, live: BP.live[name] }), name);
  };
  for (const [name, text, want] of [
    ["quality", "16.5", 17], ["quality", "-1", 0], ["quality", "99", 51], ["quality", "20", 20],
    ["rife_gpu", "0.4", 0], ["rife_gpu", "-1", -1], ["deduplicate_range", "2.2", 2], ["svp_algorithm", "13.4", 13], ["block_size", "8.3", 8], ["mask_area", "50.1", 50],
    ["amount", "1.25", 1.25], ["amount", "1e39", 10], ["gamma", "0.85", 0.85], ["gaussian_mean", "-0.5", -0.5], ["deduplicate_threshold", "0.001", 0.001], ["input_timescale", "0.333", 0.333],
  ]) {
    const got = await type(name, text);
    check(`${name}: "${text}" is saved and shown as ${want}`, got.saved === want && +got.shown === want && got.live === want, JSON.stringify(got));
  }

  await page.evaluate(() => {
    window.__sent = [];
    const old = window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke = (cmd, args) => { if (cmd === "save_settings") window.__sent.push(structuredClone(args.settings)); return old(cmd, args); };
  });
  await type("quality", "16.5");
  await sleep(350);
  await page.evaluate(() => { S.page = "settings"; S.setCat = "general"; render(); $('input[data-set="game_tray"]').click(); });
  await sleep(350);
  const sent = await page.evaluate(() => window.__sent.map((s) => [s.blur.quality, s.game_tray]));
  check("the next change of another setting is sent with a whole number", sent.length === 2 && sent.every(([q]) => Number.isInteger(q)) && sent[1][1] === true, JSON.stringify(sent));
  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})();
