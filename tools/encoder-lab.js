"use strict";
/* What the graphics cards' encoders make of the arguments Glint gives them, against today's and OBS's: quality at the same
   bitrate, speed and load, and what they do with pictures of another card. Needs nothing but ffmpeg; no window, no sound.
   node tools/encoder-lab.js --ff <folder with ffmpeg> [--work <folder>] [--secs 3] [--only film,nvenc,amf,x264,rec,colour,cards] */
const fs = require("fs"), path = require("path"), os = require("os");
const { spawn, spawnSync } = require("child_process");

const W = 1920, H = 1080, FPS = 60, KBPS = 6000;
const HEAD = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error"];
const GOP = ["-g", String(FPS * 2)];

/** Glint's own arguments, out of recording.js. */
function glintArgs() {
  const file = [path.join(__dirname, "../plugins/builtin/recording/recording.js"), path.join(__dirname, "../../src/plugins/builtin/recording/recording.js")].find((f) => fs.existsSync(f));
  const js = fs.readFileSync(file, "utf8"), from = (a, b) => js.slice(js.indexOf(a), js.indexOf(b, js.indexOf(a)));
  return new Function(`${from("const NV_EVEN", "function recEncArgs")} ${from("function streamEncArgs", "function firstPictureOnTime")} return streamEncArgs;`)();
}

