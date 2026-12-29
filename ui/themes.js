"use strict";
const GLINT_W = typeof window !== "undefined" ? window : globalThis;

GLINT_W.GLINT_THEMES = [
  { id: "glint", name: "Glint", vars: {} },
  { id: "midnight", name: "Midnight", vars: { bg: "#05060c", panel: "#090b14", raised: "#0e1120", "raised-2": "#151a2e", line: "#171c30", "line-2": "#272e4c", muted: "#8a90ad", dim: "#565c7a", accent: "#7c8cff", "accent-2": "#a3aeff", "accent-ink": "#070a24" } },
  { id: "abyss", name: "Abyss", vars: { bg: "#000000", panel: "#06070a", raised: "#0c0d11", "raised-2": "#14161c", line: "#15171d", "line-2": "#272b35", muted: "#8a909c", dim: "#565b66", accent: "#5fd4ff", "accent-2": "#9ae4ff", "accent-ink": "#001a24" } },
  { id: "crimson", name: "Crimson", vars: { bg: "#0c0709", panel: "#120a0d", raised: "#190e12", "raised-2": "#22141a", line: "#26161c", "line-2": "#3e242d", muted: "#a58b90", dim: "#6e565b", accent: "#ff5c6c", "accent-2": "#ff8a95", "accent-ink": "#2a0408" } },
  { id: "ember", name: "Ember", vars: { bg: "#0c0906", panel: "#120d09", raised: "#19130d", "raised-2": "#221a12", line: "#261d14", "line-2": "#3e3021", muted: "#a59a8b", dim: "#6e6456", accent: "#ff9a3d", "accent-2": "#ffb870", "accent-ink": "#2a1300" } },
  { id: "gold", name: "Gold", vars: { bg: "#0b0a06", panel: "#110f09", raised: "#18150d", "raised-2": "#211d12", line: "#252014", "line-2": "#3c3521", muted: "#a59f8b", dim: "#6e6956", accent: "#f2c94c", "accent-2": "#f7da80", "accent-ink": "#2a2000" } },
  { id: "emerald", name: "Emerald", vars: { bg: "#060b08", panel: "#09110c", raised: "#0d1812", "raised-2": "#132119", line: "#15251c", "line-2": "#223c2e", muted: "#86a593", dim: "#557060", accent: "#4ade80", "accent-2": "#86efac", "accent-ink": "#03200e" } },
  { id: "lagoon", name: "Lagoon", vars: { bg: "#050b0c", panel: "#081112", raised: "#0c1819", "raised-2": "#122123", line: "#142628", "line-2": "#213d40", muted: "#84a3a5", dim: "#546e70", accent: "#2dd4bf", "accent-2": "#7ee8d9", "accent-ink": "#02201c" } },
  { id: "amethyst", name: "Amethyst", vars: { bg: "#09070d", panel: "#0e0a14", raised: "#140f1c", "raised-2": "#1c1527", line: "#20182c", "line-2": "#342848", muted: "#9a8fae", dim: "#655a78", accent: "#b28cff", "accent-2": "#cdb4ff", "accent-ink": "#170733" } },
  { id: "rose", name: "Rose", vars: { bg: "#0c070a", panel: "#120a0f", raised: "#190e15", "raised-2": "#22141d", line: "#26161f", "line-2": "#3e2434", muted: "#a58b9a", dim: "#6e5664", accent: "#ff7ab8", "accent-2": "#ffa3cf", "accent-ink": "#2a0418" } },
  { id: "nord", name: "Nord", vars: { bg: "#20242d", panel: "#252a34", raised: "#2b313c", "raised-2": "#343b48", line: "#353c49", "line-2": "#465064", text: "#eceff4", muted: "#a3adbf", dim: "#707b90", accent: "#88c0d0", "accent-2": "#a9d6e2", "accent-ink": "#1c2733" } },
  { id: "mono", name: "Mono", vars: { bg: "#0a0a0a", panel: "#101010", raised: "#161616", "raised-2": "#1e1e1e", line: "#202020", "line-2": "#343434", muted: "#9a9a9a", dim: "#666666", accent: "#f2f2f2", "accent-2": "#ffffff", "accent-ink": "#0a0a0a" } },
  { id: "claude", name: "Claude", tip: "a small tribute to Claude for making this possible", vars: { bg: "#1c1b18", panel: "#22211d", raised: "#292723", "raised-2": "#33312c", line: "#35332e", "line-2": "#4c4942", text: "#f4f0e6", muted: "#b3ac9d", dim: "#807a6d", accent: "#d97757", "accent-2": "#eba286", "accent-ink": "#260f06" } },
  { id: "dusk", name: "Dusk", code: "b1.spots.0b0a14.ffb38a.80.55.135.e0672e-78-100-58-90.7a3a8c-22-88-62-95.2f4a9e-12-6-66-95" },
  { id: "tidepool", name: "Tidepool", code: "b1.spots.05100f.7fe3c4.80.55.135.0f7f86-10-14-64-95.2d5fb0-92-20-52-90.4c8f4f-70-100-56-95" },
  { id: "cassis", name: "Cassis", code: "b1.gradient.12080c.ff9a9e.75.50.160.1c1030-20-20-60-85.6d1f3f-60-60-60-85.b8452f-90-90-60-85" },
  { id: "morning", name: "Morning", code: "b1.spots.eaf2fa.2f5fb3.75.55.135.8fc4f2-14-6-70-95.ffffff-46-34-40-80.ffd3b0-84-92-62-95.ffffff-88-22-34-80" },
  { id: "sorbet", name: "Sorbet", code: "b1.gradient.fdf3ee.b83a5e.70.55.140.ffd9b8-20-20-60-85.ffb9c4-60-60-60-85.cfd4ff-90-90-60-85" },
];

