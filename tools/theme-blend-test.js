const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ui = path.resolve(process.argv[2] || path.join(__dirname, "..", "ui"));
const app = vm.createContext({ console, TextEncoder, TextDecoder, atob, btoa });
for (const file of ["themeblend.js", "themes.js"]) vm.runInContext(fs.readFileSync(path.join(ui, file), "utf8"), app, { filename: file });
const run = (code, value) => { app.value = value; return JSON.parse(JSON.stringify(vm.runInContext(code, app) ?? null)); };

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : `\n     ${extra}`}`); };
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (c) => c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (color, alpha, under) => under.map((v, i) => color[i] * alpha + v * (1 - alpha));

function colorAt(image, ground, x, y) {
  let at = rgb(ground);
  const layers = image.match(/(?:radial|linear)-gradient\((?:[^()]|\([^()]*\))*\)/g) || [];
  for (const layer of layers.reverse()) {
    const stops = [...layer.matchAll(/(?:rgba\((\d+), (\d+), (\d+), ([\d.]+)\)|(#[0-9a-f]{6}))(?: ([\d.]+)%)?/g)].map((m) => ({ c: m[5] ? rgb(m[5]) : [+m[1], +m[2], +m[3]], a: m[5] ? 1 : +m[4], at: m[6] === undefined ? null : +m[6] / 100 }));
    stops.forEach((stop, i) => { stop.at ??= i / (stops.length - 1); });
    let t;
    const radial = /^radial-gradient\(([\d.]+)% ([\d.]+)% at ([\d.]+)% ([\d.]+)%/.exec(layer);
    if (radial) t = Math.hypot((x - radial[3]) / radial[1], (y - radial[4]) / radial[2]);
    else {
      const angle = parseFloat(/([\d.]+)deg/.exec(layer)[1]) * Math.PI / 180, [sin, cos] = [Math.sin(angle), Math.cos(angle)];
      t = 0.5 + ((x - 50) * sin - (y - 50) * cos) / (100 * (Math.abs(sin) + Math.abs(cos)));
    }
    const next = stops.findIndex((stop) => stop.at >= t), b = stops[next < 0 ? stops.length - 1 : next], a = stops[Math.max(0, (next < 0 ? stops.length : next) - 1)];
    const k = b.at > a.at ? Math.min(1, Math.max(0, (t - a.at) / (b.at - a.at))) : 0;
    at = over(a.c.map((v, i) => v + (b.c[i] - v) * k), a.a + (b.a - a.a) * k, at);
  }
  return at;
}

const alphaOf = (color) => (color.startsWith("#") ? 1 : +/([\d.]+)\)$/.exec(color)[1]);

function lowestContrast({ vars, painted, status, image }) {
  const alpha = Object.fromEntries(["panel", "raised", "raised-2"].map((id) => [id, alphaOf(painted[id])]));
  const colors = { ...vars, ...status };
  const low = { danger: 99, ok: 99, warn: 99, text: 99, muted: 99, dim: 99, accent: 99, ink: contrast(rgb(vars["accent-ink"]), rgb(vars.accent)) };
  for (let x = 0; x <= 100; x += 10) for (let y = 0; y <= 100; y += 10) {
    const window = image ? colorAt(image, vars.bg, x, y) : rgb(vars.bg);
    const panel = over(rgb(vars.panel), alpha.panel, window);
    const grounds = [window, panel, over(rgb(vars.raised), alpha.raised, window), over(rgb(vars["raised-2"]), alpha["raised-2"], panel)];
    for (const token of ["text", "muted", "dim", "accent", "danger", "ok", "warn"]) low[token] = Math.min(low[token], ...grounds.map((ground) => contrast(rgb(colors[token]), ground)));
  }
  return low;
}

let seed = 7;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const whole = (min, max) => Math.round(min + (max - min) * random());
const anyColor = () => `#${Array.from({ length: 3 }, () => whole(0, 255).toString(16).padStart(2, "0")).join("")}`;
const anyBlend = () => ({
  style: ["solid", "gradient", "spots"][whole(0, 2)], ground: anyColor(), accent: anyColor(), strength: whole(0, 100), clear: whole(0, 100), angle: whole(0, 359),
  spots: Array.from({ length: whole(2, 5) }, () => ({ color: anyColor(), x: whole(0, 100), y: whole(0, 100), size: whole(15, 100), soft: whole(0, 100) })),
});

