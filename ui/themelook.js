"use strict";

const TL_ROOT_STRONGER_THAN_IDS = ":root:not(#_):not(#_):not(#_)";
const TL_SURFACES_IN_BODY = ["#app", ...RD_SURFACES.filter((selector) => selector !== "body")];
const TL_VARIABLE_SCOPES = ["", " body", ` :is(${TL_SURFACES_IN_BODY.join(", ")})`].map((scope) => TL_ROOT_STRONGER_THAN_IDS + scope).join(", ");
const TL_WINDOW_LAYERS_TOP_FIRST = ["#view", "#app", "body", "html"].flatMap((selector) => ["::after", "::before", ""].map((pseudo) => ({ selector, pseudo })));
const TL_SHEETS_WEAKEST_FIRST = ["app", "theme", "colors", "custom", "edits"];
const TL_PAGE = `<!doctype html><html><head>${TL_SHEETS_WEAKEST_FIRST.map((name) => `<style id="tl-${name}"></style>`).join("")}<style>*, ::before, ::after { transition: none !important; animation: none !important; }</style></head><body>
  <div id="app"><header class="topbar"><button class="btn"></button></header>
  <aside class="side"><nav><button class="nav-item active"></button><button class="nav-item"></button><button class="nav-item ghost"></button></nav></aside>
  <main id="view"><div class="page-head"><h1></h1></div>
    <div class="section"><h2></h2><div class="row"><div class="txt"><div class="name"></div><div class="hint"></div></div><div class="ctl"><button class="btn"></button><button class="btn primary"></button><input class="field"></div></div><div class="row"></div></div>
    <button class="chip"></button>
    <div class="grid"><div class="card"><div class="thumb"></div><h3></h3><p></p></div></div></main>
  <footer class="statusbar"></footer></div><div class="viewer"></div></body></html>`;

const tlStyle = (el, pseudo) => el.ownerDocument.defaultView.getComputedStyle(el, pseudo || null);
const tlDeclarations = (colors, ids = Object.keys(colors)) => ids.map((id) => `--${id}: ${colors[id]};`).join(" ");

let tlAppCssText = "";

function tlAppCss() {
  if (tlAppCssText) return tlAppCssText;
  for (const sheet of document.styleSheets) {
    if (!/(^|\/)style\.css(\?|$)/.test(sheet.href || "")) continue;
    try { return (tlAppCssText = [...sheet.cssRules].map((rule) => rule.cssText).join("\n")); } catch {}
  }
  return "";
}

function tlPutSheet(doc, name, css) {
  const style = doc.getElementById(`tl-${name}`);
  // Writing the same text into a style tag again would load its @import again.
  if (css && style.textContent !== css) style.textContent = css;
  style.sheet.disabled = !css;
}

function tlShowLook(doc, { base, colors, css, edits }) {
  tlPutSheet(doc, "theme", glintThemeCss(glintThemeOf(base)));
  tlPutSheet(doc, "colors", glintColorsCss(base, colors || {}));
  tlPutSheet(doc, "custom", css || "");
  tlPutSheet(doc, "edits", edits || "");
}

function tlHiddenFrame() {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = `display: block; position: fixed; left: -20000px; top: 0; width: ${innerWidth}px; height: ${innerHeight}px; border: 0; visibility: hidden; pointer-events: none;`.replace(/;/g, " !important;");
  return frame;
}

function tlFillFrame(frame) {
  const doc = frame.contentDocument;
  doc.open();
  doc.write(TL_PAGE);
  doc.close();
  const defaults = GLINT_TOKENS.map((token) => `--${token.id}: ${token.defaultColor};`).join(" ");
  tlPutSheet(doc, "app", `:root { ${defaults} }\n${tlAppCss()}`);
  return { frame, doc, show: (look) => tlShowLook(doc, look) };
}

function tlOpenPage() {
  const frame = tlHiddenFrame();
  document.body.append(frame);
  try { return tlFillFrame(frame); } catch (e) { frame.remove(); throw e; }
}

const TL_MOST_IMPORT_PAGES = 12;
const tlImportPages = new Map();

