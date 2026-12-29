"use strict";

const TB = { spot: 0, blend: null, raf: 0, drag: null };

const tbSavedBase = () => glintSavedLook(S.settings).base;
const tbOwnColors = () => { const { bg, accent } = cpColors(); return { ...(bg ? { bg } : {}), ...(accent ? { accent } : {}) }; };

function tbBlend() {
  if (TB.blend) return TB.blend;
  const base = cpTheme(), theme = glintThemePalette(base);
  return glintThemeOf(base).blend || glintBlendFrom({ ground: theme.bg, accent: theme.accent });
}

const tbGround = (blend = tbBlend()) => cpColors().bg || blend.ground;
const tbIsLight = () => blendIsLight(tbGround());

function tbBaseFor(blend) {
  const saved = tbSavedBase(), savedTheme = glintThemeOf(saved), code = glintBlendCode(blend);
  if (savedTheme.blend) return glintBlendCode(savedTheme.blend) === code ? saved : code;
  const isBackToSolid = blend.style === "solid" && blend.ground === glintNormHex(glintThemePalette(saved).bg);
  return isBackToSolid ? saved : code;
}

function tbPreview(patch) {
  TB.blend = glintBlendClean({ ...tbBlend(), ...patch });
  TB.raf ||= requestAnimationFrame(() => {
    TB.raf = 0;
    if (!TB.blend) return;
    window.glintPreviewTheme(glintBlendCode(TB.blend), cpColors());
    tbRefresh();
  });
}

function tbKeep(patch = {}, colors = cpColors()) {
  const blend = glintBlendClean({ ...tbBlend(), ...patch });
  TB.blend = null;
  prEdit({ base: tbBaseFor(blend), colors });
}

const tbKeepSpot = (patch) => tbKeep({ spots: tbSpotsWith(patch) });
const tbSpotsWith = (patch) => tbBlend().spots.map((spot, i) => (i === TB.spot ? { ...spot, ...patch } : spot));

function tbSetLight(light) {
  if (light === tbIsLight()) return;
  const { accent } = cpColors(), saved = glintThemePalette(tbSavedBase()).bg;
  const ground = blendIsLight(saved) === light ? glintNormHex(saved) : glintBlendGround(tbBlend().spots[0]?.color || saved, light);
  tbKeep({ ground }, accent ? { accent } : {});
}

function tbSetStyle(style) {
  const { spots, ground, accent } = tbBlend();
  tbKeep({ style, spots: spots.length < BLEND_MIN_SPOTS ? glintBlendFrom({ ground, accent }).spots : spots });
}

function tbSurprise() {
  TB.spot = 0;
  tbKeep(glintBlendSurprise({ ...tbBlend(), ground: tbGround() }), {});
}

const tbSeg = (name, label, options, picked) => `<div class="tb-seg" role="group" aria-label="${esc(label)}">${options.map(([value, text]) => `<button type="button" data-tb-${name}="${value}" aria-pressed="${value === picked}">${esc(text)}</button>`).join("")}</div>`;

function tbSlider(key, label, [min, max], unit) {
  return `<label class="tb-row" data-tb-row="${key}"><span class="tb-label">${esc(label)}</span><input class="range" type="range" min="${min}" max="${max}" data-tb-num="${key}" data-unit="${unit}"><span class="range-val" data-tb-val="${key}"></span></label>`;
}

const tbStyles = () => [["solid", t("One color")], ["gradient", t("Gradient")], ["spots", t("Soft spots")], ["css", t("Custom CSS")]];

const tbCss = () => (S.settings.custom_css || "").trim();
const TB_TWO_BACKGROUNDS = ["b1.solid.101010.62b6f7.70.40.135", "b1.gradient.f4f4f4.b5520f.90.60.45.ff0000-10-10-60-80.0000ff-90-90-60-80"];
const TB_NOT_HELD = { mode: false, color: false, background: false };
const tbHeld = { key: "", by: TB_NOT_HELD };

