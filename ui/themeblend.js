"use strict";

const BLEND_STYLES = ["solid", "gradient", "spots"];
const BLEND_MIN_SPOTS = 2, BLEND_MAX_SPOTS = 5;
const BLEND_CODE_START = "b1";
const BLEND_LIMITS = { strength: [0, 100], clear: [0, 100], angle: [0, 359] };
const BLEND_SPOT_LIMITS = { x: [0, 100], y: [0, 100], size: [15, 100], soft: [0, 100] };
const BLEND_PLACES = [{ x: 14, y: 12 }, { x: 88, y: 84 }, { x: 84, y: 10 }, { x: 18, y: 90 }, { x: 52, y: 48 }];
const BLEND_TEXT_CONTRAST = 6.5, BLEND_LEAST_CONTRAST = 4.65;
const BLEND_KEY_CAP_LIFT = 0.14;
const BLEND_STATUS_COLORS = { danger: "#f2777a", ok: "#5fd39a", warn: "#f0c060" };
const BLEND_FADE = [[0, 1], [0.25, 0.84], [0.5, 0.5], [0.75, 0.16], [1, 0]];
const BLEND_RATIO = 1.6;

const blendLimit = (value, [min, max]) => Math.round(Math.min(max, Math.max(min, value)));
const blendNumber = (text) => (/^\d{1,3}$/.test(text) ? +text : NaN);
const blendColor = (text) => (/^[0-9a-f]{6}$/.test(text) ? `#${text}` : "");

function blendCleanSpot(spot) {
  const out = { color: glintNormHex(spot?.color) };
  for (const [key, limits] of Object.entries(BLEND_SPOT_LIMITS)) out[key] = blendLimit(+spot?.[key], limits);
  return out.color && Object.values(out).every((value) => value === value) ? out : null;
}

function glintBlendClean(blend) {
  const spots = (Array.isArray(blend?.spots) ? blend.spots : []).slice(0, BLEND_MAX_SPOTS).map(blendCleanSpot);
  const out = { style: blend?.style, ground: glintNormHex(blend?.ground), accent: glintNormHex(blend?.accent) };
  for (const [key, limits] of Object.entries(BLEND_LIMITS)) out[key] = blendLimit(+blend?.[key], limits);
  out.spots = spots;
  const isWhole = BLEND_STYLES.includes(out.style) && out.ground && out.accent && !spots.includes(null)
    && Object.keys(BLEND_LIMITS).every((key) => out[key] === out[key]) && (out.style === "solid" || spots.length >= BLEND_MIN_SPOTS);
  return isWhole ? out : null;
}

function glintBlendCode(blend) {
  const { style, ground, accent, strength, clear, angle, spots } = glintBlendClean(blend);
  const spotCodes = spots.map(({ color, x, y, size, soft }) => [color.slice(1), x, y, size, soft].join("-"));
  return [BLEND_CODE_START, style, ground.slice(1), accent.slice(1), strength, clear, angle, ...spotCodes].join(".");
}

function blendParse(code) {
  const [start, style, ground, accent, strength, clear, angle, ...spots] = code.split(".");
  if (start !== BLEND_CODE_START || spots.length > BLEND_MAX_SPOTS) return null;
  const parsed = glintBlendClean({
    style, ground: blendColor(ground), accent: blendColor(accent),
    strength: blendNumber(strength), clear: blendNumber(clear), angle: blendNumber(angle),
    spots: spots.map((text) => {
      const [color, ...numbers] = text.split("-"), [x, y, size, soft] = numbers.map(blendNumber);
      return numbers.length === 4 ? { color: blendColor(color), x, y, size, soft } : null;
    }),
  });
  return parsed && glintBlendCode(parsed) === code ? parsed : null;
}

const BLEND_MOST_CACHED = 60;
const blendCache = new Map();
function blendCached(key, make) {
  if (blendCache.has(key)) return blendCache.get(key);
  if (blendCache.size >= BLEND_MOST_CACHED) blendCache.delete(blendCache.keys().next().value);
  const value = make();
  blendCache.set(key, value);
  return value;
}

function glintBlendOf(themeId) {
  if (typeof themeId !== "string" || !themeId.startsWith(`${BLEND_CODE_START}.`) || themeId.length > 200) return null;
  return blendCached(themeId, () => blendParse(themeId));
}

function blendNudge(color, towards, grounds, minContrast) {
  for (let k = 0; k < 1; k += 0.05) {
    const mixed = glintMix(color, towards, k);
    if (grounds.every((ground) => glintContrast(mixed, ground) >= minContrast)) return mixed;
  }
  return towards;
}

