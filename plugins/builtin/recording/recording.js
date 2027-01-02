const { ctx, t, esc, keyText } = Glint;
const PROC = "live";
let ext = null;
const X = (name, ...a) => { try { return ext && typeof ext[name] === "function" ? ext[name](...a) : undefined; } catch (e) { console.error(`Glint Stream: ${name} failed`, e); return undefined; } };
let status = { running: false, started: 0, error: "", log: [] };
let run = { running: false, started: 0, error: "", log: [] };
let idleRun = 0;
let liveSince = { run: 0, at: 0 };
let recWas = "";
let poll = 0;
const ON_LINUX = typeof navigator !== "undefined" && /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
const even = (v) => Math.max(2, Math.floor(v / 2) * 2);

function monitorOf(c) {
  const g = c.glint;
  const list = g.monitors || [];
  return list.find((m) => m.index === c.s.monitor) || list.find((m) => m.index === g.settings.monitor) || list[0] || { index: 0, name: "", width: 1920, height: 1080 };
}

/** While a run lasts its picture keeps the size, rate and encoder it began with: platforms cut the stream off, or
    a recording breaks, when they change. */
const asBegun = (c) => { const air = c.s.on_air; return run.running && air && air.run === run.started ? Object.create(c, { air: { value: air } }) : c; };
const shapeNow = (c) => ({ size: sizeOf(c), fps: streamFps(c), enc: encoderOf(c), kbps: streamKbps(c) });
const streamKbps = (c) => (c.air ? c.air.kbps : Math.min(51000, Math.max(500, +c.s.bitrate || 6000)));
function keepShape(c, shape) { c.s.on_air = { ...shape, run: run.started }; c.save(); }
function encoderOf(c) {
  if (c.air) return c.air.enc;
  const g = c.glint;
  const e = c.s.encoder && c.s.encoder !== "auto" ? c.s.encoder : tested || (g.hardware && g.hardware.encoder) || (g.status && g.status.encoder) || "x264";
  return ["nvenc", "amf", "qsv", "x264"].includes(e) ? e : "x264";
}
/** The encoder that passed Glint's test. The card's brand is only a guess: a GT 1030 has no NVENC, and an old driver refuses it. */
let tested = "", testing = null;
const autoEncoder = (c) => (c.s.encoder || "auto") === "auto";
function testEncoder(c) {
  testing ||= Promise.resolve(c.invoke("tested_encoder")).then((e) => { if (e && e !== tested) { tested = e; c.render(); } }).catch(() => {}).finally(() => { testing = null; });
  // A graphics driver that hangs must not keep a recording from starting.
  return Promise.race([testing, new Promise((r) => setTimeout(r, 8000))]);
}

function sizeOf(c) {
  if (c.air) return c.air.size;
  const mon = monitorOf(c);
  const h = c.s.height > 0 && c.s.height < mon.height ? c.s.height : mon.height;
  const w = even((mon.width * h) / mon.height);
  return { w, h: even(h), scaled: even(h) !== mon.height || w !== mon.width };
}

const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const f4 = (v) => String(+(+v).toFixed(4));
const newScreen = () => ({ id: "screen", type: "screen", x: 0, y: 0, w: 1, h: 1, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true });
const TYPES = ["screen", "camera", "image", "video", "color", "blur", "text", "chat", "alert", "web"];
const WEB_CSS = "body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }";
const VIDEO_RE = /\.(mp4|m4v|mkv|mov|webm|avi)$/i;
const rid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function scenesOf(c) {
  let list = Array.isArray(c.s.scenes) ? c.s.scenes.filter((x) => x && typeof x === "object") : [];
  if (!list.length) {
    const old = c.s.scene && typeof c.s.scene === "object" && Array.isArray(c.s.scene.sources) ? c.s.scene.sources : [newScreen()];
    list = [{ id: "scene-1", name: t("Scene {n}", { n: 1 }), sources: old }];
  }
  c.s.scene = null;
  const ids = new Set();
  list.forEach((sc, i) => {
    sc.id = String(sc.id || "") && !ids.has(String(sc.id)) ? String(sc.id) : rid("scene");
    ids.add(sc.id);
    sc.name = String(sc.name || "").trim().slice(0, 40) || t("Scene {n}", { n: i + 1 });
    if (!Array.isArray(sc.sources)) sc.sources = [];
  });
  c.s.scenes = list;
  if (!list.some((x) => x.id === c.s.scene_live)) c.s.scene_live = list[0].id;
  if (!list.some((x) => x.id === c.s.scene_edit)) c.s.scene_edit = c.s.scene_live;
  if (!["cut", "fade"].includes(c.s.transition)) c.s.transition = "cut";
  return list;
}
const liveScene = (c) => scenesOf(c).find((x) => x.id === c.s.scene_live);
const editScene = (c) => scenesOf(c).find((x) => x.id === c.s.scene_edit);
let obsPage = false;
let obsMode = "record";
let studio = false;
const workScene = (c) => (studio ? editScene(c) : liveScene(c));

function sources(c, sc = workScene(c)) {
  let list = Array.isArray(sc.sources) ? sc.sources.filter((x) => x && typeof x === "object" && TYPES.includes(x.type)) : [];
  const first = list.find((x) => x.type === "screen");
  list = list.filter((x) => x.type !== "screen" || x === first);
  for (const x of list) {
    if (x.type === "screen") x.id = "screen";
    else x.id = String(x.id || rid("src"));
    x.w = clamp(num(x.w, 1), 0.01, 4); x.h = clamp(num(x.h, 1), 0.01, 4);
    x.x = clamp(num(x.x, 0), -4, 4); x.y = clamp(num(x.y, 0), -4, 4);
    const k = Array.isArray(x.crop) ? x.crop : [];
    x.crop = [0, 1, 2, 3].map((i) => clamp(num(k[i], 0), 0, 0.95));
    if (x.crop[0] + x.crop[2] > 0.95) x.crop[2] = 0.95 - x.crop[0];
    if (x.crop[1] + x.crop[3] > 0.95) x.crop[3] = 0.95 - x.crop[1];
    x.rot = clamp(Math.round(num(x.rot, 0)), -180, 180);
    x.opacity = clamp(Math.round(num(x.opacity, 100)), 5, 100);
    x.flip = !!x.flip; x.vflip = !!x.vflip; x.visible = x.visible !== false; x.locked = !!x.locked;
    x.label = String(x.label || "").slice(0, 40);
    if (x.type === "screen") x.kind = KINDS.includes(x.kind) ? x.kind : "";
    if (x.type === "camera") x.device = String(x.device || "");
    if (x.type === "image") { x.file = String(x.file || ""); x.name = String(x.name || ""); }
    if (x.type === "video") { x.file = String(x.file || ""); x.name = String(x.name || ""); x.loop = x.loop !== false; x.sound = !!x.sound && x.audio !== false; x.vol = clamp(num(x.vol, 100), 0, 150); }
    if (x.type === "web") { x.url = String(x.url || "").trim().slice(0, 2000); x.pw = clamp(Math.round(num(x.pw, 800)), 16, 3840); x.ph = clamp(Math.round(num(x.ph, 600)), 16, 2160); x.css = typeof x.css === "string" ? x.css.slice(0, 4000) : WEB_CSS; }
    if (x.type === "color") { x.color = /^#[0-9a-f]{6}$/i.test(x.color) ? x.color.toLowerCase() : "#1f6feb"; x.crop = [0, 0, 0, 0]; }
    if (x.type === "blur") Object.assign(x, { strength: clamp(Math.round(num(x.strength, 40)), 1, 100), crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100 });
    if (x.type === "text") textFit(c, x);
    if (VF_TYPES.includes(x.type)) x.vf = vfOf(x.vf); else delete x.vf;
    if (x.type === "chat" || x.type === "alert") {
      x.font = FONTS[x.font] ? x.font : x.type === "chat" ? "segoe" : "segoeb";
      x.color = /^#[0-9a-f]{6}$/i.test(x.color) ? x.color.toLowerCase() : "#ffffff";
      x.size = clamp(num(x.size, x.type === "chat" ? 0.028 : 0.05), 0.01, 0.2);
      x.bg = x.bg !== false; x.shadow = x.shadow !== false;
      Object.assign(x, { crop: [0, 0, 0, 0], rot: 0, flip: false });
    }
    if (x.v && typeof x.v === "object") {
      const v = x.v, box = Number.isFinite(+v.x) && Number.isFinite(+v.y);
      x.v = { hide: !!v.hide };
      if (box) { x.v.x = clamp(+v.x, -4, 4); x.v.y = clamp(+v.y, -4, 4); }
      if (box && Number.isFinite(+v.w) && x.type !== "text") { x.v.w = clamp(num(v.w, 1), 0.01, 4); x.v.h = clamp(num(v.h, 1), 0.01, 4); }
    } else delete x.v;
  }
  for (const type of ["chat", "alert"]) { const one = list.find((x) => x.type === type); list = list.filter((x) => x.type !== type || x === one); }
  sc.sources = list;
  return list;
}

const VF_TYPES = ["screen", "camera", "image", "video", "web"];
const VF_DEF = { cc: false, bright: 0, contrast: 100, sat: 100, gamma: 100, hue: 0, lut: "", lut_name: "", lut_mix: 100, key: false, key_color: "#00ff00", key_sim: 28, key_blend: 6 };
function vfOf(v) {
  const o = { ...VF_DEF, ...(v && typeof v === "object" ? v : {}) }, r = (k, lo, hi) => { o[k] = clamp(Math.round(num(o[k], VF_DEF[k])), lo, hi); };
  o.cc = !!o.cc; o.key = !!o.key;
  r("bright", -100, 100); r("contrast", 0, 200); r("sat", 0, 300); r("gamma", 10, 300); r("hue", -180, 180); r("lut_mix", 0, 100); r("key_sim", 1, 100); r("key_blend", 0, 100);
  o.key_color = /^#[0-9a-f]{6}$/i.test(o.key_color) ? o.key_color.toLowerCase() : VF_DEF.key_color;
  o.lut = String(o.lut || ""); o.lut_name = String(o.lut_name || "").slice(0, 80);
  return o;
}
const vfCount = (x) => (x.vf ? (x.vf.cc ? 1 : 0) + (x.vf.lut ? 1 : 0) + (x.vf.key ? 1 : 0) : 0);
function vfChain(x, tag) {
  const v = x.vf, out = [];
  if (!v) return out;
  if (v.cc && (v.bright || v.contrast !== 100 || v.sat !== 100 || v.gamma !== 100)) out.push(`eq=brightness=${f4(v.bright / 200)}:contrast=${f4(v.contrast / 100)}:saturation=${f4(v.sat / 100)}:gamma=${f4(v.gamma / 100)}`);
  if (v.cc && v.hue) out.push(`hue=h=${v.hue}`);
  if (v.lut && v.lut_mix > 0) {
    const lut = `lut3d=${escGraph(`file=${escOpt(v.lut.replace(/\\/g, "/"))}:interp=tetrahedral`)}`;
    if (v.lut_mix >= 100) out.push(lut);
    else out.push(`format=gbrap,split[${tag}la][${tag}lb];[${tag}lb]${lut}[${tag}lc];[${tag}la][${tag}lc]blend=all_mode=normal:all_opacity=${f4(v.lut_mix / 100)}`);
  }
  if (v.key) {
    const key = `chromakey=color=0x${v.key_color.slice(1)}:similarity=${f4(v.key_sim / 100)}:blend=${f4(v.key_blend / 100)}`;
    // chromakey writes its own see-through parts over those the picture has.
    out.push(mayBeClear(x) ? `format=yuva444p,split[${tag}ka][${tag}kb];[${tag}kb]${key}[${tag}kc];[${tag}kc][${tag}ka]blend=c3_mode=multiply` : `format=yuva444p,${key}`);
  }
  return out;
}
/** What ffmpeg's eq and hue do without gamma, as rows for red, green and blue of red, green, blue and a constant. They work on
    the picture's brightness and colour apart, and black is 16 of 255 there and white 235. */
function vfMatrix({ bright, contrast, sat, hue }) {
  const k = contrast / 100, more = ((1 - k) * 111.5 + (bright / 200) * 255) / 219, a = (hue * Math.PI) / 180, cos = (Math.cos(a) * sat) / 100, sin = (Math.sin(a) * sat) / 100;
  const y = [0.2126, 0.7152, 0.0722], cb = y.map((v, i) => ((i === 2) - v) / 1.8556), cr = y.map((v, i) => ((i === 0) - v) / 1.5748);
  return [[0, 1.5748], [-0.18732, -0.46812], [1.8556, 0]].map(([u, v]) => [...y.map((l, i) => k * l + u * (cos * cb[i] - sin * cr[i]) + v * (sin * cb[i] + cos * cr[i])), more]);
}
/** The colour correction as a filter for the preview, or "". */
function vfSvg(x, id) {
  const v = x.vf;
  if (!v || !v.cc || (!v.bright && !v.hue && [v.contrast, v.sat, v.gamma].every((n) => n === 100))) return "";
  const rows = (list) => list.map(([r, g, b, more]) => [r, g, b, 0, more].map(f4).join(" ")).join(" ") + " 0 0 0 1 0";
  let steps = `<feColorMatrix values="${rows(vfMatrix(v))}" result="c"/>`;
  if (v.gamma !== 100) {
    const k = v.contrast / 100, luma = [0.2126, 0.7152, 0.0722].map((l) => (l * k * 219) / 255).concat((k * 16) / 255 + (1 - k) / 2 + v.bright / 200);
    const table = Array.from({ length: 129 }, (_, i) => f4(0.5 + (((i / 128) ** (100 / v.gamma) - i / 128) * 255) / 438)).join(" "), of = ["R", "G", "B"].map((ch) => `<feFunc${ch} type="table" tableValues="${table}"/>`).join("");
    steps += `<feColorMatrix in="SourceGraphic" values="${rows([luma, luma, luma])}"/><feComponentTransfer>${of}</feComponentTransfer><feComposite in2="c" operator="arithmetic" k2="2" k3="1" k4="-1"/>`;
  }
  return `<svg class="st-vf-def" width="0" height="0"><filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">${steps}</filter></svg>`;
}

const FONTS = {
  segoe: { name: "Segoe UI", css: "'Segoe UI', sans-serif", file: "C:/Windows/Fonts/segoeui.ttf" },
  segoeb: { name: "Segoe UI Bold", css: "'Segoe UI', sans-serif", weight: 700, file: "C:/Windows/Fonts/segoeuib.ttf" },
  arial: { name: "Arial", css: "Arial, sans-serif", gap: 67 / 2048, file: "C:/Windows/Fonts/arial.ttf" },
  impact: { name: "Impact", css: "Impact, sans-serif", file: "C:/Windows/Fonts/impact.ttf" },
  consolas: { name: "Consolas", css: "Consolas, monospace", file: "C:/Windows/Fonts/consola.ttf" },
  georgia: { name: "Georgia", css: "Georgia, serif", file: "C:/Windows/Fonts/georgia.ttf" },
};
const LINE = 1.2;
let measureCtx = null;
function textFit(c, x) {
  x.text = String(x.text == null ? "Text" : x.text).replace(/[\r\n]+/g, " ").slice(0, 200);
  x.font = FONTS[x.font] ? x.font : "segoeb";
  x.color = /^#[0-9a-f]{6}$/i.test(x.color) ? x.color.toLowerCase() : "#ffffff";
  x.size = clamp(num(x.size, 0.06), 0.01, 0.5);
  x.bg = !!x.bg; x.shadow = x.shadow !== false;
  Object.assign(x, { crop: [0, 0, 0, 0], rot: 0, flip: false });
  const { w, h } = sizeOf(c), f = FONTS[x.font], px = x.size * h;
  let tw = px * 0.55 * Math.max(1, x.text.length);
  try {
    measureCtx = measureCtx || document.createElement("canvas").getContext("2d");
    measureCtx.font = `${f.weight || 400} ${px}px ${f.css}`;
    tw = measureCtx.measureText(x.text || " ").width;
  } catch (e) { }
  x.w = Math.max(0.01, (tw + (x.bg ? px * 0.5 : 0)) / w);
  x.h = (px * LINE + (x.bg ? px * 0.5 : 0)) / h;
}
/** How the page puts letters of 1 px in a line: `half` above and below them, the baseline at `base`. `line`: from line to line in ffmpeg, which adds the font's own `gap`. */
function lineOf(f) {
  let up = 1.079, down = 0.251;
  try {
    measureCtx = measureCtx || document.createElement("canvas").getContext("2d");
    measureCtx.font = `${f.weight || 400} 100px ${f.css}`;
    const m = measureCtx.measureText("x");
    if (m.fontBoundingBoxAscent > 0) { up = m.fontBoundingBoxAscent / 100; down = m.fontBoundingBoxDescent / 100; }
  } catch (e) { }
  const half = (LINE - up - down) / 2;
  return { half, base: half + up, line: up + down + (f.gap || 0) };
}
const escOpt = (s) => String(s).replace(/[\\':]/g, "\\$&");
const escGraph = (s) => String(s).replace(/[\\'[\],;]/g, "\\$&");

const shown = (c, sc = liveScene(c), tall = false) => sources(c, sc).filter((x) => x.visible && !(tall && x.v && x.v.hide) && (["screen", "blur", "color", "chat", "alert"].includes(x.type) || (x.type === "text" && x.text.trim()) || (x.type === "web" && webOk(x.url)) || (x.device && !ON_LINUX) || x.file));
const webOk = (url) => /^https?:\/\/\S+$/i.test(url || "");
const webKey = (x) => [x.url, x.pw, x.ph, x.css].join("\n");
const webOpen = new Map();
let webBusy = null, webSyncedAt = 0;
const WEB_AGAIN_MS = 20000;
async function webSync(c) {
  if (ON_LINUX) return;
  const want = [...new Map([...shown(c), ...shown(c, liveScene(c), true)].filter((x) => x.type === "web").map((x) => [x.id, x])).values()];
  const run1 = async () => {
    for (const x of want) {
      const had = webOpen.get(x.id);
      if (had && had.key === webKey(x) && (had.hwnd || Date.now() - had.at < WEB_AGAIN_MS)) continue;
      try { webOpen.set(x.id, { key: webKey(x), hwnd: await c.invoke("web_source_open", { id: x.id, url: x.url, width: x.pw, height: x.ph, css: x.css }) }); }
      catch (e) { webOpen.set(x.id, { key: webKey(x), hwnd: 0, at: Date.now() }); c.flash(`${nameOf(x)}: ${e && e.message ? e.message : e}`, true); }
    }
    const keep = want.map((x) => x.id);
    if ([...webOpen.keys()].some((id) => !keep.includes(id))) {
      for (const id of [...webOpen.keys()]) if (!keep.includes(id)) webOpen.delete(id);
      await c.invoke("web_source_close", { keep }).catch(() => {});
    }
  };
  webSyncedAt = Date.now();
  webBusy = (webBusy || Promise.resolve()).then(run1, run1);
  return webBusy;
}
function webCloseAll(c) {
  if (!webOpen.size || Date.now() - webSyncedAt < 15000) return;
  webOpen.clear();
  c.invoke("web_source_close", { keep: [] }).catch(() => {});
}
const webNeedsSync = (c) => {
  const want = [...shown(c), ...shown(c, liveScene(c), true)].filter((x) => x.type === "web");
  return want.some((x) => { const had = webOpen.get(x.id); return !had || had.key !== webKey(x) || (!had.hwnd && Date.now() - had.at > WEB_AGAIN_MS); }) || [...webOpen.keys()].some((id) => !want.some((x) => x.id === id));
};
const mayBeClear = (x) => x.type === "web" || (x.type === "image" ? !/\.jpe?g$/i.test(x.file) : x.type === "video" && !/\.(mp4|m4v|avi)$/i.test(x.file));
const isGif = (x) => /\.gif$/i.test(x.file || "");
const sigmaOf = (x) => 2 + x.strength * 0.4;
const untouched = (x) => !vfCount(x) && x.x === 0 && x.y === 0 && x.w === 1 && x.h === 1 && !x.rot && !x.flip && !x.vflip && x.opacity === 100 && x.crop.every((v) => !v);
const FADE_MS = [50, 5000];
const fadeMs = (c) => clamp(Math.round(num(c.s.fade_ms, 500)), ...FADE_MS);
const plain = (c) => { const v = shown(c); return c.s.transition !== "fade" && v.length === 1 && v[0].type === "screen" && untouched(v[0]); };
const fillsCanvas = (x, b) => b.x === 0 && b.y === 0 && b.w === 1 && b.h === 1 && !x.rot && x.opacity === 100 && x.crop.every((v) => !v) && !(x.vf && x.vf.key);
function shapeOf(c, x) {
  if (x.type === "screen") { const m = monitorOf(c); return m.width / m.height; }
  return x.aw > 0 && x.ah > 0 ? x.aw / x.ah : 16 / 9;
}

const tallSize = (c) => { const { h } = sizeOf(c); return { w: even(h), h: even((h * 16) / 9) }; };
const aspectOf = (c) => { const { w, h } = sizeOf(c); return w / h; };
function tallBox(x, A) {
  const band = 9 / (16 * A), v = x.v || {};
  const def = { x: x.x, y: (1 - band) / 2 + x.y * band, w: x.w, h: x.h * band };
  if (x.type === "text") return { x: Number.isFinite(v.x) ? v.x : def.x, y: Number.isFinite(v.y) ? v.y : def.y, w: x.w * A, h: (x.h * 9) / 16 };
  return Number.isFinite(v.x) && Number.isFinite(v.w) ? { x: v.x, y: v.y, w: v.w, h: v.h } : def;
}
function tallView(x, A) {
  const own = () => { if (!x.v || !Number.isFinite(x.v.w)) x.v = { ...tallBox(x, A), hide: !!(x.v && x.v.hide) }; return x.v; };
  return new Proxy(x, {
    get(t, k) {
      if (k === "x" || k === "y" || k === "w" || k === "h") return tallBox(t, A)[k];
      if (k === "visible") return t.visible && !(t.v && t.v.hide);
      return t[k];
    },
    set(t, k, val) {
      if (k === "w" || k === "h") { if (t.type === "text") t[k] = k === "w" ? val / A : (val * 16) / 9; else own()[k] = val; }
      else if (k === "x" || k === "y") own()[k] = val;
      else if (k === "visible") { if (val) { if (t.v) t.v.hide = false; t.visible = true; } else own().hide = true; }
      else t[k] = val;
      return true;
    },
  });
}

const CHAT_FILE = "chat", ALERT_FILE = "alert";

/** Without a matrix ffmpeg takes BT.601 and says nothing, or what the scene's first file or camera says. Players expect BT.709. */
const TO_709 = "out_color_matrix=bt709:out_range=tv", AS_709 = "setparams=colorspace=bt709:range=tv:color_primaries=bt709:color_trc=bt709";

/**
 * A decoder holds back as many pictures as it has threads, half a second of a 30 fps video. The scene waits for them,
 * and the screen loses its pictures meanwhile. Above 1440p one thread may not keep up.
 */
const oneThread = (x) => (x.aw * x.ah <= 2560 * 1440 ? ["-threads", "1"] : []);
/** Windows gives pictures only when the screen refreshes: asked for 60 it gives 48 on a 144 Hz screen. So it is asked for more, and what is too much is dropped (see pace.rs). */
const pageCapture = (hwnd, f, x) => `gfxcapture=hwnd=${hwnd}:max_framerate=${Math.round(f * 2.1)}:capture_cursor=0:width=${x.pw}:height=${x.ph}:resize_mode=scale_aspect,select='if(gte(t+1/${f * 4},ld(0)),st(0,max(ld(0),t-1/${f})+1/${f})*0+1,0)',hwdownload,format=bgra`;
function sceneGraph(c, fps, w, h, T = null) {
  const sc = liveScene(c), A = w / h;
  const wide = shown(c, sc), tall = T ? shown(c, sc, true) : [];
  const all = sources(c, sc).filter((x) => wide.includes(x) || tall.includes(x));
  const screen = all.some((x) => x.type === "screen");
  const inputs = [], pre = [], from = new Map();
  let cam = 0, k = 0;
  for (const x of all) {
    if (["text", "blur", "color", "chat"].includes(x.type)) continue;
    let src;
    if (x.type === "screen") src = "{source}";
    else if (x.type === "alert") {
      // ffmpeg rebuilds the whole graph, the capture too, when an input's frame size changes unless told not to: the idle alert is 1x1.
      inputs.push("-re", "-stream_loop", "-1", "-framerate", String(ALERT_FPS), "-reinit_filter", "0", "-f", "image2", "-i", `{textpath}/${ALERT_FILE}.png`);
      src = `[${cam++}:v]`;
    } else if (x.type === "web") {
      const open = webOpen.get(x.id);
      if (!open || !open.hwnd) continue;
      inputs.push("-thread_queue_size", "512", "-f", "lavfi", "-i", pageCapture(open.hwnd, Math.min(fps, 60), x));
      src = `[${cam++}:v]`;
    } else {
      if (x.type === "camera") inputs.push("-f", "dshow", "-rtbufsize", "256M", "-thread_queue_size", "512", "-i", `video=${x.device}`);
      else if (x.type === "video") inputs.push(...(x.loop ? ["-stream_loop", "-1"] : []), ...oneThread(x), "-re", "-i", x.file);
      else if (isGif(x)) inputs.push("-stream_loop", "-1", "-i", x.file);
      else inputs.push("-i", x.file);
      src = `[${cam++}:v]`;
    }
    const inW = wide.includes(x), inT = tall.includes(x);
    if (inW && inT) { pre.push(`${src}${src.startsWith("[") ? "" : ","}split[pw${k}][pt${k}]`); from.set(x.id, { wide: `[pw${k}]`, tall: `[pt${k}]` }); k++; }
    else from.set(x.id, { wide: inW ? src : "", tall: inT ? src : "" });
  }
  const one = (list, W, H, tag, isTall) => {
    const bottom = list[0] && list[0].type === "screen" && fillsCanvas(list[0], isTall ? tallBox(list[0], A) : list[0]) ? list[0] : null;
    const parts = bottom ? [] : [`color=c=black:s=${W}x${H}:r=${fps}${screen ? "" : ",realtime"},format=yuv420p,${AS_709}[${tag}bg]`];
    let last = `${tag}bg`, n = 0;
    const unit = Math.min(W, H);
    for (const x of list) {
      if (x.type === "web" && !from.has(x.id)) continue;
      const b = isTall ? tallBox(x, A) : x, out = `${tag}o${n}`;
      if (x.type === "text" || x.type === "chat") {
        const px = Math.max(4, Math.round(unit * x.size)), f = FONTS[x.font], pad = x.bg ? Math.round(px * 0.25) : 0, at = lineOf(f);
        const bx = Math.round(W * b.x), by = Math.round(H * b.y), bw = Math.round(W * b.w), bh = Math.round(H * b.h);
        // A box of drawtext's own would be as high as the letters of this very text.
        if (x.bg) { parts.push(`[${last}]drawbox=x=${bx}:y=${by}:w=${bw}:h=${bh}:color=black@${f4(((x.type === "text" ? 0.55 : 0.45) * x.opacity) / 100)}:t=fill[${tag}cb${n}]`); last = `${tag}cb${n}`; }
        const o = [`fontfile=${escOpt(f.file)}`, "expansion=none", `fontsize=${px}`, `fontcolor=${x.color}@${f4(x.opacity / 100)}`];
        if (x.type === "text") {
          o.splice(1, 0, `text=${escOpt(x.text)}`);
          o.push(`x=${bx + pad}`, "y_align=baseline", `y=${by + pad + Math.round(px * at.base)}`);
        } else {
          o.splice(1, 0, `textfile=${escOpt(`{textdir}/${CHAT_FILE}.txt`)}`, "reload=1");
          const more = Math.round(px * (LINE - at.line)); // `th` leaves it out
          o.push(`line_spacing=${more}`, `x=${bx + Math.round(px * 0.4)}`, "y_align=font", `y=${by + bh - Math.round(px * (0.4 + at.half))}-th-${more}*(round(th/lh)-1)`);
        }
        if (x.shadow) o.push(`shadowx=${Math.max(1, Math.round(px / 24))}`, `shadowy=${Math.max(1, Math.round(px / 24))}`, `shadowcolor=black@${f4(0.6 * x.opacity / 100)}`);
        parts.push(`[${last}]drawtext=${escGraph(o.join(":"))}[${out}]`);
        last = out; n++;
        continue;
      }
      if (x.type === "blur") {
        let x0 = Math.max(0, Math.round(W * b.x)), y0 = Math.max(0, Math.round(H * b.y));
        x0 -= x0 % 2; y0 -= y0 % 2;
        const bw = Math.min(W, Math.round(W * (b.x + b.w))) - x0, bh = Math.min(H, Math.round(H * (b.y + b.h))) - y0;
        if (bw < 8 || bh < 8) continue;
        parts.push(`[${last}]split[${tag}a${n}][${tag}b${n}]`, `[${tag}b${n}]crop=${even(bw)}:${even(bh)}:${x0}:${y0},gblur=sigma=${f4(sigmaOf(x))}:steps=2[${tag}s${n}]`, `[${tag}a${n}][${tag}s${n}]overlay=x=${x0}:y=${y0}[${out}]`);
        last = out; n++;
        continue;
      }
      let head;
      if (x.type === "color") head = `color=c=0x${x.color.slice(1)}:s=16x16:r=${fps},`;
      else { const src = from.get(x.id)[isTall ? "tall" : "wide"]; head = src.startsWith("[") ? src : `${src},`; }
      const [l, t, r, bt] = x.crop, chain = [];
      if (l || t || r || bt) chain.push(`crop=iw*${f4(1 - l - r)}:ih*${f4(1 - t - bt)}:iw*${f4(l)}:ih*${f4(t)}`);
      const bw = even(W * b.w), bh = even(H * b.h);
      // A see-through pixel has a colour too, often black, which would mix into the edge.
      const still = x.type === "image" && mayBeClear(x);
      if (still) chain.push("format=gbrap,premultiply=inplace=1");
      chain.push(x.type === "alert" ? `scale=w=if(lte(iw\\,1)\\,1\\,${bw}):h=if(lte(ih\\,1)\\,1\\,${bh}):eval=frame:flags=bilinear` : `scale=${bw}:${bh}:flags=bilinear:${TO_709}`);
      if (still) chain.push("unpremultiply=inplace=1");
      const vf = vfChain(x, `${tag}v${n}`);
      chain.push(...vf);
      if (x.flip) chain.push("hflip");
      if (x.vflip) chain.push("vflip");
      if (x.rot || x.opacity < 100 || x.type === "image" || x.type === "video" || x.type === "alert" || x.type === "web" || (x.vf && x.vf.key) || vf.length) chain.push("format=rgba");
      // The scaler ffmpeg puts in front of overlay keeps the first frame's size: the alert's own follows it.
      if (x.type === "alert") chain.push("scale=eval=frame", "format=yuva420p");
      if (x.rot) { const a = f4((x.rot * Math.PI) / 180); chain.push(`rotate=${a}:c=none:ow=rotw(${a}):oh=roth(${a})`); }
      if (x.opacity < 100 && x.type !== "alert") chain.push(`colorchannelmixer=aa=${f4(x.opacity / 100)}`);
      if (x === bottom) {
        parts.push(`${head}${chain.join(",")}${vf.length ? `,scale=${TO_709}` : ""},format=yuv420p[${out}]`);
        last = out; n++;
        continue;
      }
      parts.push(`${head}${chain.join(",")}[${tag}s${n}]`);
      const [ow, oh] = x.type === "alert" ? [bw, bh] : ["w", "h"];
      parts.push(`[${last}][${tag}s${n}]overlay=x=${f4(W * (b.x + b.w / 2))}-${ow}/2:y=${f4(H * (b.y + b.h / 2))}-${oh}/2:eof_action=${x.type === "image" ? "repeat" : "pass"}[${out}]`);
      last = out; n++;
    }
    return { parts, last };
  };
  const W = one(wide, w, h, "", false), Tl = T ? one(tall, T.w, T.h, "t", true) : null;
  const parts = [...pre, ...W.parts, ...(Tl ? Tl.parts : [])];
  return { inputs, parts, last: W.last, tlast: Tl ? Tl.last : "" };
}

const KINDS = ["monitor", "game", "window"];
const kindOf = (c) => (KINDS.includes(c.s.source) ? c.s.source : "monitor");
const exeKey = (exe) => String(exe || "").split(/[\\/]/).pop().trim().toLowerCase().replace(/\.exe$/, "");
/** Discord's programs as sound parts. Glint tells them all with `record_status`. */
let discord = ["discord.exe", "discordptb.exe", "discordcanary.exe"];
const isDiscord = (exe) => discord.includes(`${exeKey(exe)}.exe`);
function discordFrom(st) { if (st && Array.isArray(st.discord) && st.discord.length) discord = st.discord.map((x) => `${exeKey(x)}.exe`); }
let wins = null;
let winsBusy = false;
let audioDevs = null;
const MAX_INPUTS = 10;
const KEYFRAME_SECS = 2;
function askWindows(c, again) {
  if (winsBusy || (wins && !again) || typeof c.windows !== "function") return;
  winsBusy = true;
  c.windows().then((list) => { wins = list || []; }).catch(() => { wins = wins || []; }).finally(() => { winsBusy = false; c.render(); });
}
function askAudioDevs(c) {
  if (audioDevs) return;
  audioDevs = { outputs: [], inputs: [] };
  c.invoke("audio_devices").then((d) => { if (d) { audioDevs = d; c.render(); } }).catch(() => {});
}
function mixOf(c) {
  const g = c.glint.settings;
  const m = c.s.mix && typeof c.s.mix === "object" ? c.s.mix : (c.s.mix = {});
  const part = (key, on) => {
    const x = m[key] && typeof m[key] === "object" ? m[key] : (m[key] = { on });
    x.on = !!x.on; x.vol = clamp(num(x.vol, 100), 0, 150);
    fxOf(x); x.mon = !!x.mon; x.muted = !!x.muted;
    return x;
  };
  part("desktop", c.s.audio !== false && g.desktop_audio !== false).device = String(m.desktop.device || "");
  part("mic", c.s.audio !== false && !!g.mic).device = String(m.mic.device || "");
  part("game", true); part("discord", true);
  const item = (x, key) => { const o = { [key]: String((x && x[key]) || ""), on: !x || x.on !== false, vol: clamp(num(x && x.vol, 100), 0, 150), fx: x && x.fx, mon: !!(x && x.mon), muted: !!(x && x.muted) }; fxOf(o); return o; };
  if (!Array.isArray(m.apps)) m.apps = m.app && m.app.exe ? [{ exe: m.app.exe, on: !!m.app.on, vol: m.app.vol }] : [];
  delete m.app;
  m.apps = m.apps.slice(0, 8).map((x) => item(x, "exe"));
  m.inputs = (Array.isArray(m.inputs) ? m.inputs : []).slice(0, MAX_INPUTS).map((x) => ({ ...item(x, "device"), out: !!(x && x.out) }));
  m.mic.ptt = !!m.mic.ptt;
  const mo = m.monitor && typeof m.monitor === "object" ? m.monitor : (m.monitor = {});
  mo.device = String(mo.device || ""); mo.vol = clamp(num(mo.vol, 100), 0, 150);
  return m;
}
/* A volume is kept in percent, 100 is 0 dB. The fader's way is its cube root, a curve that OBS has too: fine steps where
   it is quiet. 200 is 0 dB, the end is 150 %. */
const FADER_TOP = 229;
const faderVol = (at) => Math.min(150, +(100 * (at / 200) ** 3).toPrecision(5));
const volDb = (vol) => (vol > 0 ? `${(Math.round(200 * Math.log10(vol / 100)) / 10).toFixed(1)} dB` : "-inf dB");
const faderHtml = (path, vol, off, cls = "") => `<input class="range${cls}" type="range" min="0" max="${FADER_TOP}" step="1" data-fader="${esc(path)}" value="${Math.round(200 * Math.cbrt(vol / 100))}" aria-valuetext="${volDb(vol)}"${off ? " disabled" : ""}>`;
const faderRow = (path, vol, off) => `${faderHtml(path, vol, off, " st-vol")}<span class="range-val" data-db>${volDb(vol)}</span>`;
let faderTimer = 0;
function faderMove(c, el, done) {
  const keys = el.dataset.fader.split("."), key = keys.pop(), x = keys.reduce((o, k) => o && o[k], c.s);
  if (!x) return;
  x[key] = faderVol(+el.value);
  const text = volDb(x[key]), label = el.closest(".st-strip, .ctl").querySelector("[data-db]");
  el.setAttribute("aria-valuetext", text);
  if (label) label.textContent = text;
  if (!done) { faderTimer = faderTimer || setTimeout(() => { faderTimer = 0; pushAudio(c); }, 50); return; }
  const doc = el.ownerDocument, same = () => [...doc.querySelectorAll(`[data-fader="${el.dataset.fader}"]`)], i = doc.activeElement === el ? same().indexOf(el) : -1;
  c.save(); c.render();
  if (i >= 0) same()[i]?.focus({ preventScroll: true });
}
for (const type of ["input", "change"]) document.addEventListener(type, (e) => { if (e.target.dataset && "fader" in e.target.dataset) faderMove(ctx, e.target, type === "change"); });
const FX_DEF = { mono: false, denoise: false, gain_db: 0, gate: false, gate_db: -45, comp: false, comp_db: -18, comp_ratio: 4, limit: false, limit_db: -1, delay_ms: 0 };
function fxOf(x) {
  const f = x.fx && typeof x.fx === "object" ? x.fx : (x.fx = {});
  for (const [k, v] of Object.entries(FX_DEF)) if (typeof f[k] !== typeof v) f[k] = v;
  f.gain_db = clamp(num(f.gain_db, 0), -30, 30);
  f.gate_db = clamp(Math.round(num(f.gate_db, -45)), -80, 0);
  f.comp_db = clamp(Math.round(num(f.comp_db, -18)), -60, 0);
  f.comp_ratio = clamp(num(f.comp_ratio, 4), 1, 20);
  f.limit_db = clamp(num(f.limit_db, -1), -30, 0);
  f.delay_ms = clamp(Math.round(num(f.delay_ms, 0)), -150, 2000);
  return f;
}
const fxCount = (x) => { const f = fxOf(x); return [f.mono, f.denoise, f.gain_db !== 0, f.gate, f.comp, f.limit, f.delay_ms !== 0].filter(Boolean).length; };
/** The monitor plays on an output that is recorded: videos and alerts come into the mix with it, and the rest is not played there (`monitor_mix` in live.rs). */
function monitorRecorded(c) {
  const m = mixOf(c), outs = (audioDevs && audioDevs.outputs) || [], usual = (outs.find((o) => o.default) || {}).name || "";
  const real = (d) => (outs.some((o) => o.name === d) ? d : usual), heard = (x) => x.on && !x.muted && x.vol > 0;
  return m.monitor.vol > 0 && [m.desktop, ...mixInputs(m).filter((x) => x.out)].some((x) => heard(x) && real(x.device) === real(m.monitor.device));
}
/** Once, for who listened to a capture card or a microphone this way until 2.7.7: it was in the recording twice, and is silent there now. */
function monitorTell(c) {
  const m = mixOf(c);
  if (c.s.mon_told || !(audioDevs && audioDevs.outputs.length) || document.visibilityState === "hidden" || ![m.mic, ...mixInputs(m)].some((x) => x.on && !x.muted && x.mon) || !monitorRecorded(c)) return;
  c.s.mon_told = true;
  c.save();
  c.flash(t("Monitoring plays only videos and alerts now, because Desktop audio records the same device. Pick another device in Settings, under Audio."), true);
}
let pttDown = false;
/** "Off" is no mute: with desktop audio off its programs are heard one by one. */
const isMuted = (x, key = "on") => !x[key] || !!x.muted;
function turnMute(x, key = "on") {
  if (isMuted(x, key)) { x[key] = true; x.muted = false; } else x.muted = true;
}
const separate = (c) => recOpts(c).tracks === "separate";
/** The programs that Glint's Audio settings give a track of their own beside Desktop, as in a clip. */
function ownParts(c) {
  const g = c.glint.settings, list = [], split = !!g.split_audio && !(typeof IS_LINUX !== "undefined" && IS_LINUX);
  // A recording keeps the tracks it began with.
  if (!mixOf(c).desktop.on || !(separate(c) || recording())) return list;
  const add = (title, all, db) => {
    const parts = all.filter((x) => !list.some((y) => y.parts.includes(x)));
    if (parts.length) list.push({ title, parts, gain: 10 ** (clamp(num(db, 0), -40, 12) / 20) });
  };
  if (g.game_audio || split) add("Game", ["game"], g.game_gain_db);
  if (g.discord_audio || split) add("Discord", discord, g.discord_gain_db);
  for (const a of Array.isArray(g.app_sources) ? g.app_sources : []) if (a.on && a.id && exeKey(a.exe)) add(String(a.name || "").trim() || exeKey(a.exe), [`${exeKey(a.exe)}.exe`], a.gain_db);
  const apps = list.findIndex((x) => x.parts[0] !== "game");
  const all = apps < 0 ? list : [...list.slice(0, apps), ...appTitles(list.slice(apps))];
  // Every other program. At the end Glint keeps this track or Desktop, never both.
  return split ? [...all, { title: "Other", parts: ["rest"], gain: mixOf(c).desktop.vol / 100 }] : all;
}
const TAKEN = ["Desktop", "Desktop audio", "All PC Audio", "PC Audio", "System", "System Audio", "Computer", "Game + Desktop", "Microphone", "Mic", "Mic audio", "Voice", "Input", "Game", "Game audio", "Other", "Mix", "All Audio", "Master", "Full Mix", "Audio", "Clip audio"];
/** As `app_titles` in tracks.rs: no program is called like one of Glint's own tracks, no two alike. */
function appTitles(apps) {
  const key = (x) => x.toLowerCase().replace(/[\s_-]/g, ""), used = new Set(TAKEN.map(key));
  return apps.map((a) => {
    const base = [...String(a.title).replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim()].slice(0, 40).join("") || "App";
    let title = base;
    for (let k = 2; used.has(key(title)); k++) title = `${base} (${k})`;
    used.add(key(title));
    return { ...a, title };
  });
}
const mixApps = (m) => m.apps.filter((a, i) => a.exe && !isDiscord(a.exe) && m.apps.findIndex((x) => exeKey(x.exe) === exeKey(a.exe)) === i);
/** Each device once: two rows with the same one would be heard twice. */
function mixInputs(m) {
  const same = (a, b) => a.device === b.device && a.out === b.out, on = m.inputs.filter((x) => x.device && x.on);
  return m.inputs.filter((x, i) => x.device && (on.some((y) => same(x, y)) ? on.find((y) => same(x, y)) === x : m.inputs.findIndex((y) => same(x, y)) === i));
}
function audioSpec(c) {
  const m = mixOf(c), one = (x, on = x.on) => ({ on, muted: x.muted, gain: x.vol / 100, fx: { ...fxOf(x) } });
  const split = !m.desktop.on, own = ownParts(c), apps = [];
  if (split && m.discord.on) for (const exe of discord) apps.push({ exe, ...one(m.discord) });
  if (split) for (const a of mixApps(m)) apps.push({ exe: a.exe, ...one(a) });
  for (const x of own) for (const exe of x.parts) if (exe !== "game" && exe !== "rest") apps.push({ exe, on: true, muted: m.desktop.muted, gain: x.gain, own: true });
  const ownGame = own.find((x) => x.parts[0] === "game");
  const ownRest = own.find((x) => x.parts[0] === "rest");
  const inputs = mixInputs(m).map((x) => ({ device: x.device, out: x.out, ...one(x) }));
  const media = shown(c).filter((x) => x.type === "video" && x.file).map((x) => ({ id: x.id, file: x.file, on: x.sound, muted: !!x.muted, gain: x.vol / 100, loop: x.loop }));
  for (const x of alertSounds) media.push({ id: x.id, file: x.file, on: true, gain: x.gain, loop: false });
  const mon = [];
  if (m.desktop.mon && m.desktop.on) mon.push("desktop");
  if (m.mic.mon) mon.push("mic");
  if (split && m.game.mon) mon.push("game");
  if (split && m.discord.mon) mon.push(...discord);
  if (split) for (const a of m.apps) if (a.mon && a.exe) mon.push(a.exe.toLowerCase());
  for (const x of m.inputs) if (x.mon && x.device) mon.push(`in:${x.device}`);
  for (const x of shown(c)) if (x.type === "video" && x.mon) mon.push(`media:${x.id}`);
  for (const x of alertSounds) mon.push(`media:${x.id}`);
  const monitor = { device: m.monitor.device, gain: m.monitor.vol / 100, parts: mon };
  return { desktop: { ...one(m.desktop), device: m.desktop.device }, mic: { ...one(m.mic), fx: { ...fxOf(m.mic), mono: m.mic.fx.mono || !!c.glint.settings.mic_mono }, closed: m.mic.ptt && !pttDown, device: m.mic.device }, ...(ownRest ? { rest: { on: true, muted: m.desktop.muted, gain: ownRest.gain, own: true } } : {}), game: ownGame ? { on: true, muted: m.desktop.muted, gain: ownGame.gain, own: true } : one(m.game, split && m.game.on), web: { on: split && shown(c).some((x) => x.type === "web"), gain: 1 }, apps, inputs, media, monitor };
}
function syncWindow(c) {
  const w = (wins || []).find((x) => x.hwnd === c.s.window_hwnd);
  if (w) { c.s.window_exe = w.exe; c.s.window_title = w.title; }
}
function liveKind(c) {
  const scr = sources(c, liveScene(c)).find((x) => x.type === "screen" && x.visible);
  return !scr ? "monitor" : scr.kind || kindOf(c);
}
function sourceSpec(c, raw, fps = streamFps(c)) {
  const { w, h } = sizeOf(c);
  return { kind: liveKind(c), monitor: monitorOf(c).index, hwnd: +c.s.window_hwnd || 0, exe: String(c.s.window_exe || ""), title: String(c.s.window_title || ""),
    fps, cursor: c.glint.settings.cursor !== false, width: w, height: h, encoder: encoderOf(c), raw };
}

const PIC = { wide: 256, tall: 257, rec: 258 };
const sendIn = (map = `1:i:${PIC.wide}`, channels = "2") => ["-hide_banner", "-loglevel", "error", "-stats", "-stats_period", "2", "-nostdin", "-copyts",
  "-f", "s16le", "-ar", "{audio_rate}", "-ac", channels, "-thread_queue_size", "1024", "-itsoffset", "{offset}", "-i", "pipe:0",
  "-fflags", "+discardcorrupt", "-probesize", "500000", "-analyzeduration", "500000", "-thread_queue_size", "1024", "-f", "mpegts", "-i", "{video}",
  "-map", map, ...(channels === "2" ? ["-map", "0:a"] : []), "-c:v", "copy"];
const recFolder = (c) => String(c.glint.settings.record_folder || "").trim() || "Recordings";

const REC_DEF = { video: "own", encoder: "auto", codec: "h264", rc: "cqp", cq: 20, kbps: 40000, height: 0, fps: 0, format: "mp4", audio_kbps: 192, tracks: "separate", auto: false };
const REC_FPS = [0, 30, 60, 120, 144];
const REC_CQ = [14, 16, 18, 20, 23, 26];
function recOpts(c) {
  const r = c.s.rec && typeof c.s.rec === "object" ? c.s.rec : (c.s.rec = {});
  for (const [k, v] of Object.entries(REC_DEF)) if (r[k] === undefined || r[k] === null) r[k] = v;
  if (!["own", "stream", "clips"].includes(r.video) || (r.video === "stream" && !ext)) r.video = "own";
  if (!["auto", "nvenc", "amf", "qsv", "x264"].includes(r.encoder)) r.encoder = "auto";
  if (r.codec === "av1") r.codec = "hevc";
  if (!["h264", "hevc"].includes(r.codec)) r.codec = "h264";
  if (!["cqp", "cbr"].includes(r.rc)) r.rc = "cqp";
  r.cq = clamp(Math.round(num(r.cq, 20)), 1, 51);
  r.kbps = clamp(Math.round(num(r.kbps, 40000)), 1000, 200000);
  r.height = Math.max(0, Math.round(num(r.height, 0)));
  r.fps = REC_FPS.includes(+r.fps) ? +r.fps : 0;
  if (!["mp4", "mkv"].includes(r.format)) r.format = "mp4";
  r.audio_kbps = clamp(Math.round(num(r.audio_kbps, 192)), 64, 320);
  if (!["separate", "mixed"].includes(r.tracks)) r.tracks = "separate";
  r.auto = !!r.auto;
  return r;
}
const ownPic = (c) => recOpts(c).video !== "stream";
const clipsMode = (c) => recOpts(c).video === "clips";
const recEncoder = (c) => { const r = recOpts(c); return r.encoder === "auto" ? encoderOf(c) : r.encoder; };
const streamFps = (c) => (c.air ? c.air.fps : [30, 60].includes(+c.s.fps) ? +c.s.fps : 60);
const recFps = (c) => recOpts(c).fps || streamFps(c);
function recSize(c) {
  const { w, h } = sizeOf(c), r = recOpts(c);
  if (!(r.height > 0 && r.height < h)) return { w, h };
  return { w: even((w * r.height) / h), h: even(r.height) };
}
let recPic = false;
/** As OBS: at a bitrate that is short, more of it goes to dark and even areas, and a pass at a quarter of the size finds out where. */
const NV_EVEN = (s) => [`-spatial-aq${s}`, "1", `-aq-strength${s}`, "8"];
const NV_BITS = (s) => [...NV_EVEN(s), `-multipass${s}`, "qres"];
/** Bits go where steps would show, in dark and smooth places. A level or two higher, an H.264 file is as large as without it and looks better. HEVC gains little and grows (tools/encoder-lab.js). */
const nvQuality = (s, cd, cq) => (cd === "h264" ? [`-cq${s}`, String(Math.min(51, cq + (cq > 22 ? 1 : 2))), ...NV_EVEN(s)] : [`-cq${s}`, String(cq)]);
function recEncArgs(c, i, enc = recEncoder(c)) {
  const r = recOpts(c), s = `:v:${i}`, cd = r.codec, cbr = r.rc === "cbr";
  const rate = (k) => [`-b${s}`, `${k}k`, `-maxrate${s}`, `${k}k`, `-bufsize${s}`, `${k * 2}k`];
  if (enc === "nvenc") return [`-c${s}`, `${cd}_nvenc`, `-preset${s}`, "p5", `-tune${s}`, "hq", ...(cd === "h264" ? [`-profile${s}`, "high"] : []), `-bf${s}`, "0", ...(cbr ? [`-rc${s}`, "cbr", ...NV_BITS(s), ...rate(r.kbps)] : [`-rc${s}`, "vbr", ...nvQuality(s, cd, r.cq), `-b${s}`, "0"]), `-forced-idr${s}`, "1"];
  if (enc === "amf") {
    const q = String(r.cq);
    return [`-c${s}`, `${cd}_amf`, `-usage${s}`, "transcoding", `-quality${s}`, "balanced", ...(cd === "h264" ? [`-profile${s}`, "high"] : []), `-bf${s}`, "0", ...(cbr ? [`-rc${s}`, "cbr", ...rate(r.kbps)] : [`-rc${s}`, "cqp", `-qp_i${s}`, q, `-qp_p${s}`, q])];
  }
  if (enc === "qsv") return [`-c${s}`, `${cd}_qsv`, `-preset${s}`, "medium", `-bf${s}`, "0", ...(cbr ? rate(r.kbps) : [`-global_quality${s}`, String(r.cq)])];
  const lib = cd === "hevc" ? "libx265" : "libx264";
  return [`-c${s}`, lib, `-preset${s}`, "veryfast", `-bf${s}`, "0", `-pix_fmt${s}`, "yuv420p", ...(cbr ? rate(r.kbps) : [`-crf${s}`, String(r.cq)])];
}
function recTracks(c) {
  if (!separate(c)) return [];
  const m = mixOf(c), split = !m.desktop.on, list = [];
  if (m.desktop.on) list.push({ title: "Desktop", parts: ["desktop"] });
  if (m.mic.on) list.push({ title: "Microphone", parts: ["mic"] });
  if (split && m.game.on) list.push({ title: "Game", parts: ["game"] });
  if (split) {
    const apps = m.discord.on ? [{ title: "Discord", parts: discord }] : [];
    for (const a of mixApps(m)) if (a.on) apps.push({ title: a.exe.replace(/\.exe$/i, ""), parts: [a.exe.toLowerCase()] });
    list.push(...appTitles(apps));
  }
  const own = ownParts(c).map(({ title, parts }) => ({ title, parts }));
  const at = list.length;
  for (const x of mixInputs(m)) if (x.on) list.push({ title: x.device, parts: [`in:${x.device}`] });
  for (const x of shown(c)) if (x.type === "video" && x.file && x.sound) list.push({ title: x.name || String(x.file).split(/[\\/]/).pop(), parts: [`media:${x.id}`] });
  // A mix of one source would be that source's track a second time.
  const mixed = list.length + (split && shown(c).some((x) => x.type === "web") ? 1 : 0);
  list.splice(at, 0, ...own);
  if (mixed > 1 || (mixed && !list.length) || own.some((x) => x.parts[0] === "rest")) list.unshift({ title: "Mix", parts: ["*"] });
  return list.slice(0, 16).map((x) => ({ ...x, title: tagSafe(x.title) }));
}
const tagSafe = (v) => String(v).replace(/[\r\n]/g, " ").slice(0, 60);
function recordArgs(c) {
  const r = recOpts(c), tracks = recTracks(c), map = `1:i:${ownPic(c) ? PIC.rec : PIC.wide}`;
  const a = [...sendIn(map, tracks.length ? "{audio_channels}" : "2")];
  if (tracks.length) {
    const n = tracks.length;
    const graph = (n > 1 ? `[0:a]asplit=${n}${tracks.map((_, i) => `[s${i}]`).join("")};` : "") + tracks.map((_, i) => `[${n > 1 ? `s${i}` : "0:a"}]pan=stereo|c0=c${i * 2}|c1=c${i * 2 + 1}[a${i}]`).join(";");
    a.push("-filter_complex", graph);
    tracks.forEach((_, i) => a.push("-map", `[a${i}]`));
    tracks.forEach((x, i) => a.push(`-metadata:s:a:${i}`, `title=${tagSafe(x.title)}`, `-metadata:s:a:${i}`, `handler_name=${tagSafe(x.title)}`));
  }
  a.push("-c:a", "aac", "-b:a", `${r.audio_kbps}k`, "-ar", "48000", "-output_ts_offset", "-{offset}", "-metadata", `creation_time=${new Date().toISOString()}`);
  if (ownPic(c) && r.codec === "hevc" && r.format === "mp4") a.push("-tag:v", "hvc1");
  if (r.format === "mkv") a.push("-f", "matroska", "-n", "{file}");
  else a.push("-f", "mp4", "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-n", "{file}");
  return a;
}
const recordSpec = (c) => ({ record: recordArgs(asBegun(c)), record_folder: recFolder(c), record_ext: recOpts(c).format, record_tracks: recTracks(c) });
const outArgs = (url, tall) => [...sendIn(`1:i:${tall ? PIC.tall : PIC.wide}`), "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-output_ts_offset", "-{offset}", "-f", "flv", url];
/** `light`: more pixels a second than a small graphics card encodes well beside a game. */
function streamEncArgs(enc, sfx, rates, light = false) {
  const o = (k) => `-${k}${sfx}`;
  if (enc === "nvenc") return [o("c:v").replace(":v:v", ":v"), "h264_nvenc", o("preset"), "p4", o("tune"), "hq", o("profile"), "high", o("bf"), "0", o("rc"), "cbr", ...NV_BITS(sfx), ...rates, o("forced-idr"), "1"];
  if (enc === "amf") return [o("c:v").replace(":v:v", ":v"), "h264_amf", o("usage"), "transcoding", o("quality"), light ? "speed" : "balanced", o("profile"), "high", o("bf"), "0", o("rc"), "cbr", ...rates];
  if (enc === "qsv") return [o("c:v").replace(":v:v", ":v"), "h264_qsv", o("preset"), "veryfast", o("bf"), "0", ...rates];
  // No extra keyframes at hard cuts: the platforms cut the stream into pieces at the keyframes.
  return [o("c:v").replace(":v:v", ":v"), "libx264", o("preset"), "veryfast", o("tune"), "zerolatency", o("x264-params"), "scenecut=0", o("pix_fmt"), "yuv420p", ...rates];
}
function firstPictureOnTime(fps) {
  const waited = "eq(N,0)*gt(NEXT_PTS,PTS)", shift = `max(0,NEXT_PTS-PTS-1/(${fps}*TB))`;
  return ["-bsf:v", `setts=pts='if(${waited},PTS+${shift},PTS)':dts='if(${waited},min(DTS+${shift},NEXT_DTS-1),DTS)'`];
}
/** A plain dark picture made by the processor alone, for as long as the real one fails while live. */
function standInOf(c, wide, T, R, fps, rfps, only) {
  const card = (w, h, f, out) => `color=c=0x16181d:s=${w}x${h}:r=${f},realtime,scale=${TO_709},format=yuv420p,${AS_709},settb=1/90000,${STAMP}[${out}]`;
  const list = [!only && [PIC.wide, wide.w, wide.h, fps, wide.kbps], T && [PIC.tall, T.w, T.h, fps, T.kbps], R && [PIC.rec, R.w, R.h, rfps, 8000]].filter(Boolean);
  const a = ["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin", "-filter_complex", list.map(([, w, h, f], i) => card(w, h, f, `c${i}`)).join(";")];
  list.forEach((_, i) => a.push("-map", `[c${i}]`));
  // A recording keeps its codec: its file has room for one only.
  list.forEach(([id, , , , k], i) => a.push(...(id === PIC.rec && recOpts(c).codec === "hevc"
    ? [`-c:v:${i}`, "libx265", `-preset:v:${i}`, "ultrafast", `-bf:v:${i}`, "0", `-pix_fmt:v:${i}`, "yuv420p", ...rateArgs(`:v:${i}`, k, id)]
    : streamEncArgs("x264", `:v:${i}`, rateArgs(`:v:${i}`, k, id)))));
  list.forEach(([id], i) => a.push("-streamid", `${i}:${id}`));
  return [...a, ...keyframes(fps), ...tsOut(fps)];
}
/**
 * When a picture was taken, on Windows' clock. A page or a video in the scene can hold pictures up: they then leave
 * together, and those with the same time would be dropped. So they keep the capture's own steps, and the clock is read
 * from the one that waited least in the last 0.2 to 0.4 s. A stamp is never ahead of the clock, so none goes back.
 * The first two only set it: the encoder opens between them. When the first was taken goes to the log, for the sound of
 * the scene's videos (`first_taken` in media.rs): its own stamp moves in `firstPictureOnTime`.
 */
const STAMP = `setpts='${[
  "st(1,(RTCTIME-{t0})/(TB*1000000)-PTS)", "if(eq(N,0),print((PTS+ld(1))*TB,16))", "st(5,floor((ld(1)+PTS)*TB*5))",
  "if(lte(N,1),st(0,ld(1));st(2,ld(5));st(3,ld(1));st(4,ld(1)))",
  "if(ld(5)-ld(2),st(2,ld(5));st(4,ld(3));st(3,ld(1)))",
  "st(3,min(ld(3),ld(1)))", "st(1,min(ld(3),ld(4)))",
  "st(0,if(lt(ld(1),ld(0)),ld(1),ld(0)+(ld(1)-ld(0))*0.2))", "PTS+ld(0)",
].join(";")}'`;
// A buffer of one second, not more: the upload has to carry what a burst takes from it.
const rateArgs = (sfx, k, id) => ["b", "maxrate", "bufsize"].flatMap((o) => [`-${o}${sfx}`, `{kbps@${id}:${k}}k`]);
const keyframes = (fps) => ["-g", String(fps * KEYFRAME_SECS), "-force_key_frames", `expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+${KEYFRAME_SECS}))`, "-fps_mode", "vfr"];
const tsOut = (fps) => [...firstPictureOnTime(fps), "-f", "mpegts", "-flush_packets", "1", "-muxdelay", "0", "-muxpreload", "0", "pipe:1"];
/** `next`: for a run of its own, not a change of the one that lasts now. `sure`: with everything through the memory, as
    the spare way for a PC whose graphics card refuses its own pictures. */
function specOf(from, sites = [], withRec = recPic, next = false, sure = false) {
  const c = next ? from : asBegun(from);
  const enc = encoderOf(c);
  const fps = streamFps(c);
  const kbps = streamKbps(c);
  const { w, h } = sizeOf(c);
  const T = sites.length && X("tall", sites) ? tallSize(c) : null;
  const R = withRec && ownPic(c) ? recSize(c) : null;
  const only = R && !sites.length;
  const rfps = R ? recFps(c) : fps, cap = only ? rfps : Math.max(fps, rfps);
  const slow = (want) => (want < cap ? `fps=${want},` : "");
  // A screen or window that is only recorded, with nothing on it, goes to the encoder as it is captured.
  const bare = only && !T && plain(c) && !sure;
  const scene = bare || (plain(c) && !T && !R) ? null : sceneGraph(c, cap, w, h, T);
  const stamp = `settb=1/90000,${STAMP}`;
  // Glint fills it in (feeder.rs) where the picture changes to another scene, and leaves it out of every other change.
  const fade = (rate) => (c.s.transition === "fade" ? `{fade:${Math.max(1, Math.round((rate * fadeMs(c)) / 1000))}:${liveScene(c).id.replace(/[^\w-]/g, "_")}}` : "");
  const fmt = (e) => `format=${e === "x264" ? "yuv420p" : "nv12"},${AS_709}`;
  const pixfmt = fmt(enc);
  let graph;
  if (!scene) graph = `{source},${stamp}[${bare ? "vr" : "v"}]`;
  else {
    const recPart = R ? `[${only ? scene.last : "rsrc"}]${slow(rfps)}${fade(rfps)}${R.w !== w || R.h !== h ? `scale=${R.w}:${R.h},` : ""}${fmt(recEncoder(c))},${stamp}[vr]` : "";
    const head = R && !only ? `[${scene.last}]split[wsrc][rsrc];` : "";
    const wide = only ? "" : `[${R ? "wsrc" : scene.last}]${slow(fps)}${fade(fps)}${pixfmt},${stamp}[v]`;
    graph = [scene.parts.join(";"), head + [wide, T ? `[${scene.tlast}]${slow(fps)}${fade(fps)}${pixfmt},${stamp}[vv]` : "", recPart].filter(Boolean).join(";")].join(";");
  }
  const tk = +X("tallKbps") || kbps;
  const feed = ["-hide_banner", "-loglevel", "error", "-nostats", "-nostdin"];
  if (scene) feed.push(...scene.inputs);
  feed.push("-filter_complex", graph);
  const ids = [];
  if (!only) { feed.push("-map", "[v]"); ids.push(PIC.wide); }
  if (T) { feed.push("-map", "[vv]"); ids.push(PIC.tall); }
  if (R) { feed.push("-map", "[vr]"); ids.push(PIC.rec); }
  // `on_cpu`: what Glint takes in place of these arguments where the graphics card's encoder does not work.
  const on_cpu = [];
  const encode = (e, args, pic) => { const from = args(e); feed.push(...from); if (e !== "x264") on_cpu.push({ encoder: e, from, to: args("x264"), ...pic }); };
  const light = w * h * fps > 1920 * 1080 * 60;
  if (!R) {
    const rates = T ? [...rateArgs(":v:0", kbps, PIC.wide), ...rateArgs(":v:1", tk, PIC.tall)] : rateArgs(":v", kbps, PIC.wide);
    encode(enc, (e) => streamEncArgs(e, "", rates, light || !!T), { width: w, height: h, fps });
  } else {
    if (!only) encode(enc, (e) => streamEncArgs(e, ":v:0", rateArgs(":v:0", kbps, PIC.wide), light || !!T), { width: w, height: h, fps });
    if (T) encode(enc, (e) => streamEncArgs(e, ":v:1", rateArgs(":v:1", tk, PIC.tall), true), { width: T.w, height: T.h, fps });
    encode(recEncoder(c), (e) => recEncArgs(c, ids.length - 1, e), { width: R.w, height: R.h, fps: rfps });
  }
  // As in recorder.rs: NVENC turns the capture's own frames into BT.601 and says so, but no more than that.
  if (!scene && (bare ? recEncoder(c) : enc) === "nvenc") feed.push("-color_primaries", "bt709", "-color_trc", "bt709");
  ids.forEach((id, i) => feed.push("-streamid", `${i}:${id}`));
  feed.push(...keyframes(fps));
  if (R && rfps !== fps) feed.push(`-g:v:${ids.length - 1}`, String(rfps * 2));
  feed.push(...tsOut(cap));
  const stand_in = sites.length ? standInOf(c, { w, h, kbps }, T && { ...T, kbps: tk }, R, fps, rfps, only) : [];
  const texts = X("texts") || {};
  textSent = JSON.stringify(texts);
  const box = alertBox(c), images = box ? { [ALERT_FILE]: alertNow ? alertPng(c, box) : ALERT_IDLE } : {};
  alertClear = !alertNow;
  const source = { ...sourceSpec(c, !!scene, cap), ...(bare ? { width: R.w, height: R.h, encoder: recEncoder(c) } : {}) };
  const spare = bare ? specOf(from, sites, withRec, next, true) : null;
  return { feed, on_cpu, stand_in, spare_feed: spare ? spare.feed : [], spare_source: spare ? spare.source : {}, ...(X("line") || {}), source, audio: audioSpec(c), idle: !sites.length, outs: sites.length ? X("outs", sites, { wide: { w, h, kbps }, tall: T && { ...T, kbps: tk }, next }) || [] : [], texts, images, record: [], record_folder: recFolder(c) };
}
let textSent = "";
function pushTexts(c, texts) {
  if (!run.running || typeof c.proc.update !== "function") return;
  const key = JSON.stringify(texts);
  if (key === textSent) return;
  textSent = key;
  c.proc.update(PROC, { texts }).catch(() => {});
}
const ALERT_FPS = 24;
let alertNow = null;
let alertLoop = 0, alertBusy = false, alertClear = true, alertSent = { cur: null, drawn: "" };
const alertSounds = [];
let alertCv = null;
const ALERT_IDLE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
const alertBox = (c) => shown(c).find((x) => x.type === "alert") || null;
function alertPx(c, x) { const { w, h } = sizeOf(c); return { w: even(w * x.w), h: even(h * x.h), unit: Math.min(w, h) }; }
async function alertPic(c, file) {
  if (!file) return null;
  const src = c.fileSrc(file);
  if (/\.gif$/i.test(file) && typeof ImageDecoder === "function") {
    try {
      const dec = new ImageDecoder({ data: await (await fetch(src)).arrayBuffer(), type: "image/gif" });
      await dec.tracks.ready;
      const n = Math.min((dec.tracks.selectedTrack && dec.tracks.selectedTrack.frameCount) || 1, 300), frames = [];
      for (let i = 0; i < n; i++) { const r = await dec.decode({ frameIndex: i }); frames.push({ img: r.image, ms: Math.max(20, (r.image.duration || 100000) / 1000) }); }
      if (frames.length) return { frames, total: frames.reduce((a, f) => a + f.ms, 0) };
    } catch { }
  }
  const img = await new Promise((done) => { const im = new Image(); im.onload = () => done(im); im.onerror = () => done(null); im.src = src; });
  return img ? { frames: [{ img, ms: 1 }], total: 0 } : null;
}
function alertFrameAt(pic, ms) {
  if (pic.frames.length < 2 || !pic.total) return pic.frames[0];
  let t = ms % pic.total;
  for (const f of pic.frames) { if (t < f.ms) return f; t -= f.ms; }
  return pic.frames[0];
}
function alertLines(g, text, w) {
  const out = [];
  let line = "";
  for (const word of String(text || "").split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > w) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}
const backOut = (k) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2;
function alertDraw(g, W, H, x, obj, el, pic, unit) {
  g.clearRect(0, 0, W, H);
  if (!obj) return "";
  const fadeIn = obj.fade_in ?? 0.5, fadeOut = obj.fade_out ?? 0.5;
  const k = obj.anim === "none" ? 1 : Math.max(0, Math.min(1, fadeIn > 0 ? el / fadeIn : 1, fadeOut > 0 ? (obj.secs - el) / fadeOut : 1));
  const e = 1 - (1 - k) ** 3;
  const f = FONTS[x.font] || FONTS.segoeb, px = Math.max(8, unit * x.size), lh = px * LINE;
  g.save();
  g.globalAlpha = (x.opacity / 100) * (obj.anim === "pop" ? Math.min(1, k * 2) : e);
  if (obj.anim === "slide") g.translate(0, -(1 - e) * H * 0.6);
  if (obj.anim === "pop") { const sc = 0.6 + 0.4 * (k < 1 ? backOut(k) : 1); g.translate(W / 2, H / 2); g.scale(sc, sc); g.translate(-W / 2, -H / 2); }
  g.font = `${f.weight || 400} ${px}px ${f.css}`;
  const lines = alertLines(g, obj.text, W * 0.92).slice(0, 3), pad = x.bg ? px * 0.45 : 0;
  const textH = lines.length ? lines.length * lh + pad * 2 : 0, gap = lines.length ? px * 0.3 : 0;
  let dw = 0, dh = 0, fr = null;
  if (pic && pic.frames.length) {
    fr = alertFrameAt(pic, el * 1000);
    const iw = fr.img.displayWidth || fr.img.naturalWidth || fr.img.width, ih = fr.img.displayHeight || fr.img.naturalHeight || fr.img.height, room = H - textH - gap;
    if (iw && ih && room > 8) { const sc = Math.min(W / iw, room / ih); dw = iw * sc; dh = ih * sc; }
  }
  let y = (H - (dh + (dh ? gap : 0) + textH)) / 2;
  if (dh) { g.drawImage(fr.img, (W - dw) / 2, y, dw, dh); y += dh + gap; }
  if (lines.length) {
    const tw = Math.max(...lines.map((l) => g.measureText(l).width));
    if (x.bg) { g.fillStyle = "rgba(0,0,0,.6)"; g.beginPath(); (g.roundRect ? g.roundRect((W - tw) / 2 - pad, y, tw + pad * 2, textH, pad * 0.6) : g.rect((W - tw) / 2 - pad, y, tw + pad * 2, textH)); g.fill(); }
    if (x.shadow) { g.shadowColor = "rgba(0,0,0,.6)"; g.shadowOffsetX = g.shadowOffsetY = Math.max(1, px / 24); }
    g.fillStyle = x.color; g.textAlign = "center"; g.textBaseline = "middle";
    lines.forEach((l, i) => g.fillText(l, W / 2, y + pad + lh * (i + 0.5)));
  }
  g.restore();
  return `${k}|${fr ? pic.frames.indexOf(fr) : -1}`;
}
function alertFrame(c, x) {
  const { w, h, unit } = alertPx(c, x);
  alertCv ||= document.createElement("canvas");
  if (alertCv.width !== w || alertCv.height !== h) { alertCv.width = w; alertCv.height = h; }
  const cur = alertNow;
  const drawn = alertDraw(alertCv.getContext("2d"), w, h, x, cur && cur.obj, cur ? (performance.now() - cur.t0) / 1000 : 0, cur && cur.pic, unit);
  return [w, h, x.font, x.color, x.size, x.bg, x.shadow, x.opacity, drawn].join("|");
}
const alertPng = (c, x) => (alertFrame(c, x), alertCv.toDataURL("image/png"));
function alertTick(c) {
  const x = alertBox(c) || sources(c, liveScene(c)).find((v) => v.type === "alert");
  if (!x) return;
  const drawn = alertFrame(c, x);
  for (const cv of qsAll("canvas.st-alertcv")) {
    if (cv.width !== alertCv.width || cv.height !== alertCv.height) { cv.width = alertCv.width; cv.height = alertCv.height; }
    const g = cv.getContext("2d"); g.clearRect(0, 0, cv.width, cv.height); g.drawImage(alertCv, 0, 0);
    const ph = cv.parentNode && cv.parentNode.querySelector(".st-alert-ph");
    if (ph) ph.hidden = !!alertNow;
  }
  if (!run.running || typeof c.proc.update !== "function" || !alertBox(c)) return;
  if (alertNow && (alertBusy || (alertSent.cur === alertNow && alertSent.drawn === drawn))) return;
  if (!alertNow && alertClear) return;
  alertBusy = true; alertClear = !alertNow;
  const sent = { cur: alertNow, drawn };
  c.proc.update(PROC, { images: { [ALERT_FILE]: alertNow ? alertCv.toDataURL("image/png") : ALERT_IDLE } }).then(() => { alertSent = sent; }).catch(() => {}).finally(() => { alertBusy = false; });
}
function alertShow(c, obj) {
  clearInterval(alertLoop); alertLoop = 0;
  const my = obj ? { obj, t0: performance.now(), pic: null } : null;
  alertNow = my;
  if (my) {
    alertPic(c, obj.image).then((p) => { if (alertNow === my) my.pic = p; }).catch(() => {});
    if (obj.sound) alertSound(c, obj);
    alertLoop = setInterval(() => alertTick(c), 1000 / ALERT_FPS);
  }
  alertTick(c);
}
function alertSound(c, obj) {
  const el = new Audio(c.fileSrc(obj.sound));
  el.volume = clamp(obj.vol / 100, 0, 1);
  if (!run.running || typeof c.proc.update !== "function") { el.play().catch(() => {}); return; }
  const shot = { id: rid("alertsnd"), file: obj.sound, gain: obj.vol / 100 };
  alertSounds.push(shot);
  pushAudio(c);
  const end = (secs) => setTimeout(() => { const i = alertSounds.indexOf(shot); if (i >= 0) alertSounds.splice(i, 1); pushAudio(c); }, (Math.min(Number.isFinite(secs) ? secs : 15, 120) + 1) * 1000);
  el.addEventListener("loadedmetadata", () => end(el.duration), { once: true });
  el.addEventListener("error", () => end(15), { once: true });
}
const airSites = () => (status.running ? X("onAir") : []);
function pushLive(c) {
  if (!run.running || typeof c.proc.update !== "function") return;
  if (webNeedsSync(c)) { webSync(c).then(() => pushLive(c)); return; }
  const sites = airSites();
  // Without an answer nothing is known: only the player's own switches end a stream.
  if (!sites) return;
  if (status.running && !sites.length) { stopStream(c); return; }
  const spec = specOf(c, sites);
  const change = { audio: spec.audio, source: spec.source, feed: spec.feed, on_cpu: spec.on_cpu, spare_feed: spec.spare_feed, spare_source: spec.spare_source };
  if (status.running) {
    Object.assign(change, { stand_in: spec.stand_in, ...(X("line") || {}), outs: spec.outs, idle: false });
    X("added", sites);
  }
  tell(c, change).catch(() => {});
}
function stopStream(c) {
  if (!run.running) return;
  const started = status.started, was = status.running;
  const asked = recording() ? c.proc.update(PROC, { outs: [], idle: true }) : c.proc.stop(PROC);
  asked.then((st) => { if (was) X("ended", started); take(st); if (!recording()) status = { ...status, running: false, error: "" }; c.render(); }).catch(c.fail);
}

// Nobody sees a question while Glint is in the tray or behind a game.
const inSight = () => document.visibilityState !== "hidden" && dockDocs().some((d) => d.hasFocus());
/** Whether clipping pauses while the run that starts now goes on. Glint itself (clippause.rs) pauses it, and resumes it when the run ends. */
async function askPauseClips(c, what) {
  if (c.s.pause_clips === "pause") return true;
  if (c.s.pause_clips === "keep" || !(c.glint.status || {}).recording || lrecOn() || !inSight()) return false;
  const a = await c.confirm({ title: t("Pause clipping?"), text: what === "stream" ? t("Pausing it frees your PC for the stream. It resumes when the stream ends.") : t("Pausing it frees your PC for the recording. It resumes when the recording ends."), ok: t("Pause clipping"), cancel: t("Keep clipping") });
  return a === "yes";
}
function take(st) {
  run = st && typeof st === "object" ? st : { running: false, started: 0, error: "", log: [] };
  if (!run.running) webCloseAll(ctx);
  const idle = !!(run.running && run.live && run.live.idle);
  if (idle) { idleRun = run.started; if (liveSince.run === run.started) liveSince = { run: 0, at: 0 }; }
  let started = run.started;
  if (run.running && !idle && idleRun === run.started) {
    if (liveSince.run !== run.started) liveSince = { run: run.started, at: Date.now() };
    started = liveSince.at;
  }
  status = idle ? { ...run, running: false, error: "", started: 0, log: [] } : { ...run, started };
  const rec = (run.live && run.live.record) || {};
  if (rec.state !== recWas) {
    if (["starting", "on"].includes(recWas) && rec.state === "done" && rec.file) ctx.flash(t("Recording saved in {folder}", { folder: recFolder(ctx) }));
    if (rec.state === "failed") window.recFailed(rec);
    // A page that opens while Glint records: the feeds it sends have to keep the recording's picture.
    if (!recWas && run.running && ["starting", "on"].includes(rec.state)) recPic = ownPic(ctx);
    recWas = rec.state || "";
  }
  // The recording's end, not a stream's.
  if (!run.running && run.live && run.live.idle && rec.state === "failed") status.error = "";
  const forNobody = recPic && status.running && rec.state === "failed";
  if (!run.running || ["done", "failed"].includes(rec.state)) recPic = false;
  if (forNobody) pushLive(ctx);
  tellUnsplit(rec);
  holdWindow(ctx);
  barTell();
  return status;
}
const toldUnsplit = new Set();
function tellUnsplit(rec) {
  if (!["starting", "on"].includes(rec.state) || !rec.file) return;
  for (const name of run.live.unsplit || []) {
    const key = `${rec.file}|${name}`;
    if (toldUnsplit.has(key)) continue;
    toldUnsplit.add(key);
    ctx.flash(name === "Game" ? t("Game audio couldn't be separated") : t("{name} audio couldn't be separated", { name }), true);
  }
}
let lrec = { state: "" };
const lrecOn = () => ["starting", "on", "stopping"].includes(lrec.state);
const recOf = () => (lrecOn() ? { state: lrec.state === "starting" ? "starting" : "on", started: (lrec.at || Date.now()) - (lrec.secs || 0) * 1000, markers: lrec.markers || 0, clips: true } : (run.running && run.live && run.live.record) || { state: "" });
const recording = () => ["starting", "on"].includes(recOf().state);
const recTime = () => clock(Math.max(0, Math.floor((Date.now() - (recOf().started || Date.now())) / 1000)));
async function freeCams() {
  const held = Object.keys(cams);
  held.forEach(closeCam);
  if (held.length) await new Promise((r) => setTimeout(r, 400));
}
async function recStart(c) {
  if (recording()) return;
  if (clipsMode(c)) {
    if (!(c.glint.status && c.glint.status.recording)) return c.flash(t("Resume clipping to record"), true);
    try { lrecTake(await c.invoke("record_toggle")); } catch (e) { c.fail(e); }
    return;
  }
  const pause_clips = !run.running && (await askPauseClips(c, "record"));
  try {
    if (run.running) {
      await webSync(c);
      const change = { ...recordSpec(c), audio: audioSpec(c) };
      if (ownPic(c)) { recPic = true; const spec = specOf(c, airSites() || [], true); change.feed = spec.feed; change.on_cpu = spec.on_cpu; change.stand_in = spec.stand_in; change.source = spec.source; change.spare_feed = spec.spare_feed; change.spare_source = spec.spare_source; }
      take(await tell(c, change));
    } else {
      if (liveKind(c) === "window" && !+c.s.window_hwnd && !c.s.window_exe) {
        // Its key played the start sound.
        if (!inSight()) c.invoke("record_refused").catch(() => {});
        return c.flash(t("Pick the window to show first, under Video"), true);
      }
      const encoder = autoEncoder(c) && testEncoder(c);
      await freeCams();
      await webSync(c);
      await encoder;
      recPic = ownPic(c);
      const shape = shapeNow(c);
      take(await c.proc.live(PROC, { ...specOf(c, [], recPic), ...recordSpec(c), pause_clips }));
      keepShape(c, shape);
    }
    recWas = recOf().state || "starting";
    watch(c);
    c.render();
    monitorTell(c);
  } catch (e) { c.fail(e); }
}
function recMark(c) {
  if (!recording()) return c.flash(t("Nothing is being recorded"), true);
  if (lrecOn()) { c.invoke("record_marker").then((n) => { lrec.markers = n; c.flash(t("Marker {n} added", { n })); c.render(); barTell(); }).catch(c.fail); return; }
  c.proc.update(PROC, { marker: true }).then((st) => { take(st); c.flash(t("Marker {n} added", { n: recOf().markers || 1 })); c.render(); }).catch(c.fail);
}
let told = Promise.resolve();
/** Changes of the sound go one after the other: side by side the press of push to talk could arrive after its release. */
const tell = (c, change) => (told = told.catch(() => {}).then(() => c.proc.update(PROC, change)));
/** `at`: when the key was pressed. The mixer is behind by a moment, and changes the sound of that time. */
function pushAudio(c, at) {
  if (run.running && typeof c.proc.update === "function") tell(c, { audio: audioSpec(c), at }).catch(() => {});
}
function muteKey(c, key, label, at) {
  const x = mixOf(c)[key];
  turnMute(x);
  pushAudio(c, at);
  c.save(); c.render();
  c.flash(isMuted(x) ? t("{name} muted", { name: label }) : t("{name} on", { name: label }));
}
function recStop(c) {
  if (lrecOn()) { c.invoke("record_toggle").then(lrecTake).catch(c.fail); return; }
  if (!run.running) return;
  const change = { record: [] };
  // The recording's own picture goes with it: else it is encoded for nobody until the stream ends.
  if (status.running && ownPic(c)) {
    recPic = false;
    const sites = airSites();
    if (sites && sites.length) { const spec = specOf(c, sites); change.feed = spec.feed; change.on_cpu = spec.on_cpu; change.stand_in = spec.stand_in; change.source = spec.source; change.spare_feed = spec.spare_feed; change.spare_source = spec.spare_source; }
  }
  (status.running ? c.proc.update(PROC, change) : c.proc.stop(PROC)).then((st) => { take(st); c.render(); }).catch(c.fail);
}

const uptime = () => {
  const s = Math.max(0, Math.floor((Date.now() - (status.started || Date.now())) / 1000));
  const p = (n) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
};

async function refresh(c) {
  const was = status.running, wasRec = recording();
  try { take(await c.proc.status(PROC)); } catch (e) { return; }
  X("refreshed", was);
  if (was !== status.running || wasRec !== recording()) c.render(); else c.chrome();
}
function watch(c) {
  clearInterval(poll);
  poll = setInterval(() => { if (!run.running) return clearInterval(poll); refresh(c); X("tick"); }, 2000);
  if (status.running) X("live");
}
const shape = (c) => `${sizeOf(c).h}p @ ${[30, 60].includes(+c.s.fps) ? +c.s.fps : 60}fps`;

function recBtnHtml(c) {
  if (recording()) {
    const n = recOf().markers || 0;
    return `<button class="btn st-stop st-rec-btn" data-pact="rec-stop" title="${esc(t("Stop recording"))}">${ICON.rec}<span>${t("Stop recording")}</span></button>`
      + `<button class="btn st-mark-btn" data-pact="rec-mark" title="${esc(t("Add a chapter marker to the recording"))}">${ICON.flag}<span>${n ? t("Marker ({n})", { n }) : t("Marker")}</span></button>`;
  }
  return `<button class="btn st-rec-btn" data-pact="rec-start" title="${esc(t("Saved in your library under {folder}", { folder: recFolder(c) }))}">${ICON.rec}<span>${t("Record")}</span></button>`;
}
const clock = (s) => { const p = (n) => String(n).padStart(2, "0"); return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };

let lastSource = "";
const chosen = (c) => !!c.s.source_picked || kindOf(c) !== "monitor";
function pickSync(c) {
  if (lastSource && lastSource !== c.s.source) c.s.source_picked = true;
  lastSource = c.s.source;
}
function videoRows(c, part = "", mode = obsMode) {
  const g = c.glint, mon = monitorOf(c);
  const cap = (g.monitors || []).find((m) => m.index === g.settings.monitor) || mon;
  const heights = [720, 900, 1080, 1440].filter((h) => h < mon.height);
  if (!heights.includes(c.s.height)) c.s.height = 0;
  const { w, h } = sizeOf(c);
  const encName = { nvenc: "NVIDIA NVENC", amf: "AMD AMF", qsv: "Intel Quick Sync", x264: "x264 (CPU)" };
  const kind = kindOf(c);
  if (kind === "window") askWindows(c);
  const picked = (wins || []).find((x) => x.hwnd === c.s.window_hwnd);
  const winOpts = [[0, wins ? t("Pick a window") : t("Looking for windows…")], ...(!picked && c.s.window_title ? [[c.s.window_hwnd, `${c.s.window_title} (${t("not open")})`]] : []), ...(wins || []).map((x) => [x.hwnd, `${x.title.slice(0, 60)} · ${x.exe}`])];
  const game = (g.status && g.status.game) || "";
  const base = () => c.row(t("Capture"), kind === "game" ? (game ? t("Only {game}. While it is minimized or closed, the picture is black", { game }) : t("Only the game Glint sees. While none is on screen, the picture is black"))
      : kind === "window" ? t("Only one window, whatever is in front of it. Needs Windows 11") : "",
      c.select("source", [["monitor", t("Display")], ["game", t("Game")], ["window", t("Window")]]))
    + (kind === "window" ? c.row(t("Window"), t("Shows black when minimized"), `${c.select("window_hwnd", winOpts, true)}<button class="btn sm" data-pact="wins">${t("Refresh")}</button>`) : "")
    + (kind === "monitor" ? c.row(t("Monitor"), "", c.select("monitor", [[-1, t("Capture monitor ({name})", { name: cap.name })], ...(g.monitors || []).map((m) => [m.index, `${m.name} · ${m.width}×${m.height}`])], true)) : "")
    + c.row(t("Resolution"), "", c.select("height", [...heights.map((x) => [x, `${x}p`]), [0, t("Native")]], true))
    + frameRateRow(c, mode);
  const out = () => pauseClipsRow(c) + c.row(t("Bitrate"), t("Twitch takes up to about 6000 kbps. Stay under your upload speed"), `${c.number("bitrate", 500, 51000, 100)}<span class="st-unit">kbps</span>`)
    + c.row(t("Encoder"), "", c.select("encoder", [["auto", t("Auto")], ["nvenc", encName.nvenc], ["amf", encName.amf], ["qsv", encName.qsv], ["x264", t("x264 (CPU, heavy)")]]));
  return part === "base" ? base() : part === "out" ? out() : base() + out();
}
const pauseClipsRow = (c) => c.row(t("Clipping while recording or streaming"), "",
  c.select("pause_clips", [["ask", t("Ask me")], ["pause", t("Pause it")], ["keep", t("Keep it running")]]));
function frameRateRow(c, mode) {
  const streamRow = () => c.row(t("Frame rate"), "", c.select("fps", [[30, "30 fps"], [60, "60 fps"]], true));
  if (mode === "stream") return streamRow();
  const r = recOpts(c);
  if (r.video === "clips") return "";
  if (r.video === "stream") return streamRow();
  r.fps = recFps(c);
  return c.row(t("Frame rate"), r.fps > 60 && ext ? t("The stream stays at {fps} fps. The screen is captured at {rate} fps", { fps: streamFps(c), rate: r.fps }) : "",
    c.select("rec.fps", REC_FPS.filter(Boolean).map((f) => [f, `${f} fps`]), true));
}
function recSame(r, on) {
  if (on === (r.video === "clips")) return r;
  const { before, ...rest } = r;
  return on ? { ...rest, video: "clips", before: r.video } : { ...rest, video: before === "stream" ? "stream" : "own" };
}
const recSameRow = (c) => c.row(t("Same settings as clips"), t("Clipping has to be on. Cameras and text are left out"),
  `<label class="switch"><input type="checkbox" data-pact="rec-same"${clipsMode(c) ? " checked" : ""}><i></i></label>`);
const recFromRow = (c) => (ext && !clipsMode(c) ? c.row(t("Picture"), recOpts(c).video === "stream" ? t("The stream's quality, no extra load") : t("While live this is a second encode"),
  c.select("rec.video", [["own", t("Own settings")], ["stream", t("Same as the stream")]])) : "");
function recQualityRows(c) {
  const r = recOpts(c);
  if (r.video !== "own") return "";
  const encName = { nvenc: "NVIDIA NVENC", amf: "AMD AMF", qsv: "Intel Quick Sync", x264: t("CPU") };
  const { w, h } = sizeOf(c);
  const heights = [720, 1080, 1440].filter((x) => x < h);
  if (r.height && !heights.includes(r.height)) r.height = 0;
  return (r.height || ext ? c.row(t("Recording resolution"), "", c.select("rec.height", [[0, `${t("Same as canvas")} (${w}×${h})`], ...heights.map((x) => [x, `${x}p`])], true)) : "")
    + c.row(t("Rate control"), "", c.select("rec.rc", [["cqp", t("Constant quality (CQP)")], ["cbr", t("Constant bitrate (CBR)")]]))
    + (r.rc === "cqp"
      ? c.row(t("Quality level"), t("Lower is better and larger. 20 is a good start"), c.select("rec.cq", [...new Set([...REC_CQ, r.cq])].sort((a, b) => a - b).map((q) => [q, String(q)]), true))
      : c.row(t("Bitrate"), "", `${c.number("rec.kbps", 1000, 200000, 500)}<span class="st-unit">kbps</span>`))
    + c.row(t("Encoder"), r.encoder === "auto" ? t("Auto uses your graphics card: {name}", { name: encName[encoderOf(c)] }) : "", c.select("rec.encoder", [["auto", t("Auto")], ["nvenc", encName.nvenc], ["amf", encName.amf], ["qsv", encName.qsv], ["x264", encName.x264]]))
    + c.row(t("Codec"), r.codec === "hevc" ? t("Smaller files at the same quality. Some older players cannot play it") : "",
      c.select("rec.codec", [["h264", "H.264"], ["hevc", "HEVC (H.265)"]]));
}
function recSoundRows(c) {
  const r = recOpts(c);
  return c.row(t("Audio tracks"), r.tracks === "separate" ? t("Mix first, then each source on its own track") : t("Everything mixed into one track"),
    c.select("rec.tracks", [["separate", t("Separate tracks")], ["mixed", t("One mixed track")]]))
    + (r.video === "clips" ? "" : c.row(t("Audio bitrate"), "", c.select("rec.audio_kbps", [128, 160, 192, 256, 320].map((k) => [k, `${k} kbps`]), true)));
}
const recFormatRow = (c) => c.row(t("Recording format"), t("Stays playable if the PC stops in the middle"), c.select("rec.format", [["mp4", "MP4"], ["mkv", "MKV"]]));
const recRows = (c) => recSameRow(c) + recFromRow(c) + recQualityRows(c) + recSoundRows(c) + recFormatRow(c)
  + (clipsMode(c) ? "" : (ext ? c.row(t("Start recording when going live"), "", c.toggle("rec.auto")) : "") + pauseClipsRow(c));
const clipsRow = (c) => c.row(t("From the clip settings"), esc(capSummary()), `<button class="btn sm" data-act="cap-side" data-side="recording">${t("Open Clips")}</button>`);
const capVideoRows = (c) => recSameRow(c) + (clipsMode(c) ? clipsRow(c) : recFromRow(c) + videoRows(c, "base", "record") + recQualityRows(c) + pauseClipsRow(c));
const capFileRows = (c) => recFormatRow(c)
  + c.row(t("Recordings folder"), "", `<input class="field" type="text" data-set="record_folder" value="${esc(c.glint.settings.record_folder || "Recordings")}" spellcheck="false" style="width:200px">`);
function cameraRows(c) {
  if (typeof c.confirm !== "function") return "";
  if (!["ask", "allow", "deny"].includes(c.s.camera_access)) c.s.camera_access = "ask";
  return c.row(t("Camera in the preview"), t("A camera in your scene is recorded either way"),
    c.select("camera_access", [["ask", t("Ask me")], ["allow", t("Allowed")], ["deny", t("Not allowed")]]));
}
/** What the page says of a program while Desktop is on. */
function deskNote(c) {
  const own = ownParts(c).flatMap((x) => x.parts);
  return (exe) => (own.includes(exe === "game" ? exe : `${exeKey(exe)}.exe`) ? t("Part of desktop audio, and on its own track") : t("Part of desktop audio"));
}
function audioRows(c) {
  askAudioDevs(c);
  const m = mixOf(c), g = c.glint, split = !m.desktop.on;
  if (split) askWindows(c);
  const at = (key) => key.split(".").reduce((o, k) => o[k], m);
  const said = (x, hint = "") => (x.on && x.muted ? t("Muted") : hint);
  const vol = (key, off) => faderRow(`mix.${key}.vol`, at(key).vol, off);
  const fxb = (key, off) => { const n = fxCount(at(key)); return `<button class="st-ib st-fxb${n ? " on" : ""}${fxOpen === key ? " open" : ""}" data-pact="fx-open" data-k="${esc(key)}" title="${esc(t("Filters"))}${n ? ` (${n})` : ""}"${off ? " disabled" : ""}>${ICON.fx}${n ? `<em>${n}</em>` : ""}</button>`; };
  const sw = (key, off) => `${fxb(key, off)}<label class="switch"><input type="checkbox" data-set="${c.key(`mix.${key}.on`)}" ${at(key).on ? "checked" : ""}${off ? " disabled" : ""}><i></i></label>`;
  const pane = (key) => (fxOpen === key && !studio && (!obsPage || rpPane === "settings") ? fxPanelHtml(c, key) : "");
  const dev = (key, list) => { const cur = m[key].device, names = list.map((d) => d.name); return c.select(`mix.${key}.device`, [["", t("Windows default")], ...(cur && !names.includes(cur) ? [[cur, `${cur} (${t("not connected")})`]] : []), ...names.map((n) => [n, n])]); };
  const part = (title, hint, key, extra = "") => `<div class="st-part${split ? "" : " off"}">${c.row(title, hint, `${extra}${vol(key, !split || !m[key].on)}${sw(key, !split)}`)}</div>${pane(key)}`;
  const game = (g.status && g.status.game) || "";
  const exes = [...new Set([...(wins || []).map((x) => x.exe), ...m.apps.map((x) => x.exe).filter(Boolean)])].filter((x) => !isDiscord(x)).sort((a, b) => a.localeCompare(b));
  const del = (pact, i) => `<button class="st-ib" data-pact="${pact}" data-i="${i}" title="${esc(t("Remove"))}">${ICON.bin}</button>`;
  const inDesk = deskNote(c);
  const appRow = (a, i) => `<div class="st-part${split ? "" : " off"}">${c.row(t("Program"), !split ? inDesk(a.exe) : said(a),
    `<select class="field st-app" data-set="${c.key(`mix.apps.${i}.exe`)}"${split ? "" : " disabled"}><option value="">${esc(t("Pick a program"))}</option>${exes.map((x) => `<option${x === a.exe ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>${vol(`apps.${i}`, !split || !a.on)}${sw(`apps.${i}`, !split)}${del("mix-app-del", i)}`)}</div>${pane(`apps.${i}`)}`;
  const inRow = (x, i) => { const names = (x.out ? audioDevs.outputs : audioDevs.inputs).map((d) => d.name);
    return c.row(x.out ? t("Audio output capture") : t("Audio input capture"), said(x, x.out ? t("What plays on this output") : ""), `<select class="field st-app" data-set="${c.key(`mix.inputs.${i}.device`)}"><option value="">${esc(t("Pick a device"))}</option>${[...new Set([...names, ...(x.device ? [x.device] : [])])].map((n) => `<option value="${esc(n)}"${n === x.device ? " selected" : ""}>${esc(names.includes(n) ? n : `${n} (${t("not connected")})`)}</option>`).join("")}</select>${vol(`inputs.${i}`, !x.on)}${sw(`inputs.${i}`)}${del("mix-in-del", i)}`) + pane(`inputs.${i}`); };
  const outNames = audioDevs.outputs.map((d) => d.name), mo = m.monitor.device;
  return c.row(t("Desktop audio"), said(m.desktop), `${dev("desktop", audioDevs.outputs)}${vol("desktop", !m.desktop.on)}${sw("desktop")}`) + pane("desktop")
    + c.row(t("Microphone"), said(m.mic), `${dev("mic", audioDevs.inputs)}${vol("mic", !m.mic.on)}${sw("mic")}`) + pane("mic")
    + c.row(t("Push to talk"), m.mic.ptt ? t("Set the key on the Keybinds page") : "", c.toggle("mix.mic.ptt"))
    + part(t("Game audio"), !split ? inDesk("game") : said(m.game, game ? t("Only the sound of {game}", { game }) : t("Only the sound of the game Glint sees")), "game")
    + part(t("Discord"), !split ? inDesk("discord") : said(m.discord, t("Voice chat and Discord's own sounds")), "discord")
    + m.apps.map(appRow).join("")
    + c.row(t("Other programs"), split ? "" : separate(c) ? t("Programs from Glint's Audio settings get a track of their own") : t("Switch desktop audio off to add programs one by one"), `<button class="btn sm" data-pact="mix-app-add"${split && m.apps.length < 8 ? "" : " disabled"}>${t("Add a program")}</button>`)
    + m.inputs.map(inRow).join("")
    + c.row(t("More inputs"), "", `<button class="btn sm" data-pact="mix-in-add"${m.inputs.length < MAX_INPUTS ? "" : " disabled"}>${t("Add an input")}</button><button class="btn sm" data-pact="mix-out-add"${m.inputs.length < MAX_INPUTS ? "" : " disabled"}>${t("Add an output")}</button>`)
    + c.row(t("Monitoring"), monitorRecorded(c) ? t("Desktop audio records this device too, so only videos and alerts are heard here. Pick another device to hear the rest.") : t("Sources with the headphones button on in the Studio's mixer are heard here while live or recording"),
      `${c.select("mix.monitor.device", [["", t("Windows default")], ...(mo && !outNames.includes(mo) ? [[mo, `${mo} (${t("not connected")})`]] : []), ...outNames.map((n) => [n, n])])}${faderRow("mix.monitor.vol", m.monitor.vol)}`);
}

let sel = "", urlShown = ""; // urlShown: the source whose link the player asked to see
let layout = "wide";
const tallEdit = () => layout === "tall";
const editList = (c, sc, edit = true) => (edit && tallEdit() ? sources(c, sc).map((x) => tallView(x, aspectOf(c))) : sources(c, sc));
const canvasOf = (c, edit = true) => (edit && tallEdit() ? tallSize(c) : sizeOf(c));
function layoutHtml(c) {
  if (!X("tallOn") && !tallEdit()) { layout = "wide"; return ""; }
  return `<span class="st-seg" role="group"><button class="${tallEdit() ? "" : "on"}" data-pact="layout-wide" title="${esc(t("Twitch, YouTube, Kick and the recording"))}">${t("Widescreen")}</button><button class="${tallEdit() ? "on" : ""}" data-pact="layout-tall" title="${esc(t("TikTok"))}">${X("tallIcon") || ""}${t("Vertical")}</button></span>`;
}
let devices = null;
let asking = false;
/** The screen as the preview last showed it. */
let shot = null, shotOf = -1;
let shotBusy = false;
let feedTimer = 0;
let visBound = false, feedCtx = null;
let setting = false;
const cams = {};
const ICON = {
  text: '<svg viewBox="0 0 24 24"><path d="M5 6.500V5h14v1.500M12 5v14M9 19h6"/></svg>',
  studio: '<svg viewBox="0 0 24 24"><rect x="2.500" y="4" width="8.500" height="6.500" rx="1"/><rect x="13" y="4" width="8.500" height="6.500" rx="1"/><path d="M2.500 14h19M2.500 17.500h12M2.500 21h7"/></svg>',
  full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
  unfull: '<svg viewBox="0 0 24 24"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.200v5.600l4.800-2.800z"/></svg>',
  color: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 15.500 15.500 4"/></svg>',
  rec: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle class="st-rec-in" cx="12" cy="12" r="4"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8.500" y="8.500" width="11" height="11" rx="1.500"/><path d="M15.500 8.500V5.500a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3"/></svg>',
  pen: '<svg viewBox="0 0 24 24"><path d="M4.500 19.500l1-4L15.500 5.500l3 3-10 10z"/></svg>',
  go: '<svg viewBox="0 0 24 24"><path d="M5 12h13M13 7l5 5-5 5"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9.500h3.500L12 5.500v13l-4.500-4H4zM16 9.500l5 5M21 9.500l-5 5"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M4 9.500h3.500L12 5.500v13l-4.500-4H4zM15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11"/></svg>',
  screen: '<svg viewBox="0 0 24 24"><rect x="3" y="4.500" width="18" height="12" rx="1.500"/><path d="M8.500 20h7M12 16.500V20"/></svg>',
  web: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><path d="M3.500 12h17M12 3.500c2.500 2.300 3.500 5.300 3.500 8.500s-1 6.200-3.500 8.500c-2.500-2.300-3.500-5.300-3.500-8.500s1-6.200 3.500-8.500z"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><rect x="3" y="6.500" width="12.500" height="11" rx="2"/><path d="M15.500 10.500 21 7.500v9l-5.500-3"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M4 4l16 16M9.900 5.800A9 9 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a17 17 0 0 1-2.800 3.600M6.300 7.400A17 17 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 3.900-.9"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M6 14.500 12 8.500l6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M6 9.500 12 15.500l6-6"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3.500" y="4.500" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.600"/><path d="M4 17l5-4.500 3.500 3 3-2.500 4.500 4"/></svg>',
  blur: '<svg viewBox="0 0 24 24"><rect x="3.500" y="4.500" width="17" height="15" rx="2" stroke-dasharray="2.500 2.500"/><path d="M8 10h8M8 14h8"/></svg>',
  bin: '<svg viewBox="0 0 24 24"><path d="M4.500 7h15M9.500 7V4.500h5V7M6.500 7l.8 12.500h9.400L17.500 7"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M4 5.500h16v10H9.500L5.500 19v-3.500H4z"/><path d="M8 9.500h8M8 12.500h5"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15z"/><path d="M10 20.500h4"/></svg>',
  phones: '<svg viewBox="0 0 24 24"><path d="M4.500 15v-3a7.500 7.500 0 0 1 15 0v3"/><rect x="3.500" y="14" width="4" height="6" rx="1.500"/><rect x="16.500" y="14" width="4" height="6" rx="1.500"/></svg>',
  fx: '<svg viewBox="0 0 24 24"><path d="M6 4v16M12 4v16M18 4v16"/><circle cx="6" cy="15" r="2"/><circle cx="12" cy="8" r="2"/><circle cx="18" cy="13" r="2"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3.500v2.200M12 18.300v2.200M3.500 12h2.200M18.300 12h2.200M6 6l1.600 1.600M16.400 16.400 18 18M6 18l1.600-1.600M16.400 7.600 18 6"/></svg>',
  flag: '<svg viewBox="0 0 24 24"><path d="M6 21V4M6 4h11l-2.500 4L17 12H6"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3.500" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v2.500"/></svg>',
};
const pct = (v) => `${+(v * 100).toFixed(3)}%`;
const nameOf = (x) => x.label || (x.type === "screen" ? { monitor: t("Screen"), game: t("Game"), window: t("Window") }[x.kind || kindOf(ctx)] : x.type === "blur" ? t("Blur") : x.type === "text" ? x.text || t("Text") : x.type === "image" ? x.name || t("Picture") : x.type === "video" ? x.name || t("Video") : x.type === "color" ? t("Colour") : x.type === "chat" ? t("Chat") : x.type === "alert" ? t("Alerts") : x.type === "web" ? webName(x) || t("Browser") : x.device || t("Camera"));
const webName = (x) => { try { return new URL(x.url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const placeStyle = (x) => `left:${pct(x.x)};top:${pct(x.y)};width:${pct(x.w)};height:${pct(x.h)};transform:rotate(${x.rot}deg)`;
const boxStyle = (x) => `${placeStyle(x)};opacity:${x.opacity / 100}`;
/** The outline and the handles of the selected source: over all sources, whose order stays what is recorded. */
function selHtml(x) {
  const handles = x.locked ? "" : [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([hx, hy]) => `<i class="st-h" data-h="${hx},${hy}" style="left:${50 + hx * 50}%;top:${50 + hy * 50}%"></i>`).join("");
  return `<div class="st-sel${x.locked ? " locked" : ""}" data-sel="${esc(x.id)}" style="${placeStyle(x)}">${handles}</div>`;
}
function selMove(stage, x) {
  const box = stage.querySelector(".st-src.sel"), frame = stage.querySelector(".st-sel");
  if (box) box.style.cssText = boxStyle(x);
  if (frame) frame.style.cssText = placeStyle(x);
}
function picStyle(x) {
  // The whole picture is mirrored around its middle, and the crop is of the picture as it was before.
  const [l, tp, r, b] = x.crop, kw = 1 - l - r, kh = 1 - tp - b;
  return `width:${pct(1 / kw)};height:${pct(1 / kh)};left:${pct(-(x.flip ? r : l) / kw)};top:${pct(-(x.vflip ? b : tp) / kh)}`;
}
let camAsking = null;
let camSkipped = false;
let camSaved;
const camAllowed = (c) => c.s.camera_access === "allow" || typeof c.confirm !== "function";
function askCamera(c) {
  if (camAsking) return camAsking;
  camAsking = (async () => {
    const answer = await c.confirm({
      title: t("Let Glint use your camera?"),
      text: t("Glint opens your camera to show it in the preview. Nothing is recorded or sent until you record or go live."),
      ok: t("Allow"), cancel: t("Don't allow"),
    });
    if (!answer) camSkipped = true;
    else { c.s.camera_access = answer === "yes" ? "allow" : "deny"; await c.saveNow().catch(() => {}); camSaved = c.s.camera_access; }
  })().finally(() => { camAsking = null; c.render(); });
  return camAsking;
}

function camMsg(x, c) {
  if (ON_LINUX) return t("Cameras need Windows for now");
  if (!x.device) return t("Pick a camera");
  if (run.running) return status.running ? t("On the stream now") : t("Recording now");
  if (c && !camAllowed(c)) return t("Camera preview is off");
  const cm = cams[x.id];
  return cm && cm.state === "blocked" ? t("The camera is blocked") : cm && cm.state === "failed" ? t("No preview of this camera") : cm && cm.state === "on" ? "" : x.device;
}

function askDevices(c) {
  if (asking) return;
  if (ON_LINUX) { devices = devices || []; return; }
  asking = true;
  const done = () => c.proc.status("devices").then((st) => { if (!st.running) gotDevices(st, c); }).catch(() => {});
  c.proc.start("devices", ["-hide_banner", "-f", "dshow", "-list_devices", "true", "-i", "dummy"], { quiet: true }).then(() => setTimeout(done, 1500)).catch(() => { asking = false; devices = devices || []; });
}
function gotDevices(st, c) {
  if (!asking) return;
  asking = false;
  const found = [];
  let inVideoSection = true;
  for (const line of st.log || []) {
    if (/DirectShow video devices/i.test(line)) inVideoSection = true;
    else if (/DirectShow audio devices/i.test(line)) inVideoSection = false;
    if (/Alternative name/i.test(line)) continue;
    const m = /"([^"]+)"(?:\s+\((video|audio|none)\))?\s*$/.exec(line);
    if (m && (m[2] ? m[2] !== "audio" : inVideoSection) && !found.includes(m[1])) found.push(m[1]);
  }
  devices = found;
  let filled = false;
  for (const sc of scenesOf(c)) {
    const list = sources(c, sc);
    for (const x of list) {
      if (x.type !== "camera" || x.device) continue;
      const free = found.find((d) => !list.some((v) => v.device === d));
      if (free) { x.device = free; filled = true; }
    }
  }
  if (filled) c.save();
  c.render();
}

async function openCam(c, x) {
  const cm = (cams[x.id] = { name: x.device, state: "opening", stream: null });
  try {
    if (c.saveNow && camSaved !== c.s.camera_access) { await c.saveNow(); camSaved = c.s.camera_access; }
    const md = navigator.mediaDevices;
    const videos = async () => (await md.enumerateDevices()).filter((d) => d.kind === "videoinput");
    let list = await videos();
    if (!list.some((d) => d.label)) { (await md.getUserMedia({ video: true })).getTracks().forEach((k) => k.stop()); list = await videos(); }
    const want = x.device.toLowerCase();
    const d = list.find((v) => v.label.toLowerCase().startsWith(want)) || list.find((v) => v.label && want.startsWith(v.label.toLowerCase()));
    if (!d) throw new Error("not found");
    const stream = await md.getUserMedia({ video: { deviceId: { exact: d.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (cams[x.id] !== cm) return stream.getTracks().forEach((k) => k.stop());
    cm.stream = stream; cm.state = "on";
    const got = stream.getVideoTracks()[0].getSettings();
    if (got.width && got.height) { x.aw = got.width; x.ah = got.height; }
  } catch (e) {
    if (cams[x.id] === cm) cm.state = e && e.name === "NotAllowedError" ? "blocked" : "failed";
    if (cm.state === "blocked") c.render();
    return;
  }
  paintCams(c);
}
function closeCam(id) {
  const cm = cams[id];
  if (cm && cm.stream) cm.stream.getTracks().forEach((k) => k.stop());
  delete cams[id];
}
function stagesOn(c) {
  return [...document.querySelectorAll(".st-stage")].map((el) => ({ el, sc: scenesOf(c).find((x) => x.id === el.dataset.scene), edit: el.dataset.role === "edit" })).filter((s) => s.sc);
}
function paintCams(c) {
  const stages = stagesOn(c);
  let want = [];
  if (stages.length && !ON_LINUX && !document.hidden && c.s.preview !== false && !run.running) {
    for (const s of stages) for (const x of sources(c, s.sc)) if (x.type === "camera" && x.visible && x.device && !want.some((v) => v.id === x.id && v.device === x.device)) want.push(x);
  }
  if (want.length && !camAllowed(c)) {
    if (c.s.camera_access !== "deny" && !camSkipped) askCamera(c);
    want = [];
  }
  for (const id of Object.keys(cams)) { const x = want.find((v) => v.id === id); if (!x || x.device !== cams[id].name) closeCam(id); }
  for (const x of want) if (!cams[x.id]) openCam(c, x);
  for (const s of stages) for (const v of s.el.querySelectorAll("video[data-cam]")) {
    const cm = cams[v.dataset.cam], x = sources(c, s.sc).find((k) => k.id === v.dataset.cam);
    if (cm && cm.stream && v.srcObject !== cm.stream) v.srcObject = cm.stream;
    if ((!cm || !cm.stream) && v.srcObject) v.srcObject = null;
    const msg = v.parentNode.querySelector(".st-msg");
    if (msg && x) msg.textContent = camMsg(x, c);
  }
}
/** At most this many wait after the one that a frame draws. */
const MOV_AT_ONCE = 3, MOV_WAIT = 2;
/** As in pvrun.rs, Ring. */
const MOV_HEADER = 4096, MOV_SLOT_HEAD = 32;
let mov = null, movTag = 0, movBound = false, movDrawn = 0, movEyes = null, movBoxes = new WeakMap();
function previewFps(c) {
  if (obsMode === "stream") return streamFps(c);
  if (clipsMode(c)) return clamp(Math.round(+((c.glint.status || {}).fps) || +c.glint.settings.fps || 60), 1, 240);
  return recOpts(c).video === "stream" ? streamFps(c) : recFps(c);
}
/** Called after each render, which makes the canvases anew. */
function movWatch() {
  if (!movBind()) return;
  movEyes ||= new ResizeObserver((list) => {
    for (const e of list) movBoxes.set(e.target, e.devicePixelContentBoxSize[0]);
    if (feedCtx) movWant(feedCtx);
  });
  movEyes.disconnect();
  for (const cv of shotCanvases()) movEyes.observe(cv, { box: "device-pixel-content-box" });
}
/** The larger one of two (Studio mode, the tall canvas): the browser scales the other one down. */
function movBox() {
  const area = (b) => (b ? b.inlineSize * b.blockSize : 0);
  return shotCanvases().map((cv) => movBoxes.get(cv)).reduce((a, b) => (area(b) > area(a) ? b : a), null);
}
/** WebView2 hands the page the memory into which Glint writes the pictures (pvrun.rs, Ring): nothing is sent for a picture. */
function movBind() {
  const wv = window.chrome && window.chrome.webview;
  if (!wv || typeof wv.addEventListener !== "function" || typeof wv.releaseBuffer !== "function" || typeof ImageDecoder !== "function") return null;
  if (movBound) return wv;
  movBound = true;
  wv.addEventListener("sharedbufferreceived", (e) => {
    const tag = e.additionalData && e.additionalData.glintPreview;
    if (!tag) return;
    const buf = e.getBuffer(), me = mov;
    if (!me || me.tag !== tag || me.failed || me.buf) return wv.releaseBuffer(buf);
    me.buf = buf; me.words = new Uint32Array(buf);
    me.raf = requestAnimationFrame((at) => movStep(me, at));
  });
  return wv;
}
function movWant(c) {
  const box = movBox();
  // Only `feed`'s timer keeps a preview alive, and it rests while the window is hidden.
  if (!box || !feedTimer || movRests()) return;
  const want = { monitor: monitorOf(c).index, fps: previewFps(c), w: box.inlineSize, h: box.blockSize }, key = JSON.stringify(want);
  if (mov && mov.key === key) return;
  if (mov && mov.failed) {
    if (mov.want.monitor === want.monitor && mov.want.fps === want.fps) return;
    movStop(c);
  }
  if (!mov) return movStart(c, want, key);
  if (mov.want.monitor !== want.monitor) { mov.got = 0; mov.t0 = Date.now(); }
  Object.assign(mov, { want, key });
  if (mov.id) c.invoke("live_preview_want", { id: mov.id, want }).catch(() => {});
}
function movStart(c, want, key) {
  const wv = movBind();
  if (!wv) return;
  const me = (mov = { wv, id: 0, tag: (movTag = Math.max(movTag + 1, Date.now())), want, key, t0: Date.now(), got: 0, bad: 0, failed: false, buf: null, words: null, raf: 0, keep: 0, read: 0, busy: 0, line: [], shown: 0, at: 0, drawn: 0, skipped: 0, late: 0 });
  c.invoke("live_preview_start", { want, tag: me.tag })
    .then((id) => {
      if (mov !== me || me.failed) return c.invoke("live_preview_stop", { id, stats: movStats(me) }).catch(() => {});
      me.id = id;
      if (me.key !== key) c.invoke("live_preview_want", { id, want: me.want }).catch(() => {});
    })
    .catch(() => { me.failed = true; });
}
/** One frame of the window: reads what is new, and draws the next picture in order. */
function movStep(me, at) {
  if (mov !== me || !me.buf) return;
  me.raf = requestAnimationFrame((t) => movStep(me, t));
  for (const newest = Atomics.load(me.words, 0); me.busy < MOV_AT_ONCE && me.read < newest;) movRead(me, (me.read = Math.max(me.read + 1, newest - MOV_WAIT)));
  for (let ready = me.line.filter((x) => x.pic).length; ready > 1 + MOV_WAIT;) {
    const x = me.line.shift();
    x.gone = true;
    if (x.pic) { x.pic.close(); ready--; }
  }
  if (!me.line.length || !me.line[0].pic) return;
  const { n, of, since, pic } = me.line.shift();
  me.skipped += n - me.shown - 1;
  me.shown = n;
  if (of !== monitorOf(feedCtx).index) return pic.close();
  if (me.at) me.late = Math.max(me.late, at - me.at - since);
  me.at = at;
  me.drawn++; me.got++; movDrawn++;
  showShot(pic, of);
}
function movRead(me, n) {
  const w = me.words, i = (MOV_HEADER + (n % w[1]) * w[2]) / 4, count = Atomics.load(w, i), [no, of, len, since] = w.subarray(i + 1, i + 5);
  if (count & 1 || no !== n || len > w[2] - MOV_SLOT_HEAD) return;
  let read;
  try { read = unpack(new Uint8Array(me.buf, i * 4 + MOV_SLOT_HEAD, len)); } catch (e) { read = Promise.reject(e); }
  // Glint may have written another picture under the copy `unpack` took.
  if (Atomics.load(w, i) !== count) return void read.then((p) => p.close(), () => {});
  const x = { n, of, since, pic: null, gone: false };
  me.line.push(x); me.busy++;
  read.then((p) => { if (x.gone || mov !== me) p.close(); else x.pic = p; }, () => {
    me.line = me.line.filter((y) => y !== x);
    if (!me.got && ++me.bad >= 30 && mov === me && feedCtx) { me.failed = true; movEnd(me, feedCtx); }
  }).finally(() => { me.busy--; });
}
/** Takes its copy of the JPEG before it returns; the picture comes later. */
function unpack(bytes) {
  const dec = new ImageDecoder({ data: bytes, type: "image/jpeg" });
  return dec.decode().then((r) => r.image).finally(() => dec.close());
}
const shotCanvases = () => [...document.querySelectorAll(".st-stage canvas[data-shot]")];
function showShot(pic, of) {
  if (shot) shot.close();
  shot = pic; shotOf = of;
  paintShot();
  if (nat && nat.leaving) natStop(feedCtx);
}
/** Another monitor is black until its first picture. */
function dropShot(c) {
  if (!shot || shotOf === monitorOf(c).index) return;
  shot.close();
  shot = null;
  for (const cv of shotCanvases()) cv.width = cv.width;
}
function paintShot() {
  if (!shot) return;
  const w = shot.displayWidth || shot.width, h = shot.displayHeight || shot.height;
  for (const cv of shotCanvases()) {
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    cv.getContext("2d").drawImage(shot, 0, 0);
  }
}
const movStats = (me) => ({ drawn: me.drawn, skipped: me.skipped, late_ms: Math.round(me.late) });
function movEnd(me, c) {
  cancelAnimationFrame(me.raf);
  if (me.buf) me.wv.releaseBuffer(me.buf);
  me.buf = me.words = null;
  for (const x of me.line) { x.gone = true; if (x.pic) x.pic.close(); }
  me.line = [];
  if (me.id) c.invoke("live_preview_stop", { id: me.id, stats: movStats(me) }).catch(() => {});
  me.id = 0;
}
function movStop(c) {
  if (!mov) return;
  const me = mov; mov = null;
  movEnd(me, c);
}
/** Glint ended the pictures (its ffmpeg stopped, or the page was not heard from): start again if they ever came. */
function movKeep(c, me) {
  c.invoke("live_preview_keep", { id: me.id, stats: movStats(me) }).then((on) => {
    if (on !== false || mov !== me) return;
    if (me.got) movStop(c); else { me.failed = true; movEnd(me, c); }
  }).catch(() => {});
}
/* ---------- the screen drawn by Glint, below the page ----------
   src-tauri/src/stage draws the screen under a page that is see-through there. `nat` is that picture while Rust has one.
   Where Rust cannot, or the scene needs what it cannot draw, the pictures above (mov) go on. */
const NAT_SLOW_MS = 1500, NAT_AGAIN_MS = 1000, NAT_PAINTED_MS = 200;
/** Farther than any window reaches, in CSS pixels. */
const NAT_FAR = 9e4;
let nat = null, natNo = false, natLost = false, natSeq = 0, natOddAt = -Infinity, natQueue = Promise.resolve();
/** The pictures above rest while Rust draws, or is about to. */
const movRests = () => !!nat && !nat.leaving && (nat.open > 0 || (!mov && performance.now() - nat.t0 < NAT_SLOW_MS));

/** The colours of vfSvg and the opacity over black as one matrix, in vfSvg's own places after the point. `cut`: gamma is no
    matrix, and neither is an opacity after what vfSvg cuts off at black and white. */
function natColour(x) {
  const own = x.vf && x.vf.cc ? vfMatrix(x.vf).map((row) => row.map((v) => +f4(v))) : [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]], o = x.opacity / 100;
  const over = own.some(([r, g, b, more]) => more + Math.min(0, r) + Math.min(0, g) + Math.min(0, b) < -0.002 || more + Math.max(0, r) + Math.max(0, g) + Math.max(0, b) > 1.002);
  return { cut: !!(x.vf && x.vf.cc && x.vf.gamma !== 100) || (o < 1 && over), rows: own.map((row) => { const [r, g, b, more] = row.map((v) => +(v * o).toFixed(6)); return [r, g, b, 0, more]; }) };
}

/** To whole screen pixels, as the browser does when it paints a box: it counts in parts of 1/64. */
const natWhole = (v) => Math.round(Math.round(v * 64) / 64);
function natPx(r) {
  const k = devicePixelRatio, x = natWhole(r.left * k), y = natWhole(r.top * k);
  return { x, y, w: Math.max(1, natWhole(r.right * k) - x), h: Math.max(1, natWhole(r.bottom * k) - y), turn: 0 };
}
/** The box of a source. `inner`: the stage without its border. The browser puts the corner of a turned box, as it lay unturned, on a whole pixel. */
function natBox(el, x, inner) {
  const r = el.getBoundingClientRect(), k = devicePixelRatio;
  if (!x.rot) return natPx(r);
  const w = x.w * inner.width * k, h = x.h * inner.height * k;
  return { x: natWhole(((r.left + r.right) * k - w) / 2), y: natWhole(((r.top + r.bottom) * k - h) / 2), w, h, turn: x.rot };
}
/** The same in whole pixels, around the same middle. */
function natQuad(box) {
  const w = Math.max(1, Math.round(box.w)), h = Math.max(1, Math.round(box.h));
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h, turn: box.turn };
}
const natTurn = ([x, y], degrees, [cx, cy]) => { const a = (degrees * Math.PI) / 180, dx = x - cx, dy = y - cy; return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)]; };
const natCorners = ({ x, y, w, h, turn }) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map((p) => (turn ? natTurn(p, turn, [x + w / 2, y + h / 2]) : p));
/** For each edge of `a`, how far inside it the corners of `b` lie, in pixels. */
const natInside = (a, b) => a.map(([x0, y0], i) => { const [x1, y1] = a[(i + 1) % a.length], long = Math.hypot(x1 - x0, y1 - y0); return b.map(([x, y]) => ((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / long); });
const natHolds = (a, b) => natInside(a, b).flat().every((d) => d > -0.75);
const natTouch = (a, b) => ![...natInside(a, b), ...natInside(b, a)].some((edge) => edge.every((d) => d < 0.25));
/** A stage without its border (`inner`), or `more` screen pixels wider. */
function natOutline(inner, radius, more = 0) {
  const { x, y, w, h } = natPx(inner), round = Math.max(0, radius * devicePixelRatio) + more, out = [];
  const l = x - more + round, t = y - more + round, right = x + w + more - round, bottom = y + h + more - round;
  for (const [cx, cy, from] of [[l, t, 180], [right, t, 270], [right, bottom, 0], [l, bottom, 90]])
    for (let i = 0; i <= 6; i++) { const a = ((from + i * 15) * Math.PI) / 180; out.push([cx + round * Math.cos(a), cy + round * Math.sin(a)]); }
  return out;
}
/** What two shapes have in common, both without dents and clockwise. */
function natCommon(shape, by) {
  let left = shape;
  by.forEach((a, i) => {
    const b = by[(i + 1) % by.length], side = ([x, y]) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]), next = [];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return;
    left.forEach((p, n) => {
      const last = left[(n + left.length - 1) % left.length], d = side(p), e = side(last);
      if ((d >= 0) !== (e >= 0)) next.push([last[0] + ((p[0] - last[0]) * e) / (e - d), last[1] + ((p[1] - last[1]) * e) / (e - d)]);
      if (d >= 0) next.push(p);
    });
    left = next;
  });
  return left;
}
const natBlurOf = (el) => { const m = /blur\(([\d.]+)px\)/.exec(getComputedStyle(el).backdropFilter); return m ? +m[1] : 0; };
const natPaints = (css) => !/^rgba\(.*, 0\)$|\/ 0\)$/.test(css.backgroundColor) || css.backgroundImage !== "none";
/** Everything the stages stand in, from the page's body on. */
function natAround(els) {
  const all = new Set();
  for (const el of els) for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) all.add(e);
  return [...all];
}
/** Whether a theme does something to the stage's surroundings that no hole goes through. */
function natOddLook(els) {
  if (natPaints(getComputedStyle(document.documentElement))) return true;
  return natAround(els).some((e) => {
    const css = getComputedStyle(e);
    if (css.opacity !== "1" || css.transform !== "none" || css.mixBlendMode !== "normal" || [css.filter, css.backdropFilter, css.maskImage].some((v) => v && v !== "none")) return true;
    return ["::before", "::after"].some((part) => {
      const p = getComputedStyle(e, part), z = parseInt(p.zIndex, 10) || 0;
      return !["none", "normal"].includes(p.content) && p.display !== "none" && natPaints(p) && (z < 0 || (z === 0 && part === "::before"));
    });
  });
}

/** What Rust shall show, how the page opens for it, and `odd`: only the pictures above (mov) show this scene as it is. */
function natScene(c) {
  const stages = [], looks = [], veils = [...document.querySelectorAll(".st-modal, #modal:not([hidden]), #confirm:not([hidden])")].map(natBlurOf).filter(Boolean);
  const on = stagesOn(c).filter((s) => s.el.querySelector("canvas[data-shot]")), k = devicePixelRatio, monitor = monitorOf(c).id || "";
  let odd = !monitor || natOddLook(on.map((s) => s.el));
  for (const s of on) {
    const css = getComputedStyle(s.el), border = parseFloat(css.borderLeftWidth) || 0, box = s.el.getBoundingClientRect();
    const inner = { left: box.left + border, top: box.top + border, right: box.right - border, bottom: box.bottom - border, width: box.width - 2 * border, height: box.height - 2 * border };
    const of = new Map(editList(c, s.sc, s.edit).map((x) => [x.id, x]));
    const all = [...s.el.querySelectorAll(":scope > .st-src")].map((el) => ({ el, x: of.get(el.dataset.src) })).filter((v) => v.x).map((v) => ({ ...v, box: natBox(v.el, v.x, inner) }));
    const at = all.findIndex((v) => v.x.type === "screen"), { x } = all[at], quad = natQuad(all[at].box), area = natCorners(quad), colour = natColour(x), blurs = [], soft = [];
    const near = all.map((v, i) => ({ ...v, i, area: natCorners(v.box) })).filter((v) => v.i !== at && natTouch(area, v.area)), under = near.filter((v) => v.i < at);
    odd ||= colour.cut || (x.opacity < 100 && under.length > 0);
    for (const v of near) {
      if (v.i < at || v.x.type !== "blur") continue;
      const r = v.el.getBoundingClientRect(), part = natPx({ left: Math.max(r.left, inner.left), top: Math.max(r.top, inner.top), right: Math.min(r.right, inner.right), bottom: Math.min(r.bottom, inner.bottom) });
      if (r.right <= inner.left || r.left >= inner.right || r.bottom <= inner.top || r.top >= inner.bottom) continue;
      const seen = natCorners(part), whole = natHolds(area, seen) && !near.some((o) => o.i > at && o.i < v.i && o.x.type !== "blur" && natTouch(seen, o.area));
      blurs.push({ quad: part, sigma: +((sigmaOf(v.x) / canvasOf(c, s.edit).w) * inner.width * k).toFixed(3) });
      if (whole) soft.push(v.el); else odd = true;
    }
    for (const v of veils) blurs.push({ quad, sigma: +(v * k).toFixed(3) });
    stages.push({ quad, clip: natPx(inner), crop: x.crop.map((v) => +v.toFixed(5)), flip: [x.flip, x.vflip], colour: colour.rows, blurs, seen: box.width > 0 && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth });
    const radius = parseFloat(css.borderTopLeftRadius) || 0;
    // `behind`, the hole in what lies under the stage, is wider: the soft edges of many layers would add up in the corners.
    looks.push({ el: s.el, box, radius, outline: natOutline(inner, radius - border), behind: natOutline(inner, radius - border, border * k * 0.75), area, under: under.map((v) => ({ el: v.el.querySelector(".st-pic"), box: v.box })), soft });
  }
  return { scene: { monitor, fps: previewFps(c), stages }, looks, odd };
}

/* The hole. What an element of the page paints behind the stage goes to a plate of its own below it, which can be cut
   without cutting the things that lie over the picture; the element itself is hidden, its children are not. */
const natPlates = new Map(), natCuts = new Map();
let natMarks = new Map();
/** Leaves out `areas` (corners in screen pixels) of what `el` paints. */
function natCut(el, areas, turned = null) {
  const k = devicePixelRatio, r = turned ? null : el.getBoundingClientRect();
  const mid = turned && [turned.x + turned.w / 2, turned.y + turned.h / 2], from = turned ? [turned.x, turned.y] : [r.left * k, r.top * k];
  const own = (p) => { const [x, y] = turned ? natTurn(p, -turned.turn, mid) : p; return `${+((x - from[0]) / k).toFixed(4)} ${+((y - from[1]) / k).toFixed(4)}`; };
  const path = `path(evenodd, "M-${NAT_FAR} -${NAT_FAR}H${NAT_FAR}V${NAT_FAR}H-${NAT_FAR}Z${areas.map((a) => (a.length ? `M${a.map(own).join("L")}Z` : "")).join("")}")`;
  if (natCuts.get(el) === path) return;
  natCuts.set(el, path);
  el.style.clipPath = path;
}
function natPlate(of, parent, before) {
  let plate = natPlates.get(of);
  if (!plate) {
    plate = document.createElement("i");
    plate.className = "st-plate";
    natPlates.set(of, plate);
  }
  // A page that is drawn anew leaves #view and empties it.
  if (plate.parentNode !== parent) parent.insertBefore(plate, before);
  return plate;
}
function natOpenFor(looks) {
  const cut = new Set(), marks = new Map(), plates = new Set(), mark = (el, name) => marks.set(el, name);
  const cutOut = (el, areas, turned) => { cut.add(el); natCut(el, areas, turned); };
  const holes = looks.map((l) => l.behind);
  if (looks.length) {
    const around = natAround(looks.map((l) => l.el)), beside = around.some((e) => e.matches(".st-studio")) ? document.querySelectorAll("#app > :not(#view)") : [];
    for (const e of around) {
      const css = getComputedStyle(e);
      if (!natPlates.has(e) && !natPaints(css)) continue;
      const plate = natPlate(e, e, e.firstChild);
      if (e !== document.body) plate.style.margin = ["Top", "Right", "Bottom", "Left"].map((side) => `-${css[`border${side}Width`]}`).join(" ");
      plates.add(e); mark(e, "natHeld");
    }
    for (const e of around) if (plates.has(e)) cutOut(natPlates.get(e), holes);
    for (const e of [document.getElementById("bd-layer"), ...beside]) if (e) cutOut(e, holes);
  }
  for (const l of looks) {
    const plate = natPlate(l.el, l.el.parentNode, l.el), r = plate.getBoundingClientRect(), at = (v) => parseFloat(v) || 0;
    plate.classList.add("st-plate-stage");
    Object.assign(plate.style, { left: `${at(plate.style.left) + l.box.left - r.left}px`, top: `${at(plate.style.top) + l.box.top - r.top}px`, width: `${l.box.width}px`, height: `${l.box.height}px`, borderRadius: `${l.radius}px` });
    plates.add(l.el); mark(l.el, "natOpen");
    cutOut(plate, [natCommon(l.outline, l.area)]);
    for (const u of l.under) cutOut(u.el, [l.area], u.box.turn ? u.box : null);
    for (const el of l.soft) mark(el, "natSoft");
  }
  for (const [el, plate] of natPlates) if (!plates.has(el)) { plate.remove(); natPlates.delete(el); }
  for (const el of natCuts.keys()) if (!cut.has(el)) { el.style.clipPath = ""; natCuts.delete(el); }
  for (const [el, name] of natMarks) if (marks.get(el) !== name) delete el.dataset[name];
  for (const [el, name] of marks) el.dataset[name] = "";
  natMarks = marks;
}

/* One place looks where everything is, once in a frame at most: after the layout and before the picture of the page is
   made. Whatever may move the stage only changes the width of `natBeat`, whose observer is called at that moment. */
let natBeat = null, natDue = false, natSizes = null, natSized = new WeakSet(), natChanges = null, natToldNow = false, natMore = false;
function natSoon() {
  if (natDue || !natBeat) return;
  natDue = true;
  natBeat.style.width = natBeat.style.width === "1px" ? "2px" : "1px";
}
function natWatch() {
  if (natBeat) return;
  natBeat = document.createElement("i");
  natBeat.className = "st-beat";
  document.body.append(natBeat);
  natSizes = new ResizeObserver((list) => {
    // A second call in the same frame, for a stage alone, leaves the width still to be heard of.
    if (list.some((e) => e.target === natBeat)) natDue = false;
    natPlace(feedCtx, true);
  });
  natSizes.observe(natBeat);
  natChanges = new MutationObserver(natSoon);
  const what = { attributes: true, attributeFilter: ["style", "class", "hidden"], childList: true };
  natChanges.observe(document.head, { subtree: true, childList: true, characterData: true });
  natChanges.observe(document.documentElement, { attributes: true });
  for (const el of document.body.children) if (el !== natBeat) natChanges.observe(el, { ...what, subtree: el.id === "app" });
  natChanges.observe(document.body, what);
  for (const [name, more] of [["resize", false], ["scroll", true]]) window.addEventListener(name, natSoon, more);
}
function natUnwatch() {
  if (!natBeat) return;
  natSizes.disconnect(); natChanges.disconnect(); natBeat.remove();
  for (const [name, more] of [["resize", false], ["scroll", true]]) window.removeEventListener(name, natSoon, more);
  natBeat = natSizes = natChanges = null; natDue = false; natSized = new WeakSet();
}

/** `now`: it is the moment to tell Rust. At any other time only the hole follows the page. */
function natPlace(c, now = false) {
  if (nat || !(natNo || natLost)) natStep(c, now);
  if (natChanges) natChanges.takeRecords();
}
function natStep(c, now) {
  if (natLost || document.hidden || c.s.preview === false || !shotCanvases().length || !movBind()) return natStop(c);
  const { scene, looks, odd } = natScene(c);
  if (odd) natOddAt = performance.now();
  if (nat && nat.scene.monitor !== scene.monitor) natStop(c);
  if (!nat) { if (performance.now() - natOddAt > NAT_AGAIN_MS) natStart(c, scene); return; }
  if (odd && !nat.leaving) {
    if (!nat.open) return natStop(c);
    nat.leaving = true;
    movWant(c);
  }
  if (natSizes) for (const l of looks) if (!natSized.has(l.el)) { natSized.add(l.el); natSizes.observe(l.el, { box: "device-pixel-content-box" }); }
  if (JSON.stringify(scene) !== nat.key) {
    if (!now) natSoon();
    else if (natToldNow) natMore = true;
    else {
      // The place where a second stage appears has no picture yet.
      if (scene.stages.length > nat.scene.stages.length) { nat.open = Math.min(nat.open, nat.scene.stages.length); nat.from = natSeq + 1; }
      natSet(nat, scene);
      c.stage.scene({ seq: nat.seq, ...scene }).catch(() => {});
      natToldNow = true;
      requestAnimationFrame(() => { natToldNow = false; if (natMore) { natMore = false; natSoon(); } });
    }
  }
  natOpenFor(looks.slice(0, Math.min(nat.open, nat.scene.stages.length)));
}
const natSet = (me, scene) => Object.assign(me, { scene, key: JSON.stringify(scene), seq: ++natSeq });
/** `from`: the picture of this scene, or of one after it, stands behind all its stages. `open`: how many stages Rust said Shown for. */
function natStart(c, scene) {
  const me = (nat = natSet({ t0: performance.now(), from: natSeq + 1, open: 0, asked: false, leaving: false }, scene));
  natQueue = natQueue.then(async () => {
    if (nat !== me) return;
    me.asked = true;
    try { await c.stage.open({ seq: me.seq, ...me.scene }, (say) => natTold(c, me, say)); } catch {
      if (nat !== me) return;
      natNo = true;
      nat = null;
      return movWant(c);
    }
    if (nat !== me) return;
    natWatch();
    natPlace(c);
  });
}
function natTold(c, me, say) {
  if (nat !== me) return;
  if (say.kind === "lost") {
    natLost = true;
    natStop(c);
    return feed(c);
  }
  if (say.kind !== "shown" || say.seq < me.from) return;
  me.open = 2;
  natPlace(c);
  if (nat !== me || me.leaving) return;
  movStop(c);
  if (shot) shot.close();
  shot = null;
  for (const cv of shotCanvases()) cv.width = cv.width;
}
/** Closes the hole. Rust keeps its picture until the page without the hole is on the screen. */
function natStop(c) {
  if (!nat) return;
  const me = nat;
  nat = null;
  natUnwatch();
  natOpenFor([]);
  natQueue = natQueue.then(async () => { if (me.asked) { await natPainted(); await c.stage.close(); } }).catch(() => {});
}
const natPainted = () => new Promise((done) => {
  setTimeout(done, NAT_PAINTED_MS);
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)));
});
function feed(c) {
  const tick = () => {
    if (!document.querySelector(".st-stage") || c.s.preview === false) return stopFeed(c);
    natPlace(c);
    if (document.hidden || !document.querySelector(".st-stage canvas[data-shot]")) return movStop(c);
    dropShot(c);
    if (movRests()) return;
    movWant(c);
    if (mov && mov.id && ++mov.keep % 4 === 0) movKeep(c, mov);
    if (mov ? !mov.failed && (mov.got || Date.now() - mov.t0 < 3000) : movBind()) return;
    if (shotBusy) return;
    shotBusy = true;
    const index = monitorOf(c).index, moved = movDrawn;
    c.invoke("monitor_preview", { index, width: 640, ifSeen: true }).then(async (url) => {
      if (!url) return;
      const img = new Image();
      img.src = url;
      await img.decode();
      const pic = await createImageBitmap(img);
      if (movDrawn === moved && monitorOf(c).index === index) showShot(pic, index); else pic.close();
    }).catch(() => {}).finally(() => { shotBusy = false; });
  };
  feedCtx = c;
  if (!visBound) {
    visBound = true;
    document.addEventListener("visibilitychange", () => {
      if (!feedCtx || !document.querySelector(".st-stage")) return;
      if (document.hidden) { clearInterval(feedTimer); feedTimer = 0; movStop(feedCtx); natStop(feedCtx); paintCams(feedCtx); } else feed(feedCtx);
    });
  }
  paintCams(c);
  dropShot(c);
  paintShot();
  if (c.s.preview === false) return stopFeed(c);
  movWatch();
  if (document.hidden) return;
  if (!feedTimer) feedTimer = setInterval(tick, 500);
  tick();
}
function stopFeed(c) {
  clearInterval(feedTimer); feedTimer = 0;
  movStop(c);
  natStop(c);
  if (!document.querySelector(".st-stage")) natLost = false;
  if (c.s.preview === false || !document.querySelector(".st-stage")) for (const id of Object.keys(cams)) closeCam(id);
}

function textStyle(c, x, dims = sizeOf(c)) {
  const { w, h } = dims, f = FONTS[x.font], px = (x.size * Math.min(w, h) * 100) / w;
  return `font-family:${f.css};font-weight:${f.weight || 400};font-size:${f4(px)}cqw;line-height:${LINE};color:${x.color};${x.shadow ? `text-shadow:${f4(px / 24)}cqw ${f4(px / 24)}cqw 0 rgba(0,0,0,.6);` : ""}${x.bg ? "background:rgba(0,0,0,.55);padding:.25em;" : ""}`;
}
function chatPreview(c) {
  const list = X("chatLines") || [];
  const rows = list.length ? list : [["viewer1", t("Hello!")], ["viewer2", t("Nice play")], ["viewer3", "GG"]];
  return rows.map(([n, w]) => `<div><b>${esc(n)}:</b> ${esc(w)}</div>`).join("");
}
function stageHtml(c, sc = workScene(c), edit = true) {
  const dims = canvasOf(c, edit), { w, h } = dims, on = c.s.preview !== false;
  const boxes = editList(c, sc, edit).map((x, i) => {
    if (!x.visible) return "";
    const vfId = `st-vf-${edit ? "edit" : "live"}-${i}`, vf = vfSvg(x, vfId);
    const pic = x.type === "screen"
      ? (on ? `<canvas data-shot style="${picStyle(x)}"></canvas>` : "")
      : x.type === "blur" ? `<i class="st-blur" style="--blur:${f4((sigmaOf(x) / w) * 100)}cqw"></i>`
      : x.type === "text" ? `<span class="st-tval" style="${textStyle(c, x, dims)}">${esc(x.text)}</span>`
      : x.type === "chat" ? `<div class="st-chatbox${x.bg ? " bg" : ""}" style="${textStyle(c, { ...x, bg: false }, dims)}">${chatPreview(c)}</div>`
      : x.type === "alert" ? `<div class="st-alertbox"><canvas class="st-alertcv"></canvas><span class="st-alert-ph" style="${textStyle(c, x, dims)}"${alertNow ? " hidden" : ""}>${t("Alerts show here")}</span></div>`
      : x.type === "image" ? `<img alt="" draggable="false" style="${picStyle(x)}" src="${esc(c.fileSrc(x.file))}">`
      : x.type === "video" ? `<video data-vid muted autoplay playsinline${x.loop ? " loop" : ""} style="${picStyle(x)}" src="${esc(c.fileSrc(x.file))}"></video>`
      : x.type === "color" ? `<i class="st-fill" style="background:${x.color}"></i>`
      : x.type === "web" ? (webOk(x.url) && on ? `<iframe class="st-webpg" data-pw="${x.pw}" data-ph="${x.ph}" data-crop="${x.crop.join()}" style="width:${x.pw}px;height:${x.ph}px" src="${esc(x.url)}" tabindex="-1" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin"${run.running ? "" : ` allow="autoplay"`}></iframe>` : `<span class="st-msg">${esc(webOk(x.url) ? nameOf(x) : t("Type the page's address in Properties"))}</span>`)
      : `<video data-cam="${esc(x.id)}" muted autoplay playsinline style="${picStyle(x)}"></video><span class="st-msg">${esc(camMsg(x, c))}</span>`;
    const picked = edit && x.id === sel;
    return `<div class="st-src st-${({ color: "fillbox", chat: "chatsrc", alert: "alertsrc" })[x.type] || x.type}${picked ? " sel" : ""}${x.locked ? " locked" : ""}" data-src="${esc(x.id)}" style="${boxStyle(x)}"><div class="st-pic${x.flip ? " flip" : ""}${x.vflip ? " vflip" : ""}"${vf ? ` style="filter:url(#${vfId})"` : ""}>${vf}${pic}${!on && !["image", "video", "color", "blur", "text", "chat", "alert", "web"].includes(x.type) ? `<span class="st-msg">${esc(nameOf(x))}</span>` : ""}</div></div>`;
  }).join(""), chosen = edit && editList(c, sc, edit).find((x) => x.id === sel && x.visible);
  return `<div class="st-stage${on ? "" : " off"}${edit ? "" : " view"}${edit && tallEdit() ? " tall" : ""}" data-scene="${esc(sc.id)}" data-role="${edit ? "edit" : "live"}" style="aspect-ratio:${w}/${h};--ar:${f4(w / h)}">${boxes}${chosen ? selHtml(chosen) : ""}</div>`;
}
const LOCK = '<svg viewBox="0 0 24 24"><rect x="5.500" y="10.500" width="13" height="9.500" rx="1.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/></svg>';
const UNLOCK = '<svg viewBox="0 0 24 24"><rect x="5.500" y="10.500" width="13" height="9.500" rx="1.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 6.800-1.200"/></svg>';
function listHtml(c, sc = workScene(c), plain = false) {
  const list = editList(c, sc);
  if (!list.length) return `<div class="st-none st-empty">${t("This scene is empty. Add a source below.")}</div>`;
  return [...list].reverse().map((x) => {
    const i = list.indexOf(x), id = `data-id="${esc(x.id)}"`;
    const eye = `<button class="st-ib" data-pact="src-eye" ${id} title="${esc(x.visible ? t("Hide") : t("Show"))}">${x.visible ? ICON.eye : ICON.eyeOff}</button>`;
    const lock = `<button class="st-ib${x.locked ? " on" : ""}" data-pact="src-lock" ${id} title="${esc(x.locked ? t("Unlock") : t("Lock"))}">${x.locked ? LOCK : UNLOCK}</button>`;
    const name = renaming === x.id ? `<input class="field st-rename" ${id} data-in="${esc(sc.id)}" value="${esc(nameOf(x))}" maxlength="40" spellcheck="false">`
      : `<button class="st-name" data-pact="src-sel" ${id} data-src-row="${esc(x.id)}"${plain ? ` aria-pressed="${x.id === sel}"` : ""}>${ICON[x.type]}<span>${esc(nameOf(x))}</span></button>`;
    return `<div class="st-item${x.id === sel ? " sel" : ""}${x.visible ? "" : " hid"}">${plain ? name + eye + lock : `${eye}${name}${lock}
      <button class="st-ib" data-pact="src-up" ${id} title="${esc(t("Bring forward"))}"${i === list.length - 1 ? " disabled" : ""}>${ICON.up}</button>
      <button class="st-ib" data-pact="src-down" ${id} title="${esc(t("Send back"))}"${i === 0 ? " disabled" : ""}>${ICON.down}</button>
      <button class="st-ib" data-pact="src-del" ${id} title="${esc(t("Remove"))}">${ICON.bin}</button>`}</div>`;
  }).join("");
}
function addHtml(c, sc = workScene(c)) {
  const b = (pact, icon, label) => `<button class="btn sm" data-pact="${pact}">${icon}${label}</button>`;
  return [sources(c, sc).some((x) => x.type === "screen") ? "" : b("scr-add", ICON.screen, t("Screen")), ON_LINUX ? "" : b("cam-add", ICON.camera, t("Camera")), b("img-add", ICON.image, t("Picture")), b("vid-add", ICON.video, t("Video")), b("txt-add", ICON.text, t("Text")), b("color-add", ICON.color, t("Colour")), b("blur-add", ICON.blur, t("Blur")), ON_LINUX ? "" : b("web-add", ICON.web, t("Browser")), ON_LINUX ? "" : b("wid-open", ICON.alert, "Streamlabs"),
    !ext || sources(c, sc).some((x) => x.type === "chat") ? "" : b("chatbox-add", ICON.chat, t("Chat")), !ext || sources(c, sc).some((x) => x.type === "alert") ? "" : b("alertbox-add", ICON.alert, t("Alerts"))].join("");
}
/** A number with what it is: "X" before it, a unit after it. */
const numHtml = (key, value, min, max, what) => { const word = `<span>${what}</span>`, unit = /^(%|°|px)$/.test(what); return `<label class="st-n">${unit ? "" : word}<input type="number" data-native data-st="${key}" value="${value}" min="${min}" max="${max}">${unit ? word : ""}</label>`; };
const propsOf = (sc) => `data-in="${esc(sc.id)}" data-of="${esc(sel)}"`;
function propsHtml(c, sc = workScene(c), withVf = true) {
  if (urlShown !== sel || !document.querySelector('[data-st="url"]')) urlShown = "";
  const x = editList(c, sc).find((v) => v.id === sel);
  if (!x) return `<div class="st-none">${t("Click a source to move, size, crop or turn it.")}</div>`;
  const { w, h } = canvasOf(c), unit = Math.min(w, h), n = numHtml;
  const row = (label, body, cls = "") => `<div class="st-p"><span>${label}</span><div${cls ? ` class="${cls}"` : ""}>${body}</div></div>`;
  const name = row(t("Name"), `<input class="field st-tx" data-native data-st="label" value="${esc(x.label)}" placeholder="${esc(nameOf({ ...x, label: "" }))}" maxlength="40" spellcheck="false">`);
  const locked = x.locked ? `<div class="st-none">${t("Locked: it cannot be moved or sized on the preview until you unlock it.")}</div>` : "";
  const place = row(t("Position"), `${n("x", Math.round(x.x * w), -w * 4, w * 4, "X")}${n("y", Math.round(x.y * h), -h * 4, h * 4, "Y")}`);
  const size = row(t("Size"), `${n("w", Math.round(x.w * w), 8, w * 4, "W")}${n("h", Math.round(x.h * h), 8, h * 4, "H")}`);
  if (x.type === "blur") return `${name}${locked}${place}${size}${row(t("Strength"), n("strength", x.strength, 1, 100, "%"))}`;
  if (x.type === "web") return `${name}${locked}
    ${row(t("URL"), `<input class="field st-tx" type="${urlType(x.url)}" data-native data-st="url" value="${esc(x.url)}" placeholder="https://" spellcheck="false" autocomplete="off">${secretUrl(x.url) ? `<button class="btn sm" data-pact="url-show">${urlShown ? t("Hide") : t("Show")}</button>` : ""}`)}
    ${secretUrl(x.url) ? row(t("Test"), testsHtml(x), "st-tests") : ""}
    ${row(t("Page size"), `${n("pw", x.pw, 16, 3840, "W")}${n("ph", x.ph, 16, 2160, "H")}`)}
    ${row(t("Custom CSS"), `<textarea class="field st-css" data-native data-st="css" rows="3" spellcheck="false">${esc(x.css)}</textarea>`)}
    ${place}${size}
    ${row(t("Opacity"), n("opacity", x.opacity, 5, 100, "%"))}
    ${row("", `<button class="btn sm" data-pact="web-reload">${t("Refresh page")}</button><button class="btn sm" data-pact="fit">${t("Fit")}</button><button class="btn sm" data-pact="reset">${t("Reset")}</button>`)}
    <div class="st-none">${t("Shows a web page, such as a Streamlabs or StreamElements widget. For a solid background, use Filters, Colour key.")}</div>`;
  if (x.type === "color") return `${name}${locked}${row(t("Colour"), `<input type="color" class="st-color" data-native data-st="color" value="${x.color}" title="${esc(t("Colour"))}">`)}${place}${size}
    ${row(t("Turn"), n("rot", x.rot, -180, 180, "°"))}${row(t("Opacity"), n("opacity", x.opacity, 5, 100, "%"))}`;
  const media = x.type !== "video" ? "" : row(t("Playback"), `<button class="btn sm${x.loop ? " on" : ""}" data-pact="vid-loop">${t("Loop")}</button>${x.audio === false ? `<span class="st-dim">${t("No sound in this file")}</span>` : `<button class="btn sm${x.sound ? " on" : ""}" data-pact="vid-sound">${t("Sound")}</button>${n("vol", +x.vol.toFixed(2), 0, 150, "%")}`}`)
    + `<div class="st-none">${t("It starts from the beginning when the scene goes live. Its sound is in the mixer.")}</div>`;
  if (x.type === "text") {
    return `${name}${locked}
      ${row(t("Text"), `<input class="field st-tx" data-native data-st="text" value="${esc(x.text)}" maxlength="200" spellcheck="false">`)}
      ${row(t("Font"), `<select class="field" data-st="font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}"${k === x.font ? " selected" : ""}>${esc(f.name)}</option>`).join("")}</select>`)}
      ${row(t("Size"), `${n("size", Math.round(x.size * unit), 4, Math.round(unit / 2), "px")}<input type="color" class="st-color" data-native data-st="color" value="${x.color}" title="${esc(t("Colour"))}">`)}
      ${place}
      ${row(t("Opacity"), n("opacity", x.opacity, 5, 100, "%"))}
      ${row("", `<button class="btn sm${x.shadow ? " on" : ""}" data-pact="txt-shadow">${t("Shadow")}</button><button class="btn sm${x.bg ? " on" : ""}" data-pact="txt-bg">${t("Background")}</button>`)}`;
  }
  if (x.type === "chat" || x.type === "alert") {
    return `${name}${locked}
      ${row(t("Font"), `<select class="field" data-st="font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}"${k === x.font ? " selected" : ""}>${esc(f.name)}</option>`).join("")}</select>`)}
      ${row(t("Text size"), `${n("size", Math.round(x.size * unit), 4, Math.round(unit / 5), "px")}<input type="color" class="st-color" data-native data-st="color" value="${x.color}" title="${esc(t("Colour"))}">`)}
      ${place}${size}
      ${row(t("Opacity"), n("opacity", x.opacity, 5, 100, "%"))}
      ${row("", `<button class="btn sm${x.shadow ? " on" : ""}" data-pact="txt-shadow">${t("Shadow")}</button><button class="btn sm${x.bg ? " on" : ""}" data-pact="txt-bg">${t("Background")}</button>`)}
      ${x.type === "alert" && ext ? row("", `<button class="btn sm" data-pact="x-open" data-id="alerts">${ICON.alert}${t("Alert settings")}</button>`) : ""}
      <div class="st-none">${x.type === "chat" ? t("Shows your Twitch and Kick chat.") : t("Shows follows, subs, gifts, bits and raids.")}</div>`;
  }
  const names = [...new Set([...(devices || []), ...(x.device ? [x.device] : [])])];
  const device = x.type !== "camera" ? "" : row(t("Camera"), `<select class="field" data-st="device"><option value="">${esc(devices ? (names.length ? t("Pick a camera") : t("No camera found")) : t("Looking for cameras…"))}</option>${names.map((d) => `<option${d === x.device ? " selected" : ""}>${esc(d)}</option>`).join("")}</select><button class="btn sm" data-pact="devices">${t("Refresh")}</button>`);
  const kind = x.type !== "screen" ? "" : row(t("Shows"), `<select class="field" data-st="kind">${[["", t("As in Settings, Video ({what})", { what: { monitor: t("Display"), game: t("Game"), window: t("Window") }[kindOf(c)] })], ["monitor", t("Display")], ["game", t("Game")], ["window", t("Window")]].map(([v, l]) => `<option value="${v}"${v === x.kind ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`);
  return `${name}${locked}${kind}${device}${media}${place}${size}
    ${row(t("Turn"), `${n("rot", x.rot, -180, 180, "°")}<button class="btn sm${x.flip ? " on" : ""}" data-pact="flip">${t("Mirror")}</button>`)}
    ${row(t("Crop"), `${n("cl", Math.round(x.crop[0] * 100), 0, 95, t("L"))}${n("ct", Math.round(x.crop[1] * 100), 0, 95, t("T"))}${n("cr", Math.round(x.crop[2] * 100), 0, 95, t("R"))}${n("cb", Math.round(x.crop[3] * 100), 0, 95, t("B"))}`, "st-crop")}
    ${row(t("Opacity"), n("opacity", x.opacity, 5, 100, "%"))}
    ${row("", `<button class="btn sm" data-pact="fit">${t("Fit")}</button><button class="btn sm" data-pact="fill">${t("Fill")}</button><button class="btn sm" data-pact="reset">${t("Reset")}</button>`)}
    ${withVf ? vfHtml(x, n, row) : ""}`;
}
function vfPaneHtml(c, sc) {
  const x = editList(c, sc).find((v) => v.id === sel);
  if (!x) return `<div class="st-none">${t("Click a source to move, size, crop or turn it.")}</div>`;
  if (!x.vf) return `<div class="st-none">${t("This source has no video filters.")}</div>`;
  const row = (label, body, cls = "") => `<div class="st-p"><span>${label}</span><div${cls ? ` class="${cls}"` : ""}>${body}</div></div>`;
  return vfHtml(x, numHtml, row).replace(/<div class="st-vf-h">[\s\S]*?<\/div>/, "");
}
function vfHtml(x, n, row) {
  if (!x.vf) return "";
  const v = x.vf, tog = (act, on, label) => `<button class="btn sm${on ? " on" : ""}" data-pact="${act}">${label}</button>`;
  const cc = row(t("Color correction"), tog("vf-cc", v.cc, v.cc ? t("On") : t("Off")))
    + (!v.cc ? "" : row(t("Brightness"), n("vf-bright", v.bright, -100, 100, "")) + row(t("Contrast"), n("vf-contrast", v.contrast, 0, 200, "%"))
      + row(t("Saturation"), n("vf-sat", v.sat, 0, 300, "%")) + row(t("Gamma"), n("vf-gamma", v.gamma, 10, 300, "%")) + row(t("Hue"), n("vf-hue", v.hue, -180, 180, "°")));
  const lut = row(t("LUT"), v.lut ? `<span class="st-dim st-vf-name" title="${esc(v.lut_name)}">${esc(v.lut_name || t("LUT"))}</span>${n("vf-lut_mix", v.lut_mix, 0, 100, "%")}<button class="btn sm" data-pact="vf-lut-drop">${t("Remove")}</button>`
    : `<button class="btn sm" data-pact="vf-lut-pick">${t("Add a LUT file…")}</button>`);
  const key = row(t("Chroma key"), tog("vf-key", v.key, v.key ? t("On") : t("Off")) + (v.key ? `<input type="color" class="st-color" data-native data-st="vf-key_color" value="${v.key_color}" title="${esc(t("Key color"))}">` : ""))
    + (!v.key ? "" : row(t("Similarity"), n("vf-key_sim", v.key_sim, 1, 100, "%")) + row(t("Smoothness"), n("vf-key_blend", v.key_blend, 0, 100, "%")));
  const note = v.lut || v.key ? `<div class="st-none">${t("The LUT and the chroma key show in the recording and the stream, not on this preview.")}</div>` : "";
  return `<div class="st-vf"><div class="st-vf-h">${ICON.fx}<span>${t("Filters")}</span></div>${cc}${lut}${key}${note}</div>`;
}
function camNoteHtml(c, sc = workScene(c)) {
  const list = sources(c, sc).filter((x) => x.type === "camera" && x.visible && x.device);
  if (!list.length || c.s.preview === false || run.running) return "";
  if (!camAllowed(c)) return `<div class="st-cam-note"><span>${t("Glint is not allowed to show your camera in the preview. The camera still goes out when you go live.")}</span><button class="btn sm" data-pact="cam-allow">${t("Allow camera")}</button></div>`;
  if (list.some((x) => cams[x.id] && cams[x.id].state === "blocked")) return `<div class="st-cam-note"><span>${t("The camera is blocked for Glint. In Windows, open Settings → Privacy & security → Camera and let desktop apps use it, then try again.")}</span><button class="btn sm" data-pact="cam-retry">${t("Try again")}</button></div>`;
  return "";
}
function fitSource(c, x, fill) {
  const { w, h } = canvasOf(c);
  const shape = (shapeOf(c, x) * (1 - x.crop[0] - x.crop[2])) / (1 - x.crop[1] - x.crop[3]), frame = w / h;
  const wide = fill ? shape < frame : shape > frame;
  x.w = wide ? 1 : shape / frame; x.h = wide ? frame / shape : 1;
  x.x = (1 - x.w) / 2; x.y = (1 - x.h) / 2;
}
/** Saves a field of Properties or Filters for the source it was drawn for, which need not be the selected one any more. */
function setProp(c, el) {
  const of = el.closest("[data-of]").dataset, sc = scenesOf(c).find((v) => v.id === of.in), x = sc && editList(c, sc).find((v) => v.id === of.of);
  if (!x) return;
  const { w, h } = canvasOf(c), key = el.dataset.st, v = num(el.value, 0);
  if (key === "device") { x.device = el.value; closeCam(x.id); }
  else if (key === "label") x.label = el.value.trim();
  else if (key === "text") x.text = el.value;
  else if (key === "url") x.url = fullUrl(el.value);
  else if (key === "css") x.css = el.value;
  else if (key === "pw" || key === "ph") x[key] = v;
  else if (key === "font" || key === "color" || key === "kind") x[key] = el.value;
  else if (key === "size") x.size = v / Math.min(w, h);
  else if (key === "x") x.x = v / w; else if (key === "y") x.y = v / h;
  else if (key === "w") x.w = v / w; else if (key === "h") x.h = v / h;
  else if (key.startsWith("vf-") && x.vf) { const k = key.slice(3); x.vf[k] = k === "key_color" ? el.value : v; }
  else if (key === "rot") x.rot = v; else if (key === "opacity") x.opacity = v; else if (key === "strength") x.strength = v; else if (key === "vol") x.vol = v;
  else { const i = ["cl", "ct", "cr", "cb"].indexOf(key); if (i >= 0) x.crop[i] = clamp(v, 0, 95) / 100; }
  sources(c, sc); c.save();
}
/** Of `lines`, the one nearest to `v` within `most`, or null. */
const snapTo = (lines, v, most) => lines.reduce((best, l) => (Math.abs(l - v) < (best == null ? most : Math.abs(best - v)) ? l : best), null);
function pointerDown(e, c, stage) {
  if (e.button || stage.dataset.role !== "edit") return;
  const sc = scenesOf(c).find((v) => v.id === stage.dataset.scene);
  const frame = e.target.closest(".st-sel"), box = frame ? stage.querySelector(".st-src.sel") : e.target.closest(".st-src");
  if (!sc) return;
  if (!box) { if (sel) { sel = ""; c.render(); } return; }
  const x = editList(c, sc).find((v) => v.id === box.dataset.src);
  if (!x) return;
  const dims = canvasOf(c);
  const picked = sel !== x.id;
  sel = x.id;
  for (const b of stage.querySelectorAll(".st-src")) b.classList.toggle("sel", b === box);
  if (!frame) {
    for (const el of stage.querySelectorAll(".st-sel")) el.remove();
    stage.insertAdjacentHTML("beforeend", selHtml(x));
  }
  e.preventDefault();
  if (x.locked) { if (picked) c.render(); return; }
  const r = stage.getBoundingClientRect(), SW = r.width, SH = r.height;
  const [hx, hy] = (e.target.dataset.h || "").split(",").map(Number), sizing = e.target.dataset.h != null;
  const a = (x.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const w0 = x.w * SW, h0 = x.h * SH, cx0 = x.x * SW + w0 / 2, cy0 = x.y * SH + h0 / 2, x0 = x.x, y0 = x.y, crop0 = [...x.crop], size0 = x.size;
  const fullW = w0 / (1 - crop0[0] - crop0[2]), fullH = h0 / (1 - crop0[1] - crop0[3]);
  const L = x.flip ? 2 : 0, R = x.flip ? 0 : 2, T = x.vflip ? 3 : 1, B = x.vflip ? 1 : 3;
  const fixed = x.type === "text", others = editList(c, sc).filter((o) => o.id !== x.id && o.visible && !o.rot);
  const linesX = [0, 1, ...others.flatMap((o) => [o.x, o.x + o.w])], linesY = [0, 1, ...others.flatMap((o) => [o.y, o.y + o.h])];
  let moved = false;
  const move = (ev) => {
    if (!ev.buttons) { up(); return; }
    const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
    if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    moved = true;
    if (!sizing) {
      let nx = x0 + dx / SW, ny = y0 + dy / SH;
      if (!x.rot && !ev.shiftKey) {
        nx = snapTo([(1 - x.w) / 2, ...linesX, ...linesX.map((l) => l - x.w)], nx, 6 / SW) ?? nx;
        ny = snapTo([(1 - x.h) / 2, ...linesY, ...linesY.map((l) => l - x.h)], ny, 6 / SH) ?? ny;
      }
      x.x = nx; x.y = ny;
    } else {
      const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
      let w = Math.max(8, w0 + hx * lx), h = Math.max(8, h0 + hy * ly);
      if (ev.altKey && x.type !== "blur" && !fixed) {
        const k = [...crop0];
        if (hx) { const side = hx > 0 ? R : L, other = hx > 0 ? L : R; w = Math.min(w, fullW * (1 - crop0[other])); k[side] = clamp(1 - crop0[other] - w / fullW, 0, 0.95); }
        if (hy) { const side = hy > 0 ? B : T, other = hy > 0 ? T : B; h = Math.min(h, fullH * (1 - crop0[other])); k[side] = clamp(1 - crop0[other] - h / fullH, 0, 0.95); }
        x.crop = k;
      } else {
        const both = fixed || (hx && hy && !ev.shiftKey && x.type !== "blur");
        if (both) {
          const s = !hy ? w / w0 : !hx ? h / h0 : Math.abs(w / w0 - 1) > Math.abs(h / h0 - 1) ? w / w0 : h / h0;
          w = w0 * s; h = h0 * s;
          if (fixed) x.size = clamp(size0 * s, 0.01, 0.5);
        }
        if (!fixed && !x.rot && !ev.ctrlKey) {
          const l0 = x0 * SW, t0 = y0 * SH, toX = hx && snapTo(linesX.map((l) => l * SW), hx > 0 ? l0 + w : l0 + w0 - w, 6), toY = hy && snapTo(linesY.map((l) => l * SH), hy > 0 ? t0 + h : t0 + h0 - h, 6);
          const sw = hx && toX != null ? Math.max(8, hx > 0 ? toX - l0 : l0 + w0 - toX) : 0, sh = hy && toY != null ? Math.max(8, hy > 0 ? toY - t0 : t0 + h0 - toY) : 0;
          if (both && sw) { h *= sw / w; w = sw; } else if (both && sh) { w *= sh / h; h = sh; }
          else { w = sw || w; h = sh || h; }
        }
      }
      const ox = (hx * (w - w0)) / 2, oy = (hy * (h - h0)) / 2;
      const cx = cx0 + ox * cos - oy * sin, cy = cy0 + ox * sin + oy * cos;
      x.w = w / SW; x.h = h / SH; x.x = (cx - w / 2) / SW; x.y = (cy - h / 2) / SH;
    }
    selMove(stage, x);
    const pic = box.querySelector("img, canvas, video");
    if (pic) pic.style.cssText = picStyle(x);
    const txt = box.querySelector(".st-tval");
    if (txt) txt.style.cssText = textStyle(c, x, dims);
    const web = box.querySelector("iframe.st-webpg");
    if (web) web.dataset.crop = x.crop.join();
    webFit(box);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (moved) { sources(c, sc); c.save(); }
    // A click, not a drag, on the selected source picks what is seen there.
    const seen = !moved && frame && !sizing && document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest(".st-src:not(.locked)")).find((el) => el && stage.contains(el));
    if (seen) sel = seen.dataset.src;
    if (moved || picked || (seen && seen !== box)) c.render();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
/** The arrow keys move the selected source by one pixel, with Shift by ten. Saved once they are let go: each save while live starts a new picture. */
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
let nudged = 0;
function nudge(e) {
  const way = ARROWS[e.key], stage = way && sel && document.querySelector('.st-stage[data-role="edit"]');
  if (!stage || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || !stage.checkVisibility()) return;
  if (e.target.closest && e.target.closest("input, textarea, select, [contenteditable], [role=menu], [role=listbox]")) return;
  if (document.querySelector(".st-modal, .st-srcmenu, #modal:not([hidden]), #confirm:not([hidden]), #menu:not([hidden])")) return;
  const c = ctx, sc = scenesOf(c).find((v) => v.id === stage.dataset.scene), x = sc && editList(c, sc).find((v) => v.id === sel);
  if (!x || x.locked) return;
  const { w, h } = canvasOf(c), by = e.shiftKey ? 10 : 1;
  e.preventDefault();
  clearTimeout(nudged); nudged = -1;
  x.x = clamp(x.x + (way[0] * by) / w, -4, 4); x.y = clamp(x.y + (way[1] * by) / h, -4, 4);
  selMove(stage, x);
}
const nudgeDone = (wait) => { if (!nudged) return; clearTimeout(nudged); nudged = setTimeout(() => { nudged = 0; ctx.save(); ctx.render(); }, wait); };
document.addEventListener("keydown", nudge);
document.addEventListener("keyup", (e) => { if (ARROWS[e.key]) nudgeDone(250); });
window.addEventListener("blur", () => nudgeDone(0));
function webFit(root) {
  for (const f of root.querySelectorAll("iframe.st-webpg")) {
    const box = f.parentNode, [l, tp, r, b] = f.dataset.crop.split(",").map(Number), kx = box.clientWidth / +f.dataset.pw / (1 - l - r), ky = box.clientHeight / +f.dataset.ph / (1 - tp - b);
    const flip = box.classList.contains("flip"), vflip = box.classList.contains("vflip");
    f.style.transform = `scale(${flip ? -kx : kx}, ${vflip ? -ky : ky}) translate(${flip ? (r - 1) * 100 : -l * 100}%, ${vflip ? (b - 1) * 100 : -tp * 100}%)`;
  }
}
function after(c, root) {
  srcMenuAfter(c, root);
  webFit(root);
  root.addEventListener("change", (e) => {
    const el = e.target;
    if (el.closest("[data-st]") && el.closest(".st-studio, .st-obs")) {
      e.stopPropagation();
      if (setting) return;
      setProp(c, el.closest("[data-st]"));
      setting = true;
      try { c.render(); } finally { setting = false; }
      return;
    }
    if (el.matches("[data-studio]")) return studioSet(c, el);
  });
  root.addEventListener("input", (e) => { if (e.target.matches('[data-st="url"]')) e.target.type = urlType(e.target.value); });
  for (const stage of root.querySelectorAll(".st-stage")) stage.addEventListener("pointerdown", (e) => pointerDown(e, c, stage));
  if (studio) studioAfter(c, root);
  if (root.querySelector(".st-stage")) feed(c);
}
async function addImages(c, paths, at, sc = workScene(c)) {
  let added = 0, step = 0;
  for (const path of paths.slice(0, 8)) {
    if (VIDEO_RE.test(path)) { if (await addVideo(c, path, at, sc, step)) { added++; step += 0.03; } continue; }
    if (!/\.(png|jpe?g|gif)$/i.test(path)) { c.flash(t("Only PNG, JPEG and GIF pictures and MP4, MKV, MOV, WebM and AVI videos can be added"), true); continue; }
    let kept;
    try { kept = await c.files.keep(path); } catch (e) { c.fail(e); continue; }
    const size = await new Promise((done) => { const im = new Image(); im.onload = () => done({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => done(null); im.src = c.fileSrc(kept.path); });
    if (!size || !size.w || !size.h) { c.files.drop(kept.path).catch(() => {}); c.flash(t("{name} could not be opened as a picture", { name: kept.name }), true); continue; }
    const { w, h } = sizeOf(c);
    const k = Math.min(1, (w * 0.5) / size.w, (h * 0.5) / size.h), sw = (size.w * k) / w, sh = (size.h * k) / h;
    const mid = at || { x: 0.5, y: 0.5 };
    const src = { id: rid("img"), type: "image", file: kept.path, name: kept.name, aw: size.w, ah: size.h, x: clamp(mid.x - sw / 2 + step, 0, 1 - sw), y: clamp(mid.y - sh / 2 + step, 0, 1 - sh), w: sw, h: sh, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
    sources(c, sc).push(src); sel = src.id; added++; step += 0.03;
  }
  if (added) { sources(c, sc); c.save(); c.render(); }
}
async function addVideo(c, path, at, sc, step = 0) {
  let info;
  try { info = await c.invoke("editor_media_info", { path }); } catch (e) { c.flash(`${t("{name} could not be opened as a video", { name: path.split(/[\\/]/).pop() })} ${String(e.message || e)}`, true); return false; }
  if (!info || info.kind !== "video" || !info.width || !info.height) { c.flash(t("{name} could not be opened as a video", { name: path.split(/[\\/]/).pop() }), true); return false; }
  const { w, h } = sizeOf(c);
  const k = Math.min(1, (w * 0.5) / info.width, (h * 0.5) / info.height), sw = (info.width * k) / w, sh = (info.height * k) / h;
  const mid = at || { x: 0.5, y: 0.5 };
  const src = { id: rid("vid"), type: "video", file: path, name: path.split(/[\\/]/).pop(), aw: info.width, ah: info.height, duration: info.duration, audio: !!info.audio, sound: !!info.audio, loop: true, vol: 100,
    x: clamp(mid.x - sw / 2 + step, 0, 1 - sw), y: clamp(mid.y - sh / 2 + step, 0, 1 - sh), w: sw, h: sh, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
  sources(c, sc).push(src); sel = src.id;
  return true;
}
function onDrop(paths, point, c) {
  const scenes = paths.find((p) => /\.(overlay|json)$/i.test(p));
  if (scenes) { importScenes(c, scenes).catch(c.fail); return; }
  const stage = document.querySelector('.st-stage[data-role="edit"]');
  if (!stage) return;
  const r = stage.getBoundingClientRect(), sc = scenesOf(c).find((v) => v.id === stage.dataset.scene);
  const inside = point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom;
  addImages(c, paths, inside ? { x: (point.x - r.left) / r.width, y: (point.y - r.top) / r.height } : null, sc);
}
function dropUnused(c, file) {
  if (file && ![...scenesOf(c), ...setsOf(c).flatMap((x) => x.scenes), { sources: [clipboard.source, removed && removed.x].filter(Boolean) }].some((sc) => (sc.sources || []).some((v) => v.file === file || (v.vf && v.vf.lut === file)))) c.files.drop(file).catch(() => {});
}

/** The source that was removed last: it can come back for a minute, and its files stay as long. */
let removed = null;
function removeSource(c, inScene, id) {
  const sc = scenesOf(c).find((v) => v.id === inScene), at = sc ? sources(c, sc).findIndex((v) => v.id === id) : -1;
  if (at < 0) return;
  removedGone(c);
  const [x] = sc.sources.splice(at, 1);
  closeCam(x.id);
  if (sel === x.id) sel = "";
  removed = { x, at, in: sc.id, timer: setTimeout(() => removedGone(c), 60000) };
  c.save(); c.render();
}
function removedGone(c) {
  if (!removed) return;
  const { x, timer } = removed;
  clearTimeout(timer);
  removed = null;
  dropUnused(c, x.file);
  if (x.vf && x.vf.lut) dropUnused(c, x.vf.lut);
}
function removedBack(e) {
  if (!removed || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== "KeyZ" || e.target.closest?.("input:not([type=range], [type=checkbox]), textarea, [contenteditable]")) return;
  const { x, at, in: inScene, timer } = removed, sc = scenesOf(ctx).find((v) => v.id === inScene);
  if (!document.querySelector(".st-studio, .st-obs") || !sc || (["screen", "chat", "alert"].includes(x.type) && sources(ctx, sc).some((v) => v.type === x.type))) return;
  e.preventDefault();
  clearTimeout(timer);
  removed = null;
  sc.sources.splice(at, 0, x);
  ctx.save(); ctx.render();
}
document.addEventListener("keydown", removedBack);
window.addEventListener("beforeunload", () => removedGone(ctx));

/* ---------- widgets of Streamlabs and StreamElements ----------
   Each is a web page, shown as it is. Its address is as good as a password. */
const WIDGETS = [
  ["alert-box", "Alert box", 800, 600, "top"], ["chat-box", "Chat box", 600, 600, "left"], ["event-list", "Event list", 600, 600, "topright"], ["tip-jar", "Tip jar", 600, 600, "right"],
  ["donation-goal", "Tip goal", 600, 200, "bottom"], ["follower-goal", "Follower goal", 600, 200, "bottom"], ["sub-goal", "Subscriber goal", 600, 200, "bottom"], ["bit-goal", "Bit goal", 600, 200, "bottom"], ["super-chat-goal", "Super Chat goal", 600, 200, "bottom"], ["streamlabs-charity-donation-goal", "Charity goal", 600, 200, "bottom"],
  ["donation-ticker", "Tip ticker", 600, 200, "bottomright"], ["streamboss", "Stream boss", 600, 200, "bottom"], ["sponsor-banner", "Sponsor banner", 600, 200, "bottom"], ["viewer-count", "Viewer count", 600, 200, "bottom"], ["wheel", "Wheel", 600, 800, "bottom"], ["end-credits", "Credits", 1280, 720, "middle"],
  ["custom-widget", "Custom widget", 400, 750, "top"], ["media", "Media share", 800, 600, "middle"], ["poll", "Poll", 800, 400, "middle"], ["emote-wall", "Emote wall", 1280, 720, "topleft"], ["chat-highlight", "Chat highlight", 600, 300, "bottom"], ["game-pulse", "Game Pulse", 600, 200, "topleft"],
];
/** The numbers a theme file has for them. */
const WIDGET_NO = { 0: "alert-box", 1: "donation-goal", 2: "follower-goal", 3: "follower-goal", 4: "bit-goal", 5: "donation-ticker", 6: "chat-box", 7: "event-list", 8: "tip-jar", 9: "viewer-count", 10: "streamboss", 11: "end-credits", 12: "wheel", 13: "sponsor-banner", 14: "media", 15: "sub-goal", 18: "streamlabs-charity-donation-goal", 19: "poll", 20: "emote-wall", 21: "chat-highlight", 22: "super-chat-goal", 24: "custom-widget", 25: "game-pulse" };
const secretUrl = (url) => { try { return /(^|\.)(streamlabs|streamelements)\.com\.?$/.test(new URL(url).hostname); } catch { return false; } };
const fullUrl = (text) => { const u = text.trim(); return !u || /^https?:\/\//i.test(u) ? u : `https://${u}`; };
const urlType = (text) => (secretUrl(fullUrl(text)) && urlShown !== sel ? "password" : "text");
/** What a pasted address shows: { url, name, w, h, at }, or { url, why }. */
function widgetOf(text) {
  const url = String(text).trim();
  let u;
  try { u = new URL(url); } catch { return { url, why: t("This is not a web address") }; }
  const host = u.hostname.toLowerCase().replace(/^www\./, ""), parts = u.pathname.split("/").filter(Boolean);
  if (u.protocol !== "https:" || !/^(streamlabs|streamelements)\.com$/.test(host)) return { url, why: t("Only Streamlabs and StreamElements widgets go here. Use Browser for other pages") };
  if (host === "streamelements.com") {
    if (parts[0] !== "overlay" || parts.length !== 3 || parts[2] === "editor") return { url, why: t("This is not an overlay's link. In StreamElements, use Copy link on the overlay") };
    return { url, name: "StreamElements", w: 1920, h: 1080, at: "full" };
  }
  const kind = parts[0] === "widgets" ? parts[1] : parts[0], had = WIDGETS.find((x) => x[0] === kind);
  if (!["widgets", "alert-box"].includes(parts[0]) || !(u.searchParams.get("token") || parts.length > (parts[0] === "widgets" ? 2 : 1))) return { url, why: t("This is not a widget's link. In Streamlabs, use Copy next to Widget URL") };
  return had ? { url, name: t(had[1]), w: had[2], h: had[3], at: had[4] } : { url, name: "Streamlabs", w: 800, h: 600, at: "middle" };
}
/** A page of that many pixels, as large as on a 1920x1080 canvas, at its usual place. */
function widgetBox(c, at, w, h) {
  const size = canvasOf(c), k = Math.min(size.w / 1920, size.h / 1080), bw = Math.min(1, (w * k) / size.w), bh = Math.min(1, (h * k) / size.h);
  return { w: bw, h: bh, x: /left/.test(at) ? 0 : /right/.test(at) ? 1 - bw : at === "full" ? 0 : (1 - bw) / 2, y: /top/.test(at) ? 0 : /bottom/.test(at) ? 1 - bh : at === "full" ? 0 : (1 - bh) / 2 };
}
const webSource = (o) => ({ id: rid("web"), type: "web", url: "", pw: 800, ph: 600, css: WEB_CSS, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true, label: "", ...o });
let widgetText = "";
const widgetLinks = () => [...new Set(widgetText.split(/\s+/).filter(Boolean))].slice(0, 20).map(widgetOf);
const widgetListHtml = () => widgetLinks().map((x) => `<div class="st-wid${x.why ? " bad" : ""}">${ICON.web}<span>${esc(x.why || x.name)}</span>${x.why ? "" : `<em>${x.w} × ${x.h}</em>`}</div>`).join("");
/** The widgets that are in the scene already, each with its test. */
function widgetsHereHtml() {
  const list = sources(ctx, workScene(ctx)).filter((x) => x.type === "web" && secretUrl(x.url)), can = list.filter((x) => testWay(x) !== "away");
  if (!list.length) return "";
  return `<div class="st-wid-here"><div class="st-wid-h"><b>${t("In this scene")}</b>${can.length > 1 ? `<button class="btn sm" data-pact="wid-test">${t("Test all")}</button>` : ""}</div>${list.map((x) => `<div class="st-wid">${ICON.web}<span>${esc(nameOf(x))}</span><button class="btn sm" data-pact="wid-test" data-wid="${esc(x.id)}">${testWay(x) === "away" ? t(/streamelements/i.test(x.url) ? "Test in StreamElements" : "Test in Streamlabs") : t("Test")}</button></div>`).join("")}</div>`;
}
function widgetWinHtml() {
  const n = widgetLinks().filter((x) => !x.why).length;
  return modalHtml("st-wid-dlg", t("Streamlabs and StreamElements"), `<div class="st-wid-b"><p class="st-dim">${t("Paste one or more widget links, one on each line. They stay hidden, because anyone who has one can use your widget.")}</p>
    <textarea class="field st-wid-in" data-native data-wid-in rows="4" spellcheck="false" autocomplete="off" placeholder="https://streamlabs.com/alert-box/…">${esc(widgetText)}</textarea><div class="st-wid-list">${widgetListHtml()}</div>${widgetsHereHtml()}
    <p class="st-dim">${t("Themes and OBS scenes: drop a .overlay or .json file on the preview.")}</p></div>`,
    `<div class="st-dlg-f"><button class="btn" data-pact="wid-import">${t("Import a file…")}</button><span class="st-grow"></span><button class="btn" data-pact="rp-close">${t("Cancel")}</button><button class="btn primary" data-pact="wid-take"${n ? "" : " disabled"}>${n > 1 ? t("Add {n}", { n }) : t("Add")}</button></div>`);
}
function widgetsTake(c, sc) {
  const list = sources(c, sc), n = {};
  for (const x of widgetLinks().filter((v) => !v.why)) {
    const box = widgetBox(c, x.at, x.w, x.h), off = (n[x.at] = (n[x.at] || 0) + 1) - 1;
    const src = webSource({ url: x.url, label: x.name, pw: x.w, ph: x.h, ...box, y: clamp(box.y + (/bottom/.test(x.at) ? -off : off) * (box.h + 0.01), 0, 1 - box.h) });
    list.push(src); sel = src.id;
  }
  widgetText = ""; rpPane = "";
}
/* A test plays in the widget itself: Glint hands its page what Streamlabs would send (widgettest.js). */
const TESTS = [["follow", "Follow"], ["subscription", "Subscription"], ["donation", "Tip"], ["bits", "Bits"], ["raid", "Raid"], ["superchat", "Super Chat"]];
/** These show a sample of their own instead, and these can only be tried on Streamlabs' site. */
const TEST_SAMPLE = ["chat-box", "end-credits", "donation-ticker", "viewer-count", "emote-wall"], TEST_AWAY = ["poll", "media", "sponsor-banner", "game-pulse", "chat-highlight"], SAMPLE_MS = 15000;
const widgetKind = (url) => { try { const u = new URL(url), p = u.pathname.split("/").filter(Boolean); return /(^|\.)streamlabs\.com$/.test(u.hostname) ? (p[0] === "widgets" ? p[1] : p[0]) || "" : ""; } catch { return ""; } };
const testWay = (x) => { const kind = widgetKind(x.url); return !kind || TEST_AWAY.includes(kind) ? "away" : TEST_SAMPLE.includes(kind) ? "sample" : "event"; };
function testEvent(kind) {
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36), who = { name: "Glint", from: "Glint", isTest: true, priority: 10, emotes: null, _id: id }, text = t("This is a test");
  const money = { amount: "5.00", formatted_amount: "$5.00", formattedAmount: "$5.00", currency: "USD" };
  const more = { follow: { id, created_at: new Date().toISOString().slice(0, 19).replace("T", " ") }, subscription: { months: 3, message: text, sub_plan: "1000", sub_plan_name: "Tier 1", sub_type: "resub" }, donation: { id, ...money, message: text, from_user_id: null },
    bits: { id, amount: "100", message: `cheer100 ${text}` }, raid: { raiders: 25 }, superchat: { id, ...money, amount: "5000000", displayString: "$5.00", comment: text, message: text } }[kind];
  return { type: kind, message: [{ ...who, ...more }], event_id: `evt_${id}`, ...(kind === "donation" ? {} : { for: kind === "superchat" ? "youtube_account" : "twitch_account" }) };
}
const testsHtml = (x) => { const way = testWay(x), b = (kind, label) => `<button class="btn sm" data-pact="wid-test" data-wid="${esc(x.id)}" data-kind="${kind}">${t(label)}</button>`;
  return way === "event" ? TESTS.map(([kind, label]) => b(kind, label)).join("") : way === "sample" ? b("sample", "Show a sample") : b("away", /streamelements/i.test(x.url) ? "Test in StreamElements" : "Test in Streamlabs"); };
const testAsks = new Map();
window.addEventListener("message", (e) => {
  const { id, said } = (e.data && e.data.glintWidgetSaid) || {}, x = testAsks.get(id);
  if (!x || !/(^|\.)streamlabs\.com$/.test(new URL(e.origin).hostname)) return;
  testAsks.delete(id);
  testSaid(x, said);
});
function testSaid(x, said) {
  const why = { dead: t("{name}: this link is no longer valid. Copy it again in Streamlabs", { name: x }), offline: t("{name} is not connected to Streamlabs yet. Try again in a moment", { name: x }), still: t("{name} did not move. It may be set not to show this", { name: x }) }[said];
  if (why) ctx.flash(why, true);
}
/** Plays a test in each of `list`, on the preview and in what is recorded or streamed. */
async function widgetTest(c, list, kind) {
  const here = list.filter((x) => testWay(x) !== "away");
  if (!here.length) return void c.open(testPage(list[0].url)).catch(c.fail);
  if (run.running && !(run.live && run.live.idle) && (await c.confirm({ title: t("Test"), text: t("You are live. Your viewers will see and hear the test."), ok: t("Test"), cancel: t("Cancel") })) !== "yes") return;
  let seen = 0;
  for (const x of here) {
    const id = rid("test"), ask = testWay(x) === "sample" ? { sample: SAMPLE_MS } : { event: testEvent(TESTS.some(([k]) => k === kind) ? kind : "follow") };
    const pages = [...document.querySelectorAll(`.st-stage .st-src[data-src="${CSS.escape(x.id)}"] iframe.st-webpg`)];
    if (pages.length) { testAsks.set(id, nameOf(x)); setTimeout(() => testAsks.delete(id), 20000); }
    // Streamlabs sends www and http on to this address, and the browser hands a message only to the page it is for.
    pages.forEach((f, i) => f.contentWindow.postMessage({ glintWidgetTest: { ...ask, id: i ? "" : id } }, "https://streamlabs.com"));
    const out = webOpen.has(x.id) && webOpen.get(x.id).hwnd;
    if (out) c.invoke("web_source_test", { id: x.id, ask }).then((said) => { if (!pages.length || said !== "sent") testSaid(nameOf(x), said); }).catch(c.fail);
    if (pages.length || out) seen++;
  }
  if (!seen) c.flash(t("Switch the preview and the widget on to see its test"), true);
}
const testPage = (url) => (/streamelements\.com/i.test(url) ? "https://streamelements.com/dashboard/overlays" : "https://streamlabs.com/dashboard#/alertbox");

/* ---------- scenes from Streamlabs themes and OBS ---------- */
const FONT_NAMES = { "segoe ui": "segoe", arial: "arial", impact: "impact", consolas: "consolas", georgia: "georgia" };
const colourOf = (n) => `#${[n & 255, (n >> 8) & 255, (n >> 16) & 255].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const pictureSize = (c, path) => new Promise((done) => { const im = new Image(); im.onload = () => done({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => done(null); im.src = c.fileSrc(path); });
/** Where an item ends up: `at` is its anchor, `size` the picture's own, `k` its scale, all in the pixels of `canvas`. Glint turns a source around its middle, OBS around the anchor. */
function placeOf(it, size, canvas) {
  const [l, top, r, b] = it.crop, sw = Math.max(1, size.w - l - r), sh = Math.max(1, size.h - top - b), cut = [...it.crop];
  // Below 0 for a mirrored one: OBS draws it from its anchor to the other side. In a box it stays where it is.
  let box = [sw * it.kx, sh * it.ky], mid = [box[0] / 2, box[1] / 2], [w, h] = box.map(Math.abs);
  const side = (align, room) => [align & 1 ? 0 : align & 2 ? room[0] : room[0] / 2, align & 4 ? 0 : align & 8 ? room[1] : room[1] / 2];
  if (it.bounds) {
    const { type, align } = it.bounds;
    box = [it.bounds.w, it.bounds.h];
    const kw = box[0] / sw, kh = box[1] / sh, k = { 2: Math.min(kw, kh), 3: Math.max(kw, kh), 4: kw, 5: kh, 6: Math.min(kw, kh, Math.max(Math.abs(it.kx), Math.abs(it.ky))) }[type];
    [w, h] = type === 1 ? box : [sw * k, sh * k];
    if (it.bounds.crop && type >= 3 && type <= 5) {
      const over = [Math.max(0, w - box[0]) / k, Math.max(0, h - box[1]) / k], first = side(align, over);
      [it.kx, it.ky].forEach((way, i) => { const near = way < 0 ? over[i] - first[i] : first[i]; cut[i] += near; cut[i + 2] += over[i] - near; });
      w -= over[0] * k; h -= over[1] * k;
    }
    const shift = side(align, [box[0] - w, box[1] - h]);
    mid = [shift[0] + w / 2, shift[1] + h / 2];
  }
  const [ax, ay] = side(it.align, box), a = (it.rot * Math.PI) / 180, dx = mid[0] - ax, dy = mid[1] - ay;
  const mx = it.x + dx * Math.cos(a) - dy * Math.sin(a), my = it.y + dx * Math.sin(a) + dy * Math.cos(a);
  return { x: (mx - w / 2) / canvas.w, y: (my - h / 2) / canvas.h, w: w / canvas.w, h: h / canvas.h, rot: Math.round(((it.rot + 180) % 360 + 360) % 360 - 180), flip: it.kx < 0, vflip: it.ky < 0,
    crop: [cut[0] / size.w, cut[1] / size.h, cut[2] / size.w, cut[3] / size.h], visible: it.visible, locked: it.locked, opacity: 100 };
}
const ITEM = { x: 0, y: 0, kx: 1, ky: 1, rot: 0, crop: [0, 0, 0, 0], align: 5, bounds: null, visible: true, locked: false };

/** A scene can show itself: this many items are read from a file, however they are nested. */
const MOST_ITEMS = 10000;
/** Everything both formats have in common, as [{ name, items: [{ ...ITEM, name, kind, ... }] }], first item at the bottom. */
function readObs(cfg, files, say) {
  let room = MOST_ITEMS;
  const all = [...(cfg.sources || []), ...(cfg.groups || [])].filter((x) => x && typeof x === "object"), byId = new Map(all.map((x) => [x.uuid, x])), byName = new Map(all.map((x) => [x.name, x]));
  const res = cfg.resolution || {}, canvas = { w: num(res.x, 1920) || 1920, h: num(res.y, 1080) || 1080 };
  const sizeIn = (text) => { const m = /^(\d+)x(\d+)$/.exec(text || ""); return m && +m[1] && +m[2] ? { w: +m[1], h: +m[2] } : null; };
  const of = (it) => (it.source_uuid && byId.get(it.source_uuid)) || byName.get(it.name);
  const itemOf = (it) => {
    const p = it.pos || (it.pos_rel ? { x: (it.pos_rel.x * canvas.h + canvas.w) / 2, y: (it.pos_rel.y * canvas.h + canvas.h) / 2 } : {}), k = it.scale || it.scale_rel || {}, type = +it.bounds_type || 0;
    return { ...ITEM, name: String(it.name || ""), x: num(p.x, 0), y: num(p.y, 0), kx: num(k.x, 1), ky: num(k.y, 1), rot: num(it.rot, 0), align: num(it.align, 5), visible: it.visible !== false, locked: !!it.locked,
      crop: [num(it.crop_left, 0), num(it.crop_top, 0), num(it.crop_right, 0), num(it.crop_bottom, 0)], bounds: type && it.bounds ? { type, w: num(it.bounds.x, 0), h: num(it.bounds.y, 0), align: num(it.bounds_align, 0), crop: !!it.bounds_crop } : null };
  };
  const what = (src, scene, deep) => {
    const s = src.settings || {}, id = String(src.id || ""), name = src.name;
    for (const f of src.filters || []) if (f && f.enabled !== false) say(scene, name, t("The filter \"{filter}\" was left out. Set it again under Filters", { filter: f.name || f.id }));
    if (id === "scene" || id === "group") return { kind: "scene", group: id === "group", size: id === "group" ? { w: num(s.cx, canvas.w), h: num(s.cy, canvas.h) } : canvas, items: deep > 4 ? [] : itemsOf(src, scene, deep + 1) };
    if (id === "image_source") return { kind: "file", path: s.file, there: files[s.file] };
    if (id === "slideshow") { const first = ((s.files || [])[0] || {}).value; say(scene, name, t("Only the first picture of the slideshow was brought over")); return { kind: "file", path: first, there: files[first] }; }
    if (id === "ffmpeg_source" && s.is_local_file !== false) return { kind: "file", path: s.local_file, there: files[s.local_file], loop: !!s.looping, vol: src.muted ? 0 : num(src.volume, 1) };
    if (id === "browser_source") return s.is_local_file ? { why: t("It shows a file from the PC. Glint shows web addresses") } : { kind: "web", url: s.url, w: num(s.width, 800), h: num(s.height, 600), css: s.css };
    if (id === "color_source") { const v3 = /_v[23]$/.test(src.versioned_id || ""), n = num(s.color, 0xffffffff); return { kind: "color", color: colourOf(n), opacity: Math.round((((n >>> 24) & 255) / 255) * 100), size: { w: num(s.width, v3 ? 1920 : 400), h: num(s.height, v3 ? 1080 : 400) } }; }
    if (id.startsWith("text_")) { const f = s.font || {}; return s.read_from_file ? { why: t("Its text comes from a file") } : { kind: "text", text: s.text, face: f.face, bold: !!(f.flags & 1) || /bold/i.test(f.style || ""), px: num(f.size, /_v[23]$/.test(src.versioned_id || "") ? 256 : 36), color: colourOf(num(s.color, 0xffffff)), opacity: num(s.opacity, 100), bg: num(s.bk_opacity, 0) > 0 }; }
    if (["monitor_capture", "game_capture", "window_capture"].includes(id)) return { kind: "screen", shows: { monitor_capture: "monitor", game_capture: "game", window_capture: "window" }[id], monitor: s.monitor_id };
    if (id === "dshow_input") return { kind: "camera", size: sizeIn(+s.res_type === 1 ? s.resolution : s.last_resolution), device: String(s.video_device_id || "").split(":")[0].replace(/#3A/g, ":").replace(/#22/g, "#") };
    if (/^wasapi_/.test(id)) return { why: t("Sound devices are set in Glint's mixer") };
    if (id === "vlc_source") return { why: t("Glint has no playlists") };
    return { why: t("Glint has no source of this kind ({kind})", { kind: id || "?" }) };
  };
  const itemsOf = (src, scene, deep) => (room > 0 ? (src.settings || {}).items || [] : []).filter((it) => it && !it.group_item_backup && room-- > 0).map((it) => {
    const from = of(it);
    if (it.blend_type && it.blend_type !== "normal") say(scene, it.name, t("Its blending mode was left out"));
    if ((it.show_transition || {}).id || (it.hide_transition || {}).id) say(scene, it.name, t("Its show and hide transitions were left out"));
    return { ...itemOf(it), ...(from ? what(from, scene, deep) : { why: t("The file does not say what it is") }) };
  });
  const order = (cfg.scene_order || []).map((x) => x.name), scenes = (cfg.sources || []).filter((x) => x && x.id === "scene").sort((a, b) => (order.indexOf(a.name) + 1 || 1e3) - (order.indexOf(b.name) + 1 || 1e3));
  const main = scenes.filter((x) => !x.canvas_uuid || !cfg.canvases || x.canvas_uuid === (scenes[0] || {}).canvas_uuid);
  for (const x of scenes) if (!main.includes(x)) say(x.name, "", t("It belongs to another canvas"));
  for (const x of main) for (const f of x.filters || []) if (f && f.enabled !== false) say(x.name, x.name, t("The filter \"{filter}\" was left out. Set it again under Filters", { filter: f.name || f.id }));
  for (const k of Object.keys(cfg)) if (/^(Desktop|Aux)AudioDevice\d$/.test(k)) say("", (cfg[k] || {}).name || k, t("Sound devices are set in Glint's mixer"));
  const fades = (cfg.transitions || []).find((x) => x && x.name === cfg.current_transition), tr = fades ? fades.id : /fade/i.test(cfg.current_transition || "") ? "fade_transition" : "cut_transition";
  return { canvas, scenes: main.map((x) => ({ name: x.name, items: itemsOf(x, x.name, 0) })), transition: tr, ms: num(cfg.transition_duration, 0) };
}
function readTheme(cfg, files, say) {
  let room = MOST_ITEMS;
  const nodes = (n) => (Array.isArray(n) ? n : n && Array.isArray(n.items) ? n.items : []), canvas = { w: 1920, h: 1080 }, list = nodes(cfg.scenes);
  const byId = new Map(list.map((s) => [s.sceneId, s]));
  const what = (x, scene, deep) => {
    const n = x.content || {}, d = n.data || n, s = d.settings || {}, type = n.nodeType, file = (f) => ({ kind: "file", path: f, there: files[f] });
    for (const f of nodes(x.filters && (x.filters.items ? x.filters : x.filters.data))) say(scene, x.name, t("The filter \"{filter}\" was left out. Set it again under Filters", { filter: f.name || f.type }));
    if (type === "ImageNode") return file(d.filename);
    if (type === "VideoNode") return { ...file(d.filename), loop: s.looping !== false, vol: x.mixerHidden ? 0 : 1 };
    if (type === "IconLibraryNode") return file(Object.keys(files).filter((k) => k.startsWith(`${d.folder}/`)).sort()[0]);
    if (type === "TextNode") { const f = s.font || {}; return { kind: "text", text: s.text, face: f.face, bold: !!(f.flags & 1) || /bold/i.test(f.style || ""), px: num(f.size, 256), color: colourOf(num(s.color, 0xffffff)), opacity: num(s.opacity, 100), bg: num(s.bk_opacity, 0) > 0 }; }
    if (type === "WidgetNode") { const w = WIDGETS.find((v) => v[0] === WIDGET_NO[d.type]); if (!w) return { why: t("Streamlabs no longer has this widget") }; say(scene, x.name, t("A theme does not hold widget links. Paste yours in its Properties")); return { kind: "web", url: "", label: t(w[1]), w: num(s.width, w[2]), h: num(s.height, w[3]), css: s.css }; }
    if (type === "SmartBrowserNode") { say(scene, x.name, t("A theme does not hold widget links. Paste yours in its Properties")); return { kind: "web", url: "", w: num(s.width, 800), h: num(s.height, 600), css: s.css }; }
    if (type === "WebcamNode") return { kind: "camera", device: "", box: { w: num(d.width, 0.25), h: num(d.height, 0.25) } };
    if (type === "GameCaptureNode") return { kind: "screen", shows: "game", was: { w: num(d.width, 1920), h: num(d.height, 1080) } };
    if (type === "SceneSourceNode") { const from = byId.get(d.sceneId); return from ? { kind: "scene", size: canvas, was: { w: num(d.width, 1920), h: num(d.height, 1080) }, items: deep > 4 ? [] : itemsOf(from, scene, deep + 1) } : { why: t("The scene it shows is not in the file") }; }
    if (type === "StreamlabelNode") return { why: t("Streamlabs fills in this text. Use one of its widgets instead") };
    return { why: t("Glint has no source of this kind ({kind})", { kind: type || "?" }) };
  };
  const itemsOf = (sc, scene, deep) => (room > 0 ? nodes(sc.slots) : []).filter((x) => x && x.sceneNodeType !== "folder" && x.display !== "vertical" && room-- > 0).map((x) => {
    const k = x.crop || {}, n = what(x, scene, deep), was = n.was ? { x: n.was.w / canvas.w, y: n.was.h / canvas.h } : { x: 1, y: 1 };
    return { ...ITEM, name: String(x.name || ""), x: num(x.x, 0) * canvas.w, y: num(x.y, 0) * canvas.h, kx: num(x.scaleX, 1 / canvas.w) * canvas.w * was.x, ky: num(x.scaleY, 1 / canvas.h) * canvas.h * was.y, rot: num(x.rotation, 0), visible: x.visible !== false, locked: !!x.locked, crop: [num(k.left, 0), num(k.top, 0), num(k.right, 0), num(k.bottom, 0)], ...n };
  });
  return { canvas, scenes: list.map((x) => ({ name: x.name, items: itemsOf(x, x.name, 0) })), transition: `${((cfg.transition || {}).type || (cfg.transition || {}).id || "cut").replace(/_transition$/, "")}_transition` };
}
/** What a scene or a group inside another one shows, as items of the outer one. */
function takeApart(it, scene, say) {
  if (it.rot) { say(scene, it.name, t("A scene inside a scene that is turned cannot be taken apart")); return []; }
  const box = placeOf(it, it.size, { w: 1, h: 1 }), kx = box.w / Math.max(1, it.size.w), ky = box.h / Math.max(1, it.size.h);
  if (it.crop.some(Boolean)) say(scene, it.name, t("Its crop was left out"));
  if (it.kx < 0 || it.ky < 0) say(scene, it.name, t("Its mirroring was left out"));
  return it.items.map((x) => ({ ...x, x: box.x + x.x * kx, y: box.y + x.y * ky, kx: x.kx * kx, ky: x.ky * ky, bounds: x.bounds ? { ...x.bounds, w: x.bounds.w * kx, h: x.bounds.h * ky } : null, visible: x.visible && it.visible, locked: x.locked || it.locked }));
}
async function sceneSources(c, scene, canvas, say, own) {
  const out = [], sizeUnsure = (it) => !it.bounds && (it.kx !== 1 || it.ky !== 1 || it.crop.some(Boolean)) && say(scene.name, it.name, t("The file does not say how large its picture is. Use Fit if its size is wrong"));
  let queue = [...scene.items], screen = false;
  while (queue.length && out.length < 200) {
    const it = queue.shift(), name = it.name.slice(0, 40);
    if (it.why) { say(scene.name, it.name, it.why); continue; }
    if (it.kind === "scene") { queue = [...takeApart(it, scene.name, say), ...queue]; continue; }
    if (it.kind === "screen") {
      if (screen) { say(scene.name, it.name, t("A scene has one screen or game in Glint")); continue; }
      screen = true;
      const m = it.shows === "monitor" && ((c.glint.monitors || []).find((v) => v.id && v.id === it.monitor) || monitorOf(c));
      if (!m && !it.was) sizeUnsure(it);
      out.push({ ...newScreen(), kind: it.shows, label: name, ...placeOf(it, m ? { w: m.width, h: m.height } : canvas, canvas) });
      if (it.shows === "window") say(scene.name, it.name, t("Pick the window again in Settings, Video"));
      continue;
    }
    if (it.kind === "file") {
      const file = String(it.path || "").split(/[\\/]/).pop();
      if (!it.there) { say(scene.name, it.name, file ? t("The file {file} is not on this PC", { file }) : t("It has no file")); continue; }
      const video = VIDEO_RE.test(it.there);
      // A picture from elsewhere is copied, as one that is added by hand.
      if (!video && it.there === it.path) it.there = await c.files.keep(it.there).then((k) => { own.push(k.path); return k.path; }, () => it.there);
      const info = video ? await c.invoke("editor_media_info", { path: it.there }).catch(() => null) : await pictureSize(c, it.there);
      const size = info && { w: info.w || info.width, h: info.h || info.height };
      if (!size || !size.w || !size.h) { say(scene.name, it.name, t("The file {file} could not be opened", { file })); continue; }
      out.push({ id: rid(video ? "vid" : "img"), type: video ? "video" : "image", file: it.there, name: file, label: name, aw: size.w, ah: size.h, ...(video ? { duration: info.duration, audio: !!info.audio, sound: !!info.audio && it.vol !== 0, loop: it.loop !== false, vol: Math.round(clamp(num(it.vol, 1), 0, 1.5) * 100) } : {}), ...placeOf(it, size, canvas) });
      continue;
    }
    if (it.kind === "web") {
      const place = placeOf(it, it, canvas), ok = webOk(it.url);
      if (!ok && it.url) say(scene.name, it.name, t("Its address cannot be shown"));
      out.push(webSource({ label: name || it.label || "", url: ok ? it.url : "", pw: it.w, ph: it.h, css: typeof it.css === "string" ? it.css : WEB_CSS, ...place }));
      continue;
    }
    if (it.kind === "color") { out.push({ id: rid("col"), type: "color", color: it.color, label: name, ...placeOf(it, it.size, canvas), crop: [0, 0, 0, 0], opacity: Math.max(5, it.opacity) }); continue; }
    if (it.kind === "camera") {
      const size = it.box ? { w: it.box.w * canvas.w, h: it.box.h * canvas.h } : it.size || { w: 1920, h: 1080 };
      if (!it.box && !it.size) sizeUnsure(it);
      out.push({ id: rid("cam"), type: "camera", device: it.device, label: name, ...placeOf(it.box ? { ...it, kx: 1, ky: 1, crop: [0, 0, 0, 0] } : it, size, canvas) });
      if (!it.device) say(scene.name, it.name, t("Pick your camera in its Properties"));
      continue;
    }
    if (it.kind === "text") {
      const face = String(it.face || "").toLowerCase(), key = FONT_NAMES[face], h = it.px * Math.abs(it.ky);
      if (face && !key) say(scene.name, it.name, t("Glint does not have the font {font}", { font: it.face }));
      const src = { id: rid("txt"), type: "text", text: String(it.text || " "), label: name, font: key === "segoe" || !key ? (it.bold ? "segoeb" : "segoe") : key, size: h / Math.min(canvas.w, canvas.h), color: it.color, bg: it.bg, shadow: false, opacity: clamp(it.opacity, 5, 100), visible: it.visible, locked: it.locked };
      if (/\n/.test(src.text.trim())) say(scene.name, it.name, t("Text has one line in Glint"));
      textFit(c, src);
      const box = it.bounds ? { w: it.bounds.w / canvas.w, h: it.bounds.h / canvas.h } : src;
      src.x = it.x / canvas.w - (it.align & 1 ? 0 : it.align & 2 ? box.w : box.w / 2); src.y = it.y / canvas.h - (it.align & 4 ? 0 : it.align & 8 ? box.h : box.h / 2);
      if (it.rot) say(scene.name, it.name, t("Text cannot be turned"));
      out.push(src);
    }
  }
  return out;
}
let imported = null; // what the last import brought over and what it could not: { set, scenes, left: [{ scene, name, why }] }
async function importScenes(c, path) {
  let got;
  try { got = await c.invoke("scene_import", { path }); } catch (e) { return c.fail(e); }
  const own = got.kind === "overlay" ? Object.values(got.files || {}) : []; // the files this import made
  try { await takeScenes(c, got, own); } finally { for (const f of own) dropUnused(c, f); }
}
async function takeScenes(c, got, own) {
  const left = new Map(), say = (scene, name, why) => left.set([scene, name, why].join("\n"), { scene, name, why });
  const read = (got.kind === "overlay" ? readTheme : readObs)(got.config, got.files || {}, say);
  const list = [];
  for (const sc of read.scenes) list.push({ id: rid("scene"), name: String(sc.name || "").slice(0, 40), sources: await sceneSources(c, sc, read.canvas, say, own) });
  if (!list.length) return c.flash(t("There are no scenes in this file"), true);
  if (!/^(cut|fade)_/.test(read.transition)) say("", read.transition.replace(/_transition$/, "").replace(/_/g, " "), t("Glint has Cut and Fade. Fade is used instead"));
  if (got.kind === "overlay") say("", "", t("Streamlabs leaves browser sources, colour sources, screens and sound devices out of its theme files"));
  setAdd(c, got.name, list, /^cut_/.test(read.transition) ? "cut" : "fade", read.ms);
  imported = { set: got.name, scenes: list.length, left: [...left.values()] };
  rpPane = "imported"; sel = "";
  c.save(); c.render();
}
function importedHtml() {
  const by = new Map();
  for (const x of imported.left) by.set(x.scene, [...(by.get(x.scene) || []), x]);
  const list = [...by].map(([scene, l]) => `<h5>${esc(scene || t("Whole file"))}</h5>${l.map((x) => `<div class="st-left"><b>${esc(x.name)}</b><span>${esc(x.why)}</span></div>`).join("")}`).join("");
  return modalHtml("st-imp-dlg", t("Import"), `<div class="st-wid-b"><p>${esc(t("{n} scenes are in the new scene set \"{name}\". Your own scenes are unchanged.", { n: imported.scenes, name: imported.set }))}</p>${list ? `<p class="st-dim">${t("What could not be brought over as it was:")}</p><div class="st-left-list">${list}</div>` : `<p class="st-dim">${t("Everything was brought over.")}</p>`}</div>`, `<div class="st-dlg-f"><button class="btn primary" data-pact="rp-close">${t("Done")}</button></div>`);
}

const importWinHtml = () => (rpPane === "widgets" ? widgetWinHtml() : rpPane === "imported" && imported ? importedHtml() : "");

/* ---------- scene sets ----------
   The scenes of the set in use are c.s.scenes. The others wait in c.s.scene_sets. */
const setsOf = (c) => (Array.isArray(c.s.scene_sets) ? c.s.scene_sets.filter((x) => x && Array.isArray(x.scenes)) : []);
const setNow = (c) => (c.s.scene_set && c.s.scene_set.id ? c.s.scene_set : (c.s.scene_set = { id: "set-1", name: t("My scenes") }));
function setPut(c) { return { ...setNow(c), scenes: scenesOf(c), scene_live: c.s.scene_live, transition: c.s.transition, fade_ms: c.s.fade_ms }; }
function setTake(c, x) {
  Object.assign(c.s, { scene_set: { id: x.id, name: x.name }, scenes: x.scenes, scene_live: x.scene_live || "", scene_edit: "", transition: x.transition || "cut", fade_ms: x.fade_ms || c.s.fade_ms });
  sel = ""; scenesOf(c);
}
function setAdd(c, name, scenes, transition, fade_ms) {
  const others = setsOf(c), names = new Set([setNow(c).name, ...others.map((x) => x.name)]);
  let own = String(name || t("Import")).slice(0, 40), n = 2;
  while (names.has(own)) own = `${String(name).slice(0, 36)} ${n++}`;
  c.s.scene_sets = [...others, setPut(c)];
  setTake(c, { id: rid("set"), name: own, scenes, transition, fade_ms });
}
function setUse(c, id) {
  const others = setsOf(c), x = others.find((v) => v.id === id);
  if (!x) return;
  c.s.scene_sets = [...others.filter((v) => v !== x), setPut(c)];
  setTake(c, x);
}
async function setDrop(c) {
  const others = setsOf(c);
  if (!others.length) return;
  if ((await c.confirm({ title: t("Delete scene set"), text: t("Delete \"{name}\" with its {n} scenes?", { name: setNow(c).name, n: scenesOf(c).length }), ok: t("Delete"), cancel: t("Cancel") })) !== "yes") return;
  const files = scenesOf(c).flatMap((sc) => sc.sources || []).map((x) => x.file).filter(Boolean);
  c.s.scene_sets = others.slice(0, -1);
  setTake(c, others[others.length - 1]);
  for (const f of new Set(files)) dropUnused(c, f);
  c.save(); c.render();
}
function setHtml(c) {
  const others = setsOf(c);
  if (!others.length) return "";
  const all = [setNow(c), ...others].sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="st-sets"><select class="field" data-native data-set-use title="${esc(t("Scene set"))}">${all.map((x) => `<option value="${esc(x.id)}"${x.id === setNow(c).id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select><button class="st-ib" data-pact="set-del" title="${esc(t("Delete scene set"))}">${ICON.bin}</button></div>`;
}

function sceneAct(name, el, c) {
  const sc = workScene(c), list = sources(c, sc), id = el.dataset.id, x = list.find((v) => v.id === (id || sel));
  const done = () => { sources(c, sc); c.save(); c.render(); return true; };
  if (name === "preview") { c.s.preview = c.s.preview === false; return done(); }
  if (name === "cam-allow") { c.s.camera_access = "allow"; camSkipped = false; c.saveNow().catch(() => {}).then(() => { camSaved = c.s.camera_access; c.render(); }); return true; }
  if (name === "cam-retry") { for (const id of Object.keys(cams)) if (cams[id].state !== "on") closeCam(id); c.render(); return true; }
  if (name === "devices") { devices = null; askDevices(c); c.render(); return true; }
  if (name === "scr-add") {
    if (list.some((v) => v.type === "screen")) return true;
    list.unshift(newScreen()); sel = "screen";
    return done();
  }
  if (name === "cam-add") {
    const { w, h } = sizeOf(c), free = (devices || []).find((d) => !list.some((v) => v.device === d)) || "";
    const cw = 0.25, ch = (cw * (w / h)) / (16 / 9);
    const cam = { id: rid("cam"), type: "camera", device: free, x: 1 - cw - 0.02, y: 1 - ch - 0.02 * (w / h), w: cw, h: ch, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
    list.push(cam); sel = cam.id;
    if (devices === null) askDevices(c);
    return done();
  }
  if (name === "img-add") { c.invoke("pick_media_file").then((path) => { if (path) addImages(c, [path], null, sc); }).catch(c.fail); return true; }
  if (name === "chatbox-add" || name === "alertbox-add") {
    const type = name === "chatbox-add" ? "chat" : "alert";
    if (list.some((v) => v.type === type)) return true;
    const box = type === "chat" ? { id: rid("chat"), type, x: 0.7, y: 0.2, w: 0.28, h: 0.55, size: 0.028, font: "segoe", color: "#ffffff", bg: true, shadow: true, opacity: 100, visible: true }
      : { id: rid("alert"), type, x: 0.25, y: 0.06, w: 0.5, h: 0.14, size: 0.05, font: "segoeb", color: "#ffffff", bg: true, shadow: true, opacity: 100, visible: true };
    list.push(box); sel = box.id;
    if (type === "alert" && obsPage && !studio && X("modal", "alerts")) { paneBack = ""; rpPane = "x:alerts"; }
    return done();
  }
  if (name === "vid-add") { c.invoke("pick_media_file").then((path) => { if (path) addImages(c, [path], null, sc); }).catch(c.fail); return true; }
  if (name === "color-add") {
    const box = { id: rid("col"), type: "color", color: "#1f6feb", x: 0.05, y: 0.75, w: 0.3, h: 0.12, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 85, visible: true };
    list.push(box); sel = box.id;
    return done();
  }
  if (name === "vid-loop" && x && x.type === "video") { x.loop = !x.loop; return done(); }
  if (name === "vid-sound" && x && x.type === "video") { x.sound = !x.sound; return done(); }
  if (name === "txt-add") {
    const txt = { id: rid("txt"), type: "text", text: t("Your text"), font: "segoeb", color: "#ffffff", size: 0.06, shadow: true, bg: false, x: 0.04, y: 0.06, opacity: 100, visible: true };
    list.push(txt); sel = txt.id;
    return done();
  }
  if (name === "web-add") {
    const box = { id: rid("web"), type: "web", url: "", pw: 800, ph: 600, css: WEB_CSS, x: 0.6, y: 0.05, w: 0.35, h: 0.35 * (600 / 800) * (canvasOf(c).w / canvasOf(c).h), crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
    list.push(box); sel = box.id;
    if (obsPage && !studio) { paneBack = ""; rpPane = "props"; }
    return done();
  }
  if (name === "wid-open") { rpPane = "widgets"; widgetText = ""; c.render(); const el = document.querySelector("[data-wid-in]"); if (el) el.focus(); return true; }
  if (name === "wid-take") { widgetsTake(c, sc); return done(); }
  if (name === "wid-import") { c.invoke("pick_scene_file").then((path) => path && importScenes(c, path)).catch(c.fail); return true; }
  if (name === "wid-test") {
    const all = sources(c, sc).filter((v) => v.type === "web" && secretUrl(v.url)), of = all.filter((v) => el.dataset.wid ? v.id === el.dataset.wid : testWay(v) !== "away");
    if (!of.length) return true;
    // The window lies over the preview, where the test is to be seen.
    if (rpPane === "widgets" && testWay(of[0]) !== "away") { rpPane = ""; c.render(); }
    widgetTest(c, of, el.dataset.kind).catch(c.fail);
    return true;
  }
  if (name === "url-show") { urlShown = urlShown ? "" : sel; c.render(); return true; }
  if (name === "set-del") { setDrop(c).catch(c.fail); return true; }
  if (name === "web-reload" && x && x.type === "web") {
    if (webOpen.has(x.id)) c.invoke("web_source_reload", { id: x.id }).catch(c.fail);
    for (const f of document.querySelectorAll(`.st-src[data-src="${CSS.escape(x.id)}"] iframe.st-webpg`)) f.src = x.url;
    return true;
  }
  if (name === "blur-add") {
    const box = { id: rid("blur"), type: "blur", strength: 40, x: 0.35, y: 0.4, w: 0.3, h: 0.2, crop: [0, 0, 0, 0], rot: 0, flip: false, opacity: 100, visible: true };
    list.push(box); sel = box.id;
    return done();
  }
  if (name === "src-paste" && clipboard.source && clipboard.source.type !== "screen") { const copy = { ...JSON.parse(JSON.stringify(clipboard.source)), id: rid("src") }; list.push(copy); sel = copy.id; menuClose(); return done(); }
  if (!x) return false;
  const i = list.indexOf(x);
  if (name === "src-sel") { sel = sel === x.id ? "" : x.id; c.render(); return true; }
  const vx = x && tallEdit() ? tallView(x, aspectOf(c)) : x;
  if (name === "src-eye") { vx.visible = !vx.visible; return done(); }
  if (name === "src-lock") { x.locked = !x.locked; return done(); }
  if (name === "src-up" && i < list.length - 1) { list.splice(i, 1); list.splice(i + 1, 0, x); return done(); }
  if (name === "src-down" && i > 0) { list.splice(i, 1); list.splice(i - 1, 0, x); return done(); }
  if (name === "src-del") {
    menuClose();
    c.confirm({ title: t("Remove {name}?", { name: nameOf(x).slice(0, 60) }), text: t("Ctrl+Z brings it back within a minute."), ok: t("Remove"), cancel: t("Cancel") }).then((a) => { if (a === "yes") removeSource(c, sc.id, x.id); });
    return true;
  }
  if (name === "flip") { x.flip = !x.flip; return done(); }
  if (name.startsWith("tf-")) { transform(c, x, name.slice(3)); menuClose(); return done(); }
  if (name === "src-rename") { renaming = x.id; menuClose(); c.render(); return true; }
  if (name === "src-copy") { clipboard = { source: JSON.parse(JSON.stringify(x)) }; menuClose(); return true; }
  if (name === "src-dup" && x.type !== "screen") { const copy = { ...JSON.parse(JSON.stringify(x)), id: rid("src"), x: x.x + 0.02, y: x.y + 0.02 }; list.splice(i + 1, 0, copy); sel = copy.id; menuClose(); return done(); }
  if (name === "fx-copy") { clipboard = { ...clipboard, vf: x.vf ? JSON.parse(JSON.stringify(x.vf)) : null }; menuClose(); return true; }
  if (name === "fx-paste" && clipboard.vf && x.vf) { x.vf = JSON.parse(JSON.stringify(clipboard.vf)); menuClose(); return done(); }
  if ((name === "vf-cc" || name === "vf-key") && x && x.vf) {
    const k = name.slice(3), v = x.vf;
    v[k] = !v[k];
    // Up to 2.7.7 every source was saved with these, which hardly remove anything.
    if (k === "key" && v.key && v.key_sim === 15 && v.key_blend === 5) Object.assign(v, { key_sim: VF_DEF.key_sim, key_blend: VF_DEF.key_blend });
    return done();
  }
  if (name === "vf-lut-drop" && x && x.vf) { const f = x.vf.lut; x.vf.lut = ""; x.vf.lut_name = ""; sources(c, sc); dropUnused(c, f); return done(); }
  if (name === "vf-lut-pick" && x && x.vf) {
    c.invoke("pick_lut_file").then(async (path) => {
      if (!path) return;
      const kept = await c.files.keep(path);
      const old = x.vf.lut;
      x.vf.lut = kept.path; x.vf.lut_name = kept.name;
      if (old) dropUnused(c, old);
      done();
    }).catch(c.fail);
    return true;
  }
  if (name === "txt-shadow") { x.shadow = !x.shadow; return done(); }
  if (name === "txt-bg") { x.bg = !x.bg; return done(); }
  if (name === "fit" || name === "fill") { x.rot = 0; fitSource(c, vx, name === "fill"); return done(); }
  if (name === "reset") { Object.assign(x, { crop: [0, 0, 0, 0], rot: 0, flip: false, vflip: false, opacity: 100 }); fitSource(c, vx, false); return done(); }
  return false;
}

let renaming = "";
let studioTimer = 0;
let keysBound = false;

function switchLive(c, id) {
  if (!scenesOf(c).some((x) => x.id === id) || c.s.scene_live === id) return;
  const was = c.s.scene_live, swap = studio && c.s.scene_edit === id;
  c.s.scene_live = id;
  if (swap) c.s.scene_edit = was;
  if (!studio || swap) sel = "";
  c.save(); c.render();
  if (run.running) c.flash(t("Switched to {name}", { name: liveScene(c).name }));
}
const sceneAt = (c, i) => scenesOf(c)[i];

let held = false;
// The page is needed for a stream's chat, alerts and commands, and for browser sources, which close with it.
function holdWindow(c) {
  const web = () => [...shown(c), ...shown(c, liveScene(c), true)].some((x) => x.type === "web");
  const want = run.running && (studio || !!c.woken || status.running || web());
  if (want === held || typeof c.keepOpen !== "function") return;
  held = want;
  c.keepOpen(want).catch(() => {});
}
function openStudio(c) {
  studio = true; sel = "";
  scenesOf(c);
  if (!keysBound) { keysBound = true; document.addEventListener("keydown", (e) => studioKey(e)); }
  clearInterval(studioTimer);
  studioTimer = setInterval(() => {
    const el = document.querySelector(".st-studio .st-onair");
    if (el) el.innerHTML = onAirHtml(ctx);
    else { studio = false; clearInterval(studioTimer); studioTimer = 0; X("studio", false); holdWindow(ctx); }
  }, 1000);
  X("studio", true);
  holdWindow(c);
  c.render();
}
function closeStudio(c) {
  studio = false; sel = ""; renaming = "";
  clearInterval(studioTimer); studioTimer = 0;
  X("studio", false);
  holdWindow(c);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  c.render();
}
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => {});
}
function studioKey(e) {
  if (!studio || !document.querySelector(".st-studio") || document.querySelector(".st-modal") || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target.closest && e.target.closest("input, textarea, select, [contenteditable]")) return;
  const c = ctx;
  const d = /^Digit([1-9])$/.exec(e.code) || /^Numpad([1-9])$/.exec(e.code);
  if (d) { const sc = sceneAt(c, +d[1] - 1); if (sc) { e.preventDefault(); c.s.scene_edit = sc.id; sel = ""; c.save(); c.render(); } return; }
  const b = e.target.closest && e.target.closest("button, a, summary, [role=button]");
  if (b && b.dataset.pact !== "sc-switch" && !(b.dataset.pact === "sc-edit" && b.dataset.id === c.s.scene_edit)) return;
  if (e.code === "Enter" || e.code === "NumpadEnter") { e.preventDefault(); switchLive(c, c.s.scene_edit); }
}

function onAirHtml(c) {
  const rec = recording() ? `<span class="st-air rec"><i></i>${t("REC")}<b>${esc(recTime())}</b></span>` : "";
  return (X("air") || (rec ? "" : `<span class="st-air off"><i></i>${t("Not recording")}</span>`)) + rec;
}
/** `plain`: only the names, for a dock with a tool row of its own. */
function scenesHtml(c, plain = false) {
  const list = scenesOf(c);
  return list.map((sc, i) => {
    const on = sc.id === c.s.scene_live, ed = sc.id === c.s.scene_edit;
    const name = renaming === sc.id
      ? `<input class="field st-rename" data-native data-studio="rename" data-id="${esc(sc.id)}" value="${esc(sc.name)}" maxlength="40" spellcheck="false">`
      : `<button class="st-name" data-pact="sc-edit" data-id="${esc(sc.id)}" title="${esc(t("Double-click to switch to it"))}"><span class="st-key">${i < 9 ? i + 1 : ""}</span><span>${esc(sc.name)}</span>${on ? `<em class="st-live-tag">${t("Live")}</em>` : ""}</button>`;
    if (plain) return `<div class="st-item st-sc${ed ? " sel" : ""}" data-scene-row="${esc(sc.id)}">${renaming === sc.id ? name : `<button class="st-name" data-pact="sc-edit" data-id="${esc(sc.id)}" aria-pressed="${ed}"><span>${esc(sc.name)}</span></button>`}</div>`;
    return `<div class="st-item st-sc${ed ? " sel" : ""}${on ? " live" : ""}" data-scene-row="${esc(sc.id)}">${name}
      <button class="st-ib" data-pact="sc-rename" data-id="${esc(sc.id)}" title="${esc(t("Rename"))}">${ICON.pen}</button>
      <button class="st-ib" data-pact="sc-up" data-id="${esc(sc.id)}" title="${esc(t("Move up"))}"${i === 0 ? " disabled" : ""}>${ICON.up}</button>
      <button class="st-ib" data-pact="sc-down" data-id="${esc(sc.id)}" title="${esc(t("Move down"))}"${i === list.length - 1 ? " disabled" : ""}>${ICON.down}</button>
    </div>`;
  }).join("");
}
function mixerHtml(c) {
  askAudioDevs(c);
  const m = mixOf(c), split = !m.desktop.on, recorded = monitorRecorded(c), game = (c.glint.status && c.glint.status.game) || "";
  const strip = (key, label, note, off, meter = key, x = key.split(".").reduce((o, k) => o[k], m), muted = isMuted(x), path = `mix.${key}.vol`) => {
    const video = key.startsWith("video:"), n = video ? 0 : fxCount(x);
    const ptt = key === "mic" && m.mic.ptt && !muted;
    const twice = !video && recorded, on = m.monitor.device || t("Windows default");
    const state = off ? "" : muted ? t("Muted") : ptt && !pttDown ? t("Push to talk") : volDb(x.vol), db = !off && !muted && !(ptt && !pttDown);
    return `<div class="st-strip${off ? " off" : ""}${muted ? " muted" : ""}" title="${esc(note)}">
      <div class="st-strip-top"><span title="${esc(label)}">${esc(label)}</span><b${db ? " data-db" : ""}>${state}</b></div>
      ${meterHtml(meter)}
      <div class="st-strip-row"><button class="st-ib" data-pact="mix-mute" data-k="${esc(key)}" title="${esc(muted ? t("Unmute") : t("Mute"))}"${off ? " disabled" : ""}>${muted ? ICON.mute : ICON.vol}</button>
      ${faderHtml(path, x.vol, off || muted)}
      <button class="st-ib st-mon${x.mon && !twice ? " on" : ""}" data-pact="mix-mon" data-k="${esc(key)}" title="${esc(twice ? t("Off: Desktop audio records {device} too, so this would be heard twice. Pick another device for Monitoring in Settings, under Audio.", { device: on }) : x.mon ? t("Monitoring: on (heard on {device})", { device: on }) : t("Monitor: hear it on your headphones"))}" aria-pressed="${x.mon && !twice ? "true" : "false"}"${off || twice ? " disabled" : ""}>${ICON.phones}</button>
      ${video ? "" : `<button class="st-ib st-fxb${n ? " on" : ""}${fxOpen === key ? " open" : ""}" data-pact="fx-open" data-k="${esc(key)}" title="${esc(t("Filters"))}${n ? ` (${n})` : ""}"${off ? " disabled" : ""}>${ICON.fx}${n ? `<em>${n}</em>` : ""}</button>`}</div></div>`
      + (fxOpen === key && (studio || !obsPage) ? fxPanelHtml(c, key, label) : "");
  };
  const inDesk = deskNote(c);
  const si = scenesOf(c).indexOf(liveScene(c));
  const videos = sources(c, liveScene(c)).map((x, j) => [x, j]).filter(([x]) => x.type === "video" && x.visible && x.audio !== false);
  return `<div class="st-strip st-master"><div class="st-strip-top"><span>${t("Output")}</span><b></b></div>${meterHtml("master")}</div>`
    + strip("desktop", t("Desktop audio"), t("Everything this PC plays"), false)
    + strip("mic", t("Microphone"), "", false)
    + strip("game", game || t("Game audio"), split ? "" : inDesk("game"), !split)
    + strip("discord", t("Discord"), split ? "" : inDesk("discord"), !split)
    + m.apps.map((a, i) => (a.exe ? strip(`apps.${i}`, a.exe, split ? "" : inDesk(a.exe), !split, `app:${a.exe.toLowerCase()}`) : "")).join("")
    + m.inputs.map((x, i) => (x.device ? strip(`inputs.${i}`, x.device, "", false, `in:${x.device}`) : "")).join("")
    + videos.map(([x, j]) => strip(`video:${x.id}`, nameOf(x), t("The sound of this video file"), false, `media:${x.id}`, x, isMuted(x, "sound"), `scenes.${si}.sources.${j}.vol`)).join("")
    + `<div class="st-none st-mix-note">${t("Devices and programs are picked in Settings, under Audio.")}</div>`;
}
let fxOpen = "";
function partLabel(c, key) {
  const m = mixOf(c), x = key.split(".").reduce((o, k) => (o ? o[k] : null), m);
  return { desktop: t("Desktop audio"), mic: t("Microphone"), game: t("Game audio"), discord: t("Discord") }[key] || (x && (x.exe || x.device)) || key;
}
function fxPanelHtml(c, key, label = partLabel(c, key)) {
  const x = key.split(".").reduce((o, k) => (o ? o[k] : null), mixOf(c));
  if (!x) return "";
  const f = fxOf(x), at = (k) => `mix.${key}.fx.${k}`;
  const rng = (k, min, max, step, unit, off) => `<input class="range" type="range" min="${min}" max="${max}" step="${step}" data-set="${c.key(at(k))}" data-num value="${f[k]}"${off ? " disabled" : ""}><span class="range-val">${f[k]} ${unit}</span>`;
  return `<div class="st-fx" data-fx="${esc(key)}"><div class="st-fx-head"><b>${esc(t("Filters: {name}", { name: label }))}</b><button class="st-ib" data-pact="fx-close" title="${esc(t("Close"))}">${ICON.close}</button></div>
    ${key === "mic" || key.startsWith("inputs.") ? c.row(t("Mono"), t("Your voice on both sides, for a microphone that is only heard on one"), c.toggle(at("mono"))) : ""}
    ${c.row(t("Noise suppression"), "", c.toggle(at("denoise")))}
    ${c.row(t("Gain"), "", rng("gain_db", -30, 30, 0.5, "dB"))}
    ${c.row(t("Noise gate"), "", `${rng("gate_db", -80, 0, 1, "dB", !f.gate)}${c.toggle(at("gate"))}`)}
    ${c.row(t("Compressor"), "", `${rng("comp_db", -60, 0, 1, "dB", !f.comp)}${c.toggle(at("comp"))}`)}
    ${f.comp ? c.row(t("Ratio"), "", c.select(at("comp_ratio"), [2, 3, 4, 6, 10].map((r) => [r, `${r}:1`]), true)) : ""}
    ${c.row(t("Limiter"), "", `${rng("limit_db", -30, 0, 0.5, "dB", !f.limit)}${c.toggle(at("limit"))}`)}
    ${c.row(t("Sync offset"), "", rng("delay_ms", -150, 2000, 10, "ms"))}
  </div>`;
}
const meterHtml = (key) => `<div class="st-meter" data-meter="${esc(key)}"><b></b><i></i></div>`;
let meterTimer = 0;
function meters(c) {
  const want = studio || obsPage || pops.size > 0;
  if (!want) { clearInterval(meterTimer); meterTimer = 0; return; }
  if (meterTimer) return;
  let busy = false;
  meterTimer = setInterval(() => {
    if (!(studio || obsPage || pops.size) || !qsAll(".st-studio, .st-obs").length) { clearInterval(meterTimer); meterTimer = 0; return paintMeters(c, {}); }
    if ((document.hidden && !pops.size) || busy) return;
    busy = true;
    (run.running && typeof c.proc.status === "function" ? levelsOf(c) : idleLevels(c)).then((lv) => paintMeters(c, lv)).catch(() => {}).finally(() => { busy = false; });
  }, 60);
}
/** Glint listens to the mixer's devices only while this is asked, so only while a meter is to be seen. */
function idleLevels(c) {
  const seen = qsAll(".st-meter").some((el) => el.getClientRects().length && !el.ownerDocument.hidden);
  return seen ? c.invoke("mixer_levels", { audio: audioSpec(c) }) : Promise.resolve({});
}
let leanLevels = true;
const meterShown = new WeakMap();
function levelsOf(c) {
  const full = () => c.proc.status(PROC).then((st) => (st && st.live && st.live.levels) || {});
  if (!leanLevels || typeof c.proc.levels !== "function") return full();
  return c.proc.levels(PROC).then((lv) => {
    if (lv && typeof lv === "object") return lv;
    leanLevels = false;
    return full();
  }, () => { leanLevels = false; return full(); });
}
const METER_FALL_DB = 1.5, METER_HOLD_MS = 1000;
function paintMeters(c, lv) {
  const peak = (keys) => Math.max(0, ...keys.map((k) => +lv[k] || 0));
  for (const el of qsAll(".st-meter[data-meter]")) {
    const k = el.dataset.meter;
    const v = k === "discord" ? Math.max(+lv.discord || 0, peak(discord)) : k.startsWith("app:") ? peak([k.slice(4)]) : peak([k]);
    const was = meterShown.get(el), now = performance.now();
    const db = Math.max(v > 0 ? 20 * Math.log10(v) : -99, was ? was.db - METER_FALL_DB : -99);
    const hold = !was || db >= was.hold || now - was.holdAt > METER_HOLD_MS ? { hold: db, holdAt: now } : { hold: was.hold, holdAt: was.holdAt };
    const pct = (x) => `${(100 - Math.max(0, Math.min(100, ((x + 60) / 60) * 100))).toFixed(1)}%`;
    const off = pct(db), holdOff = pct(hold.hold), clip = db > -1;
    meterShown.set(el, { db, off, clip, holdOff, ...hold });
    if (was && was.off === off && was.clip === clip && was.holdOff === holdOff) continue;
    el.style.setProperty("--off", off);
    el.style.setProperty("--hold", holdOff);
    el.classList.toggle("clip", clip);
  }
}
function studioHtml(c) {
  const ed = editScene(c), lv = liveScene(c), same = ed.id === lv.id;
  if (devices === null && [ed, lv].some((sc) => sources(c, sc).some((x) => x.type === "camera"))) askDevices(c);
  const full = !!document.fullscreenElement;
  const goBtn = X("studioGo") || "";
  return `<div class="st-studio${ext ? "" : " no-side"}">
    <header class="st-bar">
      <b class="st-title">${ICON.studio}${t("Studio")}</b>
      <span class="st-onair">${onAirHtml(c)}</span>
      <span class="st-grow"></span>
      <label class="st-trans"><span>${t("Transition")}</span><select class="field" data-studio="transition"><option value="cut"${c.s.transition === "cut" ? " selected" : ""}>${t("Cut")}</option><option value="fade"${c.s.transition === "fade" ? " selected" : ""}>${t("Fade")}</option></select></label>
      ${recBtnHtml(c)}
      ${goBtn}
      <button class="btn st-icon" data-pact="studio-full" title="${esc(full ? t("Leave fullscreen") : t("Fullscreen"))}">${full ? ICON.unfull : ICON.full}</button>
      <button class="btn st-icon" data-pact="studio-close" title="${esc(t("Close the studio"))}">${ICON.close}</button>
    </header>
    <div class="st-main">
      <div class="st-screens">
        <div class="st-screen"><div class="st-cap"><span>${t("Preview")}</span><b>${esc(ed.name)}</b>${same ? `<em>${t("This scene is live: changes go out at once")}</em>` : ""}${layoutHtml(c)}</div>${stageHtml(c, ed, true)}${camNoteHtml(c, ed)}</div>
        <div class="st-switch"><button class="btn primary" data-pact="sc-switch"${same ? " disabled" : ""} title="${esc(t("Send the Preview live (Enter)"))}">${t("Switch")}${ICON.go}</button></div>
        <div class="st-screen live"><div class="st-cap"><span class="st-red">${t("Live")}</span><b>${esc(lv.name)}</b></div>${stageHtml(c, lv, false)}</div>
      </div>
      <div class="st-dock">
        <section class="st-panel"><h3><span>${t("Scenes")}</span><span><button class="st-ib" data-pact="sc-add" title="${esc(t("New scene"))}">${ICON.plus}</button><button class="st-ib" data-pact="sc-dup" title="${esc(t("Duplicate"))}">${ICON.copy}</button><button class="st-ib" data-pact="sc-del" title="${esc(t("Delete scene"))}"${scenesOf(c).length < 2 ? " disabled" : ""}>${ICON.bin}</button></span></h3>${setHtml(c)}<div class="st-plist" data-list="scenes">${scenesHtml(c)}</div><div class="st-foot">${t("1 to 9 pick a scene, Enter switches")}</div></section>
        <section class="st-panel"><h3><span>${t("Sources")}</span></h3><div class="st-plist" data-list="sources">${listHtml(c, ed)}</div><div class="st-add">${addHtml(c, ed)}</div></section>
        <section class="st-panel st-props-panel"><h3><span>${t("Properties")}</span></h3><div class="st-props" ${propsOf(ed)}>${propsHtml(c, ed)}</div></section>
        <section class="st-panel"><h3><span>${t("Mixer")}</span></h3><div class="st-mixer">${mixerHtml(c)}</div></section>
      </div>
    </div>
    ${X("studioSide") || ""}
    ${importWinHtml()}
  </div>`;
}
function studioSet(c, el) {
  if (el.dataset.studio === "transition") { c.s.transition = el.value === "fade" ? "fade" : "cut"; c.save(); if (!studio) c.render(); return; }
  if (el.dataset.studio === "fade_ms") { c.s.fade_ms = +el.value || 500; c.s.fade_ms = fadeMs(c); el.value = el.defaultValue = c.s.fade_ms; c.save(); return; }
  if (el.dataset.studio === "rename") renameDone(c, el);
}
function renameKeep(c, el) {
  const sc = scenesOf(c).find((x) => x.id === el.dataset.id);
  if (renaming !== el.dataset.id) return;
  renaming = "";
  const name = el.value.trim().slice(0, 40);
  if (sc && name) sc.name = name;
  const src = !sc && sources(c, scenesOf(c).find((x) => x.id === el.dataset.in) || workScene(c)).find((x) => x.id === el.dataset.id);
  if (src) src.label = name;
  c.save();
}
function renameDone(c, el) {
  if (renaming !== el.dataset.id) return;
  renameKeep(c, el);
  c.render();
}
function studioAfter(c, root) {
  renameAfter(c, root);
  for (const row of root.querySelectorAll("[data-scene-row]")) row.addEventListener("dblclick", () => switchLive(c, row.dataset.sceneRow));
  X("studioAfter", root);
  meters(c);
}
let clipboard = {};
function naturalAspect(c, x) {
  const el = document.querySelector(`.st-stage[data-role="edit"] .st-src[data-src="${CSS.escape(x.id)}"] :is(img, video)`);
  const w = el && (el.naturalWidth || el.videoWidth), h = el && (el.naturalHeight || el.videoHeight);
  if (w && h && x.type !== "screen") return w / h;
  const m = monitorOf(c);
  return x.type === "screen" && m.width && m.height ? m.width / m.height : null;
}
function transform(c, x, how) {
  const { w: W, h: H } = canvasOf(c), A = W / H;
  const turn = (d) => { x.rot = ((((x.rot || 0) + d + 180) % 360) + 360) % 360 - 180; };
  if (how === "reset") Object.assign(x, { x: 0, y: 0, w: 1, h: 1, rot: 0, flip: false, vflip: false, crop: [0, 0, 0, 0] });
  else if (how === "stretch") Object.assign(x, { x: 0, y: 0, w: 1, h: 1 });
  else if (how === "fit") {
    const a = naturalAspect(c, x) || (x.w * A) / x.h;
    const [w, h] = a > A ? [1, A / a] : [a / A, 1];
    Object.assign(x, { w, h, x: (1 - w) / 2, y: (1 - h) / 2 });
  } else if (how === "center") Object.assign(x, { x: (1 - x.w) / 2, y: (1 - x.h) / 2 });
  else if (how === "center-h") x.x = (1 - x.w) / 2;
  else if (how === "center-v") x.y = (1 - x.h) / 2;
  else if (how === "flip-h") x.flip = !x.flip;
  else if (how === "flip-v") x.vflip = !x.vflip;
  else if (how === "rot-cw") turn(90);
  else if (how === "rot-ccw") turn(-90);
  else if (how === "rot-180") turn(180);
}
let menuEars = null;
function menuClose() {
  for (const m of document.querySelectorAll(".st-srcmenu")) m.remove();
  if (menuEars) menuEars.abort();
  menuEars = null;
}
function srcMenuHtml(c, x) {
  const it = (act, label, { off = false, on = false, danger = false } = {}) => `<button data-pact="${act}" data-id="${esc(x.id)}" class="${on ? "on" : ""}${danger ? " danger" : ""}"${off ? " disabled" : ""}><svg></svg><span>${esc(label)}</span></button>`;
  const sub = (label, inner) => `<div class="has-sub"><button tabindex="-1"><svg></svg><span>${esc(label)}</span><b class="chev">›</b></button><div class="submenu">${inner}</div></div>`;
  const screen = x.type === "screen", fixed = x.type === "blur" || x.type === "text" || x.type === "chat" || x.type === "alert";
  return it("src-paste", t("Paste"), { off: !clipboard.source || clipboard.source.type === "screen" })
    + it("src-copy", t("Copy"), { off: screen })
    + it("src-dup", t("Duplicate"), { off: screen })
    + "<hr>"
    + sub(t("Transform"), it("rp-props", t("Edit Transform")) + it("tf-reset", t("Reset Transform"))
      + "<hr>" + it("tf-stretch", t("Stretch to Screen")) + it("tf-fit", t("Fit to Screen"))
      + "<hr>" + it("tf-center", t("Center on Screen")) + it("tf-center-h", t("Center Horizontal")) + it("tf-center-v", t("Center Vertical"))
      + (fixed ? "" : "<hr>" + it("tf-flip-v", t("Flip Vertical"), { on: x.vflip }) + it("tf-flip-h", t("Flip Horizontal"), { on: x.flip })
        + "<hr>" + it("tf-rot-cw", t("Rotate 90 Degrees CW")) + it("tf-rot-ccw", t("Rotate 90 Degrees CCW")) + it("tf-rot-180", t("Rotate 180 Degrees"))))
    + sub(t("Order"), it("src-up", t("Move Up")) + it("src-down", t("Move Down")))
    + "<hr>"
    + it("src-eye", x.visible ? t("Hide") : t("Show"))
    + it("src-lock", x.locked ? t("Unlock") : t("Lock"))
    + it("src-rename", t("Rename"))
    + it("src-del", t("Remove"), { danger: true })
    + "<hr>"
    + (x.vf ? sub(t("Filters"), it("rp-filters", t("Edit Filters")) + it("fx-copy", t("Copy Filters")) + it("fx-paste", t("Paste Filters"), { off: !clipboard.vf })) : "")
    + it("rp-props", t("Properties"));
}
function openSrcMenu(c, id, at, host) {
  menuClose();
  const x = editList(c, workScene(c)).find((v) => v.id === id);
  if (!x) return;
  if (sel !== id) { sel = id; c.render(); host = document.querySelector(".plug-page") || host; }
  const m = document.createElement("div");
  m.className = "menu ctx st-srcmenu";
  m.innerHTML = srcMenuHtml(c, x);
  host.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${clamp(at.x, 8, window.innerWidth - r.width - 8)}px`;
  m.style.top = `${clamp(at.y, 8, window.innerHeight - r.height - 8)}px`;
  m.classList.toggle("flip", at.x + r.width + 240 > window.innerWidth);
  m.classList.toggle("up", at.y > window.innerHeight * 0.55);
  menuEars = new AbortController();
  const heard = { capture: true, signal: menuEars.signal };
  window.addEventListener("pointerdown", (e) => { if (!m.contains(e.target)) menuClose(); }, heard);
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") menuClose(); }, heard);
}
function srcMenuAfter(c, root) {
  root.addEventListener("contextmenu", (e) => {
    const box = e.target.closest('.st-stage[data-role="edit"] :is(.st-src, .st-sel)'), row = e.target.closest("[data-src-row]");
    const id = box ? box.dataset.src || box.dataset.sel : row ? row.dataset.srcRow : "";
    if (!id) return;
    e.preventDefault();
    openSrcMenu(c, id, { x: e.clientX, y: e.clientY }, root.closest(".plug-page") || root);
  });
}
function renameAfter(c, root) {
  const rn = root.querySelector(".st-rename");
  if (rn && rn !== rn.ownerDocument.activeElement) {
    rn.focus(); rn.select();
    rn.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); rn.blur(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); renaming = ""; c.render(); } });
    rn.addEventListener("blur", () => renameDone(c, rn));
  }
}
function studioAct(name, el, c) {
  const list = scenesOf(c), id = el.dataset.id, sc = list.find((x) => x.id === (id || c.s.scene_edit));
  const done = () => { c.save(); c.render(); return true; };
  if (name === "studio") { openStudio(c); return true; }
  if (name === "studio-close") { closeStudio(c); return true; }
  if (name === "studio-full") { toggleFull(); return true; }
  if (name === "sc-switch") { switchLive(c, c.s.scene_edit); return true; }
  if (name === "sc-edit" && sc) { if (c.s.scene_edit !== sc.id) { c.s.scene_edit = sc.id; sel = ""; return done(); } return true; }
  if (name === "sc-rename" && sc) { renaming = sc.id; c.render(); return true; }
  if (name === "sc-add") {
    let n = list.length + 1;
    while (list.some((x) => x.name === t("Scene {n}", { n }))) n++;
    const nsc = { id: rid("scene"), name: t("Scene {n}", { n }), sources: [newScreen()] };
    list.push(nsc); c.s.scene_edit = nsc.id; sel = ""; renaming = nsc.id;
    if (obsPage && !studio) c.s.scene_live = nsc.id;
    return done();
  }
  if (name === "sc-dup" && sc) {
    const copy = JSON.parse(JSON.stringify(sc));
    copy.id = rid("scene"); copy.name = t("{name} copy", { name: sc.name }).slice(0, 40);
    for (const x of copy.sources) if (x.type !== "screen") x.id = rid(x.type);
    list.splice(list.indexOf(sc) + 1, 0, copy); c.s.scene_edit = copy.id; sel = "";
    if (obsPage && !studio) c.s.scene_live = copy.id;
    return done();
  }
  if (name === "sc-del" && sc && list.length > 1) {
    if (sc.id === c.s.scene_live && run.running) { c.flash(t("Switch to another scene before deleting the live one"), true); return true; }
    (typeof c.confirm === "function" ? c.confirm({ title: t("Delete {name}?", { name: sc.name }), text: t("Its sources go with it."), ok: t("Delete"), cancel: t("Cancel") }) : Promise.resolve("yes")).then((a) => {
      if (a !== "yes") return;
      const files = (sc.sources || []).flatMap((x) => [x.file, x.vf && x.vf.lut ? x.vf.lut : ""]).filter(Boolean);
      list.splice(list.indexOf(sc), 1);
      if (c.s.scene_live === sc.id) c.s.scene_live = list[0].id;
      if (c.s.scene_edit === sc.id) c.s.scene_edit = c.s.scene_live;
      sel = "";
      files.forEach((f) => dropUnused(c, f));
      done();
    });
    return true;
  }
  if ((name === "sc-up" || name === "sc-down") && sc) {
    const i = list.indexOf(sc), j = name === "sc-up" ? i - 1 : i + 1;
    if (j < 0 || j >= list.length) return true;
    list.splice(i, 1); list.splice(j, 0, sc);
    return done();
  }
  if (name === "fx-open") { const k = el.dataset.k || ""; fxOpen = fxOpen === k ? "" : k; c.render(); return true; }
  if (name === "fx-close") { fxOpen = ""; c.render(); return true; }
  if (name === "mix-mon") {
    const k = el.dataset.k || "";
    const x = k.startsWith("video:") ? sources(c, liveScene(c)).find((s) => s.id === k.slice(6)) : k.split(".").reduce((o, p) => (o ? o[p] : null), mixOf(c));
    if (x) { x.mon = !x.mon; return done(); }
    return true;
  }
  if (name === "mix-mute") {
    const k = el.dataset.k || "";
    if (k.startsWith("video:")) { const v = sources(c, liveScene(c)).find((s) => s.id === k.slice(6)); if (v) { turnMute(v, "sound"); pushAudio(c); return done(); } return true; }
    const x = k.split(".").reduce((o, p) => (o ? o[p] : null), mixOf(c));
    if (x) { turnMute(x); pushAudio(c); return done(); }
    return true;
  }
  return false;
}

const REC_ICON = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="3.600" style="fill:currentColor;stroke:none"/></svg>';
let rpTimer = 0;
let rpPane = "", paneBack = "";
let modalCtx = null, escBound = false;
const setTab = { stream: "stream", record: "output" };
function setTabs(c, mode) {
  const own = mode === "stream" ? X("tabs") || [] : [];
  const first = own.filter((x) => x[2] !== "last").map((x) => [x[0], x[1]]), last = own.filter((x) => x[2] === "last").map((x) => [x[0], x[1]]);
  return [...first, ["output", t("Output")], ["video", t("Video")], ["audio", t("Audio")], ...last, ["hotkeys", t("Hotkeys")]];
}
const compact = (html) => html.replace(/<div class="txt"><div class="name">([\s\S]*?)<\/div><div class="hint">([\s\S]*?)<\/div><\/div>/g,
  (m, name, hint) => `<div class="txt" title="${esc(hint.replace(/<[^>]*>/g, "").replace(/&(lt|gt|amp|quot|#39);/g, (x, k) => ({ lt: "<", gt: ">", amp: "&", quot: '"', "#39": "'" })[k]))}"><div class="name">${name}</div></div>`);
const ACT = (id) => `plugin:recording:${id}`;
function hotkeyRows(c, mode) {
  const binds = c.glint.settings.keybinds || [];
  const acts = mode === "stream" ? X("hotkeys") || [] : [["record", t("Start / stop recording")], ["record-marker", t("Add Marker")]];
  const more = [[ACT("mute-mic"), t("Mute / unmute the microphone")], [ACT("mute-desktop"), t("Mute / unmute desktop audio")], [ACT("ptt"), t("Push to talk")]];
  return [...acts, ...more].map(([action, label]) => {
    const k = binds.find((b) => b.action === action);
    return c.row(label, "", `<span class="st-hk">${k && k.key ? esc(keyText(k)) : esc(t("Not set"))}</span><button class="btn sm" data-pact="keybind" data-act="${esc(action)}">${k ? t("Change") : t("Set")}</button>`);
  }).join("") + c.row(t("Switch to scene 1 to 9"), "", `<button class="btn sm" data-pact="keybind" data-act="">${t("Open Keybinds")}</button>`);
}
function setPaneHtml(c, mode, tab) {
  if (tab === "output") return compact(mode === "stream" ? videoRows(c, "out") : recRows(c));
  if (tab === "video") return compact(videoRows(c, "base") + cameraRows(c));
  if (tab === "audio") return compact(audioRows(c));
  if (tab === "hotkeys") return compact(hotkeyRows(c, mode));
  return X("tab", tab) || "";
}
let dlgAt = { x: 0, y: 0 };
const modalHtml = (cls, title, body, foot = "") => `<div class="st-modal"><div class="st-dlg ${cls}" role="dialog" aria-label="${esc(title)}" style="translate:${dlgAt.x}px ${dlgAt.y}px"><div class="st-obs-win-h st-dlg-drag"><b>${esc(title)}</b><button class="st-ib" data-pact="rp-close" title="${esc(t("Close"))}">${ICON.close}</button></div>${body}${foot}</div></div>`;
function extWinHtml(id) {
  const win = X("modal", id);
  return win ? modalHtml(`st-x-dlg ${win.cls || ""}`, win.title, win.body, `<div class="st-dlg-f"><button class="btn" data-pact="rp-close">${t(paneBack ? "Back" : "Close")}</button></div>`) : "";
}
function openExtWin(c, id, back) {
  if (!X("modal", id)) return;
  paneBack = back && rpPane && !rpPane.startsWith("x:") ? rpPane : "";
  rpPane = `x:${id}`; fxOpen = "";
  c.render();
}
function settingsHtml(c, mode) {
  const tabs = setTabs(c, mode);
  if (!tabs.some(([id]) => id === setTab[mode])) setTab[mode] = tabs[0][0];
  const tab = setTab[mode];
  return modalHtml("st-set-dlg", t("Settings"),
    `<div class="st-set-body"><nav class="st-set-nav">${tabs.map(([id, label]) => `<button class="st-set-tab${id === tab ? " on" : ""}" data-pact="rp-tab" data-pane="${id}">${esc(label)}</button>`).join("")}</nav>
      <div class="st-set-pane" data-pane="${tab}">${setPaneHtml(c, mode, tab)}</div></div>`,
    `<div class="st-dlg-f"><button class="btn" data-pact="rp-close">${t("Close")}</button></div>`);
}
function addWinHtml(c, sc) {
  const b = (out, label) => `<button class="btn sm" data-pact="rp-audio" data-out="${out}">${out ? ICON.vol : ICON.mic}${label}</button>`;
  return modalHtml("st-add-dlg", t("Add Source"), `<div class="st-add-list">${addHtml(c, sc)}${b(0, t("Audio input capture"))}${b(1, t("Audio output capture"))}</div>`);
}
function audioWinHtml(c) {
  askAudioDevs(c);
  const m = mixOf(c), full = m.inputs.length >= MAX_INPUTS;
  const is = (d, part) => part.on && (part.device ? part.device === d.name : d.default);
  const used = (d, out) => is(d, out ? m.desktop : m.mic) || m.inputs.some((x) => x.device === d.name && x.out === out);
  const list = (devs, out) => devs.length ? devs.map((d) => { const on = used(d, out);
    return `<button class="st-aud-dev${on ? " on" : ""}" data-pact="aud-add" data-dev="${esc(d.name)}" data-out="${out ? 1 : 0}"${on || full ? " disabled" : ""}>${out ? ICON.vol : ICON.mic}<span>${esc(d.name)}</span><em>${on ? esc(t("In the mixer")) : d.default ? esc(t("Windows default")) : ""}</em></button>`; }).join("")
    : `<div class="st-none">${esc(t("Looking for devices…"))}</div>`;
  return modalHtml("st-aud-dlg", t("Add Audio Source"),
    `<div class="st-aud"><h4>${esc(t("Audio input capture"))}</h4><p class="st-dim">${esc(t("Microphones, virtual mics and cables, capture cards"))}</p><div class="st-aud-list">${list(audioDevs.inputs, false)}</div>
      <h4>${esc(t("Audio output capture"))}</h4><p class="st-dim">${esc(t("What plays on a device, such as a virtual cable or a second headset"))}</p><div class="st-aud-list">${list(audioDevs.outputs, true)}</div>
      ${full ? `<div class="st-none">${esc(t("The mixer holds up to {n} extra devices. Remove one in Settings, under Audio.", { n: MAX_INPUTS }))}</div>` : ""}</div>`,
    `<div class="st-dlg-f"><button class="btn" data-pact="rp-close">${t("Close")}</button></div>`);
}
function obsStatusHtml(c, mode) {
  if (mode === "stream") return X("statusBar") || "";
  const lv = run.running ? run.live || {} : {};
  const why = !recording() ? "" : lv.state === "recovering" ? t("The screen capture stopped and is starting again. The recording goes on.")
    : lv.on_cpu ? t("{encoder} did not start, so the processor does its work. Games may run slower.", { encoder: lv.on_cpu }) : "";
  return why ? `<div class="st-obs-status"><div class="note">${esc(why)}</div></div>` : "";
}
const DOCK_POP = '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
const DOCK_IN = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 14.500h16M12 11V6.500M9.500 9 12 11.500 14.500 9"/></svg>';
const DOCK_CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12.500 10 17.500 19 7"/></svg>';
const MIX_TURN = '<svg viewBox="0 0 24 24"><path d="M4 6.500h16M4 12h16M4 17.500h16"/><circle cx="15" cy="6.500" r="1.800"/><circle cx="8" cy="12" r="1.800"/><circle cx="13" cy="17.500" r="1.800"/></svg>';
const DOCK_BAR = 28, DOCK_ROOM = { view: [380, 230], gap: 1, tabs: 26 };
const DOCK_LEAST = { scenes: [120, 120], sources: [150, 120], mixer: [150, 180], transitions: [140, 110], controls: [130, 130], chat: [150, 160], feed: [150, 110], session: [150, 110], stats: [150, 90], notes: [130, 90] };
/** Which menu is open: "all" is the Docks menu, a dock's id the menu of its title bar. */
let docksMenu = "";
let dockBox = { x: 0, y: 0, w: 1300, h: 780 };
let dockSizes = null;
const dockRead = new WeakMap();
const pops = new Map();
let popTimer = 0;
const dockAll = (c) => (c.s.docks && typeof c.s.docks === "object" ? c.s.docks : (c.s.docks = {}));
function dockLay(c, mode, defs = dockDefs(c, mode)) {
  const all = dockAll(c), ids = defs.map((d) => d.id).join();
  if (dockRead.get(all[mode]) !== ids) { all[mode] = dkRead(all[mode], defs); dockRead.set(all[mode], ids); }
  return all[mode];
}
function dockDefs(c, mode) {
  const sc = liveScene(c), x = editList(c, sc).find((v) => v.id === sel);
  const ib = (pact, icon, title, off = false) => `<button class="st-ib" data-pact="${pact}" title="${esc(title)}"${off ? " disabled" : ""}>${icon}</button>`;
  const rec = recording(), n = recOf().markers || 0, flat = (dockAll(c)[mode] || {}).mix === "h", at = scenesOf(c).indexOf(sc), last = scenesOf(c).length - 1;
  const settingsBtn = `<button class="btn st-obs-c${rpPane === "settings" ? " on" : ""}" data-pact="rp-settings">${t("Settings")}</button>`;
  const studioBtn = `<button class="btn st-obs-c" data-pact="studio">${t("Studio Mode")}</button>`;
  const controls = () => (mode === "stream" ? [X("controls") || "", studioBtn, settingsBtn] : [
    rec ? `<button class="btn st-obs-c on-air" data-pact="rec-stop">${t("Stop Recording")}<b class="st-rp-time">${esc(recTime())}</b></button>`
      : `<button class="btn st-obs-c" data-pact="rec-start" title="${esc(t("Saved in your library under {folder}", { folder: recFolder(c) }))}"${clipsMode(c) && !(c.glint.status && c.glint.status.recording) ? " disabled" : ""}>${t("Start Recording")}</button>`,
    `<button class="btn st-obs-c" data-pact="rec-mark"${rec ? "" : " disabled"} title="${esc(t("Add a chapter marker to the recording"))}">${n ? t("Add Marker ({n})", { n }) : t("Add Marker")}</button>`,
    studioBtn, settingsBtn,
  ]).join("");
  const list = [
    { id: "scenes", title: t("Scenes"), w: 1, body: () => `${setHtml(c)}<div class="st-plist">${scenesHtml(c, true)}</div>
      <div class="st-obs-tools">${ib("sc-add", ICON.plus, t("New scene"))}${ib("sc-del", ICON.bin, t("Delete scene"), last < 1)}${ib("sc-dup", ICON.copy, t("Duplicate"))}${ib("sc-rename", ICON.pen, t("Rename"))}${ib("sc-up", ICON.up, t("Move up"), at < 1)}${ib("sc-down", ICON.down, t("Move down"), at >= last)}</div>` },
    { id: "sources", title: t("Sources"), w: 1.3, body: () => `<div class="st-plist">${listHtml(c, sc, true)}</div>
      <div class="st-obs-tools">${ib("rp-add", ICON.plus, t("Add Source"))}${ib("src-del", ICON.bin, t("Remove"), !x)}${ib("rp-props", ICON.gear, t("Properties"), !x)}${ib("src-up", ICON.up, t("Bring forward"), !x)}${ib("src-down", ICON.down, t("Send back"), !x)}</div>` },
    { id: "mixer", title: t("Audio Mixer"), cls: flat ? "st-obs-mixh" : "st-obs-mix", w: 1.6, body: () => `<div class="st-mixer">${mixerHtml(c)}</div>
      <div class="st-obs-tools">${ib("rp-audio", ICON.plus, t("Add Audio Source"), mixOf(c).inputs.length >= MAX_INPUTS)}<span class="st-grow"></span><button class="st-ib${flat ? "" : " on"}" data-pact="dock-mix" title="${esc(t("Vertical layout"))}" aria-pressed="${!flat}">${MIX_TURN}</button></div>` },
    { id: "transitions", title: t("Scene Transitions"), cls: "st-obs-trans", w: 0.9, body: () => `<div class="st-obs-pad"><select class="field" data-studio="transition"><option value="cut"${c.s.transition === "cut" ? " selected" : ""}>${t("Cut")}</option><option value="fade"${c.s.transition === "fade" ? " selected" : ""}>${t("Fade")}</option></select>${c.s.transition === "fade" ? `<label class="st-obs-dur"><span>${t("Duration")}</span><input class="field" type="number" data-native data-studio="fade_ms" min="${FADE_MS[0]}" max="${FADE_MS[1]}" step="50" value="${fadeMs(c)}"><span>ms</span></label>` : ""}</div>` },
    { id: "controls", title: t("Controls"), cls: "st-obs-ctl", w: 1, body: () => `<div class="st-obs-pad">${controls()}</div>` },
  ];
  if (mode === "stream") for (const d of X("docks") || []) if (d && d.id && !list.some((v) => v.id === d.id)) list.push(d);
  list.push({ id: "stats", title: t("Stats"), cls: "st-obs-stats", w: 0.9, extra: true, body: () => `<div class="st-stats">${statsHtml(c)}</div>` });
  list.push({ id: "notes", title: t("Notes"), cls: "st-obs-notes", w: 1, extra: true, body: () => `<div class="st-notes-w"><textarea class="field st-notes" spellcheck="true" placeholder="${esc(t("Notes for this stream"))}">${esc(typeof c.s.notes === "string" ? c.s.notes : "")}</textarea></div>` });
  return list;
}
const DOCK_GRIPS = ["n", "e", "s", "w", "ne", "se", "sw", "nw"].map((g) => `<i class="st-dk-rs st-dk-rs-${g}" data-rs="${g}" data-hold></i>`).join("");
function dockHtml(d, mode, popped = false, lock = false) {
  const btns = popped ? `<button class="st-ib" data-pact="dock-in" title="${esc(t("Dock"))}">${DOCK_IN}</button>`
    : lock ? "" : `<button class="st-ib" data-pact="dock-pop" title="${esc(t("Pop out"))}">${DOCK_POP}</button><button class="st-ib st-dk-x" data-pact="dock-hide" title="${esc(t("Close"))}">${ICON.close}</button>`;
  const name = popped || lock ? `<span class="st-dk-name">${esc(d.title)}</span>` : `<button class="st-dk-name" data-name aria-haspopup="menu">${esc(d.title)}</button>`;
  return `<section class="st-panel st-dk${d.cls ? ` ${d.cls}` : ""}" id="st-dk-${esc(d.id)}" data-dock="${esc(d.id)}" aria-label="${esc(d.title)}"><h3 class="st-dk-h" data-hold>${name}<span class="st-dk-btns">${btns}</span></h3>${d.body()}${popped || lock ? "" : DOCK_GRIPS}</section>`;
}
const dockHere = (mode, L, defs) => (id) => defs.some((d) => d.id === id) && !L.off.includes(id) && !pops.has(`${mode}:${id}`);
function dockPlace(mode, L, defs, without = "") {
  const here = dockHere(mode, L, defs), least = (id) => (defs.find((d) => d.id === id) || {}).min || DOCK_LEAST[id] || [150, 120];
  return dkPlace(dkShown(L.tree, (id) => here(id) && !L.up.includes(id) && id !== without), dockBox, { ...DOCK_ROOM, of: least });
}
function dockAreaHtml(c, mode, view) {
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs), here = dockHere(mode, L, defs);
  const ids = [...dockPlace(mode, L, defs).groups.flatMap((g) => g.ids), ...L.up.filter(here)];
  return `<div class="st-dk-area${L.lock ? " st-dk-locked" : ""}"><div class="st-obs-view">${view}</div>${ids.map((id) => dockHtml(defs.find((d) => d.id === id), mode, false, L.lock)).join("")}<div class="st-dk-lines"></div><div class="st-dk-land" hidden></div></div>`;
}
function dockMenuHtml(c, mode) {
  if (!docksMenu) return "";
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs);
  const item = (pact, label, on = null, data = "", note = "") => `<button class="st-dk-mi" role="${on === null ? "menuitem" : "menuitemcheckbox"}"${on === null ? "" : ` aria-checked="${on}"`} tabindex="-1" data-pact="${pact}"${data}><span class="st-dk-check">${on ? DOCK_CHECK : ""}</span><span>${esc(label)}</span>${note ? `<em>${esc(note)}</em>` : ""}</button>`;
  const line = `<div class="st-dk-sep" role="separator"></div>`;
  const menu = (label, body) => `<div class="st-dk-menu" role="menu" aria-label="${esc(label)}">${body}</div>`;
  if (docksMenu !== "all") {
    const d = defs.find((v) => v.id === docksMenu);
    if (!d) return "";
    const go = (to, label) => item("dock-go", label, null, ` data-dock="${esc(d.id)}" data-to="${to}"`);
    return menu(d.title, go("left", t("Move to the left")) + go("right", t("Move to the right")) + go("top", t("Move to the top")) + go("bottom", t("Move to the bottom")) + line + go("float", L.up.includes(d.id) ? t("Dock") : t("Float")));
  }
  return menu(t("Docks"), defs.map((d) => item("dock-toggle", d.title, !L.off.includes(d.id), ` data-dock="${esc(d.id)}"`, pops.has(`${mode}:${d.id}`) ? t("In its own window") : "")).join("") + line
    + item("dock-lock", t("Lock docks"), L.lock) + item("dock-reset", t("Reset docks")) + line
    + item("dock-full", t("Full-height docks on the left"), L.full.left, ' data-side="left"') + item("dock-full", t("Full-height docks on the right"), L.full.right, ' data-side="right"'));
}
function dockDocs() {
  const out = [document];
  for (const p of pops.values()) if (p.win && !p.win.closed) out.push(p.win.document);
  return out;
}
const qsAll = (sel) => dockDocs().flatMap((d) => [...d.querySelectorAll(sel)]);
function popOut(c, mode, id, again = false) {
  const key = `${mode}:${id}`, L = dockLay(c, mode);
  const had = pops.get(key);
  if (had && had.win && !had.win.closed) { had.win.focus(); return; }
  const sec = document.querySelector(`.st-dk-area > [data-dock="${CSS.escape(id)}"]`), r = sec ? sec.getBoundingClientRect() : null;
  const at = L.at[id] || {};
  const w = Math.round(clamp(+at.w || (r ? Math.max(r.width, 300) : 360), 220, 2400)), h = Math.round(clamp(+at.h || (r ? Math.max(r.height, 320) : 420), 140, 1600));
  const left = Math.round(Number.isFinite(+at.x) && at.x !== undefined ? +at.x : window.screenX + (r ? r.left : 80) + 24);
  const top = Math.round(Number.isFinite(+at.y) && at.y !== undefined ? +at.y : window.screenY + (r ? r.top : 80) - 40);
  let win = null;
  try { win = window.open("", `glint-dock-${mode}-${id}`, `popup,width=${w},height=${h},left=${left},top=${top}`); } catch { win = null; }
  if (!win) { if (!again) c.flash(t("The dock's window could not be opened"), true); return; }
  const p = { win, mode, id, sig: "" };
  pops.set(key, p);
  if (!L.out.includes(id)) { L.out.push(id); c.save(); }
  popSetup(c, p);
  docksMenu = "";
  c.render();
  if (!document.querySelector(".st-obs")) popDraw(c);
  if (!popTimer) popTimer = setInterval(() => popWatch(c), 700);
}
const poppedBack = new Set();
/** Opens the windows again that docks had when the page closed: with the first look at their page, never over a game. */
function popsBack(c, mode, L, defs) {
  if (poppedBack.has(mode) || !inSight()) return;
  poppedBack.add(mode);
  const ids = L.out.filter((id) => defs.some((d) => d.id === id) && !L.off.includes(id) && !pops.has(`${mode}:${id}`));
  if (ids.length) setTimeout(() => ids.forEach((id) => popOut(c, mode, id, true)), 0);
}
/** Where a dock's window is. Windows puts a minimized one far outside. */
function popPlace(c, p) {
  if (p.win.screenX > -30000) dockLay(c, p.mode).at[p.id] = { x: p.win.screenX, y: p.win.screenY, w: p.win.innerWidth, h: p.win.innerHeight };
}
function popSetup(c, p) {
  const d = p.win.document;
  if (!d.body) d.documentElement.append(d.createElement("body"));
  popStyles(p);
  d.body.innerHTML = `<div class="plug-page st-pop-page" data-plugin="${p.mode === "stream" ? "stream" : "recording"}"><div class="st-obs st-obs-pop" data-mode="${p.mode}"></div></div>`;
  d.addEventListener("change", (e) => { if (e.target.matches("[data-studio]")) studioSet(c, e.target); });
  d.addEventListener("keydown", keepNot, true);
  d.addEventListener("keydown", (e) => { if (kbPressed(e)) e.stopPropagation(); }, true);
  d.addEventListener("keyup", (e) => { if (kbBound(e.code)) kbSend(e, false); }, true);
  p.win.addEventListener("blur", () => { c.invoke("window_left").catch(() => {}); });
  d.addEventListener("keydown", removedBack);
  const pressEnd = () => {
    if (!p.press) return;
    p.press = null;
    if (p.owed) { p.owed = false; setTimeout(() => popDraw(c), 0); }
  };
  d.addEventListener("pointerdown", (e) => { p.press = e.button === 0 ? e.target.closest?.(PRESSABLE) : null; }, true);
  d.addEventListener("pointermove", (e) => { if (!(e.buttons & 1)) pressEnd(); }, true);
  for (const type of ["pointerup", "pointercancel"]) d.addEventListener(type, pressEnd, true);
  p.win.addEventListener("blur", pressEnd);
  for (const type of ["click", "change", "input", "contextmenu", "dblclick"]) {
    d.addEventListener(type, (e) => {
      if (e.__glintFwd) return;
      const Ctor = /^(click|contextmenu|dblclick)$/.test(type) ? MouseEvent : Event;
      const ev = new Ctor(type, { bubbles: true, cancelable: true, button: e.button, buttons: e.buttons, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey });
      Object.defineProperty(ev, "target", { get: () => e.target });
      Object.defineProperty(ev, "__glintFwd", { value: true });
      document.dispatchEvent(ev);
      if (ev.defaultPrevented) e.preventDefault();
      if (type !== "input") setTimeout(() => popDraw(c), 0);
    });
  }
  d.addEventListener("keydown", (e) => { if (e.key === "Escape" && (docksMenu || rpPane)) { docksMenu = ""; rpPane = ""; paneBack = ""; c.render(); popDraw(c); } });
  p.win.addEventListener("beforeunload", () => {
    if (d.activeElement) d.activeElement.blur();
    try { popPlace(c, p); c.save(); } catch {}
  });
}
function popStyles(p) {
  const d = p.win.document, de = document.documentElement;
  const sig = [de.className, de.getAttribute("style") || "", de.dataset.theme || "", document.body.className, document.head.children.length, [...document.querySelectorAll("head style")].reduce((n, s) => n + s.textContent.length, 0)].join("|");
  if (sig === p.sig) return;
  p.sig = sig;
  d.documentElement.className = de.className;
  for (const a of [...d.documentElement.attributes]) if (a.name !== "class") d.documentElement.removeAttribute(a.name);
  for (const a of de.attributes) if (a.name !== "class") d.documentElement.setAttribute(a.name, a.value);
  d.head.replaceChildren(...[...document.head.querySelectorAll('meta[charset], link[rel="stylesheet"], style')].map((n) => {
    const k = d.importNode(n, true);
    if (n.tagName === "LINK") k.href = n.href;
    return k;
  }));
  d.body.className = `${document.body.className} st-pop-body`.trim();
}
function popDraw(c) {
  for (const [key, p] of pops) {
    if (!p.win || p.win.closed) continue;
    const defs = dockDefs(c, p.mode), d = defs.find((v) => v.id === p.id);
    if (!d) { p.win.close(); pops.delete(key); continue; }
    popStyles(p);
    const doc = p.win.document, host = doc.querySelector(".st-obs-pop");
    if (!host) continue;
    if (p.press && p.press.isConnected) { p.owed = true; continue; }
    const want = `${d.title} - Glint`;
    if (doc.title !== want) doc.title = want;
    const typing = doc.activeElement && /^(INPUT|TEXTAREA)$/.test(doc.activeElement.tagName) && doc.activeElement.type !== "range" && host.contains(doc.activeElement);
    if (typing && (!doc.activeElement.matches(".st-rename") || doc.activeElement.dataset.id === renaming)) continue;
    const prev = host.querySelector(".st-plist, .st-chat-list"), scroll = prev ? prev.scrollTop : 0, at = doc.activeElement && doc.activeElement.dataset.fader;
    host.innerHTML = dockHtml(d, p.mode, true);
    popAfter(c, host, d);
    const now = host.querySelector(".st-plist");
    if (now) now.scrollTop = scroll;
    if (at) host.querySelector(`[data-fader="${at}"]`)?.focus({ preventScroll: true });
  }
}
function popAfter(c, host, d) {
  renameAfter(c, host);
  if (typeof d.after === "function") { try { d.after(host); } catch (e) { console.error("Glint Recording: a dock's after failed", e); } }
  meters(c);
}
function popWatch(c) {
  let gone = false;
  if (leaving) return;
  for (const [key, p] of pops) {
    const L = dockLay(c, p.mode);
    if (!p.win || p.win.closed) { pops.delete(key); L.out = L.out.filter((id) => id !== p.id); c.save(); gone = true; continue; }
    // A window that ends with Glint has no time to say where it was.
    const at = `${p.win.screenX},${p.win.screenY},${p.win.innerWidth},${p.win.innerHeight}`, still = at === p.at;
    p.at = at;
    if (still && at !== p.kept) { p.kept = at; popPlace(c, p); c.save(); }
  }
  if (!pops.size) { clearInterval(popTimer); popTimer = 0; }
  if (gone) c.render();
}
function popIn(c, mode, id) {
  const key = `${mode}:${id}`, p = pops.get(key), L = dockLay(c, mode);
  pops.delete(key);
  L.out = L.out.filter((v) => v !== id);
  if (p && p.win && !p.win.closed) { try { popPlace(c, p); } catch {} p.win.close(); }
  c.save(); c.render();
}
let leaving = false;
window.addEventListener("beforeunload", () => { leaving = true; for (const p of pops.values()) try { p.win.close(); } catch {} });
function statsHtml(c) {
  const st = c.glint.status || {}, live = (run.running && run.live) || {}, outs = live.outs || {};
  const row = (k, v, cls = "") => `<div class="st-stat${cls ? ` ${cls}` : ""}"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
  const dropped = Math.max(0, ...Object.values(outs).map((o) => +o.dropped || 0)), pct = live.frames ? (dropped / live.frames) * 100 : 0;
  const own = asBegun(c), want = status.running || !recPic ? streamFps(own) : recFps(own), part = live.fps / want;
  // A window that draws fewer pictures gives fewer: only a screen always has the wanted rate.
  const slow = !live.fps || liveKind(c) !== "monitor" ? "" : part < 0.8 ? "bad" : part < 0.95 ? "warn" : "";
  return row(t("Streaming"), status.running ? uptime() : t("Off"), status.running ? "on" : "")
    + row(t("Recording"), recording() ? recTime() : t("Off"), recording() ? "on" : "")
    + row(t("Frame rate"), live.fps ? t("{fps} of {want} fps", { fps: live.fps, want }) : "–", slow)
    + (status.running ? row(t("Dropped frames (network)"), `${dropped} (${pct.toFixed(1)}%)`, dropped && pct >= 1 ? "bad" : "") : "")
    + Object.entries(outs).map(([id, o]) => row(X("siteName", id) || id, X("siteWord", id) || "", o.state === "failed" ? "bad" : "")).join("")
    + (space > 0 ? row(t("Disk space"), fmtSize(space), space < 2 ** 30 ? "bad" : space < 5 * 2 ** 30 ? "warn" : "") : "")
    + row(t("CPU (Glint)"), `${(+st.cpu_pct || 0).toFixed(1)}%`)
    + row(t("Memory (Glint)"), `${Math.round((+(st.ram_total > 0 ? st.ram_total : (st.ram_app || 0) + (st.ram_ffmpeg || 0)) || 0) / 1048576)} MB`);
}
let statsTimer = 0, space = 0, spaceAt = 0;
function statsWatch(c) {
  if (statsTimer) return;
  statsTimer = setInterval(() => {
    const els = qsAll(".st-stats");
    if (!els.length) { clearInterval(statsTimer); statsTimer = 0; return; }
    if (Math.abs(Date.now() - spaceAt) > 10000) { spaceAt = Date.now(); c.invoke("record_space").then((v) => { space = v || 0; }).catch(() => {}); }
    const html = statsHtml(c);
    for (const el of els) if (el.innerHTML !== html) el.innerHTML = html;
  }, 1000);
}
document.addEventListener("input", (e) => {
  if (!e.target || !e.target.dataset || !("widIn" in e.target.dataset)) return;
  widgetText = e.target.value;
  const dlg = e.target.closest(".st-dlg"), n = widgetLinks().filter((x) => !x.why).length, add = dlg.querySelector('[data-pact="wid-take"]');
  dlg.querySelector(".st-wid-list").innerHTML = widgetListHtml();
  add.disabled = !n; add.textContent = n > 1 ? t("Add {n}", { n }) : t("Add");
});
document.addEventListener("change", (e) => { if (e.target && e.target.dataset && "setUse" in e.target.dataset) { setUse(ctx, e.target.value); ctx.save(); ctx.render(); } });
document.addEventListener("input", (e) => { const n = e.target && e.target.closest && e.target.closest(".st-notes"); if (n) { ctx.s.notes = n.value.slice(0, 20000); ctx.save(); } });
/* ---------- the docks on the page ----------
   docktree.js says where everything is; here it is only put there. Every dock is a child of .st-dk-area at all times, so
   that moving one never takes its web page, scroll place or typed text from it. */
const dockArea = () => document.querySelector(".st-obs > .st-dk-area");
const dockSec = (area, id) => area.querySelector(`:scope > [data-dock="${CSS.escape(id)}"]`);
function dockPut(el, b) {
  let moved = false;
  for (const [k, v] of [["left", b.x], ["top", b.y], ["width", b.w], ["height", b.h]]) if (el.style[k] !== `${v}px`) { el.style[k] = `${v}px`; moved = true; }
  return moved;
}
function dockLinesHtml(P, defs) {
  const title = (id) => esc((defs.find((d) => d.id === id) || {}).title || id);
  const tabs = P.groups.filter((g) => g.ids.length > 1).map((g) => `<div class="st-dk-tabs" role="tablist" data-tabs="${esc(g.ids[0])}">${g.ids.map((id) => `<button class="st-dk-tab" role="tab" id="st-tab-${esc(id)}" data-tab="${esc(id)}" aria-controls="st-dk-${esc(id)}">${title(id)}</button>`).join("")}</div>`);
  const next = (b) => { const kid = b.split.kids[b.k + (b.view >= 0 && b.k < b.view ? 0 : 1)]; return title(dkIds(kid)[0]); };
  return tabs.join("") + P.borders.map((b) => `<div class="st-dk-split${b.dir === "col" ? " st-dk-hsplit" : ""}" role="separator" tabindex="0" data-hold data-border="${b.key}" aria-orientation="${b.dir === "row" ? "vertical" : "horizontal"}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(t("Drag to size"))}: ${next(b)}" title="${esc(t("Drag to size"))}"></div>`).join("");
}
function dockDraw(area, mode, P, L, defs, lifted = "") {
  const here = dockHere(mode, L, defs), room = dockPut(area.querySelector(":scope > .st-obs-view"), P.view);
  for (const sec of area.querySelectorAll(":scope > .st-dk")) {
    const id = sec.dataset.dock, g = P.groups.find((x) => x.ids.includes(id)), z = L.up.indexOf(id), up = !g && z >= 0 && here(id);
    if (id === lifted) continue;
    sec.classList.toggle("st-dk-float", up);
    sec.style.zIndex = up ? 3 + z : "";
    sec.hidden = g ? g.on !== id : !up;
    const tabs = !!g && g.ids.length > 1;
    if (tabs) { sec.setAttribute("role", "tabpanel"); sec.setAttribute("aria-labelledby", `st-tab-${id}`); } else { sec.removeAttribute("role"); sec.removeAttribute("aria-labelledby"); }
    if (g) dockPut(sec, tabs ? { ...g, h: g.h - DOCK_ROOM.tabs } : g);
    else if (up) dockPut(sec, dkInside(L.float[id], dockBox, DOCK_BAR));
  }
  const lines = area.querySelector(":scope > .st-dk-lines"), html = dockLinesHtml(P, defs);
  if (lines.__html !== html) lines.innerHTML = lines.__html = html;
  for (const g of P.groups) if (g.ids.length > 1) {
    const bar = lines.querySelector(`[data-tabs="${CSS.escape(g.ids[0])}"]`);
    dockPut(bar, { x: g.x, y: g.y + g.h - DOCK_ROOM.tabs, w: g.w, h: DOCK_ROOM.tabs });
    for (const b of bar.children) { const on = b.dataset.tab === g.on; b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1; }
  }
  const els = lines.querySelectorAll(".st-dk-split");
  P.borders.forEach((b, i) => { dockPut(els[i], b); els[i].setAttribute("aria-valuenow", Math.round((100 * b.px[b.k]) / (b.px[b.k] + b.px[b.k + 1]))); });
  if (room) webFit(area);
}
function dockFit(c, area, mode) {
  if (area.clientWidth && area.clientHeight) dockBox = { x: 0, y: 0, w: area.clientWidth, h: area.clientHeight };
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs);
  dockDraw(area, mode, dockPlace(mode, L, defs), L, defs);
}
function dockSet(c, mode, L) {
  dockAll(c)[mode] = L;
  c.save();
  const area = dockArea();
  if (area && obsMode === mode) dockFit(c, area, mode);
}
function dockNow(c, mode, id) {
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs);
  return (L.up.includes(id) && dkInside(L.float[id], dockBox, DOCK_BAR)) || dockPlace(mode, L, defs).groups.find((g) => g.ids.includes(id)) || { x: 40, y: 40, w: 320, h: 270 };
}
const dockPx = (b, side) => (side === "left" || side === "right" ? Math.min(b.w, dockBox.w * 0.45) : Math.min(b.h, dockBox.h * 0.45));
function dockFloat(c, mode, id) {
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs);
  if (L.up.includes(id)) return dkHome(L, id);
  const b = dockNow(c, mode, id), { view } = dockPlace(mode, L, defs), h = Math.min(b.h, 420);
  // Above the bar under the preview, whose Docks button stays in reach.
  return dkLand(L, id, { how: "float", box: dkInside(L.float[id] || { x: b.x + 24, y: clamp(b.y - 24, 0, Math.max(0, view.y + view.h - 60 - h)), w: clamp(b.w, 240, 420), h }, dockBox, DOCK_BAR) });
}
/** The pointer may be gone already, after a quick flick. Without the capture the window still hears it. */
const dockHold = (area, e) => { try { area.setPointerCapture(e.pointerId); } catch {} };
/** Follows the pointer until it is let go. Esc, a button found up, or the pointer or the page being gone ends it with `cancel`. */
function dockTrack(area, e, { move, drop, cancel }) {
  let last = e, frame = 0;
  const step = () => { frame = 0; if (area.isConnected) move(last); };
  const mine = (fn) => (ev) => { if (ev.pointerId === e.pointerId) fn(ev); };
  const on = mine((ev) => { if (!(ev.buttons & 1) || !area.isConnected) return off(); last = ev; if (!frame) frame = requestAnimationFrame(step); });
  const end = (ok) => {
    cancelAnimationFrame(frame);
    for (const h of heard) window.removeEventListener(...h);
    if (!area.isConnected) return;
    if (ok) { move(last); drop(); } else cancel();
  };
  const up = mine((ev) => { last = ev; end(true); }), off = () => end(false);
  // A finger's own capture ends when the area takes it.
  const lost = mine((ev) => { if (ev.target === area || !area.isConnected) off(); });
  const key = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); off(); } };
  const heard = [["pointermove", on], ["pointerup", up], ["pointercancel", mine(off)], ["lostpointercapture", lost], ["blur", off], ["keydown", key, true]];
  for (const h of heard) window.addEventListener(...h);
}
function dockDown(c, area, mode, e) {
  if (e.button !== 0) return;
  const on = (sel_) => e.target.closest(sel_), sec = on(".st-dk-area > .st-dk"), split = on(".st-dk-split"), grip = on(".st-dk-rs"), tab = on(".st-dk-tab"), locked = dockLay(c, mode).lock;
  if (sec && sec.classList.contains("st-dk-float") && dockLay(c, mode).up.at(-1) !== sec.dataset.dock) dockSet(c, mode, dkRaise(dockLay(c, mode), sec.dataset.dock));
  if (split) return dockPull(c, area, mode, split, e);
  if (grip) return dockGrow(c, area, mode, sec, grip.dataset.rs, e);
  if (locked || (!tab && !on(".st-dk-h")) || on(".st-dk-btns")) return;
  const id = (tab || sec).dataset[tab ? "tab" : "dock"];
  let lift = null;
  dockTrack(area, e, {
    move: (ev) => {
      if (!lift && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      lift = lift || dockLift(c, area, mode, id, tab, e);
      lift.move(ev);
    },
    drop: () => { if (lift) lift.drop(); },
    cancel: () => { if (lift) lift.cancel(); },
  });
}
function dockPull(c, area, mode, split, e) {
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs), b = dockPlace(mode, L, defs).borders.find((x) => x.key === split.dataset.border);
  if (!b) return;
  e.preventDefault(); split.focus({ preventScroll: true });
  dockHold(area, e);
  let next = L;
  const show = (now) => dockDraw(area, mode, dockPlace(mode, now, defs), now, defs), done = () => { split.classList.remove("dragging"); area.classList.remove("st-dk-pulling"); };
  split.classList.add("dragging"); area.classList.add("st-dk-pulling");
  dockTrack(area, e, {
    move: (ev) => { next = { ...L, tree: dkPull(L.tree, b, Math.round(b.dir === "row" ? ev.clientX - e.clientX : ev.clientY - e.clientY)) }; show(next); },
    drop: () => { done(); if (next.tree !== L.tree) dockSet(c, mode, next); },
    cancel: () => { done(); show(L); },
  });
}
function dockGrow(c, area, mode, sec, edge, e) {
  e.preventDefault();
  const id = sec.dataset.dock, was = dockNow(c, mode, id), min = [160, 110];
  let b = was;
  dockHold(area, e);
  dockTrack(area, e, {
    move: (ev) => {
      const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
      const w = edge.includes("e") ? Math.max(min[0], was.w + dx) : edge.includes("w") ? Math.max(min[0], was.w - dx) : was.w;
      const h = edge.includes("s") ? Math.max(min[1], was.h + dy) : /^n/.test(edge) ? Math.max(min[1], was.h - dy) : was.h;
      b = dkInside({ x: edge.includes("w") ? was.x + was.w - w : was.x, y: /^n/.test(edge) ? was.y + was.h - h : was.y, w, h }, dockBox, DOCK_BAR);
      dockPut(sec, b);
    },
    drop: () => { const L = dockLay(c, mode); dockSet(c, mode, { ...L, float: { ...L.float, [id]: b } }); },
    cancel: () => dockPut(sec, was),
  });
}
/** Takes a dock out of the layout and lets it float under the pointer; the others show how they would lie. */
function dockLift(c, area, mode, id, tab, from) {
  const defs = dockDefs(c, mode), L = dockLay(c, mode, defs), b = dockNow(c, mode, id), out = area.getBoundingClientRect(), rest = dockPlace(mode, L, defs, id);
  const sec = dockSec(area, id), land = area.querySelector(":scope > .st-dk-land");
  const grab = { x: clamp(from.clientX - out.left - b.x, 8, b.w - 8), y: tab ? DOCK_BAR / 2 : from.clientY - out.top - b.y };
  let hit = null, said = "-", at = b;
  // The page is not drawn again while the pressed button is in it (pressHolds in app.js).
  if (tab) { tab.hidden = true; area.append(tab); }
  dockHold(area, from);
  area.classList.add("st-dk-moving");
  sec.hidden = false;
  sec.classList.add("st-dk-float", "st-dk-lift");
  sec.style.zIndex = "";
  dockPut(sec, { x: 0, y: 0, w: b.w, h: b.h });
  const done = () => {
    area.classList.remove("st-dk-moving");
    sec.classList.remove("st-dk-lift");
    sec.style.translate = "";
    land.hidden = true;
    if (tab) tab.remove();
  };
  return {
    move: (ev) => {
      const x = ev.clientX - out.left, y = ev.clientY - out.top;
      at = { x: x - grab.x, y: y - grab.y, w: b.w, h: b.h };
      sec.style.translate = `${Math.round(at.x)}px ${Math.round(at.y)}px`;
      hit = dkHit(rest, x, y, L.full, DOCK_ROOM.tabs);
      if (hit && hit.how === "side") hit.px = dockPx(b, hit.side);
      const say = JSON.stringify(hit);
      if (say === said) return;
      said = say;
      const next = hit && dkLand(L, id, hit), P = next ? dockPlace(mode, next, defs) : rest;
      dockDraw(area, mode, hit && hit.how !== "tab" ? P : rest, L, defs, id);
      land.hidden = !hit;
      if (hit) dockPut(land, P.groups.find((g) => g.ids.includes(id)));
    },
    drop: () => { done(); dockSet(c, mode, dkLand(L, id, hit || { how: "float", box: dkInside(at, dockBox, DOCK_BAR) })); },
    cancel: () => { done(); dockFit(c, area, mode); },
  };
}
function dockKeys(c, area, mode, e) {
  const split = e.target.closest(".st-dk-split"), tab = e.target.closest(".st-dk-tab");
  if (split) {
    const defs = dockDefs(c, mode), L = dockLay(c, mode, defs), b = dockPlace(mode, L, defs).borders.find((x) => x.key === split.dataset.border);
    const way = { row: { ArrowLeft: -1, ArrowRight: 1 }, col: { ArrowUp: -1, ArrowDown: 1 } }[b ? b.dir : "row"][e.key];
    if (!b || !way) return;
    e.preventDefault(); e.stopPropagation();
    dockSet(c, mode, { ...L, tree: dkPull(L.tree, b, way * (e.shiftKey ? 50 : 10)) });
  } else if (tab) {
    const all = [...tab.parentNode.children], i = all.indexOf(tab), to = { ArrowLeft: all[(i + all.length - 1) % all.length], ArrowRight: all[(i + 1) % all.length], Home: all[0], End: all.at(-1) }[e.key];
    if (!to) return;
    e.preventDefault(); e.stopPropagation();
    dockPick(c, mode, to.dataset.tab); to.focus();
  }
}
const dockPick = (c, mode, id) => { const L = dockLay(c, mode); dockSet(c, mode, { ...L, tree: dkPick(L.tree, id) }); };
function dockMenuOpen(c, which) { docksMenu = which; c.render(); }
/** Closes the menu and gives the focus back to what opened it. */
function dockMenuClose(c) {
  const which = docksMenu;
  docksMenu = ""; c.render();
  const from = document.querySelector(which === "all" ? '.st-obs-bar [data-pact="dock-menu"]' : `.st-dk-area > [data-dock="${CSS.escape(which)}"] .st-dk-name`);
  if (from) from.focus({ preventScroll: true });
}
function dockMenuBind(c, root) {
  const menu = root.querySelector(".st-dk-menu");
  if (!menu) return;
  const from = root.querySelector(docksMenu === "all" ? '.st-obs-bar [data-pact="dock-menu"]' : `.st-dk-area > [data-dock="${CSS.escape(docksMenu)}"] > h3`);
  if (!from) { docksMenu = ""; menu.remove(); return; }
  const a = from.getBoundingClientRect(), m = menu.getBoundingClientRect(), below = a.bottom + 4;
  menu.style.left = `${clamp(docksMenu === "all" ? a.right - m.width : a.left, 8, window.innerWidth - m.width - 8)}px`;
  menu.style.top = `${Math.max(8, below + m.height <= window.innerHeight - 8 ? below : a.top - m.height - 4)}px`;
  if (!kept || !kept.focus || !kept.focus.menu) menu.querySelector("button").focus({ preventScroll: true });
  menu.addEventListener("keydown", (e) => {
    const all = [...menu.querySelectorAll("button")], i = all.indexOf(document.activeElement);
    const to = { ArrowDown: all[(i + 1) % all.length], ArrowUp: all[(i + all.length - 1) % all.length], Home: all[0], End: all.at(-1) }[e.key];
    if (to) { e.preventDefault(); to.focus(); } else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); dockMenuClose(c); }
  });
}
document.addEventListener("pointerdown", (e) => {
  const menu = docksMenu && document.querySelector(".st-dk-menu");
  if (!menu || menu.contains(e.target) || e.target.closest('[data-pact="dock-menu"]')) return;
  docksMenu = ""; menu.remove();
  const b = document.querySelector('.st-obs-bar [data-pact="dock-menu"]');
  if (b) { b.classList.remove("on"); b.setAttribute("aria-expanded", "false"); }
}, true);
function dockAct(name, el, c) {
  if (!name.startsWith("dock-")) { if (docksMenu) { docksMenu = ""; c.render(); } return false; }
  const of = (k) => { const at = el.closest(`[data-${k}]`); return at ? at.dataset[k] : ""; };
  const mode = of("mode") || obsMode, id = of("dock"), L = dockLay(c, mode), key = `${mode}:${id}`;
  const done = (next) => { dockAll(c)[mode] = next; c.save(); c.render(); return true; };
  if (name === "dock-menu") { if (docksMenu) dockMenuClose(c); else dockMenuOpen(c, "all"); return true; }
  if (name === "dock-pop") { popOut(c, mode, id); return true; }
  if (name === "dock-in") { popIn(c, mode, id); return true; }
  if (name === "dock-hide") return done(dkShow(L, id, false));
  if (name === "dock-toggle") {
    if (pops.has(key)) { popIn(c, mode, id); return true; }
    return done(dkShow(L, id, L.off.includes(id)));
  }
  if (name === "dock-lock") return done({ ...L, lock: !L.lock });
  if (name === "dock-full") return done(dkFull(L, el.dataset.side, !L.full[el.dataset.side]));
  if (name === "dock-mix") return done({ ...L, mix: L.mix === "h" ? "v" : "h" });
  if (name === "dock-go") {
    const to = el.dataset.to, next = to === "float" ? dockFloat(c, mode, id) : dkLand(L, id, { how: "side", side: to, edge: true, px: dockPx(dockNow(c, mode, id), to) });
    dockAll(c)[mode] = next; c.save(); dockMenuClose(c); return true;
  }
  if (name === "dock-reset") {
    for (const [k, p] of pops) if (p.mode === mode) { try { p.win.close(); } catch {} pops.delete(k); }
    docksMenu = "";
    return done({ ...dkRead(null, dockDefs(c, mode)), mix: L.mix });
  }
  return false;
}
function dockBind(c, root, mode) {
  const area = root.querySelector(".st-dk-area"), defs = dockDefs(c, mode), L = dockLay(c, mode, defs), here = dockHere(mode, L, defs);
  if (dockSizes) dockSizes.disconnect();
  dockSizes = new ResizeObserver(() => { if (area.isConnected && !area.matches(".st-dk-moving, .st-dk-pulling") && (area.clientWidth !== dockBox.w || area.clientHeight !== dockBox.h)) dockFit(c, area, mode); });
  dockSizes.observe(area);
  area.addEventListener("pointerdown", (e) => dockDown(c, area, mode, e));
  area.addEventListener("keydown", (e) => dockKeys(c, area, mode, e));
  area.addEventListener("click", (e) => {
    const tab = e.target.closest(".st-dk-tab"), name = e.target.closest("[data-name]");
    if (tab) dockPick(c, mode, tab.dataset.tab);
    else if (name && e.detail === 0) dockMenuOpen(c, name.closest("[data-dock]").dataset.dock);
  });
  const title = (e) => { const h = e.target.closest(".st-dk-area > .st-dk > .st-dk-h"); return h && !dockLay(c, mode).lock && !e.target.closest(".st-dk-btns") ? h.parentNode.dataset.dock : ""; };
  // A title that is dragged does not take the focus, but a text box being typed in still gives it up.
  area.addEventListener("mousedown", (e) => { if (title(e)) { e.preventDefault(); if (document.activeElement !== document.body) document.activeElement.blur(); } });
  area.addEventListener("dblclick", (e) => { const id = title(e); if (id) dockSet(c, mode, dockFloat(c, mode, id)); });
  area.addEventListener("contextmenu", (e) => { const id = title(e); if (id) { e.preventDefault(); dockMenuOpen(c, id); } });
  dockMenuBind(c, root);
  statsWatch(c);
  for (const d of defs) if (typeof d.after === "function" && here(d.id)) {
    const sec = dockSec(area, d.id);
    if (sec) try { d.after(sec); } catch (e) { console.error("Glint Recording: a dock's after failed", e); }
  }
  popDraw(c);
  popsBack(c, mode, L, defs);
}

/* ---------- what a redraw must not take away ----------
   Drawing the page puts all of it there anew. The pictures that run (cameras, videos, web pages) and the box that is being
   typed in are moved over from the page before, which moveBefore does without stopping them. A box taken out of the page
   would fire its change event half-way through the text, and a copy of it none at all. */
const KEEP_RUNS = ".st-stage iframe.st-webpg, .st-stage video", KEEP_SCROLL = [".st-plist", ".st-mixer", ".st-obs-pad", ".st-stats", ".st-notes", ".st-chat-list", ".st-feed-list", ".st-ses", ".st-studio .st-dock",
  ".st-set-nav", ".st-set-pane", ".st-obs-win-b", ".st-obs-fxwin", ".st-props", ".st-add-list", ".st-aud", ".st-wid-b", ".st-left-list", ".st-x-dlg", ".st-x-dlg *:not(option)", ".st-pv-menu"].join();
// The menus and dialogs over the page see to their own focus.
const KEEP_FOCUS = ".st-dk-area > .st-dk, .st-dk-lines, .st-obs-bar, .st-obs-win, .st-dk-menu";
const KEEP_TYPED = ":is(input, textarea):is([data-st], [data-studio])";
const keepTyped = new WeakSet();
document.addEventListener("input", (e) => { if (e.target.matches && e.target.matches(KEEP_TYPED)) keepTyped.add(e.target); }, true);
document.addEventListener("change", (e) => keepTyped.delete(e.target), true);
/** Esc puts back what was there before the typing. */
function keepNot(e) {
  if (e.key !== "Escape" || !e.target.matches || !e.target.matches(KEEP_TYPED)) return;
  e.target.value = e.target.defaultValue;
  e.target.dispatchEvent(new Event("input", { bubbles: true }));
  keepTyped.delete(e.target);
}
document.addEventListener("keydown", keepNot, true);
let kept = null;
const keepRun = (el) => JSON.stringify([el.closest(".st-stage").dataset.role, el.closest("[data-src]").dataset.src, el.tagName, el.getAttribute("src"), el.getAttribute("allow")]);
const keepName = (el) => {
  const own = [...el.attributes].filter((a) => a.name.startsWith("data-")).map((a) => `${a.name}=${a.value}`).join("|"), dock = el.closest("[data-dock]");
  return `${dock && dock !== el ? dock.dataset.dock : ""}/${el.tagName}/${own || el.className}`;
};
function keepTake(c) {
  for (const el of document.querySelectorAll("body > .st-kept")) el.remove();
  const page = document.querySelector(".plug-page:has(.st-stage)");
  kept = null;
  if (!page) return;
  const el = document.activeElement, held = el && el.closest(KEEP_FOCUS) && (el.matches(":focus-visible, .st-dk-menu *")) ? el : null;
  const text = held && typeof held.selectionStart === "number";
  kept = {
    runs: new Map(), hold: null, box: null,
    focus: held && { name: keepName(held), menu: held.matches(".st-dk-menu *"), from: text ? held.selectionStart : null, to: text ? held.selectionEnd : null },
    scroll: [...page.querySelectorAll(KEEP_SCROLL)].filter((x) => x.scrollTop || x.scrollLeft).map((x) => ({ name: keepName(x), top: x.scrollTop, left: x.scrollLeft, end: x.scrollHeight - x.scrollTop - x.clientHeight < 40 })),
  };
  if (typeof page.moveBefore !== "function") return;
  kept.hold = document.createElement("div");
  kept.hold.className = "st-kept";
  document.body.append(kept.hold);
  if (el && (el.matches(".st-rename") || keepTyped.has(el))) {
    const of = el.closest("[data-of]"), home = of || el;
    const stays = (!of || of.dataset.of === sel) && (!home.dataset.in || home.dataset.in === workScene(c).id);
    if (!stays && of) setProp(c, el);
    else if (!stays) renameKeep(c, el);
    kept.box = { el, name: stays && keepName(el) };
    kept.hold.moveBefore(el, null);
  }
  for (const x of page.querySelectorAll(KEEP_RUNS)) { kept.runs.set(keepRun(x), x); kept.hold.moveBefore(x, null); }
}
function keepRuns(c, root) {
  if (!kept || !kept.hold) return;
  const { box } = kept, home = box && box.name && [...root.querySelectorAll("input, textarea")].find((x) => keepName(x) === box.name);
  for (const fresh of [...root.querySelectorAll(KEEP_RUNS), ...(home ? [home] : [])]) {
    const old = fresh === home ? box.el : kept.runs.get(keepRun(fresh));
    if (!old) continue;
    for (const a of [...old.attributes]) if (!fresh.hasAttribute(a.name)) old.removeAttribute(a.name);
    for (const a of fresh.attributes) if (a.name !== "src" && a.name !== "type" && old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
    fresh.parentNode.moveBefore(old, fresh);
    fresh.remove();
  }
  // The box is not on this page: what was typed counts, as if it had been left.
  if (box && box.name && !home) {
    if (box.el.matches(".st-rename")) renameKeep(c, box.el);
    else studioSet(c, box.el);
  }
  kept.hold.remove();
}
function keepBack(root) {
  if (!kept) return;
  const { focus, scroll } = kept;
  for (const s of scroll) for (const x of root.querySelectorAll(KEEP_SCROLL)) if (keepName(x) === s.name && !(s.end && x.matches(".st-chat-list"))) { x.scrollTop = s.top; x.scrollLeft = s.left; }
  const now = document.activeElement;
  if (!focus || (now && now !== document.body && root.contains(now) && keepName(now) !== focus.name)) return;
  const el = [...root.querySelectorAll(".st-obs button, .st-obs input, .st-obs select, .st-obs textarea, .st-obs [tabindex]")].find((x) => keepName(x) === focus.name);
  if (!el) return;
  if (now !== el) el.focus({ preventScroll: true });
  if (focus.from !== null) try { el.setSelectionRange(focus.from, focus.to); } catch { /* a number box has no place in its text */ }
}

function obsHtml(c, mode) {
  keepTake(c);
  if (studio) return studioHtml(c);
  obsPage = true; obsMode = mode;
  const sc = liveScene(c);
  c.s.scene_edit = sc.id;
  if (!tested && !testing && autoEncoder(c)) testEncoder(c);
  if (devices === null && sources(c, sc).some((x) => x.type === "camera")) askDevices(c);
  const x = editList(c, sc).find((v) => v.id === sel);
  if ((rpPane === "props" || rpPane === "filters") && !x) rpPane = "";
  const fxKey = fxOpen && rpPane !== "settings" && partLabel(c, fxOpen) ? fxOpen : "";
  const pane = fxKey ? ["fx", fxPanelHtml(c, fxKey).replace(/^<div class="st-fx"[^>]*>/, '<div class="st-fx">')]
    : rpPane === "props" ? [t("Properties for '{name}'", { name: nameOf(x) }), propsHtml(c, sc, false)]
    : rpPane === "filters" ? [t("Filters for '{name}'", { name: nameOf(x) }), vfPaneHtml(c, sc)]
    : null;
  const win = !pane ? "" : pane[0] === "fx" ? `<div class="st-obs-win st-obs-fxwin">${pane[1]}</div>`
    : `<div class="st-obs-win"><div class="st-obs-win-h"><b>${esc(pane[0])}</b><button class="st-ib" data-pact="rp-close" title="${esc(t("Close"))}">${ICON.close}</button></div><div class="st-obs-win-b st-props" ${propsOf(sc)}>${pane[1]}</div></div>`;
  const modal = rpPane === "settings" ? settingsHtml(c, mode) : rpPane === "add" ? addWinHtml(c, sc) : rpPane === "audio" ? audioWinHtml(c) : rpPane.startsWith("x:") ? extWinHtml(rpPane.slice(2)) : importWinHtml();
  const view = `<div class="st-obs-preview" title="${esc(t("Drag to move. Drag a corner to size, with Shift to stretch, with Alt to crop. The arrow keys move it by 1 pixel, with Shift by 10."))}">${mode === "stream" ? X("previewTop") || "" : ""}${stageHtml(c, sc, true)}${camNoteHtml(c, sc)}${win}</div>
    <div class="st-obs-bar"><span class="st-obs-sel">${x ? esc(nameOf(x)) : t("No source selected")}</span>
      <button class="btn sm${rpPane === "props" ? " on" : ""}" data-pact="rp-props" title="${esc(t("Properties"))}"${x ? "" : " disabled"}>${ICON.gear}<span>${t("Properties")}</span></button>
      <button class="btn sm${rpPane === "filters" ? " on" : ""}" data-pact="rp-filters" title="${esc(t("Filters"))}"${x && x.vf ? "" : " disabled"}>${ICON.fx}<span>${t("Filters")}${x && vfCount(x) ? ` (${vfCount(x)})` : ""}</span></button>
      <span class="st-grow"></span>${layoutHtml(c)}<button class="btn sm${c.s.preview !== false ? " on" : ""}" data-pact="preview">${c.s.preview !== false ? t("Preview on") : t("Preview off")}</button><button class="btn sm${docksMenu === "all" ? " on" : ""}" data-pact="dock-menu" aria-haspopup="menu" aria-expanded="${docksMenu === "all"}">${t("Docks")}</button></div>`;
  return `<div class="st-obs" data-mode="${mode}">
    ${dockAreaHtml(c, mode, view)}
    ${obsStatusHtml(c, mode)}
    ${dockMenuHtml(c, mode)}
    ${mode === "stream" ? X("previewMenu") || "" : ""}
    ${modal}
  </div>`;
}
function afterRec(c, root, mode = obsMode) {
  const area = root.querySelector(".st-dk-area");
  if (area) dockFit(c, area, mode);
  keepRuns(c, root);
  after(c, root);
  if (!studio) {
    renameAfter(c, root);
    meters(c);
    if (root.querySelector("canvas.st-alertcv")) alertTick(c);
  }
  const modal = root.querySelector(".st-modal");
  if (modal) modal.addEventListener("pointerdown", (e) => { if (e.target === modal) { rpPane = ""; paneBack = ""; c.render(); } });
  const dlg = modal && modal.querySelector(".st-dlg"), bar = dlg && dlg.querySelector(".st-dlg-drag");
  if (bar) bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    e.preventDefault();
    const m = modal.getBoundingClientRect(), d = dlg.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, start = { ...dlgAt };
    const lim = { l: m.left - d.left + start.x, r: m.right - d.right + start.x, t: m.top - d.top + start.y, b: m.bottom - d.bottom + start.y };
    const move = (ev) => {
      dlgAt = { x: clamp(start.x + ev.clientX - x0, Math.min(lim.l, 0), Math.max(lim.r, 0)), y: clamp(start.y + ev.clientY - y0, Math.min(lim.t, 0), Math.max(lim.b, 0)) };
      dlg.style.translate = `${dlgAt.x}px ${dlgAt.y}px`;
    };
    const up = () => { bar.releasePointerCapture(e.pointerId); bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); bar.classList.remove("dragging"); };
    bar.setPointerCapture(e.pointerId); bar.classList.add("dragging");
    bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up);
  });
  modalCtx = c;
  if (!escBound) {
    escBound = true;
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !document.querySelector(".st-modal") || !modalCtx) return;
      e.stopPropagation(); e.preventDefault(); rpPane = ""; paneBack = ""; modalCtx.render();
    }, true);
  }
  if (studio) return keepBack(root);
  clearInterval(rpTimer); rpTimer = 0;
  if (recording() || status.running) rpTimer = setInterval(() => {
    const r = qsAll(".st-rp-time"), l = qsAll(".st-live-time");
    if (!r.length && !l.length) { clearInterval(rpTimer); rpTimer = 0; return; }
    for (const e of r) e.textContent = recTime();
    for (const e of l) e.textContent = uptime();
  }, 1000);
  dockBind(c, root, mode);
  if (mode === "stream") X("pageAfter", root);
  keepBack(root);
}

function lrecTake(v) {
  const was = lrecOn();
  lrec = { ...(v && typeof v === "object" ? v : { state: "" }), at: Date.now() };
  if (was !== lrecOn() && obsPage) ctx.render();
  barTell();
}
let barSaid = "";
function barTell() {
  if (typeof window.recSceneTake !== "function") return;
  const r = !lrecOn() && run.running && run.live && run.live.record ? run.live.record : { state: "" };
  const v = { state: ["starting", "on"].includes(r.state) ? r.state : "", started: r.started || 0, markers: r.markers || 0 };
  const key = JSON.stringify(v);
  if (key === barSaid) return;
  barSaid = key;
  window.recSceneTake(v);
}
function toggleRecord(c) { return refresh(c).then(() => (recording() ? recStop(c) : recStart(c))); }

const MOVED = ["source", "source_picked", "window_hwnd", "window_exe", "window_title", "monitor", "height", "fps", "bitrate", "encoder", "audio", "mix", "preview", "camera_access", "scene", "scenes", "scene_live", "scene_edit", "transition", "rec"];
const MOVED_ACTS = ["record", "marker", "mute-mic", "mute-desktop", "ptt", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `scene-${n}`)];
function moveIn(c) {
  if (c.s.moved) return false;
  c.s.moved = 1;
  const g = c.glint.settings, old = (g.plugins || {}).stream;
  if (old && typeof old === "object" && (Array.isArray(old.scenes) || old.scene || old.mix || old.rec)) {
    for (const k of MOVED) if (old[k] !== undefined && old[k] !== null) c.s[k] = JSON.parse(JSON.stringify(old[k]));
  } else if (!c.s.rec) {
    c.s.rec = { format: g.record_format === "mkv" ? "mkv" : "mp4", tracks: g.record_tracks === false ? "mixed" : "separate" };
  }
  for (const k of g.keybinds || []) {
    const m = /^plugin:stream:(.+)$/.exec(k.action || "");
    if (!m || !MOVED_ACTS.includes(m[1])) continue;
    k.action = m[1] === "record" ? "record" : m[1] === "marker" ? "record-marker" : ACT(m[1]);
  }
  return true;
}

function act(name, el, c) {
  if (dockAct(name, el, c)) return true;
  if (name.startsWith("rp-")) {
    if (name === "rp-close") { rpPane = paneBack; paneBack = ""; fxOpen = ""; }
    else if (name === "rp-tab") setTab[obsMode] = el.dataset.pane;
    else { const k = name.slice(3); rpPane = rpPane === k ? "" : k; fxOpen = ""; }
    c.render(); return true;
  }
  if (name === "x-open") { openExtWin(c, el.dataset.id, !!el.dataset.back); return true; }
  if (obsPage && rpPane === "add" && name !== "sc-add" && /-add$/.test(name)) rpPane = "";
  if (name === "layout-tall" && rpPane === "settings") rpPane = "";
  if (obsPage && !studio && name === "sc-edit") { switchLive(c, el.dataset.id); return true; }
  if (studioAct(name, el, c) || sceneAct(name, el, c)) return true;
  if (name === "layout-wide" || name === "layout-tall") { layout = name === "layout-tall" ? "tall" : "wide"; sel = ""; c.render(); return true; }
  if (name === "rec-start") { recStart(c); return true; }
  if (name === "rec-stop") { recStop(c); return true; }
  if (name === "rec-mark") { recMark(c); return true; }
  if (name === "rec-same") { c.s.rec = recSame(recOpts(c), !clipsMode(c)); c.save(); c.render(); return true; }
  if (name === "wins") { askWindows(c, true); return true; }
  if (name === "mix-app-add" || name === "mix-in-add" || name === "mix-out-add") { const m = mixOf(c); if (name !== "mix-app-add" && m.inputs.length >= MAX_INPUTS) return true; (name === "mix-app-add" ? m.apps : m.inputs).push(name === "mix-app-add" ? { exe: "", on: true, vol: 100 } : { device: "", on: true, vol: 100, out: name === "mix-out-add" }); askAudioDevs(c); askWindows(c, true); c.save(); c.render(); return true; }
  if (name === "aud-add") { const m = mixOf(c), out = el.dataset.out === "1", device = el.dataset.dev || ""; if (device && m.inputs.length < MAX_INPUTS && !m.inputs.some((x) => x.device === device && x.out === out)) { m.inputs.push({ device, on: true, vol: 100, out }); mixOf(c); c.save(); } if (obsPage && rpPane === "audio") rpPane = ""; c.render(); return true; }
  if (name === "mix-app-del" || name === "mix-in-del") { const m = mixOf(c); (name === "mix-app-del" ? m.apps : m.inputs).splice(+el.dataset.i, 1); c.save(); c.render(); return true; }
  if (name === "keybind") {
    const binds = c.glint.settings.keybinds, action = el.dataset.act || "";
    if (action && !binds.some((k) => k.action === action)) {
      binds.push({ id: "kb-" + Date.now().toString(36), ctrl: false, shift: false, alt: false, win: false, key: "", action, seconds: 60, monitor: -1 });
      c.save();
    }
    rpPane = "";
    c.go("keybinds"); return true;
  }
  return false;
}

/** `back`: this goes on with a stream that a crash or a restart cut off, as it was. */
async function startStream(from, sites, back = false) {
  const was = back && from.s.on_air, c = was && was.size ? Object.create(from, { air: { value: was } }) : from;
  if (liveKind(c) === "window" && !+c.s.window_hwnd && !c.s.window_exe) throw new Error(t("Pick the window to show first, under Video"));
  const pause_clips = !run.running && (was ? !!was.pause : await askPauseClips(c, "stream"));
  const encoder = !run.running && !c.air && autoEncoder(c) && testEncoder(c);
  if (!run.running) await freeCams();
  await webSync(c);
  await encoder;
  let spec = specOf(c, sites);
  const r = recOpts(c), autoRec = r.auto && !run.running && !clipsMode(c) && !recording();
  if (autoRec) { recPic = ownPic(c); spec = { ...specOf(c, sites, recPic), ...recordSpec(c) }; recWas = "starting"; }
  if (run.running) {
    const { outs, feed, on_cpu, stand_in, source, audio } = spec;
    take(await tell(c, { ...(X("line") || {}), outs, idle: false, feed, on_cpu, stand_in, source, audio }));
  } else {
    const shape = { ...shapeNow(c), pause: pause_clips };
    take(await c.proc.live(PROC, { ...spec, pause_clips }));
    keepShape(from, shape);
  }
  watch(c);
  c.render();
  monitorTell(c);
  if (r.auto && !autoRec && !recording()) recStart(c);
}

window.GlintStudio = {
  join(e) { ext = e && typeof e === "object" ? e : null; recOpts(ctx); ctx.render(); return this; },
  ctx,
  page: (mode) => obsHtml(ctx, mode),
  after: (root, mode) => afterRec(ctx, root, mode),
  act: (name, el) => act(name, el, ctx),
  docs: () => dockDocs(),
  drop: (paths, point) => onDrop(paths, point, ctx),
  status: () => status,
  run: () => run,
  refresh: () => refresh(ctx),
  recording, recOf, recTime, uptime, clock,
  shape: () => shape(ctx),
  /** What takes a while and can be done before the stream starts. */
  prepare: () => { webSync(ctx).catch(() => {}); },
  /** It did not come to a stream. */
  unprepare: () => { webSyncedAt = 0; Promise.resolve(webBusy).then(() => { if (!run.running) webCloseAll(ctx); }); },
  startStream: (sites, back) => startStream(ctx, sites, back),
  spec: () => { const sites = X("ready") || []; return sites.length ? specOf(ctx, sites, recPic, true) : null; },
  stopStream: () => stopStream(ctx),
  pushLive: () => pushLive(ctx),
  pushTexts: (texts) => pushTexts(ctx, texts),
  alert: (obj) => alertShow(ctx, obj),
  hasAlertBox: () => scenesOf(ctx).some((sc) => (sc.sources || []).some((x) => x.type === "alert")),
  redrawDocks: () => { if (obsPage && !studio) ctx.render(); },
  outArgs,
  liveScene: () => liveScene(ctx),
  scenes: () => scenesOf(ctx),
  nameOf,
  switchLive: (id) => switchLive(ctx, id),
  sources: (sc) => sources(ctx, sc),
  sizeOf: () => sizeOf(ctx),
  LINE,
  liveKind: () => liveKind(ctx),
  chosen: () => chosen(ctx),
  setSource(kind) { ctx.s.source = kind; ctx.s.source_picked = true; lastSource = kind; },
  settings(mode, tab) { rpPane = "settings"; if (tab) setTab[mode] = tab; ctx.render(); },
  studio: () => studio,
  toggleRecord: () => toggleRecord(ctx),
  marker: () => refresh(ctx).then(() => recMark(ctx)),
  clipsMode: () => clipsMode(ctx),
  ICON,
};

const LANG = {
  ko: {
    "Pop out": "창으로 분리",
    "Dock": "다시 붙이기",
    "Docks": "도크",
    "Reset docks": "도크 초기화",
    "Lock docks": "도크 잠금",
    "Full-height docks on the left": "왼쪽 도크를 전체 높이로",
    "Full-height docks on the right": "오른쪽 도크를 전체 높이로",
    "Move to the left": "왼쪽으로 이동",
    "Move to the right": "오른쪽으로 이동",
    "Move to the top": "위쪽으로 이동",
    "Move to the bottom": "아래쪽으로 이동",
    "Float": "떼어 놓기",
    "Vertical layout": "세로 배치",
    "Duration": "길이",
    "Drag to size": "끌어서 크기 조절",
    "In its own window": "별도 창",
    "The dock's window could not be opened": "도크 창을 열 수 없어요",
    "Audio": "오디오",
    "Hotkeys": "단축키",
    "Start / stop recording": "녹화 시작 / 종료",
    "Mute / unmute the microphone": "마이크 음소거 / 해제",
    "Mute / unmute desktop audio": "데스크톱 오디오 음소거 / 해제",
    "Not set": "설정 안 됨",
    "Change": "변경",
    "Set": "설정",
    "Switch to scene 1 to 9": "장면 1~9로 전환",
    "Add Source": "소스 추가",
    "Devices and programs are picked in Settings, under Audio.": "장치와 프로그램은 설정의 오디오에서 골라요.",
    "Start Recording": "녹화 시작",
    "Stop Recording": "녹화 종료",
    "Add Marker": "마커 추가",
    "Add Marker ({n})": "마커 추가 ({n})",
    "Studio Mode": "스튜디오 모드",
    "Settings": "설정",
    "Properties for '{name}'": "'{name}' 속성",
    "Filters for '{name}'": "'{name}' 필터",
    "No source selected": "선택한 소스 없음",
    "This source has no video filters.": "이 소스에는 비디오 필터가 없어요.",
    "Audio Mixer": "오디오 믹서",
    "Scene Transitions": "장면 전환",
    "Controls": "제어",
    "Color correction": "색 보정",
    "Brightness": "밝기",
    "Contrast": "대비",
    "Saturation": "채도",
    "Gamma": "감마",
    "Hue": "색조",
    "LUT": "LUT",
    "Add a LUT file…": "LUT 파일 추가…",
    "Chroma key": "크로마 키",
    "Key color": "키 색상",
    "Similarity": "유사도",
    "Smoothness": "부드러움",
    "On": "켜짐",
    "Off": "꺼짐",
    "Nothing is being recorded": "녹화 중인 게 없어요",
    "Marker {n} added": "마커 {n}을(를) 추가했어요",
    "{name} on": "{name} 켜짐",
    "{name} muted": "{name} 음소거됨",
    "Add a chapter marker to the recording": "녹화에 챕터 마커 추가",
    "Marker ({n})": "마커 ({n})",
    "Marker": "마커",
    "The stream stays at {fps} fps. The screen is captured at {rate} fps": "방송은 {fps} fps로 나가요. 화면은 {rate} fps로 캡처해요",
    "Filters": "필터",
    "Push to talk": "눌러서 말하기",
    "Set the key on the Keybinds page": "키는 단축키 페이지에서 정해요",
    "Monitoring": "모니터링",
    "Sources with the headphones button on in the Studio's mixer are heard here while live or recording": "스튜디오 믹서에서 헤드폰 버튼을 켠 소스는 방송이나 녹화 중에 여기로 들려요",
    "Monitoring: on (heard on {device})": "모니터링: 켜짐 ({device}에서 들림)",
    "Monitor: hear it on your headphones": "모니터: 헤드폰으로 듣기",
    "Off: Desktop audio records {device} too, so this would be heard twice. Pick another device for Monitoring in Settings, under Audio.": "꺼짐: 데스크톱 오디오도 {device}을(를) 녹음하기 때문에 켜면 두 번 들려요. 설정의 오디오에서 모니터링에 다른 장치를 골라 주세요.",
    "Desktop audio records this device too, so only videos and alerts are heard here. Pick another device to hear the rest.": "데스크톱 오디오도 이 장치를 녹음하기 때문에 여기서는 동영상과 알림만 들려요. 나머지도 들으려면 다른 장치를 골라 주세요.",
    "Mono": "모노",
    "Your voice on both sides, for a microphone that is only heard on one": "한쪽에서만 들리는 마이크의 목소리를 양쪽에서 들리게 해요",
    "Filters: {name}": "필터: {name}",
    "Close": "닫기",
    "Noise suppression": "노이즈 억제",
    "Removes steady noise such as fans and hum. For voices": "팬 소리나 웅웅거림 같은 일정한 잡음을 없애요. 목소리용",
    "Gain": "게인",
    "Noise gate": "노이즈 게이트",
    "Silent while quieter than the threshold": "기준값보다 작은 소리는 들리지 않아요",
    "Compressor": "컴프레서",
    "Ratio": "비율",
    "Lowers what goes above the threshold by the ratio": "기준값을 넘는 소리를 비율만큼 줄여요",
    "Limiter": "리미터",
    "Never louder than the threshold": "기준값보다 커지지 않아요",
    "Sync offset": "싱크 오프셋",
    "Delays the sound to match the picture": "화면에 맞게 소리를 늦춰요",
    "The stream's quality, no extra load": "방송과 같은 화질, 추가 부하 없음",
    "Same settings as clips": "클립과 같은 설정",
    "Clipping has to be on. Cameras and text are left out": "클립 기능이 켜져 있어야 해요. 카메라와 텍스트는 빠져요",
    "Records what the replay buffer captures, with no extra load. Clipping has to be on. Cameras, text and other sources on the Record page are left out": "리플레이 버퍼가 캡처하는 화면을 추가 부하 없이 녹화해요. 클리핑이 켜져 있어야 해요. 녹화 페이지의 카메라, 텍스트 등 다른 소스는 들어가지 않아요",
    "While live this is a second encode": "방송 중에는 인코딩이 한 번 더 돌아요",
    "Recording resolution": "녹화 해상도",
    "The scene is scaled down to this": "장면을 이 크기로 줄여요",
    "From the clip settings": "클립 설정 사용",
    "Open Clips": "클립 열기",
    "Files": "파일",
    "Own settings": "별도 설정",
    "Same as the stream": "방송과 같게",
    "CPU": "CPU",
    "Codec": "코덱",
    "Smaller files at the same quality. Some older players cannot play it": "같은 화질에 파일이 더 작아요. 일부 오래된 플레이어는 재생하지 못해요",
    "Rate control": "비트레이트 제어",
    "Constant quality (CQP)": "고정 화질 (CQP)",
    "Constant bitrate (CBR)": "고정 비트레이트 (CBR)",
    "Quality level": "화질 수준",
    "Lower is better and larger. 20 is a good start": "낮을수록 화질이 좋고 파일이 커져요. 20부터 시작해 보세요",
    "Recording format": "녹화 형식",
    "Stays playable if the PC stops in the middle": "중간에 PC가 꺼져도 재생할 수 있어요",
    "Audio tracks": "오디오 트랙",
    "Mix first, then each source on its own track": "믹스가 먼저, 그다음 소리마다 트랙이 따로 있어요",
    "Game audio couldn't be separated": "게임 오디오를 분리하지 못했어요",
    "{name} audio couldn't be separated": "{name} 오디오를 분리하지 못했어요",
    "Everything mixed into one track": "모든 소리를 한 트랙에 섞어요",
    "Separate tracks": "트랙 분리",
    "One mixed track": "하나로 섞은 트랙",
    "Audio bitrate": "오디오 비트레이트",
    "Start recording when going live": "방송을 시작하면 녹화 시작",
    "Video": "영상",
    "Only PNG, JPEG and GIF pictures and MP4, MKV, MOV, WebM and AVI videos can be added": "PNG, JPEG, GIF 사진과 MP4, MKV, MOV, WebM, AVI 동영상만 추가할 수 있어요",
    "{name} could not be opened as a video": "{name}을(를) 동영상으로 열 수 없어요",
    "Playback": "재생",
    "Loop": "반복",
    "Sound": "소리",
    "No sound in this file": "이 파일에는 소리가 없어요",
    "It starts from the beginning when the scene goes live. Its sound is in the mixer.": "장면이 방송에 나가면 처음부터 재생돼요. 소리는 믹서에 있어요.",
    "The sound of this video file": "이 동영상 파일의 소리",
    "Program": "프로그램",
    "Input": "입력",
    "Pick a device": "장치 선택",
    "Other programs": "다른 프로그램",
    "Switch desktop audio off to add programs one by one": "프로그램을 하나씩 추가하려면 데스크톱 오디오를 끄세요",
    "Add a program": "프로그램 추가",
    "More inputs": "추가 입력",
    "Another microphone, a capture card's sound or an audio interface": "다른 마이크, 캡처 카드 소리, 오디오 인터페이스",
    "Add an input": "입력 추가",
    "Recording saved in {folder}": "녹화를 {folder}에 저장했어요",
    "Recording": "녹화 중",
    "Stop recording": "녹화 종료",
    "REC": "REC",
    "Saved in your library under {folder}": "라이브러리의 {folder}에 저장돼요",
    "Record": "녹화",
    "Output": "출력",
    "Meters show while live or recording": "방송이나 녹화 중에 레벨이 보여요",
    "Stream: start / stop recording": "방송: 녹화 시작/종료",
    "Studio": "스튜디오",
    "Text": "텍스트",
    "This scene is empty. Add a source below.": "이 장면은 비어 있어요. 아래에서 소스를 추가하세요.",
    "Unlock": "잠금 해제",
    "Lock": "잠금",
    "Name": "이름",
    "Locked: it cannot be moved or sized on the preview until you unlock it.": "잠김: 잠금을 풀기 전에는 미리 보기에서 옮기거나 크기를 바꿀 수 없어요.",
    "Font": "글꼴",
    "Colour": "색",
    "Shadow": "그림자",
    "Background": "배경",
    "Shows": "보여 줄 것",
    "Your text": "텍스트 입력",
    "Switched to {name}": "{name}(으)로 전환했어요",
    "Live": "방송 중",
    "Double-click to switch to it": "두 번 클릭하면 이 장면으로 전환해요",
    "Rename": "이름 바꾸기",
    "Move up": "위로",
    "Move down": "아래로",
    "Muted": "음소거됨",
    "Unmute": "음소거 해제",
    "Mute": "음소거",
    "Everything this PC plays": "이 PC에서 나는 모든 소리",
    "Transition": "전환 효과",
    "Cut": "바로 전환",
    "Fade": "페이드",
    "Leave fullscreen": "전체 화면 나가기",
    "Fullscreen": "전체 화면",
    "Close the studio": "스튜디오 닫기",
    "This scene is live: changes go out at once": "이 장면은 방송 중이에요. 바꾸면 바로 나가요",
    "Send the Preview live (Enter)": "미리 보기를 방송으로 보내기 (Enter)",
    "Switch": "전환",
    "Scenes": "장면",
    "New scene": "새 장면",
    "Duplicate": "복제",
    "Delete scene": "장면 삭제",
    "1 to 9 pick a scene, Enter switches": "1~9로 장면 선택, Enter로 전환",
    "Properties": "속성",
    "Mixer": "믹서",
    "Scene {n}": "장면 {n}",
    "{name} copy": "{name} 사본",
    "Switch to another scene before deleting the live one": "방송 중인 장면을 지우려면 먼저 다른 장면으로 전환하세요",
    "Delete {name}?": "{name}을(를) 삭제할까요?",
    "Its sources go with it.": "안에 있는 소스도 함께 사라져요.",
    "Remove {name}?": "{name}을(를) 제거할까요?",
    "Monitoring plays only videos and alerts now, because Desktop audio records the same device. Pick another device in Settings, under Audio.": "이제 모니터링에서는 동영상과 알림만 들려요. 데스크톱 오디오가 같은 장치를 녹음하기 때문이에요. 설정의 오디오에서 다른 장치를 골라 주세요.",
    "Ctrl+Z brings it back within a minute.": "1분 안에 Ctrl+Z를 누르면 되돌릴 수 있어요.",
    "Delete": "삭제",
    "Chat": "채팅",
    "Pick a window": "창 선택",
    "Looking for windows…": "창 찾는 중…",
    "not open": "열려 있지 않음",
    "What to show": "보여 줄 화면",
    "Only one window, whatever is in front of it. Needs Windows 11": "다른 창이 앞에 있어도 창 하나만 보여 줘요. Windows 11이 필요해요",
    "A whole screen, with everything on it": "화면 전체와 그 위의 모든 것",
    "Display": "디스플레이",
    "Game": "게임",
    "Window": "창",
    "Windows default": "Windows 기본값",
    "not connected": "연결되지 않음",
    "Desktop audio": "데스크톱 오디오",
    "Everything this PC plays: the game, Discord, music. Switch it off to choose programs one by one": "이 PC에서 나는 모든 소리예요. 게임, Discord, 음악이 다 들어가요. 끄면 프로그램을 하나씩 고를 수 있어요",
    "Microphone": "마이크",
    "Game audio": "게임 오디오",
    "Part of desktop audio": "데스크톱 오디오에 포함돼요",
    "Part of desktop audio, and on its own track": "데스크톱 오디오에 포함되고, 별도 트랙에도 저장돼요",
    "Programs from Glint's Audio settings get a track of their own": "Glint 오디오 설정에 추가한 프로그램은 별도 트랙에 저장돼요",
    "Only the sound of {game}": "{game}의 소리만",
    "Only the sound of the game Glint sees": "Glint가 인식한 게임의 소리만",
    "Discord": "Discord",
    "Voice chat and Discord's own sounds": "음성 채팅과 Discord 자체 소리",
    "Pick a program": "프로그램 선택",
    "Cancel": "취소",
    "Let Glint use your camera?": "Glint가 카메라를 사용해도 될까요?",
    "Allow": "허용",
    "Don't allow": "허용 안 함",
    "Camera preview is off": "카메라 미리 보기가 꺼져 있어요",
    "The camera is blocked": "카메라가 차단됐어요",
    "Glint is not allowed to show your camera in the preview. The camera still goes out when you go live.": "Glint가 미리 보기에 카메라를 보여 줄 수 없어요. 방송을 시작하면 카메라는 그대로 나가요.",
    "Allow camera": "카메라 허용",
    "The camera is blocked for Glint. In Windows, open Settings → Privacy & security → Camera and let desktop apps use it, then try again.": "Glint에서 카메라가 차단됐어요. Windows 설정 → 개인 정보 및 보안 → 카메라에서 데스크톱 앱의 카메라 사용을 허용한 뒤 다시 시도해 주세요.",
    "Try again": "다시 시도",
    "Camera in the preview": "미리 보기의 카메라",
    "Ask me": "물어보기",
    "Allowed": "허용됨",
    "Not allowed": "허용 안 됨",
    "Screen": "화면",
    "Camera": "카메라",
    "Pick a camera": "카메라 선택",
    "Cameras need Windows for now": "카메라는 지금은 Windows에서만 돼요",
    "On the stream now": "지금 방송에 나가는 중",
    "No preview of this camera": "이 카메라는 미리 볼 수 없어요",
    "Bring forward": "앞으로 가져오기",
    "Send back": "뒤로 보내기",
    "Remove": "제거",
    "Click a source to move, size, crop or turn it.": "소스를 클릭하면 옮기고, 크기를 바꾸고, 자르고, 돌릴 수 있어요.",
    "No camera found": "카메라를 찾지 못했어요",
    "Looking for cameras…": "카메라 찾는 중…",
    "Refresh": "새로 고침",
    "Position": "위치",
    "Size": "크기",
    "Turn": "회전",
    "Mirror": "좌우 반전",
    "Crop": "자르기",
    "L": "좌",
    "T": "상",
    "R": "우",
    "B": "하",
    "Opacity": "불투명도",
    "Fit": "맞추기",
    "Fill": "채우기",
    "Reset": "초기화",
    "Preview on": "미리 보기 켜짐",
    "Preview off": "미리 보기 꺼짐",
    "Drag to move. Drag a corner to size, with Shift to stretch, with Alt to crop. The arrow keys move it by 1 pixel, with Shift by 10.": "끌어서 옮겨요. 모서리를 끌면 크기가 바뀌고, Shift를 누르면 늘어나고, Alt를 누르면 잘려요. 화살표 키를 누르면 1픽셀씩, Shift와 함께 누르면 10픽셀씩 움직여요.",
    "Blur": "블러",
    "Picture": "사진",
    "Strength": "강도",
    "{name} could not be opened as a picture": "{name}을(를) 사진으로 열 수 없어요",
    "Hide": "숨기기",
    "Show": "보기",
    "Monitor": "모니터",
    "Capture monitor ({name})": "캡처 모니터 ({name})",
    "Resolution": "해상도",
    "Native": "원본",
    "Frame rate": "프레임 속도",
    "Bitrate": "비트레이트",
    "Twitch takes up to about 6000 kbps. Stay under your upload speed": "Twitch는 약 6000 kbps까지 받아요. 내 업로드 속도보다 낮게 잡아 주세요",
    "Encoder": "인코더",
    "Auto uses your graphics card: {name}": "자동은 그래픽 카드를 써요: {name}",
    "Auto": "자동",
    "x264 (CPU, heavy)": "x264 (CPU, 무거움)",
    "Sources": "소스",
    "Pick the window to show first, under Video": "먼저 영상에서 보여 줄 창을 골라 주세요",
    "Open Keybinds": "단축키 열기",
    "Preview": "미리 보기",
    "Only {game}. While it is minimized or closed, the picture is black": "{game}만 보여 줘요. 최소화되거나 닫혀 있는 동안에는 검은 화면이 나와요",
    "Only the game Glint sees. While none is on screen, the picture is black": "Glint가 인식한 게임만 보여 줘요. 화면에 게임이 없는 동안에는 검은 화면이 나와요",
    "Shows black when minimized": "최소화하면 검게 보여요",
    "The screen that is shown": "보여 줄 화면",
    "The canvas is {size}": "캔버스 크기는 {size}예요",
    "Same as canvas": "캔버스와 같게",
    "A camera in your scene is recorded either way": "장면에 있는 카메라는 어느 쪽이든 녹화돼요",
    "Glint opens your camera to show it in the preview. Nothing is recorded or sent until you record or go live.": "미리보기에 보여 주려고 카메라를 켜요. 녹화하거나 방송을 시작하기 전에는 아무것도 녹화되거나 전송되지 않아요.",
    "Recording now": "녹화 중",
    "As in Settings, Video ({what})": "설정의 동영상대로 ({what})",
    "The LUT and the chroma key show in the recording and the stream, not on this preview.": "LUT와 크로마 키는 이 미리 보기가 아니라 녹화와 방송에 나타나요.",
    "Not recording": "녹화 중 아님",
    "The screen capture stopped and is starting again. The recording goes on.": "화면 캡처가 멈춰서 다시 시작하는 중이에요. 녹화는 계속돼요.",
    "{encoder} did not start, so the processor does its work. Games may run slower.": "{encoder} 인코더가 시작되지 않아 CPU가 대신 처리하고 있어요. 게임이 느려질 수 있어요.",
    "Recording: start / stop recording": "녹화: 녹화 시작 / 종료",
    "Recording: add a marker": "녹화: 마커 추가",
    "Push to talk (hold)": "눌러서 말하기 (누르고 있기)",
    "Switch to scene 1": "장면 1(으)로 전환",
    "Switch to scene 2": "장면 2(으)로 전환",
    "Switch to scene 3": "장면 3(으)로 전환",
    "Switch to scene 4": "장면 4(으)로 전환",
    "Switch to scene 5": "장면 5(으)로 전환",
    "Switch to scene 6": "장면 6(으)로 전환",
    "Switch to scene 7": "장면 7(으)로 전환",
    "Switch to scene 8": "장면 8(으)로 전환",
    "Switch to scene 9": "장면 9(으)로 전환",
    "Pause clipping?": "클리핑을 일시 정지할까요?",
    "Pausing it frees your PC for the stream. It resumes when the stream ends.": "일시 정지하면 PC가 방송에 집중할 수 있어요. 방송이 끝나면 다시 시작돼요.",
    "Pausing it frees your PC for the recording. It resumes when the recording ends.": "일시 정지하면 PC가 녹화에 집중할 수 있어요. 녹화가 끝나면 다시 시작돼요.",
    "Pause clipping": "클리핑 일시 정지",
    "Keep clipping": "클리핑 계속하기",
    "Clipping while recording or streaming": "녹화나 방송 중 클리핑",
    "Clipping resumes when the recording or stream ends": "녹화나 방송이 끝나면 클리핑이 다시 시작돼요",
    "Pause it": "일시 정지",
    "Keep it running": "계속하기",
    "Audio output capture": "오디오 출력 캡처",
    "Audio input capture": "오디오 입력 캡처",
    "What plays on this output": "이 출력 장치에서 나는 소리",
    "Another microphone, a virtual mic or cable, a capture card's sound or an audio interface": "다른 마이크, 가상 마이크나 케이블, 캡처 카드의 소리, 오디오 인터페이스",
    "Add an output": "출력 추가",
    "Twitch, YouTube, Kick and the recording": "Twitch, YouTube, Kick과 녹화",
    "Widescreen": "가로 화면",
    "TikTok": "TikTok",
    "Vertical": "세로",
    "Alerts": "알림",
    "Browser": "브라우저",
    "Hello!": "안녕하세요!",
    "Nice play": "나이스 플레이",
    "Alerts show here": "알림이 여기에 표시돼요",
    "Type the page's address in Properties": "속성에서 페이지 주소를 입력하세요",
    "URL": "URL",
    "Page size": "페이지 크기",
    "Custom CSS": "사용자 지정 CSS",
    "Refresh page": "페이지 새로 고침",
    "Shows a web page, such as a Streamlabs or StreamElements widget. For a solid background, use Filters, Colour key.": "Streamlabs나 StreamElements 위젯 같은 웹 페이지를 보여 줘요. 배경이 단색이면 필터의 색상 키를 쓰세요.",
    "Text size": "글자 크기",
    "Alert settings": "알림 설정",
    "Shows your Twitch and Kick chat.": "Twitch와 Kick 채팅을 보여 줘요.",
    "Shows follows, subs, gifts, bits and raids.": "팔로우, 구독, 구독 선물, 비트, 레이드를 보여 줘요.",
    "Edit Transform": "변형 편집",
    "Reset Transform": "변형 초기화",
    "Stretch to Screen": "화면에 맞게 늘리기",
    "Fit to Screen": "화면에 맞추기",
    "Center on Screen": "화면 가운데로",
    "Center Horizontal": "가로 가운데로",
    "Center Vertical": "세로 가운데로",
    "Flip Vertical": "상하 반전",
    "Flip Horizontal": "좌우 반전",
    "Rotate 90 Degrees CW": "시계 방향으로 90도 회전",
    "Rotate 90 Degrees CCW": "시계 반대 방향으로 90도 회전",
    "Rotate 180 Degrees": "180도 회전",
    "Order": "순서",
    "Move Up": "위로 이동",
    "Move Down": "아래로 이동",
    "Edit Filters": "필터 편집",
    "Copy Filters": "필터 복사",
    "Paste Filters": "필터 붙여넣기",
    "In the mixer": "믹서에 있음",
    "Looking for devices…": "장치를 찾는 중…",
    "Add Audio Source": "오디오 소스 추가",
    "Microphones, virtual mics and cables, capture cards": "마이크, 가상 마이크와 케이블, 캡처 카드",
    "What plays on a device, such as a virtual cable or a second headset": "가상 케이블이나 두 번째 헤드셋 같은 장치에서 나는 소리",
    "The mixer holds up to {n} extra devices. Remove one in Settings, under Audio.": "믹서에는 장치를 {n}개까지 더 추가할 수 있어요. 설정의 오디오에서 하나를 제거하세요.",
    "Stats": "통계",
    "Notes": "메모",
    "Notes for this stream": "이 방송의 메모",
    "Dropped frames (network)": "드롭된 프레임 (네트워크)",
    "{fps} of {want} fps": "{fps} / {want} fps",
    "Disk space": "디스크 여유 공간",
    "Stopped": "중지됨",
    "CPU (Glint)": "CPU (Glint)",
    "Memory (Glint)": "메모리 (Glint)",
    "Glint's Recording page: scenes from your screen, a game or a window, cameras, pictures, videos and text, the sound mixer with filters and monitoring, and recording with settings of its own. Part of Glint.": "Glint의 녹화 페이지예요. 화면, 게임, 창, 카메라, 사진, 영상, 텍스트로 장면을 만들고, 필터와 모니터링이 있는 사운드 믹서를 쓰고, 별도 설정으로 녹화할 수 있어요. Glint에 기본으로 들어 있어요.",
    "A scene has one screen or game in Glint": "Glint에서는 장면마다 화면이나 게임을 하나만 쓸 수 있어요",
    "A scene inside a scene that is turned cannot be taken apart": "회전된 장면 속 장면은 나눌 수 없어요",
    "A theme does not hold widget links. Paste yours in its Properties": "테마에는 위젯 링크가 없어요. 속성에 내 링크를 붙여 넣으세요",
    "Add {n}": "{n}개 추가",
    "Alert box": "알림 상자",
    "Bit goal": "비트 목표",
    "Charity goal": "기부 목표",
    "Chat box": "채팅 상자",
    "Chat highlight": "채팅 강조",
    "Custom widget": "사용자 지정 위젯",
    "Delete \"{name}\" with its {n} scenes?": "\"{name}\"과 장면 {n}개를 삭제할까요?",
    "Delete scene set": "장면 모음 삭제",
    "Emote wall": "이모트 월",
    "Event list": "이벤트 목록",
    "Everything was brought over.": "모두 가져왔어요.",
    "Follower goal": "팔로워 목표",
    "Game Pulse": "Game Pulse",
    "Glint does not have the font {font}": "Glint에 {font} 글꼴이 없어요",
    "Glint has Cut and Fade. Fade is used instead": "Glint에는 컷과 페이드가 있어요. 대신 페이드를 써요",
    "Glint has no playlists": "Glint에는 재생 목록이 없어요",
    "Glint has no source of this kind ({kind})": "Glint에 없는 종류의 소스예요 ({kind})",
    "Import a file…": "파일 가져오기…",
    "It belongs to another canvas": "다른 캔버스의 장면이에요",
    "It has no file": "파일이 없어요",
    "It shows a file from the PC. Glint shows web addresses": "PC의 파일을 보여주는 소스예요. Glint는 웹 주소만 보여줘요",
    "Its address cannot be shown": "이 주소는 보여줄 수 없어요",
    "Its crop was left out": "자르기는 빠졌어요",
    "Its mirroring was left out": "반전은 빠졌어요",
    "Its blending mode was left out": "혼합 모드는 빠졌어요",
    "Its show and hide transitions were left out": "표시와 숨김 전환은 빠졌어요",
    "The file does not say how large its picture is. Use Fit if its size is wrong": "파일에 화면 크기가 없어요. 크기가 다르면 맞추기를 누르세요",
    "Its text comes from a file": "텍스트를 파일에서 읽는 소스예요",
    "Media share": "미디어 공유",
    "My scenes": "내 장면",
    "Only Streamlabs and StreamElements widgets go here. Use Browser for other pages": "여기에는 Streamlabs와 StreamElements 위젯만 넣을 수 있어요. 다른 페이지는 브라우저를 쓰세요",
    "Only the first picture of the slideshow was brought over": "슬라이드쇼의 첫 사진만 가져왔어요",
    "Paste one or more widget links, one on each line. They stay hidden, because anyone who has one can use your widget.": "위젯 링크를 한 줄에 하나씩 붙여 넣으세요. 링크를 가진 사람은 누구나 내 위젯을 쓸 수 있어서 가려져 있어요.",
    "Pick the window again in Settings, Video": "설정, 비디오에서 창을 다시 고르세요",
    "Pick your camera in its Properties": "속성에서 카메라를 고르세요",
    "Poll": "투표",
    "Scene set": "장면 모음",
    "Sound devices are set in Glint's mixer": "소리 장치는 Glint 믹서에서 정해요",
    "Sponsor banner": "스폰서 배너",
    "Stream boss": "스트림 보스",
    "Streamlabs and StreamElements": "Streamlabs와 StreamElements",
    "Streamlabs fills in this text. Use one of its widgets instead": "Streamlabs가 채우는 텍스트예요. 대신 위젯을 쓰세요",
    "Streamlabs leaves browser sources, colour sources, screens and sound devices out of its theme files": "Streamlabs는 테마 파일에 브라우저 소스, 색상 소스, 화면, 소리 장치를 넣지 않아요",
    "Streamlabs no longer has this widget": "Streamlabs에서 없어진 위젯이에요",
    "Subscriber goal": "구독자 목표",
    "Super Chat goal": "Super Chat 목표",
    "Test": "테스트",
    "Follow": "팔로우",
    "Subscription": "구독",
    "Tip": "후원",
    "Bits": "비트",
    "Raid": "레이드",
    "Super Chat": "Super Chat",
    "Show a sample": "샘플 보기",
    "Test in Streamlabs": "Streamlabs에서 테스트",
    "Test in StreamElements": "StreamElements에서 테스트",
    "This is a test": "테스트예요",
    "{name}: this link is no longer valid. Copy it again in Streamlabs": "{name}: 이 링크는 더 이상 쓸 수 없어요. Streamlabs에서 다시 복사하세요",
    "{name} is not connected to Streamlabs yet. Try again in a moment": "{name}이(가) 아직 Streamlabs에 연결되지 않았어요. 잠시 후 다시 해 보세요",
    "{name} did not move. It may be set not to show this": "{name}이(가) 움직이지 않았어요. 이 알림을 표시하지 않도록 설정되어 있을 수 있어요",
    "You are live. Your viewers will see and hear the test.": "방송 중이에요. 시청자가 테스트를 보고 듣게 돼요.",
    "Switch the preview and the widget on to see its test": "테스트를 보려면 미리보기와 위젯을 켜세요",
    "In this scene": "이 장면에 있는 위젯",
    "Test all": "모두 테스트",
    "Text cannot be turned": "텍스트는 회전할 수 없어요",
    "Text has one line in Glint": "Glint에서는 텍스트가 한 줄이에요",
    "The file does not say what it is": "파일에 이 소스의 정보가 없어요",
    "The file {file} could not be opened": "{file} 파일을 열 수 없어요",
    "The file {file} is not on this PC": "{file} 파일이 이 PC에 없어요",
    "The filter \"{filter}\" was left out. Set it again under Filters": "\"{filter}\" 필터는 빠졌어요. 필터에서 다시 정하세요",
    "The scene it shows is not in the file": "보여주는 장면이 파일에 없어요",
    "Themes and OBS scenes: drop a .overlay or .json file on the preview.": "테마와 OBS 장면: .overlay나 .json 파일을 미리보기에 끌어다 놓으세요.",
    "There are no scenes in this file": "이 파일에는 장면이 없어요",
    "This is not a web address": "웹 주소가 아니에요",
    "This is not a widget's link. In Streamlabs, use Copy next to Widget URL": "위젯 링크가 아니에요. Streamlabs의 Widget URL 옆에서 Copy를 누르세요",
    "This is not an overlay's link. In StreamElements, use Copy link on the overlay": "오버레이 링크가 아니에요. StreamElements의 오버레이에서 Copy link를 누르세요",
    "Tip goal": "후원 목표",
    "Tip jar": "후원 저금통",
    "Tip ticker": "후원 자막",
    "Viewer count": "시청자 수",
    "What could not be brought over as it was:": "그대로 가져오지 못한 것:",
    "Wheel": "돌림판",
    "Whole file": "파일 전체",
    "{n} scenes are in the new scene set \"{name}\". Your own scenes are unchanged.": "새 장면 모음 \"{name}\"에 장면 {n}개를 넣었어요. 내 장면은 그대로예요.",
  },
  el: {
    "Pop out": "Σε δικό του παράθυρο",
    "Dock": "Επαναφορά στη θέση του",
    "Docks": "Πάνελ",
    "Reset docks": "Επαναφορά πάνελ",
    "Lock docks": "Κλείδωμα πάνελ",
    "Full-height docks on the left": "Πάνελ σε όλο το ύψος αριστερά",
    "Full-height docks on the right": "Πάνελ σε όλο το ύψος δεξιά",
    "Move to the left": "Μετακίνηση αριστερά",
    "Move to the right": "Μετακίνηση δεξιά",
    "Move to the top": "Μετακίνηση πάνω",
    "Move to the bottom": "Μετακίνηση κάτω",
    "Float": "Αιωρούμενο",
    "Vertical layout": "Κάθετη διάταξη",
    "Duration": "Διάρκεια",
    "Drag to size": "Σύρε για αλλαγή μεγέθους",
    "In its own window": "Σε δικό του παράθυρο",
    "The dock's window could not be opened": "Το παράθυρο του πάνελ δεν άνοιξε",
    "Audio": "Ήχος",
    "Hotkeys": "Πλήκτρα συντόμευσης",
    "Start / stop recording": "Έναρξη / διακοπή εγγραφής",
    "Mute / unmute the microphone": "Σίγαση / κατάργηση σίγασης μικροφώνου",
    "Mute / unmute desktop audio": "Σίγαση / κατάργηση σίγασης ήχου επιφάνειας εργασίας",
    "Not set": "Δεν έχει οριστεί",
    "Change": "Αλλαγή",
    "Set": "Ορισμός",
    "Switch to scene 1 to 9": "Μετάβαση στη σκηνή 1 έως 9",
    "Add Source": "Προσθήκη πηγής",
    "Devices and programs are picked in Settings, under Audio.": "Οι συσκευές και τα προγράμματα επιλέγονται στις Ρυθμίσεις, στον Ήχο.",
    "Start Recording": "Έναρξη εγγραφής",
    "Stop Recording": "Διακοπή εγγραφής",
    "Add Marker": "Προσθήκη σημαδιού",
    "Add Marker ({n})": "Προσθήκη σημαδιού ({n})",
    "Studio Mode": "Λειτουργία στούντιο",
    "Settings": "Ρυθμίσεις",
    "Properties for '{name}'": "Ιδιότητες για '{name}'",
    "Filters for '{name}'": "Φίλτρα για '{name}'",
    "No source selected": "Δεν επιλέχθηκε πηγή",
    "This source has no video filters.": "Αυτή η πηγή δεν έχει φίλτρα βίντεο.",
    "Audio Mixer": "Μίκτης ήχου",
    "Scene Transitions": "Μεταβάσεις σκηνών",
    "Controls": "Χειριστήρια",
    "Color correction": "Διόρθωση χρώματος",
    "Brightness": "Φωτεινότητα",
    "Contrast": "Αντίθεση",
    "Saturation": "Κορεσμός",
    "Gamma": "Γάμμα",
    "Hue": "Απόχρωση",
    "LUT": "LUT",
    "Add a LUT file…": "Προσθήκη αρχείου LUT…",
    "Chroma key": "Χρωματικό κλειδί",
    "Key color": "Χρώμα κλειδιού",
    "Similarity": "Ομοιότητα",
    "Smoothness": "Ομαλότητα",
    "On": "Ενεργό",
    "Off": "Ανενεργό",
    "Nothing is being recorded": "Δεν γίνεται εγγραφή",
    "Marker {n} added": "Προστέθηκε το σημάδι {n}",
    "{name} on": "{name}: ενεργό",
    "{name} muted": "{name}: σε σίγαση",
    "Add a chapter marker to the recording": "Πρόσθεσε σημάδι κεφαλαίου στην εγγραφή",
    "Marker ({n})": "Σημάδι ({n})",
    "Marker": "Σημάδι",
    "The stream stays at {fps} fps. The screen is captured at {rate} fps": "Η μετάδοση μένει στα {fps} fps. Η οθόνη καταγράφεται στα {rate} fps",
    "Filters": "Φίλτρα",
    "Push to talk": "Πάτα για να μιλήσεις",
    "Set the key on the Keybinds page": "Όρισε το πλήκτρο στη σελίδα Συντομεύσεις",
    "Monitoring": "Παρακολούθηση",
    "Sources with the headphones button on in the Studio's mixer are heard here while live or recording": "Οι πηγές με ενεργό το κουμπί ακουστικών στον μίκτη του Studio ακούγονται εδώ κατά τη μετάδοση ή την εγγραφή",
    "Monitoring: on (heard on {device})": "Παρακολούθηση: ενεργή (ακούγεται στο {device})",
    "Monitor: hear it on your headphones": "Παρακολούθηση: άκουσέ το στα ακουστικά σου",
    "Off: Desktop audio records {device} too, so this would be heard twice. Pick another device for Monitoring in Settings, under Audio.": "Ανενεργό: ο ήχος επιφάνειας εργασίας γράφει κι αυτός από {device}, οπότε θα ακουγόταν δύο φορές. Διάλεξε άλλη συσκευή για την Παρακολούθηση στις Ρυθμίσεις, στον Ήχο.",
    "Desktop audio records this device too, so only videos and alerts are heard here. Pick another device to hear the rest.": "Ο ήχος επιφάνειας εργασίας γράφει κι αυτός από αυτή τη συσκευή, οπότε εδώ ακούγονται μόνο βίντεο και ειδοποιήσεις. Διάλεξε άλλη συσκευή για να ακούς και τα υπόλοιπα.",
    "Mono": "Μονοφωνικό",
    "Your voice on both sides, for a microphone that is only heard on one": "Η φωνή σου και στις δύο πλευρές, για μικρόφωνο που ακούγεται μόνο στη μία",
    "Filters: {name}": "Φίλτρα: {name}",
    "Close": "Κλείσιμο",
    "Noise suppression": "Καταστολή θορύβου",
    "Removes steady noise such as fans and hum. For voices": "Αφαιρεί σταθερό θόρυβο όπως ανεμιστήρες και βόμβο. Για φωνές",
    "Gain": "Απολαβή",
    "Noise gate": "Πύλη θορύβου",
    "Silent while quieter than the threshold": "Σιωπή όσο ο ήχος είναι κάτω από το όριο",
    "Compressor": "Συμπιεστής",
    "Ratio": "Λόγος",
    "Lowers what goes above the threshold by the ratio": "Χαμηλώνει ό,τι περνά το όριο κατά τον λόγο",
    "Limiter": "Περιοριστής",
    "Never louder than the threshold": "Ποτέ πιο δυνατά από το όριο",
    "Sync offset": "Μετατόπιση συγχρονισμού",
    "Delays the sound to match the picture": "Καθυστερεί τον ήχο ώστε να ταιριάζει με την εικόνα",
    "The stream's quality, no extra load": "Η ποιότητα της μετάδοσης, χωρίς επιπλέον φόρτο",
    "Same settings as clips": "Ίδιες ρυθμίσεις με τα κλιπ",
    "Clipping has to be on. Cameras and text are left out": "Τα κλιπ πρέπει να είναι ενεργά. Χωρίς κάμερες και κείμενο",
    "Records what the replay buffer captures, with no extra load. Clipping has to be on. Cameras, text and other sources on the Record page are left out": "Καταγράφει ό,τι έχει το buffer επανάληψης, χωρίς επιπλέον φόρτο. Η καταγραφή κλιπ πρέπει να είναι ενεργή. Οι κάμερες, τα κείμενα και οι άλλες πηγές της σελίδας Εγγραφής μένουν έξω",
    "While live this is a second encode": "Κατά τη μετάδοση γίνεται δεύτερη κωδικοποίηση",
    "Recording resolution": "Ανάλυση εγγραφής",
    "The scene is scaled down to this": "Η σκηνή μικραίνει σε αυτό το μέγεθος",
    "From the clip settings": "Από τις ρυθμίσεις των κλιπ",
    "Open Clips": "Άνοιγμα Κλιπ",
    "Files": "Αρχεία",
    "Own settings": "Δικές της ρυθμίσεις",
    "Same as the stream": "Ίδια με τη μετάδοση",
    "CPU": "CPU",
    "Codec": "Codec",
    "Smaller files at the same quality. Some older players cannot play it": "Μικρότερα αρχεία με την ίδια ποιότητα. Κάποιες παλιές εφαρμογές δεν το παίζουν",
    "Rate control": "Έλεγχος ρυθμού",
    "Constant quality (CQP)": "Σταθερή ποιότητα (CQP)",
    "Constant bitrate (CBR)": "Σταθερός ρυθμός bit (CBR)",
    "Quality level": "Επίπεδο ποιότητας",
    "Lower is better and larger. 20 is a good start": "Χαμηλότερο σημαίνει καλύτερο και μεγαλύτερο. Το 20 είναι καλή αρχή",
    "Recording format": "Μορφή εγγραφής",
    "Stays playable if the PC stops in the middle": "Παίζει ακόμα κι αν σταματήσει ο υπολογιστής στη μέση",
    "Audio tracks": "Κομμάτια ήχου",
    "Mix first, then each source on its own track": "Πρώτα η μίξη και μετά κάθε πηγή στο δικό της κομμάτι",
    "Game audio couldn't be separated": "Ο ήχος του παιχνιδιού δεν μπόρεσε να διαχωριστεί",
    "{name} audio couldn't be separated": "Ο ήχος από {name} δεν μπόρεσε να διαχωριστεί",
    "Everything mixed into one track": "Όλα μαζί σε ένα κομμάτι",
    "Separate tracks": "Χωριστά κομμάτια",
    "One mixed track": "Ένα μικτό κομμάτι",
    "Audio bitrate": "Ρυθμός bit ήχου",
    "Start recording when going live": "Έναρξη εγγραφής με την έναρξη της μετάδοσης",
    "Video": "Βίντεο",
    "Only PNG, JPEG and GIF pictures and MP4, MKV, MOV, WebM and AVI videos can be added": "Μπορούν να προστεθούν μόνο εικόνες PNG, JPEG και GIF και βίντεο MP4, MKV, MOV, WebM και AVI",
    "{name} could not be opened as a video": "Το {name} δεν άνοιξε ως βίντεο",
    "Playback": "Αναπαραγωγή",
    "Loop": "Επανάληψη",
    "Sound": "Ήχος",
    "No sound in this file": "Αυτό το αρχείο δεν έχει ήχο",
    "It starts from the beginning when the scene goes live. Its sound is in the mixer.": "Ξεκινά από την αρχή όταν η σκηνή βγαίνει στον αέρα. Ο ήχος του είναι στον μίκτη.",
    "The sound of this video file": "Ο ήχος αυτού του αρχείου βίντεο",
    "Program": "Πρόγραμμα",
    "Input": "Είσοδος",
    "Pick a device": "Διάλεξε συσκευή",
    "Other programs": "Άλλα προγράμματα",
    "Switch desktop audio off to add programs one by one": "Απενεργοποίησε τον ήχο επιφάνειας εργασίας για να προσθέσεις προγράμματα ένα ένα",
    "Add a program": "Προσθήκη προγράμματος",
    "More inputs": "Περισσότερες είσοδοι",
    "Another microphone, a capture card's sound or an audio interface": "Άλλο μικρόφωνο, ο ήχος μιας κάρτας λήψης ή μια κάρτα ήχου",
    "Add an input": "Προσθήκη εισόδου",
    "Recording saved in {folder}": "Η εγγραφή αποθηκεύτηκε στο {folder}",
    "Recording": "Εγγραφή",
    "Stop recording": "Διακοπή εγγραφής",
    "REC": "REC",
    "Saved in your library under {folder}": "Αποθηκεύεται στη βιβλιοθήκη σας, στο {folder}",
    "Record": "Εγγραφή",
    "Output": "Έξοδος",
    "Meters show while live or recording": "Οι μετρητές εμφανίζονται κατά τη μετάδοση ή την εγγραφή",
    "Stream: start / stop recording": "Μετάδοση: έναρξη / διακοπή εγγραφής",
    "Studio": "Στούντιο",
    "Text": "Κείμενο",
    "This scene is empty. Add a source below.": "Η σκηνή είναι άδεια. Πρόσθεσε μια πηγή από κάτω.",
    "Unlock": "Ξεκλείδωμα",
    "Lock": "Κλείδωμα",
    "Name": "Όνομα",
    "Locked: it cannot be moved or sized on the preview until you unlock it.": "Κλειδωμένο: δεν μετακινείται ούτε αλλάζει μέγεθος στην προεπισκόπηση μέχρι να το ξεκλειδώσεις.",
    "Font": "Γραμματοσειρά",
    "Colour": "Χρώμα",
    "Shadow": "Σκιά",
    "Background": "Φόντο",
    "Shows": "Δείχνει",
    "Your text": "Το κείμενό σου",
    "Switched to {name}": "Άλλαξε σε {name}",
    "Live": "Ζωντανά",
    "Double-click to switch to it": "Διπλό κλικ για να περάσει στον αέρα",
    "Rename": "Μετονομασία",
    "Move up": "Πάνω",
    "Move down": "Κάτω",
    "Muted": "Σε σίγαση",
    "Unmute": "Κατάργηση σίγασης",
    "Mute": "Σίγαση",
    "Everything this PC plays": "Ό,τι παίζει αυτός ο υπολογιστής",
    "Transition": "Μετάβαση",
    "Cut": "Απότομη",
    "Fade": "Σβήσιμο",
    "Leave fullscreen": "Έξοδος από πλήρη οθόνη",
    "Fullscreen": "Πλήρης οθόνη",
    "Close the studio": "Κλείσιμο στούντιο",
    "This scene is live: changes go out at once": "Η σκηνή είναι στον αέρα: οι αλλαγές βγαίνουν αμέσως",
    "Send the Preview live (Enter)": "Στείλε την προεπισκόπηση στον αέρα (Enter)",
    "Switch": "Εναλλαγή",
    "Scenes": "Σκηνές",
    "New scene": "Νέα σκηνή",
    "Duplicate": "Αντίγραφο",
    "Delete scene": "Διαγραφή σκηνής",
    "1 to 9 pick a scene, Enter switches": "1 έως 9 διαλέγουν σκηνή, Enter την περνά στον αέρα",
    "Properties": "Ιδιότητες",
    "Mixer": "Μίκτης",
    "Scene {n}": "Σκηνή {n}",
    "{name} copy": "{name} αντίγραφο",
    "Switch to another scene before deleting the live one": "Πέρασε σε άλλη σκηνή πριν διαγράψεις αυτή που είναι στον αέρα",
    "Delete {name}?": "Διαγραφή του {name};",
    "Its sources go with it.": "Φεύγουν και οι πηγές της.",
    "Remove {name}?": "Αφαίρεση του {name};",
    "Monitoring plays only videos and alerts now, because Desktop audio records the same device. Pick another device in Settings, under Audio.": "Η Παρακολούθηση παίζει πια μόνο βίντεο και ειδοποιήσεις, γιατί ο ήχος επιφάνειας εργασίας γράφει από την ίδια συσκευή. Διάλεξε άλλη συσκευή στις Ρυθμίσεις, στον Ήχο.",
    "Ctrl+Z brings it back within a minute.": "Πάτα Ctrl+Z μέσα σε ένα λεπτό για να επιστρέψει.",
    "Delete": "Διαγραφή",
    "Chat": "Συνομιλία",
    "Pick a window": "Διάλεξε παράθυρο",
    "Looking for windows…": "Αναζήτηση παραθύρων…",
    "not open": "δεν είναι ανοιχτό",
    "What to show": "Τι να φαίνεται",
    "Only one window, whatever is in front of it. Needs Windows 11": "Μόνο ένα παράθυρο, ό,τι κι αν βρίσκεται μπροστά του. Χρειάζεται Windows 11",
    "A whole screen, with everything on it": "Ολόκληρη οθόνη, με ό,τι υπάρχει πάνω της",
    "Display": "Οθόνη",
    "Game": "Παιχνίδι",
    "Window": "Παράθυρο",
    "Windows default": "Προεπιλογή των Windows",
    "not connected": "μη συνδεδεμένη",
    "Desktop audio": "Ήχος επιφάνειας εργασίας",
    "Everything this PC plays: the game, Discord, music. Switch it off to choose programs one by one": "Ό,τι παίζει αυτός ο υπολογιστής: το παιχνίδι, το Discord, η μουσική. Απενεργοποίησέ το για να διαλέξεις προγράμματα ένα ένα",
    "Microphone": "Μικρόφωνο",
    "Game audio": "Ήχος παιχνιδιού",
    "Part of desktop audio": "Μέρος του ήχου επιφάνειας εργασίας",
    "Part of desktop audio, and on its own track": "Μέρος του ήχου επιφάνειας εργασίας, και σε δικό του κομμάτι",
    "Programs from Glint's Audio settings get a track of their own": "Τα προγράμματα από τις ρυθμίσεις Ήχου του Glint παίρνουν δικό τους κομμάτι",
    "Only the sound of {game}": "Μόνο ο ήχος του {game}",
    "Only the sound of the game Glint sees": "Μόνο ο ήχος του παιχνιδιού που βλέπει το Glint",
    "Discord": "Discord",
    "Voice chat and Discord's own sounds": "Φωνητική συνομιλία και οι ήχοι του ίδιου του Discord",
    "Pick a program": "Διάλεξε πρόγραμμα",
    "Cancel": "Άκυρο",
    "Let Glint use your camera?": "Να χρησιμοποιήσει το Glint την κάμερά σου;",
    "Allow": "Να επιτρέπεται",
    "Don't allow": "Να μην επιτρέπεται",
    "Camera preview is off": "Η προεπισκόπηση κάμερας είναι ανενεργή",
    "The camera is blocked": "Η κάμερα είναι αποκλεισμένη",
    "Glint is not allowed to show your camera in the preview. The camera still goes out when you go live.": "Το Glint δεν επιτρέπεται να δείξει την κάμερά σου στην προεπισκόπηση. Η κάμερα μεταδίδεται κανονικά όταν ξεκινήσεις μετάδοση.",
    "Allow camera": "Να επιτρέπεται η κάμερα",
    "The camera is blocked for Glint. In Windows, open Settings → Privacy & security → Camera and let desktop apps use it, then try again.": "Η κάμερα είναι αποκλεισμένη για το Glint. Στα Windows άνοιξε Ρυθμίσεις → Απόρρητο και ασφάλεια → Κάμερα, επίτρεψε στις εφαρμογές υπολογιστή να τη χρησιμοποιούν και δοκίμασε ξανά.",
    "Try again": "Δοκίμασε ξανά",
    "Camera in the preview": "Κάμερα στην προεπισκόπηση",
    "Ask me": "Να ερωτώμαι",
    "Allowed": "Επιτρέπεται",
    "Not allowed": "Δεν επιτρέπεται",
    "Screen": "Οθόνη",
    "Camera": "Κάμερα",
    "Pick a camera": "Διάλεξε κάμερα",
    "Cameras need Windows for now": "Οι κάμερες χρειάζονται προς το παρόν Windows",
    "On the stream now": "Στη μετάδοση τώρα",
    "No preview of this camera": "Χωρίς προεπισκόπηση για αυτή την κάμερα",
    "Bring forward": "Μεταφορά μπροστά",
    "Send back": "Μεταφορά πίσω",
    "Remove": "Αφαίρεση",
    "Click a source to move, size, crop or turn it.": "Κάνε κλικ σε μια πηγή για να τη μετακινήσεις, να αλλάξεις το μέγεθός της, να την περικόψεις ή να τη γυρίσεις.",
    "No camera found": "Δεν βρέθηκε κάμερα",
    "Looking for cameras…": "Αναζήτηση καμερών…",
    "Refresh": "Ανανέωση",
    "Position": "Θέση",
    "Size": "Μέγεθος",
    "Turn": "Περιστροφή",
    "Mirror": "Καθρέφτης",
    "Crop": "Περικοπή",
    "L": "Α",
    "T": "Π",
    "R": "Δ",
    "B": "Κ",
    "Opacity": "Αδιαφάνεια",
    "Fit": "Προσαρμογή",
    "Fill": "Γέμισμα",
    "Reset": "Επαναφορά",
    "Preview on": "Προεπισκόπηση ενεργή",
    "Preview off": "Προεπισκόπηση ανενεργή",
    "Drag to move. Drag a corner to size, with Shift to stretch, with Alt to crop. The arrow keys move it by 1 pixel, with Shift by 10.": "Σύρε για μετακίνηση. Σύρε μια γωνία για αλλαγή μεγέθους, με Shift για τέντωμα, με Alt για περικοπή. Τα βέλη το μετακινούν κατά 1 εικονοστοιχείο, με Shift κατά 10.",
    "Blur": "Θόλωμα",
    "Picture": "Εικόνα",
    "Strength": "Ένταση",
    "{name} could not be opened as a picture": "Το {name} δεν άνοιξε ως εικόνα",
    "Hide": "Απόκρυψη",
    "Show": "Εμφάνιση",
    "Monitor": "Οθόνη",
    "Capture monitor ({name})": "Οθόνη καταγραφής ({name})",
    "Resolution": "Ανάλυση",
    "Native": "Εγγενής",
    "Frame rate": "Ρυθμός καρέ",
    "Bitrate": "Ρυθμός bit",
    "Twitch takes up to about 6000 kbps. Stay under your upload speed": "Το Twitch δέχεται έως περίπου 6000 kbps. Μείνε κάτω από την ταχύτητα αποστολής σου",
    "Encoder": "Κωδικοποιητής",
    "Auto uses your graphics card: {name}": "Το Αυτόματο χρησιμοποιεί την κάρτα γραφικών σου: {name}",
    "Auto": "Αυτόματο",
    "x264 (CPU, heavy)": "x264 (CPU, βαρύ)",
    "Sources": "Πηγές",
    "Pick the window to show first, under Video": "Διάλεξε πρώτα το παράθυρο που θα φαίνεται, στο Βίντεο",
    "Open Keybinds": "Άνοιγμα Συντομεύσεων",
    "Preview": "Προεπισκόπηση",
    "Only {game}. While it is minimized or closed, the picture is black": "Μόνο το {game}. Όσο είναι ελαχιστοποιημένο ή κλειστό, η εικόνα είναι μαύρη",
    "Only the game Glint sees. While none is on screen, the picture is black": "Μόνο το παιχνίδι που βλέπει το Glint. Όσο δεν υπάρχει κανένα στην οθόνη, η εικόνα είναι μαύρη",
    "Shows black when minimized": "Δείχνει μαύρο όταν ελαχιστοποιηθεί",
    "The screen that is shown": "Η οθόνη που εμφανίζεται",
    "The canvas is {size}": "Ο καμβάς είναι {size}",
    "Same as canvas": "Ίδια με τον καμβά",
    "A camera in your scene is recorded either way": "Μια κάμερα στη σκηνή καταγράφεται έτσι κι αλλιώς",
    "Glint opens your camera to show it in the preview. Nothing is recorded or sent until you record or go live.": "Το Glint ανοίγει την κάμερά σας για την προεπισκόπηση. Τίποτα δεν καταγράφεται ή στέλνεται μέχρι να γράψετε ή να βγείτε ζωντανά.",
    "Recording now": "Εγγραφή τώρα",
    "As in Settings, Video ({what})": "Όπως στις Ρυθμίσεις, Βίντεο ({what})",
    "The LUT and the chroma key show in the recording and the stream, not on this preview.": "Το LUT και το chroma key φαίνονται στην εγγραφή και στη μετάδοση, όχι σε αυτή την προεπισκόπηση.",
    "Not recording": "Χωρίς εγγραφή",
    "The screen capture stopped and is starting again. The recording goes on.": "Η λήψη οθόνης σταμάτησε και ξεκινά ξανά. Η εγγραφή συνεχίζεται.",
    "{encoder} did not start, so the processor does its work. Games may run slower.": "Το {encoder} δεν ξεκίνησε, οπότε τη δουλειά του την κάνει ο επεξεργαστής. Τα παιχνίδια ίσως τρέχουν πιο αργά.",
    "Recording: start / stop recording": "Εγγραφή: έναρξη / διακοπή εγγραφής",
    "Recording: add a marker": "Εγγραφή: προσθήκη δείκτη",
    "Push to talk (hold)": "Πατήστε για ομιλία (κρατήστε)",
    "Switch to scene 1": "Μετάβαση στη σκηνή 1",
    "Switch to scene 2": "Μετάβαση στη σκηνή 2",
    "Switch to scene 3": "Μετάβαση στη σκηνή 3",
    "Switch to scene 4": "Μετάβαση στη σκηνή 4",
    "Switch to scene 5": "Μετάβαση στη σκηνή 5",
    "Switch to scene 6": "Μετάβαση στη σκηνή 6",
    "Switch to scene 7": "Μετάβαση στη σκηνή 7",
    "Switch to scene 8": "Μετάβαση στη σκηνή 8",
    "Switch to scene 9": "Μετάβαση στη σκηνή 9",
    "Pause clipping?": "Παύση του clipping;",
    "Pausing it frees your PC for the stream. It resumes when the stream ends.": "Η παύση αφήνει το PC ελεύθερο για τη μετάδοση. Συνεχίζει όταν τελειώσει η μετάδοση.",
    "Pausing it frees your PC for the recording. It resumes when the recording ends.": "Η παύση αφήνει το PC ελεύθερο για την εγγραφή. Συνεχίζει όταν τελειώσει η εγγραφή.",
    "Pause clipping": "Παύση clipping",
    "Keep clipping": "Συνέχεια clipping",
    "Clipping while recording or streaming": "Clipping κατά την εγγραφή ή μετάδοση",
    "Clipping resumes when the recording or stream ends": "Το clipping συνεχίζει όταν τελειώσει η εγγραφή ή η μετάδοση",
    "Pause it": "Παύση",
    "Keep it running": "Να συνεχίζει",
    "Audio output capture": "Λήψη εξόδου ήχου",
    "Audio input capture": "Λήψη εισόδου ήχου",
    "What plays on this output": "Ό,τι παίζει σε αυτή την έξοδο",
    "Another microphone, a virtual mic or cable, a capture card's sound or an audio interface": "Άλλο μικρόφωνο, εικονικό μικρόφωνο ή καλώδιο, ήχος κάρτας λήψης ή κάρτα ήχου",
    "Add an output": "Προσθήκη εξόδου",
    "Twitch, YouTube, Kick and the recording": "Twitch, YouTube, Kick και η εγγραφή",
    "Widescreen": "Ευρεία οθόνη",
    "TikTok": "TikTok",
    "Vertical": "Κάθετο",
    "Alerts": "Ειδοποιήσεις",
    "Browser": "Browser",
    "Hello!": "Γεια!",
    "Nice play": "Ωραία φάση",
    "Alerts show here": "Οι ειδοποιήσεις εμφανίζονται εδώ",
    "Type the page's address in Properties": "Γράψε τη διεύθυνση της σελίδας στις Ιδιότητες",
    "URL": "URL",
    "Page size": "Μέγεθος σελίδας",
    "Custom CSS": "Προσαρμοσμένο CSS",
    "Refresh page": "Ανανέωση σελίδας",
    "Shows a web page, such as a Streamlabs or StreamElements widget. For a solid background, use Filters, Colour key.": "Δείχνει μια ιστοσελίδα, όπως ένα widget του Streamlabs ή του StreamElements. Για συμπαγές φόντο, χρησιμοποίησε Φίλτρα, Κλειδί χρώματος.",
    "Text size": "Μέγεθος κειμένου",
    "Alert settings": "Ρυθμίσεις ειδοποιήσεων",
    "Shows your Twitch and Kick chat.": "Δείχνει το chat σου σε Twitch και Kick.",
    "Shows follows, subs, gifts, bits and raids.": "Δείχνει follows, subs, δώρα, bits και raids.",
    "Edit Transform": "Μετασχηματισμός",
    "Reset Transform": "Επαναφορά μετασχηματισμού",
    "Stretch to Screen": "Τέντωμα στην οθόνη",
    "Fit to Screen": "Προσαρμογή στην οθόνη",
    "Center on Screen": "Στο κέντρο της οθόνης",
    "Center Horizontal": "Οριζόντιο κέντρο",
    "Center Vertical": "Κάθετο κέντρο",
    "Flip Vertical": "Κάθετη αναστροφή",
    "Flip Horizontal": "Οριζόντια αναστροφή",
    "Rotate 90 Degrees CW": "Περιστροφή 90 μοίρες δεξιά",
    "Rotate 90 Degrees CCW": "Περιστροφή 90 μοίρες αριστερά",
    "Rotate 180 Degrees": "Περιστροφή 180 μοίρες",
    "Order": "Σειρά",
    "Move Up": "Μετακίνηση πάνω",
    "Move Down": "Μετακίνηση κάτω",
    "Edit Filters": "Επεξεργασία φίλτρων",
    "Copy Filters": "Αντιγραφή φίλτρων",
    "Paste Filters": "Επικόλληση φίλτρων",
    "In the mixer": "Στον μίκτη",
    "Looking for devices…": "Αναζήτηση συσκευών…",
    "Add Audio Source": "Προσθήκη πηγής ήχου",
    "Microphones, virtual mics and cables, capture cards": "Μικρόφωνα, εικονικά μικρόφωνα και καλώδια, κάρτες λήψης",
    "What plays on a device, such as a virtual cable or a second headset": "Ό,τι παίζει σε μια συσκευή, όπως ένα εικονικό καλώδιο ή δεύτερα ακουστικά",
    "The mixer holds up to {n} extra devices. Remove one in Settings, under Audio.": "Ο μίκτης χωράει έως {n} επιπλέον συσκευές. Αφαίρεσε μία στις Ρυθμίσεις, στον Ήχο.",
    "Stats": "Στατιστικά",
    "Notes": "Σημειώσεις",
    "Notes for this stream": "Σημειώσεις για αυτή τη μετάδοση",
    "Dropped frames (network)": "Χαμένα καρέ (δίκτυο)",
    "{fps} of {want} fps": "{fps} από {want} fps",
    "Disk space": "Ελεύθερος χώρος",
    "Stopped": "Σταμάτησε",
    "CPU (Glint)": "CPU (Glint)",
    "Memory (Glint)": "Μνήμη (Glint)",
    "Glint's Recording page: scenes from your screen, a game or a window, cameras, pictures, videos and text, the sound mixer with filters and monitoring, and recording with settings of its own. Part of Glint.": "Η σελίδα εγγραφής του Glint: σκηνές από την οθόνη, ένα παιχνίδι ή παράθυρο, κάμερες, εικόνες, βίντεο και κείμενο, μίκτης ήχου με φίλτρα και ακρόαση, και εγγραφή με δικές της ρυθμίσεις. Μέρος του Glint.",
    "A scene has one screen or game in Glint": "Στο Glint μια σκηνή έχει μία οθόνη ή ένα παιχνίδι",
    "A scene inside a scene that is turned cannot be taken apart": "Μια περιστραμμένη σκηνή μέσα σε σκηνή δεν μπορεί να χωριστεί",
    "A theme does not hold widget links. Paste yours in its Properties": "Ένα θέμα δεν περιέχει συνδέσμους widget. Επικόλλησε τον δικό σου στις Ιδιότητες",
    "Add {n}": "Προσθήκη {n}",
    "Alert box": "Πλαίσιο ειδοποιήσεων",
    "Bit goal": "Στόχος bits",
    "Charity goal": "Στόχος φιλανθρωπίας",
    "Chat box": "Πλαίσιο συνομιλίας",
    "Chat highlight": "Επισήμανση συνομιλίας",
    "Custom widget": "Προσαρμοσμένο widget",
    "Delete \"{name}\" with its {n} scenes?": "Διαγραφή του \"{name}\" με τις {n} σκηνές του;",
    "Delete scene set": "Διαγραφή συνόλου σκηνών",
    "Emote wall": "Τοίχος emote",
    "Event list": "Λίστα συμβάντων",
    "Everything was brought over.": "Μεταφέρθηκαν όλα.",
    "Follower goal": "Στόχος ακολούθων",
    "Game Pulse": "Game Pulse",
    "Glint does not have the font {font}": "Το Glint δεν έχει τη γραμματοσειρά {font}",
    "Glint has Cut and Fade. Fade is used instead": "Το Glint έχει Κόψιμο και Σβήσιμο. Χρησιμοποιείται Σβήσιμο",
    "Glint has no playlists": "Το Glint δεν έχει λίστες αναπαραγωγής",
    "Glint has no source of this kind ({kind})": "Το Glint δεν έχει πηγή αυτού του είδους ({kind})",
    "Import a file…": "Εισαγωγή αρχείου…",
    "It belongs to another canvas": "Ανήκει σε άλλον καμβά",
    "It has no file": "Δεν έχει αρχείο",
    "It shows a file from the PC. Glint shows web addresses": "Δείχνει αρχείο από τον υπολογιστή. Το Glint δείχνει διευθύνσεις ιστού",
    "Its address cannot be shown": "Η διεύθυνσή του δεν μπορεί να εμφανιστεί",
    "Its crop was left out": "Η περικοπή του παραλείφθηκε",
    "Its mirroring was left out": "Ο καθρεφτισμός του παραλείφθηκε",
    "Its blending mode was left out": "Η λειτουργία ανάμειξής του παραλείφθηκε",
    "Its show and hide transitions were left out": "Οι μεταβάσεις εμφάνισης και απόκρυψής του παραλείφθηκαν",
    "The file does not say how large its picture is. Use Fit if its size is wrong": "Το αρχείο δεν λέει πόσο μεγάλη είναι η εικόνα του. Αν το μέγεθος είναι λάθος, πάτησε Προσαρμογή",
    "Its text comes from a file": "Το κείμενό του προέρχεται από αρχείο",
    "Media share": "Κοινή χρήση πολυμέσων",
    "My scenes": "Οι σκηνές μου",
    "Only Streamlabs and StreamElements widgets go here. Use Browser for other pages": "Εδώ μπαίνουν μόνο widget των Streamlabs και StreamElements. Για άλλες σελίδες χρησιμοποίησε το Πρόγραμμα περιήγησης",
    "Only the first picture of the slideshow was brought over": "Μεταφέρθηκε μόνο η πρώτη εικόνα της παρουσίασης",
    "Paste one or more widget links, one on each line. They stay hidden, because anyone who has one can use your widget.": "Επικόλλησε έναν ή περισσότερους συνδέσμους widget, έναν σε κάθε γραμμή. Μένουν κρυφοί, γιατί όποιος έχει έναν μπορεί να χρησιμοποιήσει το widget σου.",
    "Pick the window again in Settings, Video": "Διάλεξε ξανά το παράθυρο στις Ρυθμίσεις, Βίντεο",
    "Pick your camera in its Properties": "Διάλεξε την κάμερά σου στις Ιδιότητες",
    "Poll": "Δημοσκόπηση",
    "Scene set": "Σύνολο σκηνών",
    "Sound devices are set in Glint's mixer": "Οι συσκευές ήχου ορίζονται στον μείκτη του Glint",
    "Sponsor banner": "Πανό χορηγού",
    "Stream boss": "Stream boss",
    "Streamlabs and StreamElements": "Streamlabs και StreamElements",
    "Streamlabs fills in this text. Use one of its widgets instead": "Αυτό το κείμενο το συμπληρώνει το Streamlabs. Χρησιμοποίησε ένα widget του",
    "Streamlabs leaves browser sources, colour sources, screens and sound devices out of its theme files": "Το Streamlabs δεν βάζει στα θέματα πηγές προγράμματος περιήγησης, πηγές χρώματος, οθόνες και συσκευές ήχου",
    "Streamlabs no longer has this widget": "Το Streamlabs δεν έχει πια αυτό το widget",
    "Subscriber goal": "Στόχος συνδρομητών",
    "Super Chat goal": "Στόχος Super Chat",
    "Test": "Δοκιμή",
    "Follow": "Follow",
    "Subscription": "Συνδρομή",
    "Tip": "Δωρεά",
    "Bits": "Bits",
    "Raid": "Raid",
    "Super Chat": "Super Chat",
    "Show a sample": "Εμφάνιση δείγματος",
    "Test in Streamlabs": "Δοκιμή στο Streamlabs",
    "Test in StreamElements": "Δοκιμή στο StreamElements",
    "This is a test": "Αυτή είναι μια δοκιμή",
    "{name}: this link is no longer valid. Copy it again in Streamlabs": "{name}: αυτός ο σύνδεσμος δεν ισχύει πια. Αντίγραψέ τον ξανά από το Streamlabs",
    "{name} is not connected to Streamlabs yet. Try again in a moment": "Το {name} δεν έχει συνδεθεί ακόμη στο Streamlabs. Δοκίμασε ξανά σε λίγο",
    "{name} did not move. It may be set not to show this": "Το {name} δεν κινήθηκε. Ίσως είναι ρυθμισμένο να μην το δείχνει",
    "You are live. Your viewers will see and hear the test.": "Μεταδίδεις ζωντανά. Οι θεατές σου θα δουν και θα ακούσουν τη δοκιμή.",
    "Switch the preview and the widget on to see its test": "Άνοιξε την προεπισκόπηση και το widget για να δεις τη δοκιμή του",
    "In this scene": "Σε αυτή τη σκηνή",
    "Test all": "Δοκιμή όλων",
    "Text cannot be turned": "Το κείμενο δεν περιστρέφεται",
    "Text has one line in Glint": "Στο Glint το κείμενο έχει μία γραμμή",
    "The file does not say what it is": "Το αρχείο δεν λέει τι είναι",
    "The file {file} could not be opened": "Το αρχείο {file} δεν άνοιξε",
    "The file {file} is not on this PC": "Το αρχείο {file} δεν υπάρχει σε αυτόν τον υπολογιστή",
    "The filter \"{filter}\" was left out. Set it again under Filters": "Το φίλτρο \"{filter}\" παραλείφθηκε. Όρισέ το ξανά στα Φίλτρα",
    "The scene it shows is not in the file": "Η σκηνή που δείχνει δεν υπάρχει στο αρχείο",
    "Themes and OBS scenes: drop a .overlay or .json file on the preview.": "Θέματα και σκηνές OBS: άφησε ένα αρχείο .overlay ή .json στην προεπισκόπηση.",
    "There are no scenes in this file": "Δεν υπάρχουν σκηνές σε αυτό το αρχείο",
    "This is not a web address": "Δεν είναι διεύθυνση ιστού",
    "This is not a widget's link. In Streamlabs, use Copy next to Widget URL": "Δεν είναι σύνδεσμος widget. Στο Streamlabs πάτησε Copy δίπλα στο Widget URL",
    "This is not an overlay's link. In StreamElements, use Copy link on the overlay": "Δεν είναι σύνδεσμος overlay. Στο StreamElements πάτησε Copy link στο overlay",
    "Tip goal": "Στόχος δωρεών",
    "Tip jar": "Βάζο δωρεών",
    "Tip ticker": "Κυλιόμενες δωρεές",
    "Viewer count": "Πλήθος θεατών",
    "What could not be brought over as it was:": "Όσα δεν μεταφέρθηκαν όπως ήταν:",
    "Wheel": "Τροχός",
    "Whole file": "Όλο το αρχείο",
    "{n} scenes are in the new scene set \"{name}\". Your own scenes are unchanged.": "{n} σκηνές μπήκαν στο νέο σύνολο \"{name}\". Οι δικές σου σκηνές δεν άλλαξαν.",
  },
};

Glint.register({
  defaults: { pause_clips: "ask", source: "monitor", source_picked: false, window_hwnd: 0, window_exe: "", window_title: "", monitor: -1, height: 1080, fps: 60, bitrate: 6000, encoder: "auto", audio: true, mix: null, preview: true, camera_access: "ask", scene: null, scenes: null, scene_live: "", scene_edit: "", transition: "cut", fade_ms: 500, rec: null, moved: 0 },
  pages: [{
    id: "record",
    title: "Record",
    icon: REC_ICON,
    render: (c) => obsHtml(c, "record"),
    after: (c, root) => afterRec(c, root, "record"),
  }],
  settings: [
    { title: "Video", cat: "recordings", render: capVideoRows },
    { title: "Audio", cat: "recordings", render: recSoundRows },
    { title: "Files", cat: "recordings", render: capFileRows },
  ],
  onDrop,
  actions: {
    record: (c) => toggleRecord(c),
    marker: (c) => refresh(c).then(() => recMark(c)),
    "mute-mic": (c, e) => refresh(c).then(() => muteKey(c, "mic", t("Microphone"), e && e.at)),
    "mute-desktop": (c, e) => refresh(c).then(() => muteKey(c, "desktop", t("Desktop audio"), e && e.at)),
    ptt: (c, e) => { pttDown = !(e && e.up); if (!mixOf(c).mic.ptt) return; const at = e && e.at; if (run.running) pushAudio(c, at); else refresh(c).then(() => pushAudio(c, at)); },
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`scene-${n}`, (c) => refresh(c).then(() => { const sc = sceneAt(c, n - 1); if (sc) switchLive(c, sc.id); })])),
  },
  onProc: (st, c) => {
    if (st.name === "devices") { if (!st.running) gotDevices(st, c); return; }
    if (st.name !== PROC) return;
    const was = status.running, started = status.started;
    take(st);
    if (was && !status.running && !status.error) X("ended", started);
    X("refreshed", was);
    if (run.running) watch(c);
    c.render();
  },
  onSave: (c) => {
    mixOf(c); syncWindow(c); pickSync(c);
    const r = recOpts(c), g = c.glint.settings;
    g.record_format = r.format; g.record_tracks = r.tracks === "separate";
    pushLive(c);
  },
  onAct: (name, el, c) => { if (!act(name, el, c)) X("act", name, el); },
  start: (c) => {
    if (moveIn(c)) c.save();
    mixOf(c); scenesOf(c); recOpts(c);
    lastSource = c.s.source;
    refresh(c).then(() => { if (run.running) watch(c); });
    if (typeof T === "object" && T && T.event) T.event.listen("record-changed", ({ payload } = {}) => lrecTake(payload));
    c.invoke("record_status").then((st) => { discordFrom(st); lrecTake(st); }).catch(() => {});
  },
  lang: LANG,
});
