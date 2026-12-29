/** Every slider from -100 to 100, or from 0 where less than nothing means nothing. */
export const ADJUST = ["exposure", "contrast", "highlights", "shadows", "saturation", "vibrance", "temperature", "tint", "sharpness", "vignette", "grain"];
export const FROM_ZERO = new Set(["sharpness", "vignette", "grain"]);
/** What a filter has on top: lifted blacks, and a color for the dark and for the light parts. */
const NOTHING = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, vibrance: 0, temperature: 0, tint: 0, fade: 0, dark: [0, 0, 0], light: [0, 0, 0] };
const IN_SHADER = ["exposure", "contrast", "highlights", "shadows", "saturation", "vibrance", "temperature", "tint", "fade"];
const TILE = 4096;

const steps = (v) => ({ ...NOTHING, ...Object.fromEntries(Object.entries(v || {}).filter(([k]) => k in NOTHING)) });
const filterOf = (doc) => Object.fromEntries(Object.entries(doc.filter?.look || {}).map(([name, v]) => [name, Array.isArray(v) ? v.map((x) => x * doc.filter.strength) : v * doc.filter.strength]));
export const total = (doc, name) => (doc.adjust?.[name] || 0) + (filterOf(doc)[name] || 0);
const PAINTED = ["vignette", "grain"];
export const hasLook = (doc) => !!doc.filter || Object.entries(doc.adjust || {}).some(([k, v]) => v && !PAINTED.includes(k));

/* The same steps twice: here for a PC without WebGL and for the tests, below for the graphics card. */
const smooth = (a, b, x) => { const v = Math.min(1, Math.max(0, (x - a) / (b - a))); return v * v * (3 - 2 * v); };
const luma = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
export function gradePixel(c, p) {
  const T = p.temperature / 100, G = p.tint / 100;
  const before = luma(c);
  c = [c[0] * (1 + 0.28 * T + 0.1 * G), c[1] * (1 - 0.16 * G), c[2] * (1 - 0.28 * T + 0.1 * G)];
  const kept = before / Math.max(luma(c), 1e-4), gain = 2 ** ((p.exposure / 100) * 0.95);
  c = c.map((v) => v * kept * gain);
  let l = luma(c);
  const S = p.shadows / 100, H = p.highlights / 100, dark = 1 - smooth(0, 0.6, l), bright = smooth(0.4, 1, l);
  const lift = 1 + dark * S * (S > 0 ? 0.9 : 0.6) + bright * H * 0.3;
  const k = 1 + (p.contrast / 100) * (p.contrast > 0 ? 1.1 : 0.75);
  c = c.map((v) => (v * lift - 0.5) * k + 0.5);
  l = luma(c);
  const spread = Math.min(1, Math.max(0, Math.max(...c) - Math.min(...c)));
  const s = (1 + p.saturation / 100) * (1 + (p.vibrance / 100) * (1 - spread));
  c = c.map((v) => l + (v - l) * s);
  l = Math.min(1, Math.max(0, luma(c)));
  const f = p.fade / 100;
  return c.map((v, i) => Math.min(1, Math.max(0, (v + p.dark[i] * (1 - l) + p.light[i] * l) * (1 - 0.22 * f) + 0.16 * f)));
}

