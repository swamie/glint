"use strict";

const cpRowName = (id) => GLINT_ROW_TOKENS.find((token) => token.id === id).row.name();

const cpColors = () => glintCleanColors((S.settings && S.settings.theme_colors) || {});
const cpTheme = () => (S.settings ? glintShownBase(S.settings) : "glint");

const prActive = () => (S.settings ? glintPresetActive(S.settings) : null);
const prAutoName = () => t("My theme");
const prBySearch = new Set();

function prTileOrder(saved, builtinIds, presetIds) {
  const all = [...builtinIds, ...presetIds.map((id) => "p:" + id)];
  const first = (Array.isArray(saved) ? saved : []).filter((k, i, a) => all.includes(k) && a.indexOf(k) === i);
  return [...first, ...all.filter((k) => !first.includes(k))];
}

function tileHtml({ key, active, className, attributes, look, name }) {
  const { raised, line, muted } = look.parts;
  const mini = `<span class="tp-mini" aria-hidden="true" style="--r:${raised};--l:${line};--m:${muted}"><i style="background:${look.dot}"></i><b></b><b></b><b></b></span>`;
  return `<button class="theme${className}${active ? " active" : ""}" data-tile="${esc(key)}" ${attributes} style="background:${look.background || look.bg};color:${look.ink}">${mini}<span class="tp-name">${esc(name)}</span></button>`;
}

function builtinTileHtml(theme) {
  const active = !prActive() && (S.settings.theme || "glint") === theme.id;
  const tooltip = theme.tip ? `data-tip="${esc(theme.tip)}" aria-description="${esc(theme.tip)}"` : `title="${esc(t("Drag to reorder"))}"`;
  const { blend } = glintThemeOf(theme.id), { image, painted } = blend ? glintBlendPalette(blend) : {};
  const look = glintTileLook(theme.vars, image, painted);
  if (look.image) look.background = `${look.image}, ${look.bg}`;
  return tileHtml({ key: theme.id, active, className: "", attributes: `data-theme="${theme.id}" ${tooltip}`, look, name: theme.name });
}

function presetTileHtml(preset, look) {
  const active = prActive()?.id === preset.id;
  const tooltip = `title="${esc(t("Right-click to rename, duplicate or delete. Drag to reorder"))}"`;
  return tileHtml({ key: glintPresetTileKey(preset.id), active, className: " tp-tile", attributes: `data-tp="${esc(preset.id)}" ${tooltip}`, look, name: preset.name });
}

function presetTilesHtml() {
  const builtins = window.GLINT_THEMES, presets = S.settings.theme_presets || [], cached = glintPresetTiles(presets), tiles = {};
  for (const theme of builtins) tiles[theme.id] = builtinTileHtml(theme);
  for (const preset of presets) tiles[glintPresetTileKey(preset.id)] = presetTileHtml(preset, cached.get(preset.id).look);
  const order = prTileOrder(S.settings.theme_order, builtins.map((theme) => theme.id), presets.map((preset) => preset.id));
  return `<div class="themes">${order.map((key) => tiles[key] || "").join("")}
    <button class="theme tp-new" data-tp-new title="${esc(t("Starts from the theme's own colors, without your changes and CSS"))}"><b>+</b><span>${t("New preset")}</span></button>
    <button class="theme tp-new" data-tp-save title="${esc(t("Saves the current colors and CSS"))}"><b>+</b><span>${t("Save as new preset")}</span></button>
    <button class="theme tp-new" data-tb-import title="${esc(t("Add a theme from a code"))}"><b>↓</b><span>${t("Import theme")}</span></button></div>`;
}

