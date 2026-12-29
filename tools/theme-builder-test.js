//   node tools/theme-builder-test.js [ui folder]
const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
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

let failed = 0, browser;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : `\n     ${extra}`}`); };
const errors = [];
const url = () => `http://127.0.0.1:${server.address().port}`;

const boot = async (page) => {
  await page.goto(`${url()}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => { document.querySelector(".pl-card")?.remove(); S.page = "settings"; S.setCat = "look"; render(); });
  await page.waitForTimeout(200);
};
async function open(settings = {}, viewport = { width: 1320, height: 1100 }) {
  const context = await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] }), page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((s) => {
    if (localStorage.getItem("mock.settings")) return;
    localStorage.setItem("glint.tourDone", "1");
    localStorage.setItem("mock.settings", JSON.stringify({ theme_presets: [], ...s }));
  }, settings);
  await boot(page);
  return page;
}
const rest = (page) => page.waitForTimeout(350);
async function restart(page) {
  await rest(page);
  await page.evaluate(() => localStorage.setItem("mock.settings", JSON.stringify(S.settings)));
  await boot(page);
}
const windowLook = (page) => page.evaluate(() => { const css = getComputedStyle(document.body); return { image: css.backgroundImage, color: css.backgroundColor, text: css.color }; });
const count = (text, word) => text.split(word).length - 1;
const shown = (page, sel) => page.locator(sel).first().isVisible();
const style = async (page, name) => { await page.click(`[data-tb-style="${name}"]`); await rest(page); };
const slide = async (page, key, value) => { await page.fill(`[data-tb-num="${key}"]`, String(value)); await page.dispatchEvent(`[data-tb-num="${key}"]`, "change"); await rest(page); };
const isLight = (rgb) => rgb.match(/\d+/g).slice(0, 3).reduce((sum, n) => sum + +n, 0) > 382;

async function choices() {
  const page = await open();
  const plain = await windowLook(page);
  check("a theme of one color has no spots and no strength", plain.image === "none" && !(await shown(page, "[data-tb-num=strength]")) && !(await page.locator("[data-tb-spot]").count()));

  const bare = await open({ theme: "b1.solid.101010.ff0000.70.40.135" });
  await style(bare, "gradient");
  check("a one-color theme without spots can become a gradient", /linear-gradient/.test((await windowLook(bare)).image), (await windowLook(bare)).image);
  await bare.context().close();

  await style(page, "spots");
  const spots = await windowLook(page);
  check("Soft spots puts colored spots behind the window", count(spots.image, "radial-gradient") === 3 && (await page.locator("[data-tb-spot]").count()) === 3, spots.image);
  check("... and says that the theme has changes", await shown(page, ".cp-acts [data-tp-save]"));

  const stage = await page.locator("[data-tb-stage]").boundingBox(), spot = await page.locator('[data-tb-spot="1"]').boundingBox();
  await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width * 0.3, stage.y + stage.height * 0.4, { steps: 4 });
  await page.waitForTimeout(80);
  const during = await windowLook(page);
  await page.mouse.up();
  await rest(page);
  const after = await windowLook(page);
  check("a dragged spot moves in the window while the mouse is down", during.image.includes("at 30% 40%"), during.image.slice(0, 300));
  check("... and stays where it was left", after.image.includes("at 30% 40%"));
  await page.focus('[data-tb-spot="1"]');
  await page.keyboard.press("ArrowRight");
  await rest(page);
  check("the arrow keys move a spot too", (await windowLook(page)).image.includes("at 32% 40%"));

  await slide(page, "size", 25);
  check("size changes the picked spot alone", /25% 40% at 32% 40%/.test((await windowLook(page)).image) && count((await windowLook(page)).image, "25% 40%") === 1, (await windowLook(page)).image.slice(0, 400));
  await slide(page, "strength", 0);
  const faint = await windowLook(page);
  await slide(page, "strength", 100);
  check("strength goes from the plain color to strong colors", new Set(faint.image.match(/\d+, \d+, \d+/g)).size === 1 && new Set((await windowLook(page)).image.match(/\d+, \d+, \d+/g)).size === 3);

  await page.click("[data-tb-add]");
  await page.click("[data-tb-add]");
  await rest(page);
  check("five colors at most", (await page.locator("[data-tb-color]").count()) === 5 && !(await page.locator("[data-tb-add]").isEnabled()));
  for (let i = 0; i < 3; i++) await page.click("[data-tb-remove]");
  check("two at least", (await page.locator("[data-tb-color]").count()) === 2 && !(await page.locator("[data-tb-remove]").isEnabled()));

  await page.click('[data-tb-color="0"]');
  await page.fill(".cpk-hex", "#ff0000");
  await page.waitForTimeout(80);
  const picking = await windowLook(page);
  await page.keyboard.press("Escape");
  await rest(page);
  const left = await windowLook(page);
  await page.click('[data-tb-color="0"]');
  await page.fill(".cpk-hex", "#ff0000");
  await page.keyboard.press("Enter");
  await rest(page);
  const picked = await windowLook(page);
  check("a color shows while it is picked, Esc takes it back, Enter keeps it", picking.image !== left.image && picked.image === picking.image, JSON.stringify([picking.image.slice(0, 90), left.image.slice(0, 90), picked.image.slice(0, 90)]));

  await style(page, "gradient");
  await slide(page, "angle", 45);
  check("Gradient blends the same colors in a direction", /^linear-gradient\(45deg/.test((await windowLook(page)).image), (await windowLook(page)).image);

  await page.click('[data-tb-light="light"]');
  await rest(page);
  const light = await windowLook(page);
  check("Light mode makes the ground light and the text dark", isLight(light.color) && !isLight(light.text), JSON.stringify(light));
  await restart(page);
  check("the look is the same after a restart", JSON.stringify(await windowLook(page)) === JSON.stringify(light), JSON.stringify(await windowLook(page)));

  await page.click('[data-tb-light="dark"]');
  await style(page, "solid");
  check("Dark mode and One color lead back to the theme itself", JSON.stringify(await windowLook(page)) === JSON.stringify(plain) && !(await shown(page, ".cp-acts [data-tp-save]")), JSON.stringify([await windowLook(page), await page.evaluate(() => S.settings.theme_edits)]));
  await page.context().close();
}

async function presets() {
  const page = await open();
  await page.click("[data-tb-surprise]");
  await rest(page);
  const look = await windowLook(page);
  check("Surprise me makes a dark theme of a dark one", look.image.includes("gradient") && !isLight(look.color), JSON.stringify(look));
  await page.click(".cp-acts [data-tp-save]");
  await page.fill("#confirm .ask-input", "Party");
  await page.click('#confirm [data-c="yes"]');
  await rest(page);
  const tile = await page.evaluate(() => { const el = document.querySelector(".themes .theme.active"); return [el.textContent.trim(), getComputedStyle(el).backgroundImage]; });
  check("saved, it is a tile with the same background", tile[0] === "Party" && tile[1].match(/rgba?\([^)]*\)/g).slice(0, 2).join() === look.image.match(/rgba?\([^)]*\)/g).slice(0, 2).join(), JSON.stringify([tile, look.image]).slice(0, 600));

  await page.click("[data-tb-share]");
  await rest(page);
  const code = await page.evaluate(() => navigator.clipboard.readText());
  check("Share copies a short code", code.startsWith("glint-theme:1:") && code.length < 500, code);
  const other = await open();
  const paste = async (text) => { await other.click("[data-tb-import]"); await other.fill("#confirm .ask-input", text); await other.click('#confirm [data-c="yes"]'); await rest(other); };
  await paste(code);
  check("a friend who pastes it has the same theme, picked and named", JSON.stringify(await windowLook(other)) === JSON.stringify(look) && (await other.textContent(".themes .theme.active")).trim() === "Party");
  await paste("hello");
  check("something else says that it is no theme", (await other.textContent("#flash")) === "This is not a Glint theme code." && (await other.evaluate(() => S.settings.theme_presets.length)) === 1);
  await other.context().close();

  await page.click(".themes .theme.active", { button: "right" });
  await page.click('#menu [data-m="tp-share"]');
  await rest(page);
  check("the tile's menu copies the same code", (await page.evaluate(() => navigator.clipboard.readText())) === code);
  await slideAndReset(page, look);
  await page.context().close();
}

async function slideAndReset(page, look) {
  await page.click('[data-tb-light="light"]');
  await rest(page);
  await page.click('.themes [data-theme="nord"]');
  await rest(page);
  const nord = await windowLook(page);
  await page.click(".themes .tp-tile");
  await rest(page);
  check("changes stay with their preset while another theme is on", nord.image === "none" && isLight((await windowLook(page)).color));
  await page.click("[data-cp-reset-all]");
  await rest(page);
  check("Reset all brings the saved preset back", JSON.stringify(await windowLook(page)) === JSON.stringify(look));
}

async function colors() {
  const page = await open({ theme: "dusk" });
  await page.evaluate(() => { localStorage.setItem("glint.colorsOpen", "1"); render(); });
  await rest(page);
  const label = (id) => page.evaluate((id) => [!document.querySelector(`[data-cp-auto="${id}"]`).hidden, !document.querySelector(`[data-cp-reset="${id}"]`).hidden, document.querySelector(`[data-cp-hex="${id}"]`).textContent], id);
  const before = await label("panel");
  await page.click('[data-cp-var="panel"]');
  await page.fill(".cpk-hex", "#335577");
  await page.keyboard.press("Enter");
  await rest(page);
  const after = await label("panel"), section = await page.evaluate(() => getComputedStyle(document.querySelector("#view .section")).backgroundColor);
  check("a color that follows the theme says Auto, a picked one can be reset", before[0] && !before[1] && !after[0] && after[1] && after[2].endsWith("#335577"), JSON.stringify([before, after]));
  check("... and picked Panels are still see-through", section.startsWith("rgba(51, 85, 119, 0."), section);
  await page.click('[data-cp-reset="panel"]');
  await rest(page);
  check("Reset beside a row takes only that color back", JSON.stringify(await label("panel")) === JSON.stringify(before), JSON.stringify(await label("panel")));

  await page.click('[data-cp-var="bg"]');
  await page.fill(".cpk-hex", "#f4e8d8");
  await page.keyboard.press("Enter");
  await rest(page);
  const look = await windowLook(page);
  check("a light Base color keeps the spots and turns the text dark", look.color === "rgb(244, 232, 216)" && count(look.image, "radial-gradient") === 3 && !isLight(look.text), JSON.stringify(look));
  await page.context().close();
}

async function css() {
  const preset = (css, base = "dusk") => ({ theme_presets: [{ id: "tp-a", name: "A", v: 2, base, colors: {}, css, tokens: { bg: "#204060" } }], theme: base, theme_preset: "tp-a", custom_css: css });
  const builder = (page) => page.evaluate(() => {
    const picked = (name) => document.querySelector(`.tb [data-tb-${name}][aria-pressed="true"]`), stage = document.querySelector(".tb-stage"), pill = getComputedStyle(stage.querySelector("b"));
    return { mode: picked("light")?.textContent, background: picked("style")?.textContent, mode_locked: document.querySelector("[data-tb-light]").disabled, locked: [...document.querySelectorAll("[data-tb-style], [data-tb-surprise]")].every((b) => b.disabled), spots: stage.querySelectorAll(".tb-spot").length, image: getComputedStyle(stage).backgroundImage, color: getComputedStyle(stage).backgroundColor, pill: pill.backgroundColor, bar: `${pill.borderLeftWidth} ${pill.borderLeftColor}` };
  });
  const sky = ":root { --bg: #f4ede4; --text: #1d2440; --accent: #b5520f; } body { background: linear-gradient(#6db9ea, #f4e2d0); } .nav-item.active { background: rgba(140, 120, 110, .3); color: #b5520f; border-left: 3px solid #b5520f; }";
  const light = await open(preset(sky, "glint"));
  const seen = await builder(light);
  check("a light CSS theme with a gradient is shown as light, Custom CSS", seen.mode === "Light mode" && seen.background === "Custom CSS" && seen.locked && seen.mode_locked, JSON.stringify(seen));
  check("the preview has the window's background and the sidebar's own look", seen.image === (await windowLook(light)).image && seen.pill === "rgba(140, 120, 110, 0.3)" && seen.bar === "3px rgb(181, 82, 15)", JSON.stringify(seen));
  await light.click("[data-tb-css-edit]");
  check("Edit CSS opens the CSS box", await light.evaluate(() => document.querySelector('[data-cp-box="css"]').open && document.activeElement.matches("[data-cp-css]")));
  await light.setViewportSize({ width: 980, height: 800 });
  await rest(light);
  check("at 980 px nothing of the Background row is cut off", await light.evaluate(() => { const box = document.querySelector('[data-tb-style="css"]').closest(".tb-seg"); return box.scrollWidth <= box.clientWidth; }));
  await light.fill("#set-q", "Dark mode");
  await rest(light);
  await light.click("[data-tb-css-edit]");
  await rest(light);
  check("Edit CSS also works from a search", await light.evaluate(() => document.activeElement.matches("[data-cp-css]") && !document.querySelector("#set-q").value));
  await light.context().close();

  const colors = await open(preset(":root { --bg: #f4f1ea; --panel: #ffffff; --text: #20262e; --muted: #55606c; --accent: #0b7a5a; }", "glint"));
  const plain = await builder(colors);
  check("a light theme that only sets colors is shown as light", plain.mode === "Light mode" && plain.mode_locked && plain.background === "One color" && plain.color === "rgb(244, 241, 234)", JSON.stringify(plain));
  await colors.context().close();

  const over = await open(preset("#app { background: linear-gradient(#6db9ea, #f4e2d0); }", "glint"));
  const covered = await builder(over);
  check("a gradient over the whole window counts as the CSS's background", covered.background === "Custom CSS" && covered.locked && covered.image.includes("rgb(109, 185, 234)"), JSON.stringify(covered));
  await over.context().close();

  const small = await open(preset(".btn { letter-spacing: 1px; }"));
  const free = await builder(small);
  check("CSS that leaves the background alone locks nothing", free.mode === "Dark mode" && free.background === "Soft spots" && !free.locked && !free.mode_locked && free.spots === 3 && free.image.includes("radial-gradient"), JSON.stringify(free));
  await slide(small, "size", 20);
  check("... the preview follows the sliders", (await builder(small)).image !== free.image);
  await style(small, "gradient");
  check("... and the background can still be changed", (await windowLook(small)).image.includes("linear-gradient"));
  await small.context().close();

  const page = await open(preset("body { background: #204060; } .btn { letter-spacing: 1px; }"));
  const flat = await builder(page);
  check("a flat background of the CSS is shown as One color, without spots", flat.background === "One color" && flat.locked && !flat.spots && flat.color === "rgb(32, 64, 96)", JSON.stringify(flat));
  const look = await windowLook(page);
  check("custom CSS wins over the builder, and the builder says so", look.color === "rgb(32, 64, 96)" && look.image === "none" && await shown(page, "[data-tb-css-note]"), JSON.stringify(look));
  await page.click("[data-tb-css-note] [data-cp-css-clear]");
  await rest(page);
  check("without the CSS the spots show", (await windowLook(page)).image.includes("radial-gradient") && !(await shown(page, "[data-tb-css-note]")));
  await page.context().close();
}

async function everywhere() {
  for (const theme of ["dusk", "morning"]) {
    const page = await open({ theme });
    const popups = await page.evaluate(async () => {
      const out = {}, opaque = (el) => { const css = getComputedStyle(el); return glintCssColor(css.backgroundColor).a === 1; };
      S.page = "library"; render();
      document.querySelector(".card .thumb").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 500, clientY: 300 }));
      out.menu = opaque(document.querySelector("#menu"));
      ask("Question?", "OK");
      out.question = opaque(document.querySelector(".confirm-box"));
      document.querySelector('#confirm [data-c="no"]').click();
      openClip(S.clips.find((c) => c.kind === "clip").id);
      await new Promise((r) => setTimeout(r, 300));
      out.viewer = opaque(document.querySelector(".viewer"));
      return out;
    });
    check(`${theme}: menus, questions and the clip viewer are not see-through`, Object.values(popups).every(Boolean), JSON.stringify(popups));
    await page.click('#modal [data-v="edit"]');
    await rest(page);
    check(`${theme}: the editor has the same spots`, await page.evaluate(() => getComputedStyle(document.querySelector(".viewer.editing")).backgroundImage === getComputedStyle(document.body).backgroundImage));
    const lib = await page.context().newPage();
    await lib.goto(`${url()}/libwin.html`);
    await rest(lib);
    check(`${theme}: and so has the library window`, JSON.stringify(await windowLook(lib)) === JSON.stringify(await windowLook(page)));
    await page.context().close();
  }
  for (const [width, height] of [[1100, 700], [820, 700]]) {
    const page = await open({ theme: "dusk", language: "el" }, { width, height });
    const out = await page.evaluate(() => { const box = document.querySelector(".tb").getBoundingClientRect(); return [...document.querySelectorAll(".tb button:not([hidden]), .tb .range-val, .tb-label")].filter((el) => el.checkVisibility()).filter((el) => { const r = el.getBoundingClientRect(); return r.right > box.right + 1 || el.scrollWidth > el.clientWidth + 1 && !el.matches("[data-tb-spot]"); }).map((el) => el.className + " " + el.textContent); });
    check(`Greek at ${width} px: nothing runs out of the builder`, !out.length, out.join("; "));
    await page.context().close();
  }
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await chromium.launch();
  const parts = { choices, presets, colors, css, everywhere };
  for (const [name, part] of Object.entries(parts)) await part().catch((e) => check(`${name} ran to its end`, false, e.message.split("\n").slice(0, 3).join(" ")));
  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})();
