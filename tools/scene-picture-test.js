"use strict";
/* Draws a scene with the page's own code and with the ffmpeg arguments of a stream of it, and compares the two pictures.
   node tools/scene-picture-test.js [words of case names] [--out <folder for the pictures of failed cases>] */
const http = require("http"), fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
// Without the drive, a path on Windows is an address on the test's page too.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "glint-scene-")).replace(/^[A-Za-z]:/, "").replaceAll("\\", "/");
const argv = process.argv.slice(2), outAt = argv.indexOf("--out"), out = outAt < 0 ? "" : path.resolve(argv.splice(outAt, 2)[1]);
const wanted = (name) => !argv.length || argv.some((w) => name.includes(w));
const W = 1280, H = 720, TILE = 20;
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

function ff(args, tool = "ffmpeg") {
  const r = spawnSync(tool, ["-hide_banner", "-loglevel", "error", ...args], { maxBuffer: 1 << 28, timeout: 90000 });
  if (r.status !== 0) throw new Error(`${tool}: ${String(r.stderr || r.error).trim().split("\n").slice(-4).join(" | ")}`);
  return r.stdout;
}
/** A path inside a filter graph, where a colon parts options. */
const inGraph = (p) => p.replaceAll("\\", "/").replace(/:/g, "\\\\:");
const at = (name) => `${dir}/${name}`, hex = (c) => c.map((v) => v.toString(16).padStart(2, "0")).join("");
const picture = (name, graph) => { ff(["-y", "-f", "lavfi", "-i", graph, "-frames:v", "1", at(name)]); return at(name); };
const boxes = (cols, w, h) => cols.map((c, i) => `drawbox=x=${i * w}:y=0:w=${w}:h=${h}:color=0x${hex(c)}:t=fill:replace=1`).join(",");
const raw = (file, more = []) => ff(["-i", file, ...more, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
/** What a player shows, which takes a picture without a tag for BT.709. */
const played = (file) => ff(["-i", file, "-frames:v", "1", "-vf", "select=gte(n\\,6),scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int,format=rgb24", "-f", "rawvideo", "-"]);
const tagsOf = (file) => ff(["-select_streams", "v", "-show_entries", "stream=pix_fmt,color_range,color_space,color_primaries,color_transfer", "-of", "default=nk=1:nw=1", file], "ffprobe").toString().trim().split(/\r?\n/).slice(0, 5).join(" ");
const RIGHT_TAGS = "yuv420p tv bt709 bt709 bt709";
const px = (pic, x, y) => { const i = (Math.round(y) * W + Math.round(x)) * 3; return [...pic.subarray(i, i + 3)]; };
const near = (a, b, most) => a.every((v, i) => Math.abs(v - b[i]) <= most);

/** The mean difference of the whole and of its worst tile: a line at another place shows in the second. */
function compare(a, b) {
  const across = W / TILE, tiles = new Float64Array(across * (H / TILE));
  let sum = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]), p = Math.floor(i / 3); sum += d; tiles[Math.floor(p / W / TILE) * across + Math.floor((p % W) / TILE)] += d; }
  const tile = Math.max(...tiles), n = tiles.indexOf(tile);
  return { mean: sum / a.length, tile: tile / (TILE * TILE * 3), where: [(n % across) * TILE, Math.floor(n / across) * TILE] };
}

const BARS = [[220, 30, 30], [30, 160, 60], [40, 60, 200], [220, 210, 40], [200, 60, 190], [60, 200, 210], [235, 235, 235], [128, 128, 128], [230, 130, 30], [120, 50, 200]];
const FONT = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", "C:/Windows/Fonts/segoeuib.ttf"].find((f) => fs.existsSync(f));
const grid = `color=c=0x30343c:s=${W}x${H},format=rgb24,drawgrid=w=80:h=80:t=2:color=0x8a93a6`;
const S = (type, o) => ({ id: type, type, x: 0, y: 0, w: 1, h: 1, crop: [0, 0, 0, 0], rot: 0, flip: false, vflip: false, opacity: 100, visible: true, ...o });
const image = (file, w, h, o) => S("image", { id: path.basename(file), file, name: "p", aw: w, ah: h, ...o });

const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".ttf": "font/ttf", ".webm": "video/webm" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]), file = rel.startsWith(dir) ? rel : rel === "/__font.ttf" ? FONT : path.join(root, rel);
  fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }); res.end(err ? "" : data); });
});

