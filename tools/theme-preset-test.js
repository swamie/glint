// Settings > Appearance: the colours listed are the ones on screen, edits win over custom CSS, presets keep a whole
// look, and tiles look like their theme. In a headless browser on the preview (ui/mock.js):
//   node tools/theme-preset-test.js [ui folder]
const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");
const SAMPLES = require("./theme-samples.js");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
// Themes that a CSS brings in with @import, one of them slowly.
const IMPORTS = {
  "/t/late.css": "body { background: #301040; } :root { --panel: #402050; --accent: #ff4fd8; } .section { background: #503060; }",
  "/t/font.css": ".page-head h1 { letter-spacing: 9px; } :root { --accent: #ff00c8; }",
};
const server = http.createServer((req, res) => {
  const sheet = IMPORTS[req.url.split("?")[0]];
  if (sheet) return void setTimeout(() => { res.writeHead(200, { "Content-Type": "text/css" }); res.end(sheet); }, req.url.includes("late") ? 700 : 0);
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ui, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  });
});

const LIGHT = ":root { --bg: #e8eef5; --panel: #f7f9fc; --raised: #ffffff; --raised-2: #e3eaf1; --line: #ccd5df; --line-2: #b4c0cd; --text: #1f2a38; --muted: #4a5668; --dim: #5f6b7c; --accent: #b8322c; --accent-2: #9e2a25; --accent-ink: #ffffff; }";
const DARK = ":root { --bg: #101418; --panel: #161b21; --raised: #1d242c; --raised-2: #26303a; --line: #2a343f; --text: #e6edf3; --muted: #9aa7b4; --accent: #ffb454; --accent-2: #ffc880; --accent-ink: #1a1000; }";
// Paints the parts themselves and leaves the variables alone, with a picture laid behind everything.
const DIRECT = `body { background: #dfe8f1; color: #20262e; }
body::before { content: ""; position: fixed; inset: 0; z-index: -1; background: linear-gradient(180deg, #a9c6e4, #f4e6d8); }
.side { background: rgba(255, 255, 255, .5); }
#view .section { background: #fdfefe; border-color: #c2ccd6; }
.btn { background: #ffffff; }
.btn.primary { background: #0b7a5a; }
.row .hint { color: #55606c; }`;
const GLASS = ":root { --panel: rgba(255, 255, 255, .5); --raised: #ffffff; --raised-2: #eef3f8; --text: #14181d; --muted: #39424d; } body { background: #c8d8e8; }";
const IMPORTANT = "body { --raised: #7a2cff !important; } .btn.primary { background: #7a2cff !important; } .section { background: #1b2230 !important; }";
// What the AI prompt in the app asks for: a part with its own background has its own variables too.
const PARTS = ":root { --bg: #14110d; --panel: #1b1712; --text: #e6ebf8; } .section, .viewer { background: #f6efe2; color: var(--text); --text: #2b2118; --muted: #5d5040; --raised: #e9dcc4; --raised-2: #ddceb2; --line: #d8c9ad; }";

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? `\n     ${extra}` : ""}`); };
const errors = [];
let browser;

const boot = async (page) => {
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => { document.querySelector(".pl-card")?.remove(); S.page = "settings"; S.setCat = "look"; render(); });
  await page.waitForTimeout(200);
};
/** Its own profile, with `settings` as Glint's saved settings. */
async function open(settings = {}, language) {
  const context = await browser.newContext({ viewport: { width: 1320, height: 1100 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(([s, lang]) => {
    if (localStorage.getItem("mock.settings")) return;
    localStorage.setItem("glint.tourDone", "1");
    localStorage.setItem("glint.colorsOpen", "1");
    localStorage.setItem("glint.cssOpen", "1");
    localStorage.setItem("mock.settings", JSON.stringify({ theme_presets: [], ...s, ...(lang ? { language: lang } : {}) }));
  }, [settings, language]);
  await boot(page);
  return page;
}
const preset = (name, css, more = {}) => ({ id: `tp-${name}`, name, base: "glint", colors: {}, css, ...more });
const picked = (p) => ({ theme_presets: [p], theme_preset: p.id, theme: p.base, custom_css: p.css, theme_colors: p.colors });
/** The list reads the page 80 ms after a change of the look, and colors fade over. */
const settle = (page) => page.evaluate(async () => {
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
  await nextFrame();
  await nextFrame();
  const started = performance.now();
  while ((CP.readTimer || glintGuardTimer) && performance.now() - started < 3000) await nextFrame();
  document.getAnimations().filter((x) => x instanceof CSSTransition).forEach((x) => x.finish());
});
async function restart(page) {
  await page.waitForTimeout(260);
  await page.evaluate(() => localStorage.setItem("mock.settings", JSON.stringify(S.settings)));
  await boot(page);
}
const rows = async (page) => (await page.waitForFunction(() => [...document.querySelectorAll("[data-cp-hex]")].every((el) => el.textContent)), page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-cp-hex]")].map((el) => [el.dataset.cpHex, el.textContent]))));
const notes = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-cp-note]:not([hidden])")].map((el) => [el.dataset.cpNote, el.textContent])));
/** Colours of the app's parts as the browser paints them, apart from the code under test. */
const painted = (page) => page.evaluate(() => {
  const hide = document.head.appendChild(document.createElement("style"));
  hide.textContent = "* { transition: none !important; }";
  const css = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : ""; };
  const out = { accent: css(".section .btn.primary", "backgroundColor"), bg: `${css("body", "backgroundColor")} ${css("body", "backgroundImage")} ${getComputedStyle(document.body, "::before").backgroundImage}`, panel: css("#view .section", "backgroundColor"), raised: css(".section .css-actions .btn:not(.primary)", "backgroundColor"),
    line: css("#view .section", "borderTopColor"), text: css("body", "color"), muted: css(".section .row .hint", "color") };
  hide.remove();
  return out;
});
const pick = async (page, v, hex) => {
  await page.click(`[data-cp-var="${v}"]`);
  await page.fill(".cpk-hex", hex);
  await page.keyboard.press("Enter");
  await settle(page);
};
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
const visible = (page, sel) => page.locator(sel).first().isVisible();
const answer = async (page, yes) => { await page.click(`#confirm [data-c="${yes ? "yes" : "no"}"]`); await settle(page); };
const saveAs = async (page, name, where = ".cp-acts [data-tp-save]") => { await page.click(where); await page.fill("#confirm .ask-input", name); await answer(page, true); };

const EDITS = { accent: "#3bd16f", bg: "#5a3d7a", panel: "#24506b", raised: "#7a4a24", line: "#d04fd0", text: "#fff2c9", muted: "#d9c79a" };

async function builtins() {
  const page = await open();
  const ids = await page.evaluate(() => window.GLINT_THEMES.map((x) => x.id));
  const wrong = [], stuck = [], tiles = [];
  for (const id of ids) {
    await page.click(`.themes [data-theme="${id}"]`);
    await settle(page);
    const want = await page.evaluate((id) => glintThemePalette(id), id), got = await rows(page);
    for (const v of Object.keys(EDITS)) if (got[v] !== want[v]) wrong.push(`${id} ${v}: ${got[v]} for ${want[v]}`);
    const tile = await page.evaluate((id) => { const el = document.querySelector(`.themes [data-theme="${id}"]`); return [el, el.querySelector("i")].map((x) => getComputedStyle(x).backgroundColor); }, id);
    if (tile[0] !== rgb(want.bg) || tile[1] !== rgb(want.accent)) tiles.push(`${id} ${tile}`);
    const before = await painted(page);
    await pick(page, "accent", EDITS.accent);
    await pick(page, "bg", EDITS.bg);
    const after = await painted(page);
    if (after.accent !== rgb(EDITS.accent) || !after.bg.startsWith(rgb(EDITS.bg)) || after.accent === before.accent) stuck.push(`${id} ${JSON.stringify(after)}`);
  }
  check("built-in themes: the list shows each theme's colors", !wrong.length, wrong.slice(0, 5).join("; "));
  check("built-in themes: each tile has its theme's background and accent", !tiles.length, tiles.join("; "));
  check("built-in themes: a changed accent and background show in the app", !stuck.length, stuck.slice(0, 3).join("; "));
  check("built-in themes: a change makes no preset by itself", (await page.evaluate(() => S.settings.theme_presets.length)) === 0);
  await page.click('.themes [data-theme="nord"]');
  await settle(page);
  check("changes of a theme are still there when it is picked again", (await rows(page)).accent.endsWith(EDITS.accent));
  await restart(page);
  check("and after a restart", (await painted(page)).accent === rgb(EDITS.accent) && (await rows(page)).bg.endsWith(EDITS.bg));
  await page.click("[data-cp-reset-all]");
  await settle(page);
  const nord = await page.evaluate(() => glintThemePalette("nord"));
  check("Reset all goes back to the theme", (await rows(page)).accent === nord.accent && (await rows(page)).bg === nord.bg && !(await page.locator("[data-cp-reset-all]").isEnabled()));
  await page.context().close();
}