function tlCloseOldestImportPage() {
  const [css, page] = tlImportPages.entries().next().value;
  page.frame.remove();
  tlImportPages.delete(css);
}

function tlForgetReadingsOf(css) {
  if (tlLastPlaces.css === css) tlLastPlaces.key = "";
  for (const [id, tile] of tlTiles) if (tile.css === css) tlTiles.delete(id);
}

function tlOpenImportPage(css) {
  const page = tlOpenPage(), style = page.doc.getElementById("tl-custom");
  tlImportPages.set(css, page);
  if (tlImportPages.size > TL_MOST_IMPORT_PAGES) tlCloseOldestImportPage();
  style.addEventListener("load", () => {
    if (!glintImportsAreHere(style.sheet)) return;
    tlForgetReadingsOf(css);
    GLINT_W.glintImportsLoaded?.(css);
  });
  return page;
}

function glintProbe(read, css = "") {
  if (glintHasImport(css)) {
    const page = tlImportPages.get(css) || tlOpenImportPage(css);
    return read(page.doc, page.show);
  }
  const page = tlOpenPage();
  try { return read(page.doc, page.show); } finally { page.frame.remove(); }
}

const TL_TRANSPARENT = { r: 0, g: 0, b: 0, a: 0 };
const tlRgba = (color, alpha = color.a) => `rgba(${[color.r, color.g, color.b].map(Math.round).join(", ")}, ${+alpha.toFixed(3)})`;
const tlVeil = (color, alpha = color.a) => `linear-gradient(${tlRgba(color, alpha)}, ${tlRgba(color, alpha)})`;

const TL_ROUNDING_ERROR = 3;
const tlNear = (color, hex) => {
  const target = glintHexToRgb(hex);
  return ["r", "g", "b"].every((channel) => Math.abs(target[channel] - color[channel]) <= TL_ROUNDING_ERROR);
};

const tlFadeGradient = (gradient, opacity) => gradient.replace(RD_COLOR, (text) => {
  const color = glintCssColor(text);
  return tlRgba(color, color.a * opacity);
});

const TL_LARGEST_PATTERN_PX = 100;

function tlLayerPlacement(style, layerIndex) {
  const valueOf = (list) => { const values = list.split(/,\s*/); return values[layerIndex % values.length]; };
  const size = valueOf(style.backgroundSize), pixels = size.match(/[\d.]+(?=px)/g);
  const isSmallPattern = pixels?.every((length) => length <= TL_LARGEST_PATTERN_PX);
  return isSmallPattern ? `${valueOf(style.backgroundPosition)} / ${size} ${valueOf(style.backgroundRepeat)}` : "center / cover";
}

function tlImage(style, opacity = 1) {
  if (style.backgroundImage === "none") return "";
  return glintLayers(style.backgroundImage).map((layer, index) => {
    if (layer === "none") return "";
    const image = opacity < 1 && !glintHasPicture(layer) ? tlFadeGradient(layer, opacity) : layer;
    return `${image} ${tlLayerPlacement(style, index)}`;
  }).filter(Boolean).join(", ");
}

const TL_LEAST_VISIBLE_OPACITY = 0.1;
const tlLiesOverContent = (style) => style.pointerEvents === "none" && +style.zIndex > 0;

function tlCoversMostOfWindow(style, doc) {
  const isLaidOut = !["none", "normal"].includes(style.content) && ["fixed", "absolute"].includes(style.position);
  const root = doc.documentElement;
  return isLaidOut && parseFloat(style.width) >= root.clientWidth / 2 && parseFloat(style.height) >= root.clientHeight / 2;
}

function tlWindowPaints(doc) {
  const paints = [];
  for (const { selector, pseudo } of TL_WINDOW_LAYERS_TOP_FIRST) {
    const el = doc.querySelector(selector), style = el && tlStyle(el, pseudo);
    if (!style || (pseudo && (!tlCoversMostOfWindow(style, doc) || tlLiesOverContent(style)))) continue;
    const opacity = pseudo ? +style.opacity : 1;
    if (opacity < TL_LEAST_VISIBLE_OPACITY) continue;
    const color = glintCssColor(style.backgroundColor);
    paints.push({ selector, pseudo, opacity, color: { ...color, a: color.a * opacity }, image: tlImage(style, opacity) });
  }
  return paints;
}