function blendShownColor(color, ground, text, minContrast, strength) {
  let share = 1;
  while (share > 0 && glintContrast(text, glintMix(ground, color, share)) < minContrast) share -= 0.02;
  return glintMix(ground, color, Math.max(0, share) * strength);
}

function blendPairs(colors) {
  return colors.flatMap((a, i) => colors.slice(i + 1).flatMap((b) => [0.25, 0.5, 0.75].map((k) => glintMix(a, b, k))));
}

function blendShownColors(blend, ground, text) {
  if (blend.style === "solid") return [];
  const minContrast = Math.min(BLEND_TEXT_CONTRAST, glintContrast(text, ground));
  const colors = blend.spots.map((spot) => blendShownColor(spot.color, ground, text, minContrast, blend.strength / 100));
  const minWhereMixed = Math.max(BLEND_LEAST_CONTRAST, minContrast * 0.95);
  for (let faded = 0; faded < 1; faded += 0.05) {
    const shown = colors.map((color) => glintMix(color, ground, faded));
    if (blendPairs([...shown, ground]).every((color) => glintContrast(text, color) >= minWhereMixed)) return shown;
  }
  return colors.map(() => ground);
}

const blendRgba = (hex, alpha) => { const { r, g, b } = glintHexToRgb(hex); return `rgba(${r}, ${g}, ${b}, ${+alpha.toFixed(3)})`; };

function blendSpotImage({ x, y, size, soft }, color) {
  const plateau = (1 - soft / 100) * 0.9;
  const stops = BLEND_FADE.map(([at, alpha]) => `${blendRgba(color, alpha)} ${+((plateau + (1 - plateau) * at) * 100).toFixed(1)}%`);
  return `radial-gradient(${size}% ${+(size * BLEND_RATIO).toFixed(1)}% at ${x}% ${y}%, ${blendRgba(color, 1)} 0%, ${stops.join(", ")})`;
}

function blendImage(blend, shown) {
  if (blend.style === "gradient") return `linear-gradient(${blend.angle}deg, ${shown.join(", ")})`;
  return shown.map((color, index) => blendSpotImage(blend.spots[index], color)).reverse().join(", ");
}

function blendInk(ground) {
  const [soft, strong] = glintContrast("#ffffff", ground) >= glintContrast("#000000", ground) ? ["#e8edf6", "#ffffff"] : ["#14171c", "#000000"];
  return blendNudge(soft, strong, [ground], 7);
}

const blendIsLight = (ground) => glintContrast("#000000", ground) > glintContrast("#ffffff", ground);

function blendAccent(color, text, under, isLight) {
  const { h, s } = glintRgbToHsv(glintHexToRgb(color));
  const deep = isLight && s > 0.1 ? blendHueColor(h, 1, 0.25) : text;
  return blendNudge(blendNudge(color, deep, under, isLight ? 4.6 : 3.1), text, under, 3.1);
}

function blendFills(ground, text, picked, isLight, behind) {
  const lift = isLight ? { panel: 0.72, raised: 0.94 } : { panel: 0.025, raised: 0.06 };
  const awayFromText = isLight ? "#ffffff" : "#000000", canHoldText = (color, needed) => glintContrast(text, color) >= needed;
  const holdsKeyCaps = (color) => canHoldText(glintMix(color, "#ffffff", BLEND_KEY_CAP_LIFT), 4.55);
  const own = (towards, share) => {
    const color = glintMix(ground, towards, share);
    return canHoldText(color, 4.7) ? color : glintMix(ground, awayFromText, share);
  };
  const holdsTextOver = (color) => [color, ...behind.flatMap((other) => blendPairs([color, other]))].every((mixed) => canHoldText(mixed, Math.min(5, glintContrast(text, ground))));
  const fit = (color, holds = holdsTextOver) => {
    for (let k = 0; k < 1; k += 0.05) if (holds(glintMix(color, ground, k))) return glintMix(color, ground, k);
    return ground;
  };
  const hovered = picked.raised ? glintLift(picked.raised, 0.06) : own(isLight ? "#000000" : "#ffffff", isLight ? 0.05 : 0.11);
  return {
    panel: picked.panel ? fit(picked.panel) : own("#ffffff", lift.panel),
    raised: picked.raised ? fit(picked.raised) : own("#ffffff", lift.raised),
    "raised-2": fit(hovered, (color) => holdsTextOver(color) && holdsKeyCaps(color)),
  };
}