async function cssThemes() {
  for (const [name, css, first] of [
    ["light", LIGHT, { accent: "#b8322c", bg: "#e8eef5", panel: "#f7f9fc", raised: "#ffffff", line: "#ccd5df", text: "#1f2a38", muted: "#4a5668" }],
    ["dark", DARK, { accent: "#ffb454", bg: "#101418", panel: "#161b21", raised: "#1d242c", line: "#2a343f", text: "#e6edf3", muted: "#9aa7b4" }],
    ["direct", DIRECT, { accent: "#0b7a5a", bg: "From CSS · #dfe8f1", panel: "#fdfefe", raised: "#ffffff", line: "#c2ccd6", text: "#20262e", muted: "#55606c" }],
  ]) {
    const page = await open(picked(preset(name, css)));
    const got = await rows(page);
    check(`${name} CSS: the list shows what is on screen`, JSON.stringify(got) === JSON.stringify(first), JSON.stringify(got));
    check(`${name} CSS: nothing to save or reset yet`, !(await visible(page, ".cp-acts [data-tp-save]")) && !(await visible(page, "[data-cp-over]")) && !(await page.locator("[data-cp-reset-all]").isEnabled()));
    const bad = [];
    for (const [v, hex] of Object.entries(EDITS)) {
      const before = await painted(page);
      await pick(page, v, hex);
      const after = await painted(page), row = (await rows(page))[v], note = (await notes(page))[v] || "";
      if (after[v] === before[v]) bad.push(`${v} did not change: ${after[v]}`);
      if (!note && !(v === "bg" ? after.bg.startsWith(rgb(hex)) && !after.bg.includes("gradient") : after[v] === rgb(hex))) bad.push(`${v} is ${after[v]} for ${rgb(hex)}`);
      if (!note && !row.endsWith(hex)) bad.push(`the row of ${v} says ${row}`);
      if (note === "Set by custom CSS" || (note && !["text", "muted"].includes(v))) bad.push(`${v}: ${note}`);
      await page.click("[data-cp-reset-all]");
      await settle(page);
      if (JSON.stringify(await rows(page)) !== JSON.stringify(first)) bad.push(`Reset all after ${v}: ${JSON.stringify(await rows(page))}`);
    }
    check(`${name} CSS: every color can be changed, and Reset all brings the preset back`, !bad.length, bad.slice(0, 5).join("; "));

    await pick(page, "accent", EDITS.accent);
    await pick(page, "panel", EDITS.panel);
    const look = await painted(page), list = await rows(page);
    await saveAs(page, `${name} two`);
    const now = await page.evaluate(() => ({ active: document.querySelector(".themes .theme.active .tp-name").textContent, p: S.settings.theme_presets.at(-1), old: S.settings.theme_presets[0], n: S.settings.theme_presets.length, edits: S.settings.theme_edits }));
    check(`${name} CSS: saved as a new preset that is picked`, now.active === `${name} two` && now.n === 2 && now.p.css === css && now.p.v === 2 && now.p.tokens.accent === EDITS.accent && Object.keys(now.p.tokens).length === 12 && !Object.keys(now.edits).length, JSON.stringify(now.p));
    check(`${name} CSS: the preset it came from is as it was`, now.old.css === css && !Object.keys(now.old.colors).length);
    const plain = Object.fromEntries(Object.entries(list).map(([k, x]) => [k, x.replace("Custom · ", "")]));
    await restart(page);
    check(`${name} CSS: same look and same list after a restart`, JSON.stringify(await painted(page)) === JSON.stringify(look) && JSON.stringify(await rows(page)) === JSON.stringify(plain), JSON.stringify(await rows(page)));
    await page.context().close();
  }
}

async function special() {
  let page = await open(picked(preset("glass", GLASS)));
  check("a see-through color is blended with what is under it", (await rows(page)).panel === "#e4ecf4", (await rows(page)).panel);
  await page.fill("[data-cp-css]", ".section { background: transparent; }");
  await page.locator("[data-cp-css]").blur();
  await settle(page);
  check("a clear one says so", (await rows(page)).panel === "Transparent" && await visible(page, '.cp-swatch.clear[data-cp-var="panel"]'), (await rows(page)).panel);
  await page.context().close();

  page = await open(picked(preset("important", IMPORTANT)));
  await pick(page, "accent", EDITS.accent);
  await pick(page, "panel", EDITS.panel);
  await pick(page, "raised", EDITS.raised);
  let said = await notes(page);
  check("a variable that is !important on body does not stop an edit, and nothing says so", (await painted(page)).raised === rgb(EDITS.raised) && !said.raised, JSON.stringify([said, await painted(page)]));
  check("a color the CSS holds with !important says it is set by custom CSS", said.accent === "Set by custom CSS" && said.panel === "Set by custom CSS" && (await rows(page)).panel.endsWith("#1b2230"), JSON.stringify([said, await rows(page)]));
  await page.context().close();

  page = await open(picked(preset("light", LIGHT)));
  await pick(page, "text", "#dfe6ee");
  said = await notes(page);
  check("a color that had to change to stay readable says that instead", said.text === "Adjusted so text stays readable", JSON.stringify(said));
  await page.context().close();
}

async function saving() {
  const page = await open(picked(preset("Mine", LIGHT)));
  await pick(page, "accent", EDITS.accent);
  const count = () => page.evaluate(() => S.settings.theme_presets.length);
  await saveAs(page, "mine");
  const asked = await page.locator("#confirm").textContent();
  check("the name of a preset that is there asks before replacing it", asked.includes('Replace the preset "Mine"') && (await count()) === 1, asked);
  await answer(page, false);
  check("no goes back to the name", await visible(page, "#confirm .ask-input"));
  await answer(page, false);
  check("and nothing changed", (await page.evaluate(() => !Object.keys(S.settings.theme_presets[0].colors).length && !!glintUnsavedEdits(S.settings))));
  await page.click("[data-cp-over]");
  await answer(page, true);
  check("Save changes replaces the preset after the question", await page.evaluate((hex) => S.settings.theme_presets.length === 1 && S.settings.theme_presets[0].tokens.accent === hex && S.settings.theme_presets[0].name === "Mine" && !glintUnsavedEdits(S.settings), EDITS.accent));
  await page.click('.themes [data-theme="midnight"]');
  await settle(page);
  await saveAs(page, "Midnight", ".themes [data-tp-save]");
  check("a built-in theme is copied, never replaced", await page.evaluate(() => S.settings.theme_presets.at(-1).name === "Midnight 2" && S.settings.theme_presets.at(-1).base === "midnight" && window.GLINT_THEMES[1].name === "Midnight" && document.querySelectorAll('.themes [data-theme="midnight"]').length === 1));
  await page.click('.themes [data-tp="tp-Mine"]');
  await settle(page);
  await page.click(".themes [data-tp-new]");
  await page.fill("#confirm .ask-input", "Clean");
  await answer(page, true);
  check("New preset starts from the theme's own colors", await page.evaluate(() => { const p = S.settings.theme_presets.at(-1); return p.name === "Clean" && !p.css && !Object.keys(p.colors).length && p.tokens.accent === GLINT_BASE_COLORS.accent && S.settings.custom_css === ""; }));
  await page.fill("[data-cp-css]", DARK);
  await page.locator("[data-cp-css]").blur();
  await settle(page);
  await page.click("[data-cp-reset-all]");
  check("Reset all asks before it drops CSS that is not saved", (await page.locator("#confirm").textContent()).includes("CSS"));
  await answer(page, true);
  check("and then brings back the preset's CSS", await page.evaluate(() => S.settings.custom_css === "" && document.querySelector("[data-cp-css]").value === ""));
  await page.click('.themes [data-tp="tp-Mine"]', { button: "right" });
  await page.click('#menu [data-m="tp-del"]');
  await answer(page, true);
  check("a deleted preset is gone with its tile", await page.evaluate(() => !document.querySelector('[data-tp="tp-Mine"]') && !S.settings.theme_presets.some((p) => p.id === "tp-Mine")));
  await page.context().close();
}

/** Presets of the version before: the CSS won over the colours, and nothing said which colours there really were. */
async function migration() {
  const olds = [
    preset("colors", "", { base: "midnight", colors: { accent: "#ff7ab8", bg: "#241a30" } }),
    preset("under", LIGHT, { colors: { accent: "#00ff00", bg: "#111111", muted: "#777777" } }),
    preset("part", ".card h3 { font-style: italic; } :root { --accent-2: #123456; }", { base: "ember", colors: { accent: "#22c1ff", raised: "#402010" } }),
    { ...preset("direct", DIRECT), name: null, colors: null },
  ];
  for (const p of olds) {
    const page = await open({ ...picked(p), theme_colors: p.colors || {} });
    const same = await page.evaluate((p) => {
      const read = (edits, colors, css) => glintProbe((doc, show) => { show({ base: p.base, colors, css, edits }); return GLINT_THEME_VARS.map((v) => [getComputedStyle(doc.body).getPropertyValue(`--${v}`), getComputedStyle(doc.querySelector(".section")).backgroundColor].join()); });
      const now = S.settings.theme_presets[0];
      return JSON.stringify(read("", glintCleanColors(p.colors), p.css)) === JSON.stringify(read(glintEditsCss(now.base, now.colors, now.css), now.colors, now.css));
    }, p);
    const now = await page.evaluate(() => S.settings.theme_presets[0]);
    check(`an old preset (${p.id}) looks the same, with its colors worked out`, same && now.v === 2 && Object.keys(now.tokens).length === 12, JSON.stringify(now).slice(0, 300));
    const again = await page.evaluate(() => { const was = JSON.stringify(S.settings); return [glintPresetMigrate(S.settings, "x", () => { throw new Error("worked out twice"); }), JSON.stringify(S.settings) === was]; });
    check(`and only once (${p.id})`, again[0] === false && again[1]);
    await page.context().close();
  }
  const page = await open({ theme: "nord", theme_colors: { accent: "#ff0000" }, custom_css: ".card { opacity: .9; }", theme_presets: "broken", theme_edits: { nope: 1, glint: { colors: { accent: "#zz", bg: "#123" }, css: 5 } } });
  check("settings from before presets, and broken ones, load as a preset", await page.evaluate(() => S.settings.theme_presets.length === 1 && S.settings.theme_presets[0].base === "nord" && JSON.stringify(S.settings.theme_edits) === '{"glint":{"colors":{"bg":"#112233"}}}'), JSON.stringify(await page.evaluate(() => [S.settings.theme_presets, S.settings.theme_edits])));
  await page.context().close();
}

