const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8816;
const shots = process.argv[2] || "";

globalThis.t = globalThis.t || ((s) => s);
const ov = require(path.join(ui, "overlays.js"));
{
  const L = ov.ovSnapLines(1000, 500, [{ x: 100, y: 100, w: 200, h: 50 }]);
  assert(L.x.includes(500) && L.y.includes(250) && L.x.includes(50) && L.x.includes(950), "middle and safe margins");
  assert(L.x.includes(100) && L.x.includes(200) && L.x.includes(300) && L.y.includes(125), "another item's edges and middle");
  let s = ov.ovSnapBox({ x: 446, y: 228, w: 100, h: 40 }, L, 6);
  assert(s.dx === 4 && s.dy === 2 && s.gx.includes(500) && s.gy.includes(250), "snaps its middle to the picture's middle on both axes " + JSON.stringify(s));
  s = ov.ovSnapBox({ x: 446, y: 400, w: 100, h: 40 }, L, 6);
  assert(s.dx === 4 && s.dy === 0 && !s.gy.length, "x snaps on its own " + JSON.stringify(s));
  s = ov.ovSnapBox({ x: 3, y: 390, w: 100, h: 40 }, L, 6);
  assert(s.dx === -3 && s.gx.includes(0), "the left edge snaps to the picture's edge");
  s = ov.ovSnapBox({ x: 600, y: 2, w: 100, h: 40 }, { x: [], y: [0] }, 6);
  assert(s.dy === -2, "the top edge to the top");
  s = ov.ovSnapBox({ x: 600, y: 300, w: 100, h: 40 }, L, 6);
  assert(s.dx === 0 && s.dy === 0 && !s.gx.length && !s.gy.length, "nothing near: no snap");
  s = ov.ovSnapPt(303, 97, L, 6);
  assert(s.dx === -3 && s.dy === 3, "a corner snaps to a point");
  console.log("PASS snap math");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-snap-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30", "-t", "8", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" ? video : rel.startsWith("/plugins/") ? path.join(ui, "..", rel) : path.join(ui, rel === "/" ? "index.html" : rel);
  if (file !== video && !file.startsWith(path.dirname(ui))) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    const type = types[path.extname(file)] || "application/octet-stream";
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (r) {
      const a = r[1] ? +r[1] : 0, b = r[2] ? +r[2] : st.size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${a}-${b}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": b - a + 1 });
      return fs.createReadStream(file, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(async () => {
    localStorage.removeItem("glint.ws");
    localStorage.removeItem("glint.ov.snap");
    const c = S.clips.find((x) => x.path === "/__test.mp4");
    openClip(c.id);
    S.player.setEdit(true);
    await S.player.whenModel();
  });
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  await page.evaluate(() => document.querySelector(".viewer").__wsSetTab?.("ov", false));
  await sleep(300);

  const ids = await page.evaluate(() => {
    const st = S.player.ov._st, m = S.player.model;
    const tx = ovMake("text", st.style, [0.2, 0.2], [0.2, 0.2], m.duration);
    tx.text = "Snap me";
    const bx = ovMake("rect", st.style, [0.7, 0.6], [0.75, 0.8], m.duration);
    m.overlays.push(tx, bx);
    S.player.edSync("overlay");
    S.player.ov.sync?.("overlay");
    return { tx: tx.id, bx: bx.id };
  });
  await sleep(300);
  const geo = async (id) => page.evaluate((id) => {
    const st = S.player.ov._st, r = document.querySelector(".ov-layer").getBoundingClientRect();
    const o = S.player.model.overlays.find((x) => x.id === id), b = ovBBox(o, st.W, st.H, ovMeasure);
    return { L: r.left, T: r.top, W: st.W, H: st.H, b, guides: st.guides };
  }, id);
  const btn = await page.evaluate(() => { const b = document.querySelector("[data-ov-snap]"); return b ? { on: b.classList.contains("on"), title: b.title } : null; });
  check("the toolbar has a Snapping button, on by default", btn && btn.on, JSON.stringify(btn));

  const drag = async (id, tx, ty, { alt = false, release = true, shot = "" } = {}) => {
    const g = await geo(id);
    const sx = g.L + g.b.x + g.b.w / 2, sy = g.T + g.b.y + g.b.h / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    if (alt) await page.keyboard.down("Alt");
    const ex = g.L + tx, ey = g.T + ty;
    for (let k = 1; k <= 8; k++) { await page.mouse.move(sx + ((ex - sx) * k) / 8, sy + ((ey - sy) * k) / 8); await sleep(20); }
    await sleep(60);
    const mid = await geo(id);
    if (shot && shots) await page.screenshot({ path: path.join(shots, shot) });
    if (release) await page.mouse.up();
    if (alt) await page.keyboard.up("Alt");
    await sleep(80);
    return { mid, end: await geo(id) };
  };
  let g0 = await geo(ids.tx);
  let r = await drag(ids.tx, g0.W / 2 + 4, g0.H / 2 - 3, { shot: "1-center-guides.png" });
  const cx = (b) => b.x + b.w / 2, cy = (b) => b.y + b.h / 2;
  check("text snaps to the picture's middle on x and y", Math.abs(cx(r.end.b) - g0.W / 2) < 0.6 && Math.abs(cy(r.end.b) - g0.H / 2) < 0.6, `${cx(r.end.b).toFixed(1)},${cy(r.end.b).toFixed(1)} vs ${g0.W / 2},${g0.H / 2}`);
  check("two guide lines show while it snaps", r.mid.guides && r.mid.guides.x.some((x) => Math.abs(x - g0.W / 2) < 0.6) && r.mid.guides.y.some((y) => Math.abs(y - g0.H / 2) < 0.6), JSON.stringify(r.mid.guides));
  check("the guides go when the drag ends", !r.end.guides);

  r = await drag(ids.tx, g0.W / 2 + 3, g0.H * 0.35);
  check("x snaps on its own, y stays where it was dropped", Math.abs(cx(r.end.b) - g0.W / 2) < 0.6 && Math.abs(cy(r.end.b) - g0.H * 0.35) < 1.5, `${cx(r.end.b).toFixed(1)},${cy(r.end.b).toFixed(1)}`);

  r = await drag(ids.tx, g0.W / 2 + 4, g0.H / 2 - 3, { alt: true });
  check("Alt held moves freely", Math.abs(cx(r.end.b) - (g0.W / 2 + 4)) < 1.5 && Math.abs(cy(r.end.b) - (g0.H / 2 - 3)) < 1.5 && !r.mid.guides, `${cx(r.end.b).toFixed(1)},${cy(r.end.b).toFixed(1)}`);

  const gt = await geo(ids.tx), gb = await geo(ids.bx);
  r = await drag(ids.bx, gt.b.x + 3 + gb.b.w / 2, gb.H * 0.75);
  check("a box snaps its edge to another item's edge", Math.abs(r.end.b.x - gt.b.x) < 0.6 && r.mid.guides?.x.some((x) => Math.abs(x - gt.b.x) < 0.6), `${r.end.b.x.toFixed(1)} vs ${gt.b.x.toFixed(1)}`);

  await page.click("[data-ov-snap]");
  const off = await page.evaluate(() => ({ on: document.querySelector("[data-ov-snap]").classList.contains("on"), saved: localStorage.getItem("glint.ov.snap") }));
  check("the Snapping button turns snapping off and it is remembered", !off.on && off.saved === "0", JSON.stringify(off));
  const before = await geo(ids.tx);
  r = await drag(ids.tx, g0.W / 2 + 4, g0.H / 2 - 3);
  await page.evaluate(() => S.player.ov.command?.("undo") ?? (emUndo(S.player.model), S.player.edSync("overlay")));
  await sleep(100);
  const undone = await geo(ids.tx);
  check("undo puts the dragged item back", Math.abs(undone.b.x - before.b.x) < 0.5 && Math.abs(undone.b.y - before.b.y) < 0.5, `${undone.b.x.toFixed(1)} vs ${before.b.x.toFixed(1)}`);
  r = await drag(ids.tx, g0.W / 2 + 4, g0.H / 2 - 3);
  check("with snapping off the text goes where it is dropped", Math.abs(cx(r.end.b) - (g0.W / 2 + 4)) < 1.5 && !r.mid.guides);
  await page.click("[data-ov-snap]");

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `snap-test: ${failed} FAILED` : "snap-test: all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