function tlPaintsDownToFirstOpaque(doc) {
  const paints = tlWindowPaints(doc), firstOpaque = paints.findIndex((paint) => paint.color.a >= 1);
  return firstOpaque < 0 ? paints : paints.slice(0, firstOpaque + 1);
}

function tlVariableColor(el, id) {
  const probe = el.appendChild(el.ownerDocument.createElement("i"));
  try {
    probe.style.setProperty("color", `var(--${id}, transparent)`, "important");
    return glintCssColor(tlStyle(probe).color);
  } finally { probe.remove(); }
}

function tlImageOver(paint, imageAbove, hexUnder) {
  const cannotBeFaded = paint.opacity < 1 && glintHasPicture(paint.image);
  if (!paint.image || (cannotBeFaded && imageAbove && paint.opacity < 0.5)) return imageAbove;
  const fadingVeil = cannotBeFaded && tlVeil(glintHexToRgb(hexUnder), 1 - paint.opacity);
  return [fadingVeil, paint.image, imageAbove].filter(Boolean).join(", ");
}

function tlReadWindow(doc) {
  const paints = tlPaintsDownToFirstOpaque(doc), hasImage = paints.some((paint) => paint.image);
  let hex = GLINT_BASE_COLORS.bg, image = "";
  if (hasImage) hex = glintOver(tlVariableColor(doc.body, "bg"), hex);
  for (const paint of [...paints].reverse()) {
    if (!image) hex = glintOver(paint.color, hex);
    else if (paint.color.a > 0) image = `${tlVeil(paint.color)}, ${image}`;
    image = tlImageOver(paint, image, hex);
  }
  return { hex, image, clear: !image && paints.every((paint) => paint.color.a === 0) };
}

function tlIsDrawn(style, property) {
  if (!property.startsWith("border")) return true;
  return glintCssColor(style.getPropertyValue(property)).a > 0 && parseFloat(style.getPropertyValue(property.replace("color", "width"))) > 0;
}

function tlTypicalElement(doc, selector, property) {
  const drawn = [...doc.querySelectorAll(selector)].filter((el) => tlIsDrawn(tlStyle(el), property));
  const notHovered = drawn.filter((el) => !el.matches(":hover"));
  return notHovered.find((el) => el.closest(".section")) || notHovered[0] || drawn[0];
}

function tlRowPart(doc, token) {
  for (const { selector, reads: property } of token.paints || []) {
    const el = tlTypicalElement(doc, selector, property);
    if (!el) continue;
    const style = tlStyle(el);
    return { el, property, color: glintCssColor(style.getPropertyValue(property)), image: property === "background-color" ? tlImage(style) : "" };
  }
  return null;
}

function tlFlatFillOfOtherPart(doc, token) {
  const otherFills = token.paints.filter((paint) => paint.reads === "background-color").slice(1);
  for (const { selector, reads } of otherFills) {
    const el = tlTypicalElement(doc, selector, reads), style = el && tlStyle(el);
    if (!style || style.backgroundImage !== "none") continue;
    const color = glintCssColor(style.backgroundColor);
    if (color.a >= 1) return color;
  }
  return null;
}

function tlSolidColor(doc, token, part, base) {
  const color = tlFlatFillOfOtherPart(doc, token) || tlVariableColor(part.el, token.id);
  const theme = glintThemePalette(base), cssLeftTheVariableAlone = glintRgbToHex(color) === theme[token.id];
  if (!part.image || !cssLeftTheVariableAlone) return color;
  const isFromTheme = (candidate) => Object.values(theme).includes(glintRgbToHex(candidate));
  return glintColorsIn(part.image).map(glintCssColor).find((candidate) => candidate.a >= 1 && !isFromTheme(candidate)) || color;
}

