const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8817;
const shots = process.argv[2] || "";

globalThis.t = globalThis.t || ((s) => s);
const em = require(path.join(ui, "editmodel.js"));
{
  const sp = (deg) => em.emRotSplit({ deg });
  assert.deepStrictEqual(sp(90), { q: 1, rest: 0 });
  assert.deepStrictEqual(sp(-90), { q: 3, rest: 0 });
  assert.deepStrictEqual(sp(180), { q: 2, rest: 0 });
  assert.deepStrictEqual(sp(100), { q: 1, rest: 10 });
  assert.deepStrictEqual(sp(-10), { q: 0, rest: -10 });
  assert.deepStrictEqual(em.emRotSplit(null), { q: 0, rest: 0 });
  assert.strictEqual(em.emRotNorm(270), -90);
  assert.strictEqual(em.emRotNorm(-180), 180);
  assert.strictEqual(em.emRotNorm(450), 90);
  assert.deepStrictEqual(em.emRotSize({ deg: 90 }, 1280, 720), { w: 720, h: 1280 });
  assert.deepStrictEqual(em.emRotSize({ deg: 10 }, 1280, 720), { w: 1280, h: 720 });
  assert.strictEqual(em.emRotZoom({ deg: 10, fill: false }, 1280, 720), 1);
  const a = (10 * Math.PI) / 180, z = Math.max((1280 * Math.cos(a) + 720 * Math.sin(a)) / 1280, (1280 * Math.sin(a) + 720 * Math.cos(a)) / 720);
  assert(Math.abs(em.emRotZoom({ deg: 10, fill: true }, 1280, 720) - z) < 1e-9, "zoom to fill");
  assert(!em.emRotOk({ deg: NaN }) && !em.emRotOk("90") && em.emRotOk({ deg: -45 }), "emRotOk");

  const m = em.emNew(10, [{ index: 0, title: "Track 1" }]);
  assert(!em.emRotOn(m) && em.emIsPlainCut(m) && !("rotation" in em.emToOpts(m)), "a new clip is not turned");
  em.emSnapshot(m);
  m.rotation = { deg: 90, fill: true };
  assert(em.emRotOn(m) && !em.emIsPlainCut(m) && em.emChanged(m), "a turned clip is a change and never a quick cut");
  assert.deepStrictEqual(em.emToOpts(m).rotation, { deg: 90, fill: true });
  em.emUndo(m);
  assert.strictEqual(m.rotation, null, "undo takes the turn back");
  em.emRedo(m);
  assert.deepStrictEqual(m.rotation, { deg: 90, fill: true }, "redo brings it again");
  const saved = em.emStateSave(m, []);
  assert(em.emStateOk(saved) && saved.rotation.deg === 90, "saved with the project");
  assert(!em.emStateOk({ ...saved, rotation: { deg: "x" } }), "a bad saved rotation is refused");
  console.log("PASS rotation math, undo and saved state");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-rot-"));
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
  const turnDiff = (deg) => page.evaluate((deg) => {
    const v = S.player.v, view = document.querySelector(".cv-view");
    const f = document.createElement("canvas");
    f.width = v.videoWidth; f.height = v.videoHeight;
    f.getContext("2d").drawImage(v, 0, 0);
    const fp = f.getContext("2d"), vp = view.getContext("2d");
    let sum = 0, n = 0;
    for (let i = 1; i <= 8; i++) for (let j = 1; j <= 6; j++) {
      const u = i / 9, w = j / 7;
      const [x, y] = deg === 90 ? [w, 1 - u] : deg === -90 ? [1 - w, u] : deg === 180 ? [1 - u, 1 - w] : [u, w];
      const a = fp.getImageData(Math.floor(x * f.width) - 1, Math.floor(y * f.height) - 1, 3, 3).data;
      const b = vp.getImageData(Math.floor(u * view.width) - 1, Math.floor(w * view.height) - 1, 3, 3).data;
      for (let k = 0; k < a.length; k += 4) { sum += (Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2])) / 3; n++; }
    }
    return sum / n;
  }, deg);
  const state = () => page.evaluate(() => {
    const P = S.player, view = document.querySelector(".cv-view"), layer = document.querySelector(".ov-layer");
    const vr = view.getBoundingClientRect(), lr = layer?.getBoundingClientRect();
    return {
      rot: P.model.rotation, size: P.cv.size(), hidden: view.hidden, view: [vr.width, vr.height], layer: lr ? [lr.width, lr.height] : null,
      videoHidden: getComputedStyle(P.v).opacity === "0", fill: document.querySelector('.e-cv [data-cv="fill"]')?.checked ?? null,
      deg: document.querySelector('.e-cv [data-cv="deg"]')?.value ?? null,
    };
  });
  const corners = () => page.evaluate(() => {
    const view = document.querySelector(".cv-view"), g = view.getContext("2d"), W = view.width, H = view.height;
    return [[2, 2], [W - 5, 2], [2, H - 5], [W - 5, H - 5]].map(([x, y]) => { const d = g.getImageData(x, y, 3, 3).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += d[k] + d[k + 1] + d[k + 2]; return s / (d.length / 4) / 3; });
  });

  let s0 = await state();
  check("the Canvas section has the rotation buttons, an angle box and a slider", await page.evaluate(() => !!document.querySelector('.e-cv [data-cv-act="rot-right"]') && !!document.querySelector('.e-cv [data-cv-act="rot-left"]') && !!document.querySelector('.e-cv [data-cv="deg"]') && !!document.querySelector('.e-cv [data-cv="degr"]')));
  check("not turned at first: no stand-in canvas, the video itself shows", !s0.rot && !s0.size && s0.hidden && !s0.videoHidden, JSON.stringify(s0));

  await page.click('.e-cv [data-cv-act="rot-right"]');
  await sleep(300);
  let s1 = await state();
  check("Rotate right turns the picture 90 degrees and makes it portrait", s1.rot?.deg === 90 && s1.size?.width === 720 && s1.size?.height === 1280 && !s1.hidden && s1.videoHidden && Math.abs(s1.view[0] / s1.view[1] - 720 / 1280) < 0.02, JSON.stringify(s1));
  check("the overlays lie on the turned picture", s1.layer && Math.abs(s1.layer[0] - s1.view[0]) < 1 && Math.abs(s1.layer[1] - s1.view[1]) < 1, JSON.stringify(s1.layer));
  let d90 = await turnDiff(90), dWrong = await turnDiff(-90);
  check("the preview is the frame turned clockwise", d90 < 14 && dWrong > d90 + 20, `diff ${d90.toFixed(1)}, the other way ${dWrong.toFixed(1)}`);
  await shot("1-rotated-right.png");
  const opts = await page.evaluate(() => emToOpts(S.player.model));
  check("the export options carry the rotation", opts.rotation?.deg === 90 && !opts.canvas, JSON.stringify(opts.rotation));

  await page.evaluate(() => { S.player.command("undo"); });
  await sleep(250);
  let s2 = await state();
  check("undo takes the turn back", !s2.rot && !s2.size && s2.hidden && !s2.videoHidden, JSON.stringify(s2));
  await page.click('.e-cv [data-cv-act="rot-left"]');
  await sleep(150);
  await page.click('.e-cv [data-cv-act="rot-left"]');
  await sleep(300);
  let s3 = await state();
  const d180 = await turnDiff(180);
  check("two left turns make half a turn, upside down, landscape", s3.rot?.deg === 180 && s3.size?.width === 1280 && d180 < 14, `${JSON.stringify(s3.rot)} diff ${d180.toFixed(1)}`);

  await page.fill('.e-cv [data-cv="deg"]', "10");
  await page.press('.e-cv [data-cv="deg"]', "Enter");
  await sleep(300);
  let s4 = await state(), c4 = await corners();
  check("10 degrees keeps the landscape shape, zoom to fill is on and covers the corners", s4.rot?.deg === 10 && s4.size?.width === 1280 && s4.fill === true && c4.filter((x) => x > 20).length >= 3, `${JSON.stringify(s4)} corners ${c4.map((x) => x.toFixed(0))}`);
  await shot("2-ten-degrees-fill.png");
  await page.click('.e-cv [data-cv="fill"]');
  await sleep(300);
  let s5 = await state(), c5 = await corners();
  check("without zoom to fill the corners are black", s5.rot?.deg === 10 && s5.fill === false && c5.every((x) => x < 12), `corners ${c5.map((x) => x.toFixed(0))}`);
  await shot("3-ten-degrees-black-corners.png");

  const undoLen = await page.evaluate(() => S.player.model.undo.length);
  await page.evaluate(() => {
    const el = document.querySelector('.e-cv [data-cv="degr"]');
    el.focus();
    for (const x of [12, 16, 20, 25]) { el.value = String(x); el.dispatchEvent(new Event("input", { bubbles: true })); }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await sleep(250);
  const sl = await page.evaluate(() => ({ deg: S.player.model.rotation?.deg, undo: S.player.model.undo.length }));
  check("dragging the slider turns it and is one undo step", sl.deg === 25 && sl.undo === undoLen + 1, JSON.stringify(sl) + ` before ${undoLen}`);

  await page.evaluate(() => { const P = S.player; P.cv.setSize(1080, 1920); });
  await page.click('.e-cv [data-cv-act="rot-reset"]');
  await sleep(200);
  await page.click('.e-cv [data-cv-act="rot-right"]');
  await sleep(300);
  const pcs = await page.evaluate(() => {
    const m = S.player.model, C = m.canvas, src = cvPic(m, S.player.clipMeta || {}, S.player.v);
    return { rot: m.rotation, src, pieces: C.pieces.map((p) => ({ place: (p.w * C.width) / (p.h * C.height), cut: (p.sw * src.w) / (p.sh * src.h), inside: p.sx >= -1e-6 && p.sy >= -1e-6 && p.sx + p.sw <= 1 + 1e-6 && p.sy + p.sh <= 1 + 1e-6 })) };
  });
  check("a 9:16 canvas on a turned picture: each piece keeps its shape, inside the turned picture", pcs.rot?.deg === 90 && pcs.src.w === 720 && pcs.pieces.length > 0 && pcs.pieces.every((p) => Math.abs(p.place - p.cut) < 0.01 && p.inside), JSON.stringify(pcs));
  await shot("4-vertical-canvas-turned.png");
  await page.selectOption('.e-cv [data-cv="shape"]', "off");
  await page.click('.e-cv [data-cv-act="rot-reset"]');
  await sleep(200);
  const box = await page.evaluate(() => { const r = document.querySelector(".ov-layer").getBoundingClientRect(); return { x: r.left + r.width * 0.8, y: r.top + r.height * 0.8 }; });
  await page.mouse.click(box.x, box.y, { button: "right" });
  await sleep(250);
  const menu = await page.evaluate(() => [...document.querySelectorAll("[data-med]")].map((b) => b.dataset.med));
  check("the picture's right-click menu offers Rotate left and Rotate right", menu.includes("rot-left") && menu.includes("rot-right"), JSON.stringify(menu));
  await shot("5-right-click-menu.png");
  if (menu.includes("rot-right")) {
    await page.evaluate(() => document.querySelector('[data-med="rot-right"]').click());
    await sleep(300);
    const s6 = await state();
    check("Rotate right from the menu turns the picture", s6.rot?.deg === 90 && s6.size?.width === 720, JSON.stringify(s6.rot));
  }

  const ui = () => page.evaluate(() => { const el = document.querySelector(".player .p-ui"), b = el.querySelector(".p-bar, .p-row"); return { op: getComputedStyle(el).opacity, pe: b ? getComputedStyle(b).pointerEvents : "" }; });
  await page.evaluate(() => { S.player.cv.setArrange?.(false); });
  const u0 = await ui();
  await page.evaluate(() => {
    const st = S.player.ov._st, m = S.player.model;
    const tx = ovMake("text", st.style, [0.4, 0.85], [0.6, 0.95], m.duration);
    tx.text = "Low text";
    m.overlays.push(tx);
    S.player.edSync("overlay");
    S.player.ov.select(tx.id);
  });
  await sleep(250);
  const u1 = await ui();
  await shot("6-selected-no-controls.png");
  await page.evaluate(() => S.player.ov.select(null));
  await sleep(250);
  const u2 = await ui();
  check("the playback controls hide while a text is selected and come back after", u0.op === "1" && u1.op === "0" && u1.pe === "none" && u2.op === "1" && u2.pe !== "none", JSON.stringify([u0, u1, u2]));
  await page.evaluate(() => { S.player.cv.setSize(1080, 1920); S.player.cv.setArrange(true, "result"); });
  await sleep(250);
  const u3 = await ui();
  await page.evaluate(() => { S.player.cv.setArrange(false); });
  await sleep(250);
  const u4 = await ui();
  check("they hide while the canvas pieces are arranged", u3.op === "0" && u4.op === "1", JSON.stringify([u3, u4]));

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `rotate-test: ${failed} FAILED` : "rotate-test: all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