/** An entry in the unsaved changes that changes nothing is no change, wherever it comes from. */
async function idle() {
  const mine = preset("mine", DARK, { colors: { accent: "#ff0000", bg: "#112233" }, v: 2, tokens: { accent: "#ff0000" } });
  const same = { colors: { accent: "#F00", bg: "#112233" }, css: DARK };
  const kept = {};
  for (const [what, entry] of Object.entries({ null: null, text: "abc", list: ["#ff0000"], "no colors": { colors: null }, "css 5": { css: 5 }, empty: {}, "colors in a list": { colors: ["#ff0000"] }, "broken color": { colors: { accent: "#zz", nope: "#ffffff" } }, "never saved": { colors: { text: "" } }, same })) {
    const page = await open({ ...picked(mine), theme_edits: { "p:tp-mine": entry, "p:tp-gone": { colors: { accent: "#00ff00" } } } });
    const now = await page.evaluate(() => [S.settings.theme_edits, !!glintUnsavedEdits(S.settings), !document.querySelector("[data-cp-over]").hidden, S.settings.custom_css.length, S.settings.theme_colors]);
    if (JSON.stringify(now) !== JSON.stringify([{}, false, false, DARK.length, { accent: "#ff0000", bg: "#112233" }])) kept[what] = now;
    await page.context().close();
  }
  check("an empty, broken or idle entry of the unsaved changes is dropped", !Object.keys(kept).length, JSON.stringify(kept));

  const page = await open({ ...picked(mine), theme_edits: { "p:tp-mine": { colors: { accent: "#ff0000", bg: "", text: "" }, css: DARK }, nord: { colors: { accent: "" }, css: "" } } });
  const real = () => page.evaluate(() => JSON.stringify(S.settings.theme_edits));
  check("... and what does change something stays, alone", (await real()) === '{"p:tp-mine":{"colors":{"bg":""}}}', await real());
  await page.evaluate(() => { S.settings.theme_edits = { "p:tp-mine": { colors: { text: "" } } }; glintPresetEdit(S.settings, {}); });
  check("... also when a change is taken back", (await real()) === "{}", await real());
  await page.evaluate(() => { S.settings.theme_edits = { "p:tp-mine": { colors: { text: "" }, css: "a{}" } }; glintPresetEdit(S.settings, { css: S.settings.theme_presets[0].css }); });
  check("... or the CSS is", (await real()) === "{}", await real());
  await page.context().close();

  const loose = await open({ theme: "nord", theme_colors: { accent: "#ff0000" }, custom_css: ".card { opacity: .9; }", theme_edits: { nord: {} } });
  check("a look from before presets is kept beside an empty entry", await loose.evaluate(() => S.settings.theme_presets.length === 1 && S.settings.custom_css.includes("opacity: .9") && !Object.keys(S.settings.theme_edits).length), JSON.stringify(await loose.evaluate(() => [S.settings.theme_presets, S.settings.custom_css, S.settings.theme_edits])));
  await loose.context().close();
  const old = await open({ ...picked(preset("old", DARK, { colors: { accent: "#ff0000" } })), theme_edits: { "p:tp-old": { colors: { accent: "" } } } });
  check("... and an entry that an update leaves without effect is dropped", await old.evaluate(() => !Object.keys(S.settings.theme_edits).length && !glintUnsavedEdits(S.settings)), JSON.stringify(await old.evaluate(() => S.settings.theme_edits)));
  await old.context().close();
}

const SHEETS = ["theme-css", "colors-css", "custom-css", "edits-css", "readable-css", "tile-css"];

/** Style tags that come later, from plugins and dialogs, do not get between or over the look's own. */
async function order() {
  const site = `http://127.0.0.1:${server.address().port}`;
  const css = `@import url("${site}/t/font.css");\n.statusbar { color: #101010 !important; }\n${DIRECT}`;
  const page = await open({ ...picked(preset("mine", css, { v: 2, colors: { panel: "#2a1840" }, tokens: { accent: "#ff00c8" } })) });
  await page.waitForTimeout(500);
  let loads = 0;
  page.on("request", (r) => { if (r.url().includes("/t/font.css")) loads++; });
  const wrong = () => page.evaluate((ids) => {
    const all = [...document.querySelectorAll("style, link[rel=stylesheet]")].map((el) => el.id || el.dataset.from || el.localName);
    return JSON.stringify(all.slice(-ids.length)) === JSON.stringify(ids) ? "" : all.slice(-ids.length - 2).join();
  }, SHEETS);
  const shown = () => page.evaluate(() => ["body", "#view .section", ".side", ".statusbar", ".btn.primary"].map((sel) => { const cs = getComputedStyle(document.querySelector(sel)); return [cs.color, cs.backgroundColor].join(); }).join("; "));
  const before = await shown(), bad = {}, after = [];
  if (await wrong()) bad.start = await wrong();
  for (const where of ["last", "between", "link"]) {
    await page.evaluate((where) => {
      const css = "body { color: #00ff00; } body, #view .section, .side, .btn.primary { background: #00ff00; } .statusbar { color: #00ff00 !important; }";
      const el = where === "link" ? Object.assign(document.createElement("link"), { rel: "stylesheet", href: `data:text/css,${encodeURIComponent(css)}` }) : Object.assign(document.createElement("style"), { textContent: css });
      el.dataset.from = where;
      if (where === "between") document.getElementById("custom-css").after(el);
      else document.head.append(el);
    }, where);
    await page.waitForTimeout(100);
    if (await wrong()) bad[where] = await wrong();
    after.push(await shown());
    await page.evaluate(() => applyGlintTheme(S.settings.theme, S.settings.custom_css));
    if (await wrong()) bad[`${where}, applied`] = await wrong();
  }
  await page.evaluate(() => plugLoad({ id: "late", css: ".x { color: red; }" }));
  if (await wrong()) bad.plugin = await wrong();
  await page.evaluate(() => { S.settings.theme_presets.push({ id: "tp-new", name: "New", v: 2, base: "glint", colors: {}, css: "body { background: linear-gradient(#123456, #654321); }", tokens: { bg: "#123456", text: "#ffffff" } }); render(); });
  await settle(page);
  if (await wrong()) bad.tile = await wrong();
  check("the look's style tags stay last and in order, whoever adds one", !Object.keys(bad).length, JSON.stringify(bad));
  check("... the app looks the same with them", after.every((x) => x === before), `${before}\n     ${after.join("\n     ")}`);
  check("... and the CSS does not load its @import again", loads === 0, String(loads));

  for (const [what, text] of [["with", css], ["without", "a {}"]]) {
    const kept = await page.evaluate(async (text) => {
      applyGlintTheme("glint", text);
      const el = document.head.appendChild(Object.assign(document.createElement("style"), { className: "scripted" }));
      el.sheet.insertRule(".scripted-rule { color: red; }");
      await new Promise((r) => setTimeout(r));
      return el.sheet.cssRules.length;
    }, text);
    check(`... rules that a script put in its style tag stay, ${what} an @import in the CSS`, kept === 1 && !(await wrong()), `${kept} ${await wrong()}`);
  }

  const lib = await page.context().newPage();
  await lib.goto(`${site}/libwin.html`);
  await lib.evaluate(() => document.head.append(document.createElement("style")));
  const ids = await lib.evaluate(() => [...document.querySelectorAll("style, link")].map((el) => el.id));
  check("the same in the library window", JSON.stringify(ids.slice(-6)) === JSON.stringify(SHEETS), ids.join());
  await page.context().close();
}

async function tiles() {
  const svg = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='20'%3E%3Crect width='20' height='20' fill='white'/%3E%3Crect x='20' width='20' height='20' fill='black'/%3E%3C/svg%3E")`;
  const list = [preset("light", LIGHT), preset("dark", DARK), preset("direct", DIRECT), preset("picture", `body { background: ${svg}; }`), preset("same", ":root { --bg: #777777; --text: #808080; }"), preset("stripes", "body { background: linear-gradient(90deg, #000 50%, #fff 50%); }")];
  const page = await open({ theme_presets: list });
  const low = [];
  for (const el of await page.locator(".themes .theme[data-tile]").all()) {
    const name = await el.locator(".tp-name").textContent();
    const ink = await el.evaluate((x) => { const c = getComputedStyle(x).color; x.querySelector(".tp-name").style.visibility = x.querySelector(".tp-mini").style.visibility = "hidden"; return c.match(/\d+/g).slice(0, 3).map(Number); });
    const png = (await el.screenshot({ animations: "disabled" })).toString("base64");
    const worst = await page.evaluate(async ([png, ink]) => {
      const img = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
      const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
      g.drawImage(img, 0, 0);
      const lum = (c) => c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
      const d = g.getImageData(8, 8, img.width - 16, img.height - 16).data;
      let min = 99;
      for (let i = 0; i < d.length; i += 4) { const a = lum(ink), b = lum([d[i], d[i + 1], d[i + 2]]); min = Math.min(min, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)); }
      return min;
    }, [png, ink]);
    if (worst < 4.45) low.push(`${name} ${worst.toFixed(2)}`);
  }
  check("every tile's name can be read on it (4.5:1, on the pixels)", !low.length, low.join("; "));
  const look = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".themes .tp-tile")].map((el) => [el.dataset.tp, [getComputedStyle(el).backgroundColor, getComputedStyle(el).backgroundImage.includes("gradient") || getComputedStyle(el).backgroundImage.includes("svg"), getComputedStyle(el.querySelector("i")).backgroundColor]])));
  check("tiles have their preset's background, picture and accent", look["tp-light"].join() === `${rgb("#e8eef5")},false,${rgb("#b8322c")}` && look["tp-dark"].join() === `${rgb("#101418")},false,${rgb("#ffb454")}` && look["tp-direct"][1] && look["tp-picture"][1], JSON.stringify(look));
  await page.click('.themes [data-tp="tp-light"]');
  await settle(page);
  check("the picked tile is outlined in the accent of the theme on screen", (await page.evaluate(() => getComputedStyle(document.querySelector(".themes .theme.active")).boxShadow)).includes(rgb("#b8322c")));

  const work = await page.evaluate(async () => {
    const n = { probes: 0, reads: 0, checks: 0 }, probe = glintProbe, read = glintReadLook, guard = glintReadable;
    glintReadable = (...a) => { n.checks++; return guard(...a); };
    glintProbe = (...a) => { n.probes++; return probe(...a); };
    glintReadLook = (...a) => { n.reads++; return read(...a); };
    for (let i = 0; i < 20; i++) render();
    const renders = { ...n };
    await new Promise((r) => setTimeout(r, 200));
    const settled = n.reads;
    cpOpen("accent", document.querySelector('[data-cp-var="accent"]'));
    cpSetHsv({ h: 5, s: 1, v: 1 });
    await new Promise((r) => requestAnimationFrame(r));
    const start = { ...n, at: performance.now() };
    for (let i = 0; i < 30; i++) { cpSetHsv({ h: i * 10, s: 1, v: 1 }); await new Promise((r) => requestAnimationFrame(r)); }
    const drag = { probes: n.probes - start.probes, reads: n.reads - start.reads, checks: n.checks - start.checks, ms: performance.now() - start.at };
    await new Promise((r) => setTimeout(r, 400));
    drag.rested = n.checks - start.checks;
    cpClose(false);
    return { renders, settled, drag };
  });
  check("20 renders work out no tile again and read the page once", work.renders.probes === 0 && work.settled === 1, JSON.stringify(work));
  // Four checks a second keep the text readable meanwhile.
  check("dragging a color reads nothing per frame", work.drag.reads + work.drag.probes === 0 && work.drag.checks > 0 && work.drag.checks <= work.drag.ms / 250 + 1, JSON.stringify(work.drag));
  check("... and what is written last is checked too", work.drag.rested > work.drag.checks, JSON.stringify(work.drag));
  await page.context().close();
}