function tlTokenColor(doc, token, part, base) {
  if (!part) return tlVariableColor(doc.body, token.id);
  const isClear = part.color.a === 0;
  if (token.alwaysSolid && (isClear || part.image)) return tlSolidColor(doc, token, part, base);
  return isClear && part.image ? tlVariableColor(part.el, token.id) : part.color;
}

function tlHexUnder(part, windowHex) {
  if (!part) return windowHex;
  return glintBackdrop(part.property === "color" ? part.el : part.el.parentElement);
}

function tlReadToken(doc, token, base, windowHex) {
  const part = tlRowPart(doc, token), image = part?.image || "";
  let color = tlTokenColor(doc, token, part, base);
  if (token.alwaysSolid && color.a > 0 && color.a < 0.5) color = { ...color, a: 1 };
  const hex = color.a >= 1 ? glintRgbToHex(color) : glintOver(color, tlHexUnder(part, windowHex));
  return { hex, image, clear: !image && color.a === 0 };
}

function tlWithoutTransitions(doc, read) {
  const still = doc.head.appendChild(doc.createElement("style"));
  still.textContent = "*, ::before, ::after { transition: none !important; }";
  try { return read(); } finally { still.remove(); }
}

function glintReadLook(doc = document, base = glintLastTheme) {
  return tlWithoutTransitions(doc, () => {
    const look = { bg: tlReadWindow(doc) };
    for (const token of GLINT_TOKENS) if (token.id !== "bg") look[token.id] = tlReadToken(doc, token, base, look.bg.hex);
    return look;
  });
}

const glintTokensOf = (look) => Object.fromEntries(GLINT_THEME_VARS.map((id) => [id, look[id].clear ? "transparent" : look[id].hex]));

function tlLookWithoutCss({ base, colors }) {
  const { blend } = glintThemeOf(base), image = blend ? glintBlendPalette(blend, glintCleanColors(colors)).image : "";
  return Object.fromEntries(Object.entries(glintLookPalette(base, colors)).map(([id, hex]) => [id, { hex, image: id === "bg" ? image : "", clear: false }]));
}

function tlReadLookOnPage(look, doc, show) {
  const edits = glintEditsCss(look.base, glintCleanColors(look.colors), look.css);
  show({ ...look, edits });
  return glintReadLook(doc, look.base);
}

function glintLooksOf(looks) {
  const readings = looks.map((look) => {
    if (!look.css.trim()) return tlLookWithoutCss(look);
    return glintHasImport(look.css) ? glintProbe((doc, show) => tlReadLookOnPage(look, doc, show), look.css) : null;
  });
  if (!readings.includes(null)) return readings;
  return glintProbe((doc, show) => readings.map((reading, index) => reading || tlReadLookOnPage(looks[index], doc, show)));
}

const tlFollowsSystemMode = (css) => /prefers-color-scheme/i.test(css);
const tlSystemIsLight = () => matchMedia("(prefers-color-scheme: light)").matches;

function tlHidesColorUnder(image, opacity) {
  return glintLayers(image).some((layer) => {
    const isEverywhere = layer && !/no-repeat$|repeat-[xy]$/.test(layer);
    if (!isEverywhere) return false;
    if (glintHasPicture(layer)) return opacity >= 0.5;
    return Math.min(...glintColorsIn(layer).map((text) => glintCssColor(text).a)) >= 0.5;
  });
}

function tlGradientWithVariables(gradient, gradientInOtherPalette, palette) {
  if (gradient === gradientInOtherPalette) return "";
  const otherColors = glintColorsIn(gradientInOtherPalette);
  let index = 0, everyColorIsAVariable = true;
  const withVariables = gradient.replace(RD_COLOR, (text) => {
    if (text === otherColors[index++]) return text;
    const color = glintCssColor(text), id = color.a >= 1 && Object.keys(palette).find((key) => tlNear(color, palette[key]));
    if (!id) everyColorIsAVariable = false;
    return `var(--${id})`;
  });
  return everyColorIsAVariable ? withVariables : "";
}