function tbCoversOther(image, other) {
  if (image === other) return true;
  const layers = glintLayers(image), others = glintLayers(other), differs = layers.findIndex((layer, i) => layer !== others[i]);
  const shared = layers.slice(0, differs < 0 ? layers.length : differs).filter(Boolean);
  return shared.length > 0 && tlHidesColorUnder(shared.join(", "), 1);
}

function tbHeldByCss() {
  const css = tbCss(), key = `${tlSystemIsLight()} ${css}`;
  if (!css) return TB_NOT_HELD;
  if (tbHeld.key !== key || glintHasImport(css)) {
    const [one, other] = glintLooksOf(TB_TWO_BACKGROUNDS.map((base) => ({ base, colors: {}, css })));
    const isSameColor = one.bg.hex === other.bg.hex, isSameImage = tbCoversOther(one.bg.image, other.bg.image);
    Object.assign(tbHeld, { key, by: { mode: isSameColor && one.text.hex === other.text.hex, color: isSameColor, background: isSameImage && (isSameColor || !!one.bg.image) } });
  }
  return tbHeld.by;
}

function tbShown() {
  const blend = tbBlend(), look = CP.look, held = look ? tbHeldByCss() : TB_NOT_HELD;
  return {
    held,
    light: held.mode || held.background ? !blendIsLight(look.text.hex) : tbIsLight(),
    style: !held.background ? blend.style : look.bg.image ? "css" : "solid",
  };
}

const TB_CSS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14"/></svg>';

function tbHtml() {
  TB.blend = null;
  queueMicrotask(tbRefresh);
  return `<div class="tb">
    <div class="cp-head tb-head"><div class="txt"><div class="name">${t("Customise theme")}</div><div class="hint" data-cp-sum>${esc(prSummaryHint())}</div></div>${cpActionsHtml()}</div>
    <div class="tb-css-note" data-tb-css-note hidden>${TB_CSS_ICON}<span>${t("Your custom CSS wins over these choices.")}</span><button type="button" class="btn sm" data-tb-css-edit>${t("Edit CSS")}</button><button type="button" class="btn sm" data-cp-css-clear>${t("Clear CSS")}</button></div>
    <div class="tb-body">
      <div class="tb-rows">
        <div class="tb-row"><span class="tb-label">${t("Mode")}</span>${tbSeg("light", t("Mode"), [["dark", t("Dark mode")], ["light", t("Light mode")]], "")}</div>
        <div class="tb-row"><span class="tb-label">${t("Accent")}</span><span class="tb-ctl">${cpCtl("accent")}</span></div>
        <div class="tb-row"><span class="tb-label">${t("Background")}</span>${tbSeg("style", t("Background"), tbStyles(), "")}</div>
        <div class="tb-row"><span class="tb-label">${t("Base color")}</span><span class="tb-ctl">${cpCtl("bg")}</span></div>
        <div class="tb-row" data-tb-row="colors"><span class="tb-label">${t("Colors")}</span><span class="tb-ctl" data-tb-colors></span></div>
        ${tbSlider("angle", t("Direction"), [0, 359], "°")}
        ${tbSlider("size", t("Spot size"), BLEND_SPOT_LIMITS.size, "%")}
        ${tbSlider("soft", t("Softness"), BLEND_SPOT_LIMITS.soft, "%")}
        ${tbSlider("strength", t("Strength"), BLEND_LIMITS.strength, "%")}
        ${tbSlider("clear", t("Transparency"), BLEND_LIMITS.clear, "%")}
      </div>
      <div class="tb-side">
        <div class="tb-stage" data-tb-stage role="group" aria-label="${esc(t("Preview"))}"><i class="tb-mini" aria-hidden="true"><b><em></em></b><s></s><u></u><u></u><u></u><u></u></i><span data-tb-spots></span></div>
        <div class="tb-under"><span class="hint" data-tb-tip></span><button type="button" class="btn sm" data-tb-surprise>${t("Surprise me")}</button></div>
      </div>
    </div>
  </div>`;
}