let prDrag = null;
let prDragAt = -1e9;
function prDragEnd(keep) {
  const d = prDrag;
  prDrag = null;
  if (!d || !d.moved) return;
  d.el.classList.remove("tp-dragging");
  document.body.classList.remove("tp-reordering");
  prDragAt = performance.now();
  const grid = d.el.parentNode;
  if (keep && grid) {
    S.settings.theme_order = [...grid.querySelectorAll("[data-tile]")].map((el) => el.dataset.tile);
    saveSettings();
  } else if (typeof render === "function") render();
}
if (typeof document !== "undefined" && typeof window !== "undefined") {
  document.addEventListener("pointerdown", (e) => {
    prDragEnd(false);
    const tile = e.button === 0 ? e.target.closest?.(".themes .theme[data-tile]") : null;
    if (tile) prDrag = { el: tile, x: e.clientX, y: e.clientY, moved: false };
  });
  window.addEventListener("pointermove", (e) => {
    const d = prDrag;
    if (!d) return;
    if (e.buttons === 0 || !d.el.isConnected) return prDragEnd(false);
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
      d.moved = true;
      d.el.classList.add("tp-dragging");
      document.body.classList.add("tp-reordering");
    }
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".themes .theme[data-tile]");
    if (!over || over === d.el || over.parentNode !== d.el.parentNode) return;
    const r = over.getBoundingClientRect();
    over.parentNode.insertBefore(d.el, e.clientX > r.left + r.width / 2 ? over.nextSibling : over);
  });
  window.addEventListener("pointerup", () => prDragEnd(true));
  window.addEventListener("pointercancel", () => prDragEnd(false));
  window.addEventListener("blur", () => prDragEnd(false));
  window.addEventListener("click", (e) => {
    if (performance.now() - prDragAt < 350 && e.target.closest?.(".themes")) { e.stopPropagation(); e.preventDefault(); }
  }, true);
}

const prShownName = () => (prActive() || glintThemeOf(S.settings.theme)).name;

function prSummaryHint() {
  const name = prShownName();
  return glintUnsavedEdits(S.settings) ? t("{name}, with changes that are not saved as a preset", { name }) : name;
}

function cpActionsHtml() {
  const edited = !!glintUnsavedEdits(S.settings), canSaveOver = edited && prActive();
  return `<div class="cp-acts">
        <button class="btn sm" data-cp-over${canSaveOver ? "" : " hidden"}>${t("Save changes")}</button>
        <button class="btn sm primary" data-tp-save${edited ? "" : " hidden"}>${t("Save as new preset")}</button>
        <button class="btn sm" data-tb-share title="${esc(t("Copy this theme as a code"))}">${t("Share")}</button>
        <button class="btn sm" data-cp-reset-all${edited ? "" : " disabled"}>${t("Reset all")}</button>
      </div>`;
}

function cpRefreshActions() {
  const box = document.querySelector(".cp-acts");
  if (!box) return;
  const edited = !!glintUnsavedEdits(S.settings);
  box.querySelector("[data-cp-over]").hidden = !edited || !prActive();
  box.querySelector("[data-tp-save]").hidden = !edited;
  box.querySelector("[data-cp-reset-all]").disabled = !edited;
}

const CP_MORE_ROWS = GLINT_ROW_TOKENS.filter((token) => !["accent", "bg"].includes(token.id));

const cpBoxHtml = (key, name, hint, inner) => {
  const open = prBySearch.has(key) || uiPref(`glint.${key}Open`, false);
  return `<details class="css-box cp-box" data-cp-box="${key}"${open ? " open" : ""}><summary><span class="name">${name}</span>${hint}</summary>${inner}</details>`;
};

function cpCssHtml(css) {
  const state = `<span class="hint" data-cp-css-state>${css ? t("In use") : ""}</span>`;
  return cpBoxHtml("css", t("Custom theme (CSS)"), state, `<div class="css-help">
        <p>${t("Press Copy AI prompt, paste it into an AI with a line about the look you want, then paste the CSS it gives you below.")}</p>
        <div class="css-actions">
          <button class="btn sm primary" data-act="css-prompt">${ICON.copy}${t("Copy AI prompt")}</button>
          <button class="btn sm" data-cp-css-clear${css ? "" : " disabled"}>${t("Clear")}</button>
        </div>
        <p class="hint">${t("Applied on top of the theme above. This line changes the accent color:")} <code>:root { --accent: #ff4fd8; }</code></p>
      </div>
      ${row(t("Theme changes the corners"), t("Off keeps Glint's own corners, whatever the CSS says"), toggle("css_corners"))}
      <textarea class="code" data-cp-css spellcheck="false" placeholder=":root { --accent: #ff4fd8; }&#10;.card h3 { font-style: italic; }">${esc(css)}</textarea>`);
}