function tlColorOnEveryElement(doc) {
  const inherited = "rgb(1, 2, 3)", box = doc.body.appendChild(doc.createElement("glint-box"));
  box.style.setProperty("color", inherited, "important");
  const { color } = tlStyle(box.appendChild(doc.createElement("glint-text")));
  box.remove();
  return color === inherited ? "" : color;
}

const tlHoldsOnlyText = (selector) => /^\.(?:btn|field|chip)\b/.test(selector);

function tlWindowPlaces(doc) {
  return tlWindowPaints(doc).map((paint) => {
    const isRowPart = paint.selector === "body" && !paint.pseudo;
    return [paint.selector + paint.pseudo, { ...paint, id: "bg", variable: "bg", writes: "background", isRowPart }];
  });
}

function tlTokenPlaces(doc, token) {
  const rowPart = tlRowPart(doc, token), places = [];
  for (const { selector, reads, writes, derivedToken: variable = token.id } of token.paints || []) {
    const needsExactColor = !!token.exactOnlyWherePainted && !tlHoldsOnlyText(selector);
    doc.querySelectorAll(selector).forEach((el, index) => {
      const style = tlStyle(el);
      if (!tlIsDrawn(style, reads)) return;
      places.push([`${token.id} ${selector} ${reads} ${index}`, {
        el, id: token.id, variable, alwaysSolid: token.alwaysSolid, needsExactColor, selector, pseudo: "", writes, opacity: 1,
        color: glintCssColor(style.getPropertyValue(reads)),
        image: writes === "background" ? tlImage(style) : "",
        isRowPart: el === rowPart?.el && reads === rowPart.property,
      }]);
    });
  }
  return places;
}

const tlReadPlaces = (doc) => new Map([...tlWindowPlaces(doc), ...GLINT_ROW_TOKENS.flatMap((token) => tlTokenPlaces(doc, token))]);

function tlPaletteOfDistinctColors(saturation, value) {
  const hueStep = 360 / GLINT_THEME_VARS.length;
  return Object.fromEntries(GLINT_THEME_VARS.map((id, index) => [id, glintRgbToHex(glintHsvToRgb({ h: index * hueStep, s: saturation, v: value }))]));
}

const TL_DARK_TEST_COLORS = tlPaletteOfDistinctColors(1, 0.5);
const TL_LIGHT_TEST_COLORS = tlPaletteOfDistinctColors(0.5, 1);
const TL_NOTHING_THERE = { color: TL_TRANSPARENT, image: "" };

const tlSetVariables = (colors, ids) => `${TL_VARIABLE_SCOPES} { ${tlDeclarations(colors, ids)} }`;
const tlHasSameColor = (place, other) => tlRgba(place.color) === tlRgba(other.color);
const tlShowsDarkTestColor = (place) => tlNear(place.color, TL_DARK_TEST_COLORS[place.variable]);
const tlCountsForRow = (place) => place.isRowPart || place.id === "bg";

function tlReadWithTestColors(doc, show, { base, css }) {
  const read = (shownCss, colors) => {
    show({ base, css: shownCss, edits: tlSetVariables(colors) });
    return { places: tlReadPlaces(doc), colorOnEveryElement: tlColorOnEveryElement(doc) };
  };
  return {
    darkWithoutCss: read("", TL_DARK_TEST_COLORS),
    lightWithoutCss: read("", TL_LIGHT_TEST_COLORS),
    dark: read(css, TL_DARK_TEST_COLORS),
    light: read(css, TL_LIGHT_TEST_COLORS),
  };
}

function tlCssSetsColor({ dark, light, darkWithoutCss, lightWithoutCss }) {
  const clearCounts = dark.isRowPart && !dark.alwaysSolid;
  if (dark.color.a === 0 && !clearCounts) return false;
  if (dark.isRowPart) return !tlShowsDarkTestColor(dark);
  const isAlwaysThatColor = tlHasSameColor(darkWithoutCss, lightWithoutCss) && tlHasSameColor(dark, darkWithoutCss);
  return tlHasSameColor(dark, light) && !isAlwaysThatColor;
}

