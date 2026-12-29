//   node tools/text-mask-test.js [shots folder] [zoom chain printer]
// The printer is a build of textmask::zoom_chain that takes (mask json, width, height, from, to, rate) and prints the
// filter chain; without it the zoom render is not compared.
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8831;
const shots = process.argv[2] || "";
const chainPrinter = process.argv[3] || "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-tmask-"));
const video = path.join(tmp, "test.mp4");
const W = 1920, H = 1080, FPS = 60;
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${W}x${H}:rate=${FPS}`, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-vf", "lutyuv=y='val*0.35+165'", "-t", "8", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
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
const pngOf = (dataUrl, name) => { const f = path.join(tmp, name); fs.writeFileSync(f, Buffer.from(dataUrl.split(",")[1], "base64")); return f; };

function rawFrame(args, at, w, h) {
  const buf = execFileSync("ffmpeg", ["-loglevel", "error", ...args, "-ss", String(at), "-frames:v", "1", "-s", `${w}x${h}`, "-pix_fmt", "gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 28 });
  return buf;
}
const holeStats = (isHole, w, h) => {
  let x0 = w, x1 = -1, y0 = h, y1 = -1, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isHole(x, y)) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, x1, y0, y1, n };
};
function compare(prev, rend, w, h) {
  let both = 0, either = 0;
  for (let i = 0; i < w * h; i++) { const a = prev[i], b = rend[i]; if (a && b) both++; if (a || b) either++; }
  const P = holeStats((x, y) => prev[y * w + x], w, h), R = holeStats((x, y) => rend[y * w + x], w, h), k = W / w;
  return { iou: either ? both / either : 1, edge: Math.max(Math.abs(P.x0 - R.x0), Math.abs(P.x1 - R.x1), Math.abs(P.y0 - R.y0), Math.abs(P.y1 - R.y1)) * k, P, R };
}

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(async () => {
    localStorage.removeItem("glint.ws");
    localStorage.removeItem("glint.ov.style");
    const c = S.clips.find((x) => x.path === "/__test.mp4");
    openClip(c.id);
    S.player.setEdit(true);
    await S.player.whenModel();
  });
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  await page.evaluate(() => document.querySelector(".viewer").__wsSetTab?.("overlays", false));
  await sleep(300);
  errors.length = 0;

  await page.click(".ov-bar [data-ov-mask]");
  await sleep(200);
  const mask = () => page.evaluate(() => S.player.model.overlays.find((x) => x.kind === "mask"));
  let o = await mask();
  check("the toolbar button adds a Text mask", !!o && o.font === "glint:montserrat" && o.italic === true && o.color === "#000000" && o.opacity === 1 && o.align === "center", JSON.stringify(o));
  const panel = await page.evaluate(() => ({
    kind: document.querySelector("[data-ov-hkind]")?.textContent,
    inputs: [...document.querySelectorAll(".e-ov [data-ov-input]")].map((x) => x.dataset.ovInput),
    content: !!document.querySelector("[data-ov-text]"),
    focused: document.activeElement?.matches?.("[data-ov-text]"),
    anims: [...document.querySelectorAll('[data-ov-input="anim"] option')].map((x) => x.value),
    keyframes: !!document.querySelector(".e-ov button[data-kf]"),
  }));
  check("the panel has the Text mask settings", ["font", "size", "spacing", "italic", "color", "opacity", "invert", "anim"].every((k) => panel.inputs.includes(k)) && panel.content && panel.kind === "Text mask", JSON.stringify(panel));
  check("the text box is focused to type over the default", panel.focused);
  check("three animations and no keyframes", panel.anims.join() === "none,zoom,fade" && !panel.keyframes, JSON.stringify(panel));

  await page.fill("[data-ov-text]", "WATER HOLE");
  await page.locator("[data-ov-text]").blur();
  await page.evaluate(() => { const r = document.querySelector('[data-ov-input="size"]'); r.value = "45"; r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); });
  await sleep(150);
  await page.evaluate(() => {
    const o = S.player.model.overlays.find((x) => x.kind === "mask");
    const st = S.player.ov._st, b = ovTextBox(o, st.W, st.H);
    o.x = 0.5; o.y = 0.5 - b.h / st.H / 2;
    o.from = 1; o.to = 7;
    S.player.ov.select(null);
  });
  await page.evaluate(() => { const v = document.querySelector("video"); v.currentTime = 4; return new Promise((r) => v.addEventListener("seeked", r, { once: true })); });
  await sleep(250);
  o = await mask();
  check("a long title runs off the edges at 45 %", await page.evaluate(() => { const o = S.player.model.overlays.find((x) => x.kind === "mask"); const st = S.player.ov._st; const b = ovTextBox(o, st.W, st.H); return b.x < 0 && b.x + b.w > st.W; }));
  if (shots) {
    await page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.kind === "mask").id));
    await sleep(150);
    await page.screenshot({ path: path.join(shots, "1-water-hole.png") });
    await page.evaluate(() => S.player.ov.select(null));
    await sleep(150);
  }

  const previewHoles = (invert) => page.evaluate((invert) => {
    const art = document.querySelector(".ov-art"), w = 480, h = 270;
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const g = cv.getContext("2d"); g.drawImage(art, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data, out = [];
    for (let i = 0; i < w * h; i++) out.push(invert ? (d[i * 4 + 3] > 127 ? 1 : 0) : (d[i * 4 + 3] < 128 ? 1 : 0));
    return out;
  }, invert);
  const exportList = () => page.evaluate(async () => {
    window.__mockCalls.length = 0;
    const list = await S.player.ov.exportPngs();
    return { list, data: window.__mockCalls.filter(([c]) => c === "editor_overlay_png").map(([, a]) => a.data) };
  });
  const renderHoles = (args, at, invert) => {
    const f = rawFrame(args, at, 480, 270), out = new Array(480 * 270);
    for (let i = 0; i < out.length; i++) out[i] = invert ? (f[i] < 40 ? 1 : 0) : (f[i] > 100 ? 1 : 0);
    return out;
  };
  const staticArgs = (png, a, b) => ["-i", video, "-f", "image2", "-pattern_type", "none", "-i", png, "-filter_complex", `[1:v]scale=${W}:${H},format=rgba[op];[0:v][op]overlay=0:0:enable='between(t,${a},${b})',format=yuv420p`];

  let ex = await exportList();
  check("a still mask exports one full-size picture", ex.list.length === 1 && !ex.list[0].mask && ex.data.length === 1);
  let png = pngOf(ex.data[0], "still.png");
  let c = compare(await previewHoles(false), renderHoles(staticArgs(png, 1, 7), 4, false), 480, 270);
  check("still: preview and render letters match", c.iou > 0.96 && c.edge <= 8, `IoU ${c.iou.toFixed(3)}, worst edge ${c.edge.toFixed(1)} px`);
  const outside = renderHoles(staticArgs(png, 1, 7), 0.5, false);
  check("before its start the clip plays normally", outside.reduce((a, b) => a + b, 0) > 480 * 270 * 0.9);

  const pick = () => page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.kind === "mask").id));
  await pick();
  await page.selectOption('[data-ov-input="anim"]', "fade");
  await sleep(100);
  o = await mask();
  check("Fade in and out sets both fades and shows their row", o.fin > 0 && o.fout > 0 && !o.anim && await page.evaluate(() => !!document.querySelector('[data-ov-ifade="fin"]')), JSON.stringify({ fin: o.fin, fout: o.fout }));
  ex = await exportList();
  check("fade: exported as a still with fades", ex.list.length === 1 && ex.list[0].fade_in > 0 && ex.list[0].fade_out > 0, JSON.stringify(ex.list[0]));

  await page.selectOption('[data-ov-input="anim"]', "zoom");
  await sleep(100);
  o = await mask();
  check("Zoom in replaces the fades", o.anim === "zoom" && !o.fin && !o.fout);
  const scaleAt = (tm) => page.evaluate((tm) => { const o = S.player.model.overlays.find((x) => x.kind === "mask"); return ovMaskScaleAt(o, ovMaskProgress(o, tm)); }, tm);
  check("zoom goes 100 % to 130 % over its time", Math.abs((await scaleAt(1)) - 1) < 1e-9 && Math.abs((await scaleAt(4)) - 1.15) < 1e-9 && Math.abs((await scaleAt(7)) - 1.3) < 1e-9);
  await page.evaluate(() => S.player.ov.select(null));
  ex = await exportList();
  const zm = ex.list[0].mask;
  check("zoom: exports a letters band with its zoom", ex.list.length === 1 && !!zm && zm.zoom.length === 2 && zm.zoom[0][1] === 1 && zm.zoom[1][1] === 1.3, JSON.stringify(zm));
  const band = await page.evaluate((d) => new Promise((r) => { const i = new Image(); i.onload = () => r([i.width, i.height]); i.src = d; }), ex.data[0]);
  check("zoom: a title over the whole frame zooms one full-size picture", zm.x === 0 && zm.y === 0 && zm.w === 1 && zm.h === 1 && band[0] === W && band[1] === H, `${band} for ${zm.w * W}x${zm.h * H}`);
  const zoomArgs = (entry, data, name) => {
    const file = pngOf(data, name);
    const chain = execFileSync(chainPrinter, [JSON.stringify(entry.mask), String(W), String(H), String(entry.from), String(entry.to), String(FPS)]).toString().trim();
    return ["-i", video, "-f", "image2", "-pattern_type", "none", "-i", file, "-filter_complex", `[0:v]null[vb];${chain};[vo0]format=yuv420p`];
  };
  for (const at of [2.5, 5.5]) {
    await page.evaluate((at) => { const v = document.querySelector("video"); v.currentTime = at; return new Promise((r) => v.addEventListener("seeked", r, { once: true })); }, at);
    await sleep(200);
    if (shots && at === 5.5) await page.screenshot({ path: path.join(shots, "2-zoom.png") });
    if (!chainPrinter) continue;
    c = compare(await previewHoles(false), renderHoles(zoomArgs(ex.list[0], ex.data[0], "band.png"), at, false), 480, 270);
    check(`zoom at ${at} s: preview and render letters match`, c.iou > 0.95 && c.edge <= 8, `IoU ${c.iou.toFixed(3)}, worst edge ${c.edge.toFixed(1)} px`);
  }

  await page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.kind === "mask").id));
  await sleep(100);
  await page.click('[data-ov-input="invert"]');
  await page.selectOption('[data-ov-input="anim"]', "none");
  await page.evaluate(() => S.player.ov.select(null));
  await sleep(200);
  o = await mask();
  check("Fill outside is stored", o.invert === true && !o.anim);
  ex = await exportList();
  png = pngOf(ex.data[0], "invert.png");
  c = compare(await previewHoles(true), renderHoles(staticArgs(png, 1, 7), 5.5, true), 480, 270);
  check("fill outside: preview and render letters match", c.iou > 0.95 && c.edge <= 8, `IoU ${c.iou.toFixed(3)}, worst edge ${c.edge.toFixed(1)} px`);
  if (shots) await page.screenshot({ path: path.join(shots, "3-fill-outside.png") });

  await page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.kind === "mask").id));
  await page.click('[data-ov-input="invert"]');
  await page.fill("[data-ov-text]", "GG");
  await page.locator("[data-ov-text]").blur();
  await page.evaluate(() => S.player.ov.select(null));
  await sleep(150);
  ex = await exportList();
  png = pngOf(ex.data[0], "short.png");
  c = compare(await previewHoles(false), renderHoles(staticArgs(png, 1, 7), 5.5, false), 480, 270);
  check("short word: preview and render letters match", c.iou > 0.95 && c.edge <= 8, `IoU ${c.iou.toFixed(3)}, worst edge ${c.edge.toFixed(1)} px`);
  if (shots) await page.screenshot({ path: path.join(shots, "4-short-word.png") });

  await pick();
  await page.click('[data-ov-input="invert"]');
  await page.selectOption('[data-ov-input="anim"]', "zoom");
  await page.evaluate(() => { const o = S.player.model.overlays.find((x) => x.kind === "mask"); o.size = 0.2; S.player.ov.select(null); });
  ex = await exportList();
  const small = ex.list[0].mask, smallPic = await page.evaluate((d) => new Promise((r) => { const i = new Image(); i.onload = () => r([i.width, i.height]); i.src = d; }), ex.data[0]);
  check("zoom, fill outside: a small word zooms a band around it drawn at twice the size", small.w < 0.5 && small.h < 0.5 && Math.abs(smallPic[0] - small.w * W * 2) <= 2 && Math.abs(smallPic[1] - small.h * H * 2) <= 2, `${smallPic} for ${small.w * W}x${small.h * H}`);
  if (chainPrinter) {
    await page.evaluate(() => { const v = document.querySelector("video"); v.currentTime = 5.5; return new Promise((r) => v.addEventListener("seeked", r, { once: true })); });
    await sleep(200);
    c = compare(await previewHoles(true), renderHoles(zoomArgs(ex.list[0], ex.data[0], "small-zoom.png"), 5.5, true), 480, 270);
    check("zoom, fill outside at 5.5 s: preview and render letters match", c.iou > 0.9 && c.edge <= 8, `IoU ${c.iou.toFixed(3)}, worst edge ${c.edge.toFixed(1)} px`);
  }
  await pick();
  await page.click('[data-ov-input="invert"]');
  await page.selectOption('[data-ov-input="anim"]', "none");
  await page.evaluate(() => { S.player.model.overlays.find((x) => x.kind === "mask").size = 0.45; });

  await page.evaluate(() => { const o = S.player.model.overlays.find((x) => x.kind === "mask"); o.text = 'A: "50%" \\ \'B\''; S.player.ov.select(o.id); S.player.ov.select(null); });
  ex = await exportList();
  check("colons, quotes, % and backslashes export as a picture with no text in the filter", ex.list.length === 1 && !JSON.stringify(ex.list[0]).includes("50%"));

  await page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.kind === "mask").id));
  await page.fill("[data-ov-text]", "WATER HOLE");
  await page.locator("[data-ov-text]").blur();
  await page.selectOption('[data-ov-input="anim"]', "zoom");
  await page.evaluate(() => S.player.ov.select(null));
  const perf = await page.evaluate(async () => {
    const ov = S.player.ov, v = document.querySelector("video"), paint = ov.paint.bind(ov), times = [], gaps = [];
    ov.paint = (tm) => { const a = performance.now(); paint(tm); times.push(performance.now() - a); };
    const there = new Promise((r) => v.addEventListener("seeked", r, { once: true }));
    S.player.seek(1.2, false, true);
    await there;
    await v.play();
    let last = performance.now();
    await new Promise((r) => { const end = last + 3000; const f = () => { const n = performance.now(); gaps.push(n - last); last = n; if (n < end) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
    v.pause();
    ov.paint = paint;
    times.sort((a, b) => a - b);
    return { frames: times.length, median: times[times.length >> 1], p95: times[Math.floor(times.length * 0.95)], max: times[times.length - 1], late: gaps.filter((g) => g > 25).length, rafs: gaps.length };
  });
  console.log(`INFO preview paint per frame: median ${perf.median.toFixed(2)} ms, p95 ${perf.p95.toFixed(2)} ms, max ${perf.max.toFixed(2)} ms over ${perf.frames} paints; ${perf.late} of ${perf.rafs} animation frames came late (> 25 ms)`);
  check("preview paint stays well under a 60 fps frame", perf.p95 < 8, `p95 ${perf.p95.toFixed(2)} ms`);
  const base = await page.evaluate(async () => {
    const v = document.querySelector("video"), gaps = [];
    S.player.model.overlays = [];
    S.player.ov.select(null);
    const there = new Promise((r) => v.addEventListener("seeked", r, { once: true }));
    S.player.seek(1.2, false, true);
    await there;
    await v.play();
    let last = performance.now();
    await new Promise((r) => { const end = last + 3000; const f = () => { const n = performance.now(); gaps.push(n - last); last = n; if (n < end) requestAnimationFrame(f); else r(); }; requestAnimationFrame(f); });
    v.pause();
    return { late: gaps.filter((g) => g > 25).length, rafs: gaps.length };
  });
  console.log(`INFO same playback with no overlay: ${base.late} of ${base.rafs} animation frames came late`);

  check("no errors or warnings in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
