const http = require("http"), fs = require("fs"), path = require("path");
const { ROOT, FPS, W, H, run, ffmpeg, stillClip } = require("./common");
const { page: helpers } = require("./cases");

const UI = path.join(ROOT, "ui");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const HIDE = ".p-ui, .ov-bar, .cv-layer, .ov-ui, .fx-float, .p-audio, .e-blank-tag, .toast, #toast, .ov-offer, .med-offer { display: none !important; }";
const SIZE = [640, 360], TILE = 40;
const NO_STREAM_COPY = { fps_cap: 240 };
const MARGIN = { mean: 3, p95: 10, tile: 20 };

function serve(video) {
  const server = http.createServer((q, res) => {
    const rel = decodeURIComponent(q.url.split("?")[0]), file = rel.endsWith(".mp4") ? video : path.join(UI, rel === "/" ? "index.html" : rel);
    if (file !== video && !file.startsWith(UI)) { res.writeHead(403); return res.end(); }
    fs.stat(file, (e, st) => {
      if (e) { res.writeHead(404); return res.end(); }
      const type = TYPES[path.extname(file)] || "application/octet-stream", r = /bytes=(\d*)-(\d*)/.exec(q.headers.range || "");
      const a = r ? +r[1] || 0 : 0, b = r && r[2] ? +r[2] : st.size - 1;
      res.writeHead(r ? 206 : 200, { "Content-Type": type, "Content-Length": b - a + 1, "Accept-Ranges": "bytes", "Cache-Control": "no-store", ...(r ? { "Content-Range": `bytes ${a}-${b}/${st.size}` } : {}) });
      fs.createReadStream(file, { start: a, end: b }).pipe(res);
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

const pixels = (file, seek) => run("ffmpeg", ["-loglevel", "error", ...(seek === undefined ? [] : ["-ss", seek]), "-i", file, "-frames:v", "1", "-vf", `scale=${SIZE.join(":")}:flags=area:in_color_matrix=bt709:in_range=auto,format=rgb24`, "-f", "rawvideo", "-"]);

function compare(a, b) {
  if (a.length !== b.length || a.length !== SIZE[0] * SIZE[1] * 3) throw new Error(`pictures of ${a.length} and ${b.length} bytes`);
  const n = a.length / 3, hist = new Uint32Array(256), across = SIZE[0] / TILE, tiles = new Float64Array(across * (SIZE[1] / TILE));
  let sum = 0;
  for (let i = 0; i < a.length; i += 3) {
    let worst = 0;
    for (let c = 0; c < 3; c++) { const d = Math.abs(a[i + c] - b[i + c]); sum += d; tiles[Math.floor(i / 3 / SIZE[0] / TILE) * across + Math.floor(((i / 3) % SIZE[0]) / TILE)] += d; if (d > worst) worst = d; }
    hist[worst]++;
  }
  let left = n * 0.05, p95 = 255;
  while (p95 > 0 && (left -= hist[p95]) > 0) p95--;
  return { mean: sum / a.length, p95, tile: Math.max(...tiles) / (TILE * TILE * 3) };
}

async function sent(page, c, clean, dir, video) {
  const got = await page.evaluate(async ({ code, clean, helpers, blur, W, H }) => {
    const P = S.player, m = P.model;
    P.ov.select(null);
    emRestore(m, clean);
    Object.assign(m, { fadeIn: 0, fadeOut: 0, overlays: [], canvas: null, rotation: null, speed: 1 });
    delete m.parts;
    P.edSync("load");
    const H_ = Object.fromEntries(Object.entries(helpers).map(([k, f]) => [k, (0, eval)(`(${f})`)]));
    P.edit("overlay", (m) => new Function("m", "W", "H", ...Object.keys(H_), code)(m, W, H, ...Object.values(H_)));
    P.edSync("canvas");
    P.edSync("overlay");
    P.ov.select(null);
    const real = window.__TAURI__.core.invoke, pngs = [];
    let opts = null;
    window.__TAURI__.core.invoke = async (cmd, args) => {
      if (cmd === "editor_overlay_png") return `#${pngs.push(args.data) - 1}`;
      if (cmd !== "export_clip") return real(cmd, args);
      opts = JSON.parse(JSON.stringify(args.opts));
      throw new Error("the test has what it needs");
    };
    const look = window.edBlurLook;
    let blurLook = null;
    window.edBlurLook = (...a) => (blurLook = look(...a));
    try { if (code) await edExport(blur); else opts = emToOpts(m); }
    finally { window.__TAURI__.core.invoke = real; window.edBlurLook = look; }
    return { opts, pngs, blurLook };
  }, { code: c.edit, clean, helpers: Object.fromEntries(Object.entries(helpers).map(([k, f]) => [k, String(f)])), blur: !!c.blur, W, H });
  if (!got.opts) throw new Error("the editor sent no export");
  got.pngs.forEach((d, i) => fs.writeFileSync(path.join(dir, `overlay-${i}.png`), Buffer.from(d.split(",")[1], "base64")));
  const o = got.opts;
  for (const x of o.overlays || []) { if (x.media) x.media.path = video; else x.png = path.join(dir, `overlay-${x.png.slice(1)}.png`); }
  return { opts: o, blurLook: got.blurLook };
}

function shortened(o, end) {
  let left = end;
  const segments = [];
  for (const g of o.segments) {
    if (left <= 0) break;
    const speed = (g.speed || 1) * (o.speed || 1), len = (g.gap ?? g.end - g.start) / speed;
    segments.push(len <= left ? g : g.gap !== undefined ? { ...g, gap: left * speed } : { ...g, end: g.start + left * speed });
    left -= len;
  }
  return { ...o, segments, audio: [], tracks: [], mezzanine: false, out: { codec: "h264", encoder: "cpu", rate: "quality", quality: "high" } };
}

async function shot(page, tm, file, wait) {
  const at = await page.evaluate(async ({ tm, wait }) => {
    const P = S.player, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    P.seek(tm, false, true);
    await sleep(wait);
    const ready = () => [...document.querySelectorAll(".player video")].every((v) => !v.src || (!v.seeking && v.readyState >= 2)) && Math.abs(P.time() - tm) < 0.002;
    for (let i = 0, calm = 0; i < 100 && calm < 3; i++) { await sleep(30); calm = ready() ? calm + 1 : 0; }
    P.applyColor();
    P.edSync("overlay");
    await sleep(wait);
    const r = fxRect(document.querySelector(".ov-layer"));
    return { clip: { x: r.left, y: r.top, width: r.width, height: r.height }, off: Math.abs(P.time() - tm), out: emSrcToOut(P.model, P.time()) / (P.model.speed || 1) };
  }, { tm, wait });
  if (at.off > 0.002) throw new Error(`the preview stopped ${at.off.toFixed(3)} s beside ${tm.toFixed(3)} s`);
  await page.screenshot({ path: file, clip: at.clip });
  return at.out;
}

async function pictures({ cases, tool, work, out, save }) {
  const { chromium } = require("playwright");
  const video = stillClip(work), server = await serve(video), rows = [], edits = {};
  const windowSize = (small) => (small ? { width: 1000, height: 460 } : { width: 1900, height: 1200 });
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
  try {
    const page = await browser.newPage({ viewport: windowSize(false), deviceScaleFactor: 1 }), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
    await page.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      openClip(S.clips.find((x) => x.path === "/__test.mp4").id);
      while (!S.player) await sleep(50);
      await S.player.setEdit(true);
      await S.player.whenModel();
      while (S.player.v.readyState < 2) await sleep(50);
    });
    await page.addStyleTag({ content: HIDE });
    const clean = await page.evaluate(() => emState(S.player.model));

    let limit = null;
    for (const c of [{ name: "plain", edit: "", frames: [30] }, ...cases]) {
      const dir = path.join(work, "cases", c.name.replace(/\+/g, "plus ").replace(/ -(?=\d)/g, " minus ").replace(/[^a-z0-9]+/gi, "-"));
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const bad = (why) => rows.push({ name: c.name, state: "FAIL", what: why, known: c.known });
      let file = path.join(dir, "export.mp4");
      await page.setViewportSize(windowSize(c.small));
      try {
        const { opts, blurLook } = await sent(page, c, clean, dir, video);
        if (c.edit) edits[c.name] = opts;
        if (save) continue;
        const o = shortened(opts, Math.max(Math.max(...c.frames) / FPS + 1.5, 2.5 * (opts.fade_in || 0)));
        if (!c.edit) Object.assign(o, NO_STREAM_COPY);
        tool.export(video, o, file);
        if (blurLook) {
          tool.export(file, { color: blurLook, out: o.out }, path.join(dir, "looked.mp4"));
          file = path.join(dir, "looked.mp4");
        }
      } catch (e) { bad(`no export: ${e.message.slice(0, 400)}`); continue; }
      if (errors.length) { bad(`error in the page: ${errors.splice(0).join("; ")}`); continue; }

      const seen = {};
      const most = c.limit ? { ...limit, ...c.limit } : limit;
      const look = async (n, wait) => {
        const png = path.join(dir, `${n}-preview.png`), t = await shot(page, n / FPS + 1e-4, png, wait), seek = Math.max(0, t - 0.5 / FPS).toFixed(4);
        seen[n] = { preview: pixels(png), export: pixels(file, seek), png, seek };
        return compare(seen[n].preview, seen[n].export);
      };
      const over = (d, most) => Object.keys(MARGIN).some((k) => d[k] > most[k]);
      try {
        const found = [];
        for (const n of c.frames) {
          let d = await look(n, 60);
          if (!limit) limit = Object.fromEntries(Object.entries(MARGIN).map(([k, x]) => [k, d[k] + x]));
          else if (over(d, most)) d = await look(n, 700);
          found.push({ what: `frame ${n}`, ...d, ...(c.name === "plain" ? {} : { most }), files: [n] });
        }
        for (const side of c.steady ? ["preview", "export"] : []) found.push({ what: `${side}: ${c.steady.join(" to ")}`, ...compare(seen[c.steady[0]][side], seen[c.steady[1]][side]), most: limit, files: c.steady });
        for (const f of found) {
          f.over = !!f.most && over(f, f.most);
          if (f.over) for (const n of f.files) {
            const base = path.join(out, `${path.basename(dir)}-${n}`);
            fs.mkdirSync(out, { recursive: true });
            fs.copyFileSync(seen[n].png, `${base}-preview.png`);
            ffmpeg("-ss", seen[n].seek, "-i", file, "-frames:v", "1", `${base}-export.png`);
          }
        }
        const gone = c.known && !found.some((f) => f.over);
        for (const f of found) rows.push({ name: c.name, what: f.what, found: f, most: f.most, state: f.over ? (c.known ? "known" : "FAIL") : gone ? "GONE" : "ok", known: c.known });
      } catch (e) { bad(e.message.slice(0, 400)); }
      fs.rmSync(file, { force: true });
    }
  } finally {
    await browser.close();
    server.close();
  }
  return save ? edits : rows;
}

module.exports = { pictures };