function tlCssSetsPicture(key, { dark, light, darkWithoutCss }, setsColor, page) {
  if (!dark.image) return false;
  const hidesColor = tlHidesColorUnder(dark.image, dark.opacity);
  const isFromCss = dark.image === light.image && dark.image !== darkWithoutCss.image;
  if (isFromCss && (setsColor || dark.pseudo || hidesColor)) return true;
  if (!hidesColor || !tlCountsForRow(dark)) return false;
  page.showWith(tlSetVariables({ ...TL_DARK_TEST_COLORS, [dark.id]: TL_LIGHT_TEST_COLORS[dark.id] }));
  const afterChangeOfItsColor = tlReadPlaces(page.doc).get(key) || TL_NOTHING_THERE;
  return afterChangeOfItsColor.image === dark.image;
}

function tlPlaceSelector({ selector, pseudo }) {
  return (selector === "html" ? TL_ROOT_STRONGER_THAN_IDS : `${TL_ROOT_STRONGER_THAN_IDS} ${selector}`) + pseudo;
}

function tlGradientRule(place, placeInLight) {
  const gradient = tlGradientWithVariables(place.image, placeInLight.image, TL_DARK_TEST_COLORS);
  return gradient.includes(`var(--${place.id})`) ? `${tlPlaceSelector(place)} { background: ${gradient} ${tlRgba(place.color)}; }` : "";
}

function tlColorRule(place, setsPicture, keepsAlpha) {
  const variable = `var(--${place.variable})`, alphaPercent = +(place.color.a * 100).toFixed(1);
  const property = place.writes === "background" && !setsPicture && !place.pseudo ? "background-color" : place.writes;
  let value = variable;
  if (place.pseudo) value = "none";
  else if (keepsAlpha) value = `color-mix(in srgb, ${variable} ${alphaPercent}%, transparent)`;
  return `${tlPlaceSelector(place)} { ${property}: ${value}; }`;
}

function tlRulesForPlace(key, readings, solidColors, page) {
  const place = readings.dark, { id, needsExactColor, alwaysSolid } = place, isSeen = place.color.a > 0;
  const rules = [], common = { id, key, countsForRow: tlCountsForRow(place), needsExactColor };
  const setsColor = tlCssSetsColor(readings), setsPicture = tlCssSetsPicture(key, readings, setsColor, page);

  const gradientRule = needsExactColor && !setsPicture && place.image && tlGradientRule(place, readings.light);
  if (gradientRule) rules.push({ ...common, rule: gradientRule });

  const showsVariable = needsExactColor && !setsPicture && !setsColor && isSeen && tlShowsDarkTestColor(place);
  if (!setsPicture && !setsColor && !showsVariable) return rules;
  const isAnotherColorThanTheToken = alwaysSolid && place.writes !== "background" && !tlNear(place.color, solidColors[id]);
  if (isAnotherColorThanTheToken) return rules;

  const seeThroughBelow = place.isRowPart && alwaysSolid ? 0.5 : 1;
  const keepsAlpha = !setsPicture && (alwaysSolid || showsVariable) && isSeen && place.color.a < seeThroughBelow;
  return [...rules, { ...common, setsPicture, rule: tlColorRule(place, setsPicture, keepsAlpha) }];
}

function tlRulesForAllPlaces(readings, solidColors, page) {
  const rules = [...readings.dark.places.keys()].flatMap((key) => {
    const placeIn = (reading) => reading.places.get(key) || TL_NOTHING_THERE;
    const placeReadings = Object.fromEntries(Object.entries(readings).map(([name, reading]) => [name, placeIn(reading)]));
    return tlRulesForPlace(key, placeReadings, solidColors, page);
  });
  return rules.sort((a, b) => a.countsForRow - b.countsForRow);
}

