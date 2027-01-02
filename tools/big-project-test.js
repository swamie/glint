"use strict";
// A project of an hour with clips of very different lengths, as players make them: each clip shows its own pictures on the
// timeline, a zoom stays while the next clip loads, and the page keeps up.
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8837;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-big-"));
const HUES = ["red", "green", "blue", "orange", "purple"];
// A white frame around the picture: a zoomed one does not show it.
for (const [i, c] of HUES.entries()) execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=${c}:s=320x180:r=30`, "-vf", "drawbox=0:0:320:180:white:20", "-t", "340", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", path.join(tmp, `${i}.mp4`)]);
const LENS = [56.28, 60.45, 60.17, 60.18, 60.1, 60.05, 60.18, 2.55, 33.89, 60, 60.18, 30.02, 30.1, 30.06, 30.09, 4.98, 45.24, 45.09, 45, 45.12, 30.02, 216.12, 3.1, 338.9, ...Array.from({ length: 34 }, (_, i) => 60 + ((i * 37) % 11) / 10), 23.12, 2, 6.1, 60];
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
let slow = 0;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), rel = decodeURIComponent(u.pathname), id = +(u.searchParams.get("src") || "c0").slice(1);
  const clip = rel === "/__test.mp4", file = clip ? path.join(tmp, `${id % HUES.length}.mp4`) : path.join(ui, rel === "/" ? "index.html" : rel);
  if (clip && slow) await new Promise((r) => setTimeout(r, slow));
  fs.readFile(file, (err, d) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    if (rel === "/mock.js") {
      const s = d.toString(), i = s.indexOf("  let clips = ["), j = s.indexOf("\n  ];", i) + 5;
      d = (s.slice(0, i) + `  let clips = [${LENS.map((n, k) => `clip(${k}, "Clip ${k}", "Overwatch", ${k + 1}, ${n}, { width: 320, height: 180, fps: 30, audio_tracks: 1 })`).join(",\n")}];` + s.slice(j))
        .replace("const MOCK_VIDEO_SECS = 20;", "const MOCK_VIDEO_SECS = 4000;")
        .replace(/case "editor_thumbs":[^\n]*/, `case "editor_thumbs": (window.__thumbs ||= []).push(args); return Array.from({ length: args.count }, () => \`data:image/svg+xml,\${encodeURIComponent(\`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="hsl(\${(+args.id.slice(1) * 47) % 360} 90% 50%)"/></svg>\`)}\`);`);
    }
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ""), type = types[path.extname(file)] || "application/octet-stream";
    if (r) {
      const a = r[1] ? +r[1] : 0, b = r[2] ? +r[2] : d.length - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${a}-${b}/${d.length}`, "Accept-Ranges": "bytes" });
      return res.end(d.subarray(a, b + 1));
    }
    res.writeHead(200, { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
    res.end(d);
  });
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length && S.projects?.length);
  await page.evaluate(() => { const tour = document.querySelector("#tour"); if (typeof tourEnd === "function" && typeof tourCur !== "undefined" && tourCur) tourEnd(); tour?.remove(); });
  await page.evaluate(async (n) => {
    window.__made = 0;
    const was = Image; window.Image = class extends was { constructor(...a) { super(...a); window.__made++; } };
    const p = S.projects.find((x) => x.virtual) || S.projects[0];
    await invoke("project_add_clips", { id: p.id, ids: Array.from({ length: n }, (_, k) => `c${k}`) });
    await new Promise((r) => setTimeout(r, 300));
    projOpen(p.id);
  }, LENS.length - 1);
  await page.waitForFunction(() => S.player && S.player.sources && S.player.sources() && S.player.v.readyState >= 2, null, { timeout: 20000 });
  await page.evaluate(async () => { if (!S.player.editing) await S.player.setEdit(true); await S.player.whenModel(); });
  await page.waitForTimeout(3000);
  const made = await page.evaluate(() => ({ made: __made, asked: (window.__thumbs || []).length, want: (window.__thumbs || []).reduce((n, a) => n + a.count, 0), parts: emParts(S.player.model).length, secs: S.player.model.duration }));
  check("the project is as long as a player's", made.parts >= LENS.length && made.secs > 3500, JSON.stringify(made));
  check("the timeline loads each picture once", made.made <= made.want + 5, `${made.made} loaded, ${made.want} asked for`);
  const more = await page.evaluate(async (last) => {
    __made = 0; __thumbs.length = 0;
    const bytes = EXS.ctx.srcBytes;
    await projAdd(S.open, [last]);
    await new Promise((r) => setTimeout(r, 2500));
    return { made: __made, asked: __thumbs.length, clips: S.player.sources().length, bytes: EXS.ctx.srcBytes - bytes };
  }, `c${LENS.length - 1}`);
  check("one more clip loads only its own pictures", more.clips === made.asked + 1 && more.asked === 1 && more.made <= 20, JSON.stringify(more));
  check("and the export knows that the project is bigger", more.bytes > 1e6, `${more.bytes} bytes more`);
  // What the lane shows in the middle of each clip: its own colour, not its neighbour's.
  const wrong = await page.evaluate(() => {
    const cv = document.querySelector('.tl-lane[data-tl-lane="video"] canvas'), g = cv.getContext("2d"), k = cv.width / cv.clientWidth, out = [];
    const hue = ([r, gg, b]) => { const M = Math.max(r, gg, b), c = M - Math.min(r, gg, b); return c < 60 ? null : (60 * (M === r ? (gg - b) / c + 6 : M === gg ? (b - r) / c + 2 : (r - gg) / c + 4)) % 360; };
    const VS = S.player.sources(), P = emParts(S.player.model), r = cv.getBoundingClientRect(), at = (x) => S.player.tl.timeAtClient(r.left + x, r.top + r.height / 2);
    const seen = new Map();
    for (let x = 20; x < cv.clientWidth; x++) { const i = emPartAt(S.player.model, at(x)); if (i >= 0 && at(x) < S.player.model.duration - 1) (seen.get(i) || seen.set(i, []).get(i)).push(x); }
    for (const [i, xs] of seen) {
      const p = P[i], s = VS[emSourceAt(VS, p.src + 0.01)];
      if (p.gap || !/^c\d+$/.test(s.clip) || xs.length < 7) continue;
      const want = (+s.clip.slice(1) * 47) % 360, hues = xs.slice(2, -2).map((x) => hue(g.getImageData(Math.round((x + 0.5) * k), Math.round(cv.height * 0.35), 1, 1).data)).filter((h) => h !== null), got = hues.length ? hues.sort((a, b) => a - b)[hues.length >> 1] : null;
      const off = got === null ? 360 : Math.abs(((got - want + 540) % 360) - 180);
      if (off > 12) out.push(`${s.clip}: ${got === null ? "none" : Math.round(got)} for ${want}`);
    }
    return { out, n: P.length };
  });
  check("each clip on the timeline shows its own picture", wrong.out.length === 0, `${wrong.out.length} of ${wrong.n} wrong: ${wrong.out.slice(0, 6).join(", ")}`);

  // Zoomed clips: the white frame around each picture is out of sight, whatever is loading.
  await page.evaluate(() => S.player.edit("zoom", (m) => { m.canvas = zmNewCanvas({ w: 320, h: 180 }); for (const p of m.parts) if (!p.gap) p.zm = { z: 2, cx: 0.5, cy: 0.5 }; }));
  await page.waitForTimeout(400);
  const edge = async () => {
    const b = await page.evaluate(() => { const r = document.querySelector(".player").getBoundingClientRect(); return { x: r.x + r.width * 0.02, y: r.y + r.height * 0.5, width: 4, height: 4 }; });
    const png = (await page.screenshot({ clip: b })).toString("base64");
    return page.evaluate(async (d) => { const im = new Image(); im.src = "data:image/png;base64," + d; await im.decode(); const c = document.createElement("canvas"); c.width = c.height = 4; const g = c.getContext("2d"); g.drawImage(im, 0, 0); return [...g.getImageData(1, 1, 1, 1).data].slice(0, 3); }, png);
  };
  const white = (c) => Math.min(...c) > 200, black = (c) => Math.max(...c) < 30;
  const cut = await page.evaluate(() => emParts(S.player.model)[3].at);
  const before = await edge();
  check("a zoomed clip does not show its edge", !white(before) && !black(before), before.join());
  slow = 900;
  await page.evaluate((at) => { S.player.gapless = false; S.player.seek(at - 0.6); }, cut);
  await page.waitForFunction(() => !S.player.waits?.() && !S.player.v.seeking && S.player.v.readyState >= 2, null, { timeout: 15000 });
  await page.evaluate(() => S.player.toggle());
  const seen = [];
  for (const end = Date.now() + 4500; Date.now() < end;) { seen.push(await edge()); await page.waitForTimeout(60); }
  const after = await page.evaluate(() => S.player.time());
  await page.evaluate(() => S.player.stop());
  check("it plays on into the next clip", after > cut, `${after.toFixed(2)} s, the cut is at ${cut.toFixed(2)} s`);
  check("the zoom stays while the next clip loads", !seen.some(white) && !seen.some(black), `${seen.filter(white).length} unzoomed and ${seen.filter(black).length} black of ${seen.length} looks`);
  slow = 0;
  await page.evaluate(() => { S.player.gapless = true; });
  // Dragging over the whole project goes from clip to clip, faster than they load.
  slow = 120;
  const drag = await page.evaluate(async () => {
    const P = S.player, D = P.model.duration, seen = new Set(); let on = true;
    for (const v of document.querySelectorAll(".player video")) { const f = () => { if (!on) return; if (v === P.v) seen.add(v.getAttribute("src") + "@" + v.currentTime.toFixed(1)); v.requestVideoFrameCallback(f); }; v.requestVideoFrameCallback(f); }
    for (const t0 = performance.now(); performance.now() - t0 < 4000;) { P.seek(D * (0.2 + (performance.now() - t0) / 10000), false, true); await new Promise(requestAnimationFrame); }
    const shown = seen.size, want = P.time(); await new Promise((r) => setTimeout(r, 1500)); on = false;
    const VS = P.sources(), k = emSourceAt(VS, emToSrc(P.model, want));
    return { shown, lands: !P.waits() && Math.abs(P.time() - want) < 0.1 && P.v.getAttribute("src").includes(VS[k].clip) && Math.abs(P.v.currentTime - (emToSrc(P.model, want) - VS[k].start)) < 0.1 };
  });
  check("dragging over the project shows pictures on the way", drag.shown >= 6, `${drag.shown} in 4 s`);
  check("and ends where the playhead is", drag.lands);
  slow = 0;
  // An undo while a clip loads: the project is shorter than the place that waits.
  const undone = await page.evaluate(async () => {
    const P = S.player, D = P.model.duration, n = P.model.parts.length;
    P.edit("remove", (m) => { emRemovePiece(m, n - 1, false); emRemovePiece(m, n - 2, false); });
    P.edUndo?.();
    await new Promise((r) => setTimeout(r, 300));
    P.seek(100, false, true); P.seek(P.model.duration - 1, false, true);
    P.edit("remove", (m) => { for (let i = 0; i < 3; i++) emRemovePiece(m, m.parts.length - 1, false); });
    for (let i = 0; i < 60 && P.waits(); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 600));
    return { at: P.time(), end: P.model.duration, was: D, waits: P.waits(), hidden: [...document.querySelectorAll(".player video")].filter((v) => v !== P.v && !v.paused).length };
  });
  check("an edit while a clip loads leaves the playhead inside the project", undone.at <= undone.end + 0.01 && !undone.waits && undone.hidden === 0, JSON.stringify(undone));
  check("no error in the page", errors.length === 0, errors.slice(0, 3).join(" | "));
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "big.png") });
  await browser.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log("FAIL", e.stack); process.exit(1); });