const glintPaintsFill = (selector) => ({ selector, reads: "background-color", writes: "background" });
const glintPaintsText = (selector) => ({ selector, reads: "color", writes: "color" });
const glintPaintsBorder = (selector, side) => ({ selector, reads: `border-${side}-color`, writes: "border-color" });

const GLINT_TOKENS = [
  {
    id: "accent", defaultColor: "#62b6f7", derived: ["accent-2", "accent-ink"], alwaysSolid: true,
    row: { name: () => t("Accent") },
    paints: [
      glintPaintsFill(".btn.primary:not(:hover)"),
      glintPaintsFill(".nav-item.active:not(.fcol)"),
      glintPaintsText(".btn.primary:not(:hover)"),
      glintPaintsText(".nav-item.active:not(.fcol)"),
      glintPaintsBorder(".btn.primary", "top"),
    ],
  },
  { id: "accent-2", defaultColor: "#8ccbff" },
  { id: "accent-ink", defaultColor: "#051322" },
  {
    id: "bg", defaultColor: "#070a10",
    row: { name: () => t("Background") },
  },
  {
    id: "panel", defaultColor: "#0a0e16", exactOnlyWherePainted: true,
    row: { name: () => t("Panels") },
    paints: [
      glintPaintsFill(".section"),
      glintPaintsFill(".viewer"),
      glintPaintsFill(".side"),
      glintPaintsFill(".topbar"),
      glintPaintsFill(".statusbar"),
      glintPaintsFill(".row"),
      glintPaintsFill(".field"),
      glintPaintsFill(".chip:not(.active, .ghost, .drop)"),
    ],
  },
  {
    id: "raised", defaultColor: "#0f141e", derived: ["raised-2"], exactOnlyWherePainted: true,
    row: { name: () => t("Buttons and cards") },
    paints: [
      glintPaintsFill(".btn:not(.primary, .on, .solid-danger, :hover)"),
      glintPaintsFill(".card"),
    ],
  },
  { id: "raised-2", defaultColor: "#151b27" },
  {
    id: "line", defaultColor: "#19212f", derived: ["line-2"], exactOnlyWherePainted: true,
    row: { name: () => t("Lines") },
    paints: [
      glintPaintsBorder(".section", "top"),
      glintPaintsBorder(".row", "bottom"),
      glintPaintsBorder(".topbar", "bottom"),
      glintPaintsBorder(".side", "right"),
      glintPaintsBorder(".statusbar", "top"),
      glintPaintsBorder(".card", "top"),
      { ...glintPaintsBorder(".btn:not(.primary, .on, .solid-danger)", "top"), derivedToken: "line-2" },
    ],
  },
  { id: "line-2", defaultColor: "#263043" },
  {
    id: "text", defaultColor: "#e8edf6",
    row: { name: () => t("Text") },
    paints: [
      glintPaintsText(".row .name"),
      glintPaintsText("body"),
      glintPaintsText(".section"),
      glintPaintsText(".section > h2"),
      glintPaintsText(".page-head h1"),
      glintPaintsText(".card:not(.sel) h3"),
      glintPaintsText(".nav-item:not(.active, .ghost)"),
    ],
  },
  {
    id: "muted", defaultColor: "#8591a5", derived: ["dim"],
    row: { name: () => t("Secondary text") },
    paints: [
      glintPaintsText(".row .hint"),
      glintPaintsText(".statusbar"),
      glintPaintsText(".nav-item.ghost"),
    ],
  },
  { id: "dim", defaultColor: "#556073" },
];
const GLINT_HOVERS = [
  { whenPicked: ["accent"], className: "primary", selector: ".btn.primary:hover", backgroundToken: "accent-2", textToken: "accent-ink" },
  { whenPicked: ["raised"], className: "btn", selector: ".btn:not(.primary, .on, .danger, .solid-danger):hover", backgroundToken: "raised-2", textToken: "text" },
  { whenPicked: ["bg", "panel", "raised", "text"], className: "nav-item", selector: ".nav-item:not(.active, .drop):hover", backgroundToken: "raised", textToken: "text" },
];
const GLINT_THEME_VARS = GLINT_TOKENS.map((token) => token.id);
const GLINT_ROW_TOKENS = GLINT_TOKENS.filter((token) => token.row);
const GLINT_BASE_COLORS = Object.fromEntries(GLINT_TOKENS.map((token) => [token.id, token.defaultColor]));
const GLINT_PRESET_VERSION = 2;