let page;
/** Sets the scene and gives what its stream's picture is made with. `set`: other settings. */
const setScene = (sources, set = {}) => page.evaluate(async ([sources, set]) => {
  const s = S.settings.plugins.recording;
  Object.assign(s, { height: 720, fps: 30, encoder: "x264", transition: "cut", scenes: [{ id: "one", name: "One", sources }], scene_live: "one", scene_edit: "one" }, set);
  plugBeforeSave(); render();
  GlintStudio.prepare();
  await new Promise((r) => setTimeout(r, 60));
  return GlintStudio.spec();
}, [sources, set]);

/** The stage as the page draws it, as large as the canvas. `screen`: the picture that stands for the captured screen. */
async function drawn(screen) {
  await page.evaluate(async (screen) => {
    const stage = document.querySelector(".st-stage"), pic = new Image();
    if (screen) { pic.src = screen; await pic.decode(); }
    for (const cv of stage.querySelectorAll("canvas[data-shot]")) {
      const own = document.createElement("canvas");
      own.style.cssText = cv.style.cssText; own.width = pic.naturalWidth; own.height = pic.naturalHeight;
      own.getContext("2d").drawImage(pic, 0, 0);
      cv.replaceWith(own);
    }
    window.dispatchEvent(new Event("resize"));
    for (const el of stage.querySelectorAll("img")) await el.decode().catch(() => {});
    for (const el of stage.querySelectorAll("video")) if (el.src) await new Promise((r) => (el.readyState >= 2 ? r() : (el.onloadeddata = r, setTimeout(r, 4000))));
    await document.fonts.ready;
    await new Promise((r) => setTimeout(r, stage.querySelector("iframe") ? 500 : 60));
  }, screen);
  const file = at("page.png");
  await page.locator(".st-stage").screenshot({ path: file });
  return raw(file);
}
/** `spec` with the picture `screen` for the captured one, as it leaves the encoder. `change`: of the arguments. */
function encoded(spec, screen, change = (a) => a, name = "sent") {
  const file = at(`${name}.ts`), swap = [
    ["{source}", `movie=${inGraph(screen)}:loop=0,setpts=N/(30*TB),format=bgra`], ["{textdir}", inGraph(dir)], ["{textpath}", dir], [/setpts='st\(1,\(RTCTIME[^']*'/g, "setpts=PTS"],
    [/\{kbps(?:@\d+)?:(\d+)\}/g, "40000"], [/C\\\\:\/Windows\/Fonts\/[\w.]+/g, inGraph(FONT)], [/,realtime\b/g, ""],
  ];
  const args = spec.feed.map((a) => swap.reduce((s, [from, to]) => (from instanceof RegExp ? s.replace(from, to) : s.replaceAll(from, to)), a));
  const web = change(args.map((a) => (a.startsWith("gfxcapture=hwnd") ? `movie=${inGraph(at("web.png"))}:loop=0,setpts=N/(30*TB),format=bgra` : a))).filter((a, i, all) => a !== "-thread_queue_size" && all[i - 1] !== "-thread_queue_size");
  fs.rmSync(file, { force: true });
  ff([...web.slice(web.indexOf("-nostdin") + 1, -1), "-t", "0.6", file]);
  return file;
}

