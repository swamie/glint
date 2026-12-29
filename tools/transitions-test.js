const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8814;
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-xf-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" || rel.endsWith(".mp4") ? video : path.join(ui, rel === "/" ? "index.html" : rel);
  if (file !== video && !file.startsWith(ui)) { res.writeHead(403); return res.end(); }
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
  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 940 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    openClip("c2");
    while (!S.player) await sleep(50);
    const P = S.player;
    await P.setEdit(true);
    await P.whenModel();
    while (P.v.readyState < 2) await sleep(50);
    P.edit("cut", (m) => { emSplitAt(m, 6); emSplitAt(m, 9); });
    P.edit("rm", (m) => emRemovePiece(m, 1, false));
    P.seek(4);
    await sleep(500);
  });
  await sleep(400);

  const diamonds = await page.$$eval(".tl-xf", (l) => l.map((e) => ({ at: +e.dataset.tlXfAt, on: e.classList.contains("on") })));
  check("one diamond, on the cut at 6 s", diamonds.length === 1 && Math.abs(diamonds[0].at - 6) < 0.01 && !diamonds[0].on, JSON.stringify(diamonds));
  const ovRows0 = await page.$$eval(".tl-head-ov", (l) => l.length);

  await page.click(".tl-xf");
  await sleep(200);
  const pop = await page.$$eval(".xf-pop [data-xp-kind]", (l) => l.map((e) => ({ k: e.dataset.xpKind, off: e.disabled })));
  check("a click on the diamond opens the picker with every kind", pop.length === 7 && pop.every((x) => !x.off), JSON.stringify(pop));
  if (shots) await page.screenshot({ path: path.join(shots, "picker.png") });

  const expect = { fade: [["video"]], black: [["color"]], white: [["color"]], flash: [["color"]], zoom: [["video", "video"]], push: [["video", "video"]], slide: [["video"]] };
  for (const k of Object.keys(expect)) {
    await page.click(`.xf-pop [data-xp-kind="${k}"]`);
    await sleep(150);
    const info = await page.evaluate(async (k) => {
      const P = S.player, m = P.model, g = xfGroups(m);
      const out = { groups: g.length, kind: g[0]?.kind, kinds: (g[0]?.items || []).map((o) => o.kind), at: g[0]?.at, from: g[0]?.from, to: g[0]?.to, dur: m.duration };
      out.block = [...document.querySelectorAll(".tl-xf.on")].length;
      out.diam = [...document.querySelectorAll(".tl-xf:not(.on)")].length;
      out.popHead = document.querySelector(".xf-pop-head")?.textContent;
      const mid = (g[0].from + g[0].to) / 2;
      P.seek(mid);
      await new Promise((r) => setTimeout(r, 900));
      out.shownAt = +P.time().toFixed(3);
      const ex = await P.ov.exportPngs();
      out.ex = ex.map((e) => ({ media: !!e.media, kind: e.media?.kind, track: (e.track || []).length, fi: e.fade_in || 0, fo: e.fade_out || 0, from: e.from, to: e.to }));
      out.saved = JSON.stringify(m.overlays).length;
      return out;
    }, k);
    if (shots) await page.screenshot({ path: path.join(shots, `mid-${k}.png`) });
    check(`${k}: one transition on the cut, its items`, info.groups === 1 && info.kind === k && JSON.stringify(info.kinds) === JSON.stringify(expect[k][0]), JSON.stringify(info));
    check(`${k}: the timeline shows it as one block, no diamond`, info.block === 1 && info.diam === 0, `${info.block} / ${info.diam}`);
    const ex = info.ex, media = ex.filter((e) => e.media), plain = ex.filter((e) => !e.media);
    if (k === "fade") check("fade: exported as a clip item fading out", media.length === 1 && media[0].fo > 0.4 && !media[0].track);
    if (k === "black" || k === "white" || k === "flash") check(`${k}: exported as a picture fading in and out`, plain.length === 1 && plain[0].fi > 0 && plain[0].fo > 0, JSON.stringify(ex));
    if (k === "zoom" || k === "push") check(`${k}: exported as two moving clip items`, media.length === 2 && media.every((e) => e.track >= 2), JSON.stringify(ex));
    if (k === "slide") check("slide: exported as one moving clip item", media.length === 1 && media[0].track >= 2, JSON.stringify(ex));
    check(`${k}: no overlay rows for it`, (await page.$$eval(".tl-head-ov", (l) => l.length)) === ovRows0);
  }
  await page.click(`.xf-pop [data-xp-kind="push"]`);
  await page.click(`.xf-pop [data-xp-dir="up"]`);
  await sleep(150);
  const up = await page.evaluate(() => { const g = xfGroups(S.player.model)[0]; return { dir: g.dir, k: g.items[0].keys }; });
  check("push up: the first clip moves up", up.dir === "up" && up.k[1].dy === -1 && up.k[1].dx === 0, JSON.stringify(up));
  await page.click(`.xf-pop [data-xp-len="1"]`);
  await sleep(150);
  const len1 = await page.evaluate(() => xfGroups(S.player.model)[0].len);
  check("the 1 s chip makes it 1 s long", Math.abs(len1 - 1) < 1e-6, String(len1));
  await page.click('.xf-pop [data-xp-act="remove"]');
  await sleep(150);
  const rem = await page.evaluate(() => ({ n: xfItems(S.player.model).length, pop: !!document.querySelector(".xf-pop"), d: document.querySelectorAll(".tl-xf:not(.on)").length }));
  check("Remove takes every item off and the diamond is back", rem.n === 0 && !rem.pop && rem.d === 1, JSON.stringify(rem));
  const und = await page.evaluate(async () => { S.player.command("undo"); await new Promise((r) => setTimeout(r, 200)); const a = xfGroups(S.player.model).length; S.player.command("redo"); await new Promise((r) => setTimeout(r, 200)); return [a, xfGroups(S.player.model).length]; });
  check("undo brings it back, redo removes it again", und[0] === 1 && und[1] === 0, JSON.stringify(und));

  await page.click('[data-ws-tab="fx"]');
  if (await page.$('.e-fx-xf.ws-fold')) await page.click('.e-fx-xf .e-title');
  if (await page.$('[data-ws-fx="xf"]')) await page.click('[data-ws-fx="xf"]');
  await sleep(300);
  const tile = await page.$('.e-fx-xf [data-xf-kind="flash"]');
  const diamond = await page.$(".tl-xf");
  if (tile && diamond) {
    await tile.scrollIntoViewIfNeeded();
    const a = await tile.boundingBox(), b = await diamond.boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 40, a.y + 20, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    const hl = await page.$$eval(".tl-xf.drop", (l) => l.length);
    if (shots) await page.screenshot({ path: path.join(shots, "drag-onto-cut.png") });
    await page.mouse.up();
    await sleep(200);
    const g = await page.evaluate(() => xfGroups(S.player.model).map((x) => x.kind));
    check("dragging the Flash tile onto the cut puts a flash there", hl === 1 && JSON.stringify(g) === '["flash"]', `highlight ${hl}, ${JSON.stringify(g)}`);
  } else check("the Effects tab shows the tiles", false, `tile ${!!tile}, diamond ${!!diamond}`);
  if (shots) await page.screenshot({ path: path.join(shots, "effects-tab.png") });

  const back = await page.evaluate(() => {
    const m = S.player.model, s = JSON.parse(JSON.stringify(emStateSave(m)));
    const items = (s.overlays || []).map((o) => ovNorm(o)).filter(Boolean);
    return { ok: emStateOk(s, m.clipDuration || m.duration, m.trackTitles || []), xf: items.filter((o) => o.xf).map((o) => [o.xk, o.xg && 1, o.xat]) };
  });
  check("a saved edit keeps the transition's fields", back.xf.length === 1 && back.xf[0][0] === "flash" && back.xf[0][1] === 1 && Math.abs(back.xf[0][2] - 6) < 0.01, JSON.stringify(back));

  const all = await page.evaluate(async () => {
    const P = S.player;
    P.edit("cut", (m) => emSplitAt(m, 12));
    await new Promise((r) => setTimeout(r, 100));
    document.querySelector('.e-fx-xf [data-xf-kind="black"]').click();
    document.querySelector('.e-fx-xf [data-xf-act="all"]').click();
    await new Promise((r) => setTimeout(r, 200));
    return { kinds: xfGroups(P.model).map((g) => g.kind), blocks: document.querySelectorAll(".tl-xf.on").length };
  });
  check("At every cut puts the picked kind on both cuts", JSON.stringify(all.kinds) === '["black","black"]' && all.blocks === 2, JSON.stringify(all));

  const bad = errors.filter((e) => !/favicon|404/.test(e));
  check("no page errors", bad.length === 0, bad.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `transitions-test: ${failed} failed` : "transitions-test: all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
