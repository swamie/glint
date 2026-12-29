const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8819;
const shots = process.argv[2] || "";

globalThis.t = globalThis.t || ((s) => s);
Object.assign(globalThis, require(path.join(ui, "keyframes.js")));
const cv = require(path.join(ui, "canvas.js"));
const em = require(path.join(ui, "editmodel.js"));
{
  const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
  const src = { w: 1280, h: 720 };
  const C = { width: 1080, height: 1920, background: "none", pieces: [{ id: "a", sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 607.5 / 1920 }] };
  cv.cvTrim(C, src);
  assert.deepStrictEqual([C.width, C.height], [1080, 608], "trimmed to the picture");
  const p = C.pieces[0];
  assert(near(p.x, 0) && near(p.y, 0) && near(p.w, 1) && near(p.h, 1), "the piece fills it");
  assert.strictEqual(cv.cvTrim(C, src), C);
  assert.deepStrictEqual([C.width, C.height], [1080, 608], "trimming twice changes nothing");
  const K = { width: 1920, height: 1080, background: "none", pieces: [{ id: "k", sx: 0, sy: 0, sw: 1, sh: 1, x: 0.25, y: 0.25, w: 0.5, h: 0.5, keys: [{ t: 0, x: 0.25, y: 0.25, w: 0.5, h: 0.5, cx: 0.5, cy: 0.5, zoom: 0.75 }] }] };
  cv.cvTrim(K, src);
  assert.deepStrictEqual([K.width, K.height], [960, 540]);
  assert(near(K.pieces[0].keys[0].zoom, 0.75) && near(K.pieces[0].keys[0].x, 0) && near(K.pieces[0].keys[0].w, 1), "keys follow, same scale");
  cv.cvScaleTo(K, 480, 270);
  assert(near(K.pieces[0].keys[0].zoom, 0.375) && near(K.pieces[0].w, 1), "scaled: fractions stay, the zoom halves");
  const T = { width: 1000, height: 1000, background: "none", pieces: [{ id: "t", sx: 0, sy: 0, sw: 1, sh: 1, x: 0.25, y: 0.4, w: 0.5, h: 0.2, r: 90 }] };
  cv.cvTrim(T, src);
  assert.deepStrictEqual([T.width, T.height], [200, 500], "a quarter-turned 500x200 piece needs 200x500");
  const Cc = { width: 1000, height: 1000 };
  const p0 = { sx: 0, sy: 0, sw: 1, sh: 1, x: 0.3, y: 0.3, w: 0.4, h: 0.4, r: 30 };
  const q = cv.cvResultDragTurned(p0, "se", 0.05, 0.05, Cc);
  const nw0 = cv.cvCorners(p0, Cc)[0], nw1 = cv.cvCorners(q, Cc)[0];
  assert(near(nw0[0], nw1[0], 1e-6) && near(nw0[1], nw1[1], 1e-6) && q.w > p0.w, "corner drag keeps the far corner");
  const pc = { ...p0, sx: 0.25, sw: 0.5 };
  const e = cv.cvResultDragTurned(pc, "e", 0.05, 0, Cc), w0 = cv.cvCorners(pc, Cc), w1 = cv.cvCorners(e, Cc);
  assert(near(w0[0][0], w1[0][0]) && near(w0[0][1], w1[0][1]) && near(w0[3][0], w1[3][0]) && near(w0[3][1], w1[3][1]) && e.w > pc.w && near(e.h, pc.h), "edge drag keeps the other side");
  assert.strictEqual(cv.cvTurnDrag(0, 0, 0, 0, -10, 10, 0, false, false), 90, "a quarter of a circle is 90");
  assert(Math.abs(cv.cvTurnDrag(0, 0, 0, 0, -10, 10, -9, false, false) - 48.01) < 0.01, "free in between");
  assert.strictEqual(cv.cvTurnDrag(0, 0, 0, 0, -10, 10, -9.6, false, true) !== 90, true, "Alt: no settling");
  assert.strictEqual(cv.cvTurnDrag(0, 0, 0, 0, -10, 10, -9, true, false), 45, "Shift: 15 degree steps");
  assert.strictEqual(cv.cvRotOf({ r: 270 }), -90);
  assert.strictEqual(cv.cvNorm({ width: 100, height: 100, background: "none", pieces: [{ sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 1, r: 12.5 }] }).pieces[0].r, 12.5, "rotation saved");
  assert.strictEqual(cv.cvNorm({ width: 100, height: 100, background: "none", pieces: [] }).background, "none");
  const m = em.emNew(10, [{ index: 0, title: "Track 1" }]);
  m.canvas = { width: 640, height: 360, background: "none", pieces: [{ id: "x", sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 1, r: 30 }] };
  const o = em.emToOpts(m);
  assert(o.canvas.pieces[0].r === 30 && o.canvas.background === "none", "the export gets the rotation");
  m.canvas.pieces[0].r = 0;
  assert(!("r" in em.emToOpts(m).canvas.pieces[0]), "no rotation, no field");
  console.log("PASS canvas trim, scale, turned drags and saved rotation");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-cvt-"));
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
    const c = S.clips.find((x) => x.path === "/__test.mp4");
    openClip(c.id);
    S.player.setEdit(true);
    await S.player.whenModel();
  });
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  await page.evaluate(() => document.querySelector(".viewer").__wsSetTab?.("clip", false));
  await page.evaluate(async () => { const v = S.player.v; v.pause(); v.currentTime = 1.5; await new Promise((r) => v.addEventListener("seeked", r, { once: true })); });
  await sleep(800);
  await page.evaluate(() => document.querySelector(".viewer").__wsOpenSec?.(document.querySelector(".e-cv")));
  await sleep(300);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }); };
  const model = () => page.evaluate(() => JSON.parse(JSON.stringify(S.player.model.canvas)));
  const pieceDiff = () => page.evaluate(() => {
    const v = S.player.v, view = document.querySelector(".cv-view"), C = S.player.model.canvas, p = C.pieces[0];
    const f = document.createElement("canvas");
    f.width = v.videoWidth; f.height = v.videoHeight;
    f.getContext("2d").drawImage(v, 0, 0);
    const fp = f.getContext("2d"), vp = view.getContext("2d"), k = view.width / C.width;
    const a = ((p.r || 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    const mx = (p.x + p.w / 2) * C.width, my = (p.y + p.h / 2) * C.height, hw = (p.w * C.width) / 2, hh = (p.h * C.height) / 2;
    let sum = 0, n = 0;
    for (let i = 1; i <= 8; i++) for (let j = 1; j <= 6; j++) {
      const lx = (i / 9 - 0.5) * 2 * hw * 0.9, ly = (j / 7 - 0.5) * 2 * hh * 0.9;
      const X = mx + lx * c - ly * s, Y = my + lx * s + ly * c;
      if (X < 2 || Y < 2 || X > C.width - 3 || Y > C.height - 3) continue;
      const u = p.sx + ((lx + hw) / (2 * hw)) * p.sw, w = p.sy + ((ly + hh) / (2 * hh)) * p.sh;
      const A = fp.getImageData(Math.floor(u * f.width) - 1, Math.floor(w * f.height) - 1, 3, 3).data;
      const B = vp.getImageData(Math.floor(X * k) - 1, Math.floor(Y * k) - 1, 3, 3).data;
      for (let q = 0; q < A.length; q += 4) { sum += (Math.abs(A[q] - B[q]) + Math.abs(A[q + 1] - B[q + 1]) + Math.abs(A[q + 2] - B[q + 2])) / 3; n++; }
    }
    return n ? sum / n : 999;
  });

  check("without a canvas the Canvas section offers Transform", await page.evaluate(() => !!document.querySelector('.e-cv [data-cv-act="transform"]')));
  await page.click('.e-cv [data-cv-act="transform"]');
  await sleep(300);
  let C = await model();
  const st = await page.evaluate(() => ({ arrange: S.player.cv._st.arrange, sel: S.player.cv._st.sel, rot: !!document.querySelector(".cv-h-rot"), field: !!document.querySelector('.e-cv [data-cv="prot"]'), scale: document.querySelector('.e-cv [data-cv="pscale"]')?.value }));
  check("Transform makes a 1280x720 canvas with one full piece, selected, with a turn handle, Rotation and Scale", C && C.width === 1280 && C.height === 720 && C.pieces.length === 1 && st.arrange && st.sel === C.pieces[0].id && st.rot && st.field && st.scale === "100", JSON.stringify({ C, st }));

  await page.fill('.e-cv [data-cv="prot"]', "90");
  await page.press('.e-cv [data-cv="prot"]', "Enter");
  await sleep(300);
  C = await model();
  const d90 = await pieceDiff();
  check("Rotation 90 turns the piece and the preview shows it turned", C.pieces[0].r === 90 && d90 < 16, `r ${C.pieces[0].r} diff ${d90.toFixed(1)}`);
  const hp = await page.evaluate(() => {
    const h = document.querySelector(".cv-h-rot").getBoundingClientRect(), b = document.querySelector(".cv-box.on").getBoundingClientRect();
    return { hx: h.left + h.width / 2, hy: h.top + h.height / 2, mx: b.left + b.width / 2, my: b.top + b.height / 2 };
  });
  await page.mouse.move(hp.hx, hp.hy);
  await page.mouse.down();
  const R = Math.hypot(hp.hx - hp.mx, hp.hy - hp.my), a1 = Math.atan2(hp.hy - hp.my, hp.hx - hp.mx) - (60 * Math.PI) / 180;
  for (let k = 1; k <= 6; k++) { const a = Math.atan2(hp.hy - hp.my, hp.hx - hp.mx) - ((10 * k) * Math.PI) / 180; await page.mouse.move(hp.mx + R * Math.cos(a), hp.my + R * Math.sin(a)); await sleep(20); }
  await page.mouse.up();
  await sleep(300);
  C = await model();
  check("dragging the turn handle 60 degrees back turns the piece to 30", Math.abs(C.pieces[0].r - 30) < 1.5, `r ${C.pieces[0].r} (${a1.toFixed(2)})`);
  const d30 = await pieceDiff();
  check("the preview follows a turn of 30 degrees", d30 < 18, `diff ${d30.toFixed(1)}`);
  await page.fill('.e-cv [data-cv="pscale"]', "50");
  await page.press('.e-cv [data-cv="pscale"]', "Enter");
  await sleep(300);
  C = await model();
  const p = C.pieces[0];
  check("Scale 50% halves the piece about its middle", Math.abs(p.w - 0.5) < 0.002 && Math.abs(p.h - 0.5) < 0.002 && Math.abs(p.x - 0.25) < 0.002 && Math.abs(p.y - 0.25) < 0.002, JSON.stringify(p));
  await shot("1-turned-piece.png");
  const undoOne = await page.evaluate(() => { S.player.command("undo"); return JSON.parse(JSON.stringify(S.player.model.canvas.pieces[0])); });
  check("undo takes the scale back, the turn stays", Math.abs(undoOne.w - 1) < 0.002 && Math.abs(undoOne.r - 30) < 1.5, JSON.stringify(undoOne));

  await page.evaluate(() => { S.player.cv.setArrange(false); S.player.model.canvas = null; S.player.edSync("canvas"); });
  await sleep(200);
  await page.selectOption('.e-cv [data-cv="shape"]', "custom");
  await sleep(300);
  await page.evaluate(() => { const m = S.player.model; m.canvas.background = "black"; m.canvas.pieces = [{ id: "own", sx: 0, sy: 0, sw: 1, sh: 1, x: 0, y: 0, w: 1, h: 607.5 / 1920 }]; S.player.edSync("canvas"); });
  await sleep(300);
  await shot("2-black-space-before.png");
  const opts0 = await page.evaluate(() => [...document.querySelectorAll('.e-cv [data-cv="bg"] option')].map((o) => o.textContent));
  check("the Background list offers None (fit canvas to picture)", opts0.includes("None (fit canvas to picture)"), JSON.stringify(opts0));
  await page.selectOption('.e-cv [data-cv="bg"]', "none");
  await sleep(300);
  C = await model();
  const size = await page.evaluate(() => [document.querySelector('.e-cv [data-cv="w"]')?.value, document.querySelector('.e-cv [data-cv="h"]')?.value]);
  const eo = await page.evaluate(() => emToOpts(S.player.model).canvas);
  check("None cuts the canvas to the picture: 1080x608, the piece fills it, the export gets that size", C.width === 1080 && C.height === 608 && Math.abs(C.pieces[0].h - 1) < 1e-6 && Math.abs(C.pieces[0].y) < 1e-6 && size[0] === "1080" && size[1] === "608" && eo.width === 1080 && eo.height === 608, JSON.stringify({ C, size, eo }));
  await shot("3-background-none.png");
  await page.fill('.e-cv [data-cv="w"]', "1920");
  await page.press('.e-cv [data-cv="w"]', "Enter");
  await sleep(300);
  C = await model();
  check("with None, a new width scales the picture and the height follows", C.width === 1920 && C.height === 1080 && Math.abs(C.pieces[0].w - 1) < 1e-6 && Math.abs(C.pieces[0].h - 1) < 1e-3, `${C.width}x${C.height}`);
  await page.selectOption('.e-cv [data-cv="shape"]', "9:16");
  await sleep(300);
  C = await model();
  check("picking a shape again leaves None (black background, the shape's size)", C.width === 1080 && C.height === 1920 && C.background === "black", `${C.width}x${C.height} ${C.background}`);

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `canvas-transform-test: ${failed} FAILED` : "canvas-transform-test: all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
