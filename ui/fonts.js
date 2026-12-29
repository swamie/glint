"use strict";

const FONT_PRESETS = [
  { id: "glint:montserrat", name: "Montserrat", file: "fonts/Montserrat-ExtraBold.woff2" },
  { id: "glint:bebas", name: "Bebas Neue", file: "fonts/BebasNeue-Regular.woff2" },
  { id: "glint:marker", name: "Permanent Marker", file: "fonts/PermanentMarker-Regular.woff2" },
];
const FONT_DEFAULT_CSS = '"Segoe UI", system-ui, sans-serif';

const FONTS = {
  sys: null,
  sysAsk: null,
  loads: new Map(),
  ready: new Set(),
  subs: new Set(),
};

function fontId(x) {
  const s = typeof x === "string" ? x : "";
  if (FONT_PRESETS.some((p) => p.id === s)) return s;
  return /^sys:[^\u0000-\u001f"\\]{1,120}$/.test(s) ? s : "";
}
const fontPreset = (id) => FONT_PRESETS.find((p) => p.id === id) || null;
const fontName = (id) => (fontPreset(id)?.name) || (String(id).startsWith("sys:") ? String(id).slice(4) : "");
const fontAlias = (id) => "Glint Font " + fontName(id);
const fontQuote = (s) => `"${String(s).replace(/["\\]/g, "")}"`;

function fontCss(id) {
  id = fontId(id);
  if (!id) return FONT_DEFAULT_CSS;
  const sys = id.startsWith("sys:") ? `${fontQuote(fontName(id))}, ` : "";
  return `${fontQuote(fontAlias(id))}, ${sys}${FONT_DEFAULT_CSS}`;
}

function fontOnLoad(fn) { FONTS.subs.add(fn); return () => FONTS.subs.delete(fn); }

function fontSystemList(fresh) {
  if (FONTS.sysAsk && !fresh) return FONTS.sysAsk;
  const inv = typeof invoke === "function" ? invoke : null;
  FONTS.sysAsk = (inv ? inv("system_fonts", { fresh: !!fresh }) : Promise.resolve([]))
    .then((v) => (FONTS.sys = Array.isArray(v) ? v.filter((f) => f && typeof f.family === "string") : []))
    .catch(() => (FONTS.sys = []));
  return FONTS.sysAsk;
}

function fontLoad(id) {
  id = fontId(id);
  if (!id || typeof FontFace === "undefined" || typeof document === "undefined") return Promise.resolve(!id);
  if (FONTS.loads.has(id)) return FONTS.loads.get(id);
  const desc = { weight: "1 1000", style: "normal", display: "block" };
  const p = (async () => {
    let src;
    const pre = fontPreset(id);
    if (pre) src = `url(${pre.file})`;
    else {
      const list = FONTS.sys || (await fontSystemList());
      const f = list.find((x) => x.family === fontName(id));
      if (!f) return false;
      src = await invoke("system_font_bytes", { path: f.path, index: f.index || 0 });
      if (!(src instanceof ArrayBuffer)) src = src?.buffer instanceof ArrayBuffer ? src.buffer : new Uint8Array(src || []).buffer;
    }
    const face = new FontFace(fontAlias(id), src, desc);
    await face.load();
    document.fonts.add(face);
    FONTS.ready.add(id);
    for (const fn of FONTS.subs) { try { fn(id); } catch { } }
    return true;
  })().catch((e) => { console.warn("font", id, e); return false; });
  FONTS.loads.set(id, p);
  return p;
}

function fontReady(id) {
  id = fontId(id);
  if (!id || FONTS.ready.has(id)) return true;
  fontLoad(id);
  return false;
}

async function fontsReadyFor(items) {
  const ids = new Set((items || []).filter((o) => o && (o.kind === "text" || o.kind === "mask")).map((o) => fontId(o.font)).filter(Boolean));
  await Promise.all([...ids].map(fontLoad));
  if (typeof document !== "undefined" && document.fonts?.ready) await document.fonts.ready;
}

function fontOptionsHtml(cur) {
  cur = fontId(cur);
  FONT_PRESETS.forEach((p) => fontLoad(p.id));
  const opt = (id, label, css) => `<option value="${esc(id)}" data-font="${esc(css)}"${id === cur ? " selected" : ""}>${esc(label)}</option>`;
  let html = opt("", t("Default"), FONT_DEFAULT_CSS);
  html += `<optgroup label="${esc(t("Glint fonts"))}">${FONT_PRESETS.map((p) => opt(p.id, p.name, fontCss(p.id))).join("")}</optgroup>`;
  const sys = FONTS.sys || [];
  const ids = sys.map((f) => "sys:" + f.family);
  if (cur.startsWith("sys:") && !ids.includes(cur)) ids.unshift(cur);
  if (ids.length) html += `<optgroup label="${esc(t("On this computer"))}">${ids.map((id) => opt(id, fontName(id), `${fontQuote(fontName(id))}, ${FONT_DEFAULT_CSS}`)).join("")}</optgroup>`;
  else if (!FONTS.sys) html += `<option value="" disabled>${esc(t("Looking for your fonts…"))}</option>`;
  return html;
}