function tbColorsHtml(blend) {
  const swatches = blend.spots.map((spot, i) => `<button type="button" class="cp-swatch${i === TB.spot ? " on" : ""}" data-tb-color="${i}" style="background:${spot.color}" title="${esc(t("Color {n}", { n: i + 1 }))}" aria-label="${esc(t("Color {n}", { n: i + 1 }))}"></button>`).join("");
  return `${swatches}<button type="button" class="tb-more" data-tb-add title="${esc(t("Add a color"))}" aria-label="${esc(t("Add a color"))}"${blend.spots.length >= BLEND_MAX_SPOTS ? " disabled" : ""}>+</button>
    <button type="button" class="tb-more" data-tb-remove title="${esc(t("Remove this color"))}" aria-label="${esc(t("Remove this color"))}"${blend.spots.length <= BLEND_MIN_SPOTS ? " disabled" : ""}>−</button>`;
}

function tbSpotsHtml(blend) {
  return blend.spots.map((spot, i) => `<button type="button" class="tb-spot" data-tb-spot="${i}" aria-label="${esc(t("Color {n}", { n: i + 1 }))}"></button>`).join("");
}

function tbPutHtml(el, html) {
  if (el.tbHtml !== html) el.innerHTML = el.tbHtml = html;
}

function tbRefresh() {
  const box = document.querySelector("#view .tb");
  if (!box) return;
  const blend = tbBlend(), { held, light, style } = tbShown(), find = (selector) => box.querySelector(selector);
  TB.spot = Math.min(TB.spot, Math.max(0, blend.spots.length - 1));
  for (const button of box.querySelectorAll("[data-tb-light]")) {
    button.setAttribute("aria-pressed", button.dataset.tbLight === (light ? "light" : "dark"));
    button.disabled = held.mode;
  }
  for (const button of box.querySelectorAll("[data-tb-style]")) {
    const isPicked = button.dataset.tbStyle === style;
    button.setAttribute("aria-pressed", isPicked);
    button.disabled = held.background;
    button.hidden = !isPicked && (held.background || button.dataset.tbStyle === "css");
  }
  find("[data-tb-surprise]").disabled = held.background;
  const shownIn = { colors: ["gradient", "spots"], angle: ["gradient"], size: ["spots"], soft: ["spots"], strength: ["gradient", "spots"], clear: ["gradient", "spots"] };
  for (const [key, styles] of Object.entries(shownIn)) find(`[data-tb-row="${key}"]`).hidden = held.background || !styles.includes(style);
  const values = { ...blend, ...blend.spots[TB.spot] };
  for (const input of box.querySelectorAll("[data-tb-num]")) {
    const key = input.dataset.tbNum;
    if (+input.value !== values[key]) input.value = values[key];
    find(`[data-tb-val="${key}"]`).textContent = values[key] + input.dataset.unit;
  }
  tbPutHtml(find("[data-tb-colors]"), tbColorsHtml(blend));
  tbRefreshStage(box, blend, held);
  find("[data-tb-tip]").textContent = style === "spots" && !held.background ? t("Drag the spots") : "";
  find("[data-tb-css-note]").hidden = !tbCss();
}

function tbNavPill() {
  const active = document.querySelector("#nav-set .nav-item.active");
  if (!active) return {};
  const style = getComputedStyle(active), bar = getComputedStyle(active, "::before");
  const barPaints = bar.content !== "none" && parseFloat(bar.width) <= 8 && glintCssColor(bar.backgroundColor).a > 0;
  const [barWidth, barColor] = barPaints ? [parseFloat(bar.width), bar.backgroundColor] : [parseFloat(style.borderLeftWidth), style.borderLeftColor];
  const inset = style.boxShadow.split(/,(?![^(]*\))/).filter((shadow) => /inset/.test(shadow)).join(", ");
  return {
    pill: { background: `${style.backgroundImage === "none" ? "" : style.backgroundImage} ${style.backgroundColor}`, borderLeft: barWidth ? `${Math.min(3, barWidth)}px solid ${barColor}` : "", boxShadow: inset },
    text: style.color,
  };
}