function tlTextRulesNotInherited(textRules, { dark, light }, page) {
  const elementOf = (rule) => dark.places.get(rule.key).el;
  const isOutside = (el, other) => el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING;
  const outerFirst = [...textRules].sort((a, b) => (isOutside(elementOf(a), elementOf(b)) ? -1 : 1));
  const cssColorsEveryElement = dark.colorOnEveryElement && dark.colorOnEveryElement === light.colorOnEveryElement;
  const needed = cssColorsEveryElement ? [{ id: "text", rule: "* { color: inherit; }" }] : [];
  for (const rule of outerFirst) {
    page.showWith(tlSetVariables(TL_DARK_TEST_COLORS), ...needed.map((other) => other.rule));
    if (!tlNear(glintCssColor(tlStyle(elementOf(rule)).color), TL_DARK_TEST_COLORS.text)) needed.push(rule);
  }
  return needed;
}

function tlCssWinsOver(rule, place) {
  if (!rule.countsForRow || !place) return false;
  if (place.pseudo) return place.color.a > 0 || !!place.image;
  return !tlShowsDarkTestColor(place) || (!!rule.setsPicture && !!place.image);
}

function tlFindPlaces(doc, show, look) {
  const page = { doc, showWith: (...rules) => show({ ...look, edits: rules.join("\n") }) };
  const readings = tlReadWithTestColors(doc, show, look);
  page.showWith();
  const underSecondaryText = glintBackdrop(doc.querySelector(".row .hint"));
  const solidColors = Object.fromEntries(GLINT_TOKENS.filter((token) => token.alwaysSolid).map((token) => [token.id, tlReadToken(doc, token, look.base).hex]));
  const rules = tlRulesForAllPlaces(readings, solidColors, page);
  const textRules = tlTextRulesNotInherited(rules.filter((rule) => rule.id === "text"), readings, page);
  const list = [...textRules, ...rules.filter((rule) => rule.id !== "text")];
  page.showWith(tlSetVariables(TL_DARK_TEST_COLORS), ...list.map((place) => place.rule));
  const placesWithRules = tlReadPlaces(doc);
  for (const place of list) place.held = tlCssWinsOver(place, placesWithRules.get(place.key));
  return { list, underSecondaryText };
}

const tlLastPlaces = { key: "", css: "", found: null };

function glintCssPlaces(base, css) {
  const key = JSON.stringify([base, tlSystemIsLight()]);
  if (tlLastPlaces.key === key && tlLastPlaces.css === css) return tlLastPlaces.found;
  const found = glintProbe((doc, show) => tlFindPlaces(doc, show, { base, css }), css);
  Object.assign(tlLastPlaces, { key, css, found });
  return found;
}

const tlWithDerived = (token) => [token.id, ...(token.derived || [])];

function tlTextOnlyPartRules(token, colors) {
  const selectors = token.paints.map((paint) => paint.selector).filter(tlHoldsOnlyText);
  const evenWhenHovered = (selector) => selector.replace(", :hover", "");
  return selectors.map((selector) => `${TL_ROOT_STRONGER_THAN_IDS} ${evenWhenHovered(selector)} { ${tlDeclarations(colors, tlWithDerived(token))} }`);
}

function tlHoverRules(pickedColors, css) {
  const cssChangesHover = (className) => new RegExp(`\\.${className}\\b[^}]*:hover`).test(css);
  return GLINT_HOVERS.filter((hover) => hover.whenPicked.some((id) => pickedColors[id]) && cssChangesHover(hover.className))
    .map(({ selector, backgroundToken, textToken }) => `${TL_ROOT_STRONGER_THAN_IDS} ${selector} { background: var(--${backgroundToken}); color: var(--${textToken}); }`);
}

