// In the fullscreen editor only what is inside the fullscreen element is drawn: every popup has to open in it,
// and to come back out when fullscreen ends. On the preview (ui/mock.js), in a headless browser; needs ffmpeg.
//   node tools/fullscreen-popups-test.js [ui folder]
"use strict";
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-full-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30", "-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel.endsWith(".mp4") ? video : path.join(ui, rel === "/" ? "index.html" : rel);
  fs.readFile(file, (err, body) => {
    if (err || !(file === video || file.startsWith(ui))) { res.writeHead(404); return res.end(); }
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ""), a = r?.[1] ? +r[1] : 0, b = r?.[2] ? +r[2] : body.length - 1;
    res.writeHead(r ? 206 : 200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Accept-Ranges": "bytes", "Content-Length": b - a + 1, ...(r ? { "Content-Range": `bytes ${a}-${b}/${body.length}` } : {}) });
    res.end(body.subarray(a, b + 1));
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => { try { localStorage.setItem("glint.tour", "done"); localStorage.setItem("glint.seenVersion", "99.0.0"); } catch {} });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips?.length);
  await sleep(500);
  const E = (fn, arg) => page.evaluate(fn, arg);
  await E(async () => {
    if (document.querySelector(".wn-dlg")) wnClose();
    openClip("c2");
    await S.player.setEdit(true);
    await S.player.whenTracks(5000);
    const m = S.player.model;
    emSnapshot(m);
    emSplit(m, 8);
    S.player.refreshTimeline();
    S.player.edSync("cut");
  });
  const seen = (sel) => E((sel) => {
    const el = document.querySelector(sel);
    if (!el) return "not there";
    const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.width > 20 && hit && el.contains(hit) ? "" : `in ${el.parentElement.className || el.parentElement.tagName}, ${Math.round(r.width)} px wide, under ${hit?.className || hit?.tagName}`;
  }, sel);
  const popups = {
    "Export settings": [".exs-dlg", () => E(() => exsOpenDialog())],
    "the dropdown in it": [".dd-list", () => E(() => ddOpen(document.querySelector('.exs-dlg select[data-exs="preset"]')))],
    "a dropdown": [".dd-list", () => E(() => { exsCloseDialog(); document.querySelector(".viewer").__wsSetTab("color", false); ddOpen(document.querySelector(".v-edit select")); })],
    "the transition picker": [".xf-pop", () => E(() => { ddClose(false); S.player.xf.pick(8, 500, 500); })],
    "the color picker": [".cpk", () => E(() => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); cpOpen("", document.querySelector(".ws-name"), { hex: "#ff0000", name: "Color" }); })],
    "a clip's menu": ["#menu", () => E(() => { cpClose(false); $("#menu").innerHTML = "<button><span>Open in the library</span></button><button><span>Rename the clip</span></button>"; placeMenu(300, 300); })],
  };
  const closeAll = () => E(() => { cpClose(false); ddClose(false); closeMenu(); exsCloseDialog(); });
  for (const [where, full] of [["window", null], ["editor in fullscreen", ".viewer"]]) {
    if (full) {
      await page.keyboard.press("f");
      await page.waitForFunction(() => document.fullscreenElement);
      check("F puts the editor in fullscreen", await E((full) => document.fullscreenElement === document.querySelector(full), full));
      await sleep(200);
    }
    for (const [name, [sel, open]] of Object.entries(popups)) {
      await open();
      await sleep(120);
      const why = await seen(sel);
      check(`${where}: ${name} can be seen`, !why, why);
    }
    await closeAll();
  }
  await E(() => exsOpenDialog());
  await E(() => { ask("Sure?", "Yes"); });
  await E(() => document.exitFullscreen());
  await sleep(300);
  check("on leaving fullscreen they go back to the page", await E(() => [".exs-dlg", "#confirm", "#menu", "#flash"].every((s) => document.querySelector(s).parentElement === document.body)));
  await E(() => { document.querySelector('#confirm [data-c="no"]').click(); });
  check("Export settings are still open and seen", !(await seen(".exs-dlg")));
  await closeAll();
  await E(async () => { await S.player.videoFull(); $("#menu").innerHTML = "<button><span>Open in the library</span></button><button><span>Rename the clip</span></button><button><span>Delete the clip</span></button>"; placeMenu(300, 300); });
  await sleep(300);
  check("the menu can be seen over the video in fullscreen", !(await seen("#menu")), await seen("#menu"));
  await E(() => closeClip());
  await sleep(200);
  check("the menu outlives the clip", await E(() => $("#menu")?.parentElement === document.body));
  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(String(e.stack || e).slice(0, 1500)); process.exit(2); });