const NEEDED = { text: 4.5, muted: 4.5, dim: 4, accent: 3, ink: 4.5, danger: 4.4, ok: 4.4, warn: 4.4 };
{
  const low = [];
  for (let i = 0; i < 1500; i++) {
    const blend = anyBlend(), palette = run("glintBlendPalette(value)", blend), got = lowestContrast(palette);
    for (const [token, needed] of Object.entries(NEEDED)) if (got[token] < needed - 0.02) low.push(`${token} ${got[token].toFixed(2)} in ${run("glintBlendCode(value)", blend)}`);
  }
  check("1500 random themes: every text can be read on every spot of the window", !low.length, `${low.length}: ${low.slice(0, 5).join("\n     ")}`);
  const lowPicked = [];
  for (let i = 0; i < 700; i++) {
    const blend = anyBlend(), picked = Object.fromEntries(["bg", "accent", "panel", "raised", "line", "text", "muted"].filter(() => random() < 0.5).map((id) => [id, anyColor()]));
    app.picked = picked;
    const got = lowestContrast(run("glintBlendPalette(value, picked)", blend));
    for (const [token, needed] of Object.entries(NEEDED)) if (got[token] < needed - 0.02) lowPicked.push(`${token} ${got[token].toFixed(2)} in ${run("glintBlendCode(value)", blend)} with ${JSON.stringify(picked)}`);
  }
  check("... also with any colors picked in More colors", !lowPicked.length, `${lowPicked.length}: ${lowPicked.slice(0, 5).join("\n     ")}`);
}
{
  const own = run("GLINT_THEMES.filter((x) => x.code).map((x) => ({ id: x.id, whole: !!glintBlendOf(x.code), light: glintBlendPalette(glintBlendOf(x.code)).isLight, palette: glintBlendPalette(glintBlendOf(x.code)) }))");
  check("Glint has dark and light themes of the builder's kind", own.length >= 3 && own.every((x) => x.whole) && own.some((x) => x.light) && own.some((x) => !x.light), JSON.stringify(own.map((x) => x.id)));
  const low = own.filter(({ palette }) => { const got = lowestContrast(palette); return Object.entries(NEEDED).some(([token, needed]) => got[token] < needed); });
  check("... and every text can be read on them", !low.length, low.map((x) => x.id).join());
}
{
  const bad = [];
  for (let i = 0; i < 300; i++) {
    app.random = random;
    const blend = run("glintBlendSurprise(value, random)", { ...anyBlend(), ground: i % 2 ? "#f4f6f8" : "#0a0c10" });
    if (!blend || run("glintBlendPalette(value).isLight", blend) !== !!(i % 2) || !["gradient", "spots"].includes(blend.style) || blend.spots.length < 3 || run("glintBlendCode(glintBlendOf(glintBlendCode(value)))", blend) !== run("glintBlendCode(value)", blend)) bad.push(JSON.stringify(blend));
  }
  check("Surprise me gives a whole theme and keeps light light and dark dark", !bad.length, bad[0]);
}
{
  const blend = { style: "spots", ground: "#101418", accent: "#ff8800", strength: 70, clear: 40, angle: 135, spots: [{ color: "#2040ff", x: 10, y: 20, size: 60, soft: 80 }, { color: "#ff2060", x: 90, y: 80, size: 40, soft: 0 }] };
  const code = run("glintBlendCode(value)", blend);
  same("the choices come back from their code", run("glintBlendOf(value)", code), blend);
  same("numbers out of range are brought into it", run("glintBlendClean(value)", { ...blend, strength: 900, clear: -5, spots: [{ ...blend.spots[0], x: -40, size: 1000 }, blend.spots[1]] }), { ...blend, strength: 100, clear: 0, spots: [{ ...blend.spots[0], x: 0, size: 100 }, blend.spots[1]] });
  same("a sixth color is left out", run("glintBlendClean(value).spots.length", { ...blend, spots: Array(9).fill(blend.spots[0]) }), 5);
  const broken = [null, 5, "", "glint", "b1", "b1.spots", code.replace("spots", "stars"), code.replace("101418", "10141"), code.replace(".70.", ".700."), code.replace(".70.", ".x."), `${code}.ffffff-1-1`, code + code, code.split(".").slice(0, 8).join("."), code.replace("ff8800", "url(x)"), `${code};}body{color:red}`, code.toUpperCase()];
  same("a broken code is no theme", broken.map((x) => run("glintBaseOk(value)", x)), broken.map(() => "glint"));
  const css = run("glintBlendCss(value)", blend);
  check("strength 0 leaves only the ground", new Set(run("glintBlendPalette(value).image", { ...blend, strength: 0 }).match(/rgba\(\d+, \d+, \d+/g)).size === 1);
  check("a theme is still gradients only: no animation, filter or picture", /radial-gradient/.test(css) && !/animation|filter|url\(|transform/.test(css), css);
  const picked = run("[glintColorsCss(value, { panel: '#335577' }), glintLookPalette(value, { panel: '#336699', bg: '#ffffff' })]", code);
  check("a picked Panels color is as see-through as the panels are", picked[0].includes("--panel: rgba(51, 85, 119, 0.6)"), picked[0].slice(0, 200));
  check("a picked Background makes a light theme of a dark one", picked[1].bg === "#ffffff" && contrast(rgb(picked[1].text), [255, 255, 255]) > 7 && contrast(rgb(picked[1].text), rgb(picked[1].panel)) > 4.5, JSON.stringify(picked[1]));
}
{
  const base = run("glintBlendCode(value)", anyBlend());
  for (const theme of [
    { name: "Dusk", base: "dusk", colors: {}, css: "" },
    { name: "Mine 해 ☀", base, colors: { panel: "#112233" }, css: "" },
    { name: "With CSS", base: "nord", colors: {}, css: ".card::after { content: \"→\"; }\n".repeat(400) },
  ]) {
    const text = run("glintThemeShare(value)", theme);
    same(`${theme.name}: a friend gets the same theme`, run("glintThemeUnshare(value)", text), theme);
    same(`${theme.name}: also with line breaks and words around it`, run("glintThemeUnshare(value)", `look: \`${text.slice(0, 40)}\n${text.slice(40)}\``), theme);
    if (!theme.css) check(`${theme.name}: the text is short`, text.length < 400 && /^[\w:+/-]+\.$/.test(text), String(text.length));
  }
  const pack = (data) => `glint-theme:1:${Buffer.from(typeof data === "string" ? data : JSON.stringify(data)).toString("base64").replace(/=+$/, "")}`;
  const good = { n: "x", b: "glint" };
  const broken = { nothing: "", "other text": "hello", "a number": 5, "no theme in it": pack("{}"), "not JSON": pack("{\"n\":"), "null": pack("null"), "a list": pack("[]"), "unknown theme": pack({ ...good, b: "nope" }), "theme is an object": pack({ ...good, b: {} }), "CSS is a number": pack({ ...good, s: 5 }), "too much CSS": pack({ ...good, s: "a".repeat(200001) }), "a huge text": `glint-theme:1:${"A".repeat(400000)}`, "a later version": "glint-theme:2:abcd", "cut off": pack(good).slice(0, -6), "not base64": "glint-theme:1:!!!!" };
  const taken = Object.entries(broken).filter(([, text]) => run("glintThemeUnshare(value)", text) !== null).map(([what]) => what);
  check("what is not a theme is refused", !taken.length, taken.join());
  const cleaned = run("glintThemeUnshare(value)", pack({ n: `  ${"n".repeat(90)}\n`, b: "glint", c: { panel: "red", nope: "#ffffff", text: "#ABC", line: 5 }, extra: 1 }));
  same("only colors that Glint knows come in, and the name is cut", [cleaned.name.length, cleaned.colors], [60, { text: "#aabbcc" }]);
  same("CSS that loads something from the internet is noticed", ["body { background: url(https://x.y/z.png); }", "@import 'a.css';", ".a { background: url( \"//x.y/z\" ) }", ".a { background: url('data:image/svg+xml,x') }", ".a { color: red }", "@\\69 mport 'https://x.y/a.css';", "body { background: \\75 rl(\"https://x.y/a.png\") }", "body { background: \\000075rl(https://x.y/a.png) }", ".a::before { content: '/*' } @import 'a.css'; /* */", ".a { background: u/**/rl(x) image-set('data:image/png,x' 1x, 'https://x.y/a.png' 2x) }", "@\\69\r\nmport 'https://x.y/a.css';", "body { background: \\75\r\nrl(https://x.y/a.png) }", "body { background: image-set(\"data:image/png;base64,AA=\" 99x, \"https://x.y/a.png\" 1x) }", "body { background: image-set('data:image/svg+xml,{;}' 2x, '\\2f/x.y/a.png' 1x) }", "body { background: image-set('ht\\9 tps://x.y/a.png' 1x) }", "body { background: image-set('ht\\\ntps://x.y/a.png' 1x) }", "body { background: url('\\1 https://x.y/a.png') }", "body { background: url('data:image/png;base64,AA=') }"].map((css) => run("glintLoadsFromInternet(value)", css)), [true, true, true, false, false, true, true, true, true, true, true, true, true, true, true, true, true, false]);
  same("words around a code do not matter", ["hey, my theme: ", "`"].map((before) => run("glintThemeUnshare(value)", `${before}${run("glintThemeShare(value)", { name: "x", base: "glint", css: "a{}" })} thanks!`)?.css), ["a{}", "a{}"]);
}
{
  const settings = () => ({ theme: "midnight", theme_presets: [], theme_preset: "", theme_edits: {}, theme_colors: {}, custom_css: "" });
  const steps = (code) => run(`(() => { const s = value, code = "${run("glintBlendCode(value)", { ...anyBlend(), style: "spots" })}"; ${code} })()`, settings());
  same("the builder's change is an unsaved change of the picked theme", steps("glintPresetEdit(s, { base: code }); return [s.theme, glintShownBase(s) === code, s.theme_edits.midnight.base === code, s.theme_presets.length];"), ["midnight", true, true, 0]);
  same("it is still there after a restart", steps("glintPresetEdit(s, { base: code }); const t = JSON.parse(JSON.stringify(s)); glintPresetMigrate(t, 'x'); return [glintShownBase(t) === code, t.theme_presets.length];"), [true, 0]);
  same("Reset all goes back to the theme", steps("glintPresetEdit(s, { base: code, colors: { panel: '#123456' } }); glintPresetReset(s); return [glintShownBase(s), s.theme_edits, s.theme_colors];"), ["midnight", {}, {}]);
  same("saved, it is a preset that can be renamed, copied and deleted", steps("glintPresetEdit(s, { base: code }); const p = glintPresetSave(s, 'Mine', {}); glintPresetRename(s, p.id, 'Yours'); const two = glintPresetCreate(s, 'Yours', p); const out = [glintShownBase(s) === code, two.name, two.base === code, s.theme_edits]; glintPresetDelete(s, two.id); return [...out, s.theme, glintShownBase(s), s.theme_presets.length];"), [true, "Yours 2", true, {}, "glint", "glint", 1]);
  same("a broken code in the settings is dropped", steps("s.theme_edits = { midnight: { colors: {}, base: 'b1.nope' } }; glintPresetMigrate(s, 'x'); return [s.theme_edits, glintShownBase(s)];"), [{}, "midnight"]);
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