function blendTexts(ground, ink, picked, under) {
  const text = picked.text ? blendNudge(picked.text, ink, under, 4.7) : ink;
  const muted = blendNudge(picked.muted || glintMix(text, ground, 0.36), ink, under, 4.7);
  return { text, muted, dim: blendNudge(picked.muted ? glintMix(muted, ground, 0.3) : glintMix(text, ground, 0.55), ink, under, 4.2) };
}

function blendLines(ground, ink, picked, isLight) {
  if (picked.line) return { line: picked.line, "line-2": glintLift(picked.line, 0.08) };
  return { line: glintMix(ground, ink, isLight ? 0.13 : 0.1), "line-2": glintMix(ground, ink, isLight ? 0.22 : 0.18) };
}

function blendPaintedVars(blend, vars, ink, picked) {
  if (blend.style === "solid") return vars;
  const clear = blend.clear / 100;
  return {
    ...vars,
    panel: blendRgba(vars.panel, 1 - clear), raised: blendRgba(vars.raised, 1 - clear * 0.7), "raised-2": blendRgba(vars["raised-2"], 1 - clear * 0.6),
    ...(picked.line ? {} : { line: blendRgba(ink, 0.12), "line-2": blendRgba(ink, 0.2) }),
  };
}

function blendMakePalette(blend, picked) {
  const ground = picked.bg || blend.ground, isLight = blendIsLight(ground), ink = blendInk(ground);
  const shown = blendShownColors(blend, ground, ink), image = shown.length ? blendImage(blend, shown) : "";
  const behind = [...(blend.style === "gradient" ? [] : [ground]), ...shown];
  const fills = blendFills(ground, ink, picked, isLight, behind);
  const showingThrough = Object.values(fills).flatMap((fill) => behind.flatMap((color) => blendPairs([fill, color])));
  const under = [...behind, ...Object.values(fills), ...showingThrough];
  const accent = blendAccent(picked.accent || blend.accent, ink, under, isLight), accentInk = glintInkFor(accent);
  const vars = {
    bg: ground, ...fills, ...blendLines(ground, ink, picked, isLight), ...blendTexts(ground, ink, picked, under),
    accent, "accent-2": glintMix(accent, glintIsDark(accentInk) ? "#ffffff" : "#000000", isLight ? 0.18 : 0.3), "accent-ink": accentInk,
  };
  const status = Object.fromEntries(Object.entries(BLEND_STATUS_COLORS).map(([id, color]) => [id, blendNudge(color, ink, under, 4.7)]));
  return { vars, painted: blendPaintedVars(blend, vars, ink, picked), status, image, isLight };
}

function glintBlendPalette(blend, picked = {}) {
  return blendCached(`${glintBlendCode(blend)} ${JSON.stringify(picked)}`, () => blendMakePalette(blend, picked));
}

function glintBlendCss(blend, picked = {}) {
  const { vars, painted, status, image, isLight } = glintBlendPalette(blend, picked);
  const root = `:root { ${Object.entries({ ...painted, ...status }).map(([id, color]) => `--${id}: ${color};`).join(" ")} }`;
  const goldOnLight = isLight ? [".wn-gold .wn-ver { color: var(--text); }"] : [];
  if (!image) return [root, ...goldOnLight].join("\n");
  return [
    root, ...goldOnLight,
    `body, .viewer:where(.editing) { background: ${image}, var(--bg); }`,
    `.viewer:where(:not(.editing)), .pl-card, .pl-list { --panel: ${vars.panel}; }`,
    `:is(.tl-ruler, .tl-corner, .ws-tabs, .e-fx-cats, .e-export) { --panel: ${vars.panel}; }`,
    "#view, .lw-view { will-change: scroll-position; }",
    "::-webkit-scrollbar-thumb { border-color: transparent; background-clip: padding-box; }",
  ].join("\n");
}

const blendHueColor = (h, s, v) => glintRgbToHex(glintHsvToRgb({ h, s, v }));

function glintBlendGround(color, light) {
  const { h, s } = glintRgbToHsv(glintHexToRgb(color)), tint = s > 0.08 ? 1 : 0;
  return light ? blendHueColor(h, 0.035 * tint, 0.965) : blendHueColor(h, 0.4 * tint, 0.07);
}