function tbPutStyle(el, values) {
  const text = JSON.stringify(values);
  if (el.tbStyle === text) return;
  el.removeAttribute("style");
  for (const [name, value] of Object.entries(values)) name.startsWith("--") ? el.style.setProperty(name, value) : (el.style[name] = value);
  el.tbStyle = text;
}

function tbRefreshPill(stage) {
  const { pill = {}, text = "" } = tbCss() ? tbNavPill() : {};
  tbPutStyle(stage.querySelector("b"), pill);
  tbPutStyle(stage.querySelector("em"), text ? { background: text } : {});
}

function tbRefreshCssStage(stage, look) {
  const colors = Object.fromEntries(Object.entries(glintTokensOf(look)).map(([id, color]) => [`--${id}`, color]));
  tbPutStyle(stage, { ...colors, background: `${look.bg.image} ${look.bg.hex}`.trim() });
  tbPutHtml(stage.querySelector("[data-tb-spots]"), "");
}

function tbRefreshStage(box, blend, held) {
  const stage = box.querySelector("[data-tb-stage]");
  tbRefreshPill(stage);
  if (held.background) return tbRefreshCssStage(stage, CP.look);
  const { image, vars } = glintBlendPalette(blend, tbOwnColors());
  tbPutStyle(stage, { backgroundImage: image || "none", backgroundColor: held.color ? CP.look.bg.hex : vars.bg });
  const holder = box.querySelector("[data-tb-spots]"), spots = blend.style === "spots" ? blend.spots : [];
  tbPutHtml(holder, tbSpotsHtml({ spots }));
  [...holder.children].forEach((el, i) => {
    Object.assign(el.style, { left: `${spots[i].x}%`, top: `${spots[i].y}%`, background: spots[i].color });
    el.classList.toggle("on", i === TB.spot);
  });
}

function tbPickColor(index, anchor) {
  TB.spot = index;
  const { color } = tbBlend().spots[index], cancel = () => { TB.blend = null; window.applyGlintTheme(S.settings.theme, S.settings.custom_css); tbRefresh(); };
  tbRefresh();
  cpOpen("", anchor.isConnected ? anchor : document.querySelector(`[data-tb-color="${index}"]`), {
    name: t("Color {n}", { n: index + 1 }), hex: color, reset: color,
    onPreview: (hex) => tbPreview({ spots: tbSpotsWith({ color: hex }) }),
    onKeep: (hex) => (hex === color ? cancel() : tbKeepSpot({ color: hex })),
    onCancel: cancel,
  });
}

function tbRemove() {
  const { spots } = tbBlend();
  if (spots.length > BLEND_MIN_SPOTS) tbKeep({ spots: spots.filter((_, i) => i !== TB.spot) });
}

function tbAdd() {
  const blend = glintBlendAddSpot(tbBlend());
  TB.spot = blend.spots.length - 1;
  tbKeep(blend);
}

function tbEditCss() {
  if (setQuery()) goPage("settings", "look");
  const box = document.querySelector('#view [data-cp-box="css"]');
  if (!box) return;
  box.open = true;
  box.scrollIntoView({ block: "start", behavior: "smooth" });
  box.querySelector("textarea")?.focus({ preventScroll: true });
}

function tbClick(e) {
  const hit = (name) => e.target.closest?.(`#view .tb [data-tb-${name}]`);
  const light = hit("light"), style = hit("style"), color = hit("color");
  if (light) return tbSetLight(light.dataset.tbLight === "light");
  if (style) return tbSetStyle(style.dataset.tbStyle);
  if (color) return tbPickColor(+color.dataset.tbColor, color);
  if (hit("add")) return tbAdd();
  if (hit("remove")) return tbRemove();
  if (hit("surprise")) return tbSurprise();
  if (hit("css-edit")) return tbEditCss();
}