async function languages() {
  for (const lang of ["ko", "el"]) {
    const page = await open(picked(preset("light", LIGHT)), lang);
    await pick(page, "accent", EDITS.accent);
    const text = await page.evaluate(() => [...document.querySelectorAll(".cp-acts .btn, .themes .tp-new span, [data-cp-sum]")].map((el) => el.textContent));
    check(`${lang}: the new labels are translated`, text.length === 8 && text.every((x) => /[가-힣Α-ω]/.test(x)), text.join(" | "));
    const cut = await page.evaluate(() => [...document.querySelectorAll(".themes .tp-new, .cp-acts .btn")].filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent.trim()));
    check(`${lang}: and fit their buttons`, !cut.length, cut.join(" | "));
    await pick(page, "text", "#dfe6ee");
    for (const width of [980, 820]) {
      await page.setViewportSize({ width, height: 900 });
      await settle(page);
      const out = await page.evaluate(() => {
        const box = document.querySelector(".cp-box").getBoundingClientRect(), hint = document.querySelector(".cp-head .txt").getBoundingClientRect(), bad = [];
        for (const el of document.querySelectorAll(".cp-acts .btn, .cp-swatch, .cp-hex, .cp-note:not([hidden])")) { const r = el.getBoundingClientRect(); if (r.right > box.right - 4 || r.right > innerWidth) bad.push(`${el.textContent || el.dataset.cpVar} ends at ${r.right} of ${box.right}`); }
        for (const row of document.querySelectorAll(".cp-rows .row")) { const [a, b] = [".txt", ".ctl"].map((x) => row.querySelector(x).getBoundingClientRect()); if (b.left < a.right - 1 && b.top < a.bottom - 1) bad.push(`${row.textContent} overlaps`); }
        if (hint.width < 180) bad.push(`hint ${hint.width}`);
        return bad;
      });
      check(`${lang}: nothing runs out of the box at ${width}`, !out.length, out.join("; "));
    }
    await page.context().close();
  }
}

const MINE = "tp-mine", TILE = `.themes [data-tp="${MINE}"]`;
/** Puts a preset on the page that is open, as if it was saved by the version before. */
async function wear(page, css, more = {}) {
  await page.evaluate(([p, id]) => {
    cpClose(false);
    Object.assign(S.settings, { theme_presets: [p], theme_preset: id, theme: p.base, custom_css: p.css, theme_colors: p.colors, theme_edits: {} });
    prMigrate();
    prApplied(true);
  }, [{ ...preset("mine", css, more), id: MINE }, MINE]);
  await settle(page);
}
const style = (page, sel, prop, pseudo) => page.evaluate(([sel, prop, pseudo]) => {
  const still = document.head.appendChild(document.createElement("style"));
  still.textContent = "* { transition: none !important; }";
  const out = [...document.querySelectorAll(sel)].map((el) => getComputedStyle(el, pseudo || null)[prop]);
  still.remove();
  return out;
}, [sel, prop, pseudo]);
const every = (list, value) => list.length > 0 && list.every((x) => x === value);
const token = (page, v) => page.evaluate((v) => S.settings.theme_presets[0].tokens[v], v);
/** Mean color of the bare window, or of one element of it without what is in it. */
async function mean(page, sel) {
  const hide = await page.addStyleTag({ content: sel ? `${sel} * { visibility: hidden !important; }` : "#app > * { visibility: hidden !important; } #app { border: 0 !important; }" });
  const png = (await (sel ? page.locator(sel) : page).screenshot({ animations: "disabled" })).toString("base64");
  await hide.evaluate((el) => el.remove());
  return page.evaluate(async (png) => {
    const img = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
    const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(4, 4, img.width - 8, img.height - 8).data, sum = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k];
    return sum.map((x) => Math.round(x / (d.length / 4)));
  }, png);
}
const far = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));

/** Edits that must reach every part, whatever way the CSS colours it. */
async function reach() {
  const page = await open();
  const names = "#view .section .row .name", buttons = "#view .section .css-actions .btn:not(.primary), .topbar .btn:not(.primary)";

  await wear(page, PARTS);
  check("a part with its own variables: the Text row shows the text of the settings", (await rows(page)).text === "#2b2118", (await rows(page)).text);
  await pick(page, "raised", "#ffd0a0");
  check("... Buttons and cards reaches the buttons in it", every(await style(page, buttons, "backgroundColor"), rgb("#ffd0a0")) && !(await notes(page)).raised && (await rows(page)).raised === "Custom · #ffd0a0", JSON.stringify([await style(page, buttons, "backgroundColor"), await notes(page)]));
  await pick(page, "text", "#004488");
  check("... Text reaches the names and titles in it", every(await style(page, `${names}, #view .section > h2`, "color"), rgb("#004488")) && !(await notes(page)).text, JSON.stringify([await style(page, `${names}, #view .section > h2`, "color"), await rows(page)]));
  await pick(page, "text", "#ffd23f");
  const read = await page.evaluate(() => [...document.querySelectorAll("#view .section > h2, #view .section .row .name")].map((el) => glintContrast(glintRgbToHex(glintCssColor(getComputedStyle(el).color)), "#f6efe2")));
  check("... and a pick that cannot be read there is adjusted, titles too", Math.min(...read) >= 4.4 && (await notes(page)).text === "Adjusted so text stays readable", `${Math.min(...read)} ${(await notes(page)).text}`);

  for (const [what, css] of [["hard-coded on names and headings", "body { background: #f3f3f3; color: #222; } .section { background: #fff; color: #222; } .row .name, .page-head h1, h2 { color: #0a3d8f; }"], ["set with *", "* { color: #cfe3d4; }"]]) {
    const hex = what.startsWith("set") ? "#ffd23f" : "#7a0000", first = what.startsWith("set") ? "#cfe3d4" : "#0a3d8f";
    await wear(page, css);
    const was = (await rows(page)).text;
    await pick(page, "text", hex);
    const now = await style(page, `${names}, #view .page-head h1, #view .section > h2, .side .nav-item:not(.active, .small, .ghost, .set-back)`, "color");
    check(`text ${what}: listed as it is, and an edit reaches it`, was === first && every(now, rgb(hex)) && !(await notes(page)).text, JSON.stringify([was, [...new Set(now)], await notes(page)]));
  }

  await wear(page, ".section { background: #fff3d0; } .section .row { background: #ffe9a8; } .field, .chip { background: #fff; } :root { --text: #332200; --muted: #665533; }");
  await pick(page, "panel", "#104a5a");
  const row = await style(page, "#view .section .cp-rows .row", "backgroundColor"), ink = await style(page, "#view .section .cp-rows .row .name", "color");
  check("Panels reaches setting rows with a color of their own, and their names can be read", every(row, rgb("#104a5a")) && (await page.evaluate((c) => glintContrast(glintRgbToHex(glintCssColor(c)), "#104a5a"), ink[0])) >= 4.5, JSON.stringify([row[0], ink[0]]));

  for (const [v, sel, css] of [["bg", "body", "body { background: radial-gradient(circle at top, var(--accent), transparent 40%), #0a0a12; }"], ["panel", "#view .section", ".section { background: linear-gradient(90deg, var(--accent) 0 3px, transparent 3px), #18181d; }"]]) {
    await wear(page, css);
    const image = (await style(page, sel, "backgroundImage"))[0];
    await pick(page, v, EDITS[v]);
    check(`a fixed color under a gradient made of variables can be changed (${v}), and the gradient stays`, every(await style(page, sel, "backgroundColor"), rgb(EDITS[v])) && every(await style(page, sel, "backgroundImage"), image) && !(await notes(page))[v] && (await rows(page))[v] === `Custom · From CSS · ${EDITS[v]}`, JSON.stringify([await style(page, sel, "backgroundColor"), await rows(page), await notes(page)]));
  }

  await wear(page, "body { background: linear-gradient(160deg, var(--panel), var(--bg)); } .btn.primary { background: linear-gradient(90deg, var(--accent), var(--accent-2)); } .section { background: linear-gradient(var(--panel), var(--raised)); }");
  await pick(page, "accent", "#22cc66");
  await pick(page, "bg", "#401050");
  await pick(page, "panel", "#304050");
  const got = [await rows(page), await notes(page)];
  check("gradients made of the variables follow an edit, and nothing says that it did not work", !Object.keys(got[1]).length && got[0].accent.endsWith(" · #22cc66") && got[0].bg.endsWith(" · #401050") && got[0].panel.endsWith(" · #304050") && (await style(page, "#view .btn.primary", "backgroundImage"))[0].includes(rgb("#22cc66")), JSON.stringify(got));

  await wear(page, "body { background: linear-gradient(var(--raised), var(--panel)); } .btn.primary { background: color-mix(in srgb, currentColor 8%, var(--raised)); }");
  await pick(page, "accent", "#22cc66");
  await pick(page, "bg", "#401050");
  const other = [await painted(page), await rows(page), await notes(page)];
  check("a part that the CSS paints with another variable takes the picked color", other[0].accent === rgb("#22cc66") && other[0].bg === `${rgb("#401050")} none none` && other[1].bg === "Custom · #401050" && !Object.keys(other[2]).length, JSON.stringify(other));

  await wear(page, ":root { --accent: #ff6ac1; } .nav-item.active { background: rgba(255, 106, 193, .16); color: #ff6ac1; box-shadow: inset 3px 0 0 var(--accent); } .btn.primary { background: transparent; color: var(--accent); }");
  await pick(page, "accent", EDITS.accent);
  const nav = await page.evaluate(() => glintCssColor(getComputedStyle(document.querySelector(".nav-item.active")).backgroundColor)), outline = (await style(page, "#view .btn.primary", "backgroundColor"))[0];
  check("an accent edit keeps a tint a tint and an outline an outline", Math.abs(nav.a - 0.16) < 0.01 && glintNear(nav, EDITS.accent) && (await style(page, ".nav-item.active", "color"))[0] === rgb(EDITS.accent) && outline === "rgba(0, 0, 0, 0)" && (await rows(page)).accent === `Custom · ${EDITS.accent}` && !(await notes(page)).accent, JSON.stringify([nav, await style(page, ".nav-item.active", "color"), outline, await rows(page), await notes(page)]));

  await wear(page, 'body::before { content: ""; position: fixed; inset: 0; z-index: -1; background: linear-gradient(#204060, #602040); } iframe { display: none !important; width: 0 !important; }');
  await pick(page, "bg", EDITS.bg);
  check("a CSS that hides every iframe does not stop an edit", (await style(page, "body", "backgroundImage", "::before"))[0] === "none" && !(await notes(page)).bg, JSON.stringify(await notes(page)));

  await wear(page, "* { transition: all .3s; } .section { background: #fdf6e3; } .btn { background: #eee8d5; }");
  await pick(page, "panel", EDITS.panel);
  check("nor does one that fades every change", every(await style(page, "#view .section", "backgroundColor"), rgb(EDITS.panel)), JSON.stringify(await style(page, "#view .section", "backgroundColor")));

  await wear(page, ":root { --bg: #f4f4f8; --panel: #fff; --raised: #fff; --text: #222; --muted: #555; --dim: #888; }");
  await pick(page, "muted", "#7a5a20");
  const lum = await page.evaluate(() => [".row .hint", ".cp-hex:not(.mine)"].map((sel) => glintContrast(glintRgbToHex(glintCssColor(getComputedStyle(document.querySelector("#view .cp-box " + sel)).color)), "#ffffff")));
  check("the faintest text stays fainter than the secondary text on a light CSS", lum[1] < lum[0] - 0.5, lum.join());
  await page.context().close();
}
const glintNear = (c, hex) => [1, 3, 5].every((i, k) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - c["rgb"[k]]) <= 2);

