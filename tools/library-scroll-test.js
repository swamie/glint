//   node tools/library-scroll-test.js
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };
const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#2a6"/></svg>';
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/thumb/")) { res.writeHead(200, { "Content-Type": "image/svg+xml" }); return res.end(picture); }
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end()) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra !== "" ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1320, height: 840 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => { try { localStorage.setItem("glint.tour", "done"); localStorage.setItem("glint.seenVersion", "99.0.0"); } catch {} });
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips?.length);
  await sleep(500);
  const E = (fn, arg) => page.evaluate(fn, arg);

  await E(() => {
    const one = S.clips.find((c) => c.id === "c2");
    window.fill = (n) => {
      S.clips.length = 0;
      for (let i = 0; i < n; i++) S.clips.push({ ...one, id: "m" + i, title: "Round " + i, game: "Overwatch", created: Date.now() - i * 60000, path: `C:\\clips\\${i}.mp4`, thumb: `/thumb/${i}.svg` });
      goPage("library");
    };
    window.seen = () => {
      const b = $("#view").getBoundingClientRect(), out = { shown: 0, blank: 0, wrong: 0 };
      for (const el of $$("#view .card")) {
        const r = el.getBoundingClientRect();
        if (r.bottom <= b.top || r.top >= b.bottom) continue;
        out.shown++;
        const c = S.clips.find((x) => x.id === el.dataset.clip);
        if (!el.querySelector(".thumb-img")) out.blank++;
        if (el.querySelector("h3")?.textContent !== c.title) out.wrong++;
      }
      return out;
    };
    window.frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    window.drawn = () => $$("#view .card h3").length;
  });

  await E(() => fill(60));
  check("a small library has every card drawn", (await E(() => drawn())) === 60);

  await E(() => fill(1200));
  await sleep(200);
  const first = await E(() => ({ ...seen(), drawn: drawn(), all: $$("#view .card").length }));
  check("1,200 clips are all in the grid", first.all === 1200);
  check("the cards in view are drawn at once", first.shown >= 9 && !first.blank && !first.wrong, `${first.shown} in view`);
  check("the cards far below wait", first.drawn < 200, `${first.drawn} drawn`);

  const high = await E(async () => {
    const v = $("#view"), clips = new Map(S.clips.map((c) => [c.id, c])), last = $$("#view .card").at(-1);
    const top = () => last.getBoundingClientRect().top + v.scrollTop;
    const before = top();
    for (const el of $$("#view .card.shell")) cardDraw(el, clips.get(el.dataset.clip));
    await frame();
    const after = top();
    render();
    return Math.round(after - before);
  });
  check("a waiting card is as high as a drawn one", Math.abs(high) <= 1, `${high} px over the whole library`);

  const wheel = await E(async () => {
    const v = $("#view"), sum = { shown: 0, blank: 0, wrong: 0 };
    let most = 0;
    for (let y = 0; y < 9000; y += 120) {
      v.scrollTop = y;
      await frame();
      const s = seen();
      for (const k in sum) sum[k] += s[k];
      most = Math.max(most, drawn());
    }
    return { ...sum, most };
  });
  check("scrolling never shows a blank or wrong card", wheel.shown > 500 && !wheel.blank && !wheel.wrong, `${wheel.shown} looked at`);
  check("cards left far behind give their pictures back", wheel.most < 260, `${wheel.most} drawn at most`);

  const jump = await E(async () => {
    const v = $("#view"), out = [];
    for (const y of [v.scrollHeight, 0, v.scrollHeight / 2]) { v.scrollTop = y; await frame(); out.push(seen()); }
    return out;
  });
  check("a jump to the end, the top and the middle shows drawn cards", jump.every((s) => s.shown >= 6 && !s.blank && !s.wrong), JSON.stringify(jump));

  const place = await E(async () => { const v = $("#view"), y = v.scrollTop; render(); await frame(); return { moved: v.scrollTop - y, ...seen() }; });
  check("a redraw keeps the place", place.moved === 0 && !place.blank && !place.wrong, `${place.moved} px`);

  const show = await E(async () => {
    $("#view").scrollTop = 0;
    await frame();
    projShowInLibrary(["m900"]);
    await frame();
    await frame();
    const el = $$("#view .card").find((x) => x.dataset.clip === "m900");
    return { title: el.querySelector("h3")?.textContent, sel: el.classList.contains("sel"), y: Math.round(el.getBoundingClientRect().top) };
  });
  check("Show in library goes to a clip far down", show.title === "Round 900" && show.sel && show.y > 0 && show.y < 840, JSON.stringify(show));

  const marks = await E(async () => {
    const v = $("#view");
    S.sel = new Set(["m3", "m700"]);
    syncSel();
    for (const y of [0, v.scrollHeight, 0]) { v.scrollTop = y; await frame(); }
    return $$("#view .card.sel").map((el) => el.dataset.clip).join();
  });
  check("a selection stays while cards come and go", marks === "m3,m700", marks);
  await E(() => clearSel());

  await E(() => editTitle("m600"));
  check("a clip far down can be renamed", (await E(() => $("#view .title-edit")?.value)) === "Round 600");
  await page.keyboard.press("Escape");

  await E(() => { S.size = "l"; render(); });
  await page.setViewportSize({ width: 1900, height: 1060 });
  await sleep(300);
  const big = await E(() => seen());
  check("a larger window has its cards drawn", big.shown >= 9 && !big.blank && !big.wrong, `${big.shown} in view`);

  await page.setViewportSize({ width: 1320, height: 840 });
  await E(() => { S.size = "m"; fill(1200); });
  await sleep(300);
  await E(async () => { openClip("m1"); await S.player.setEdit(true); });
  await sleep(1000);
  const asked = await E(() => document.querySelectorAll("#modal .pj-list img[src]").length);
  check("the editor's clip list asks only for the pictures near its top", asked > 10 && asked <= 160, `${asked} of 1200 asked`);
  const list = await E(async () => {
    const box = $("#modal .pj-list"), out = { looked: 0, blank: 0, y: 0 };
    for (let y = 0; y < 12000; y += 60) {
      box.scrollTop = y;
      await frame();
      const b = box.getBoundingClientRect();
      for (const el of box.querySelectorAll(".pj-item")) {
        const r = el.getBoundingClientRect();
        if (r.bottom <= b.top || r.top >= b.bottom) continue;
        out.looked++;
        const img = el.querySelector("img");
        if (!img?.complete || !img.naturalWidth) out.blank++;
      }
      out.y = box.scrollTop;
    }
    return out;
  });
  check("scrolling that list never shows a clip without its picture", list.looked > 1000 && list.blank === 0 && list.y > 11000, JSON.stringify(list));
  await E(() => closeClip());
  check("no script errors", !errors.length, errors.join("; "));

  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
