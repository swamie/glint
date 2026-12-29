"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end()) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inOrder = (rows, want) => { const at = want.map((n) => rows.indexOf(n)); return at.every((i, k) => i >= 0 && (!k || i > at[k - 1])); };

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length && typeof PLUG === "object" && PLUG.ready && PLUG.defs.has("recording"));
  await page.evaluate(() => {
    S.settings.polls = false;
    document.querySelector(".pl-card")?.remove();
    window.__saved = null;
    const core = window.__TAURI__.core, inv = core.invoke.bind(core);
    core.invoke = (cmd, args) => { if (cmd === "save_settings") window.__saved = JSON.parse(JSON.stringify(args.settings)); return inv(cmd, args); };
  });
  const E = (fn, arg) => page.evaluate(fn, arg);
  const rows = () => E(() => $$("#view .section .row").filter((r) => r.getClientRects().length).map((r) => r.querySelector(".name").firstChild.textContent.trim()));
  const rec = () => E(() => S.settings.plugins.recording.rec);
  const same = () => page.locator('#view [data-pact="rec-same"]').isChecked();
  const side = async (name) => { await page.click(`.cap-sides .cm-half:text-is("${name}")`); await sleep(60); };
  const flip = async () => { await E(() => document.querySelector('#view [data-pact="rec-same"]').click()); await sleep(300); };

  await E(() => goPage("recording"));
  check("Capture has the switch Clips and Recordings, and starts on Clips", (await page.locator(".cap-sides [aria-pressed]").allTextContents()).join() === "Clips,Recordings" && (await page.textContent(".cap-sides [aria-pressed=true]")) === "Clips");
  const clips = await rows();
  check("clips: monitor, resolution, frame rate, bitrate, encoder", inOrder(clips, ["Monitor", "Resolution", "Frame rate", "Bitrate", "Encoder"]), clips.join(", "));
  check("clips: the format is with the quality", inOrder(clips, ["Quality", "Clip format", "Encoder"]));
  const clipFormat = page.locator('#view [data-set="clip_format"]');
  check("clip format: MP4 and MKV, and MP4 at first", (await clipFormat.locator("option").allTextContents()).join() === "MP4,MKV" && (await clipFormat.inputValue()) === "mp4");
  const formatHint = () => page.locator('#view .row:has(.name:text-is("Clip format")) .hint').allTextContents().then((h) => h.join());
  const mp4Hint = await formatHint();
  await clipFormat.selectOption("mkv");
  await sleep(300);
  check("MKV clips are saved as chosen, and recordings keep their own format", await E(() => window.__saved.clip_format === "mkv" && window.__saved.record_format === "mp4"));
  check("and only then the page says what MKV costs", mp4Hint === "" && (await formatHint()) === "Some apps and sites only play MP4", await formatHint());
  const preview = await E(() => setPages().reduce((found, [page, cat]) => { if (found) return found; goPage(page, cat); return $("#view .nm-pv-name")?.textContent || ""; }, ""));
  check("the preview of clip names ends as the clips do", preview.endsWith(".mkv"), preview);
  await E(() => goPage("recording"));
  await clipFormat.selectOption("mp4");
  await side("Recordings");
  check("a click shows the recordings", (await page.textContent(".cap-sides [aria-pressed=true]")) === "Recordings" && (await E(() => document.activeElement.dataset.side)) === "recordings");
  check("it is still the page Capture", (await E(() => $$("#nav-set .active").map((b) => b.textContent.trim()).join())) === "Capture");
  const own = await rows();
  check("recordings: the same order, then sound, format and folder", inOrder(own, ["Same settings as clips", "Capture", "Monitor", "Resolution", "Frame rate", "Rate control", "Quality level", "Encoder", "Audio tracks", "Recording format", "Recordings folder"]), own.join(", "));

  check("new players: settings of their own, as in 2.7.1", !(await same()) && (await rec()).video === "own");
  const mine = { video: "own", encoder: "x264", codec: "hevc", rc: "cbr", cq: 17, kbps: 52000, height: 720, fps: 120, format: "mkv", audio_kbps: 256, tracks: "mixed", auto: true };
  await E((r) => { S.settings.plugins.recording.rec = { ...r }; render(); }, mine);
  const got = await rec();
  check("a player's own settings of 2.7.1 stay as they are", Object.entries(mine).every(([k, v]) => got[k] === v), JSON.stringify(got));
  check("and show, with a resolution that differs from the canvas", inOrder(await rows(), ["Resolution", "Recording resolution", "Bitrate", "Encoder"]) && (await page.inputValue('#view [data-set$="rec.height"]')) === "720" && (await page.inputValue('#view [data-set$="rec.kbps"]')) === "52000");

  await flip();
  const on = await rows();
  check("Same settings as clips records like 2.7.1's Same as clips", (await rec()).video === "clips" && (await E(() => window.__saved.plugins.recording.rec.video)) === "clips");
  check("then only what recordings still have of their own is there", on.join() === "Same settings as clips,From the clip settings,Audio tracks,Recording format,Recordings folder", on.join(", "));
  const line = () => page.locator('#view .row:has(.name:text-is("From the clip settings")) .hint').textContent();
  check("the clip settings in use are written out", /fps/.test(await line()) && /Monitor \d|Game/.test(await line()), await line());
  await page.click('#view .row:has(.name:text-is("From the clip settings")) button');
  await sleep(60);
  check("and one click away", (await page.textContent(".cap-sides [aria-pressed=true]")) === "Clips");
  await E(() => { const f = $('#view [data-set="fps"]'); f.value = "30"; f.dispatchEvent(new Event("change", { bubbles: true })); });
  await side("Recordings");
  check("a change to the clips shows on the recordings", /30 fps/.test(await line()), await line());
  await flip();
  const back = await rec();
  check("switched off, the player's own settings are back", Object.entries(mine).every(([k, v]) => back[k] === v), JSON.stringify(back));

  await E(() => { S.settings.plugins.recording.rec = { video: "clips", format: "mkv", tracks: "mixed" }; render(); });
  check("a player who had Same as clips in 2.7.1 has it on", await same());
  await flip();
  check("and gets settings of their own when switching it off", (await rec()).video === "own" && (await rec()).format === "mkv");

  await page.selectOption('#view [data-set$="rec.format"]', "mp4");
  await sleep(300);
  check("the format reaches the recorder's own setting", await E(() => window.__saved.record_format === "mp4" && window.__saved.record_tracks === false));

  await flip();
  await E(() => goPage("p:recording:record"));
  await page.click('[data-pact="rp-settings"]');
  await page.click('.st-set-tab[data-pane="output"]');
  check("the Record page's own settings say the same", await page.locator('.st-set-pane [data-pact="rec-same"]').isChecked());
  await E(() => document.querySelector('.st-set-pane [data-pact="rec-same"]').click());
  await page.click('.st-dlg-f [data-pact="rp-close"]');
  await E(() => goPage("settings", "recordings"));
  check("and a change there is a change here", !(await same()) && (await page.textContent(".cap-sides [aria-pressed=true]")) === "Recordings");

  await E(() => { GlintStudio.join({}); S.settings.plugins.recording.rec = { video: "stream" }; render(); });
  check("with the Stream plugin, a copy of the stream is kept as chosen", !(await same()) && (await page.inputValue('#view [data-set$="rec.video"]')) === "stream");
  await flip();
  await flip();
  check("and comes back after Same settings as clips", (await rec()).video === "stream");
  check("what is only for streaming is not on this page", !(await rows()).includes("Start recording when going live"));
  await E(() => { GlintStudio.join(null); render(); });

  await page.fill("#set-q", "recordings folder");
  await sleep(80);
  const head = await page.locator("#view .section:not([hidden]) .set-to").allTextContents();
  check("search finds the recordings' settings", head.join() === "Capture › Recordings › Files", head.join(" | "));
  await E(() => { S.capSide = "recording"; });
  await page.click("#view .section:not([hidden]) .set-to");
  await sleep(80);
  check("and opens that side", (await page.textContent(".cap-sides [aria-pressed=true]")) === "Recordings");
  await page.fill("#set-q", "format");
  await sleep(80);
  const formats = await rows();
  check("search finds both formats", formats.includes("Clip format") && formats.includes("Recording format"), formats.join(", "));
  await page.fill("#set-q", "encoder");
  await sleep(80);
  const both = await page.locator("#view .section:not([hidden]) .set-to").allTextContents();
  check("both encoders are found, each with its side", both.includes("Capture › Clips › Video") && both.includes("Capture › Recordings › Video"), both.join(" | "));

  await E(() => goPage("settings", "interface"));
  check("the Record button is with the other buttons of the top bar", await page.locator('#view [data-set="rec_button"]').isVisible().then(() => rows()).then((r) => r.includes("Record button")));
  await E(() => goPage("settings", "general"));
  check("General has no recording settings any more", !(await E(() => $("#view").textContent.includes("Recordings folder"))));
  await E(() => { PLUG.defs.delete("recording"); goPage("recording"); });
  check("without the Record page there is no switch, only the clips", !(await page.locator(".cap-sides").count()) && (await rows()).includes("Monitor"));

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
