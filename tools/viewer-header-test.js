// Clip viewer side panel header, in a headless browser on the preview (ui/mock.js):
//   node tools/viewer-header-test.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8833;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ui, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  const r = await page.evaluate(async () => {
    S.blur = null;
    const c = S.clips.find((x) => x.kind === "clip");
    const longTitle = "Minecraft 2026-12-21 14-33-07 the craziest clutch ever with friends";
    Object.assign(c, { path: "C:\\Videos\\Glint\\v1.2\\clip.mkv", title: longTitle });
    openClip(c.id);
    const $q = (s) => document.querySelector(s);
    const out = {};
    out.sideWidth = $q(".v-side").getBoundingClientRect().width;
    out.titleTip = $q(".v-title").title === longTitle;
    out.titleEllipsis = getComputedStyle($q(".v-title")).textOverflow === "ellipsis" && $q(".v-title").scrollWidth > $q(".v-title").clientWidth;
    out.meta = $q(".v-info > .v-meta").textContent;
    out.helperGone = !$q(".v-info").textContent.includes("Paste it into");
    out.blurSettingsButton = !!$q('.v-split [data-v="blur-page"]');
    out.noRuleLink = !$q('.v-info [data-rlv="new"]') && !$q(".v-info .text-link");
    out.missingIsWarn = (() => { const w = $q(".v-info .v-warn"); if (!w) return false; const probe = document.createElement("i"); probe.style.color = "var(--warn)"; document.body.append(probe); const v = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(w).color === v; })();
    out.detailsShown = $q(".v-details")?.textContent.includes("fps") && $q(".v-details").textContent.includes("tracks");
    out.noOverlap = $q(".v-details").getBoundingClientRect().bottom <= $q('[data-v="copy"]').getBoundingClientRect().top;
    await new Promise((res) => setTimeout(res, 100));
    out.trackNames = $q(".v-tracks").textContent;
    out.rowNames = [["Desktop", "desktop"], ["Microphone", "mic"], ["Game", "game"], ["Discord", "other"], ["Mix", "clip"], ["Track 1", "clip"], ["Discord"], ["Microphone"]].map(([title, role]) => tlRowName({ kind: "track", title, role })).join();
    closeClip();
    S.settings.game_audio = true;
    out.audio = ["capturing", "failed", "blocked"].map((st) => { S.status = { ...S.status, game_audio: st, app_audio: { a1: st } }; return `${audSectionHtml().includes("Game audio couldn't be separated")}/${audAppTip("a1", "Spotify", true) === "Spotify audio couldn't be separated"}`; }).join();
    goPage("settings", "interface");
    const box = $q('input[data-set="clip_details"]');
    out.settingFound = !!box;
    box?.closest("label").click();
    await new Promise((res) => setTimeout(res, 100));
    out.settingSaved = S.settings.clip_details === false;
    openClip(c.id);
    out.hiddenWhenOff = !$q(".v-details");
    c.path = "D:\\clips\\x.mp4";
    closeClip();
    openClip(c.id);
    out.mp4 = $q(".v-info > .v-meta").textContent.endsWith(" · mp4");
    closeClip();
    return out;
  });
  check("panel keeps its width with a long title", r.sideWidth === 280, `${r.sideWidth}px`);
  check("long title ends in an ellipsis", r.titleEllipsis);
  check("full title in the tooltip", r.titleTip);
  check("one info line: game, date and time without seconds, format from the extension", /^osu! · .+, \d{1,2}:\d{2}( [AP]M)? · mkv$/.test(r.meta), r.meta);
  check("an MP4 file shows as mp4", r.mp4);
  check("Copy helper text is gone", r.helperGone);
  check("Blur settings button beside Render with Blur", r.blurSettingsButton);
  check("no Make a render rule link and no loose text links", r.noRuleLink);
  check("Blur missing note uses the warning colour", r.missingIsWarn);
  check("by default the viewer shows resolution, fps, length, size and tracks", r.detailsShown);
  check("the tracks are named as in the file", r.trackNames === "Mix + Desktop + Microphone", r.trackNames);
  check("the editor's rows are named as in the file", r.rowNames === "Desktop,Microphone,Game,Discord,Mix,Clip audio,Discord,Microphone", r.rowNames);
  check("Settings > Audio says when the game's or an app's sound could not be separated", r.audio === "false/false,true/true,true/true", r.audio);
  check("Settings > Appearance has the Clip details toggle", r.settingFound);
  check("the toggle turns clip_details off", r.settingSaved);
  check("with it off, the viewer hides them", r.hiddenWhenOff);
  check("details do not overlap the buttons", r.noOverlap);
  check("no page errors", errors.length === 0, errors.join("; "));
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();
