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

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.sounds.length && S.clips.length && typeof PLUG === "object" && PLUG.ready);
  await page.evaluate(() => {
    document.querySelector(".pl-card")?.remove();
    window.__played = []; window.__file = "C:/Sounds/ding.mp3"; window.__lists = 0; window.__outputs = null;
    const core = window.__TAURI__.core, inv = core.invoke.bind(core);
    core.invoke = async (cmd, args) => {
      if (cmd === "preview_sound") { window.__played.push(args?.shot ? "shot" : "clip"); return; }
      if (cmd === "pick_sound_file") return window.__file;
      if (cmd === "audio_devices") { window.__lists++; if (window.__outputs) return { outputs: window.__outputs, inputs: [] }; }
      return inv(cmd, args);
    };
  });
  const E = (fn, arg) => page.evaluate(fn, arg);
  const get = (...keys) => E((k) => k.map((x) => S.settings[x]), keys);
  const rows = () => E(() => $$("#view .section .row").filter((r) => r.getClientRects().length).map((r) => r.querySelector(".name").firstChild.textContent.trim()));
  const pick = async (which, value) => { await E(([w, v]) => { const s = $(`#view [data-sound="${w}"]`); s.value = v; s.dispatchEvent(new Event("change", { bubbles: true })); }, [which, value]); await sleep(450); };
  const flip = async (sel) => { await E((s) => $(`#view ${s}`).click(), sel); await sleep(450); };
  const played = () => E(() => window.__played.splice(0).join());

  await E(() => { Object.assign(S.settings, { sound: true, sound_name: "chirp", sound_file: "", sound_start: 0, sound_end: 0, shot_sound_name: "same", shot_sound_file: "", sound_volume: 40, shot_sound_volume: 40, ui_sounds_hover: false, ui_sounds_preset: "soft" }); goPage("settings", "sounds"); });
  check("the Sounds page has six rows", (await rows()).join() === "Clip sound,Screenshot sound,Recording sound,Volume,Interface sounds,Volume", (await rows()).join(", "));

  await page.click('#view [data-act="sound-play"][data-which="clip"]');
  await page.click('#view [data-act="sound-play"][data-which="shot"]');
  await sleep(60);
  check("Play plays each sound", (await played()) === "clip,shot");
  await pick("clip", "pick");
  check("Choose a file sets and plays the file", (await get("sound_name", "sound_file")).join() === "custom,C:/Sounds/ding.mp3" && (await played()) === "clip");
  check("and the list shows its name", (await E(() => $('#view [data-sound="clip"]').selectedOptions[0].textContent)) === "ding.mp3");
  await E(() => { window.__file = null; });
  await pick("clip", "pick");
  check("no file chosen changes nothing", (await get("sound_name", "sound_file")).join() === "custom,C:/Sounds/ding.mp3" && (await E(() => $('#view [data-sound="clip"]').value)) === "custom" && (await played()) === "");
  const names = await E(() => S.sounds.map((x) => x.id));
  await pick("shot", names[1]);
  check("the screenshot can have a sound of its own", (await get("shot_sound_name", "sound_name")).join() === `${names[1]},custom` && (await played()) === "shot");
  await flip('[data-sound-on="shot"]');
  check("its switch turns it off", (await get("shot_sound_name")).join() === "none" && (await page.locator('#view [data-sound="shot"]').isDisabled()) && (await played()) === "");
  await flip('[data-sound-on="shot"]');
  check("and on again with the same sound", (await get("shot_sound_name")).join() === names[1] && (await played()) === "shot");
  await pick("shot", "same");
  await flip('[data-sound-on="clip"]');
  check("a screenshot that shares a clip sound that is off says so", (await get("sound")).join() === "false" && (await page.textContent("#view")).includes("Silent while the clip sound is off"));
  await flip('[data-sound-on="clip"]');
  await played();
  await E(() => { const v = $('#view [data-set="sound_volume"]'); v.value = "70"; v.dispatchEvent(new Event("change", { bubbles: true })); });
  await sleep(450);
  check("one volume for both", (await get("sound_volume", "shot_sound_volume")).join() === "70,70" && (await played()) === "clip");

  await E((n) => { Object.assign(S.settings, { sound_name: "custom", sound_start: 0.4, sound_end: 1.2, shot_sound_name: n, shot_sound_volume: 15, ui_sounds_hover: true, ui_sounds_preset: "glass" }); render(); }, names[2]);
  check("the part of a file, the screenshot's volume and the style of 2.7.1 stay as set", (await get("sound_start", "sound_end", "shot_sound_volume", "ui_sounds_preset", "ui_sounds_hover")).join() === "0.4,1.2,15,glass,true");
  check("and say so, with a way back", (await page.textContent("#view")).includes("Only a part of the file plays") && (await rows()).join() === "Clip sound,Screenshot sound,Recording sound,Volume,Interface sounds,Style,Sounds when the pointer moves over things,Volume", (await rows()).join(", "));
  await E(() => { window.__file = "C:/Sounds/ding.mp3"; });
  await pick("clip", "pick");
  check("choosing the file again plays all of it", (await get("sound_start", "sound_end")).join() === "0,0" && !(await page.textContent("#view")).includes("Only a part of the file plays"));
  await flip('[data-set="ui_sounds_hover"]');
  check("a setting that is no longer offered leaves once it is off", !(await rows()).includes("Sounds when the pointer moves over things"));

  await E(() => { S.settings.capture_mode = "desktop"; goPage("settings", "audio"); });
  await sleep(400);
  const audio = await rows();
  check("Audio: the device is beside its switch, and there is no Refresh", audio.join() === "Desktop audio,Microphone,Microphone noise suppression,Mono microphone,Separate game audio track,Discord audio", audio.join(", "));
  check("each row has its device and its switch", await E(() => [["desktop_device", "desktop_audio"], ["mic_device", "mic"]].every(([d, on]) => { const r = $(`#view [data-set="${d}"]`).closest(".row"); return r === $(`#view input[data-set="${on}"]`).closest(".row"); })));
  await E(() => { window.__outputs = [{ name: "New headset", default: true }]; AUD.at = 0; goPage("library"); goPage("settings", "audio"); });
  await sleep(400);
  check("a headset plugged in meanwhile is in the list", (await page.textContent('#view select[data-set="desktop_device"]')).includes("New headset"));
  const n = await E(() => window.__lists);
  await E(() => { render(); render(); });
  await sleep(200);
  check("drawing the page again does not ask Windows again", (await E(() => window.__lists)) === n);

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