/** `within`: x, y, width and height of the part to compare. */
async function same(name, sources, { most = 9, screen = at("grid.png"), set, within, web } = {}) {
  if (!wanted(name)) return;
  const spec = await setScene(sources, set);
  const a = await drawn(screen), file = encoded(spec, screen, web && ((l) => l.map((v) => v.replaceAll(inGraph(at("web.png")), inGraph(web))))), b = played(file);
  if (within) for (const pic of [a, b]) for (let i = 0; i < pic.length; i++) { const p = Math.floor(i / 3), x = (p % W) - within[0], y = Math.floor(p / W) - within[1]; if (x < 0 || y < 0 || x >= within[2] || y >= within[3]) pic[i] = 0; }
  const d = compare(a, b), ok = d.tile <= most;
  check(`${name}: the recording shows what the preview shows`, ok, `mean ${d.mean.toFixed(2)}, worst tile ${d.tile.toFixed(1)} of ${most} at ${d.where}`);
  if (ok || !out) return;
  fs.mkdirSync(out, { recursive: true });
  const rgb = (n, pic) => { fs.writeFileSync(at(n), pic); return ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", at(n)]; };
  ff(["-y", ...rgb("a.rgb", a), ...rgb("b.rgb", b), "-filter_complex", "vstack", "-frames:v", "1", path.join(out, `${name.replace(/\W+/g, "-")}.png`)]);
}

async function colours() {
  const cols = [[255, 0, 0], [0, 200, 0], [0, 0, 255], [224, 172, 105], [86, 125, 70], [255, 255, 255], [0, 0, 0], [128, 128, 128]], green = [0, 200, 0];
  const patches = picture("patches.png", `color=c=black:s=${W}x${H},format=rgb24,${boxes(cols, 160, H)}`);
  picture("green.png", `color=c=0x${hex(green)}:s=400x400,format=rgb24`);
  const clip = (name, vf, more) => { ff(["-y", "-f", "lavfi", "-i", `color=c=0x${hex(green)}:s=640x360:r=30:d=2,format=rgb24`, "-vf", vf, ...more, at(name)]); return at(name); };
  const hd = ["scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", ["-c:v", "libx264", "-crf", "4", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]];
  const video = clip("hd.mp4", ...hd), untagged = clip("untagged.mp4", hd[0], hd[1].slice(0, 4)), camera = clip("camera.avi", "format=yuvj422p", ["-c:v", "mjpeg", "-q:v", "1"]);
  const small = (i) => ({ x: 0.02 + i * 0.16, y: 0.7, w: 0.12, h: 0.2 }), film = (id, file, i) => S("video", { id, file, name: "v", aw: 640, ah: 360, loop: true, ...small(i) });
  const others = [image(at("green.png"), 400, 400, small(0)), film("hd", video, 1), film("camera", camera, 2), S("color", { color: `#${hex(green)}`, ...small(3) }), image(at("green.png"), 400, 400, { id: "cc", ...small(4), vf: { cc: true, sat: 101 } }), film("untagged", untagged, 5)];
  ff(["-y", "-i", at("green.png"), at("alert.png")]);
  others.push(S("alert", { ...small(0), y: 0.45 }));
  const seen = (file, spots) => { const p = played(file); return spots.map(([x, y, c]) => ({ c, got: px(p, x, y) })); };
  const verdict = (name, file, spots, tags = RIGHT_TAGS) => {
    const got = seen(file, spots), wrong = got.filter((g) => !near(g.got, g.c, 4)), t = tagsOf(file);
    check(name, !wrong.length && t === tags, [...wrong.map((g) => `${g.c} is shown as ${g.got}`), t].join("; "));
  };
  const all = cols.map((c, i) => [i * 160 + 80, 200, c]), onTop = others.map((o) => [(o.x + o.w / 2) * W, (o.y + o.h / 2) * H, green]);
  const nv12 = (a) => a.map((v) => v.replaceAll("format=nv12", "format=nv12,format=yuv420p")), as264 = (a) => { const i = a.indexOf("-c:v"), end = a.indexOf("-b:v"); return nv12([...a.slice(0, i), "-c:v", "libx264", ...a.slice(end)]); };
  for (const enc of ["x264", "nvenc", "amf", "qsv"]) {
    const spec = await setScene([S("screen", { w: 0.9999 }), ...others], { encoder: enc });
    verdict(`colours: a scene for ${enc} shows every source in its own colours, tagged BT.709`, encoded(spec, patches, enc === "x264" ? undefined : as264), [...all, ...onTop].slice(1));
  }
  verdict("colours: the same with the screen as the canvas", encoded(await setScene([S("screen", {}), ...others]), patches), [...all, ...onTop]);
  const none = await setScene(others.slice(0, 1));
  verdict("colours: the same without a screen, and without a video that says its own", encoded(none, patches), onTop.slice(0, 1));
  verdict("colours: a camera's full range does not become the canvas's", encoded(await setScene([S("screen", {}), others[2]]), patches), [...all, onTop[2]]);
  const own = async (encoder) => (await setScene([S("screen", {})], { encoder })).feed.join(" ");
  check("colours: a plain screen for NVENC names what NVENC leaves out", (await own("nvenc")).includes(" -color_primaries bt709 -color_trc bt709 ") && !(await own("amf")).includes("-color"));
  const card = await page.evaluate(() => GlintStudio.spec().stand_in);
  check("colours: the picture that stands in is tagged alike", tagsOf(encoded({ feed: card }, patches, (a) => a, "card")) === RIGHT_TAGS, tagsOf(at("card.ts")));
}

async function crops() {
  picture("bars.png", `color=c=black:s=1000x500,format=rgb24,${boxes(BARS, 100, 500)},drawbox=x=0:y=350:w=1000:h=150:color=0x101820:t=fill`);
  const place = { x: 0.25, y: 0.2, w: 0.45, h: 0.5 }, bars = (o) => [S("screen", {}), image(at("bars.png"), 1000, 500, { ...place, ...o })];
  await same("a plain picture", bars({}));
  await same("a cropped picture", bars({ crop: [0.3, 0.1, 0, 0] }));
  await same("a mirrored picture, cropped on the left", bars({ flip: true, crop: [0.3, 0, 0, 0] }));
  await same("a picture upside down, cropped at the top", bars({ vflip: true, crop: [0, 0.4, 0, 0] }));
  await same("a picture mirrored both ways, cropped on the right and at the bottom", bars({ flip: true, vflip: true, crop: [0, 0, 0.35, 0.2] }));
  await same("a mirrored, cropped and turned picture", bars({ flip: true, crop: [0.3, 0, 0, 0.1], rot: 25 }), { most: 14 });
  await same("a mirrored and cropped screen", [S("screen", { ...place, flip: true, crop: [0.3, 0, 0.1, 0.2] })], { screen: picture("wide.png", `color=c=black:s=${W}x${H},format=rgb24,${boxes(BARS, 128, H)},drawbox=x=0:y=500:w=${W}:h=220:color=0x101820:t=fill`) });
  fs.writeFileSync(at("web.html"), `<body style="margin:0"><img src="bars.png" style="display:block;width:1000px;height:500px">`);
  ff(["-y", "-i", at("bars.png"), at("web.png")]);
  const base = await page.evaluate(() => location.origin), web = (o) => [S("screen", {}), S("web", { url: base + at("web.html"), pw: 1000, ph: 500, css: "", ...place, ...o })];
  await same("a web page", web({}));
  fs.writeFileSync(at("clear.html"), `<body style="margin:0"><img src="clear.png" style="display:block;width:1000px;height:500px">`);
  const clear = picture("clear.png", "color=c=black:s=1000x500,format=rgba,geq=r=230:g=60:b=60:a='if(lt(X,300),255,0)'");
  await same("a see-through web page", web({ url: base + at("clear.html") }), { web: clear });
  await same("a mirrored and cropped web page", web({ flip: true, crop: [0.3, 0.1, 0, 0.2] }));
}

async function filters() {
  const soft = [[200, 70, 60], [70, 160, 80], [60, 80, 170], [224, 172, 105], [86, 125, 70], [32, 32, 32], [128, 128, 128], [200, 200, 200]];
  const screen = picture("soft.png", `color=c=black:s=${W}x${H},format=rgb24,${boxes(soft, 160, H)}`), cc = (o) => [S("screen", { x: 0.05, y: 0.05, w: 0.9, h: 0.9, vf: { cc: true, ...o } })];
  for (const [name, o] of [["brightness", { bright: 40 }], ["less brightness", { bright: -30 }], ["contrast", { contrast: 150 }], ["saturation", { sat: 160 }], ["hue", { hue: 40 }], ["gamma", { gamma: 160 }], ["low gamma", { gamma: 60 }], ["all of them", { bright: 10, contrast: 120, sat: 130, gamma: 130, hue: -20 }]])
    await same(`a filter: ${name}`, cc(o), { screen, most: 7 });
  const blue = [54, 90, 200], ground = picture("blue.png", `color=c=0x${hex(blue)}:s=${W}x${H},format=rgb24`), white = picture("white.png", `color=c=white:s=${W}x${H},format=rgb24`);
  const disc = (name, size) => picture(name, `color=c=black:s=${size}x${size},format=rgba,geq=r='if(lt(hypot(X-${size / 2},Y-${size / 2}),${size * 0.4 + 1}),255,0)':g='if(lt(hypot(X-${size / 2},Y-${size / 2}),${size * 0.4 + 1}),255,0)':b='if(lt(hypot(X-${size / 2},Y-${size / 2}),${size * 0.4 + 1}),255,0)':a='255*clip(${size * 0.4}+0.5-hypot(X-${size / 2},Y-${size / 2}),0,1)'`);
  const logo = disc("logo.png", 400), emote = disc("emote.png", 64), box = { x: 0.3, y: 0.2, w: 300 / W, h: 300 / H }, over = (file, size, o) => [S("screen", {}), image(file, size, size, { ...box, ...o })];
  const cube = at("same.cube"), dots = [0, 1];
  fs.writeFileSync(cube, `LUT_3D_SIZE 2\n${dots.flatMap((b) => dots.flatMap((g) => dots.map((r) => `${r} ${g} ${b}`))).join("\n")}\n`);
  await same("a see-through logo with half a LUT", over(logo, 400, { vf: { lut: cube, lut_name: "x", lut_mix: 50 } }), { screen: ground });
  await same("a see-through logo with a chroma key", over(logo, 400, { vf: { key: true } }), { screen: ground });
  await same("a see-through logo, brighter", over(logo, 400, { vf: { cc: true, bright: -40, gamma: 80 } }), { screen: ground, most: 14 });
  if (!wanted("filters")) return;
  for (const [name, list] of [["a large logo made small", over(logo, 400, { w: 133 / W, h: 133 / H })], ["a small emote made large", over(emote, 64, {})]]) {
    const pic = played(encoded(await setScene(list), white));
    let least = 255;
    for (const v of pic) least = Math.min(least, v);
    check(`filters: ${name} has no dark rim`, least > 240, `darkest ${least}`);
  }
  const cloth = [[0, 177, 64], [60, 160, 80], [90, 170, 100]], stay = [[224, 172, 105], [120, 80, 60], [240, 240, 240], [128, 128, 128], [12, 12, 12]], all = [...cloth, ...stay];
  const greens = picture("greens.png", `color=c=black:s=${all.length * 100}x100,format=rgb24,${boxes(all, 100, 100)}`);
  await setScene([S("screen", {}), image(greens, all.length * 100, 100, { id: "key", x: 0, y: 0, w: (all.length * 100) / W, h: 100 / H, vf: { key_sim: 15, key_blend: 5 } })]);
  await page.evaluate(() => document.querySelector('.st-obs [data-pact="src-sel"][data-id="key"]').click());
  await press("vf-key");
  const x = await source("key"), pic = played(encoded(await page.evaluate(() => GlintStudio.spec()), ground)), got = all.map((c, i) => px(pic, i * 100 + 50, 50));
  check("filters: Chroma key as it is when switched on removes a cloth and leaves skin and greys", cloth.every((c, i) => near(got[i], blue, 6)) && stay.every((c, i) => near(got[i + cloth.length], c, 6)), `${x.vf.key_sim} ${x.vf.key_blend}: ${got.join(" | ")}`);
  await page.evaluate(() => { const v = S.settings.plugins.recording.scenes[0].sources[1].vf; Object.assign(v, { key: false, key_sim: 15, key_blend: 9 }); });
  await press("vf-key");
  check("filters: numbers the player set stay", (await source("key")).vf.key_sim === 15);
  await press("src-sel");
}

async function texts() {
  const ground = picture("dark.png", `color=c=0x203040:s=${W}x${H},format=rgb24`), text = (value, o) => [S("screen", {}), S("text", { text: value, font: "segoeb", color: "#ffffff", size: 0.125, shadow: false, bg: false, x: 0.1, y: 0.3, ...o })];
  for (const [value, o] of [["HELLO", {}], ["now", {}], ["gyp", { shadow: true }], ["now", { bg: true }], ["ÅÄÖ gyp", { bg: true, opacity: 60 }], ["small", { size: 0.04, bg: true }]])
    await same(`the text "${value}"${o.bg ? " on its background" : ""}${o.shadow ? " with a shadow" : ""}`, text(value, o), { screen: ground, most: 26 });
  const chat = S("chat", { font: "segoeb", color: "#ffffff", size: 0.06, bg: true, shadow: false, x: 0.1, y: 0.2, w: 0.5, h: 0.6 }), pad = 0.4 * 0.06 * H;
  // ffmpeg before 8.0.2 and 8.1.1 ends each line of a file with an empty box, so only the first letters are compared.
  fs.writeFileSync(at("chat.txt"), "viewer1: Hello!\nviewer2: Nice play\nviewer3: GG");
  // The browser draws the edges of letters with Windows' own drawing there: 63 measured. A line at another place is far more.
  const LETTERS = process.platform === "win32" ? 75 : 45;
  for (const bg of [true, false]) await same(`the chat's lines${bg ? "" : " without a background"}`, [S("screen", {}), { ...chat, bg }], { screen: ground, most: LETTERS, within: [0.1 * W, 0.2 * H, pad + 40, 0.6 * H] });
}

/** Presses at one place of the canvas, moves to another and lets go. */
async function drag(from, to, keys = []) {
  await page.mouse.move(...from); await page.mouse.down();
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2); await page.mouse.move(...to);
  for (const k of keys) await page.keyboard.up(k);
  await page.mouse.up();
  await page.waitForTimeout(80);
}
const source = (id) => page.evaluate((id) => S.settings.plugins.recording.scenes[0].sources.find((x) => x.id === id), id);
const press = (act) => page.evaluate((act) => { const b = document.createElement("button"), p = PLUG.defs.get("recording"); p.def.onAct(act, b, p.ctx); }, act);

