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

const ALL = ["aspect", "autostart", "bitrate", "buffer", "buffer_ram_secs", "capture_light", "card_ext", "clip_details", "clip_format", "clip_press", "close_to_tray", "cursor", "desktop_audio", "desktop_device", "encoder", "export_priority", "ffmpeg_path", "fps", "game_folders", "game_tray", "height", "hw_decode", "icon_theme", "method", "mic", "mic_denoise", "mic_device", "mic_mono", "monitor", "nav_opacity", "quality", "record_on_start", "renders_button", "screenshot_format", "screenshot_screen", "shot_button", "show_empty_main", "sound_volume", "split_audio", "ui_sounds", "ui_sounds_volume", "ui_zoom", "update_auto", "update_check", "update_early"];

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips.length && typeof PLUG === "object" && PLUG.ready);
  await page.evaluate(() => { document.querySelector(".pl-card")?.remove(); document.querySelector("#polls-slot")?.remove(); });

  const at = () => page.evaluate(() => ({
    title: $("#view h1")?.textContent, on: $$("#nav-set .active").map((b) => b.textContent.trim()), aria: $$("#nav-set [aria-current=page]").map((b) => b.textContent.trim()),
    heads: $$("#view .section:not([hidden]) > h2:not([hidden])").map((h) => h.textContent.trim()), rows: $$("#view [data-set], #view [data-lang]").filter((x) => x.closest(".row")?.getClientRects().length).map((x) => x.dataset.set || "language"),
  }));
  const isAt = (a, title) => a.title === title && a.on.length === 1 && a.on[0] === title && a.aria.length === 1 && a.aria[0] === title;
  const say = (a) => `title ${a.title}, marked ${a.on.join("+") || "nothing"}`;
  const nav = async (name) => { await page.click(`#nav-set .nav-item:has(.label:text-is("${name}"))`); await sleep(60); };
  const search = async (text) => { await page.fill("#set-q", text); await sleep(80); };

  await page.click('#nav-foot [data-page="settings"]');
  await sleep(80);
  check("Settings opens on General", isAt(await at(), "General"), say(await at()));
  check("General has the cog of the Settings button", await page.evaluate(() => $('#nav-set [data-setcat="general"] svg').outerHTML === $("#nav-foot svg").outerHTML));
  check("the word Settings has the font of the page titles", await page.evaluate(() => getComputedStyle($(".set-title")).fontFamily === getComputedStyle($("#view h1")).fontFamily));

  check("a poll does not cover a settings page", await page.evaluate(() => ["settings", "recording", "keybinds"].every((p) => { S.page = p; return pollsCardPick() === null; }) && (goPage("settings", "general"), true)));

  const names = await page.evaluate(() => $$("#nav-set .label").map((l) => l.textContent));
  check("Language and Storage are pages", names.includes("Language") && names.includes("Storage"), names.join(", "));
  const found = new Set();
  for (const name of names) {
    await nav(name);
    const a = await at();
    check(`${name}: its own page, marked in the sidebar`, isAt(a, name) && a.rows.length + a.heads.length > 0, say(a));
    if (a.heads.includes(name)) check(`${name}: the title is not there twice`, false);
    a.rows.forEach((r) => found.add(r));
    if (name === "Language") check("Language holds only the language", a.rows.join() === "language", a.rows.join());
    if (name === "Appearance") check("Appearance only holds looks", !["renders_button", "shot_button", "nav_opacity", "ui_zoom", "card_ext", "clip_details"].some((r) => a.rows.includes(r)), a.rows.join());
    if (name === "Interface") check("Interface has the buttons, the arrows and the size", ["renders_button", "shot_button", "nav_opacity", "ui_zoom"].every((r) => a.rows.includes(r)), a.rows.join());
    if (name === "Storage") check("Storage has the folders", a.rows.includes("game_folders") && (await page.locator('[data-act="pick-dir"]').isVisible()));
  }
  const gone = ALL.filter((r) => !found.has(r));
  check("every setting of 2.7.1 is on a page", !gone.length, gone.join(", "));
  const sound = (set) => page.evaluate((set) => {
    Object.assign(S.settings, { split_audio: true, game_audio: false, discord_audio: false, desktop_audio: true, capture_mode: "desktop", game_desktop_audio: false }, set);
    const d = document.createElement("div");
    d.innerHTML = audSectionHtml();
    const mute = (id) => { const b = d.querySelector(`[data-aud-strip="${id}"] .aud-mute`); return `${id} ${b.getAttribute("aria-pressed") === "true" ? "on" : "off"}${b.disabled ? " always" : ""}`; };
    return [...["split_audio", "game_audio", "discord_audio"].filter((k) => d.querySelector(`.row [data-set="${k}"]`)), mute("game"), mute("discord")].join(", ");
  }, set);
  const [on, off, none, game, both] = [await sound({}), await sound({ split_audio: false }), await sound({ desktop_audio: false }), await sound({ capture_mode: "game" }), await sound({ capture_mode: "game", game_desktop_audio: true })];
  check("Separate tracks stands for the game's and Discord's own switches", on === "split_audio, game on always, discord on always" && off === "split_audio, game_audio, discord_audio, game off, discord off", `${on} | ${off}`);
  check("without Desktop the two switches count again", none === "split_audio, game_audio, discord_audio, game off, discord off" && game === "split_audio, game_audio, discord_audio, game on always, discord off" && both === on, `${none} | ${game} | ${both}`);

  const missed = [];
  for (const [text, set] of [["language", "[data-lang]"], ["renders button", '[data-set="renders_button"]'], ["encoder", '[data-set="encoder"]'], ["double tap", '[data-set="clip_press"]'], ["clips folder", '[data-act="pick-dir"]'], ["noise", '[data-set="mic_denoise"]'], ["ffmpeg.exe path", '[data-set="ffmpeg_path"]'], ["automatically", '[data-set="update_auto"]'], ["recordings folder", '[data-set="record_folder"]']]) {
    await search(text);
    if (!(await page.locator(`#view ${set}`).first().isVisible())) missed.push(text);
  }
  check("search finds settings of every page", !missed.length, missed.join(", "));
  await nav("Storage");
  await search("renders button");
  let a = await at();
  check("search results have a title of their own and mark no page", a.title === "Search results" && !a.on.length && (await page.evaluate(() => $(".set-search").classList.contains("on"))), say(a));
  check("a result says which page it is on", a.heads.join() === "Interface › Window", a.heads.join());
  await page.click("#view .section:not([hidden]) .set-to");
  await sleep(100);
  check("a click on it opens that page", isAt(await at(), "Interface"), say(await at()));
  check("and empties the search", (await page.inputValue("#set-q")) === "");
  await nav("Capture");
  check("Capture shows its two sides", (await page.locator(".cap-sides button").count()) === 2);
  await search("clip sound");
  await page.press("#set-q", "Escape");
  await sleep(80);
  check("Escape ends the search and goes back to the page you were on", isAt(await at(), "Capture") && (await page.inputValue("#set-q")) === "", say(await at()));
  await search("no such setting");
  check("nothing found is said", await page.locator("#set-none").isVisible());
  await nav("Sounds");
  check("a page opened during a search is marked", isAt(await at(), "Sounds"), say(await at()));

  await page.click(".set-back");
  check("Back leaves Settings", await page.evaluate(() => S.page === "library" && $("#side-set").hidden));
  await page.click('#nav-foot [data-page="settings"]');
  await sleep(80);
  check("Settings opens on the last page again", isAt(await at(), "Sounds"), say(await at()));

  for (const [cat, title] of [["general", "General"], ["look", "Appearance"], ["audio", "Audio"], ["program", "Updates"], ["capture", "Capture"], ["keybinds", "Keybinds"], ["nonsense", "Updates"]]) {
    await page.evaluate((c) => goPage("settings", c), cat);
    check(`the link settings:${cat} opens ${title}`, isAt(await at(), title), say(await at()));
  }
  await page.evaluate(() => { S.lastSetCat = "language"; goPage("library"); goPage("settings"); });
  check("the Settings keybind opens a marked page", isAt(await at(), "Language"), say(await at()));

  await page.evaluate(() => { const p = PLUG.defs.get("recording"); p.def.settings.push({ title: "Greeting", render: (c) => c.row("Text", "", c.toggle("greet")) }, { title: "Updates of it", cat: "program", render: (c) => c.row("One more", "", "") }); render(); });
  await nav("Plugins");
  a = await at();
  check("a plugin's settings have the Plugins page", isAt(a, "Plugins") && a.heads.join() === "Greeting", a.heads.join());
  await nav("Updates");
  check("a plugin's section goes to the page it names", (await at()).heads.includes("Updates of it"));
  await page.evaluate(() => { PLUG.defs.get("recording").def.settings.length = 1; S.setCat = "plugins"; render(); });
  a = await at();
  check("a page that is gone falls back to one that is there", a.on.length === 1 && a.on[0] === a.title, say(a));

  await page.focus('#nav-set [data-setcat="storage"]');
  await page.keyboard.press("Enter");
  await sleep(80);
  check("the keyboard keeps its place in the list", isAt(await at(), "Storage") && (await page.evaluate(() => document.activeElement === $('#nav-set [data-setcat="storage"]'))));

  await page.evaluate(() => { S.ffmpeg = ""; goPage("settings", "general"); });
  await page.click('#view .note [data-setcat="components"]');
  await sleep(60);
  check("without ffmpeg, the note leads to Components", isAt(await at(), "Components"), say(await at()));

  for (const [lang, name] of [["en", "English"], ["ko", "Korean"], ["el", "Greek"]]) {
    await page.evaluate(async (l) => { await glintLoadLanguage(l); S.settings.language = glintSetLanguage(l); goPage("settings", "storage"); }, lang);
    await sleep(120);
    const fit = await page.evaluate(() => { const side = $(".side"); return { over: side.scrollHeight - side.clientHeight, cut: $$("#nav-set .label, .set-title, .set-back .label").filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => l.textContent) }; });
    check(`${name}: the sidebar fits a 700 px high window`, fit.over <= 0 && !fit.cut.length, `${fit.over} px over, cut: ${fit.cut.join(", ") || "none"}`);
  }
  await page.evaluate(async () => { S.settings.language = glintSetLanguage("en"); S.sideMin = true; render(); });
  check("collapsed, the icons fit and the page is marked", await page.evaluate(() => $(".side").scrollHeight <= $(".side").clientHeight && $$("#nav-set .active").length === 1 && !$("#nav-set .label").getClientRects().length));

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
