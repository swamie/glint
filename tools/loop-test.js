const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8814;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-loop-"));
const video = path.join(tmp, "test.mp4");
const ff = (args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args]);
ff(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
const media = { "/__test.mp4": video };
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".m4a": "audio/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = media[rel] || path.join(ui, rel === "/" ? "index.html" : rel);
  if (!media[rel] && !file.startsWith(ui)) { res.writeHead(403); return res.end(); }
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

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => {
    localStorage.removeItem("glint.loop");
    localStorage.removeItem("glint.loopTimes");
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms = 8000) => { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) throw new Error("timed out: " + fn); await sleep(30); } };
    const btn = () => document.querySelector('#modal [data-p="loop"]');
    window.__lp = {
      sleep, until, btn,
      async open() {
        if (S.open) closeClip();
        await sleep(200);
        openClip("c2");
        await until(() => S.player && S.player.v.readyState >= 2);
        return S.player;
      },
      async end(P, editing) {
        const len = editing ? P.v.duration : P.v.duration;
        P.seek(len - 0.4);
        if (P.v.paused) P.toggle();
        const t0 = performance.now();
        let sawEnd = false;
        while (performance.now() - t0 < 4000) {
          await sleep(30);
          const now = editing ? P.tlNow?.() ?? P.v.currentTime : P.v.currentTime;
          if (now > len - 0.15) sawEnd = true;
          if (sawEnd && now < 1.5 && !P.v.paused) return "again";
          if (sawEnd && P.v.paused) { await sleep(300); if (P.v.paused) return "stopped"; } // "pause" comes just before "ended"
        }
        return "timeout";
      },
    };
  });

  let r = await page.evaluate(async () => { const P = await __lp.open(); return { loop: P.loop, native: P.v.loop, end: await __lp.end(P) }; });
  check("off by default: the clip stops at its end", !r.loop && !r.native && r.end === "stopped", JSON.stringify(r));

  r = await page.evaluate(async () => { const P = S.player; __lp.btn().click(); await __lp.sleep(50); return { on: __lp.btn().classList.contains("on"), native: P.v.loop, n: __lp.btn().dataset.n, title: __lp.btn().title, end: await __lp.end(P) }; });
  check("click: loop forever, the video loops", r.on && r.native && r.n === "" && r.end === "again", JSON.stringify(r));

  r = await page.evaluate(async () => {
    const P = S.player;
    __lp.btn().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await __lp.sleep(50);
    const items = [...document.querySelectorAll(".e-pop [data-e-pick]")].map((b) => b.textContent);
    document.querySelector('.e-pop [data-e-pick="3"]').click();
    await __lp.sleep(50);
    const out = { items, times: P.loopTimes, native: P.v.loop, badges: [__lp.btn().dataset.n], ends: [] };
    for (let i = 0; i < 3; i++) { out.ends.push(await __lp.end(P)); out.badges.push(__lp.btn().dataset.n); }
    out.title = __lp.btn().title;
    return out;
  });
  check("right-click lists Off, Forever and play counts", r.items.length === 8 && r.items[0] === "Off" && r.items[1] === "Forever" && r.items[2] === "2 times", JSON.stringify(r.items));
  check("3 times: plays three times, then stops", r.times === 3 && !r.native && r.ends.join() === "again,again,stopped", JSON.stringify(r.ends));
  check("3 times: the badge counts the plays left (3, 2, 1, back to 3)", r.badges.join() === "3,2,1,3", JSON.stringify(r.badges));
  check("3 times: the tooltip says so and names the right-click", /plays 3 times/.test(r.title) && /Right-click/.test(r.title), r.title);

  r = await page.evaluate(async () => { const P = S.player; return [await __lp.end(P), await __lp.end(P), await __lp.end(P)]; });
  check("played again: the count starts over", r.join() === "again,again,stopped", JSON.stringify(r));

  r = await page.evaluate(async () => { const P = await __lp.open(); return { loop: P.loop, times: P.loopTimes, n: __lp.btn().dataset.n, on: __lp.btn().classList.contains("on") }; });
  check("remembered for the next clip", r.loop && r.times === 3 && r.n === "3" && r.on, JSON.stringify(r));

  r = await page.evaluate(async () => {
    const P = S.player;
    P.setLoop(true, 2);
    await P.setEdit(true);
    await P.whenModel();
    await __lp.until(() => P.v.readyState >= 2);
    const out = { native: P.v.loop, ends: [] };
    for (let i = 0; i < 2; i++) out.ends.push(await __lp.end(P, true));
    out.title = __lp.btn().title;
    return out;
  });
  check("editing: 2 times plays twice, then stops", !r.native && r.ends.join() === "again,stopped", JSON.stringify(r));
  check("editing: the tooltip shows the editor's shortcut", /Shift\+L/.test(r.title), r.title);

  r = await page.evaluate(async () => {
    const P = S.player;
    await P.setEdit(false);
    __lp.btn().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await __lp.sleep(50);
    document.querySelector('.e-pop [data-e-pick="-1"]').click();
    await __lp.sleep(50);
    return { loop: P.loop, native: P.v.loop, saved: localStorage.getItem("glint.loop"), end: await __lp.end(P) };
  });
  check("Off from the list: stops at the end, saved off", !r.loop && !r.native && r.saved === "0" && r.end === "stopped", JSON.stringify(r));

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
