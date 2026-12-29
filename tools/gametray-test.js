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
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length);
  await sleep(600);
  const outlined = () => page.evaluate(() => $$("#view .card.sess").map((el) => el.dataset.clip).sort());

  check("off by default", await page.evaluate(() => S.settings.game_tray === false));
  await page.evaluate(() => { S.page = "settings"; S.setCat = "general"; render(); });
  await sleep(300);
  const box = page.locator('input[data-set="game_tray"]');
  check("Settings > General has the option", (await box.count()) === 1);
  check("standard label", await page.evaluate(() => $('input[data-set="game_tray"]').closest(".row").textContent.includes("Minimize to tray when a game starts")));
  await page.evaluate(() => $('input[data-set="game_tray"]').scrollIntoView({ block: "center" }));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "setting.png") });
  await page.evaluate(() => $('input[data-set="game_tray"]').click());
  await sleep(400);
  check("turning it on saves", await page.evaluate(() => S.settings.game_tray === true));

  const facts = await page.evaluate(() => {
    const start = Date.now() - 100 * 60000;
    window.__mockSession = { game: "Overwatch", start };
    const mine = S.clips.filter((c) => c.game === "Overwatch" && c.created >= start && (c.kind === "clip" || c.kind === "shot")).map((c) => c.id).sort();
    const older = S.clips.filter((c) => c.game === "Overwatch" && c.created < start).length;
    const others = S.clips.filter((c) => c.game !== "Overwatch" && c.created >= start).length;
    return { mine, older, others };
  });
  check("the mock has session clips, older clips of the game and other games' clips", facts.mine.length > 0 && facts.others > 0, JSON.stringify(facts));
  await page.evaluate(async () => { await pollStatus(); S.page = "library"; S.folder = null; render(); });
  await sleep(400);
  check("library outlines exactly that session's clips", JSON.stringify(await outlined()) === JSON.stringify(facts.mine), JSON.stringify(await outlined()));
  const ring = await page.evaluate(() => getComputedStyle($("#view .card.sess .thumb")).boxShadow);
  check("the outline is a soft ring", ring && ring !== "none", ring);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "library-outline.png") });

  await page.evaluate(() => { const c = S.clips.find((x) => x.game === "Overwatch" && x.created >= window.__mockSession.start); c.kind = "trim"; render(); });
  check("a trim made meanwhile is not outlined", (await outlined()).length === facts.mine.length - 1);
  await page.evaluate(() => { const c = S.clips.find((x) => x.game === "Overwatch" && x.kind === "trim" && x.created >= window.__mockSession.start); c.kind = "clip"; render(); });

  await page.evaluate(() => { $("#view .grid").dataset.keep = "1"; window.__mockSession = { game: "osu!", start: Date.now() - 30 * 60000 }; });
  await page.evaluate(() => pollStatus());
  const osu = await page.evaluate(() => S.clips.filter((c) => c.game === "osu!" && c.created >= window.__mockSession.start && c.kind === "clip").map((c) => c.id).sort());
  check("a new session moves the outline", osu.length > 0 && JSON.stringify(await outlined()) === JSON.stringify(osu), JSON.stringify(await outlined()));
  check("without redrawing the page", await page.evaluate(() => $("#view .grid").dataset.keep === "1"));

  check("a selected card shows the selection ring, not the soft one", await page.evaluate(() => {
    const el = $("#view .card.sess");
    const soft = getComputedStyle(el.querySelector(".thumb")).boxShadow;
    el.classList.add("sel");
    const sel = getComputedStyle(el.querySelector(".thumb")).boxShadow;
    el.classList.remove("sel");
    return soft !== sel;
  }));

  await page.evaluate(async () => { S.settings.game_tray = false; await saveSettings(true); render(); });
  await sleep(300);
  check("option off: nothing is outlined", (await outlined()).length === 0);

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