/** What the rows list, and the picker's way back. */
async function listed() {
  const page = await open();
  await wear(page, "", { base: "midnight", colors: { accent: "#ff7ab8" } });
  const reset = async () => { await page.click('[data-cp-var="accent"]'); await page.click('.cpk [data-cpk="reset"]'); await page.keyboard.press("Enter"); await settle(page); };
  await reset();
  check("Reset in the picker takes a color out that the preset has saved", (await rows(page)).accent === "#7c8cff" && (await painted(page)).accent === rgb("#7c8cff"), JSON.stringify(await rows(page)));
  await restart(page);
  check("... also after a restart", (await rows(page)).accent === "#7c8cff" && await page.locator("[data-cp-reset-all]").isEnabled());
  await page.click("[data-cp-over]");
  await answer(page, true);
  check("... and Save changes keeps the preset without it", await page.evaluate(() => !Object.keys(S.settings.theme_presets[0].colors).length && S.settings.theme_presets[0].tokens.accent === "#7c8cff" && !glintUnsavedEdits(S.settings)));

  await wear(page, LIGHT);
  await pick(page, "accent", "#8a1c5d");
  await page.click("[data-cp-over]");
  await answer(page, true);
  await page.fill("[data-cp-css]", DARK);
  await page.locator("[data-cp-css]").blur();
  await settle(page);
  check("a color saved in the preset that wins over new CSS says where it is from", (await notes(page)).accent === "Saved in this preset" && !(await notes(page)).bg && (await rows(page)).bg === "#101418", JSON.stringify(await notes(page)));
  await reset();
  check("... and goes back to the CSS with Reset", (await rows(page)).accent === "#ffb454" && !(await notes(page)).accent, (await rows(page)).accent);

  await wear(page, "body { background: linear-gradient(#a33, #33a) #123456; }");
  await page.click('[data-cp-var="bg"]');
  await page.keyboard.press("Enter");
  await settle(page);
  check("opening the picker and closing it changes nothing", await page.evaluate(() => !glintUnsavedEdits(S.settings)));
  await pick(page, "bg", "#123456");
  check("the color listed under a gradient can be picked", (await rows(page)).bg === "Custom · #123456" && (await style(page, "body", "backgroundImage"))[0] === "none", (await rows(page)).bg);

  for (const [name, css, hex] of [["none", ".section { border: none; }", "#19212f"], ["clear", ".section { border: 1px solid transparent; }", "#19212f"]]) {
    await wear(page, css);
    const first = (await rows(page)).line;
    await pick(page, "line", EDITS.line);
    check(`sections with a border of ${name}: Lines lists the dividers, and an edit works`, first === hex && (await rows(page)).line === `Custom · ${EDITS.line}` && !(await notes(page)).line && (await style(page, "#view .cp-rows .row", "borderBottomColor"))[0] === rgb(EDITS.line), JSON.stringify([first, await rows(page), await notes(page)]));
  }

  const OWN_COLORS = ".themes .theme[data-theme], .cp-swatch";
  await wear(page, "");
  const without = await style(page, OWN_COLORS, "backgroundImage");
  await wear(page, "button { background: linear-gradient(180deg, #3a3f55, #23273a); }");
  const plain = await style(page, OWN_COLORS, "backgroundImage");
  check("a CSS that styles every button leaves tiles and swatches their colors", plain.length > 15 && plain.join() === without.join() && (await style(page, '.cp-swatch[data-cp-var="text"]', "backgroundColor"))[0] === rgb("#e8edf6"), JSON.stringify(plain.slice(0, 3)));

  await page.click(".themes [data-tp-save]", { button: "right" });
  check("no menu on the Save as new preset tile", !(await visible(page, "#menu [data-m]")));
  await page.context().close();
}

const WALL = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='400' height='150' fill='%23ffd23f'/%3E%3Crect y='150' width='400' height='150' fill='%233fa0ff'/%3E%3C/svg%3E") center/cover`;
const over = (rest) => `content: ""; position: fixed; inset: 0; ${rest}`;

/** Tiles of themes with pictures: what lies over a picture is part of the look. */
async function pictures() {
  const page = await open();
  for (const [name, css, image = true] of [
    ["a gradient under a dark veil", "body { background: linear-gradient(#fff, #ffe0f0); } #app { background: rgba(0, 0, 0, .75); }"],
    ["a wallpaper under a dark layer", `body { background: ${WALL} fixed; } body::before { ${over("z-index: -1; background: linear-gradient(rgba(5, 8, 14, .78), rgba(5, 8, 14, .9));")} }`],
    ["a faint wallpaper", `body { background: #0b0d12; } body::before { ${over(`z-index: -1; background: ${WALL}; opacity: .12;`)} }`],
    ["a faint gradient", `body { background: #0b0d12; } body::before { ${over("z-index: -1; background: linear-gradient(#ff0000, #ffff00); opacity: .3;")} }`],
    ["scanlines over everything", `body { background: #14141c; } body::after { ${over("pointer-events: none; z-index: 9999; background: repeating-linear-gradient(#000 0 2px, #fff 2px 4px); opacity: .03;")} }`, false],
    ["scanlines over a wallpaper", `body { background: ${WALL}; } body::after { ${over("pointer-events: none; z-index: 9999; background: repeating-linear-gradient(#000 0 2px, #fff 2px 4px); opacity: .04;")} }`],
    ["a pattern of dots", "body { background-color: #fafafa; background-image: radial-gradient(#d33 5px, transparent 6px); background-size: 18px 18px; }"],
  ]) {
    await wear(page, css);
    const window = await mean(page), tile = await mean(page, TILE), swatch = await mean(page, '.cp-swatch[data-cp-var="bg"]');
    await page.evaluate(() => { document.querySelector(".cp-swatch[data-cp-var=bg]").scrollIntoView(); });
    const said = (await rows(page)).bg.startsWith("From CSS");
    // A bright picture is veiled on its tile, so that the name on it can be read.
    check(`${name}: tile and swatch look like the window`, far(window, tile) <= 50 && far(window, swatch) <= 26 && said === image, `window ${window}, tile ${tile}, swatch ${swatch}, ${(await rows(page)).bg}`);
    await pick(page, "bg", EDITS.bg);
    check(`${name}: and Background can be changed`, far(await mean(page), [0x5a, 0x3d, 0x7a]) <= 30 && !(await notes(page)).bg, `${await mean(page)} ${JSON.stringify(await notes(page))}`);
  }
  const lines = `body { background: #14141c; } body::after { ${over("pointer-events: none; z-index: 9999; background: repeating-linear-gradient(#000 0 2px, #fff 2px 4px); opacity: .2;")} }`;
  await wear(page, lines);
  await pick(page, "bg", EDITS.bg);
  check("a Background edit leaves what lies over the content alone", (await style(page, "body", "backgroundImage", "::after"))[0].includes("gradient") && !(await notes(page)).bg);
  await wear(page, "body { background: linear-gradient(#fff, #ffe0f0); } #app { background: rgba(0, 0, 0, .75); }");
  check("... and the color listed is the one under the picture", (await rows(page)).bg.endsWith("#070a10"), (await rows(page)).bg);
  await wear(page, "body { background: #fafafa radial-gradient(#d33 2px, transparent 3px) 0 0 / 18px 18px; }");
  check("a pattern keeps its size on the tile and the swatch", every(await style(page, `${TILE}, .cp-swatch[data-cp-var="bg"]`, "backgroundSize"), "18px 18px"), JSON.stringify(await style(page, `${TILE}, .cp-swatch[data-cp-var="bg"]`, "backgroundSize")));

  for (const [name, css, hex] of [
    ["with a gradient", ":root { --accent: #ff8800; } .btn.primary { background: linear-gradient(90deg, #ff8800, #ffcc00); }", "#ff8800"],
    ["with a gradient and the variable left alone", ".btn.primary { background: linear-gradient(90deg, #ff8800, #ffcc00); }", "#ff8800"],
    ["with a gradient and a flat sidebar item", ":root { --accent: #ff8800; } .btn.primary { background: linear-gradient(90deg, #111111, #222222); } .nav-item.active { background: #ff2200; }", "#ff2200"],
    ["with a gradient of the variables", ":root { --accent: #ff6ac1; } .btn.primary { background: linear-gradient(135deg, var(--accent-2), var(--accent)); }", "#ff6ac1"],
    ["as an outline", ":root { --accent: #39ff14; } .btn.primary { background: transparent; color: var(--accent); }", "#39ff14"],
    ["with a tint", ":root { --accent: #ff6ac1; } .btn.primary { background: rgba(255, 106, 193, .16); }", "#ff6ac1"],
  ]) {
    await wear(page, css);
    check(`a main button ${name}: the row, the preset and its dot have the accent`, (await rows(page)).accent.endsWith(hex) && (await token(page, "accent")) === hex && (await style(page, `${TILE} i`, "backgroundColor"))[0] === rgb(hex), JSON.stringify([(await rows(page)).accent, await token(page, "accent"), await style(page, `${TILE} i`, "backgroundColor")]));
  }

  const scheme = ":root { --bg: #14141c; --accent: #ff4fd8; } @media (prefers-color-scheme: light) { :root { --bg: #f5f5fa; --accent: #5b35d5; --panel: #fff; --text: #222; } }";
  await page.emulateMedia({ colorScheme: "dark" });
  await wear(page, scheme);
  const dark = [(await rows(page)).bg, (await style(page, TILE, "backgroundColor"))[0]];
  await page.emulateMedia({ colorScheme: "light" });
  await settle(page);
  const light = [(await rows(page)).bg, (await style(page, TILE, "backgroundColor"))[0], (await style(page, `${TILE} i`, "backgroundColor"))[0]];
  check("a CSS with a light and a dark variant: list and tile follow Windows", dark.join() === `#14141c,${rgb("#14141c")}` && light.join() === `#f5f5fa,${rgb("#f5f5fa")},${rgb("#5b35d5")}`, JSON.stringify([dark, light]));
  await restart(page);
  check("... also after a restart", (await style(page, TILE, "backgroundColor"))[0] === rgb("#f5f5fa"));
  await page.context().close();
}

