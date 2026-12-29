//   pip install sherpa-onnx sherpa-onnx-bin        (gives sherpa-onnx-offline and sherpa-onnx-vad)
//   node tools/subtitles-e2e.js <models> <clip or wav> [language] [listen] [length]
//
// <models> is a folder with the plugin's downloads unpacked: silero_vad.onnx and the model folders named in
// subtitles.js (ENGINES). language: "auto" (the default), "ko", "tr", ...; listen: "mic" (the default), "game",
// "all"; length: "short", "medium" (the default), "long". Prints the words with their times and the lines.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const [models, clip, lang = "auto", listen = "mic", length = "medium"] = process.argv.slice(2);
if (!models || !clip) { console.error("usage: node tools/subtitles-e2e.js <models> <clip or wav> [language] [listen] [length]"); process.exit(2); }

let def = null;
const Glint = { register: (d) => { def = d; }, ctx: { s: {} }, t: (s, v) => String(s).replace(/\{(\w+)\}/g, (_, k) => v?.[k] ?? ""), esc: (s) => String(s) };
new Function("Glint", "navigator", "document", fs.readFileSync(path.join(__dirname, "..", "plugins", "official", "subtitles", "subtitles.js"), "utf8"))(Glint, { hardwareConcurrency: os.cpus().length * 2 }, {});
const P = def._pure;

const work = fs.mkdtempSync(path.join(os.tmpdir(), "glint-subtitles-"));
const place = (a) => a.replace("{work}", work).replace("{dl:vad}", path.join(models, "silero_vad.onnx")).replace(/\{dl:[a-z-]+\}/g, models).replace(/\\/g, "/");
const runs = [];
const c = {
  work: {
    read: async (name) => fs.readFileSync(path.join(work, name), "utf8"),
    clear: async () => { for (const f of fs.readdirSync(work)) fs.rmSync(path.join(work, f), { force: true }); return true; },
  },
  proc: {
    run: (name, args, opts = {}) => new Promise((resolve) => {
      const program = !opts.tool ? "ffmpeg" : opts.program ? opts.program.replace(/\.exe$/, "") : "sherpa-onnx-offline";
      const started = Date.now(), log = [];
      const child = spawn(program, args.map(place), { stdio: ["ignore", opts.out ? fs.openSync(path.join(work, opts.out), "w") : "ignore", "pipe"] });
      const err = opts.out ? fs.createWriteStream(path.join(work, `${opts.out}.log`)) : null;
      child.stderr.on("data", (d) => { err?.write(d); log.push(...String(d).split(/\r?\n/).filter(Boolean)); });
      const tick = setInterval(() => opts.onTick?.({ log }), 400);
      child.on("error", (e) => { clearInterval(tick); resolve({ code: -1, error: String(e), log }); });
      child.on("close", (code) => { clearInterval(tick); err?.end(); runs.push({ name, program, files: args.filter((a) => a.endsWith(".wav")).length, secs: (Date.now() - started) / 1000 }); resolve({ code, error: code === 0 ? "" : log.slice(-1)[0] || `${program} ended (${code})`, log }); });
    }),
  },
};

(async () => {
  const dur = await new Promise((resolve) => {
    let out = "";
    const p = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", clip]);
    p.stdout.on("data", (d) => { out += d; });
    p.on("close", () => resolve(parseFloat(out) || 0));
  });
  const files = [{ path: path.resolve(clip), lo: 0, hi: dur, tracks: [] }];
  const t0 = Date.now();
  const byPath = await P.hear(c, files, listen, lang, () => {}, () => {});
  const words = byPath[files[0].path] || [];
  console.log(`${dur.toFixed(1)} s of sound, ${words.length} words, in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  for (const r of runs) console.log(`  ${r.name.padEnd(6)} ${r.program.padEnd(20)} ${r.secs.toFixed(2)} s${r.name === "speech" ? `  (${r.files} stretches)` : ""}`);
  console.log("\nwords:\n" + words.map((w) => `${w.glue ? "+" : ""}${w.text}@${w.a.toFixed(2)}-${w.b.toFixed(2)}`).join(" "));
  const foot = [{ at: 0, len: dur, speed: 1, path: files[0].path, from: 0 }];
  const cues = P.captions(P.wordsOnTimeline(foot, byPath, null), P.LENGTHS[length] || P.LENGTHS.medium);
  console.log(`\nlines (${length}):\n` + cues.map((q) => `${q.from.toFixed(2).padStart(7)} - ${q.to.toFixed(2).padStart(7)}  ${q.text}`).join("\n"));
  fs.rmSync(work, { recursive: true, force: true });
})().catch((e) => { console.error("failed:", e); process.exit(1); });
