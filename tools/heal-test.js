const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8822;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-heal-"));
const good = path.join(tmp, "good.mp4"), bad = path.join(tmp, "bad.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "240", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", good]);
const d = fs.readFileSync(good);
d.fill(0, Math.floor(d.length * 0.6), Math.floor(d.length * 0.6) + 300000); // (moov is at the end: the damage is media data)
fs.writeFileSync(bad, d);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" ? bad : path.join(ui, rel === "/" ? "index.html" : rel);
  if (rel !== "/__test.mp4" && !file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err) { res.writeHead(404); return res.end(); }
    const type = types[path.extname(file)] || "application/octet-stream";
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (r) {
      const a = r[1] ? +r[1] : 0, b = r[2] ? +r[2] : st.size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${a}-${b}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": b - a + 1 });
      return fs.createReadStream(file, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes" });
    fs.createReadStream(file).pipe(res);
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  for (const edit of [true, false]) {
    const r = await page.evaluate(async (edit) => {
      const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const until = async (fn, ms = 8000) => { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) return false; await sleep(50); } return true; };
      if (S.open) closeClip();
      await sleep(200);
      openClip("c2");
      await until(() => S.player);
      const P = S.player;
      if (edit) { await P.setEdit(true); await P.whenModel(); }
      await until(() => P.v.readyState >= 2);
      const out = [], reaches = { 10: 12.5, 3: 4.5, 17: 18, 2: 3.5 };
      for (const at of [10, 3, 17, 12.4, 2]) {
        if (P.playing()) P.stop();
        P.seek(at);
        await sleep(300);
        P.toggle();
        await sleep(3500);
        if (reaches[at]) await until(() => P.time() > reaches[at]);
        out.push({ at, t: +P.time().toFixed(2), playing: P.playing(), err: P.v.error ? P.v.error.code : 0, heal: P.heal ? P.heal.n : -1 });
        P.stop();
        await sleep(200);
      }
      return out;
    }, edit);
    const w = edit ? "editor" : "viewer";
    const by = (at) => r.find((x) => x.at === at);
    check(`${w}: plays into the damage and on past it`, by(10).t > 12.5 && by(10).err === 0, JSON.stringify(by(10)));
    check(`${w}: the video was loaded again after the error`, by(10).heal > 0, JSON.stringify(by(10)));
    check(`${w}: a later play from a good place runs`, by(3).t > 4.5 && by(3).err === 0, JSON.stringify(by(3)));
    check(`${w}: a play after the damage runs`, by(17).t > 18 && by(17).err === 0, JSON.stringify(by(17)));
    check(`${w}: after a play inside the damage, the next play from a good place runs`, by(2).t > 3.5 && by(2).err === 0, JSON.stringify(by(2)));
  }
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