function glintBlendFrom({ ground, accent }) {
  const { h, s } = glintRgbToHsv(glintHexToRgb(accent)), light = blendIsLight(ground);
  const hue = (turn) => blendHueColor(h + turn, Math.max(0.35, s * 0.9) * (light ? 0.6 : 1), light ? 0.95 : 0.8);
  const spots = [0, 45, -50].map((turn, i) => ({ color: s < 0.08 ? glintMix(accent, ground, i * 0.3) : hue(turn), ...BLEND_PLACES[i], size: 60, soft: 85 }));
  return glintBlendClean({ style: "solid", ground, accent, strength: 65, clear: 45, angle: 135, spots });
}

function glintBlendAddSpot(blend) {
  if (blend.spots.length >= BLEND_MAX_SPOTS) return blend;
  const taken = (place) => blend.spots.some((spot) => Math.hypot(spot.x - place.x, spot.y - place.y) < 25);
  const place = BLEND_PLACES.find((candidate) => !taken(candidate)) || BLEND_PLACES[blend.spots.length];
  const { h, s, v } = glintRgbToHsv(glintHexToRgb(blend.spots.at(-1).color));
  return { ...blend, spots: [...blend.spots, { color: blendHueColor(h + 35, s, v), ...place, size: 50, soft: 85 }] };
}

const BLEND_HUE_PLANS = [[0, 28, -32], [0, 40, 80], [0, -35, 165], [0, 25, 190, 50], [0, -28, 24, 150]];

function glintBlendSurprise(blend, random = Math.random) {
  const between = (min, max) => min + (max - min) * random(), pickOne = (list) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  const light = blendIsLight(blend.ground), h = between(0, 360), turns = pickOne(BLEND_HUE_PLANS);
  const color = (turn) => (light ? blendHueColor(h + turn, between(0.28, 0.5), between(0.93, 1)) : blendHueColor(h + turn, between(0.55, 0.85), between(0.6, 0.9)));
  const places = [...BLEND_PLACES].sort(() => random() - 0.5);
  const near = (value) => value + between(-12, 12);
  const spots = turns.map((turn, i) => ({ color: color(turn), x: near(places[i].x), y: near(places[i].y), size: between(42, 78), soft: between(70, 100) }));
  const accent = light ? blendHueColor(h + turns.at(-1), between(0.7, 0.9), between(0.5, 0.7)) : blendHueColor(h + turns.at(-1), between(0.35, 0.6), 1);
  return glintBlendClean({
    style: pickOne(["spots", "spots", "gradient"]), ground: glintBlendGround(spots[0].color, light), accent,
    strength: between(55, 85), clear: between(40, 70), angle: pickOne([45, 90, 135, 160, 180, 225]), spots,
  });
}

const SHARE_START = "glint-theme:1:";
const SHARE_MOST_CSS = 200000, SHARE_MOST_TEXT = 400000;

function glintThemeShare({ name, base, colors, css }) {
  const json = JSON.stringify({ n: name, b: base, ...(Object.keys(colors || {}).length ? { c: colors } : {}), ...(css ? { s: css } : {}) });
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `${SHARE_START}${btoa(binary).replace(/=+$/, "")}.`;
}

function glintThemeUnshare(text) {
  if (typeof text !== "string" || text.length > SHARE_MOST_TEXT) return null;
  const found = /glint-theme:1:([A-Za-z0-9+/\s]+)/.exec(text);
  if (!found) return null;
  try {
    const bytes = Uint8Array.from(atob(found[1].replace(/\s/g, "")), (char) => char.charCodeAt(0));
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const css = data.s === undefined ? "" : data.s;
    if (typeof data.b !== "string" || glintBaseOk(data.b) !== data.b || typeof css !== "string" || css.length > SHARE_MOST_CSS) return null;
    return { name: String(data.n || "").replace(/\s+/g, " ").trim().slice(0, 60), base: data.b, colors: glintCleanColors(data.c), css };
  } catch { return null; }
}

const glintCssPlain = (css) => String(css).replace(/\r\n?|\f/g, "\n").replace(/\\(?:([0-9a-f]{1,6})[ \t\n]?|([^\n]))/gi, (_, hex, char) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16) || 0xfffd, 0x10ffff)) : char));
const CSS_LOADS = /@import\b|image-set\(|(?:url|src)\(\s*["']?\s*(?!data:)[^\s)"']/i;
const glintLoadsFromInternet = (css) => {
  const plain = glintCssPlain(css);
  return CSS_LOADS.test(plain) || CSS_LOADS.test(plain.replace(/\/\*[\s\S]*?\*\//g, ""));
};
