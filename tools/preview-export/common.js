const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..", ".."), CRATE = path.join(__dirname, "harness");
const FPS = 30, W = 1280, H = 720;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { maxBuffer: 1 << 29, ...opts });
  if (r.error) throw new Error(`${cmd} did not start: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} failed: ${String(r.stderr || "").trim().split("\n").slice(-15).join("\n")}`);
  return r.stdout;
}
const ffmpeg = (...args) => run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args.map(String)]);

function harness(work) {
  const target = process.env.CARGO_TARGET_DIR || path.join(work, "target"), exe = path.join(target, "debug", process.platform === "win32" ? "export-harness.exe" : "export-harness");
  const r = spawnSync("cargo", ["build", "--quiet", "--locked", "--manifest-path", path.join(CRATE, "Cargo.toml")], { env: { ...process.env, CARGO_TARGET_DIR: target }, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.error) throw new Error(`cargo did not start: ${r.error.message}`);
  if (r.status !== 0) {
    const errors = r.stderr.split("\n\n").filter((x) => /^error/m.test(x)).slice(0, 5).join("\n\n");
    throw new Error(`The export code does not compile on its own any more.\n\n${errors || r.stderr.slice(-3000)}\n\nMost likely editor.rs (or fx.rs, edmedia.rs, textmask.rs, ovcrop.rs, expout.rs, ffrun.rs, edcache.rs) now uses something new of another file.\nAdd a small stand-in for it to tools/preview-export/harness/main.rs. If editor::export or editor::export_args was renamed or moved, change the calls at the end of that file.`);
  }
  const data = path.join(work, "data");
  fs.mkdirSync(path.join(data, "tmp", "overlays"), { recursive: true });
  const call = (what, clip, opts, out) => {
    const file = path.join(work, "opts.json");
    fs.writeFileSync(file, JSON.stringify(opts));
    const text = run(exe, [what, clip, file], { env: { ...process.env, GLINT_DATA_DIR: data }, encoding: "utf8" }).trim();
    if (out) { fs.rmSync(out, { force: true }); fs.renameSync(text, out); }
    return out || text;
  };
  return { export: (clip, opts, out) => call("export", clip, opts, out), args: (clip, edits) => JSON.parse(call("args", clip, edits)) };
}

const once = (file, make) => { if (!fs.existsSync(file)) { const part = file.replace(/(\.\w+)$/, ".part$1"); make(part); fs.renameSync(part, file); } return file; };

// Chromium and ffmpeg decode pure colors up to 12 levels apart, so the bars stop short of them (lutrgb).
const stillClip = (work) => once(path.join(work, "still.mp4"), (f) => ffmpeg(
  "-f", "lavfi", "-i", `testsrc2=size=${W}x${H}:rate=1:d=1`,
  "-f", "lavfi", "-i", `color=black:s=${W}x${H / 3}:r=1:d=1,format=rgb24,geq=r='255*X/(W-1)':g='255*X/(W-1)':b='255*X/(W-1)'`,
  "-f", "lavfi", "-i", `gradients=s=${W}x${H / 3}:n=4:c0=0x402010:c1=0x2060a0:c2=0xd09070:c3=0x207030:x0=0:y0=0:x1=${W}:y1=0:d=1:r=1:speed=0.00001`,
  "-f", "lavfi", "-i", "sine=440:d=19.5",
  "-filter_complex", `[0:v]crop=${W}:${H / 3}:0:${H / 3},format=rgb24,lutrgb=r=24+val*0.82:g=24+val*0.82:b=24+val*0.82[a];[a][1:v][2:v]vstack=inputs=3,format=yuv444p,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv,loop=${FPS * 20 - 1}:1:0,setpts=N/${FPS}/TB,fps=${FPS}[v]`,
  "-map", "[v]", "-map", "3:a", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-g", "30", "-c:a", "aac", f));

const frameNumberClip = (work) => once(path.join(work, "count.mp4"), (f) => ffmpeg(
  "-f", "lavfi", "-i", "color=black:s=192x64:r=60:d=20,format=gray,geq=lum='255*mod(floor(N/pow(2,floor(X/16))),2)',format=yuv420p",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-g", "60", f));

module.exports = { ROOT, FPS, W, H, run, ffmpeg, harness, once, stillClip, frameNumberClip };