function colorRowsHtml() {
  const rows = CP_MORE_ROWS.map((token) => row(esc(token.row.name()), "", cpCtl(token.id))).join("");
  if (CP.look) cpReadSoon();
  else queueMicrotask(cpReadNow);
  return tbHtml() + cpBoxHtml("colors", t("More colors"), "", `<div class="cp-rows">${rows}</div>`) + cpCssHtml(S.settings.custom_css || "");
}

function prTiles() {
  const grid = document.querySelector("#view .themes");
  if (grid && !pressHolds(grid)) grid.outerHTML = presetTilesHtml();
}

function prRefreshTokens(preset) {
  const tokens = glintTokensOf(glintLooksOf([preset])[0]);
  if (JSON.stringify(tokens) === JSON.stringify(preset.tokens)) return false;
  preset.tokens = tokens;
  return true;
}

window.glintImportsLoaded = (css) => {
  const settings = S.settings;
  if (!settings) return;
  let changed = false;
  for (const preset of settings.theme_presets || []) {
    if (preset.css === css) changed = prRefreshTokens(preset) || changed;
  }
  if (changed) saveSettings(false);
  if (settings.custom_css === css) window.applyGlintTheme(settings.theme, css);
  prTiles();
};

function prApplied(rerender) {
  window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  saveSettings(!!rerender);
  if (rerender) return;
  prTiles();
  const sum = document.querySelector("[data-cp-sum]");
  if (sum) sum.textContent = prSummaryHint();
  const css = S.settings.custom_css || "";
  const st = document.querySelector("[data-cp-css-state]");
  if (st) st.textContent = css ? t("In use") : "";
  for (const clear of document.querySelectorAll("[data-cp-css-clear]")) clear.disabled = !css;
  cpRefreshActions();
  tbRefresh();
}

function prEdit(patch) {
  glintPresetEdit(S.settings, patch);
  prApplied(false);
}

function prPickBuiltin(id) {
  glintPresetPickBuiltin(S.settings, id);
  prApplied(true);
}

async function prNew(from, suggested) {
  const name = await askText(t("Name the new preset"), glintPresetName(S.settings, suggested || prAutoName()), t("Create"));
  if (name) prAdd({ ...(from || { base: S.settings.theme, colors: {}, css: "" }), name });
}

function prAdd({ name, base, colors, css }) {
  const look = { base, colors, css };
  const preset = glintPresetCreate(S.settings, name, { ...look, tokens: glintTokensOf(glintLooksOf([look])[0]) });
  prApplied(true);
  flash(t("Preset saved: {name}", { name: preset.name }));
}

const prReplaceOk = (name) => ask(t('Replace the preset "{name}" with the look you have now? Its old colors and CSS are lost.', { name }), t("Replace"));

function prSaveScreen(name, replacedId) {
  const preset = glintPresetSave(S.settings, name, glintTokensOf(glintReadLook()), replacedId);
  prApplied(true);
  flash(t("Preset saved: {name}", { name: preset.name }));
}

async function prSaveOver(preset) {
  if (await prReplaceOk(preset.name)) prSaveScreen(preset.name, preset.id);
}

async function prSaveAsNew() {
  let name = glintPresetName(S.settings, prActive() ? prActive().name : prAutoName());
  while ((name = await askText(t("Name the new preset"), name, t("Save")))) {
    const sameName = (S.settings.theme_presets || []).find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!sameName || await prReplaceOk(sameName.name)) return prSaveScreen(name, sameName?.id);
  }
}

async function prReset() {
  const edits = glintUnsavedEdits(S.settings);
  if (typeof edits?.css === "string" && !(await ask(t("Reset all? Your changes to the CSS go too."), t("Reset all")))) return;
  glintPresetReset(S.settings);
  prApplied(true);
}