/** @import: old presets keep it, and what arrives late is read when it is there. */
async function imports() {
  const site = `http://127.0.0.1:${server.address().port}`;
  // The import wins over the preset's accent, as it did before the update. Its address has a ";" and a ")" in it.
  const css = `/* mine; */ @charset "utf-8";\n@import url("${site}/t/font.css?family=Inter:wght@400;700&a=)");\n.card h3 { font-style: italic; }`;
  let page = await open(picked(preset("mine", css, { colors: { accent: "#ff0000", raised: "#402010" } })));
  const look = async () => [(await style(page, "#view .page-head h1", "letterSpacing"))[0], ...Object.values(await painted(page)).slice(0, 4)];
  const want = ["9px", rgb("#ff00c8"), "rgb(7, 10, 16) none none", rgb("#0a0e16"), rgb("#402010")];
  await page.waitForTimeout(400);
  check("an old preset with colors and an @import looks the same", JSON.stringify(await look()) === JSON.stringify(want), JSON.stringify([await look(), await page.evaluate(() => S.settings.custom_css.slice(0, 160))]));
  await restart(page);
  await page.waitForTimeout(400);
  check("... also after a restart", JSON.stringify(await look()) === JSON.stringify(want), JSON.stringify(await look()));
  await page.context().close();

  page = await open(picked(preset("mine", `@import url("${site}/t/late.css");`)));
  await page.waitForTimeout(1500);
  const list = await rows(page);
  check("what a slow @import brings is in the list, the preset and its tile", list.bg === "#301040" && list.panel === "#503060" && (await token(page, "bg")) === "#301040" && (await style(page, TILE, "backgroundColor"))[0] === rgb("#301040") && (await style(page, `${TILE} i`, "backgroundColor"))[0] === rgb("#ff4fd8"), JSON.stringify([list, await token(page, "bg"), await style(page, TILE, "backgroundColor")]));
  await pick(page, "panel", EDITS.panel);
  await page.waitForTimeout(300);
  check("... an edit wins over it and does not load it again", every(await style(page, "#view .section", "backgroundColor"), rgb(EDITS.panel)) && (await rows(page)).bg === "#301040" && !(await notes(page)).panel, JSON.stringify([await style(page, "#view .section", "backgroundColor"), await rows(page), await notes(page)]));
  await page.context().close();
}

/** Texts on the page that can hardly be read, by the colors the browser has for them. */
const unread = (page) => page.evaluate(() => {
  const still = document.head.appendChild(document.createElement("style")), low = new Set();
  still.textContent = "* { transition: none !important; }";
  for (const el of document.querySelectorAll("#app *, .viewer *, #menu *")) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || (el.matches("input:not([type=checkbox], [type=range], [type=color]), textarea, select") && !el.disabled);
    const box = el.getBoundingClientRect();
    if (!own || box.width < 2 || box.height < 2 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest(":disabled, .themes, .thumb, .seg .on, option, .pl-opt")) continue;
    let opacity = 1;
    for (let n = el; n; n = n.parentElement) opacity *= +getComputedStyle(n).opacity;
    const bg = glintBackdrop(el), c = glintContrast(glintOver(glintCssColor(getComputedStyle(el).color), bg), bg);
    if (opacity > 0.9 && c < 2.6) low.add(`${el.tagName.toLowerCase()}.${el.className} in ${el.parentElement.className} ${c.toFixed(2)}`);
  }
  still.remove();
  return [...low];
});

/** A picked color stays, whatever it does to the text on it: that text is what changes. */
async function light() {
  const page = await open();
  const views = { look: () => { S.page = "settings"; S.setCat = "look"; render(); }, library: () => { S.page = "library"; render(); }, sound: () => { S.page = "settings"; S.setCat = "audio"; render(); }, viewer: () => { S.page = "library"; render(); openClip(S.clips.find((c) => c.kind === "clip").id); } };
  for (const [v, hex, sel] of [["raised", "#ffffff", ".section .css-actions .btn:not(.primary)"], ["panel", "#ffffff", "#view .section"], ["raised", "#d8dde6", ".section .css-actions .btn:not(.primary)"]]) {
    await page.evaluate(() => glintPresetReset(S.settings));
    await restart(page);
    await pick(page, v, hex);
    check(`${v} ${hex} on Glint stays as it was picked`, (await rows(page))[v] === `Custom · ${hex}` && !(await notes(page))[v] && every([(await style(page, sel, "backgroundColor"))[0]], rgb(hex)), JSON.stringify([await rows(page), await notes(page)]));
    for (const how of ["", " after a restart"]) {
      if (how) await restart(page);
      const bad = [];
      for (const [name, go] of Object.entries(how ? { library: views.library, look: views.look, viewer: views.viewer } : views)) {
        await page.evaluate(go);
        await settle(page);
        const low = await unread(page);
        if (low.length) bad.push(`${name}: ${low.join(", ")}`);
      }
      check(`${v} ${hex}: every text can be read${how}`, !bad.length, bad.join("; "));
    }
  }
  await page.context().close();
}

const contrastOf = (page, sel) => page.evaluate((sel) => {
  const still = document.head.appendChild(document.createElement("style"));
  still.textContent = "* { transition: none !important; }";
  const el = [...document.querySelectorAll(sel)].find((x) => x.checkVisibility()), bg = glintBackdrop(el), ink = getComputedStyle(el).color;
  still.remove();
  return +glintContrast(glintOver(glintCssColor(ink), bg), bg).toFixed(2);
}, sel);
const show = (page, name) => page.evaluate((name) => { S.page = name; S.setCat = "look"; render(); }, name);