function glintHexToRgb(hex) {
  let h = String(hex || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function glintRgbToHex({ r, g, b }) {
  const c = (x) => Math.round(Math.min(255, Math.max(0, +x || 0))).toString(16).padStart(2, "0");
  return "#" + c(r) + c(g) + c(b);
}

function glintNormHex(hex) {
  const rgb = glintHexToRgb(hex);
  return rgb ? glintRgbToHex(rgb) : "";
}

function glintRgbToHsv({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

function glintHsvToRgb({ h, s, v }) {
  h = (((+h || 0) % 360) + 360) % 360;
  s = Math.min(1, Math.max(0, +s || 0));
  v = Math.min(1, Math.max(0, +v || 0));
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function glintLuminance(hex) {
  const rgb = glintHexToRgb(hex) || { r: 0, g: 0, b: 0 };
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

function glintContrast(a, b) {
  const la = glintLuminance(a), lb = glintLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function glintMix(a, b, amount) {
  const x = glintHexToRgb(a) || { r: 0, g: 0, b: 0 }, y = glintHexToRgb(b) || { r: 0, g: 0, b: 0 };
  const k = Math.min(1, Math.max(0, amount));
  return glintRgbToHex({ r: x.r + (y.r - x.r) * k, g: x.g + (y.g - x.g) * k, b: x.b + (y.b - x.b) * k });
}

const glintIsDark = (hex) => glintLuminance(hex) < 0.18;
const glintLift = (hex, amount) => glintMix(hex, glintIsDark(hex) ? "#ffffff" : "#000000", amount);

function glintInkFor(accent) {
  const dark = glintMix(accent, "#000000", 0.86), light = glintMix(accent, "#ffffff", 0.92);
  const best = (a, b) => (glintContrast(a, accent) >= glintContrast(b, accent) ? a : b);
  const tinted = best(dark, light);
  return glintContrast(tinted, accent) >= 4.5 ? tinted : best("#000000", "#ffffff");
}

for (const theme of GLINT_W.GLINT_THEMES) if (theme.code) theme.vars = glintBlendPalette(glintBlendOf(theme.code)).vars;

function glintThemeOf(id) {
  const own = GLINT_W.GLINT_THEMES.find((x) => x.id === id);
  const blend = glintBlendOf(own ? own.code : id);
  if (blend) return { id, name: own?.name || "", blend, vars: own?.vars || glintBlendPalette(blend).vars };
  return own || GLINT_W.GLINT_THEMES[0];
}

function glintThemePalette(id) {
  return { ...GLINT_BASE_COLORS, ...glintThemeOf(id).vars };
}

function glintLookPalette(id, colors) {
  const { blend } = glintThemeOf(id);
  if (blend) return glintBlendPalette(blend, glintCleanColors(colors)).vars;
  const palette = glintThemePalette(id);
  return { ...palette, ...glintDeriveColors(palette, colors) };
}

function glintCleanColors(colors) {
  const out = {};
  if (!colors || typeof colors !== "object") return out;
  for (const [k, v] of Object.entries(colors)) {
    const hex = glintNormHex(v);
    if (GLINT_THEME_VARS.includes(k) && hex) out[k] = hex;
  }
  return out;
}

function glintDeriveColors(palette, colors) {
  const user = glintCleanColors(colors);
  const out = { ...user };
  const has = (v) => v in user;
  const set = (v, value) => { if (!has(v)) out[v] = value; };
  if (has("accent")) {
    set("accent-2", glintMix(user.accent, "#ffffff", 0.3));
    set("accent-ink", glintInkFor(user.accent));
  }
  const bg = user.bg || palette.bg;
  if (has("bg")) {
    set("panel", glintLift(bg, 0.02));
    set("raised", glintLift(bg, 0.045));
    set("raised-2", glintLift(bg, 0.085));
    set("line", glintLift(bg, 0.09));
    set("line-2", glintLift(bg, 0.17));
  }
  if (has("raised")) set("raised-2", glintLift(user.raised, 0.04));
  if (has("line")) set("line-2", glintLift(user.line, 0.08));
  let text = user.text || palette.text;
  if (!has("text") && has("bg") && glintContrast(text, bg) < 4.5) {
    text = glintIsDark(bg) ? "#e8edf6" : "#14171c";
    out.text = text;
  }
  if (has("text") || out.text || has("bg")) {
    set("muted", glintMix(text, bg, 0.4));
    set("dim", glintMix(text, bg, 0.62));
  }
  if (has("muted")) set("dim", glintMix(user.muted, bg, 0.4));
  for (const k of Object.keys(out)) if (palette[k] === out[k] && !has(k)) delete out[k];
  return out;
}

const glintEffectiveColor = (themeId, colors, v) => glintLookPalette(themeId, colors)[v] || "";

function glintColorsCss(themeId, colors) {
  const { blend } = glintThemeOf(themeId), picked = glintCleanColors(colors);
  if (blend) return Object.keys(picked).length ? glintBlendCss(blend, picked) : "";
  const d = glintDeriveColors(glintThemePalette(themeId), colors);
  const vars = GLINT_THEME_VARS.filter((v) => d[v]).map((v) => `--${v}: ${d[v]};`).join(" ");
  return vars ? `:root { ${vars} }` : "";
}

const glintThemeIds = () => GLINT_W.GLINT_THEMES.map((x) => x.id);
const glintBuiltinOk = (id) => (glintThemeIds().includes(id) ? id : "glint");
const glintBaseOk = (id) => (glintBlendOf(id) ? id : glintBuiltinOk(id));

function glintPresetId(s) {
  const taken = new Set((s.theme_presets || []).map((p) => p.id));
  let id;
  do id = "tp-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); while (taken.has(id));
  return id;
}

function glintPresetName(s, name) {
  const base = String(name || "").trim().slice(0, 60) || "Preset";
  const taken = new Set([...GLINT_W.GLINT_THEMES, ...(s.theme_presets || [])].map((p) => String(p.name).toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

function glintPresetActive(s) {
  return (s.theme_preset && (s.theme_presets || []).find((p) => p.id === s.theme_preset)) || null;
}

const glintPresetTileKey = (id) => `p:${id}`;
const glintPickedTileKey = (settings) => (glintPresetActive(settings) ? glintPresetTileKey(settings.theme_preset) : glintBuiltinOk(settings.theme));

const glintPresetLook = (preset) => ({ base: preset.base, colors: glintCleanColors(preset.colors), css: String(preset.css || "") });

function glintSavedLook(settings) {
  const preset = glintPresetActive(settings);
  return preset ? glintPresetLook(preset) : { base: glintBuiltinOk(settings.theme), colors: {}, css: "" };
}

const GLINT_COLOR_REMOVED = "";

function glintColorChanges(savedColors, editedColors) {
  const edited = Object(editedColors), valid = glintCleanColors(edited), changes = {};
  for (const id of Object.keys(edited).filter((key) => GLINT_THEME_VARS.includes(key))) {
    if (!valid[id] && edited[id] !== GLINT_COLOR_REMOVED) continue;
    const before = savedColors[id] || GLINT_COLOR_REMOVED, after = valid[id] || GLINT_COLOR_REMOVED;
    if (after !== before) changes[id] = after;
  }
  return changes;
}

function glintChangesOrNull(saved, edits) {
  const colors = glintColorChanges(saved.colors, edits?.colors);
  const cssChanged = typeof edits?.css === "string" && edits.css !== saved.css;
  const baseChanged = typeof edits?.base === "string" && edits.base !== saved.base && glintBaseOk(edits.base) === edits.base;
  if (!Object.keys(colors).length && !cssChanged && !baseChanged) return null;
  return { colors, ...(cssChanged ? { css: edits.css } : {}), ...(baseChanged ? { base: edits.base } : {}) };
}

const glintUnsavedEdits = (settings) => glintChangesOrNull(glintSavedLook(settings), settings.theme_edits?.[glintPickedTileKey(settings)]);

const glintShownBase = (settings) => glintUnsavedEdits(settings)?.base ?? glintSavedLook(settings).base;

function glintPresetSync(s) {
  if (!glintPresetActive(s)) s.theme_preset = "";
  const saved = glintSavedLook(s), edits = glintUnsavedEdits(s);
  s.theme = saved.base;
  s.theme_colors = glintCleanColors({ ...saved.colors, ...edits?.colors });
  s.custom_css = edits?.css ?? saved.css;
}

function glintPresetCreate(s, name, from) {
  const preset = {
    id: glintPresetId(s),
    name: glintPresetName(s, name),
    v: GLINT_PRESET_VERSION,
    base: glintBaseOk(from && from.base),
    colors: glintCleanColors(from && from.colors),
    css: String((from && from.css) || ""),
    tokens: { ...(from && from.tokens) },
  };
  s.theme_presets = [...(s.theme_presets || []), preset];
  s.theme_preset = preset.id;
  glintPresetSync(s);
  return preset;
}

const glintPresetFromScreen = (s) => ({ base: glintShownBase(s), colors: s.theme_colors, css: s.custom_css });

function glintColorsWithRemovals(allPicked) {
  const colors = glintCleanColors(allPicked);
  return Object.fromEntries(GLINT_THEME_VARS.map((id) => [id, colors[id] || GLINT_COLOR_REMOVED]));
}

function glintPresetEdit(s, patch) {
  const edits = { ...glintUnsavedEdits(s) }, key = glintPickedTileKey(s);
  if ("colors" in patch) edits.colors = glintColorsWithRemovals(patch.colors);
  if ("css" in patch) edits.css = String(patch.css || "");
  if ("base" in patch) edits.base = patch.base;
  const changes = glintChangesOrNull(glintSavedLook(s), edits);
  s.theme_edits = { ...s.theme_edits, [key]: changes };
  if (!changes) delete s.theme_edits[key];
  glintPresetSync(s);
}

function glintDropEdits(settings, tileKey) {
  settings.theme_edits = { ...settings.theme_edits };
  delete settings.theme_edits[tileKey];
}

function glintPresetReset(settings) {
  glintDropEdits(settings, glintPickedTileKey(settings));
  glintPresetSync(settings);
}

function glintPresetSave(settings, name, tokens, replacedId) {
  const look = { ...glintPresetFromScreen(settings), tokens };
  const replaced = (settings.theme_presets || []).find((preset) => preset.id === replacedId);
  glintPresetReset(settings);
  if (!replaced) return glintPresetCreate(settings, name, look);
  Object.assign(replaced, { v: GLINT_PRESET_VERSION, base: glintBaseOk(look.base), colors: glintCleanColors(look.colors), css: look.css, tokens });
  settings.theme_preset = replaced.id;
  glintPresetReset(settings);
  return replaced;
}

function glintPresetPickBuiltin(s, themeId) {
  s.theme = glintBaseOk(themeId);
  s.theme_preset = "";
  glintPresetSync(s);
}

function glintPresetPick(s, id) {
  if (!(s.theme_presets || []).some((p) => p.id === id)) return false;
  s.theme_preset = id;
  glintPresetSync(s);
  return true;
}

function glintPresetRename(s, id, name) {
  const p = (s.theme_presets || []).find((x) => x.id === id);
  if (!p) return "";
  const others = { theme_presets: s.theme_presets.filter((x) => x !== p) };
  p.name = glintPresetName(others, name);
  return p.name;
}

function glintPresetDelete(s, id) {
  const p = (s.theme_presets || []).find((x) => x.id === id);
  if (!p) return false;
  s.theme_presets = s.theme_presets.filter((x) => x !== p);
  glintDropEdits(s, glintPresetTileKey(id));
  if (s.theme_preset === id) { s.theme_preset = ""; s.theme = glintBuiltinOk(p.base); }
  glintPresetSync(s);
  return true;
}

function glintValidEdits(settings) {
  const savedLooks = new Map([
    ...glintThemeIds().map((id) => [id, { base: id, colors: {}, css: "" }]),
    ...settings.theme_presets.map((preset) => [glintPresetTileKey(preset.id), glintPresetLook(preset)]),
  ]);
  const valid = {};
  for (const [tileKey, edits] of Object.entries(Object(settings.theme_edits))) {
    const changes = savedLooks.has(tileKey) && glintChangesOrNull(savedLooks.get(tileKey), edits);
    if (changes) valid[tileKey] = changes;
  }
  return valid;
}

const glintHasImport = (css) => /@import\b/i.test(glintCssPlain(css));

function glintValidPresets(presets) {
  const seen = new Set();
  return (Array.isArray(presets) ? presets : [])
    .filter((preset) => preset && typeof preset === "object" && typeof preset.id === "string" && preset.id && !seen.has(preset.id) && seen.add(preset.id))
    .map((preset) => ({
      id: preset.id,
      name: String(preset.name || "").trim().slice(0, 60) || "Preset",
      v: +preset.v || 1,
      base: glintBaseOk(preset.base),
      colors: glintCleanColors(preset.colors),
      css: String(preset.css || ""),
      tokens: glintCleanTokens(preset.tokens),
    }));
}

const glintColorsAreUnderCss = (preset) => !(preset.v >= 2);

function glintKeepOldLookOnScreen(settings, name) {
  const active = glintPresetActive(settings);
  const look = { base: settings.theme, colors: glintCleanColors(settings.theme_colors), css: String(settings.custom_css || "") };
  if (active) {
    if (glintColorsAreUnderCss(active)) Object.assign(active, look);
    return;
  }
  const customised = Object.keys(look.colors).length || look.css.trim() || glintBuiltinOk(look.base) !== look.base;
  if (customised && !glintUnsavedEdits(settings)) glintPresetCreate(settings, name || "My theme", look).v = 1;
}

function glintMoveColorsIntoCss(preset) {
  if (!preset.css.trim() || !Object.keys(preset.colors).length) return;
  const colorsCss = glintColorsCss(preset.base, preset.colors);
  // CSS ignores an @import that comes after a rule.
  const colorsFirst = glintHasImport(preset.css) ? `@import url("data:text/css,${encodeURIComponent(colorsCss)}");` : colorsCss;
  preset.css = `${colorsFirst}\n${preset.css}`;
  preset.colors = {};
}

function glintPresetMigrate(s, name, tokensOf) {
  const themeState = () => JSON.stringify([s.theme, s.theme_colors, s.custom_css, s.theme_presets, s.theme_preset, s.theme_edits]);
  const before = themeState();
  s.theme_presets = glintValidPresets(s.theme_presets);
  if (typeof s.theme_preset !== "string") s.theme_preset = "";
  s.theme = glintBaseOk(s.theme);
  glintKeepOldLookOnScreen(s, name);
  const outdated = s.theme_presets.filter((preset) => glintColorsAreUnderCss(preset) || !Object.keys(preset.tokens).length);
  for (const preset of outdated) {
    if (glintColorsAreUnderCss(preset)) glintMoveColorsIntoCss(preset);
    preset.v = GLINT_PRESET_VERSION;
  }
  s.theme_edits = glintValidEdits(s);
  if (outdated.length && tokensOf) tokensOf(outdated).forEach((tokens, i) => { outdated[i].tokens = tokens; });
  glintPresetSync(s);
  return themeState() !== before;
}

function glintCleanTokens(tokens) {
  const out = {};
  for (const id of GLINT_THEME_VARS) {
    const token = tokens?.[id], color = token === "transparent" ? token : glintNormHex(token);
    if (color) out[id] = color;
  }
  return out;
}

const glintLoadedSettings = () => { try { return S.settings || null; } catch { return null; } };

let glintLastTheme = "glint";
function glintCurrentColors() {
  const settings = glintLoadedSettings();
  if (settings) return settings.theme_colors || {};
  try { return JSON.parse(localStorage.getItem("glint.colors") || "{}") || {}; } catch { return {}; }
}

function glintCssCorners() {
  const settings = glintLoadedSettings();
  if (settings) return !!settings.css_corners;
  try { return localStorage.getItem("glint.corners") === "1"; } catch { return false; }
}

const GLINT_GUARD_WHILE_DRAGGING_MS = 250;
let glintGuardTimer = 0, glintDraggedColors = null;

function glintGuard(colors) {
  clearTimeout(glintGuardTimer);
  glintGuardTimer = 0;
  const customCss = document.getElementById("custom-css")?.textContent.trim();
  const isBlend = !!glintThemeOf(glintLastTheme).blend;
  const customised = !!customCss || isBlend || Object.keys(colors || {}).length > 0;
  const areFittedAlready = isBlend && !customCss;
  const pickedExceptAccent = areFittedAlready ? [] : GLINT_ROW_TOKENS.map((token) => token.id).filter((id) => id !== "accent" && colors?.[id]);
  glintReadable(customised, glintCssCorners(), pickedExceptAccent.length ? pickedExceptAccent : null, isBlend);
  if (typeof wnColorLabels === "function") wnColorLabels();
}

const GLINT_SHEETS_WEAKEST_FIRST = ["theme-css", "colors-css", "custom-css", "edits-css", "readable-css", "tile-css"];

function glintAddSheets() {
  const sheets = GLINT_SHEETS_WEAKEST_FIRST.map((id) => document.getElementById(id) || Object.assign(document.createElement("style"), { id }));
  document.head.append(...sheets);
  new MutationObserver(glintSheetsLast).observe(document.head, { childList: true });
}

function glintSheet(id) {
  if (!document.getElementById("theme-css")) glintAddSheets();
  return document.getElementById(id);
}

// Chromium parses a style tag again when it is moved or its text is set: its @import loads again and rules a script added are lost.
function glintSheetsLast() {
  const later = [...document.head.querySelectorAll('#theme-css ~ :is(style, link[rel~="stylesheet"])')].filter((el) => !GLINT_SHEETS_WEAKEST_FIRST.includes(el.id));
  if (!later.length) return;
  const own = GLINT_SHEETS_WEAKEST_FIRST.map(glintSheet);
  const filledByScript = (el) => el.localName === "style" && !el.textContent && el.sheet?.cssRules.length > 0;
  const moveOthers = glintHasImport(glintSheet("custom-css").textContent) && !later.some(filledByScript);
  if (moveOthers) own[0].before(...later);
  else document.head.append(...own);
}

const glintImportsAreHere = (sheet) => [...(sheet?.cssRules || [])].every((rule) => !("styleSheet" in rule) || rule.styleSheet);
let glintCssArrived = true;
const glintCssIsLoading = () => !glintCssArrived && glintHasImport(document.getElementById("custom-css")?.textContent || "");

function glintPutLook(textBySheet) {
  for (const [id, text] of Object.entries(textBySheet)) {
    const el = glintSheet(id);
    if (el.textContent === text) continue;
    if (id === "custom-css") glintCssArrived = false;
    el.textContent = text;
  }
  glintSheetsLast();
}

function glintLookIsNotMigrated(settings) {
  const active = glintPresetActive(settings);
  return active ? glintColorsAreUnderCss(active) : !glintUnsavedEdits(settings);
}

const glintThemeCss = (theme) => {
  if (theme.blend) return glintBlendCss(theme.blend);
  const vars = GLINT_THEME_VARS.filter((v) => theme.vars[v]).map((v) => `--${v}: ${theme.vars[v]};`).join(" ");
  return vars ? `:root { ${vars} }` : "";
};

function glintCurrentEditsCss(themeId, colors, css) {
  const settings = glintLoadedSettings();
  if (settings) {
    try { return glintLookIsNotMigrated(settings) ? "" : glintEditsCss(themeId, colors, css); } catch (e) { console.error("Glint: the colors could not be put over the CSS", e); }
  }
  try { return localStorage.getItem("glint.edits") || ""; } catch { return ""; }
}

function glintStoreLookForLibraryWindow(themeId, colors, css, edits) {
  try {
    localStorage.setItem("glint.edits", edits);
    localStorage.setItem("glint.theme", themeId);
    localStorage.setItem("glint.css", css);
    localStorage.setItem("glint.colors", JSON.stringify(colors));
    localStorage.setItem("glint.corners", glintCssCorners() ? "1" : "0");
  } catch {}
}

GLINT_W.applyGlintTheme = (id, css, colors) => {
  const settings = glintLoadedSettings();
  const theme = glintThemeOf(settings && id === settings.theme ? glintShownBase(settings) : id);
  glintLastTheme = theme.id;
  if (colors === undefined || colors === null) colors = glintCurrentColors();
  colors = glintCleanColors(colors);
  css ||= "";
  const edits = glintCurrentEditsCss(theme.id, colors, css);
  glintPutLook({ "theme-css": glintThemeCss(theme), "colors-css": glintColorsCss(theme.id, colors), "custom-css": css, "edits-css": edits });
  if (settings) glintStoreLookForLibraryWindow(theme.id, colors, css, edits);
  glintGuard(colors);
};

GLINT_W.glintPreviewTheme = (id, colors) => {
  const theme = glintThemeOf(id), themeSheet = document.getElementById("theme-css");
  glintLastTheme = theme.id;
  if (themeSheet) themeSheet.textContent = glintThemeCss(theme);
  GLINT_W.glintPreviewColors(colors);
};

GLINT_W.glintPreviewColors = (colors) => {
  const colorsSheet = document.getElementById("colors-css"), editsSheet = document.getElementById("edits-css");
  const css = document.getElementById("custom-css")?.textContent || "";
  if (colorsSheet) colorsSheet.textContent = glintColorsCss(glintLastTheme, colors);
  if (editsSheet) editsSheet.textContent = glintEditsCss(glintLastTheme, glintCleanColors(colors), css);
  glintDraggedColors = colors;
  glintGuardTimer ||= setTimeout(() => glintGuard(glintDraggedColors), GLINT_GUARD_WHILE_DRAGGING_MS);
};

if (typeof document !== "undefined") {
  document.addEventListener("load", (e) => { if (e.target.id === "custom-css") glintCssArrived = glintImportsAreHere(e.target.sheet); }, true);
  document.addEventListener("error", (e) => { if (e.target.id === "custom-css") glintCssArrived = true; }, true);
  document.addEventListener("load", (e) => {
    if (e.target.id === "custom-css" && glintHasImport(e.target.textContent)) glintGuard(glintCurrentColors());
  }, true);
  try { GLINT_W.applyGlintTheme(localStorage.getItem("glint.theme") || "glint", localStorage.getItem("glint.css") || ""); } catch {}
  if (!document.body) document.addEventListener("DOMContentLoaded", () => glintGuard(glintCurrentColors()), { once: true });
}