const tbPatchFor = (key, value) => (key in BLEND_SPOT_LIMITS ? { spots: tbSpotsWith({ [key]: value }) } : { [key]: value });

function tbDragTo(e) {
  const box = TB.drag.stage.getBoundingClientRect();
  tbPreview({ spots: tbSpotsWith({ x: ((e.clientX - box.left) / box.width) * 100, y: ((e.clientY - box.top) / box.height) * 100 }) });
}

function tbDragStart(e) {
  const spot = e.button === 0 && e.target.closest?.("#view [data-tb-spot]");
  if (!spot) return;
  TB.spot = +spot.dataset.tbSpot;
  TB.drag = { stage: spot.closest("[data-tb-stage]"), moved: false };
  spot.setPointerCapture(e.pointerId);
  tbRefresh();
}

function tbDragEnd(keep) {
  const drag = TB.drag;
  TB.drag = null;
  if (!drag?.moved) return;
  if (keep) return tbKeep();
  TB.blend = null;
  window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  tbRefresh();
}

const TB_ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
function tbKey(e) {
  const spotEl = e.target.closest?.("#view [data-tb-spot]");
  if (!spotEl) return;
  const step = TB_ARROWS[e.key];
  TB.spot = +spotEl.dataset.tbSpot;
  if (step) {
    const { x, y } = tbBlend().spots[TB.spot], by = e.shiftKey ? 10 : 2;
    tbKeepSpot({ x: x + step[0] * by, y: y + step[1] * by });
  } else if (e.key === "Delete") tbRemove();
  else if (e.key === "Enter") tbPickColor(TB.spot, spotEl);
  else return;
  e.preventDefault();
  e.stopPropagation();
}

async function tbShare(look) {
  await copyText(glintThemeShare(look));
  flash(t("Theme code copied. Send it to a friend."));
}

function tbShareTile(id) {
  const preset = (S.settings.theme_presets || []).find((candidate) => candidate.id === id);
  if (preset) return tbShare(preset);
  const theme = window.GLINT_THEMES.find((candidate) => candidate.id === id);
  return theme && tbShare({ name: theme.name, base: theme.id, colors: {}, css: "" });
}

function tbAskCode() {
  const answer = askText(t("Paste a theme code"), "", t("Import"));
  document.querySelector("#confirm .ask-input").maxLength = SHARE_MOST_TEXT;
  return answer;
}

async function tbImport() {
  const code = await tbAskCode();
  if (!code) return;
  const theme = glintThemeUnshare(code);
  if (!theme) return flash(t("This is not a Glint theme code."), true);
  if (glintLoadsFromInternet(theme.css) && !(await ask(t("This theme's CSS loads files from the internet. Import it anyway?"), t("Import")))) return;
  prAdd({ ...theme, name: theme.name || prAutoName() });
}

if (typeof document !== "undefined") {
  document.addEventListener("click", tbClick);
  document.addEventListener("click", (e) => { if (e.target.closest?.("[data-tb-import]")) tbImport().catch(fail); });
  document.addEventListener("input", (e) => { const key = e.target.dataset?.tbNum; if (key) tbPreview(tbPatchFor(key, +e.target.value)); });
  document.addEventListener("change", (e) => { const key = e.target.dataset?.tbNum; if (key) tbKeep(tbPatchFor(key, +e.target.value)); });
  document.addEventListener("pointerdown", tbDragStart);
  document.addEventListener("pointermove", (e) => { if (TB.drag) { TB.drag.moved = true; tbDragTo(e); } });
  document.addEventListener("pointerup", () => tbDragEnd(true));
  document.addEventListener("pointercancel", () => tbDragEnd(false));
  document.addEventListener("dblclick", (e) => { const spot = e.target.closest?.("#view [data-tb-spot]"); if (spot) tbPickColor(+spot.dataset.tbSpot, spot); });
  document.addEventListener("keydown", tbKey, true);
}
