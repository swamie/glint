"use strict";

const RD_SURFACES = ["body", ".topbar", ".side", ".statusbar", "#view", ".section", ".card", ".menu", ".viewer:not(.editing)", ".viewer.editing"];
const RD_PARTS_SAMPLE = `<button class="btn"></button><button class="btn primary"></button><button class="chip"></button><button class="chip ghost"></button><button class="chip active"></button>
  <button class="nav-item"></button><button class="nav-item ghost"></button><button class="nav-item active"></button><input class="field">
  <div class="page-head"><h1></h1></div><h2></h2><h3></h3><div class="row"><div class="name"></div><div class="hint"></div></div>`;
const RD_PARTS = [
  { selector: ".btn.primary", textToken: "accent-ink", contrastWhenPicked: 3 },
  { selector: ".chip.active:not(.fcol)", textToken: "accent-ink", contrastWhenPicked: 3 },
  { selector: ".nav-item.active:not(.fcol)", textToken: "accent-ink", contrastWhenPicked: 3 },
  { selector: ".btn:not(.primary, .on, .solid-danger)", textToken: "text", contrastWhenPicked: 4.5 },
  { selector: ".chip:not(.active, .ghost)", textToken: "muted", contrastWhenPicked: 4.5 },
  { selector: ".chip.ghost", textToken: "muted", contrastWhenPicked: 4.5 },
  { selector: ".nav-item:not(.active, .ghost)", textToken: "text", contrastWhenPicked: 4.5 },
  { selector: ".nav-item.ghost", textToken: "muted", contrastWhenPicked: 4.5 },
];
const RD_PARTS_ONLY_WHEN_PICKED = [
  { selector: ".field", textToken: "text", contrastWhenPicked: 4.5 },
  { selector: ".row .name", textToken: "text", contrastWhenPicked: 4.5 },
  { selector: ".row .hint", textToken: "muted", contrastWhenPicked: 4.5 },
  { selector: ".page-head h1", textToken: "text", contrastWhenPicked: 3 },
  { selector: ".section > h2", textToken: "text", contrastWhenPicked: 3 },
  { selector: ".card:not(.sel) h3", textToken: "text", contrastWhenPicked: 3 },
];
const RD_PART_CONTRAST_WHEN_UNPICKED = 3;
const RD_FILLED_PARTS = ".btn:not(.primary), .chip:not(.active, .ghost), .field";
const RD_NEUTRALS = ["panel", "raised", "raised-2", "line", "line-2"];
const RD_FILLS = ["panel", "raised", "raised-2"];
const RD_MIN = { muted: 4.5, dim: 2.8, danger: 4, ok: 4, warn: 4 };
const RD_COLOR = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-f]{3,8}/gi;
const RD_COMPUTED_RGB = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/;
const RD_COMPUTED_SRGB = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/;
const RD_PASSING_STATE_CLASSES = ["sel", "sess", "sj-flash"];
const RD_NO_MOTION_CSS = "*, ::before, ::after { transition: none !important; } [data-rd-stand-in], [data-rd-stand-in] * { animation: none !important; }";
const RD_SHEETS_WITH_PICKS = ["colors-css", "edits-css", "readable-css"];
const RD_KEY_CAP_LIFT = 0.14;
const RD_CONTRAST_LOST_ON_TINTS = 0.5;
const RD = {
  pending: [], css: "", watch: null, pixel: null,
  isBlend: false, grounds: new Map(), picked: null, pickedInks: null, rootAccent: {}, accentIsShaded: false,
  failedSurfaces: new Set(), loggedErrors: new Set(),
};

function rdParseComputedColor(css) {
  const rgb = RD_COMPUTED_RGB.exec(css);
  if (rgb) {
    const [, r, g, b, a = 1] = rgb;
    return { r: +r, g: +g, b: +b, a: +a };
  }
  const srgb = RD_COMPUTED_SRGB.exec(css);
  if (!srgb) return null;
  const [, r, g, b, a = 1] = srgb;
  return { r: r * 255, g: g * 255, b: b * 255, a: +a };
}

function glintCssColor(css) {
  // A canvas stores colors multiplied by their alpha, so a nearly clear one loses its hue there.
  const parsed = rdParseComputedColor(css);
  if (parsed) return parsed;
  const g = (RD.pixel ||= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true }));
  g.clearRect(0, 0, 1, 1);
  g.fillStyle = "#000";
  g.fillStyle = css;
  g.fillRect(0, 0, 1, 1);
  const [r, g2, b, a] = g.getImageData(0, 0, 1, 1).data;
  return { r, g: g2, b, a: a / 255 };
}

