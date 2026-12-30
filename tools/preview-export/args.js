const fs = require("fs"), path = require("path");
const { ffmpeg, once, stillClip } = require("./common");
const { EDITS: TIMES, OUT, model } = require("./times");

const EDITS = path.join(__dirname, "edits.json"), REFERENCE = path.join(__dirname, "args.txt");
const cut = (m) => { emSplitAt(m, 6); emSplitAt(m, 9); emRemovePiece(m, 1, false); };
const song = (m, at, set) => Object.assign(emAddFile(m, { path: "{clip}", title: "song", duration: 19 }, at), set);
const SOUND = {
  "sound: a part at half volume, a song that fades": (m) => { cut(m); emSetGain(m, m.audio[0].id, 0, 0.5); song(m, 2, { trimStart: 1, length: 8, fin: 1, fout: 2 }); },
  "sound: louder than 100 % at 2x speed": (m) => { m.speed = 2; m.audio[0].volume = 2; },
  "sound: a song that ends after the video": (m) => { song(m, 15, {}); },
};
const OUTPUT = {
  "output: 8 MB, 720p at 30 fps": { out: { ...OUT, rate: "size", size_mb: 8, height: 720, fps: 30 } },
  "output: HEVC at 12 Mbit/s without sound": { out: { ...OUT, codec: "hevc", rate: "bitrate", kbps: 12000, audio: "none" } },
  "output: for Blur": { mezzanine: true },
  "output: at most 24 fps and 20 Mbit/s": { fps_cap: 24, max_kbps: 20000 },
};

function saveEdits(sent) {
  const tracks = [{ index: 0, title: "Mix" }], all = { ...sent };
  for (const [name, make] of Object.entries(TIMES)) if (!/burst|up$|down|dip|0\.25x/.test(name)) all[name] = emToOpts(model(make, tracks));
  for (const [name, make] of Object.entries(SOUND)) all[name] = emToOpts(model(make, tracks));
  for (const [name, set] of Object.entries(OUTPUT)) all[name] = { ...emToOpts(model(cut, tracks)), ...set };
  const text = (o) => JSON.stringify(o).replace(/"[^"]*\/overlay-\d+\.png"/g, '"{png}"').replace(/"[^"]*\/still\.mp4"/g, '"{clip}"');
  fs.writeFileSync(EDITS, `{\n${Object.entries(all).map(([name, o]) => `${JSON.stringify(name)}: ${text(o)}`).join(",\n")}\n}\n`);
  return `${Object.keys(all).length} edits written to ${EDITS}. Now run: args --write`;
}

function lines(args, files) {
  const ids = new Map(), glow = new Map(), nth = (map, k) => map.get(k) || map.set(k, map.size + 1).get(k);
  let text = "";
  args.forEach((a, i) => {
    if (args[i - 1] === "-filter_complex") a = `\n  ${a.split(";").join(";\n  ")}`;
    else if (args[i - 1] === "-threads") a = "<cores>";
    const option = /^-[a-z]/i.test(a) && !["-ss", "-t", "-i", "-reinit_filter", "-threads", "-loop", "-framerate", "-f", "-pattern_type", "-stream_loop", "-ignore_loop"].includes(a);
    text += `${option || (args[i - 2] === "-i" && !option) ? "\n" : " "}${a}`;
  });
  for (const [token, file] of Object.entries(files)) text = text.split(file).join(token).split(file.replaceAll("\\", "/")).join(token);
  text = text.replace(/<tmp>\\[^ \n]*/g, (p) => p.replaceAll("\\", "/"));
  return text.replace(/\d+-\d+(?=-cut\.png|\.pgm)/g, (x) => `<id${nth(ids, x)}>`).replace(/\bgw([abhso])(\d+)\b/g, (_, k, n) => `gw${k}${nth(glow, n)}`).trim();
}

function made(tool, work) {
  const png = once(path.join(work, "box.png"), (f) => ffmpeg("-f", "lavfi", "-i", "color=black@0:s=1280x720,format=rgba,drawbox=x=200:y=100:w=300:h=80:color=white:t=fill:replace=1", "-frames:v", "1", f));
  const files = { "{png}": png, "{clip}": stillClip(work) };
  const text = Object.entries(files).reduce((t, [token, file]) => t.split(token).join(file.replaceAll("\\", "/")), fs.readFileSync(EDITS, "utf8"));
  const all = tool.args(files["{clip}"].replaceAll("\\", "/"), JSON.parse(text));
  return new Map(Object.entries(all).map(([name, args]) => [name, lines(args, files)]));
}

function write(tool, work) {
  const all = made(tool, work);
  fs.writeFileSync(REFERENCE, [...all].map(([name, text]) => `## ${name}\n${text}\n`).join("\n"));
  return `The arguments of ${all.size} edits written to ${REFERENCE}`;
}

function firstDifference(was, now) {
  const a = was.split("\n"), b = now.split("\n"), i = a.findIndex((x, k) => x !== b[k]), k = i < 0 ? a.length : i;
  const x = a[k] ?? "(nothing)", y = b[k] ?? "(nothing)";
  let c = 0;
  while (c < x.length && x[c] === y[c]) c++;
  const near = (s) => `${c > 40 ? "..." : ""}${s.slice(Math.max(0, c - 40), c + 80)}${s.length > c + 80 ? "..." : ""}`;
  return `line ${k + 1}\n          was ${near(x)}\n          now ${near(y)}`;
}

function check(tool, work, wanted) {
  const now = made(tool, work), was = new Map(fs.readFileSync(REFERENCE, "utf8").split(/^## /m).slice(1).map((x) => { const i = x.indexOf("\n"); return [x.slice(0, i), x.slice(i + 1).trim()]; }));
  return [...new Set([...now.keys(), ...was.keys()])].filter(wanted).map((name) => {
    if (!was.has(name) || !now.has(name)) return { name, state: "FAIL", what: `only in ${now.has(name) ? "edits.json" : "args.txt"}: run args --write` };
    const same = was.get(name) === now.get(name);
    return { name, state: same ? "ok" : "FAIL", what: same ? `${was.get(name).split("\n").length} lines` : firstDifference(was.get(name), now.get(name)) };
  });
}

module.exports = { saveEdits, write, check };