function prMenu(e) {
  const tile = e.target.closest?.("#view .themes .theme");
  if (!tile || !tile.dataset.tile) return false;
  menuIds = [];
  const id = tile.dataset.tp || tile.dataset.theme;
  $("#menu").innerHTML = tile.dataset.tp
    ? mItem("tp-rename", t("Rename…"), ICON.edit, id) + mItem("tp-dup", t("Duplicate"), ICON.copy, id) + mItem("tp-share", t("Copy theme code"), ICON.copy, id) + "<hr>" + mItem("tp-del", t("Delete"), ICON.trash, id, "danger")
    : mItem("tp-dup", t("Duplicate"), ICON.copy, id) + mItem("tp-share", t("Copy theme code"), ICON.copy, id);
  placeMenu(e.clientX, e.clientY);
  return true;
}

async function prMenuAction(m, id) {
  const s = S.settings;
  const p = (s.theme_presets || []).find((x) => x.id === id);
  if (m === "tp-rename" && p) {
    const name = await askText(t('Rename the preset "{name}"', { name: p.name }), p.name, t("Rename"));
    if (!name || name === p.name) return;
    glintPresetRename(s, id, name);
    return prApplied(true);
  }
  if (m === "tp-share") return tbShareTile(id);
  if (m === "tp-dup") {
    const th = window.GLINT_THEMES.find((x) => x.id === id);
    const src = p ? { base: p.base, colors: p.colors, css: p.css } : th && { base: th.id, colors: {}, css: "" };
    if (!src) return;
    return prNew(src, t("{name} copy", { name: p ? p.name : th.name }));
  }
  if (m === "tp-del" && p) {
    if (!(await ask(t('Delete the preset "{name}"? This cannot be undone.', { name: p.name }), t("Delete")))) return;
    glintPresetDelete(s, id);
    return prApplied(true);
  }
}

function prMigrate() {
  if (S.settings && glintPresetMigrate(S.settings, prAutoName(), (looks) => glintLooksOf(looks).map(glintTokensOf))) saveSettings(false);
}

function cpSearchOpen(q) {
  for (const box of document.querySelectorAll("#view .cp-box")) {
    const key = box.dataset.cpBox, hit = !!q && box.textContent.toLowerCase().includes(q);
    if (hit && !box.open) { prBySearch.add(key); box.open = true; }
    else if (!hit && prBySearch.delete(key)) box.open = uiPref(`glint.${key}Open`, false);
  }
}

const cpShownHex = (id) => (CP.look ? cpListed(id).hex : glintEffectiveColor(cpTheme(), cpColors(), id));

function cpCtl(id) {
  const auto = CP_MORE_ROWS.some((token) => token.id === id) ? `<span class="cp-auto" data-cp-auto="${id}" title="${esc(t("Follows your choices above"))}">${t("Auto")}</span>` : "";
  return `<span class="cp-note" data-cp-note="${id}" hidden></span>${auto}<button type="button" class="cp-reset" data-cp-reset="${id}" hidden>${t("Reset")}</button><span class="cp-hex" data-cp-hex="${id}"></span><button type="button" class="cp-swatch" data-cp-var="${id}" style="background:${esc(cpShownHex(id))}"></button>`;
}

function cpNote(id, edits) {
  const picked = glintHexToRgb(cpColors()[id]);
  if (!picked) return "";
  const css = S.settings.custom_css || "", hasCss = !!css.trim();
  const cssEdited = typeof edits.css === "string", colorEdited = !!edits.colors?.[id];
  if (hasCss && cssEdited && !colorEdited) return t("Saved in this preset");
  if (hasCss && glintCssPlaces(cpTheme(), css).list.some((place) => place.id === id && place.held)) return t("Set by custom CSS");
  if (!hasCss && glintThemeOf(cpTheme()).blend) return cpColors()[id] === glintEffectiveColor(cpTheme(), cpColors(), id) ? "" : t("Adjusted so text stays readable");
  const isShownIn = (look) => tlNear(picked, look[id].hex);
  if (isShownIn(CP.look)) return "";
  const shownWithoutCorrections = glintWithoutSheets(["readable-css"], () => isShownIn(glintReadLook()));
  return shownWithoutCorrections ? t("Adjusted so text stays readable") : "";
}

