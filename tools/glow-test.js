const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8815;
const shots = process.argv[2] || "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-glow-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-vf", "eq=brightness=-0.32:saturation=0.45", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" ? video : path.join(root, rel);
  if (file !== video && !file.startsWith(root)) { res.writeHead(403); return res.end(); }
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
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(async () => {
    localStorage.removeItem("glint.ws");
    const c = S.clips.find((x) => x.path === "/__test.mp4");
    openClip(c.id);
    S.player.setEdit(true);
    await S.player.whenModel();
  });
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  await page.evaluate(() => document.querySelector(".viewer").__wsSetTab?.("fx", false));
  await sleep(300);

  const tiles = await page.evaluate(() => {
    const strip = document.querySelector(".v-edit > .e-fx-cats");
    const shown = [...document.querySelectorAll(".v-edit > .e-sec.e-fx")].filter((s) => s.offsetHeight > 0).map((s) => s.className);
    return { strip: !!strip && strip.offsetHeight > 0, n: strip ? strip.querySelectorAll("[data-ws-fx]").length : 0, tips: strip ? [...strip.querySelectorAll("[data-ws-fx]")].map((b) => b.title) : [], shown, titles: [...document.querySelectorAll(".v-edit > .e-sec.e-fx > .e-title")].filter((x) => x.offsetHeight > 0).length };
  });
  check("the Effects tab has a row of tiles", tiles.strip && tiles.n >= 5, JSON.stringify(tiles.tips));
  check("every tile names its effect in a tooltip", tiles.tips.every((x) => x.length > 2));
  check("one kind of effect shows at a time, with no folding title", tiles.shown.length === 1 && tiles.titles === 0, JSON.stringify(tiles.shown));
  if (shots) await page.screenshot({ path: path.join(shots, "1-shake-tiles.png") });

  await page.click('[data-ws-fx="glow"]');
  await sleep(150);
  check("the glow tile shows the Impact glow page", await page.evaluate(() => { const s = document.querySelector(".e-fx-glow"); return !!s && s.offsetHeight > 0 && [...document.querySelectorAll(".v-edit > .e-sec.e-fx")].filter((x) => x.offsetHeight > 0).length === 1; }));
  check("the picked tile is remembered", await page.evaluate(() => JSON.parse(localStorage.getItem("glint.ws") || "{}").fxCat === "glow"));

  await page.evaluate(() => S.player.seek(3, false, true));
  await sleep(300);
  await page.click('[data-fx-glow="stim"]');
  await sleep(200);
  const g = await page.evaluate(() => { const o = S.player.model.overlays.find((x) => x.kind === "color" && x.glow > 0); return o ? { ...o, sel: S.player.ov._st.sel === o.id, ctl: !!document.querySelector('.e-fx-glow input[data-fx="gop"]') } : null; });
  check("a glow tile adds a glow at the playhead", g && Math.abs(g.from - 3) < 0.05 && g.color === "#38a8ff", JSON.stringify(g));
  check("the new glow is picked and its controls show", g && g.sel && g.ctl);
  check("the Effects tab stays open (the Overlays tab does not take over)", await page.evaluate(() => document.querySelector(".v-edit").dataset.wsTab === "fx"));

  const sample = async (tm) => {
    await page.evaluate((x) => S.player.seek(x, false, true), tm);
    await sleep(350);
    return page.evaluate(() => {
      const cv = document.querySelector(".ov-glow");
      if (cv.hidden) return { W: cv.width, H: cv.height, edge: { r: 0, g: 0, b: 0, a: 0 }, top: { a: 0 }, mid: { a: 0 }, in10: { a: 0 }, aspect: 16 / 9, blend: getComputedStyle(cv).mixBlendMode };
      const W = cv.width, H = cv.height, d = cv.getContext("2d").getImageData(0, 0, W, H).data;
      const at = (fx, fy) => { const i = (Math.floor(fy * (H - 1)) * W + Math.floor(fx * (W - 1))) * 4; return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] / 255 }; };
      return { W, H, edge: at(0.002, 0.5), top: at(0.5, 0.004), mid: at(0.5, 0.5), in10: at(0.1, 0.5), aspect: cv.clientWidth / cv.clientHeight, blend: getComputedStyle(cv).mixBlendMode };
    });
  };
  const peak = await sample(g.from + g.fin + 0.001);
  check("preview: strong and blue at the edges at its brightest", peak.edge.a > g.opacity * 0.9 && peak.edge.b > peak.edge.r, JSON.stringify(peak.edge));
  check("preview: the glow is light (a screen blend), as the export's", peak.blend === "screen", peak.blend);
  check("preview: nothing in the middle", peak.mid.a < 0.01, JSON.stringify(peak.mid));
  const exp10 = g.opacity * ovAlpha(0.1 + 0.5 / peak.W, 0.5, peak.aspect, g.glow);
  check("preview: the glow's falloff is the one the code says", Math.abs(peak.in10.a - exp10) < 0.03, `${peak.in10.a.toFixed(3)} vs ${exp10.toFixed(3)}`);
  if (shots) await page.screenshot({ path: path.join(shots, "2-glow-peak.png") });
  const half = await sample(g.to - g.fout / 2);
  check("preview: half its strength half way through its fade away", Math.abs(half.edge.a - peak.edge.a / 2) < 0.04, `${half.edge.a.toFixed(3)} vs ${(peak.edge.a / 2).toFixed(3)}`);
  const after = await sample(g.to + 0.1);
  check("preview: gone after its end", after.edge.a < 0.01);

  const ex = await page.evaluate(async () => {
    window.__mockCalls.length = 0;
    const out = await S.player.ov.exportPngs();
    const call = window.__mockCalls.find(([c]) => c === "editor_overlay_png");
    const img = new Image();
    img.src = call[1].data;
    await img.decode();
    const cv = document.createElement("canvas");
    cv.width = img.width; cv.height = img.height;
    const ctx = cv.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const W = cv.width, H = cv.height, d = ctx.getImageData(0, 0, W, H).data;
    const at = (fx, fy) => { const i = (Math.floor(fy * (H - 1)) * W + Math.floor(fx * (W - 1))) * 4; return { r: d[i] / 255, g: d[i + 1] / 255, b: d[i + 2] / 255, a: d[i + 3] / 255 }; };
    return { out, W, H, edge: at(0.002, 0.5), mid: at(0.5, 0.5), in10: at(0.1, 0.5) };
  });
  const e0 = ex.out[0] || {};
  check("export: one picture for the glow, with its fades, laid on as light", ex.out.length === 1 && e0.light === true && Math.abs(e0.fade_in - g.fin) < 1e-3 && Math.abs(e0.fade_out - g.fout) < 1e-3 && Math.abs(e0.from - g.from) < 1e-3, JSON.stringify(e0));
  check("export: its picture is the light on black (no see-through)", ex.edge.a === 1 && ex.mid.a === 1 && ex.mid.r + ex.mid.g + ex.mid.b < 0.01, JSON.stringify(ex.mid));
  check("export: at the clip's own size", ex.W === 1280 && ex.H === 720, `${ex.W}x${ex.H}`);
  // The preview's canvas holds color and alpha; the screen blend adds color x alpha. The export's picture is that product.
  const lit = (p) => ({ r: (p.r / 255) * p.a, g: (p.g / 255) * p.a, b: (p.b / 255) * p.a });
  const pe = lit(peak.edge), pi = lit(peak.in10);
  check("export: the same light as the preview at its brightest", Math.abs(ex.edge.b - pe.b) < 0.03 && Math.abs(ex.edge.r - pe.r) < 0.03 && Math.abs(ex.in10.b - pi.b) < 0.03, `edge b ${ex.edge.b.toFixed(3)}/${pe.b.toFixed(3)} r ${ex.edge.r.toFixed(3)}/${pe.r.toFixed(3)} in10 b ${ex.in10.b.toFixed(3)}/${pi.b.toFixed(3)}`);

  await page.evaluate(() => S.player.seek(S.player.model.overlays.find((x) => x.glow > 0).from + 0.08, false, true));
  await sleep(250);
  await page.evaluate(() => { const r = document.querySelector('.e-fx-glow input[data-fx="gop"]'); r.value = "90"; r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.evaluate(() => { const r = document.querySelector('.e-fx-glow input[data-fx="gsize"]'); r.value = "35"; r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.evaluate(() => { const c = document.querySelector(".e-fx-glow input[data-fx-glowcolor]"); c.value = "#ff2b3a"; c.dispatchEvent(new Event("input", { bubbles: true })); c.dispatchEvent(new Event("change", { bubbles: true })); });
  await sleep(250);
  const g2 = await page.evaluate(() => S.player.model.overlays.find((x) => x.glow > 0));
  check("Strength, Size and Color change the glow", Math.abs(g2.opacity - 0.9) < 1e-6 && Math.abs(g2.glow - 0.35) < 1e-6 && g2.color === "#ff2b3a", JSON.stringify(g2));
  const red = await sample(g2.from + g2.fin + 0.001);
  check("preview: the new color and strength show", red.edge.r > red.edge.b && red.edge.a > 0.85, JSON.stringify(red.edge));
  if (shots) await page.screenshot({ path: path.join(shots, "3-glow-red.png") });

  await page.click('[data-ws-fx="shake"]');
  await page.evaluate(() => { S.player.ov.select(null); });
  await sleep(100);
  await page.evaluate(() => S.player.ov.select(S.player.model.overlays.find((x) => x.glow > 0).id));
  await sleep(200);
  check("picking a glow opens the glow tile", await page.evaluate(() => document.querySelector(".e-fx-glow").offsetHeight > 0 && document.querySelector('[data-ws-fx="glow"]').classList.contains("on")));

  await page.evaluate(() => { S.player.ov.select(null); S.player.seek(8, false, true); });
  await sleep(200);
  await page.click('[data-fx-act="glowBlink"]');
  await sleep(200);
  const blinks = await page.evaluate(() => S.player.model.overlays.filter((x) => x.glow > 0 && x.from >= 7.9));
  check("Double blink adds two glows in a row", blinks.length === 2 && blinks[1].from >= blinks[0].to, JSON.stringify(blinks.map((b) => [b.from, b.to])));

  await page.click('[data-ws-fx="shake"]');
  await page.evaluate(() => S.player.seek(12, false, true));
  await sleep(150);
  await page.click('.e-fx-shake [data-fx-preset="impact"]');
  await page.click('.e-fx-shake [data-fx-act="addShake"]');
  await sleep(200);
  check("a shake is added from the Shake tile", await page.evaluate(() => S.player.model.overlays.some((x) => x.kind === "shake" && x.preset === "impact" && Math.abs(x.from - 12) < 0.05)));
  if (shots) {
    await page.click('[data-ws-fx="vel"]');
    await sleep(200);
    await page.screenshot({ path: path.join(shots, "4-velocity-tiles.png") });
    await page.click('[data-ws-fx="glow"]');
    await page.evaluate(() => { S.player.ov.select(null); });
    await sleep(200);
    await page.screenshot({ path: path.join(shots, "5-glow-tiles.png") });
  }

  const undo = await page.evaluate(() => { const m = S.player.model; let k = 0; while (m.overlays.some((x) => x.glow > 0) && k++ < 20) { emUndo(m); S.player.edSync("overlay"); } return { left: m.overlays.filter((x) => x.glow > 0).length, steps: k }; });
  check("undo takes the glows back", undo.left === 0, JSON.stringify(undo));

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `glow-test: ${failed} FAILED` : "glow-test: all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

function ovAlpha(x, y, aspect, size) {
  globalThis.t = globalThis.t || ((k) => k);
  return require(path.join(__dirname, "..", "ui", "overlays.js")).ovGlowAlpha(x, y, aspect, size);
}