const VERTEX = "#version 300 es\nout vec2 at;void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);at=p;gl_Position=vec4(p*2.-1.,0,1);}";
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 at; out vec4 color;
uniform sampler2D picture; uniform vec2 size; uniform float sharp;
uniform float a[9], b[9]; uniform vec3 aDark, aLight, bDark, bLight;
float luma(vec3 c) { return dot(c, vec3(.2126, .7152, .0722)); }
vec3 grade(vec3 c, float p[9], vec3 dark, vec3 light) {
  float T = p[6], G = p[7], before = luma(c);
  c *= vec3(1. + .28 * T + .1 * G, 1. - .16 * G, 1. - .28 * T + .1 * G);
  c *= before / max(luma(c), 1e-4) * exp2(p[0] * .95);
  float l = luma(c), S = p[3], H = p[2];
  float lift = 1. + (1. - smoothstep(0., .6, l)) * S * (S > 0. ? .9 : .6) + smoothstep(.4, 1., l) * H * .3;
  float k = 1. + p[1] * (p[1] > 0. ? 1.1 : .75);
  c = (c * lift - .5) * k + .5;
  l = luma(c);
  float spread = clamp(max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)), 0., 1.);
  c = l + (c - l) * (1. + p[4]) * (1. + p[5] * (1. - spread));
  l = clamp(luma(c), 0., 1.);
  return clamp((c + dark * (1. - l) + light * l) * (1. - .22 * p[8]) + .16 * p[8], 0., 1.);
}
vec3 near(vec2 p) { return texture(picture, clamp(p, vec2(.5), size - .5) / size).rgb; }
void main() {
  vec2 p = vec2(at.x, 1. - at.y) * size;
  vec4 own = texture(picture, p / size);
  vec3 c = own.rgb;
  if (sharp > 0.) c = clamp(c + (c - (near(p + vec2(1, 0)) + near(p - vec2(1, 0)) + near(p + vec2(0, 1)) + near(p - vec2(0, 1))) * .25) * sharp, 0., 1.);
  color = vec4(grade(grade(c, a, aDark, aLight), b, bDark, bLight), own.a);
}`;

class Card {
  constructor() {
    this.canvas = document.createElement("canvas");
    const gl = (this.gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, depth: false }));
    if (!gl) throw new Error("no WebGL2");
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "the shader did not link");
    gl.useProgram(program);
    this.at = (name) => gl.getUniformLocation(program, name);
    this.most = Math.min(TILE, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    this.held = new Map();
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }
  texture(from, keep) {
    const { gl } = this, had = this.held.get(from);
    if (had) return gl.bindTexture(gl.TEXTURE_2D, had);
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
    if (keep) this.held.set(from, made); else this.passing = made;
  }
  forget(from) {
    this.gl.deleteTexture(this.held.get(from) || null);
    this.held.delete(from);
  }
  /** The texture of a picture that is asked for again and again stays on the card. */
  run(from, filter, adjust, sharp, keep) {
    const { gl } = this, w = from.width, h = from.height;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    this.texture(from, keep);
    gl.uniform2f(this.at("size"), w, h);
    gl.uniform1f(this.at("sharp"), sharp);
    for (const [name, p] of [["a", filter], ["b", adjust]]) {
      gl.uniform1fv(this.at(name), IN_SHADER.map((k) => p[k] / 100));
      gl.uniform3fv(this.at(`${name}Dark`), p.dark);
      gl.uniform3fv(this.at(`${name}Light`), p.light);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (this.passing) { gl.deleteTexture(this.passing); this.passing = null; }
    if (gl.isContextLost()) throw new Error("the graphics card was lost");
    return this.canvas;
  }
  end() { this.held.clear(); this.gl.getExtension("WEBGL_lose_context")?.loseContext(); this.canvas.width = 0; }
}

function byHand(from, filter, adjust, sharp) {
  const w = from.width, h = from.height, out = Object.assign(document.createElement("canvas"), { width: w, height: h }), x = out.getContext("2d", { willReadFrequently: true });
  x.drawImage(from, 0, 0);
  const src = x.getImageData(0, 0, w, h).data, img = x.createImageData(w, h), d = img.data;
  const at = (px, py, i) => src[(Math.min(h - 1, Math.max(0, py)) * w + Math.min(w - 1, Math.max(0, px))) * 4 + i] / 255;
  for (let py = 0, o = 0; py < h; py++) for (let px = 0; px < w; px++, o += 4) {
    let c = [0, 1, 2].map((i) => src[o + i] / 255);
    if (sharp > 0) c = c.map((v, i) => Math.min(1, Math.max(0, v + (v - (at(px + 1, py, i) + at(px - 1, py, i) + at(px, py + 1, i) + at(px, py - 1, i)) / 4) * sharp)));
    c = gradePixel(gradePixel(c, filter), adjust);
    d[o] = Math.round(c[0] * 255); d[o + 1] = Math.round(c[1] * 255); d[o + 2] = Math.round(c[2] * 255); d[o + 3] = src[o + 3];
  }
  x.putImageData(img, 0, 0);
  return out;
}

const copyOf = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });

/** The original with adjustments and filter, in the size that is needed. One for each open screenshot. */
export class Looks {
  constructor() { this.levels = new Map(); this.done = new Map(); this.card = null; }
  end() {
    this.card?.end();
    for (const c of [...this.levels.values(), ...[...this.done.values()].map((d) => d.canvas)]) c.width = 0;
    this.levels.clear();
    this.done.clear();
    this.card = null;
  }
  engine() {
    if (this.card === null) try { this.card = new Card(); } catch (e) { console.warn("Glint: the look is made without the graphics card", e); this.card = undefined; }
    return this.card;
  }
  /** A smaller copy of the original: at least as fine as it is shown. */
  level(src, k) {
    let step = 1;
    while (step < 16 && k * step * 2 <= 1 && Math.max(src.width, src.height) / (step * 2) >= 256) step *= 2;
    if (step > 1 && !this.levels.has(step)) {
      const c = copyOf(Math.round(src.width / step), Math.round(src.height / step)), x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(src, 0, 0, c.width, c.height);
      this.levels.set(step, c);
    }
    return { from: step > 1 ? this.levels.get(step) : src, step };
  }
  /** `once` keeps the full size for the saved file, only as long as that is drawn. */
  of(src, doc, k, once = null) {
    const { from, step } = this.level(src, k), had = this.done.get(step);
    if (once && step === 1 && once.canvas) return once.canvas;
    if (had && had.adjust === doc.adjust && had.filter === doc.filter) return had.canvas;
    const keep = !once || step > 1, canvas = (keep && had?.canvas) || copyOf(from.width, from.height);
    this.apply(from, canvas.getContext("2d"), doc, 1 / step, keep);
    if (!keep) once.canvas = canvas;
    if (keep) {
      this.done.delete(step);
      this.done.set(step, { adjust: doc.adjust, filter: doc.filter, canvas });
      for (const [old, d] of this.done) if (this.done.size > 3) { this.done.delete(old); d.canvas.width = 0; if (this.card) this.card.forget(old > 1 ? this.levels.get(old) : src); }
    }
    return canvas;
  }
  apply(from, x, doc, scale, keep) {
    const filter = steps(filterOf(doc)), adjust = steps(doc.adjust), sharp = (Math.min(100, Math.max(0, total(doc, "sharpness"))) / 100) * 1.6 * scale;
    const w = from.width, h = from.height, card = this.engine(), most = card ? card.most : 1e9;
    x.globalCompositeOperation = "copy";
    const make = (part, stays) => {
      if (this.card) try { return this.card.run(part, filter, adjust, sharp, stays); } catch (e) { console.warn("Glint: the graphics card gave up on the look", e); this.card = undefined; }
      return byHand(part, filter, adjust, sharp);
    };
    if (w <= most && h <= most) return void x.drawImage(make(from, keep), 0, 0);
    x.globalCompositeOperation = "source-over";
    x.clearRect(0, 0, w, h);
    // A picture that is larger than the card takes goes through in parts, each with a pixel of its neighbors.
    const size = most - 2;
    for (let py = 0; py < h; py += size) for (let px = 0; px < w; px += size) {
      const x0 = Math.max(0, px - 1), y0 = Math.max(0, py - 1), x1 = Math.min(w, px + size + 1), y1 = Math.min(h, py + size + 1);
      const part = copyOf(x1 - x0, y1 - y0);
      part.getContext("2d").drawImage(from, -x0, -y0);
      const cw = Math.min(size, w - px), ch = Math.min(size, h - py);
      x.drawImage(make(part, false), px - x0, py - y0, cw, ch, px, py, cw, ch);
      part.width = 0;
    }
  }
}

/** Settings that spread a flat picture over the whole range. */
export function autoAdjust(src) {
  const c = copyOf(160, 90), x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(src, 0, 0, 160, 90);
  const d = x.getImageData(0, 0, 160, 90).data, all = [], spread = [];
  for (let i = 0; i < d.length; i += 4) { all.push(luma([d[i], d[i + 1], d[i + 2]]) / 255); spread.push((Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])) / 255); }
  all.sort((a, b) => a - b);
  const at = (f) => all[Math.floor(f * (all.length - 1))], low = at(0.02), high = at(0.98), mid = at(0.5), colorful = spread.reduce((a, b) => a + b, 0) / spread.length;
  const within = (v, a, b) => Math.round(Math.min(b, Math.max(a, v)));
  return { exposure: within(Math.log2(Math.min(0.96 / Math.max(high, 0.05), 0.46 / Math.max(mid, 0.05))) * 55, -25, 45), contrast: within((0.82 - (high - low)) * 60, 0, 30), shadows: within((0.28 - at(0.25)) * 70, 0, 30), highlights: within((0.9 - high) * 40, -20, 10), vibrance: within((0.35 - colorful) * 80, 0, 30) };
}