function glintEditsCss(base, pickedColors, css) {
  const picked = GLINT_ROW_TOKENS.filter((token) => pickedColors[token.id]), exact = picked.filter((token) => token.exactOnlyWherePainted);
  const hasCss = !!String(css || "").trim();
  const { blend } = glintThemeOf(base), nothingToWinOver = blend && !hasCss;
  if (nothingToWinOver || !(hasCss ? picked : exact).length) return "";
  const theme = glintThemePalette(base);
  const { list, underSecondaryText } = glintCssPlaces(blend ? "glint" : base, hasCss ? css : "");
  const colors = blend ? glintBlendPalette(blend, pickedColors).painted : { ...theme, ...glintDeriveColors({ ...theme, bg: underSecondaryText }, pickedColors) };
  const changedIds = picked.flatMap(tlWithDerived);
  const withExactColors = (rule) => rule.replace(/var\(--([\w-]+)\)/g, (variable, id) => (changedIds.includes(id) ? colors[id] : variable));
  const placeRules = list.filter((place) => pickedColors[place.id]).map((place) => (place.needsExactColor ? withExactColors(place.rule) : place.rule));
  return [
    ...(hasCss ? [tlSetVariables(colors, changedIds)] : []),
    ...exact.flatMap((token) => tlTextOnlyPartRules(token, colors)),
    ...new Set(placeRules),
    ...tlHoverRules(pickedColors, css),
  ].join("\n");
}

function tlVeilStrengthFor(ink, veil, grounds) {
  let strength = 0;
  while (strength < 0.95 && grounds.some((ground) => glintContrast(ink, glintMix(ground, veil, strength)) < 4.5)) strength += 0.05;
  return strength;
}

function glintTileInk(bg, text, image) {
  const grounds = glintGroundsOver([bg], image);
  let best = null;
  for (const ink of [text, "#ffffff", "#000000"]) {
    const veil = glintIsDark(ink) ? "#ffffff" : "#000000", veilStrength = tlVeilStrengthFor(ink, veil, grounds);
    if (!best || veilStrength < best.veilStrength) best = { ink, veil, veilStrength };
    if (veilStrength === 0) break;
  }
  return best;
}

function glintTileLook(tokens, image = "", painted = {}) {
  const palette = { ...GLINT_BASE_COLORS, ...tokens };
  const visible = (id) => (palette[id] === "transparent" ? GLINT_BASE_COLORS[id] : palette[id]);
  const bg = visible("bg"), { ink, veil, veilStrength } = glintTileInk(bg, visible("text"), image);
  const needsVeil = image && veilStrength > 0;
  const parts = { ...palette, ...painted };
  return { bg, ink, parts, dot: visible("accent"), image: needsVeil ? `${tlVeil(glintHexToRgb(veil), veilStrength)}, ${image}` : image };
}

const tlTiles = new Map();
const tlTileKey = (preset) => JSON.stringify([preset.base, preset.colors, preset.tokens, tlFollowsSystemMode(preset.css) && tlSystemIsLight()]);

function tlTileIsUpToDate(preset) {
  const tile = tlTiles.get(preset.id);
  return !!tile && tile.css === preset.css && tile.key === tlTileKey(preset);
}

function tlMakeTiles(presets) {
  const looks = glintLooksOf(presets);
  presets.forEach((preset, index) => {
    const look = looks[index], savedTokensCount = Object.keys(preset.tokens || {}).length > 0 && !tlFollowsSystemMode(preset.css);
    const { blend } = glintThemeOf(preset.base), tokens = savedTokensCount ? preset.tokens : glintTokensOf(look);
    tlTiles.set(preset.id, { css: preset.css, key: tlTileKey(preset), look: glintTileLook(tokens, look.bg.image, preset.css.trim() || !blend ? {} : glintBlendPalette(blend, glintCleanColors(preset.colors)).painted) });
  });
}

function tlWriteTileCss() {
  const withImage = [...tlTiles].filter(([, tile]) => tile.look.image);
  glintSheet("tile-css").textContent = withImage
    .map(([id, { look }]) => `.themes .theme[data-tile="${glintPresetTileKey(CSS.escape(id))}"] { background: ${look.image} ${look.bg} !important; }`).join("\n");
}

function glintPresetTiles(presets) {
  const changed = presets.filter((preset) => !tlTileIsUpToDate(preset));
  if (changed.length) tlMakeTiles(changed);
  const presetIds = new Set(presets.map((preset) => preset.id)), deletedIds = [...tlTiles.keys()].filter((id) => !presetIds.has(id));
  deletedIds.forEach((id) => tlTiles.delete(id));
  if (changed.length || deletedIds.length) tlWriteTileCss();
  return tlTiles;
}