async function lab({ ff, work, secs = 3, only = null, note = console.log, check = () => {} }) {
  const exe = (n) => path.join(ff, process.platform === "win32" ? `${n}.exe` : n), want = (n) => !only || only.includes(n);
  const run = (args, opts = {}) => {
    const t = process.hrtime.bigint(), r = spawnSync(exe("ffmpeg"), args, { cwd: work, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true, timeout: 180e3, ...opts });
    const err = String(r.stderr || (r.error && r.error.message) || ""), bench = /utime=([\d.]+)s stime=([\d.]+)s/.exec(err);
    return { ok: r.status === 0, err, out: r.stdout, secs: Number(process.hrtime.bigint() - t) / 1e9, cpu: bench ? +bench[1] + +bench[2] : 0, said: err.split(/\r?\n/).filter((l) => l && !/^bench:/.test(l)).slice(0, 2).join(" | ").slice(0, 260) };
  };
  const sources = secs * 4;
  /* A film of four parts, kept without loss: dark fog, a fast pan over fine detail, a zoom full of colour, and a pan with
     grain, moving pieces and small letters. */
  const film = () => {
    const pan = (speed) => `crop=${W}:${H}:x='abs(mod(n*${speed}\\,${2 * W})-${W})':y='${H / 2}+${H / 2}*sin(n/47)'`;
    const tex = run([...HEAD, "-f", "lavfi", "-i", `gradients=s=${2 * W}x${2 * H}:c0=0x203018:c1=0x8a7a50:c2=0x40586c:c3=0x101010:nb_colors=4:seed=7`, "-f", "lavfi", "-i", `nullsrc=s=${W}x${H},format=gray,geq=lum='128+90*(random(1)-0.5)',scale=${2 * W}:${2 * H}:flags=bicubic`, "-f", "lavfi", "-i", `nullsrc=s=240x136,format=gray,geq=lum='128+150*(random(2)-0.5)',scale=${2 * W}:${2 * H}:flags=bicubic`,
      "-filter_complex", "[0]format=gbrp[a];[1]format=gbrp[b];[2]format=gbrp[c];[a][c]blend=all_mode=overlay[d];[d][b]blend=all_mode=overlay,format=rgb24", "-frames:v", "1", "texture.png"]);
    if (!tex.ok) return tex;
    const still = ["-loop", "1", "-framerate", String(FPS), "-t", String(secs), "-i", "texture.png"], made = (src) => ["-f", "lavfi", "-t", String(secs), "-i", `${src}:r=${FPS}`];
    const end = "setsar=1,scale=out_color_matrix=bt709:out_range=tv,format=nv12";
    const parts = [`[0]noise=alls=3:allf=t,${end}[p0]`, `[1]${pan(34)},${end}[p1]`, `[2]eq=saturation=0.9,${end}[p2]`,
      `[3]${pan(14)},noise=alls=3:allf=t,drawbox=x='mod(t*700\\,${W})':y=300:w=160:h=220:color=0xc8502a:t=fill,drawbox=x='${W}-mod(t*430\\,${W})':y=620:w=90:h=90:color=0x30a0e0:t=fill[g];[4]format=yuv420p[h];[g][h]overlay=60:900:shortest=1,${end}[p3]`];
    return run([...HEAD, ...made(`gradients=s=${W}x${H}:c0=0x080b12:c1=0x202a3a:c2=0x101e18:c3=0x2a2433:nb_colors=4:speed=0.012:seed=3`), ...still, ...made(`mandelbrot=s=${W}x${H}:start_scale=0.01:end_scale=0.005:end_pts=${secs * 60}:maxiter=400`), ...still, ...made("testsrc2=s=480x120"),
      "-filter_complex", `${parts.join(";")};[p0][p1][p2][p3]concat=n=4`, "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", "-g", "30", "-color_range", "tv", "-colorspace", "bt709", "film.mkv"]);
  };
  const load = () => {
    const seen = [], p = spawn("nvidia-smi", ["--query-gpu=utilization.encoder,utilization.gpu", "--format=csv,noheader,nounits", "-lms", "500"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    p.on("error", () => {});
    if (p.stdout) p.stdout.on("data", (d) => { for (const l of String(d).split("\n")) { const v = l.split(",").map(Number); if (v.length === 2 && v.every(Number.isFinite)) seen.push(v); } });
    return () => { p.kill(); const use = seen.slice(2); return use.length ? [0, 1].map((k) => use.reduce((a, x) => a + x[k], 0) / use.length) : null; };
  };
  /** The film at its own pace, as a stream is encoded, with the load that makes. */
  const paced = (args) => new Promise((done) => {
    const stop = load(), p = spawn(exe("ffmpeg"), [...HEAD, "-re", "-i", "film.mkv", "-t", String(Math.min(7, sources)), ...args, ...GOP, "-f", "null", "-"], { cwd: work, stdio: "ignore", windowsHide: true });
    p.on("exit", () => done(stop())); p.on("error", () => done(stop()));
  });
  const vmaf = run(["-hide_banner", "-h", "filter=libvmaf"]).out.includes("log_path");
  const mean = (l) => l.reduce((a, x) => a + x, 0) / Math.max(1, l.length), low = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length * 0.05)] || 0;
  const quality = (file) => {
    if (!vmaf) { const r = run(["-hide_banner", "-nostdin", "-i", file, "-i", "film.mkv", "-lavfi", "[0][1]ssim", "-f", "null", "-"]); return { text: (/All:[\d.]+ \([\d.]+\)/.exec(r.err) || ["no SSIM"])[0] }; }
    const r = run([...HEAD, "-i", file, "-i", "film.mkv", "-lavfi", `[0]setpts=N/${FPS}/TB[a];[1]setpts=N/${FPS}/TB[b];[a][b]libvmaf=log_fmt=json:log_path=vmaf.json:n_subsample=2:n_threads=${Math.max(2, os.cpus().length - 2)}:feature='name=psnr|name=float_ssim|name=cambi'`, "-f", "null", "-"]);
    if (!r.ok) return { text: `no VMAF: ${r.said}` };
    const frames = JSON.parse(fs.readFileSync(path.join(work, "vmaf.json"), "utf8")).frames, of = (k, l = frames) => l.map((f) => f.metrics[k]).filter(Number.isFinite);
    const inPart = (i) => frames.filter((f) => Math.floor(f.frameNum / (secs * FPS)) === i), parts = [0, 1, 2, 3].map((i) => mean(of("vmaf", inPart(i))));
    return { vmaf: mean(of("vmaf")), text: `VMAF ${mean(of("vmaf")).toFixed(2)} (worst 5 %: ${low(of("vmaf")).toFixed(1)}; dark ${parts[0].toFixed(1)}, pan ${parts[1].toFixed(1)}, zoom ${parts[2].toFixed(1)}, grain ${parts[3].toFixed(1)}), steps in the dark ${mean(of("cambi", inPart(0))).toFixed(2)}, SSIM ${mean(of("float_ssim")).toFixed(4)}, PSNR ${mean(of("psnr_y")).toFixed(2)}` };
  };
  /** One way to encode: the quality of the film, the speed on pictures out of the memory, and the load at 60 a second. */
  const one = async (group, name, args, { speed = true, paces = true } = {}) => {
    const r = run([...HEAD, "-benchmark", "-loglevel", "info", "-i", "film.mkv", ...args, ...GOP, "-fps_mode", "passthrough", "-f", "mpegts", "out.ts"]);
    if (!r.ok) { note(`LAB ${group} | ${name} | does not work: ${r.err.split(/\r?\n/).filter((l) => /nvenc|amf|x264|rror/i.test(l)).slice(0, 2).join(" | ").slice(0, 260)}`); return null; }
    const size = fs.statSync(path.join(work, "out.ts")).size, q = quality("out.ts"), per = {};
    for (const l of String(spawnSync(exe("ffprobe"), ["-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time,size", "-of", "csv=p=0", "out.ts"], { cwd: work, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true }).stdout).split("\n")) { const [t, n] = l.split(","); if (+n) per[Math.floor(+t)] = (per[Math.floor(+t)] || 0) + +n * 8; }
    const fast = speed ? run([...HEAD, "-stream_loop", "-1", "-f", "rawvideo", "-pix_fmt", "nv12", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "raw.nv12", "-frames:v", "900", ...args, ...GOP, "-f", "null", "-"]) : null;
    const use = paces ? await paced(args) : null;
    note(`LAB ${group} | ${name} | ${((size * 8) / sources / 1000).toFixed(0)} kbps, busiest second ${(Math.max(0, ...Object.values(per)) / 1000).toFixed(0)} | ${q.text}${fast ? ` | ${(900 / fast.secs).toFixed(0)} fps` : ""}${use ? ` | at 60 fps: encoder ${use[0].toFixed(1)} %, card ${use[1].toFixed(1)} %` : ""}${/x26/.test(args[1]) ? ` | processor ${(r.cpu / sources).toFixed(2)} s for each second` : ""}`);
    return { ...q, kbps: (size * 8) / sources / 1000 };
  };

  if (!fs.existsSync(path.join(work, "film.mkv")) || want("film")) {
    const f = film();
    if (!f.ok) return check("the film is made", false, f.said);
    note(`LAB film ${(fs.statSync(path.join(work, "film.mkv")).size / 1e6).toFixed(0)} MB, ${sources} s, made in ${f.secs.toFixed(0)} s; VMAF ${vmaf ? "is there" : "is missing, so SSIM"}`);
    run([...HEAD, "-ss", String(secs * 3), "-i", "film.mkv", "-frames:v", "60", "-pix_fmt", "nv12", "-f", "rawvideo", "raw.nv12"]);
  }
  const rate = ["-b:v", `${KBPS}k`, "-maxrate:v", `${KBPS}k`, "-bufsize:v", `${KBPS}k`], own = glintArgs();
  const works = (codec, more = []) => run([...HEAD, "-f", "lavfi", "-i", "color=black:s=640x360:r=30,format=nv12", "-frames:v", "2", "-c:v", codec, ...more, "-f", "null", "-"]);

  const nv = works("h264_nvenc");
  if (!nv.ok) note(`LAB nvenc does not work here: ${nv.said}`);
  if (nv.ok && want("nvenc")) {
    const NV = (p, ...more) => ["-c:v", "h264_nvenc", "-preset", p, "-tune", "hq", "-rc", "cbr", ...rate, "-forced-idr", "1", ...more], none = ["-bf", "0"], high = ["-profile:v", "high"], aq = ["-spatial-aq", "1", "-aq-strength", "8"], two = ["-multipass", "qres"];
    const old = await one("nvenc", "2.7.7", NV("p4", ...none));
    const now = await one("nvenc", "Glint now", own("nvenc", ":v", rate));
    await one("nvenc", "2.7.7 + High", NV("p4", ...none, ...high));
    await one("nvenc", "2.7.7 + High + AQ", NV("p4", ...none, ...high, ...aq));
    await one("nvenc", "2.7.7 + High + two passes", NV("p4", ...none, ...high, ...two));
    await one("nvenc", "now with p5", NV("p5", ...none, ...high, ...aq, ...two));
    await one("nvenc", "now with p6", NV("p6", ...none, ...high, ...aq, ...two));
    await one("nvenc", "now with p5 + temporal AQ", NV("p5", ...none, ...high, ...aq, ...two, "-temporal-aq", "1"));
    await one("nvenc", "now with p5 + lookahead 8", NV("p5", ...none, ...high, ...aq, ...two, "-rc-lookahead", "8"));
    const obs = await one("nvenc", "OBS", NV("p5", "-bf", "2", ...high, ...aq, "-temporal-aq", "1", ...two, "-rc-lookahead", "8"));
    if (old && now && obs && now.vmaf) check("NVENC: the new arguments are no worse than those of 2.7.7", now.vmaf > old.vmaf - 0.3, `VMAF ${old.vmaf.toFixed(2)} before, ${now.vmaf.toFixed(2)} now, OBS ${obs.vmaf.toFixed(2)}`);
  }
  if (nv.ok && want("rec")) for (const [name, ...more] of [["as now"], ["+ AQ", "-spatial-aq", "1", "-aq-strength", "8"], ["+ AQ + two passes", "-spatial-aq", "1", "-aq-strength", "8", "-multipass", "qres"]]) {
    await one("recording, quality 20", name, ["-c:v", "h264_nvenc", "-preset", "p5", "-tune", "hq", "-profile:v", "high", "-bf", "0", "-rc", "vbr", "-cq", "20", "-b:v", "0", ...more], { paces: false });
  }
  const amd = works("h264_amf");
  if (!amd.ok) note(`LAB amf does not work here with pictures out of the memory: ${amd.said}`);
  if (amd.ok && want("amf")) {
    const AMD = (q, ...more) => ["-c:v", "h264_amf", "-usage", "transcoding", "-quality", q, "-bf", "0", "-rc", "cbr", ...rate, ...more], bits = ["-profile:v", "high", "-vbaq", "1", "-preencode", "1", "-enforce_hrd", "1"], still = { paces: false };
    const old = await one("amf", "2.7.7", AMD("speed"), still);
    const now = await one("amf", "Glint now", own("amf", ":v", rate), still);
    await one("amf", "speed + VBAQ, pre-encode, HRD", AMD("speed", ...bits), still);
    await one("amf", "balanced", AMD("balanced"), still);
    await one("amf", "balanced + VBAQ", AMD("balanced", "-vbaq", "1"), still);
    await one("amf", "balanced + pre-encode", AMD("balanced", "-preencode", "1"), still);
    await one("amf", "OBS (quality)", AMD("quality", ...bits), still);
    if (old && now && now.vmaf) check("AMF: the new arguments are no worse than those of 2.7.7", now.vmaf > old.vmaf - 0.3, `VMAF ${old.vmaf.toFixed(2)} before, ${now.vmaf.toFixed(2)} now`);
  }
  if (want("x264")) {
    const X = (...more) => ["-c:v", "libx264", "-preset", "veryfast", ...rate, "-pix_fmt", "yuv420p", ...more], still = { speed: false, paces: false };
    await one("x264", "2.7.7", X("-tune", "zerolatency"), still);
    await one("x264", "Glint now", own("x264", ":v", rate), still);
    await one("x264", "without zerolatency, no B-frames", X("-bf", "0", "-x264-params", "scenecut=0:rc-lookahead=10"), still);
    await one("x264", "OBS (veryfast)", X("-x264-params", "scenecut=0"), still);
  }

  /** The cards by their place in DXGI's order, with their maker's number. */
  const cards = [];
  for (let i = 0; i < 4 && (want("colour") || want("cards")); i++) {
    const said = run(["-hide_banner", "-nostdin", "-loglevel", "verbose", "-init_hw_device", `d3d11va=c:${i}`, "-f", "lavfi", "-i", "nullsrc=s=16x16", "-frames:v", "1", "-f", "null", "-"]).err, m = /Using device ([0-9a-f]{4}):[0-9a-f]{4} \(([^)]*)\)/i.exec(said);
    if (m) cards.push({ i, maker: parseInt(m[1], 16), name: m[2] });
  }
  if (cards.length) note(`LAB cards ${cards.map((c) => `${c.i}: ${c.name} (${c.maker.toString(16)})`).join(", ")}`);
  const on = (card, ...rest) => ["-init_hw_device", `d3d11va=c:${card.i}`, "-filter_hw_device", "c", ...rest];
  const nvidia = cards.find((c) => c.maker === 0x10de), radeon = cards.find((c) => c.maker === 0x1002 || c.maker === 0x1022);
  if (want("colour")) {
    const COLOURS = ["0x000000", "0x404040", "0x808080", "0xc0c0c0", "0xffffff", "0xc80000", "0x00c800", "0x0000c8"];
    const boxes = `color=black:s=640x80:r=30,format=bgra,${COLOURS.map((c, i) => `drawbox=x=${i * 80}:w=80:h=80:color=${c}:t=fill`).join(",")},setparams=range=pc:colorspace=gbr`;
    for (const [card, enc] of [[nvidia, "h264_nvenc"], [radeon, "h264_amf"]]) for (const [name, more] of card ? [["as the capture gives them", ""], ["named BT.709", ",setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"], ["turned into NV12 on the card", ",scale_d3d11=format=nv12"]] : []) {
      const r = run([...HEAD, ...on(card), "-f", "lavfi", "-i", boxes, "-vf", `hwupload${more}`, "-frames:v", "10", "-c:v", enc, "-b:v", "20M", "-color_primaries", "bt709", "-color_trc", "bt709", "-f", "mpegts", "colour.ts"]);
      if (!r.ok) { note(`LAB colour | ${enc}, pictures on the card, ${name} | does not work: ${r.said}`); continue; }
      const tags = String(spawnSync(exe("ffprobe"), ["-v", "error", "-show_entries", "stream=pix_fmt,color_range,color_space", "-of", "csv=p=0", "colour.ts"], { cwd: work, encoding: "utf8", windowsHide: true }).stdout).trim().split(/\r?\n/)[0];
      const yuv = run([...HEAD, "-i", "colour.ts", "-vf", "select=eq(n\\,5)", "-frames:v", "1", "-pix_fmt", "yuv444p", "-f", "rawvideo", "-"], { encoding: "buffer" }).out;
      note(`LAB colour | ${enc}, pictures on the card, ${name} | ${tags} | ${COLOURS.map((c, i) => `${c.slice(2)}: ${[0, 1, 2].map((p) => yuv[p * 640 * 80 + 40 * 640 + i * 80 + 40]).join("/")}`).join("  ")}`);
    }
    note("LAB colour | BT.709 limited is 000000: 16/128/128  404040: 71/128/128  808080: 126/128/128  c0c0c0: 181/128/128  ffffff: 235/128/128  c80000: 50/108/216  00c800: 139/60/49  0000c8: 28/216/121");
  }
  if (want("cards")) {
    const two = ["-frames:v", "2", "-f", "null", "-"];
    for (const [card, enc] of [[radeon, "h264_nvenc"], [nvidia, "h264_amf"]]) if (card) {
      const r = run([...HEAD, ...on(card), "-f", "lavfi", "-i", "color=black:s=1920x1080:r=60,format=bgra", "-vf", "hwupload", "-c:v", enc, ...two]);
      note(`LAB cards | ${enc} given pictures on ${card.name}: ${r.ok ? "works" : r.said}`);
    }
    const wide = works("h264_nvenc", ["-s", "5120x1440"]);
    note(`LAB cards | H.264 at 5120x1440 on NVENC: ${wide.ok ? "works" : wide.said}`);
    const live = (card, capture, args) => { const r = run([...HEAD, "-benchmark", "-loglevel", "info", ...(card ? on(card) : []), "-filter_complex", `${capture}[v]`, "-map", "[v]", "-t", "6", ...args, "-f", "mpegts", "live.ts"]); return r.ok ? `${/frame=\s*(\d+)[^\r\n]*$/m.exec(r.err.split(/\r/).pop()) ? /frame=\s*(\d+)/.exec(r.err.split(/\r/).pop())[1] : "?"} pictures in 6 s, processor ${((r.cpu / 6) * 100).toFixed(1)} % of a core` : `does not work: ${r.err.split(/\r?\n/).filter((l) => /@ /.test(l) && /rror|ail|not /.test(l)).slice(0, 2).join(" | ").slice(0, 260)}`; };
    const screen = "ddagrab=output_idx=0:framerate=660,fps=60", wgc = "gfxcapture=monitor_idx=0:max_framerate=1000:display_border=0,fps=60", sw = "hwdownload,format=bgra,scale=out_color_matrix=bt709:out_range=tv,format=nv12", N = ["-c:v", "h264_nvenc", "-b:v", "6M"], A = ["-c:v", "h264_amf", "-b:v", "6M"];
    if (nvidia) {
      note(`LAB cards | screen, NVENC from the card: ${live(nvidia, screen, N)}`);
      note(`LAB cards | screen, NVENC through the memory (scale): ${live(nvidia, `${screen},${sw}`, N)}`);
      note(`LAB cards | screen, NVENC through the memory, turned into NV12 on the card first: ${live(nvidia, `${screen},scale_d3d11=format=nv12,hwdownload,format=nv12`, N)}`);
    }
    if (nvidia && radeon) {
      note(`LAB cards | the NVIDIA card's screen by Graphics Capture on the AMD card, AMF from there: ${live(radeon, wgc, A)}`);
      note(`LAB cards | the NVIDIA card's screen, AMF through the memory: ${live(nvidia, `${screen},${sw}`, A)}`);
      note(`LAB cards | the NVIDIA card's screen, frames on the card given to AMF as they are: ${live(nvidia, screen, A)}`);
    }
  }
}
module.exports = { lab };

if (require.main === module) {
  const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : ""; };
  const work = arg("work") ? path.resolve(arg("work")) : fs.mkdtempSync(path.join(os.tmpdir(), "glint-encoders-"));
  fs.mkdirSync(work, { recursive: true });
  let failed = 0;
  lab({ ff: path.resolve(arg("ff") || "."), work, secs: +arg("secs") || 3, only: arg("only") ? arg("only").split(",") : null, check: (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); } })
    .then(() => { if (!arg("work")) fs.rmSync(work, { recursive: true, force: true }); process.exit(failed ? 1 : 0); });
}