async function handles() {
  for (const [id, more] of [["pic", {}], ["web", { type: "web", url: "http://127.0.0.1:1/", pw: 1000, ph: 500, css: "" }]]) {
    await setScene([S("screen", {}), image(at("bars.png"), 1000, 500, { x: 0.25, y: 0.25, w: 0.5, h: 0.5, flip: true, vflip: true, ...more, id })]);
    await drag([640, 360], [640, 360]);
    await drag([640, 540], [640, 450], ["Alt"]);
    await drag([960, 315], [800, 315], ["Alt"]);
    const x = await source(id);
    check(`crop: Alt and the lower and right handles of a mirrored ${id} cut what lies there`, x.crop.map((v) => v.toFixed(2)).join() === "0.25,0.25,0.00,0.00", x.crop.join());
  }
  await press("reset");
  const x = await source("web");
  check("crop: Reset turns both mirrors off", !x.flip && !x.vflip && !x.crop.some(Boolean), JSON.stringify([x.flip, x.vflip, x.crop]));
  await press("src-sel");
}

async function placing() {
  const where = async (id) => { const x = await source(id); return [x.x * W, x.y * H, x.w * W, x.h * H].map((v) => +v.toFixed(1)).join(); };
  const two = () => setScene([S("screen", {}), S("color", { id: "frame", color: "#335577", x: 0.5, y: 0.25, w: 0.25, h: 0.5 }), S("color", { id: "box", color: "#aa3344", x: 0.1, y: 0.1, w: 0.2, h: 0.2 })]);
  const saves = () => page.evaluate(() => window.__mockCalls.filter(([c]) => c === "save_settings").length);
  await two();
  await drag([256, 144], [256 + 253, 144 + 105]);
  check("placing: a source catches the edges of another one", await where("box") === "384,180,256,144", await where("box"));
  await two();
  await drag([256, 144], [256, 144]);
  await drag([384, 144], [637, 150]);
  check("placing: so does the edge that sizes it", await where("box") === "128,72,512,144", await where("box"));
  await two();
  await drag([256, 144], [256, 144]);
  await drag([384, 216], [637, 300]);
  check("placing: a corner keeps the shape there", await where("box") === "128,72,512,288", await where("box"));
  await two();
  await drag([256, 144], [256, 144]);
  const before = await saves();
  for (let i = 0; i < 4; i++) await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await page.keyboard.press("Shift+ArrowUp");
  const seen = await page.evaluate(() => document.querySelector(".st-stage .st-src.sel").getBoundingClientRect().left);
  await page.waitForTimeout(900);
  check("placing: the arrow keys move it by a pixel, with Shift by ten, and save once", await where("box") === "132,62,256,144" && Math.round(seen) === 132 && await saves() === before + 1, `${await where("box")}, seen at ${seen}, ${await saves() - before} saves`);
  await page.evaluate(() => { S.settings.plugins.recording.scenes[0].sources[2].locked = true; });
  await page.keyboard.press("ArrowLeft");
  check("placing: a locked one stays", await where("box") === "132,62,256,144", await where("box"));
  await page.evaluate(() => { S.settings.plugins.recording.scenes[0].sources[2].locked = false; const i = document.createElement("input"); i.id = "typing"; document.body.append(i); i.focus(); });
  await page.keyboard.press("ArrowLeft");
  check("placing: in a text field they belong to the text", await where("box") === "132,62,256,144", await where("box"));
  await page.evaluate(() => document.getElementById("typing").remove());
  await press("src-sel");
}