/** Colors that a CSS writes on headings, borders and under the pointer, after an edit of what is under or beside them. */
async function written() {
  const page = await open();
  const heads = {};
  await wear(page, SAMPLES.paper);
  await pick(page, "bg", "#2b3a55");
  heads.page = await contrastOf(page, ".page-head h1");
  await wear(page, SAMPLES.paper);
  await pick(page, "panel", "#3a4d6e");
  await page.evaluate(() => goPage("settings", "interface"));
  heads.section = await contrastOf(page, "#view .section > h2");
  await show(page, "settings");
  await wear(page, SAMPLES.paper);
  await pick(page, "raised", "#2b3a55");
  await show(page, "library");
  heads.card = await contrastOf(page, ".card h3");
  check("headings that the CSS colors can be read after an edit of what is under them", Math.min(...Object.values(heads)) >= 3, JSON.stringify(heads));
  await show(page, "settings");
  await wear(page, `${SAMPLES.paper} .page-head h1 { background: linear-gradient(90deg, #5ee6a8, #8b7bff); -webkit-background-clip: text; background-clip: text; color: transparent; }`);
  await pick(page, "bg", "#2b3a55");
  check("... and one that shows a gradient still does", (await style(page, ".page-head h1", "color"))[0] === "rgba(0, 0, 0, 0)", (await style(page, ".page-head h1", "color"))[0]);

  const hovered = {};
  for (const [look, v, hex, sel] of [["paper", "panel", "#3a4d6e", "#nav-set .nav-item:not(.active)"], ["paper", "accent", "#e0762a", ".css-actions .btn.primary"], ["paper", "raised", "#1d3b5a", ".css-actions .btn:not(.primary)"], ["synth", "raised", "#f4f4f4", ".css-actions .btn:not(.primary)"], ["terminal", "raised", "#1d3b5a", ".css-actions .btn:not(.primary)"]]) {
    await wear(page, SAMPLES[look]);
    await pick(page, v, hex);
    await page.hover(sel);
    hovered[`${look} ${v} ${hex}`] = await contrastOf(page, `${sel}:hover`);
  }
  await page.mouse.move(2, 2);
  check("what the CSS writes for the pointer follows an edit, and the text on it can be read", Math.min(...Object.values(hovered)) >= 4.5, JSON.stringify(hovered));

  await wear(page, SAMPLES.nordic);
  await pick(page, "panel", "#f6fbef");
  await pick(page, "text", "#1d3010");
  await restart(page);
  await show(page, "library");
  await page.evaluate(() => { if (!document.querySelector(".nav-item.ghost")?.checkVisibility()) document.querySelector(".nav-chev").dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await settle(page);
  const ghost = [await contrastOf(page, '.nav-item.ghost[data-act="folder-new"]'), (await style(page, ".side .nav-item:not(.active, .ghost)", "color"))[0]];
  check("New folder in a dark sidebar made light can be read after a restart, and the others keep the picked text", ghost[0] >= 4.5 && ghost[1] === rgb("#1d3010"), JSON.stringify(ghost));

  await show(page, "settings");
  await wear(page, SAMPLES.nordic);
  await pick(page, "accent", "#7a2cd6");
  const accent = (await style(page, ".css-actions .btn.primary", "borderTopColor"))[0];
  await wear(page, SAMPLES.paper);
  await pick(page, "line", "#ff00ff");
  const line = (await style(page, ".css-actions .btn:not(.primary)", "borderTopColor"))[0], said = [(await rows(page)).line, await notes(page)];
  await show(page, "library");
  const card = (await style(page, ".card", "borderTopColor"))[0];
  check("borders of cards and buttons that the CSS colors follow Lines and Accent", accent === rgb("#7a2cd6") && card === rgb("#ff00ff") && glintNear(await page.evaluate((c) => glintCssColor(c), line), await page.evaluate(() => glintDeriveColors(glintThemePalette("glint"), { line: "#ff00ff" })["line-2"])) && said[0] === "Custom · #ff00ff" && !said[1].line, JSON.stringify([accent, line, card, said]));
  await page.context().close();
}

/** A light pick on a dark theme shows on its places, and what else uses that variable keeps a color its text fits on. */
async function places() {
  const page = await open();
  const boxes = {};
  for (const [name, css] of [["no CSS", ""], ["variables", DARK], ["gradients", `${DARK} .section { background: linear-gradient(var(--panel), var(--panel)); }`], ["see-through", `${DARK} .section { background: color-mix(in srgb, var(--panel) 80%, transparent); }`]]) {
    await wear(page, css);
    await pick(page, "panel", "#ffffff");
    await page.click(".cp-acts [data-tp-save]");
    boxes[name] = [(await rows(page)).panel, (await notes(page)).panel || "", await contrastOf(page, "#confirm p"), await contrastOf(page, "#confirm .ask-input"), await contrastOf(page, "#view .section .row .name")];
    await answer(page, false);
  }
  check("white Panels on a dark theme: listed and shown as picked, and a question can be read", Object.entries(boxes).every(([k, [row, note, ...c]]) => (k === "see-through" || row.endsWith("#ffffff")) && !note && Math.min(...c) >= 4.5), JSON.stringify(boxes));

  const kept = {}, blue = "#1a3a8a", brown = "#6a3a00";
  for (const [what, picks] of [["text", { panel: "#ffffff", text: blue }], ["secondary", { panel: "#ffffff", muted: brown }], ["accent", { panel: "#ffffff", text: blue, accent: blue }]]) {
    await wear(page, "");
    for (const [v, hex] of Object.entries(picks)) await pick(page, v, hex);
    const color = async (sel, prop = "color") => (await style(page, sel, prop))[0];
    kept[what] = [await notes(page), what === "text" ? await color("#view .section .row .name") === rgb(blue) : what === "secondary" ? await color("#view .section .row .hint") === rgb(brown)
      : (await color(".css-actions .btn.primary", "backgroundColor")) === rgb(blue) && (await color(".nav-item.active", "backgroundColor")) === rgb(blue)];
  }
  check("a picked text color or accent that can be read on white Panels is the one shown, without a note", Object.values(kept).every(([note, right]) => right && !Object.values(note).some(Boolean)), JSON.stringify(kept));

  await wear(page, "");
  await pick(page, "bg", "#ffffff");
  await show(page, "library");
  await page.evaluate(() => document.querySelector(".card").classList.add("sel"));
  const title = await contrastOf(page, ".card.sel h3");
  check("text in the accent color can be read on a white Background", title >= 3, String(title));
  await show(page, "settings");
  await page.context().close();
}

/** Reset in the picker: the page before Enter is the page after it, with the color taken out. */
async function resets() {
  const page = await open(), wrong = [], looks = {
    "a built-in theme": [["bg", "text"], "", { base: "midnight" }],
    "a preset with colors": [["accent", "panel"], "", { base: "midnight", colors: { accent: "#ff7ab8", panel: "#f4f0e0", bg: "#203050" } }],
    "a gradient behind the page": [["bg"], DIRECT],
    "a gradient on the panels": [["panel"], `${DARK} body { background: linear-gradient(#a33, #33a) #123456; } .section { background: linear-gradient(#402030, #203040); }`],
    "a picture": [["bg"], `body { background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E") #18202c; }`, { colors: { bg: "#ffffff" } }],
    "see-through panels": [["panel"], GLASS],
  };
  // The check of the text is due up to 250 ms after a preview. Here it runs at once.
  const shown = async () => { await page.waitForFunction(() => !CP.raf); await page.evaluate(() => { if (glintGuardTimer) glintGuard(glintDraggedColors); }); return JSON.stringify([await painted(page), await page.evaluate(() => ["colors-css", "edits-css", "readable-css"].map((id) => document.getElementById(id)?.textContent || ""))]); };
  const openAt = (v) => page.click(`[data-cp-var="${v}"]`), reset = () => page.click('.cpk [data-cpk="reset"]'), key = (k) => page.keyboard.press(k);
  for (const [name, [vars, css, more]] of Object.entries(looks)) {
    await wear(page, css, more);
    const saved = await page.evaluate(() => S.settings.theme_colors);
    for (const v of vars) {
      const say = (what) => wrong.push(`${name}, ${v}: ${what}`);
      await openAt(v);
      const start = await shown();
      await reset();
      const clean = await shown();
      if (!saved[v] && clean !== start) say("Reset changed a color that was not picked");
      if (saved[v] && clean === start) say("Reset did not take the saved color out");
      await page.fill(".cpk-hex", EDITS[v]);
      const other = await shown();
      if (other === clean) say("another color after Reset does not show");
      await reset();
      if (await shown() !== clean) say("Reset after another color is not the first Reset");
      await key("Escape");
      if (await shown() !== start) say("Escape after Reset does not go back");

      await openAt(v);
      await reset();
      await page.fill(".cpk-hex", EDITS[v]);
      await key("Enter");
      if (await shown() !== other) say("Enter keeps something else than the color picked after Reset");
      await openAt(v);
      await reset();
      const before = await shown();
      await key("Enter");
      if (before !== clean || await shown() !== clean) say("Enter after Reset changes the page");
      if (await page.evaluate((v) => v in S.settings.theme_colors, v)) say("Enter after Reset keeps a color");

      await openAt(v);
      await page.fill(".cpk-hex", await page.inputValue(".cpk-hex"));
      const typed = await shown();
      await key("Enter");
      if (await shown() !== typed) say("Enter after typing the listed color changes the page");
    }
  }
  check("Reset in the picker shows the theme's own look at once, as Enter leaves it", !wrong.length, wrong.slice(0, 8).join("; "));
  await page.context().close();
}

const TEXT_VIEWS = {
  library: () => { S.page = "library"; render(); },
  "clip menu": () => { const thumb = document.querySelector(".card .thumb"), { x, y } = thumb.getBoundingClientRect(); thumb.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: x + 9, clientY: y + 9 })); },
  "two clips selected": () => { document.querySelector("#menu").hidden = true; S.sel = new Set(S.clips.slice(0, 2).map((c) => c.id)); render(); },
  ...Object.fromEntries(["editor", "compress", "rules", "blur", "plugins", "recording", "keybinds"].map((name) => [name, `S.sel = new Set(); S.page = "${name}"; render();`])),
  ...Object.fromEntries(["general", "interface", "audio", "sounds", "storage", "program", "components", "look"].map((name) => [`settings, ${name}`, `S.page = "settings"; S.setCat = "${name}"; render();`])),
  question: () => { ask("Replace the preset?", "Replace"); },
  "what's new": () => { document.querySelector('#confirm [data-c="no"]').click(); wnOpen(); },
  viewer: () => { wnClose(); openClip(S.clips[0].id); },
};

const THEME_TEXT = "#dfe6c8";
/**
 * The elements in view whose color a Text edit changes: [element, before, after, was it the theme's text].
 * The edit is on afterwards if it was off, and the other way round.
 */
const textEdit = (page, hex) => page.evaluate(([hex, themeText]) => {
  const still = document.head.appendChild(document.createElement("style"));
  still.textContent = "*, ::before, ::after { transition: none !important; }";
  const known = new Map(), hexOf = (css) => known.get(css) || known.set(css, glintRgbToHex(glintCssColor(css))).get(css);
  const seen = [document.body, ...document.body.querySelectorAll("*")].filter((el) => el.checkVisibility({ visibilityProperty: true }));
  const read = () => seen.map((el) => {
    const cs = getComputedStyle(el);
    return { color: cs.color, vars: ["--text", "--muted", "--dim"].map((v) => cs.getPropertyValue(v)) };
  });
  const isOn = !!S.settings.theme_colors.text, one = read();
  glintPresetEdit(S.settings, { colors: isOn ? {} : { text: hex } });
  window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  const other = read(), [plain, edited] = isOn ? [other, one] : [one, other];
  still.remove();
  return seen.flatMap((el, i) => {
    const was = plain[i], is = edited[i];
    if (!el.isConnected || was.color === is.color) return [];
    const [text, ...soft] = was.vars.map(hexOf), [, ...softNow] = is.vars.map(hexOf);
    const follows = soft.some((c, k) => c === hexOf(was.color) && softNow[k] === hexOf(is.color));
    return [[`${el.tagName.toLowerCase()}.${el.getAttribute("class") || ""}`, was.color, is.color, [themeText, text].includes(hexOf(was.color)) || follows]];
  });
}, [hex, THEME_TEXT]);

