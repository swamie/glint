"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8823;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(root, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.SHOTS || "";
const CLIP = "#btn-clip", MODE = "#capmode-slot .cm-pill", PAUSE = "#btn-toggle", SCREENSHOT = "#btn-shot", LIBRARY = '#side-main [data-page="library"]';

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: SHOTS ? 2 : 1, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length);
  await sleep(600);
  await page.evaluate(() => { window.__saved = []; const core = window.__TAURI__.core, inv = core.invoke.bind(core); core.invoke = (cmd, args) => { if (cmd === "save_settings") window.__saved.push(JSON.parse(JSON.stringify(args.settings))); return inv(cmd, args); }; });

  const next = async () => { await page.click('.tour-card [data-tour="next"]'); await sleep(300); };
  const title = () => page.textContent("#tour-title");
  const cardText = () => page.evaluate(() => $(".tour-card").textContent.replace(/\s+/g, " "));
  const lit = () => page.evaluate((all) => {
    const hole = $(".tour-hole");
    const h = hole.getBoundingClientRect();
    return all.filter((q) => {
      const r = $(q).getBoundingClientRect();
      return !hole.hidden && r.width && r.left >= h.left && r.top >= h.top && r.right <= h.right && r.bottom <= h.bottom;
    }).join(" + ");
  }, [CLIP, MODE, PAUSE, SCREENSHOT, LIBRARY]);
  const cardFits = () => page.evaluate(() => { const c = $(".tour-card"), r = c.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && c.scrollWidth <= c.clientWidth; });
  const answer = async (word) => {
    await page.waitForFunction((w) => $(".tour-try")?.textContent.includes(w), word, { timeout: 20000 }).catch(() => {});
    return (await page.textContent(".tour-try")).trim();
  };
  const lastSaved = (key) => page.evaluate((k) => window.__saved.at(-1)?.[k], key);
  const shot = async (name) => { if (SHOTS) { await sleep(300); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

  check("the tour starts", await page.evaluate(() => tourStart()));
  check("it has 5 cards", (await page.evaluate(() => tourCur.steps.length)) === 5);

  check("1: asks for the clip key and points at the clip button", (await title()) === "Save a clip" && (await lit()) === CLIP, await lit());
  check("1: waits for the key", (await answer("Waiting")) === "Waiting for F8");
  await shot("1-press-the-key");
  await page.evaluate(() => window.__mockEmit("clip-failed", "Clipping is paused"));
  check("1: a clip that fails says why", (await answer("did not work")) === "That did not work: Clipping is paused");
  await page.evaluate(() => window.__mockEmit("clips-changed", ""));
  await sleep(300);
  check("1: another change of the library is not a clip", !(await answer("did not work")).includes("Clip saved"));
  await page.evaluate(() => window.__mockEmit("clips-changed", S.clips.find((c) => c.kind === "clip").id));
  check("1: a saved clip says that it works", (await answer("Clip saved")) === "Clip saved");
  await shot("1-it-works");

  await next();
  check("2: points at Game and Desktop", (await title()) === "Capture mode" && (await lit()) === MODE, await lit());
  check("2: the labels are Game capture and Desktop capture", (await page.locator("[data-tour-mode] + span").allTextContents()).join() === "Game capture,Desktop capture");
  check("2: the choices show the settings", await page.evaluate(() => $(`[data-tour-mode="${S.settings.capture_mode === "game" ? "game" : "desktop"}"]`).checked && $('[data-tour-set="mic"]').checked === S.settings.mic));
  await shot("2-what-is-recorded");
  await page.click('[data-tour-set="mic"]');
  await sleep(400);
  check("2: the microphone can be switched off right there", (await lastSaved("mic")) === false);
  await page.click('[data-tour-mode="game"]');
  await sleep(400);
  check("2: so can Game be chosen", (await lastSaved("capture_mode")) === "game" && (await page.getAttribute('.cm-half[data-cm="game"]', "aria-checked")) === "true");
  await page.click('[data-tour-mode="desktop"]');
  await sleep(300);

  await next();
  check("3: points at the pause and the screenshot button", (await lit()) === `${PAUSE} + ${SCREENSHOT}`, await lit());
  const both = await cardText();
  check("3: says what each of them does", /Pause stops clipping/.test(both) && /camera takes a screenshot/.test(both));
  await shot("3-pause-and-screenshot");

  await next();
  const folder = await page.evaluate(() => S.settings.clips_dir);
  check("4: says where the clips are", (await lit()) === LIBRARY && (await cardText()).includes(folder), await lit());
  await shot("4-your-clips");

  await next();
  check("5: says that Glint goes on in the tray", /keeps clipping in the tray/.test(await cardText()));
  check("5: offers Start with Windows and Finish", (await page.textContent(".tour-opts label")).trim() === "Start with Windows" && (await page.textContent('.tour-card [data-tour="next"]')).trim() === "Finish");
  await shot("5-keep-running");
  await page.click('[data-tour-set="autostart"]');
  await sleep(400);
  check("5: Start with Windows is saved, the tour stays open", (await lastSaved("autostart")) === true && (await page.evaluate(() => tourCur.i === 4)));
  const tabbed = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    tabbed.push(await page.evaluate(() => document.activeElement.dataset.tourSet || document.activeElement.dataset.tour || "outside"));
  }
  check("5: Tab stays in the card and reaches the tick box", tabbed.includes("autostart") && !tabbed.includes("outside"), tabbed.join(","));
  await next();
  check("Finish closes the tour", await page.evaluate(() => !tourCur && !document.querySelector(".tour") && localStorage.getItem("glint.tourDone") === "1"));

  await page.evaluate(() => tourStart());
  check("no key for 15 seconds: the card says what can be wrong", /holding Fn/.test(await answer("Fn")));
  await shot("1-no-key");
  await page.click('[data-tour="keys"]');
  await sleep(300);
  check("and leads to the keybinds", await page.evaluate(() => !tourCur && S.page === "keybinds"));

  await page.evaluate(() => { goPage("library"); window.__binds = S.settings.keybinds; S.settings.keybinds = S.settings.keybinds.map((k) => ({ ...k, key: "" })); render(); tourStart(); });
  await page.click('.tour-try [data-tour="clip"]');
  check("without a clip key the card has a button that saves a clip", (await title()) === "Save a clip" && (await page.evaluate(() => window.__mockClipNow?.length)) === 1);
  await page.click('[data-tour="skip"]');
  check("the tour can be skipped", await page.evaluate(() => { S.settings.keybinds = window.__binds; render(); return !tourCur; }));

  await page.evaluate(() => { S.settings.shot_button = false; render(); tourStart(); tourShow(2); });
  await sleep(300);
  check("3: a screenshot button that is switched off is not explained", (await lit()) === PAUSE && !/camera/.test(await cardText()), await lit());
  await page.evaluate(() => { tourEnd(); S.settings.shot_button = true; render(); });

  await page.evaluate(() => { tourStart(); });
  const around = () => page.evaluate(() => { const h = $(".tour-hole").getBoundingClientRect(), r = $("#btn-clip").getBoundingClientRect(); return [r.left - h.left, r.top - h.top, h.right - r.right, h.bottom - r.bottom, parseFloat($(".tour-hole").style.borderRadius) - parseFloat(getComputedStyle($("#btn-clip")).borderRadius)].map((v) => +v.toFixed(2)).join(); });
  await sleep(400);
  check("the outline is 2 px around the button on every side, with its corners", (await around()) === "2,2,2,2,2", await around());
  await page.addStyleTag({ content: "#btn-clip { padding: 0 40px !important; border-radius: 15px !important; }" });
  await sleep(700);
  check("... and follows a button that changes its size and corners", (await around()) === "2,2,2,2,2", await around());
  await page.evaluate(() => tourEnd());

  for (const lang of ["en", "ko", "el"]) {
    for (const [width, height] of [[1000, 700], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(async (l) => { if (l !== "en") await glintLoadLanguage(l); S.settings.language = glintSetLanguage(l); render(); tourStart(); }, lang);
      const bad = [];
      for (let i = 0; i < 5; i++) {
        await page.evaluate((n) => { tourShow(n); if (!n) tourTried("late"); }, i);
        await sleep(300);
        if (!(await cardFits())) bad.push(`card ${i + 1} does not fit`);
        const english = await page.evaluate(() => $$(".tour-card h3, .tour-card p, .tour-card label span, .tour-card button, .tour-try span").map((el) => el.textContent).filter((x) => !/[^\x00-\x7f]/.test(x)));
        if (lang !== "en" && english.length) bad.push(`card ${i + 1}: ${english.join(" | ")}`);
        if (width === 1000 && lang !== "en") await shot(`${lang}-${i + 1}`);
      }
      check(`${lang} at ${width}x${height}: every card fits${lang === "en" ? "" : " and is translated"}`, !bad.length, bad.join("; "));
      await page.evaluate(() => tourEnd());
    }
  }

  check("no page errors", errors.length === 0, errors.join("; "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "ALL PASS");
  process.exit(failed ? 1 : 0);
})();