function cpListed(id) {
  const picked = cpColors()[id], { blend } = glintThemeOf(cpTheme()), hasCss = !!(S.settings.custom_css || "").trim();
  if (!blend || hasCss) return CP.look[id];
  return { hex: picked && !cpNote(id, {}) ? picked : glintEffectiveColor(cpTheme(), cpColors(), id), image: "", clear: false };
}

function cpValueText({ hex, image, clear }) {
  if (clear) return t("Transparent");
  return image ? `${t("From CSS")} · ${hex}` : hex;
}

function cpRefreshSwatch(swatch, id, mine) {
  const listed = cpListed(id), { hex, image, clear } = listed;
  const background = clear ? "" : `${image} ${hex}`.trim();
  if (swatch.cpBackground !== background) swatch.style.background = swatch.cpBackground = background;
  const label = t("Change the color: {name} ({hex})", { name: cpRowName(id), hex: cpValueText(listed) });
  swatch.title = label;
  swatch.setAttribute("aria-label", label);
  swatch.classList.toggle("mine", mine);
  swatch.classList.toggle("clear", clear);
}

function cpRefreshRows() {
  const edits = glintUnsavedEdits(S.settings) || {};
  for (const { id } of GLINT_ROW_TOKENS) {
    const swatch = document.querySelector(`.cp-swatch[data-cp-var="${id}"]`);
    if (!swatch) continue;
    const mine = !!edits.colors?.[id], note = cpNote(id, edits);
    cpRefreshSwatch(swatch, id, mine);
    const value = document.querySelector(`[data-cp-hex="${id}"]`), noteEl = document.querySelector(`[data-cp-note="${id}"]`);
    value.textContent = (mine ? t("Custom") + " · " : "") + cpValueText(cpListed(id));
    value.classList.toggle("mine", mine);
    noteEl.textContent = note;
    noteEl.hidden = !note;
    const isPicked = !!cpColors()[id], auto = document.querySelector(`[data-cp-auto="${id}"]`);
    if (auto) auto.hidden = isPicked;
    document.querySelector(`[data-cp-reset="${id}"]`).hidden = !isPicked;
  }
}

function cpReadNow() {
  clearTimeout(CP.readTimer);
  CP.readTimer = 0;
  if (!document.querySelector("#view .cp-rows")) {
    CP.look = null;
    return;
  }
  CP.look = glintReadLook();
  cpRefreshRows();
  if (tbCss()) tbRefresh();
}

const CP_READ_AFTER_MS = 80;
function cpReadSoon() {
  clearTimeout(CP.readTimer);
  CP.readTimer = setTimeout(cpReadNow, CP_READ_AFTER_MS);
}

function cpSave(map) {
  prEdit({ colors: map });
}

const CP = {
  el: null,
  v: "",
  start: {},
  reset: "",
  hsv: { h: 0, s: 0, v: 0 },
  hex: "",
  drag: null,
  raf: 0,
  custom: null,
  look: null,
  readTimer: 0,
  resetIsPlainColor: true,
  lastPick: "",
};