const glintOver = (color, hex) => glintMix(hex, glintRgbToHex(color), color.a);

const glintLayers = (backgroundImage) => backgroundImage.split(/,\s*(?=(?:[a-z-]+-gradient|url|image-set|cross-fade|element|paint)\(|none)/);

const glintColorsIn = (image) => image.match(RD_COLOR) || [];
const glintHasPicture = (image) => /(?:url|image-set|cross-fade|element|paint)\(/i.test(image);

function glintGroundsOver(grounds, image) {
  for (const layer of image ? glintLayers(image).reverse() : []) {
    const layerColors = (glintHasPicture(layer) ? ["#000", "#fff"] : glintColorsIn(layer)).map(glintCssColor);
    const blended = layerColors.flatMap((color) => grounds.map((ground) => glintOver(color, ground)));
    const coversTile = /(?:cover|\))$/.test(layer);
    const byLuminance = [...blended, ...(coversTile ? [] : grounds)].sort((a, b) => glintLuminance(a) - glintLuminance(b));
    if (byLuminance.length) grounds = [byLuminance[0], byLuminance.at(-1)];
  }
  return grounds;
}

function rdGradient(image) {
  const stops = (image.match(RD_COLOR) || []).map(glintCssColor);
  if (!stops.length || image.startsWith("url(") || stops.some((c) => c.a < 0.05)) return null;
  const mean = (k) => stops.reduce((n, c) => n + c[k], 0) / stops.length;
  return { r: mean("r"), g: mean("g"), b: mean("b"), a: mean("a") };
}

function rdGroundsOverImage(grounds, image) {
  const key = `${grounds} ${image}`;
  if (!RD.grounds.has(key)) RD.grounds.set(key, glintGroundsOver(grounds, image));
  return RD.grounds.get(key);
}

function rdBackdropOverSpots(el) {
  let grounds = ["#000000"];
  const above = [];
  for (let n = el; n; n = n.parentElement) above.push(getComputedStyle(n));
  for (const { backgroundColor, backgroundImage } of above.reverse().filter(({ display }) => display !== "contents")) {
    const color = glintCssColor(backgroundColor), image = backgroundImage === "none" ? "" : backgroundImage;
    grounds = [...new Set(grounds.map((ground) => glintOver(color, ground)))];
    if (image) grounds = rdGroundsOverImage(grounds, image);
  }
  return rdHardestGround(glintRgbToHex(glintCssColor(getComputedStyle(el).color)), grounds);
}

function glintBackdrop(el) {
  if (RD.isBlend && el.ownerDocument === document) return rdBackdropOverSpots(el);
  const layers = [];
  for (let n = el; n && !layers.some((c) => c.a >= 1); n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (cs.backgroundImage !== "none") layers.push(...glintLayers(cs.backgroundImage).map(rdGradient).filter(Boolean));
    layers.push(glintCssColor(cs.backgroundColor));
  }
  return layers.reduceRight((under, c) => glintOver(c, under), "#000000");
}

const rdInk = (bg) => (glintContrast("#e8edf6", bg) >= glintContrast("#14171c", bg) ? "#e8edf6" : "#14171c");

const rdShadeAwayFrom = (text, ground, amount) => glintMix(ground, glintIsDark(text) ? "#ffffff" : "#000000", amount);

function rdNudge(color, text, bg, min) {
  for (let k = 0; k < 1; k += 0.1) if (glintContrast(glintMix(color, text, k), bg) >= min) return glintMix(color, text, k);
  return text;
}

const rdColorVar = (style, token) => glintCssColor(style.getPropertyValue(`--${token}`));

function rdVarsOver(ground, el, tokens) {
  const style = getComputedStyle(el);
  return Object.fromEntries(tokens.map((token) => [token, glintOver(rdColorVar(style, token), ground)]));
}

function rdTextFix(current, ground) {
  if (glintContrast(current.text, ground) >= 4.5) return {};
  const picked = RD.pickedInks?.text;
  return { text: picked && glintContrast(picked, ground) >= 4.5 ? picked : rdInk(ground) };
}

function rdKeyCapFix(text, current, ground) {
  const keyCap = glintMix(current["raised-2"], "#ffffff", RD_KEY_CAP_LIFT);
  return glintContrast(text, keyCap) < 4.5 ? { "raised-2": rdShadeAwayFrom(text, ground, 0.2) } : {};
}

function rdNeutralFixes(text, current, ground, unpickedNeutrals) {
  const minContrast = RD.picked ? 5 : 4.5;
  const isReadableOn = (fill) => glintContrast(text, fill) >= minContrast;
  const areReadableOn = (neutrals) => RD_FILLS.every((token) => isReadableOn(neutrals[token]));
  if (areReadableOn(current)) return {};
  if (unpickedNeutrals && areReadableOn(unpickedNeutrals)) return unpickedNeutrals;
  const derived = { ...current, ...glintDeriveColors({ ...current, text }, { bg: ground }) };
  const isTooCloseToText = (token) => RD_FILLS.includes(token) && !isReadableOn(derived[token]);
  return Object.fromEntries(RD_NEUTRALS.map((token) => [token, isTooCloseToText(token) ? rdShadeAwayFrom(text, ground, 0.12) : derived[token]]));
}

function rdSofterTextFixes(text, current, ground, extraContrast) {
  const mutedIsPicked = RD.picked?.includes("muted"), fixes = {};
  for (const [token, contrast] of Object.entries(RD_MIN)) {
    const wanted = (mutedIsPicked && RD.pickedInks[token]) || current[token];
    const minContrast = (RD.picked ? Math.max(3, contrast) : contrast) + extraContrast;
    const readable = rdNudge(wanted, text, ground, minContrast);
    if (readable !== current[token]) fixes[token] = readable;
  }
  return fixes;
}

function rdAccentFixes(text, current, ground) {
  const [accent, lighterAccent] = ["accent", "accent-2"].map((token) => rdNudge(RD.rootAccent[token], text, ground, 3));
  if (accent === current.accent) return {};
  RD.accentIsShaded = true;
  const ink = accent === RD.rootAccent.accent ? RD.rootAccent["accent-ink"] : glintInkFor(accent);
  return { accent, "accent-2": lighterAccent, "accent-ink": ink };
}

const rdHardestGround = (text, grounds) => grounds.reduce((hardest, ground) => (glintContrast(text, ground) < glintContrast(text, hardest) ? ground : hardest));

function rdSurfaceVars(el, unpickedNeutrals) {
  const ground = glintBackdrop(el), current = rdVarsOver(ground, el, [...GLINT_THEME_VARS, ...Object.keys(RD_MIN)]);
  const isFilledPart = el.matches(RD_FILLED_PARTS);
  const fixes = rdTextFix(current, ground);
  const text = fixes.text || current.text;
  Object.assign(fixes, isFilledPart ? rdKeyCapFix(text, current, ground) : rdNeutralFixes(text, current, ground, unpickedNeutrals));

  const isLostOnWindowColor = glintContrast(text, current.bg) < 4.5;
  if (!isFilledPart && el !== document.body && isLostOnWindowColor) fixes.bg = ground;

  const shown = { ...current, ...fixes };
  const fillsInside = RD.picked ? [shown.raised, shown["raised-2"]] : [shown.raised];
  const hardestGround = rdHardestGround(text, isFilledPart ? [ground] : [...fillsInside, ground]);
  const extraContrast = RD.picked && (fixes.text || fixes.raised) ? RD_CONTRAST_LOST_ON_TINTS : 0;
  Object.assign(fixes, rdSofterTextFixes(text, current, hardestGround, extraContrast));

  const accentMayBeLost = RD.picked && (fixes.text || RD.accentIsShaded || RD.picked.includes("bg"));
  if (!isFilledPart && accentMayBeLost) Object.assign(fixes, rdAccentFixes(text, current, hardestGround));
  return fixes;
}

function rdEmit(rule) {
  RD.css += rule + "\n";
  glintSheet("readable-css").textContent = RD.css;
}

function rdTextContrast(el) {
  const bg = glintBackdrop(el);
  return glintContrast(glintOver(glintCssColor(getComputedStyle(el).color), bg), bg);
}

function rdEmitAll(rules) {
  const needed = rules.filter(Boolean);
  if (needed.length) rdEmit(needed.join("\n"));
}

function rdVarsRule(selector, vars) {
  const declarations = Object.entries(vars).map(([token, color]) => `--${token}: ${color} !important;`);
  return declarations.length ? `${selector} { ${declarations.join(" ")} }` : "";
}

const rdPartOfSurface = (surface, part) => `${part}:is(${surface} *):not(${surface} :is(${RD_SURFACES.join(", ")}) *)`;

function glintWithoutSheets(ids, read) {
  const sheets = ids.map((id) => document.getElementById(id)?.sheet).filter((sheet) => sheet && !sheet.disabled);
  try {
    sheets.forEach((sheet) => { sheet.disabled = true; });
    return read();
  } finally { sheets.forEach((sheet) => { sheet.disabled = false; }); }
}

function rdOrMarkFailed(surfaces, measure, fallback) {
  try { return measure(); } catch (e) {
    [surfaces].flat().forEach((surface) => RD.failedSurfaces.add(surface));
    if (!RD.loggedErrors.has(String(e))) console.error("Glint: whether text can be read could not be checked", e);
    RD.loggedErrors.add(String(e));
    return fallback;
  }
}

function rdAddStandIn(surface, temporary) {
  const first = document.querySelector(surface);
  if (first === document.body) return first;
  const standIn = first.cloneNode(false);
  standIn.classList.remove(...RD_PASSING_STATE_CLASSES);
  standIn.hidden = false;
  standIn.dataset.rdStandIn = "";
  temporary.push(standIn);
  first.after(standIn);
  return standIn;
}

function rdOwn(standIns) {
  const neutralsFollowBackground = RD.picked?.includes("bg"), neutrals = {};
  if (!RD.picked || neutralsFollowBackground) return neutrals;
  glintWithoutSheets(RD_SHEETS_WITH_PICKS, () => standIns.forEach(({ surface, el }) => rdOrMarkFailed(surface, () => {
    neutrals[surface] = rdVarsOver(glintBackdrop(el), el, RD_NEUTRALS);
  })));
  return neutrals;
}

const rdRulesKeepingAccentParts = () => RD_PARTS.filter((part) => part.textToken === "accent-ink").map((part) => rdVarsRule(part.selector, RD.rootAccent));

function rdFix(surface, el, unpickedNeutrals) {
  const vars = rdSurfaceVars(el, unpickedNeutrals);
  rdEmitAll([rdVarsRule(surface, vars), ...(vars.accent ? rdRulesKeepingAccentParts() : [])]);
  if (rdTextContrast(el) < 4.5) rdEmit(`${surface} { color: var(--text) !important; }`);
}

function rdHasPlainTextColor(el) {
  const { color, webkitTextFillColor } = getComputedStyle(el);
  return webkitTextFillColor === color && glintCssColor(color).a > 0.05;
}

function rdAddSamples({ surface, el }, temporary) {
  const added = [...document.createRange().createContextualFragment(RD_PARTS_SAMPLE).children];
  temporary.push(...added);
  el.append(...added);
  const find = (selector) => added.map((top) => (top.matches(selector) ? top : top.querySelector(selector))).find(Boolean);
  const parts = RD.picked ? [...RD_PARTS, ...RD_PARTS_ONLY_WHEN_PICKED] : RD_PARTS;
  return parts.map(({ selector, textToken, contrastWhenPicked }) => ({
    surface, textToken,
    selector: rdPartOfSurface(surface, selector),
    el: find(selector),
    minContrast: RD.picked ? contrastWhenPicked : RD_PART_CONTRAST_WHEN_UNPICKED,
  })).filter((sample) => sample.el);
}

// Matches every element, yet its specificity is only that of one element name.
const RD_ANY_ELEMENT = ":is(button, *)";
const rdColorAsElement = ({ selector, textToken }) => `${RD_ANY_ELEMENT}:where(${selector}) { color: var(--${textToken}); }`;
const rdColorAsClass = ({ el, selector, textToken }) => el.classList[0] && `${RD_ANY_ELEMENT}.${el.classList[0]}:where(${selector}) { color: var(--${textToken}); }`;
const rdColorAsImportant = ({ selector, textToken }) => `${selector} { color: var(--${textToken}) !important; }`;
const rdInkAsImportant = ({ el, selector }) => `${selector} { color: ${rdInk(glintBackdrop(el))} !important; }`;
const RD_PART_RULES_WEAKEST_FIRST = [rdColorAsElement, rdColorAsClass, rdColorAsImportant, rdInkAsImportant];

function rdFilledPartRules(sample) {
  const vars = rdOrMarkFailed(sample.surface, () => rdSurfaceVars(sample.el), {});
  const rule = rdVarsRule(sample.selector, vars);
  return vars.text || vars.muted ? [rule, rdColorAsElement(sample)] : [rule];
}

function rdFixParts(standIns, temporary) {
  const samples = standIns
    .flatMap((standIn) => rdOrMarkFailed(standIn.surface, () => rdAddSamples(standIn, temporary), []))
    .filter((sample) => rdOrMarkFailed(sample.surface, () => rdHasPlainTextColor(sample.el), false));
  if (RD.picked) rdEmitAll(samples.filter((sample) => sample.el.matches(RD_FILLED_PARTS)).flatMap(rdFilledPartRules));
  for (const ruleFor of RD_PART_RULES_WEAKEST_FIRST) {
    rdEmitAll(samples.map((sample) => rdOrMarkFailed(sample.surface, () => rdTextContrast(sample.el) < sample.minContrast && ruleFor(sample))));
  }
}

function rdCorrectAndListFailed(surfaces) {
  // A color on its way to a new theme's would be measured as the old one.
  const still = document.createElement("style"), temporary = [still];
  still.textContent = RD_NO_MOTION_CSS;
  RD.failedSurfaces.clear();
  try {
    document.head.append(still);
    const standIns = surfaces.map((surface) => rdOrMarkFailed(surface, () => ({ surface, el: rdAddStandIn(surface, temporary) }))).filter(Boolean);
    const unpickedNeutrals = rdOrMarkFailed(surfaces, () => rdOwn(standIns), {});
    for (const { surface, el } of standIns) rdOrMarkFailed(surface, () => rdFix(surface, el, unpickedNeutrals[surface]));
    rdOrMarkFailed(surfaces, () => rdFixParts(standIns, temporary));
  } finally {
    temporary.forEach((el) => el.remove());
    RD.watch?.takeRecords();
  }
  return surfaces.filter((surface) => RD.failedSurfaces.has(surface));
}

function glintReadableNew() {
  const found = RD.pending.filter((sel) => document.querySelector(sel));
  if (!found.length) return;
  let failed = rdCorrectAndListFailed(found);
  if (failed.length) failed = rdCorrectAndListFailed(failed);
  RD.pending = RD.pending.filter((sel) => !found.includes(sel) || failed.includes(sel));
  if (!RD.pending.length) RD.watch?.disconnect();
}

function rdAccentInk() {
  const cs = getComputedStyle(document.documentElement);
  const [accent, ink] = ["--accent", "--accent-ink"].map((v) => glintRgbToHex(glintCssColor(cs.getPropertyValue(v))));
  if (glintContrast(accent, ink) < 4.5) rdEmit(`:root { --accent-ink: ${glintInkFor(accent)} !important; }`);
}

function rdRememberRootColors() {
  const style = getComputedStyle(document.documentElement);
  const read = (tokens) => Object.fromEntries(tokens.map((token) => [token, glintRgbToHex(rdColorVar(style, token))]));
  RD.pickedInks = RD.picked && read(["text", "muted", "dim"]);
  RD.rootAccent = read(["accent", "accent-2", "accent-ink"]);
}

function rdCheckRoot() {
  rdOrMarkFailed(":root", () => {
    rdAccentInk();
    rdRememberRootColors();
  });
}

function glintReadable(custom, corners, pickedExceptAccent, isBlend) {
  if (!document.body) return;
  RD.watch?.disconnect();
  RD.css = "";
  RD.picked = pickedExceptAccent;
  RD.isBlend = isBlend;
  RD.grounds.clear();
  RD.accentIsShaded = false;
  RD.pending = [];
  RD.failedSurfaces.clear();
  glintSheet("readable-css").textContent = "";
  rdCheckRoot();
  if (RD.failedSurfaces.size) rdCheckRoot();
  if (!custom) return;
  if (!corners) rdEmit(":root { --radius: var(--radius-base) !important; }");
  RD.pending = [...RD_SURFACES];
  RD.watch ||= new MutationObserver(glintReadableNew);
  for (const el of [document.body, ...document.querySelectorAll("#view, #modal")]) RD.watch.observe(el, { childList: true });
  glintReadableNew();
}