/** A small scene collection of OBS, read by the page. Places in the pixels of its canvas of 1920 x 1080. */
async function imports() {
  const item = (name, o = {}) => ({ name, source_uuid: name, visible: true, pos: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rot: 0, align: 5, bounds_type: 0, bounds: { x: 0, y: 0 }, bounds_align: 0, crop_left: 0, crop_top: 0, crop_right: 0, crop_bottom: 0, blend_type: "normal", show_transition: { duration: 0 }, ...o });
  const colour = (id, w, h) => ({ id: "color_source", name: id, uuid: id, settings: { color: 0xff112233, width: w, height: h } }), camera = (id, settings) => ({ id: "dshow_input", name: id, uuid: id, settings: { video_device_id: `${id}:x`, ...settings } });
  const scene = (name, items, o = {}) => ({ id: "scene", name, uuid: name, settings: { items }, ...o }), box = (type, w, h, align = 0) => ({ bounds_type: type, bounds: { x: w, y: h }, bounds_crop: true, bounds_align: align });
  const read = async (items, extra = [], more = {}) => {
    const config = { name: "x", resolution: { x: 1920, y: 1080 }, scene_order: [{ name: "Main" }], current_transition: "Fade", transition_duration: 300, sources: [scene("Main", items, more), colour("wide", 640, 360), colour("square", 400, 400), ...extra] };
    return page.evaluate(async (config) => {
      window.__mockImport = { kind: "obs", name: "x", config, files: {} };
      await PLUG.defs.get("recording").def.onDrop(["C:/x.json"], { x: 1, y: 1 }, PLUG.defs.get("recording").ctx);
      const end = Date.now() + 5000;
      while (!document.querySelector(".st-imp-dlg") && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
      const told = [...document.querySelectorAll(".st-imp-dlg .st-left")].map((e) => e.textContent).join("; ");
      document.querySelector('.st-imp-dlg [data-pact="rp-close"]').click();
      const s = S.settings.plugins.recording;
      return { told, ms: s.fade_ms, of: Object.fromEntries(s.scenes[0].sources.map((x) => [x.label, { at: [x.x * 1920, x.y * 1080, x.w * 1920, x.h * 1080].map(Math.round).join(), crop: x.crop.map((v) => +v.toFixed(3)).join(), flip: [x.flip, x.vflip, x.rot].map(Number).join() }])) };
    }, config);
  };
  const sized = await read([item("mon", { scale: { x: 0.75, y: 0.75 } }), item("cam", { pos: { x: 1280, y: 720 }, scale: { x: 0.5, y: 0.5 } }), item("last", { crop_left: 64 }), item("old", { scale: { x: 0.25, y: 0.25 } })],
    [{ id: "monitor_capture", name: "mon", uuid: "mon", settings: { monitor_id: "?" } }, camera("cam", { res_type: 1, resolution: "1280x720", last_resolution: "640x480" }), camera("last", { res_type: 0, last_resolution: "640x480" }), camera("old", {})]);
  check("import: a screen and cameras have the size they have in OBS", sized.of.mon.at === "0,0,1920,1080" && sized.of.cam.at === "1280,720,640,360" && sized.of.last.at === "0,0,576,480" && sized.of.last.crop === "0.1,0,0,0", JSON.stringify(sized.of));
  check("import: a camera whose size is not in the file is named, the others are not", /^oldThe file does not say how large[^;]*$/.test(sized.told), sized.told);
  check("import: Fade is as long as in OBS", sized.ms === 300, String(sized.ms));
  const turned = await read([item("wide", { pos: { x: 1920, y: 720 }, scale: { x: -1, y: 1 } }), item("a", { pos: { x: 100, y: 460 }, scale: { x: 1, y: -1 } }), item("b", { pos: { x: 740, y: 460 }, scale: { x: -1, y: -1 } }), item("c", { pos: { x: 960, y: 540 }, scale: { x: -1, y: 1 }, align: 0 }), item("d", { pos: { x: 500, y: 700 }, scale: { x: -1, y: 1 }, rot: 90 }), item("e", { pos: { x: 100, y: 100 }, scale: { x: -1, y: 1 }, bounds_type: 2, bounds: { x: 640, y: 640 } })], ["a", "b", "c", "d", "e"].map((id) => colour(id, 640, 360)));
  const places = Object.entries(turned.of).map(([k, v]) => `${k} ${v.at} ${v.flip}`).join("; ");
  check("import: mirrored sources stand where they stand in OBS", places === "wide 1280,720,640,360 1,0,0; a 100,100,640,360 0,1,0; b 100,100,640,360 1,1,0; c 640,360,640,360 1,0,0; d 0,200,640,360 1,0,90; e 100,240,640,360 1,0,0", places);
  const at100 = (o) => ({ pos: { x: 100, y: 100 }, ...o }), square = { last_resolution: "400x400" };
  const cut = await read([item("a", at100(box(3, 400, 200))), item("b", at100(box(3, 400, 200, 4))), item("c", at100({ scale: { x: 1, y: -1 }, ...box(4, 400, 200, 4) })), item("d", at100({ scale: { x: -1, y: 1 }, crop_left: 40, ...box(5, 200, 180, 2) })), item("e", at100({ ...box(3, 400, 200), bounds_crop: false }))],
    [camera("a", square), camera("b", square), camera("c", square), camera("d", { last_resolution: "640x360" }), camera("e", square)]);
  const parts = Object.entries(cut.of).map(([k, v]) => `${k} ${v.at} ${v.crop}`).join("; ");
  check("import: Crop to Bounding Box leaves nothing over the box", parts === "a 100,100,400,200 0,0.25,0,0.25; b 100,100,400,200 0,0,0,0.5; c 100,100,400,200 0,0.5,0,0; d 100,100,200,180 0.063,0,0.313,0; e 100,0,400,400 0,0,0,0", parts);
  const lost = await read([item("wide", { blend_type: "additive" }), item("square", { show_transition: { id: "fade_transition", duration: 300 } }), item("group", { scale: { x: -1, y: 1 } })], [{ id: "group", name: "group", uuid: "group", settings: { cx: 640, cy: 360, items: [item("wide")] } }], { filters: [{ name: "Warm", id: "color_filter_v2", enabled: true }] });
  check("import: what is left out is told", ["wide: blending mode", "square: show and hide", "group: mirroring", "Main: The filter \"Warm\""].every((w) => { const [who, what] = w.split(": "); return lost.told.split("; ").some((l) => l.startsWith(who) && l.includes(what)); }), lost.told);
  await page.evaluate(() => PLUG.defs.get("recording").ctx.render());
}

async function fade() {
  const marks = async (set) => (await setScene([S("screen", {})], { transition: "fade", fade_ms: 500, ...set })).feed.join(" ").match(/\{fade:[^}]*\}|fade=/g) || [];
  check("fade: the stream's picture only names the scene and the pictures of a fade", (await marks()).join() === "{fade:15:one}", (await marks()).join());
  const other = await marks({ scenes: [{ id: "a}b", name: "Two", sources: [S("screen", {})] }], scene_live: "a}b", fps: 60 });
  check("fade: another scene has another name, and 500 ms have more pictures at 60 fps", other.join() === "{fade:30:a_b}", other.join());
  await setScene([S("screen", {})], { transition: "fade", fade_ms: 500, fps: 60, rec: { video: "own", fps: 120, height: 0, encoder: "x264" } });
  await page.evaluate(() => { window.__mockCalls.length = 0; goPage("p:recording:record"); });
  await page.waitForSelector('.st-obs-ctl [data-pact="rec-start"]');
  await page.evaluate(() => document.querySelector('.st-obs-ctl [data-pact="rec-start"]').click());
  await page.waitForFunction(() => window.__mockCalls.some(([c]) => c === "plugin_live_start"));
  const rec = await page.evaluate(() => { const f = window.__mockCalls.find(([c]) => c === "plugin_live_start")[1].spec.feed.join(" "); return f.match(/\{fade:[^}]*\}/g); });
  check("fade: a recording at 120 fps counts its own pictures", rec.join() === "{fade:60:one}", rec.join());
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch(), errors = [];
  page = await (await browser.newContext({ viewport: { width: W, height: H + 300 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0" })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  const stream = path.join(root, "plugins/official/stream"), read = (f) => fs.readFileSync(path.join(stream, f), "utf8"), manifest = JSON.parse(read("plugin.json"));
  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(`${base}/ui/index.html`);
  await page.waitForFunction(() => typeof PLUG === "object" && PLUG.ready);
  await page.evaluate((s) => { localStorage.setItem("glint.mockPlugins", JSON.stringify({ stream: s })); localStorage.setItem("glint.seenVersion", S.version); localStorage.setItem("glint.tourDone", "1"); }, { manifest, js: read(manifest.ui), css: manifest.css ? read(manifest.css) : "", enabled: true, official: true });
  await page.reload();
  await page.waitForFunction(() => typeof PLUG === "object" && PLUG.ready && PLUG.defs.size === 2 && S.settings);
  await page.addStyleTag({ content: `#polls-card { display: none !important; }
    .st-stage { position: fixed !important; left: 0; top: 0; width: ${W}px !important; height: ${H}px !important; max-width: none !important; max-height: none !important; margin: 0 !important; border: 0 !important; border-radius: 0 !important; z-index: 99999; }
    ${FONT ? `@font-face { font-family: "Segoe UI"; src: url(/__font.ttf); }` : ""}` });
  await page.evaluate(async () => {
    window.__mockStillGate = new Promise(() => {});
    await document.fonts.load("700 40px 'Segoe UI'").catch(() => {});
    Object.assign(S.settings.plugins.recording, { source_picked: true, pause_clips: "keep", camera_access: "deny", mix: { desktop: { on: false }, mic: { on: false } } });
    S.settings.plugins.stream = { ...S.settings.plugins.stream, key: "test", service: "twitch", dests: null };
    goPage("p:stream:stream");
  });
  await page.waitForSelector(".st-stage");
  picture("grid.png", grid);
  for (const part of [colours, crops, filters, texts, handles, placing, imports, fade]) if (wanted(part.name) || [crops, filters, texts].includes(part)) await part();
  check("no page errors", !errors.length, errors.slice(0, 3).join(" | "));
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
