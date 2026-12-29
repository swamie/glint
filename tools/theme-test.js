// Custom CSS themes stay readable, in a headless browser on the preview (ui/mock.js):
//   node tools/theme-test.js [ui folder] [a theme.css to report on instead of the fixtures]
// Text contrast is measured on screenshot pixels taken with the text hidden, not with the app's own colour code.
const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
const only = process.argv[3];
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

const LIGHT = ":root { --bg: #e8eef5; --panel: rgba(255,255,255,.62); --raised: #f3f6f9; --raised-2: #e3eaf1; --line: rgba(31,42,56,.1); --line-2: rgba(31,42,56,.18); --text: #1f2a38; --muted: #4a5668; --dim: #5f6b7c; --accent: #b8322c; --accent-2: #9e2a25; --accent-ink: #ffffff; --warn: #845b00; --danger: #b4440c; --ok: #3f7a34; }";
const THEMES = {
  "light page, dark viewer": `${LIGHT} .viewer { background: radial-gradient(ellipse at center, #0b131c 60%, #1d3a52); color: #e8eef5; } .btn { background: var(--raised); color: var(--text); border-radius: var(--radius); }`,
  "light page, dark sidebar": `${LIGHT} .side, .statusbar { background: #10141c; }`,
  "dark page, dark text": ":root { --bg: #0a0a12; --panel: #12121c; --raised: #1a1a26; --raised-2: #242434; --text: #2f2f3c; --muted: #3a3a48; --dim: #30303c; }",
  "dark page, light buttons": ":root { --bg: #0a0a12; --panel: #12121c; --text: #22222c; --muted: #4a4a58; --raised: #f2f2f5; --raised-2: #e2e2e8; }",
  "dark glass": ":root { --panel: rgba(255,255,255,.06); --raised: rgba(255,255,255,.1); --raised-2: rgba(255,255,255,.16); } body { background: linear-gradient(160deg, #1a1030, #07040d); } .section { background: rgba(255,255,255,.05); }",
};
const BUILT = {
  "spots on dark": "b1.spots.0b0a14.ffb38a.80.55.135.e0672e-78-100-58-90.7a3a8c-22-88-62-95.2f4a9e-12-6-66-95",
  "clouds on light": "b1.spots.eaf2fa.2f5fb3.75.55.135.8fc4f2-14-6-70-95.ffffff-46-34-40-80.ffd3b0-84-92-62-95",
  "loud colors at full strength, clear panels": "b1.spots.101010.ff0000.100.100.0.ffff00-20-20-90-0.00ff00-80-20-90-0.ff00ff-20-80-90-0.00ffff-80-80-90-0.ffffff-50-50-40-0",
  "dark colors on light at full strength": "b1.gradient.ffffff.ffff00.100.100.90.000000-0-0-50-50.ff0000-0-0-50-50.0000ff-0-0-50-50",
  "a gray ground": "b1.spots.777777.888888.100.50.0.ffffff-20-20-80-50.000000-80-80-80-50",
};
const GOOD = ":root { --bg: #101418; --panel: #161b21; --raised: #1d242c; --raised-2: #26303a; --text: #e6edf3; --muted: #9aa7b4; --accent: #ffb454; --accent-ink: #1a1000; }";

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? `\n     ${extra}` : ""}`); };

async function lowText(page, min) {
  const items = await page.evaluate(() => {
    const out = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const el = n.parentElement;
      if (!n.data.trim() || !el || el.closest("script, style, option, [disabled]") || getComputedStyle(el).clipPath !== "none") continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width < 4 || r.height < 6 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) continue;
      const shown = (x, y) => { const top = document.elementFromPoint(x, y); return top && (el.contains(top) || top.contains(el)); };
      if (![[r.left + 1, r.top + 1], [r.right - 1, r.bottom - 1], [r.left + r.width / 2, r.top + r.height / 2]].every(([x, y]) => shown(x, y))) continue;
      let opacity = 1;
      for (let p = el; p; p = p.parentElement) opacity *= +getComputedStyle(p).opacity;
      if (opacity < 0.95) continue;
      const cv = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
      cv.fillStyle = getComputedStyle(el).color;
      cv.fillRect(0, 0, 1, 1);
      out.push({ text: n.data.trim().slice(0, 30), cls: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().replace(/\s+/g, ".") : ""), up: String(el.parentElement?.className || "").split(" ")[0], color: [...cv.getImageData(0, 0, 1, 1).data], x: r.left, y: r.top, w: r.width, h: r.height });
    }
    const st = document.createElement("style");
    st.id = "hide-text";
    st.textContent = "* { -webkit-text-fill-color: transparent !important; text-shadow: none !important; transition: none !important; }";
    document.head.append(st);
    return out;
  });
  const shot = await page.screenshot({ animations: "disabled" });
  await page.evaluate(() => document.getElementById("hide-text").remove());
  return page.evaluate(async ({ items, png, min }) => {
    const img = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
    const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
    g.drawImage(img, 0, 0);
    const lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const seen = new Set(), low = [];
    for (const it of items) {
      const d = g.getImageData(it.x, it.y, Math.max(1, it.w), Math.max(1, it.h)).data;
      const bg = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) bg[k] += d[i + k];
      for (let k = 0; k < 3; k++) bg[k] /= d.length / 4;
      const a = it.color[3] / 255, fg = bg.map((v, k) => it.color[k] * a + v * (1 - a));
      const x = lum(fg), y = lum(bg), ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      const key = it.up + ">" + it.cls;
      if (ratio < min && !seen.has(key)) { seen.add(key); low.push(`${ratio.toFixed(1)} ${key} "${it.text}"`); }
    }
    return { count: items.length, low };
  }, { items, png: shot.toString("base64"), min });
}

const errors = [];
let browser;
async function open(css, theme) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("glint.tourDone", "1"));
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(([css, theme]) => { if (theme) S.settings.theme_edits = { glint: { colors: {}, base: theme } }; S.settings.custom_css = css; window.applyGlintTheme(S.settings.theme, css); document.querySelector(".pl-card")?.remove(); }, [css, theme]);
  return page;
}
const openViewer = (page) => page.evaluate(() => { S.page = "library"; render(); openClip(S.clips.find((c) => c.kind === "clip").id); });

const VIEWS = {
  library: (page) => page.evaluate(() => { S.page = "library"; render(); }),
  menu: (page) => page.locator(".card .thumb").first().click({ button: "right" }),
  settings: (page) => page.evaluate(() => { document.querySelector("#menu").hidden = true; S.page = "settings"; S.setCat = "look"; render(); }),
  "settings, audio": (page) => page.evaluate(() => { S.setCat = "audio"; render(); }),
  viewer: openViewer,
  editor: (page) => page.locator('#modal [data-v="edit"]').first().click(),
};
async function unreadable(css, min, theme) {
  const page = await open(css, theme), out = [];
  for (const [name, go] of Object.entries(VIEWS)) {
    await go(page);
    await page.waitForTimeout(350);
    const r = await lowText(page, min);
    if (!r.count) out.push(`${name}: no text found`);
    else if (r.low.length) out.push(`${name}: ${r.low.join("; ")}`);
  }
  await page.close();
  return out.join("\n     ");
}

async function keepsGoodColors() {
  const page = await open(GOOD);
  await openViewer(page);
  const kept = await page.evaluate(() => ["text", "muted", "raised", "accent-ink"].map((v) => getComputedStyle(document.querySelector(".viewer")).getPropertyValue("--" + v).trim()).join());
  check("a readable theme keeps its own colors", kept === "#e6edf3,#9aa7b4,#1d242c,#1a1000", kept);
}

async function switching() {
  const page = await open(`${GOOD} .btn { transition: background-color .15s; }`);
  for (const [to, css] of [["dark to light", LIGHT], ["light to dark", GOOD]]) {
    await page.evaluate((css) => window.applyGlintTheme("glint", css), `${css} .btn { transition: background-color .15s; }`);
    await page.waitForTimeout(300);
    const c = await page.evaluate(() => { const b = document.querySelector("#btn-clip"), bg = glintBackdrop(b); return glintContrast(glintRgbToHex(glintCssColor(getComputedStyle(b).color)), bg); });
    check(`buttons can be read after a change of theme, ${to}`, c >= 4.5, `contrast ${c.toFixed(1)}`);
  }
  const touched = await page.evaluate(() => window.GLINT_THEMES.filter((x) => {
    window.applyGlintTheme(x.id, ".card h3 { font-style: italic; }");
    return document.querySelector("#readable-css").textContent.trim().split("\n").length > 1;
  }).map((x) => x.id));
  check("a line of CSS leaves the colors of Glint's own themes alone", !touched.length, touched.join());
}

async function corners() {
  const page = await open(""), radius = () => page.evaluate(() => getComputedStyle(document.querySelector("#btn-clip")).borderTopLeftRadius);
  const themed = (on) => page.evaluate((on) => { S.settings.css_corners = on; S.settings.custom_css = ":root { --radius: 14px; }"; window.applyGlintTheme(S.settings.theme, S.settings.custom_css); }, on);
  const plain = await radius();
  await themed(false);
  check("a theme does not change the corners", (await radius()) === plain, `${plain} -> ${await radius()}`);
  await themed(true);
  check("the setting lets a theme change them", (await radius()) === "14px", await radius());
}

async function layout() {
  const page = await open(THEMES["light page, dark viewer"]);
  const off = await page.evaluate(() => [...document.querySelectorAll(".mg-btn:not([hidden]) svg")].map((s) => { const raw = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.right, r.top + r.bottom]; }, off = (a, b) => Math.abs(a[0] - b[0]) / 2 + Math.abs(a[1] - b[1]) / 2, drawn = (el) => { const r = el.getBoundingClientRect(), px = (v) => Math.round(v * devicePixelRatio) / devicePixelRatio; return [px(r.left) + px(r.right), px(r.top) + px(r.bottom)]; }, button = s.closest(".mg-btn"); return Math.min(off(raw(s), raw(button)), off(drawn(s), drawn(button))); }));
  check("top bar icons are centred in their buttons", off.length > 0 && off.every((d) => d < 0.6), off.map((d) => d.toFixed(1)).join());
  await openViewer(page);
  const gear = await page.evaluate(() => { const c = getComputedStyle(document.querySelector(".v-split-more")); return [c.borderTopLeftRadius, c.borderBottomLeftRadius]; });
  check("the Blur settings button stays joined to its button", gear.every((x) => x === "0px"), gear.join());
  const clear = await page.evaluate(() => { ask("Question?", "OK"); return glintCssColor(getComputedStyle(document.querySelector(".confirm-box")).backgroundColor).a < 1; });
  check("dialogs are not see-through", !clear);
}

async function settingsTitles() {
  const page = await open(".section > h2 { letter-spacing: .04em; }");
  const gaps = await page.evaluate(() => { S.page = "settings"; return ["general", "interface", "sounds"].flatMap((cat) => { S.setCat = cat; render(); return [...document.querySelectorAll(".section > h2")].map((h) => parseFloat(getComputedStyle(h).letterSpacing)); }); });
  check("titles in Settings stay tight in a theme that spaces them out", gaps.length > 5 && gaps.every((g) => g <= 0), gaps.join());
}

async function extension() {
  const page = await open(""), count = () => page.locator(".card p .cext").count();
  const before = await count();
  const card = await page.locator(".card", { has: page.locator(".cext") }).first().evaluate((el) => ({ title: el.querySelector("h3").textContent, last: el.querySelector("p").lastElementChild.textContent }));
  check("the file extension is the last detail under the clip's name, not in it", /^\.[a-z0-9]+$/.test(card.last) && !card.title.endsWith(card.last), JSON.stringify(card));
  await page.evaluate(() => { S.settings.card_ext = false; render(); });
  check("the file extension can be hidden on clip cards", before > 0 && (await count()) === 0, `${before} -> ${await count()}`);
  await openViewer(page);
  const info = await page.locator(".v-info > .v-meta").first().textContent();
  check("and in the clip viewer", !/mp4/.test(info), info);
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await chromium.launch();
  if (only) console.log((await unreadable(fs.readFileSync(only, "utf8"), 4)) || "nothing under 4:1");
  else {
    const readable = async (name, css, theme) => { const low = await unreadable(css, theme ? 4 : 3, theme); check(name, !low, low); };
    await Promise.all([
      readable("the built-in theme is readable", ""),
      ...Object.entries(THEMES).map(([name, css]) => readable(`readable: ${name}`, css)),
      ...Object.entries(BUILT).map(([name, code]) => readable(`readable, from the builder: ${name}`, "", code)),
      keepsGoodColors(), switching(), corners(), layout(), settingsTitles(), extension(),
    ]);
  }
  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})();
