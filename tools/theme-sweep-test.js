// Settings > Appearance: whatever color is picked on whatever theme, every text in the app can still be read. Walks all
// views in a headless browser on the preview (ui/mock.js), first without and then with the pick:
//   node tools/theme-sweep-test.js [ui folder]
// LOOKS=glint,paper only walks these looks, SHOTS=<folder> keeps a picture of every view.
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");
const THEMES = require("./theme-samples.js");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-sweep-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x202830:size=320x180:rate=30", "-f", "lavfi", "-i", "sine=frequency=440", "-t", "20", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "+faststart", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" ? video : path.join(ui, rel === "/" ? "index.html" : rel);
  if (file !== video && !file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || ""), a = r ? +r[1] || 0 : 0, b = r && r[2] ? +r[2] : body.length - 1;
    res.writeHead(r ? 206 : 200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Accept-Ranges": "bytes", "Content-Length": b - a + 1, ...(r ? { "Content-Range": `bytes ${a}-${b}/${body.length}` } : {}) });
    res.end(body.subarray(a, b + 1));
  });
});

const PICKS = { "white Panels": { panel: "#ffffff" }, "gray Panels": { panel: "#808080" }, "white Buttons": { raised: "#ffffff" }, "gray Buttons": { raised: "#808080" } };
const BOTH = { "white Panels, gray Buttons": { panel: "#ffffff", raised: "#808080" }, "gray Panels, white Buttons": { panel: "#808080", raised: "#ffffff" } };
const DARK = { "dark Background": { bg: "#2b3a55" }, "dark Panels": { panel: "#3a4d6e" }, "dark Buttons": { raised: "#50648a" } };
const LIGHT = { "white Panels": PICKS["white Panels"], "white Buttons": PICKS["white Buttons"], "white Background": { bg: "#ffffff" } };
const CSS_LOOKS = { paper: DARK, candy: DARK, nordic: DARK, terminal: LIGHT, synth: LIGHT, carbon: LIGHT };

const page = (name, cat) => (p) => p.evaluate(([name, cat]) => {
  document.querySelector("#menu").hidden = true;
  S.sel = new Set();
  S.page = name;
  if (cat) S.setCat = cat;
  render();
}, [name, cat]);
const tab = (k) => (p) => p.evaluate((k) => document.querySelector(".viewer").__wsSetTab(k, false), k);
const onPicture = (p) => p.evaluate(() => { const r = document.querySelector(".ov-layer").getBoundingClientRect(); return [r.x + r.width * 0.3, r.y + r.height * 0.3]; });
const VIEWS = {
  library: async (p) => {
    await page("library")(p);
    await p.evaluate(() => { if (!document.querySelector(".nav-item.ghost")?.checkVisibility()) document.querySelector(".nav-chev").dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  },
  "two clips selected": (p) => p.evaluate(() => { S.sel = new Set(S.clips.slice(0, 2).map((c) => c.id)); render(); }),
  "poll card": (p) => p.evaluate(() => { S.sel = new Set(); render(); pollsCardId = -1; localStorage.removeItem("glint.polls.hidden"); pollsRender(); }),
  "clip menu": async (p) => { await page("library")(p); await p.evaluate(() => { const r = document.querySelector(".card .thumb").getBoundingClientRect(); document.querySelector(".card .thumb").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: r.x + 9, clientY: r.y + 9 })); }); },
  ...Object.fromEntries(["editor", "compress", "rules", "blur", "plugins", "recording", "keybinds"].map((k) => [k, page(k)])),
  ...Object.fromEntries(["general", "look", "interface", "audio", "sounds", "storage", "program", "components"].map((k) => [`settings, ${k}`, page("settings", k)])),
  "color picker": async (p) => { await page("settings", "look")(p); await p.evaluate(() => cpOpen("raised", document.querySelector('[data-cp-var="raised"]'))); },
  question: (p) => p.evaluate(() => { cpClose(false); ask("Replace the preset?", "Replace"); }),
  "name question": (p) => p.evaluate(() => { document.querySelector('#confirm [data-c="no"]').click(); askText("Name the new preset", "My theme", "Save"); }),
  "what's new": (p) => p.evaluate(() => { document.querySelector('#confirm [data-c="no"]').click(); wnOpen(); }),
  viewer: async (p) => { await p.evaluate(() => wnClose()); await page("library")(p); await p.evaluate(() => openClip(S.clips.find((c) => c.path === "/__test.mp4").id)); },
  "editor, a text selected": async (p) => {
    await p.evaluate(async () => { S.player.setEdit(true); await S.player.whenModel(); });
    await p.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
    await tab("overlays")(p);
    await p.click('.ov-tool[data-ov-tool="text"]');
    await p.mouse.click(...await onPicture(p));
    await p.keyboard.type("Hello");
    await p.keyboard.press("Enter");
  },
  "editor, a text being typed": async (p) => p.mouse.dblclick(...await onPicture(p)),
  ...Object.fromEntries(["clip", "color", "fx", "export"].map((k) => [`editor, ${k}`, tab(k)])),
};

