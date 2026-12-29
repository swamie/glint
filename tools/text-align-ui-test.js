const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8823;
const shots = process.argv[2] || "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-align-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-vf", "eq=brightness=-0.32:saturation=0.45", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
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
    localStorage.removeItem("glint.ov.style");
    const c = S.clips.find((x) => x.path === "/__test.mp4");
    openClip(c.id);
    S.player.setEdit(true);
    await S.player.whenModel();
  });
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  await page.evaluate(() => document.querySelector(".viewer").__wsSetTab?.("ov", false));
  await sleep(300);

  await page.click('.ov-tool[data-ov-tool="text"]');
  await sleep(150);
  if (shots) await page.screenshot({ path: path.join(shots, "0-tool.png") });
  const lb = await page.evaluate(() => { const r = document.querySelector(".ov-layer").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  check("the Text tool shows the Alignment buttons", await page.evaluate(() => document.querySelectorAll(".ov-align [data-ov-align]").length === 3));
  await page.mouse.click(lb.x + lb.w * 0.3, lb.y + lb.h * 0.3);
  await sleep(150);
  await page.keyboard.type("Short");
  await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
  await page.keyboard.type("A much longer line");
  await page.click('[data-ov-align="center"]');
  await sleep(100);
  const typing = await page.evaluate(() => ({ align: getComputedStyle(document.querySelector(".ov-edit")).textAlign, open: !document.querySelector(".ov-edit").hidden }));
  check("centering while typing centers the text box", typing.open && typing.align === "center", JSON.stringify(typing));
  await page.keyboard.press("Enter");
  await sleep(150);

  const state = () => page.evaluate(() => {
    const o = S.player.model.overlays.find((x) => x.kind === "text");
    const st = S.player.ov._st;
    const b = ovTextBox(o, st.W, st.H, (t, px, f) => { const c = document.createElement("canvas").getContext("2d"); c.font = ovFont(px, f); return c.measureText(t).width; });
    return { o, b, on: [...document.querySelectorAll(".ov-align [data-ov-align]")].filter((x) => x.classList.contains("on")).map((x) => x.dataset.ovAlign) };
  });
  const inkRows = () => page.evaluate(async () => {
    window.__mockCalls.length = 0;
    await S.player.ov.exportPngs();
    const call = window.__mockCalls.find(([c]) => c === "editor_overlay_png");
    const img = new Image(); img.src = call[1].data; await img.decode();
    const cv = document.createElement("canvas"); cv.width = img.width; cv.height = img.height;
    const ctx = cv.getContext("2d"); ctx.drawImage(img, 0, 0);
    const W = cv.width, H = cv.height, d = ctx.getImageData(0, 0, W, H).data;
    const o = S.player.model.overlays.find((x) => x.kind === "text");
    const px = o.size * H, lines = [];
    for (let i = 0; i < 2; i++) {
      const y0 = Math.floor(o.y * H + i * px * 1.2 + px * 0.3), y1 = Math.floor(o.y * H + i * px * 1.2 + px * 0.8);
      let L = W, R = -1;
      for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 200) { if (x < L) L = x; if (x > R) R = x; }
      lines.push([L / W, R / W]);
    }
    return lines;
  });

  let s = await state();
  check("the new text is centered and its button is on", s.o.align === "center" && s.on.join() === "center", JSON.stringify({ align: s.o.align, on: s.on }));
  let ink = await inkRows();
  const mid = (l) => (l[0] + l[1]) / 2;
  check("export: centered lines share their middle", Math.abs(mid(ink[0]) - mid(ink[1])) < 0.004, JSON.stringify(ink));
  if (shots) await page.screenshot({ path: path.join(shots, "1-center.png") });
  const box0 = s.b;

  await page.click('[data-ov-align="right"]');
  await sleep(150);
  s = await state();
  ink = await inkRows();
  check("right: stored, button on", s.o.align === "right" && s.on.join() === "right");
  check("right: the text stays where it was", Math.abs(s.b.x - box0.x) < 0.5 && Math.abs(s.b.y - box0.y) < 0.5, `${s.b.x} vs ${box0.x}`);
  check("export: right aligned lines end at the same place", Math.abs(ink[0][1] - ink[1][1]) < 0.004, JSON.stringify(ink));
  check("right: the handle is on the left", await page.evaluate(() => { const o = S.player.model.overlays.find((x) => x.kind === "text"); const st = S.player.ov._st; return ovHandles(o, st.W, st.H, ovMeasure)[0].k === "sw"; }));
  if (shots) { await page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.kind === "text").id)); await sleep(100); await page.screenshot({ path: path.join(shots, "2-right.png") }); }

  await page.click('[data-ov-align="left"]');
  await sleep(150);
  s = await state();
  ink = await inkRows();
  check("left: no alignment stored, button on", !("align" in s.o) && s.on.join() === "left");
  check("left: the text stays where it was", Math.abs(s.b.x - box0.x) < 0.5);
  check("export: left aligned lines start at the same place", Math.abs(ink[0][0] - ink[1][0]) < 0.004, JSON.stringify(ink));
  if (shots) await page.screenshot({ path: path.join(shots, "3-left.png") });

  await page.keyboard.press("Control+z");
  await sleep(150);
  s = await state();
  check("undo brings the alignment back", s.o.align === "right", String(s.o.align));
  check("the next new text remembers the alignment", await page.evaluate(() => JSON.parse(localStorage.getItem("glint.ov.style") || "{}").align === "left"));
  check("no errors in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