function cpOpen(v, anchor, custom) {
  if (CP.el) cpClose(true);
  CP.custom = custom || null;
  if (custom) {
    CP.v = "";
    CP.start = {};
    CP.reset = glintNormHex(custom.reset || "") || "#808080";
    CP.hex = glintNormHex(custom.hex || "") || CP.reset;
  } else {
    const start = cpColors();
    const without = { ...start };
    delete without[v];
    CP.v = v;
    CP.start = start;
    CP.hex = cpShownHex(v);
    const resetLook = v in start ? glintLooksOf([{ base: cpTheme(), colors: without, css: S.settings.custom_css || "" }])[0][v] : CP.look?.[v];
    CP.reset = resetLook ? resetLook.hex : CP.hex;
    CP.resetIsPlainColor = !resetLook?.image && !resetLook?.clear;
  }
  CP.lastPick = "";
  CP.hsv = glintRgbToHsv(glintHexToRgb(CP.hex));
  const name = custom ? String(custom.name || "") : cpRowName(v);
  const resetTitle = custom ? String(custom.resetTitle || "") : t("The theme's own color: {hex}", { hex: CP.reset });
  const el = document.createElement("div");
  el.className = "cpk";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", t("Pick a color: {name}", { name }));
  el.innerHTML = `<div class="cpk-head"><b>${esc(name)}</b><span class="cpk-cmp"><i class="cpk-old" style="background:${esc(CP.hex)}" title="${esc(t("Before"))}"></i><i class="cpk-new"></i></span></div>
    <div class="cpk-sv" tabindex="0" role="slider" aria-label="${esc(t("Saturation and brightness"))}"><i class="cpk-sv-thumb"></i></div>
    <div class="cpk-hue" tabindex="0" role="slider" aria-label="${esc(t("Hue"))}" aria-valuemin="0" aria-valuemax="360"><i class="cpk-hue-thumb"></i></div>
    <div class="cpk-fields">
      <label class="cpk-f cpk-f-hex"><span>${t("Hex")}</span><input class="field cpk-hex" type="text" maxlength="7" spellcheck="false" autocomplete="off"></label>
      ${["r", "g", "b"].map((c) => `<label class="cpk-f"><span>${c.toUpperCase()}</span><input class="field cpk-n" data-cpk-c="${c}" type="number" min="0" max="255" step="1"></label>`).join("")}
    </div>
    <div class="cpk-foot"><button type="button" class="btn sm" data-cpk="reset" title="${esc(resetTitle)}"><i class="cpk-dot" style="background:${esc(CP.reset)}"></i>${t("Reset")}</button><span class="cpk-tip">${t("Enter keeps it, Esc cancels")}</span></div>`;
  (document.fullscreenElement || document.body).appendChild(el);
  CP.el = el;
  cpPlace(el, anchor);
  cpBind(el);
  cpShow(null);
  el.querySelector(".cpk-sv").focus();
}

function cpPlace(el, anchor) {
  const r = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2, right: innerWidth / 2, top: innerHeight / 3, bottom: innerHeight / 3 };
  const w = el.offsetWidth || 260, h = el.offsetHeight || 330;
  let x = r.left - w - 10;
  if (x < 8) x = Math.min(innerWidth - w - 8, r.right + 10);
  const y = Math.min(Math.max(8, r.top - 40), innerHeight - h - 8);
  el.style.left = `${Math.max(8, x)}px`;
  el.style.top = `${Math.max(8, y)}px`;
}

function cpShow(skip) {
  const el = CP.el;
  if (!el) return;
  const { h, s, v } = CP.hsv;
  const rgb = glintHexToRgb(CP.hex);
  el.querySelector(".cpk-sv").style.backgroundColor = glintRgbToHex(glintHsvToRgb({ h, s: 1, v: 1 }));
  const thumb = el.querySelector(".cpk-sv-thumb");
  thumb.style.left = `${s * 100}%`;
  thumb.style.top = `${(1 - v) * 100}%`;
  thumb.style.background = CP.hex;
  el.querySelector(".cpk-sv").setAttribute("aria-valuetext", t("Saturation {s} %, brightness {v} %", { s: Math.round(s * 100), v: Math.round(v * 100) }));
  el.querySelector(".cpk-hue-thumb").style.left = `${(h / 360) * 100}%`;
  el.querySelector(".cpk-hue").setAttribute("aria-valuenow", String(Math.round(h)));
  el.querySelector(".cpk-new").style.background = CP.hex;
  const hexIn = el.querySelector(".cpk-hex");
  if (hexIn !== skip) hexIn.value = CP.hex;
  for (const n of el.querySelectorAll(".cpk-n")) if (n !== skip) n.value = rgb[n.dataset.cpkC];
  cpPreview();
}

