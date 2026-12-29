const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");
const SAMPLES = require("./theme-samples.js");

const record = process.argv[2] === "--record";
const ui = path.resolve(process.argv[record ? 3 : 2] || path.join(__dirname, "..", "ui"));
const saved = path.join(__dirname, "theme-2.7.1.json");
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

const GLINT_271 = ["glint", "midnight", "abyss", "crimson", "ember", "gold", "emerald", "lagoon", "amethyst", "rose", "nord", "mono", "claude"];
const SKY = `:root { --bg: #dbe9f6; --panel: rgba(255, 255, 255, .55); --raised: rgba(255, 255, 255, .8); --raised-2: #ffffff; --text: #1c2a3a; --muted: #44556a; --accent: #2b62b8; }
body { background: radial-gradient(60% 50% at 20% 10%, #ffffff, transparent), radial-gradient(50% 60% at 85% 80%, #ffd9c2, transparent), linear-gradient(#a9cdf0, #e6f0fa); }`;
const worn = (preset, more = {}) => ({ theme_presets: [{ id: "tp-a", name: "Mine", v: 2, tokens: { bg: "#101010" }, base: "glint", colors: {}, css: "", ...preset }], theme_preset: "tp-a", theme: preset.base || "glint", theme_colors: preset.colors || {}, custom_css: preset.css || "", ...more });
const STATES = {
  ...Object.fromEntries(GLINT_271.map((id) => [id, { theme: id }])),
  "accent on Midnight": { theme: "midnight", theme_colors: { accent: "#3bd16f" }, theme_edits: { midnight: { colors: { accent: "#3bd16f" } } } },
  "every color on Ember": { theme: "ember", theme_edits: { ember: { colors: { accent: "#3bd16f", bg: "#5a3d7a", panel: "#24506b", raised: "#7a4a24", line: "#d04fd0", text: "#fff2c9", muted: "#d9c79a" } } } },
  "light background on Glint": { theme: "glint", theme_edits: { glint: { colors: { bg: "#f2f4f8" } } } },
  "white panels on Nord": { theme: "nord", theme_edits: { nord: { colors: { panel: "#ffffff" } } } },
  "a preset with colors": worn({ base: "rose", colors: { bg: "#241a30", accent: "#ffd166" } }),
  "a preset that lost a color": worn({ base: "nord", colors: { bg: "#241a30", accent: "#ffd166" } }, { theme_edits: { "p:tp-a": { colors: { bg: "" } } } }),
  "a preset of before 2.5": worn({ v: 0, tokens: {}, css: ":root { --bg: #e8eef5; --panel: #f7f9fc; --text: #1f2a38; --muted: #4a5668; }", colors: { accent: "#00aa55", bg: "#111111" } }),
  "a sky in CSS": worn({ css: SKY }),
  "a sky in CSS with picked colors": worn({ css: SKY, colors: { bg: "#f0e6d8", panel: "#ffffff" } }),
  "a sky in CSS, not saved": { theme: "glint", theme_edits: { glint: { colors: {}, css: SKY } } },
  ...Object.fromEntries(Object.entries(SAMPLES).map(([name, css]) => [`${name} CSS`, worn({ css })])),
  "paper CSS, corners": worn({ css: SAMPLES.paper }, { css_corners: true }),
  "Aurora on Lagoon": { theme: "lagoon", backdrop: "aurora" },
};

const PARTS = ["body", ".topbar", ".side", ".statusbar", "#view", ".nav-item.active", ".nav-item:not(.active):not(.ghost)", ".btn:not(.primary)", ".btn.primary", ".card .thumb", ".card h3", ".card p", ".page-head h1", ".section", ".section > h2", ".row .name", ".row .hint", ".switch input:checked + i", ".switch input:not(:checked) + i", "select.field", ".viewer", ".viewer .v-side"];

const colorsOnScreen = (page) => page.evaluate(async (PARTS) => {
  document.head.append(Object.assign(document.createElement("style"), { textContent: "* { transition: none !important; animation: none !important; }" }));
  const rest = () => new Promise((r) => setTimeout(r, 120));
  const read = (parts = PARTS) => Object.fromEntries(parts.map((selector) => [selector, document.querySelector(selector)]).filter(([, el]) => el).map(([selector, el]) => {
    const css = getComputedStyle(el), before = getComputedStyle(el, "::before");
    return [selector, [css.color, css.backgroundColor, css.backgroundImage.slice(0, 300), css.borderTopColor, css.borderBottomColor, css.borderTopLeftRadius, before.backgroundImage.slice(0, 200)].join(" | ")];
  }));
  const root = getComputedStyle(document.documentElement), out = { root: GLINT_THEME_VARS.map((id) => root.getPropertyValue(`--${id}`).trim()).join(), backdrop: document.documentElement.dataset.backdrop || "" };
  S.page = "library"; render(); await rest();
  out.library = read();
  S.page = "settings"; S.setCat = "general"; render(); await rest();
  out.settings = read(PARTS.filter((selector) => selector !== ".btn.primary"));
  S.page = "library"; render(); openClip(S.clips.find((c) => c.kind === "clip").id); await rest();
  out.viewer = read();
  return out;
}, PARTS);

const differences = (was, now, at = "") => (was !== null && typeof was === "object" && now
  ? [...new Set([...Object.keys(was), ...Object.keys(now)])].flatMap((key) => differences(was[key], now[key], `${at} ${key}`))
  : was === now ? [] : [`${at.trim()}: ${was} became ${now}`]);

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch(), looks = {}, errors = [];
  const names = Object.keys(STATES);
  await Promise.all([1, 2, 3].map(async () => {
    for (let name; (name = names.shift());) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 } }), page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
      await page.addInitScript((settings) => {
        if (localStorage.getItem("mock.settings")) return;
        localStorage.setItem("glint.tourDone", "1");
        localStorage.setItem("mock.settings", JSON.stringify({ theme_presets: [], theme_edits: {}, ...settings }));
      }, STATES[name]);
      await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
      await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
      await page.evaluate(() => document.querySelector(".pl-card")?.remove());
      looks[name] = await colorsOnScreen(page);
      await context.close();
    }
  }));
  await browser.close();
  server.close();
  if (record) {
    fs.writeFileSync(saved, `${JSON.stringify(looks, null, 1)}\n`);
    if (errors.length) throw new Error(errors.join("; "));
    return console.log(`recorded ${Object.keys(looks).length} looks`);
  }
  const want = JSON.parse(fs.readFileSync(saved, "utf8"));
  let failed = 0;
  const check = (name, ok, extra) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `\n     ${extra}`}`); };
  for (const name of Object.keys(STATES)) {
    const changed = want[name] ? differences(want[name], looks[name]) : ["not recorded"];
    check(`${name} looks as it did in 2.7.1`, !changed.length, `${changed.length} differences: ${changed.slice(0, 6).join("\n       ")}`);
  }
  check("no page errors", !errors.length, errors.join("; "));
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})();
