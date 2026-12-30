const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8813;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-pb-"));
const video = path.join(tmp, "test.mp4"), song = path.join(tmp, "song.m4a");
const ff = (args) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...args]);
ff(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
ff(["-f", "lavfi", "-i", "aevalsrc=0.3*sin(2*PI*(300*t+10*t*t)):s=48000", "-t", "30", "-c:a", "aac", song]);
const media = { "/__test.mp4": video, "/__song.m4a": song };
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

const PAGE_LIB = () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 8000) => { const t0 = performance.now(); while (!fn()) { if (performance.now() - t0 > ms) throw new Error("timed out: " + fn); await sleep(50); } };
  window.__pb = {
    sleep, until,
    async open(kind) {
      if (S.open) closeClip();
      await sleep(200);
      if (kind === "project") projOpen(S.projects.find((x) => /Three sources/.test(x.name)).id);
      else openClip("c2");
      await until(() => S.player);
      const P = S.player;
      await P.setEdit(true);
      await P.whenModel();
      if (kind === "project") await until(() => P.sources());
      await until(() => P.v.readyState >= 2);
      return P;
    },
    cut(P, cuts, drop) {
      P.edit("cut", (m) => { for (const t of cuts) emSplitAt(m, t); });
      for (const at of drop.slice().sort((a, b) => b - a)) {
        const i = emPieceList(P.model).findIndex((q) => Math.abs(q.at - at) < 0.01);
        P.edit("rm", (m) => emRemovePiece(m, i, false));
      }
    },
    async song(P, at = 0) {
      const row = P.addFileRow({ path: "/__song.m4a", title: "Song", duration: 30, per_second: 50, peaks: [] }, at);
      await until(() => { const s = P.src.get(row.id); return s && s.state === "on" && s.a && s.a.readyState >= 2; });
      return row;
    },
    async play(P, from, ms) {
      P.stop();
      P.seek(from);
      await until(() => !P.v.seeking);
      await sleep(400);
      const VS = P.sources(), m = P.model;
      const songs = [...P.src.values()].filter((s) => s.kind === "file"), starts = emPieceList(m).map((q) => q.at);
      const rec = { songOff: [], frames: [], songEv: [], wrongFile: [], wrongPlace: [], jumps: [] };
      const t0 = performance.now(), T = () => Math.round(performance.now() - t0);
      const offs = [];
      for (const s of songs) for (const e of ["seeking", "pause", "play"]) {
        const fn = () => rec.songEv.push({ t: T(), row: s.id, e, at: +s.a.currentTime.toFixed(3), tl: +P.time().toFixed(3) });
        s.a.addEventListener(e, fn);
        offs.push(() => s.a.removeEventListener(e, fn));
      }
      let on = true, last = null, cutSince = 0;
      const loop = () => {
        if (!on) return;
        const now = performance.now(), tl = P.time();
        if (P.playing() && !P.v.seeking && P.v.readyState >= 2) {
          const s = emToSrc(m, tl);
          // The clock is up to a frame ahead of the picture, and a cut waits for the old piece's last frame to have had its time.
          const atCut = starts.some((at) => at > 0 && tl >= at - 1e-3 && tl < at + 1 / 30);
          if (!atCut) cutSince = 0;
          else cutSince ||= now;
          if (VS && !(atCut && now - cutSince < 40)) {
            const k = emSourceAt(VS, s), att = P.v.getAttribute("src") || "";
            if (!att.includes(VS[k].path)) rec.wrongFile.push({ t: T(), tl: +tl.toFixed(2), want: VS[k].path, has: att });
            const local = s - VS[k].start;
            if (Math.abs(P.v.currentTime - local) > 0.25) rec.wrongPlace.push({ t: T(), tl: +tl.toFixed(2), want: +local.toFixed(2), has: +P.v.currentTime.toFixed(2) });
          }
          if (last && now - last.at < 200) {
            const d = tl - last.tl - (now - last.at) / 1000;
            if (Math.abs(d) > 0.15) rec.jumps.push({ t: T(), from: +last.tl.toFixed(2), to: +tl.toFixed(2), wallMs: Math.round(now - last.at) });
          }
          if (now - t0 > 800) for (const so of songs) {
            const row = m.audio.find((r) => r.id === so.id);
            if (row && !so.a.paused && !so.a.seeking && emRowCovers(row, tl, m)) rec.songOff.push(Math.abs(so.a.currentTime - emRowFileAt(m, row, tl)));
          }
          last = { at: now, tl };
          rec.frames.push(+tl.toFixed(3));
        } else last = null;
        requestAnimationFrame(loop);
      };
      P.toggle();
      loop();
      await sleep(ms);
      on = false;
      P.stop();
      for (const f of offs) f();
      rec.end = +P.time().toFixed(2);
      rec.cuts = P.cutLog.slice();
      rec.frames = rec.frames.length;
      const o = rec.songOff.sort((a, b) => a - b);
      rec.songOff = o.length ? { n: o.length, median: +o[o.length >> 1].toFixed(3), p95: +o[Math.floor(o.length * 0.95)].toFixed(3), max: +o[o.length - 1].toFixed(3) } : null;
      return rec;
    },
  };
};

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length && S.projects?.length);
  await page.evaluate(PAGE_LIB);
  const songSeeks = (r, from = 1) => r.songEv.filter((e) => e.e === "seeking" && e.t > from * 1000).length;
  const songPauses = (r) => r.songEv.filter((e) => e.e === "pause").length;

  const r1 = await page.evaluate(async () => {
    const P = await __pb.open("project");
    __pb.cut(P, [4, 6, 10, 12, 24, 26], [4, 10, 24]);
    await __pb.song(P, 0);
    return __pb.play(P, 0, 22000);
  });
  check("project: the playhead runs on with the clock through every cut (no part skipped)", r1.jumps.length === 0, JSON.stringify(r1.jumps.slice(0, 3)));
  check("project: the video plays the right clip's file at every frame", r1.wrongFile.length === 0, `${r1.wrongFile.length} of ${r1.frames}: ${JSON.stringify(r1.wrongFile[0] || "")}`);
  check("project: the video plays the right part of the file at every frame", r1.wrongPlace.length === 0, `${r1.wrongPlace.length} of ${r1.frames}: ${JSON.stringify(r1.wrongPlace[0] || "")}`);
  check("project: played on past four cuts", r1.end > 21 && r1.cuts.length >= 4, `end ${r1.end}, cuts ${JSON.stringify(r1.cuts)}`);
  check("project: the song is never sought at a cut", songSeeks(r1) === 0, JSON.stringify(r1.songEv.filter((e) => e.e === "seeking").slice(0, 4)));
  check("project: the song stays in step with the picture", r1.songOff && r1.songOff.median < 0.04 && r1.songOff.p95 < 0.1, JSON.stringify(r1.songOff));
  check("project: the song never pauses while playing", songPauses(r1) === 0, JSON.stringify(r1.songEv.filter((e) => e.e === "pause").slice(0, 4)));

  const r2 = await page.evaluate(async () => {
    const P = S.player, out = [];
    for (const [at, ms] of [[18.5, 2600], [3, 2500], [19, 2400], [2.5, 3000], [14.5, 3000]]) out.push(await __pb.play(P, at, ms));
    return out;
  });
  const sum = (k) => r2.reduce((n, r) => n + r[k].length, 0);
  check("project after seeks between clips: the right clip's file at every frame", sum("wrongFile") === 0, JSON.stringify(r2.flatMap((r) => r.wrongFile).slice(0, 2)));
  check("project after seeks between clips: the right part at every frame", sum("wrongPlace") === 0, JSON.stringify(r2.flatMap((r) => r.wrongPlace).slice(0, 2)));
  check("project after seeks between clips: no part skipped", sum("jumps") === 0, JSON.stringify(r2.flatMap((r) => r.jumps).slice(0, 2)));
  check("project after seeks between clips: the song is not sought at cuts", r2.every((r) => songSeeks(r) === 0), JSON.stringify(r2.map((r) => songSeeks(r))));

  const r3 = await page.evaluate(async () => {
    const P = await __pb.open("clip");
    __pb.cut(P, [3, 5, 9, 11, 14, 15], [3, 9, 14]);
    await __pb.song(P, 0);
    return __pb.play(P, 0, 12000);
  });
  check("clip: no part skipped through its cuts", r3.jumps.length === 0, JSON.stringify(r3.jumps.slice(0, 3)));
  check("clip: played on past the cuts", r3.end > 10.5 && r3.cuts.length >= 3, `end ${r3.end}, cuts ${JSON.stringify(r3.cuts)}`);
  check("clip: the song is never sought at a cut", songSeeks(r3) === 0, JSON.stringify(r3.songEv.filter((e) => e.e === "seeking").slice(0, 4)));
  check("clip: the song never pauses while playing", songPauses(r3) === 0);
  check("clip: the song stays in step with the picture", r3.songOff && r3.songOff.median < 0.04 && r3.songOff.p95 < 0.1, JSON.stringify(r3.songOff));

  const r4 = await page.evaluate(async () => {
    const P = S.player;
    P.gapless = false;
    const r = await __pb.play(P, 0, 12000);
    P.gapless = true;
    return r;
  });
  check("seek cuts: they did seek", r4.cuts.slice(-3).some((c) => c.how === "seek") || r4.cuts.length === 0, JSON.stringify(r4.cuts.slice(-3)));
  check("seek cuts: no part skipped", r4.jumps.length === 0, JSON.stringify(r4.jumps.slice(0, 3)));
  check("seek cuts: the song stays in step with the picture", r4.songOff && r4.songOff.median < 0.04 && r4.songOff.p95 < 0.1, JSON.stringify(r4.songOff));
  check("seek cuts: the song never pauses", songPauses(r4) === 0, JSON.stringify(r4.songEv.filter((e) => e.e === "pause").slice(0, 4)));

  const r5 = await page.evaluate(async () => {
    const P = S.player;
    for (const r of P.model.audio.filter((x) => x.kind === "file")) P.edit("rm", (m) => emRemoveClip(m, r.id));
    P.edit("cut", (m) => { for (const t of [3, 5, 9, 11, 14, 15]) emSplitAt(m, t); });
    const row = await __pb.song(P, 0);
    P.edit("split", (m) => { emSplitClip(m, row.id, 4); const b = m.audio.find((x) => x.kind === "file" && x.id !== row.id); b.trimStart += 5; });
    await __pb.until(() => [...P.src.values()].filter((s) => s.kind === "file" && s.state === "on").length === 2);
    const second = P.model.audio.find((x) => x.kind === "file" && x.id !== row.id).id;
    const r = await __pb.play(P, 0, 6500);
    r.second = second;
    r.secondAt = P.src.get(second).a.currentTime;
    return r;
  });
  const sec = r5.songEv.filter((e) => e.row === r5.second);
  const secPlay = sec.find((e) => e.e === "play");
  check("cut song: its second piece starts at the cut", !!secPlay && Math.abs(secPlay.tl - 4) < 0.06, JSON.stringify(secPlay));
  check("cut song: its second piece is not sought when it starts", !sec.some((e) => e.e === "seeking" && e.tl > 3.9), JSON.stringify(sec.slice(0, 6)));
  check("cut song: its second piece plays from the right second", Math.abs(r5.secondAt - (r5.end + 5)) < 0.15, `${r5.secondAt.toFixed(2)} at ${r5.end}`);

  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