/** Every text that shows, with its contrast by the colors the browser has for it. Apart from the code under test. */
const read = async (bare) => {
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  const fixes = document.getElementById("readable-css");
  if (bare) fixes.disabled = true;
  const still = document.head.appendChild(document.createElement("style"));
  still.textContent = "*, ::before, ::after { transition: none !important; }";
  const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const colors = new Map(), grounds = new Map(), out = {};
  const color = (css) => {
    if (!colors.has(css)) {
      g.clearRect(0, 0, 1, 1);
      g.fillStyle = "#000";
      g.fillStyle = css;
      g.fillRect(0, 0, 1, 1);
      const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data;
      colors.set(css, [r, gr, b, a / 255]);
    }
    return colors.get(css);
  };
  const over = (c, under) => under.map((x, i) => c[i] * c[3] + x * (1 - c[3]));
  const ground = (el) => {
    if (!el) return [0, 0, 0];
    if (!grounds.has(el)) {
      const cs = getComputedStyle(el), own = color(cs.display === "contents" ? "transparent" : cs.backgroundColor);
      let at = own[3] >= 1 ? own.slice(0, 3) : over(own, ground(el.parentElement));
      const stops = cs.backgroundImage.includes("url(") ? [] : (cs.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^()]*\)/g) || []).map(color);
      if (stops.length && stops.every((c) => c[3] >= 0.05)) at = over([0, 1, 2, 3].map((i) => stops.reduce((n, c) => n + c[i], 0) / stops.length), at);
      grounds.set(el, at);
    }
    return grounds.get(el);
  };
  const lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const name = (el) => `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().replace(/\s+/g, ".")}` : ""}`;
  for (const el of document.body.querySelectorAll("*")) {
    const field = el.matches("input:not([type=checkbox], [type=range], [type=color], [type=radio], [type=file]), textarea");
    if (!field && ![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    // Names on tiles and pictures have grounds of their own, which this cannot read.
    if (el.closest("script, style, option, .themes, .thumb, .ov-layer, .player, .tl-lanes, .mp-mon, :disabled, [aria-disabled=true]") || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 3 || box.height < 3) continue;
    let opacity = 1;
    for (let n = el; n; n = n.parentElement) opacity *= +getComputedStyle(n).opacity;
    if (opacity < 0.9) continue;
    const cs = getComputedStyle(el), at = ground(el), ink = color(cs.webkitTextFillColor);
    if (ink[3] < 0.05) continue;
    const c = contrast(over(ink, at), at), [body, soft] = ["text", "muted"].map((v) => color(cs.getPropertyValue(`--${v}`)).every((n, i) => Math.abs(n - ink[i]) < 2));
    const key = `${name(el.parentElement)} > ${name(el)}`;
    if (!out[key] || out[key].c > c) out[key] = { c, body, min: (body || soft) && parseFloat(cs.fontSize) < 18 ? 4.5 : 3, ink: cs.webkitTextFillColor, on: `rgb(${at.map(Math.round).join(", ")})`, text: (field ? el.value || el.placeholder : el.textContent).trim().slice(0, 30) };
  }
  const typed = document.querySelector(".ov-edit");
  if (typed?.checkVisibility() && color(typed.style.color).join() !== color(getComputedStyle(typed).color).join()) out["the text on the picture has lost its color"] = { c: 0, min: 1, ink: getComputedStyle(typed).color, on: typed.style.color, text: typed.value };
  still.remove();
  fixes.disabled = false;
  return out;
};

let failed = 0, browser;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? `\n     ${extra}` : ""}`); };
const errors = [];