function cpPicked() {
  const map = { ...CP.start };
  const pickedResetColor = CP.lastPick === "color" && CP.hex === CP.reset && CP.resetIsPlainColor;
  if (CP.lastPick === "reset" || pickedResetColor) delete map[CP.v];
  else if (CP.lastPick === "color") map[CP.v] = CP.hex;
  return map;
}

function cpPreview() {
  if (CP.raf) return;
  CP.raf = requestAnimationFrame(() => {
    CP.raf = 0;
    if (!CP.el) return;
    if (CP.custom) { if (typeof CP.custom.onPreview === "function") CP.custom.onPreview(CP.hex); return; }
    if (CP.lastPick) window.glintPreviewColors(cpPicked());
  });
}

function cpSetHsv(hsv, skip) {
  CP.lastPick = "color";
  CP.hsv = { h: Math.min(360, Math.max(0, hsv.h)), s: Math.min(1, Math.max(0, hsv.s)), v: Math.min(1, Math.max(0, hsv.v)) };
  CP.hex = glintRgbToHex(glintHsvToRgb(CP.hsv));
  cpShow(skip);
}

function cpSetHex(hex, skip, pick) {
  const n = glintNormHex(hex);
  if (!n) return false;
  if (pick) CP.lastPick = pick;
  CP.hex = n;
  const hsv = glintRgbToHsv(glintHexToRgb(n));
  if (hsv.s === 0 || hsv.v === 0) hsv.h = CP.hsv.h;
  if (hsv.v === 0) hsv.s = CP.hsv.s;
  CP.hsv = hsv;
  cpShow(skip);
  return true;
}

function cpBind(el) {
  const sv = el.querySelector(".cpk-sv"), hue = el.querySelector(".cpk-hue");
  const fromSv = (e) => { const r = sv.getBoundingClientRect(); cpSetHsv({ h: CP.hsv.h, s: (e.clientX - r.left) / r.width, v: 1 - (e.clientY - r.top) / r.height }); };
  const fromHue = (e) => { const r = hue.getBoundingClientRect(); cpSetHsv({ ...CP.hsv, h: ((e.clientX - r.left) / r.width) * 360 }); };
  for (const [part, fn, name] of [[sv, fromSv, "sv"], [hue, fromHue, "hue"]]) {
    part.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      part.focus();
      CP.drag = name;
      try { part.setPointerCapture(e.pointerId); } catch {}
      fn(e);
    });
    part.addEventListener("pointermove", (e) => { if (CP.drag === name) fn(e); });
    const stop = () => { if (CP.drag === name) CP.drag = null; };
    part.addEventListener("pointerup", stop);
    part.addEventListener("pointercancel", stop);
  }
  el.querySelector(".cpk-hex").addEventListener("input", (e) => {
    const v = e.target.value.trim();
    if (/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.test(v)) cpSetHex(v, e.target, "color");
  });
  el.querySelector(".cpk-hex").addEventListener("blur", (e) => { if (CP.el) e.target.value = CP.hex; });
  for (const n of el.querySelectorAll(".cpk-n")) {
    n.addEventListener("input", () => {
      if (n.value === "") return;
      const rgb = glintHexToRgb(CP.hex);
      rgb[n.dataset.cpkC] = Math.round(Math.min(255, Math.max(0, +n.value || 0)));
      cpSetHex(glintRgbToHex(rgb), n, "color");
    });
    n.addEventListener("blur", () => { if (CP.el) n.value = glintHexToRgb(CP.hex)[n.dataset.cpkC]; });
  }
  el.querySelector('[data-cpk="reset"]').addEventListener("click", () => { cpSetHex(CP.reset, null, "reset"); el.querySelector(".cpk-sv").focus(); });
}