/** A Text edit changes what was in the theme's text color, and leaves every color that something has of its own. */
async function onlyText() {
  const own = "#nav .nav-fold { color: #66ddff; } .card:nth-child(2) h3 { color: #ffcc66; } .row:nth-of-type(2) .name { color: #ff66aa; }", weak = ":where(kbd, .badge, .btn i) { color: #77ee99; }";
  const looks = {
    "no CSS": "",
    "body { color }": `body { color: ${THEME_TEXT}; }`,
    "body { color } and parts with their own": `body { color: ${THEME_TEXT}; } ${own} ${weak}`,
    "* { color } and parts with their own": `* { color: ${THEME_TEXT}; } ${own}`,
  };
  const page = await open();
  // What the theme mixes from its text color changes without a CSS too.
  const mixed = new Set(), wrong = {}, reached = {};
  for (const [what, css] of Object.entries(looks)) {
    await wear(page, css);
    const bad = new Set();
    reached[what] = 0;
    for (const [view, go] of Object.entries(TEXT_VIEWS)) {
      await page.evaluate(go);
      await page.waitForTimeout(60);
      for (const [el, was, is, themeText] of await textEdit(page, "#ffd9a0")) {
        if (is === rgb("#ffd9a0")) reached[what]++;
        if (!css) mixed.add(`${el} ${was}`);
        else if (!themeText && !mixed.has(`${el} ${was}`)) bad.add(`${el} ${was} became ${is} (${view})`);
      }
    }
    await page.evaluate(() => closeClip());
    if (css) wrong[what] = [...bad];
  }
  for (const [what, bad] of Object.entries(wrong)) check(`${what}: a Text edit leaves every color that is not the theme's text`, !bad.length, bad.slice(0, 8).join("; "));
  check("... and reaches the texts that are", Object.values(reached).every((n) => n > 1000), JSON.stringify(reached));
  await page.context().close();
}

/** What the first card or section is in for the moment says nothing about the others. */
async function states() {
  const page = await open();
  const titles = {};
  for (const [name, css] of [["written", SAMPLES.paper], ["written on the card", `${DARK} .card { background: var(--raised); } .card h3 { color: #e6edf3; }`]]) {
    await wear(page, css);
    await pick(page, "raised", css === SAMPLES.paper ? "#2b3a55" : "#ffffff");
    for (const [state, ids] of [["none", 0], ["the first", 1], ["all", 99]]) {
      await page.evaluate((n) => { S.page = "library"; S.sel = new Set(S.clips.slice(0, n).map((c) => c.id)); render(); glintGuard(S.settings.theme_colors); }, ids);
      await page.evaluate(() => { S.sel = new Set([S.clips.at(-1).id]); render(); });
      titles[`${name}, ${state} selected`] = await contrastOf(page, ".card:not(.sel) h3");
    }
    await page.evaluate(() => { S.sel = new Set(); });
    await show(page, "settings");
  }
  check("card titles can be read after an edit, whichever cards are selected when they are checked", Math.min(...Object.values(titles)) >= 3, JSON.stringify(titles));

  const HOVERS = `${DARK} .section { background: #161b21; } .section:hover { background: #f4f4f4; --text: #14171c; --muted: #39424d; } .card { background: #161b21; } .card:hover { background: #f4f4f4; } .card h3 { color: #c8d2dc; } .side:hover { background: #f4f4f4; }`;
  const parts = [".section .row .name", ".section .row .hint", ".section > h2", ".section .btn:not(.primary)", ".side .nav-item:not(.active)", ".card h3"];
  const measured = async (over) => {
    const out = [];
    for (const [name, at] of [["library", ".card"], ["settings", "#view .section"], ["settings", ".side"]]) {
      await show(page, name);
      if (over) await page.hover(at, { position: { x: 5, y: 5 } }); else await page.mouse.move(2, 2);
      const seen = await page.evaluate(([over, at]) => { glintGuard(S.settings.theme_colors); return !over || document.querySelector(at).matches(":hover"); }, [over, at]);
      await page.mouse.move(2, 2);
      out.push(seen, ...await page.evaluate((sels) => sels.flatMap((sel) => { const el = document.querySelector(sel); return el ? [`${sel} ${getComputedStyle(el).color}`] : []; }), parts));
    }
    return out;
  };
  await wear(page, HOVERS);
  await pick(page, "line", "#5a6a7a");
  await page.addStyleTag({ content: "* { transition: none !important; }" });
  const [away, under] = [await measured(false), await measured(true)];
  check("text colors are the same whatever the pointer was on when they were checked", JSON.stringify(away) === JSON.stringify(under) && !away.includes(false), JSON.stringify([away, under]));
  await page.context().close();
}

/** If something fails while the colors are read or corrected, the page is left as it was, and what can be read still is. */
async function broken() {
  const page = await open();
  const said = [];
  page.on("console", (m) => { if (m.type() === "error") said.push(m.text()); });
  await wear(page, SAMPLES.paper);
  await pick(page, "raised", "#2b3a55");
  /** Lets `fn` fail in its nth call, or from then on, while the look is put on and its text is corrected. */
  const run = (name, fn, nth, forever) => page.evaluate(async ([name, fn, nth, forever]) => {
    S.page = "library";
    S.sel = new Set();
    render();
    await new Promise((r) => setTimeout(r, 30));
    const page = () => JSON.stringify([document.querySelectorAll("*").length, document.head.children.length, [...document.styleSheets].map((x) => x.disabled), document.querySelectorAll("[data-rd-stand-in], iframe[sandbox]").length]);
    glintGuard(S.settings.theme_colors);
    const before = page(), real = window[fn];
    let calls = 0, thrown = "";
    window[fn] = (...a) => { if (++calls === nth || (forever && calls > nth)) throw new Error(`${name} on purpose`); return real(...a); };
    try { glintGuard(S.settings.theme_colors); } catch (e) { thrown = e.message; } finally { window[fn] = real; }
    const after = page();
    await new Promise((r) => setTimeout(r));
    return { failed: calls >= nth, left: after === before ? "" : `${before} -> ${after}`, thrown };
  }, [name, fn, nth, forever]);
  const wrong = [], shown = {};
  // Without a picked background the sheets with the picks are switched off for a while.
  for (const [look, fn, calls] of [["raised", "glintBackdrop", [1, 5, 60]], ["raised", "getComputedStyle", [1, 5, 9]], ["raised", "rdFix", [6]],
    ["both", "rdOwn", [1]], ["both", "rdSurfaceVars", [1, 4, 12]], ["both", "rdFixParts", [1]], ["both", "glintBackdrop", [1, 5, 20]], ["both", "glintCssColor", [1, 3, 30, 200]]]) {
    if (look === "both" && !(await page.evaluate(() => S.settings.theme_colors.bg))) { await show(page, "settings"); await pick(page, "bg", "#2b3a55"); }
    for (const nth of calls) for (const forever of [false, true]) {
      const name = `${look}, ${fn} ${nth}${forever ? "+" : ""}`;
      said.length = 0;
      const got = await run(name, fn, nth, forever);
      if (!got.failed || got.left || got.thrown || said.length !== 1) wrong.push(`${name}: ${JSON.stringify(got)}, logged ${said.length}`);
      if (!forever) shown[name] = Math.min(await contrastOf(page, ".card h3"), await contrastOf(page, ".page-head h1"), await contrastOf(page, ".statusbar"));
    }
  }
  check("a failure while text is checked leaves nothing behind and is logged once", !wrong.length, `${wrong.length}: ${wrong.slice(0, 4).join("; ")}`);
  check("... and after one that does not repeat, every text can be read", Math.min(...Object.values(shown)) >= 3, JSON.stringify(shown));

  const frames = await page.evaluate(() => {
    const out = [], color = glintCssColor, count = () => document.querySelectorAll("*").length, before = count();
    GLINT_TOKENS.map = () => { throw new Error("on purpose"); };
    try { glintProbe(() => 0); out.push("no error"); } catch {} finally { delete GLINT_TOKENS.map; }
    window.glintCssColor = () => { throw new Error("on purpose"); };
    try { tlVar(document.body, "bg"); out.push("no error"); } catch {} finally { window.glintCssColor = color; }
    return [...out, count() - before];
  });
  check("a failure in the hidden page takes it out again", frames.join() === "0", frames.join());

  await show(page, "settings");
  const guard = await page.evaluate(() => {
    const real = glintReadLook;
    window.glintReadLook = () => { throw new Error("on purpose"); };
    const look = CP.look;
    CP.look = Object.fromEntries(Object.entries(look).map(([v, x]) => [v, { ...x, hex: "#010203" }]));
    try { cpNote("bg", glintUnsavedEdits(S.settings) || {}); return "no error"; } catch { return document.getElementById("readable-css").sheet.disabled; } finally { window.glintReadLook = real; CP.look = look; }
  });
  check("... and one while a row's note is worked out leaves the corrections on", guard === false, String(guard));
  await page.context().close();
}

/** The library window reads the look the main window stored, while the main window is writing it. */
async function windows() {
  const page = await open({ theme: "nord", theme_edits: { nord: { colors: { accent: "#ff0000" } } } });
  await page.waitForTimeout(200);
  const lib = await page.context().newPage();
  await lib.goto(`http://127.0.0.1:${server.address().port}/libwin.html`);
  await lib.waitForTimeout(300);
  await page.fill("[data-cp-css]", DIRECT);
  await page.locator("[data-cp-css]").blur();
  await page.waitForTimeout(700);
  const read = () => [getComputedStyle(document.body).backgroundColor, document.getElementById("custom-css").textContent.length, localStorage.getItem("glint.css").length].join();
  const [a, b] = [await page.evaluate(read), await lib.evaluate(read)];
  check("the library window follows a CSS edit, and the stored CSS stays", a === b && b === `rgb(223, 232, 241),${DIRECT.length},${DIRECT.length}`, `${a} | ${b}`);
  await page.context().close();
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await chromium.launch();
  // The long ones first: the short ones fill the gaps at the end.
  const parts = { idle, cssThemes, builtins, onlyText, reach, pictures, light, written, resets, broken, listed, places, tiles, saving, imports, special, languages, migration, order, states, windows };
  const wanted = process.env.ONLY ? process.env.ONLY.split(",") : Object.keys(parts);
  await Promise.all([1, 2, 3, 4, 5, 6, 7].map(async () => { for (let k; (k = wanted.shift());) await parts[k]().catch((e) => check(`${k} ran to its end`, false, e.message.split("\n").slice(0, 3).join(" "))); }));
  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})();
