const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8798;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function editFirst(page) {
  return page.evaluate(async () => {
    localStorage.setItem("glint.exportReplace", "1");
    const c = S.clips.find((x) => !x.draft && x.kind === "clip") || S.clips[0];
    openClip(c.id);
    S.player.setEdit(true);
    const m = S.player.whenModel ? await S.player.whenModel() : null;
    if (!m) throw new Error("the editor did not load");
    emSplit(m, Math.min(2, m.duration / 4)); emSetRemoved(m, 0, true);
    return c.id;
  });
}
const confirmShown = (page) => page.evaluate(() => !$("#confirm").hidden && /Recycle Bin/.test($("#confirm").textContent));

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => { localStorage.removeItem("glint.exportReplaceAsked"); window.__mockLastReplace = null; });

  const id = await editFirst(page);
  const n0 = await page.evaluate(() => S.clips.length);
  const run = page.evaluate(() => { window.__run = edExport(false); });
  await run;
  await sleep(300);
  check("the first replacing export asks first", await confirmShown(page));
  await page.click('#confirm [data-c="no"]');
  await page.evaluate(() => window.__run);
  await sleep(300);
  const after1 = await page.evaluate((id) => ({ n: S.clips.length, has: S.clips.some((c) => c.id === id), rep: window.__mockLastReplace, exp: !!Object.keys(S.exports || {}).length }), id);
  check("Cancel: nothing is exported or replaced, the clip stays", after1.n === n0 && after1.has && !after1.rep && !after1.exp, JSON.stringify(after1));
  check("Cancel: not remembered as asked", await page.evaluate(() => localStorage.getItem("glint.exportReplaceAsked") !== "1"));

  await page.evaluate(() => { window.__run = edExport(false); });
  await sleep(300);
  check("asked again after a Cancel", await confirmShown(page));
  await page.click('#confirm [data-c="yes"]');
  await page.evaluate(() => window.__run);
  await sleep(500);
  const after2 = await page.evaluate((id) => ({ has: S.clips.some((c) => c.id === id), rep: window.__mockLastReplace, asked: localStorage.getItem("glint.exportReplaceAsked") }), id);
  check("yes: the original is replaced", !after2.has && after2.rep && after2.rep.ids[0] === id && after2.rep.adopt === true, JSON.stringify(after2.rep));
  check("yes: replace_clips gets the export's expected length", after2.rep && after2.rep.expect > 0, String(after2.rep?.expect));
  check("yes: remembered", after2.asked === "1");

  if (await page.evaluate(() => S.open)) await page.evaluate(() => closeClip());
  const id3 = await editFirst(page);
  await page.evaluate(() => { window.__mockReplaceCheckFails = true; window.__mockLastReplace = null; window.__flashes = []; const f = window.flash; window.flash = (m, e) => { window.__flashes.push(m); return f(m, e); }; });
  const n3 = await page.evaluate(() => S.clips.length);
  await page.evaluate(() => { window.__run = edExport(false); });
  await sleep(300);
  check("asked only once", !(await confirmShown(page)));
  await page.evaluate(() => window.__run);
  await sleep(500);
  const after3 = await page.evaluate((id) => ({ n: S.clips.length, has: S.clips.some((c) => c.id === id), fl: window.__flashes }), id3);
  check("a failed check: the original stays and the export is added beside it", after3.has && after3.n === n3 + 1, JSON.stringify(after3));
  check("a failed check: the user is told why", after3.fl.some((m) => /not everything could be replaced/.test(m) && /nothing was replaced/.test(m)), JSON.stringify(after3.fl));

  // The Discord preset was still chosen from an earlier export: a 1080p clip was replaced by a 720p one that way.
  const small = { height: 720, fps: 60, rate: "size", size_mb: 9.5, audio_kbps: 128 };
  const asks = () => page.evaluate(() => ({ shown: !$("#confirm").hidden && !!$("#confirm .exs-ask"), text: $("#confirm").textContent.replace(/\s+/g, " ") }));
  const again = async (set) => {
    if (await page.evaluate(() => S.open)) await page.evaluate(() => closeClip());
    await page.evaluate((o) => { localStorage.setItem("glint.exportOut", JSON.stringify(o)); localStorage.setItem("glint.exportReplaceAsked", "1"); window.__mockReplaceCheckFails = false; window.__mockLastReplace = null; }, set);
    const id = await editFirst(page);
    await page.evaluate(() => S.player.ed.renderExport());
    return id;
  };
  const line = () => page.evaluate(() => ({ gives: document.querySelector('.e-export [data-v="export"] [data-exs-gives]').textContent, worse: document.querySelector(".e-export [data-exs-worse]").textContent }));
  const start = async () => { await page.evaluate(() => { window.__run = edExport(false); }); await sleep(300); };
  let id4 = await again({});
  const good = await line();
  check("the button says what the export gives, without a warning", /^\d+ × \d+ · \d+ fps · ~/.test(good.gives) && !good.worse, JSON.stringify(good));
  await start();
  check("the same quality replaces without another question", !(await asks()).shown);
  await page.evaluate(() => window.__run);
  await sleep(300);

  id4 = await again(small);
  const bad = await line();
  check("with a smaller size it says so, and warns", /× 720 · 60 fps · up to 9\.5 MB$/.test(bad.gives) && /Lower quality than the original \(\d+ × \d+/.test(bad.worse), JSON.stringify(bad));
  await start();
  const q = await asks();
  check("it asks before it replaces a better clip, with both sizes", q.shown && /Original\d+ × \d+/.test(q.text) && /Export\d+ × 720/.test(q.text), q.text);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, "worse-ask.png") });
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__run);
  check("Cancel exports nothing", await page.evaluate((id) => S.open === id && !window.__mockLastReplace && !Object.keys(S.exports || {}).length, id4));
  if (process.env.SHOTS) { await page.evaluate(() => document.querySelector("#ws-tab-export")?.click()); await sleep(300); await page.screenshot({ path: path.join(process.env.SHOTS, "worse-panel.png") }); }
  const had = await page.evaluate(() => S.clips.length);
  await start();
  await page.click('#confirm [data-c="keep"]');
  await page.evaluate(() => window.__run);
  await sleep(400);
  check("Keep the original: a new clip beside it", await page.evaluate(([id, n]) => S.clips.some((c) => c.id === id) && S.clips.length === n + 1 && !window.__mockLastReplace, [id4, had]));
  id4 = await again({ height: 720 });
  await page.evaluate(() => { S.blur ||= "blur-cli.exe"; window.__run = edExport(true); });
  await sleep(300);
  check("Export with Blur, which takes the size too, asks as well", (await asks()).shown, (await asks()).text);
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__run);
  id4 = await again({ rate: "size", size_mb: 9.5 });
  check("and a file size, which Blur does not take, is no reason", !(await page.evaluate(() => exsWorse(exsForBlur()))) && (await page.evaluate(() => exsWorse())));
  id4 = await again(small);
  await start();
  await page.click('#confirm [data-c="replace"]');
  await page.evaluate(() => window.__run);
  await sleep(400);
  check("Replace anyway: the original is replaced", await page.evaluate((id) => !S.clips.some((c) => c.id === id) && window.__mockLastReplace?.ids[0] === id, id4));
  const judged = await page.evaluate(() => {
    const ctx = { srcW: 1920, srcH: 1080, outW: 1920, outH: 1080, fps: 60, dur: 75, srcDur: 120, srcBytes: 152e6 }, w = (o, c) => exsWorse({ ...EXS_DEFAULT, ...o }, { ...ctx, ...c });
    return { same: w({}), discord: w(EXS_BUILTIN.find((p) => p.id === "discord").set), yt: w(EXS_BUILTIN.find((p) => p.id === "yt1080").set), archive: w(EXS_BUILTIN.find((p) => p.id === "archive").set), up: w({ height: 1440 }), fps: w({ fps: 30 }), low: w({ quality: "low" }), big: w({ rate: "size", size_mb: 200 }), crop: w({ codec: "hevc" }, { outW: 608, outH: 1080 }), tight: w({ rate: "bitrate", kbps: 3000 }) };
  });
  check("only a worse picture counts", JSON.stringify(judged) === JSON.stringify({ same: false, discord: true, yt: false, archive: false, up: false, fps: true, low: true, big: false, crop: false, tight: true }), JSON.stringify(judged));
  await page.evaluate(() => localStorage.removeItem("glint.exportOut"));

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