function cpKey(e) {
  if (!CP.el) return false;
  if (e.key === "Escape") { cpClose(false); return true; }
  if (e.key === "Enter") {
    const hexIn = CP.el.querySelector(".cpk-hex");
    if (document.activeElement === hexIn) cpSetHex(hexIn.value);
    cpClose(true);
    return true;
  }
  const on = document.activeElement;
  const step = e.shiftKey ? 10 : 1;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (!d || !CP.el.contains(on)) return false;
  if (on.classList.contains("cpk-sv")) { cpSetHsv({ h: CP.hsv.h, s: CP.hsv.s + (d[0] * step) / 100, v: CP.hsv.v + (d[1] * step) / 100 }); return true; }
  if (on.classList.contains("cpk-hue")) { cpSetHsv({ ...CP.hsv, h: CP.hsv.h + (d[0] || d[1]) * step }); return true; }
  return false;
}

function cpClose(keep) {
  const el = CP.el;
  if (!el) return;
  CP.el = null;
  CP.drag = null;
  if (CP.raf) { cancelAnimationFrame(CP.raf); CP.raf = 0; }
  el.remove();
  const custom = CP.custom;
  CP.custom = null;
  if (custom) {
    const fn = keep ? custom.onKeep : custom.onCancel;
    if (typeof fn === "function") fn(CP.hex);
    return;
  }
  if (keep) {
    const map = cpPicked();
    const changed = JSON.stringify(glintCleanColors(map)) !== JSON.stringify(CP.start);
    if (changed) cpSave(map);
    else window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  } else {
    window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  }
  document.querySelector(`.cp-swatch[data-cp-var="${CP.v}"]`)?.focus();
}

window.addEventListener("keydown", (e) => {
  if (!CP.el) return;
  if (cpKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (CP.el.contains(document.activeElement)) e.stopImmediatePropagation();
}, true);

document.addEventListener("pointerdown", (e) => {
  if (CP.el && !CP.el.contains(e.target)) cpClose(true);
}, true);

document.addEventListener("click", (e) => {
  const sw = e.target.closest?.("[data-cp-var]");
  if (sw) { cpOpen(sw.dataset.cpVar, sw); return; }
  const one = e.target.closest?.("[data-cp-reset]");
  if (one) { const { [one.dataset.cpReset]: dropped, ...rest } = cpColors(); return cpSave(rest); }
  if (e.target.closest?.("[data-tb-share]")) return void tbShare({ ...glintPresetFromScreen(S.settings), name: prShownName() }).catch(fail);
  const all = e.target.closest?.("[data-cp-reset-all]");
  if (all && !all.disabled) return void prReset().catch((err) => fail(err));
  if (e.target.closest?.("[data-cp-over]")) return void prSaveOver(prActive()).catch((err) => fail(err));
  if (e.target.closest?.("[data-tp-save]")) return void prSaveAsNew().catch((err) => fail(err));
  const tp = e.target.closest?.("[data-tp]");
  if (tp) { if (glintPresetPick(S.settings, tp.dataset.tp)) prApplied(true); return; }
  if (e.target.closest?.("[data-tp-new]")) return void prNew().catch((err) => fail(err));
  const clr = e.target.closest?.("[data-cp-css-clear]");
  if (clr && !clr.disabled) {
    const box = document.querySelector("[data-cp-css]");
    if (box) box.value = "";
    return prEdit({ css: "" });
  }
});

document.addEventListener("change", (e) => {
  if (!e.target.matches?.("[data-cp-css]")) return;
  if (e.target.value === (S.settings.custom_css || "")) return;
  prEdit({ css: e.target.value });
});

document.addEventListener("toggle", (e) => {
  if (!e.target.classList?.contains("cp-box")) return;
  const key = e.target.dataset.cpBox;
  if (e.target.open && prBySearch.has(key)) return;
  prBySearch.delete(key);
  setUiPref(`glint.${key}Open`, e.target.open);
}, true);
window.addEventListener("resize", () => cpClose(true));

document.addEventListener("load", (e) => { if (e.target.id === "custom-css" && glintLoadedSettings()) cpReadSoon(); }, true);
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  if (!glintLoadedSettings()) return;
  window.applyGlintTheme(S.settings.theme, S.settings.custom_css);
  prTiles();
});

{
  const apply = window.applyGlintTheme;
  window.applyGlintTheme = (...args) => { apply(...args); cpReadSoon(); };
}