/** `touched`, if given, gets the texts that the readability check has changed although they could be read. */
async function walk(p, shots, touched) {
  const out = {};
  for (const [name, go] of Object.entries(VIEWS)) {
    try { await go(p); } catch (e) { throw new Error(`${name}: ${e.message.split("\n")[0]}`); }
    out[name] = await p.evaluate(read);
    if (touched) {
      const bare = await p.evaluate(read, true);
      for (const [el, x] of Object.entries(out[name])) if (bare[el]?.body && bare[el].c >= 4.5 && bare[el].ink !== x.ink) touched.set(el, `${el} "${x.text}" ${bare[el].ink} became ${x.ink} (${name})`);
    }
    if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `${shots}-${name}.png`.replace(/[ ,']+/g, "_")) });
  }
  await p.evaluate(() => { closeClip(); });
  return out;
}

async function sweep(look, theme, css, picks) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const p = await context.newPage();
  p.on("pageerror", (e) => errors.push(`${look}: ${e.message}`));
  await p.addInitScript(([theme, css]) => {
    localStorage.setItem("glint.tourDone", "1");
    localStorage.setItem("glint.colorsOpen", "1");
    localStorage.setItem("glint.cssOpen", "1");
    localStorage.setItem("glint.filtersOpen", "1");
    const mine = { id: "tp-x", name: "X", base: "glint", colors: {}, css, v: 2, tokens: { accent: "#ffffff" } };
    localStorage.setItem("mock.settings", JSON.stringify(css ? { theme_presets: [mine], theme_preset: mine.id, theme: "glint", custom_css: css, theme_colors: {} } : { theme_presets: [], theme }));
  }, [theme, css]);
  await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await p.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  const set = async (colors) => { await page("settings", "look")(p); await p.evaluate((colors) => prEdit({ colors }), colors); };
  let before;
  if (css) {
    const touched = new Map();
    before = await walk(p, look, touched);
    const low = Object.entries(before).flatMap(([view, texts]) => Object.entries(texts).filter(([, x]) => x.c < 3 && x.min > 3 || !x.c).map(([el, x]) => `${el} "${x.text}" ${x.ink} on ${x.on} = ${x.c.toFixed(2)} (${view})`));
    check(`${look} as it is: every text can be read`, !low.length, low.join("\n     "));
    check(`${look} as it is: texts that could be read keep their colors`, !touched.size, [...touched.values()].join("\n     "));
  }
  for (const [what, colors] of Object.entries(picks)) {
    await set(colors);
    const low = new Map();
    for (const [view, texts] of Object.entries(await walk(p, `${look}-${what}`))) for (const [el, x] of Object.entries(texts)) if (x.c < x.min) low.set(el, [...(low.get(el) || []), { view, x }]);
    if (low.size && !before) {
      await set({});
      before = await walk(p, look);
    }
    const bad = [];
    for (const [el, list] of low) {
      const worse = list.filter(({ view, x }) => x.c < (before[view][el]?.c ?? 99) - 0.05), { view, x } = worse[0] || {};
      if (x) bad.push(`${el} "${x.text}" ${x.ink} on ${x.on} = ${x.c.toFixed(2)}, was ${before[view][el]?.c.toFixed(2) ?? "not there"}, needs ${x.min} (${view}${worse.length > 1 ? ` and ${worse.length - 1} more` : ""})`);
    }
    check(`${look} with ${what}: every text can be read`, !bad.length, bad.join("\n     "));
  }
  await context.close();
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await chromium.launch();
  const p = await browser.newPage();
  await p.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  const ids = await p.evaluate(() => window.GLINT_THEMES.map((x) => x.id));
  await p.close();
  let jobs = [...Object.entries(CSS_LOOKS).map(([k, picks]) => [k, "glint", THEMES[k], picks]), ...ids.map((id) => [id, id, "", id === "glint" ? PICKS : BOTH])];
  if (process.env.LOOKS) jobs = jobs.filter(([k]) => process.env.LOOKS.split(",").includes(k));
  await Promise.all([1, 2, 3, 4].map(async () => { for (let job; (job = jobs.shift());) await sweep(...job).catch((e) => check(`${job[0]} ran to its end`, false, e.message.split("\n")[0])); }));
  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})();
