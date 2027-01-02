"use strict";

const EXS_KEY = "glint.exportOut";
const EXS_PRESETS_KEY = "glint.exportPresets";
const EXS_FIELDS = ["height", "fps", "format", "codec", "encoder", "rate", "quality", "kbps", "size_mb", "speed", "audio", "audio_kbps"];
const EXS_DEFAULT = { height: 0, fps: 0, format: "mp4", codec: "h264", encoder: "", rate: "quality", quality: "high", kbps: 20000, size_mb: 10, speed: "balanced", audio: "aac", audio_kbps: 160, dir: "" };
/** Built-in presets. YouTube rates are its recommended SDR upload bitrates; Discord's free upload limit is 10 MB. */
const EXS_BUILTIN = [
  { id: "source", name: "Match source", set: {} },
  { id: "yt1080", name: "YouTube 1080p", set: { height: 1080, fps: 60, rate: "bitrate", kbps: 12000, speed: "slow", audio_kbps: 384 } },
  { id: "yt1440", name: "YouTube 1440p", set: { height: 1440, fps: 60, rate: "bitrate", kbps: 24000, speed: "slow", audio_kbps: 384 } },
  { id: "yt2160", name: "YouTube 4K", set: { height: 2160, fps: 60, rate: "bitrate", kbps: 60000, speed: "slow", audio_kbps: 384 } },
  { id: "discord", name: "Discord (10 MB)", set: { height: 720, fps: 60, rate: "size", size_mb: 9.5, audio_kbps: 128 } },
  { id: "archive", name: "Archive (HEVC)", set: { codec: "hevc", quality: "best", speed: "slow", audio_kbps: 256 } },
];
const EXS_HEIGHTS = [2160, 1440, 1080, 720, 480];
const EXS_RATES = [240, 165, 144, 120, 60, 50, 30, 25, 24];
const EXS_ABR = [96, 128, 160, 192, 256, 320, 384];
const EXS_ENC_NAME = { nvenc: "NVIDIA NVENC", amf: "AMD AMF", qsv: "Intel Quick Sync" };
const EXS_CPU_NAME = { h264: "x264", hevc: "x265", av1: "SVT-AV1" };
const EXS_CODEC_NAME = { h264: "H.264", hevc: "HEVC (H.265)", av1: "AV1" };

const EXS = { el: null, dlg: null, prevAsk: null, encoders: null, asked: false, names: {}, clip: "", ctx: null };

function exsLoad() {
  let o = {};
  try { o = JSON.parse(localStorage.getItem(EXS_KEY) || "{}") || {}; } catch { o = {}; }
  return { ...EXS_DEFAULT, ...o };
}
function exsSave(o) {
  try { localStorage.setItem(EXS_KEY, JSON.stringify(o)); } catch {}
}
function exsUserPresets() {
  try { const l = JSON.parse(localStorage.getItem(EXS_PRESETS_KEY) || "[]"); return Array.isArray(l) ? l.filter((p) => p && p.name && p.set) : []; } catch { return []; }
}
function exsSaveUserPresets(l) {
  try { localStorage.setItem(EXS_PRESETS_KEY, JSON.stringify(l)); } catch {}
}
function exsPresetOf(o) {
  const same = (set) => EXS_FIELDS.every((k) => String({ ...EXS_DEFAULT, ...set }[k]) === String(o[k]));
  const b = EXS_BUILTIN.find((p) => same(p.set));
  if (b) return "b:" + b.id;
  const u = exsUserPresets().find((p) => same(p.set));
  return u ? "u:" + u.name : null;
}

function exsAskEncoders() {
  if (EXS.asked || typeof invoke !== "function") return;
  EXS.asked = true;
  invoke("export_encoders").then((r) => { EXS.encoders = r || null; exsDraw(); }).catch((e) => console.warn("Glint: export_encoders failed", e));
}

function exsContentDefault(o = exsLoad()) {
  return !+o.height && !+o.fps && (o.format || "mp4") === "mp4" && (o.codec || "h264") === "h264" && !o.encoder && (o.rate || "quality") === "quality" && (o.quality || "high") === "high" && (o.speed || "balanced") === "balanced" && (o.audio || "aac") === "aac" && (+o.audio_kbps || 160) === 160;
}

function exsOut(id) {
  const o = exsLoad(), out = {};
  for (const k of EXS_FIELDS) {
    const v = o[k], d = EXS_DEFAULT[k];
    if (String(v) === String(d)) continue;
    out[k] = typeof d === "number" ? +v || 0 : String(v);
  }
  if (o.rate !== "bitrate") delete out.kbps; else out.kbps = +o.kbps || EXS_DEFAULT.kbps;
  if (o.rate !== "size") delete out.size_mb; else out.size_mb = +o.size_mb || EXS_DEFAULT.size_mb;
  if (o.dir) out.dir = o.dir;
  const n = (EXS.names[id] || "").trim();
  if (n) out.name = n;
  return out;
}

function exsUpdate(ctx) {
  const before = JSON.stringify(EXS.ctx), now = JSON.stringify(ctx || null);
  if (before === now) return;
  const same = (a, b) => ["id", "busy", "replace", "srcW", "srcH", "outW", "outH", "fps", "canExport"].every((k) => a?.[k] === b?.[k]);
  if (EXS.dlg && ctx && EXS.ctx?.id !== ctx.id) exsCloseDialog();
  const prev = EXS.ctx;
  EXS.ctx = ctx || null;
  if (ctx && ctx.id !== EXS.clip) EXS.clip = ctx.id;
  if (same(prev, ctx)) exsSummary(); else exsDraw();
}

function exsMount(host, ctx) {
  if (!host) return;
  EXS.ctx = ctx || null;
  if (EXS.dlg && ctx && EXS.clip && ctx.id !== EXS.clip) exsCloseDialog();
  if (ctx && ctx.id !== EXS.clip) EXS.clip = ctx.id;
  if (!EXS.el) {
    EXS.el = document.createElement("div");
    EXS.el.className = "exs e-exp-opt";
    EXS.el.addEventListener("change", exsOnChange);
    EXS.el.addEventListener("click", exsOnClick);
    EXS.el.addEventListener("input", exsOnInput);
  }
  exsAskEncoders();
  host.replaceWith(EXS.el);
  exsDraw();
}

function exsUnmount() {
  EXS.el?.remove();
}


function exsResult(o, ctx) {
  const sw = ctx?.outW || ctx?.srcW || 0, sh = ctx?.outH || ctx?.srcH || 0;
  let w = sw, h = sh;
  const t0 = +o.height;
  if (t0 && sw && sh) {
    const short = Math.min(sw, sh), k = t0 / short;
    if (sw >= sh) { h = t0; w = Math.round((sw * k) / 2) * 2; } else { w = t0; h = Math.round((sh * k) / 2) * 2; }
  }
  const srcFps = ctx?.fps || 0;
  const fps = +o.fps && srcFps ? Math.min(+o.fps, srcFps) : +o.fps || srcFps;
  return { w, h, fps, dur: ctx?.dur || 0 };
}

function exsEncoder(o) {
  const codec = o.codec || "h264";
  const avail = EXS.encoders?.[codec];
  const set = (typeof S !== "undefined" && S.settings?.encoder) || "auto";
  let want = o.encoder || set;
  if (want === "x264") want = "cpu";
  let id = want;
  if (avail && avail.length) {
    if (want === "auto" || !avail.includes(want)) id = avail.find((e) => e !== "cpu") || "cpu";
  } else if (want === "auto") id = "";
  return { id, name: id === "cpu" ? `${EXS_CPU_NAME[codec]} (CPU)` : EXS_ENC_NAME[id] || t("Auto") };
}

function exsEstimate(o, r, ctx) {
  const tracks = o.audio === "none" ? 0 : Math.max(1, ctx?.tracks || 1);
  const abr = (+o.audio_kbps || 160) * tracks;
  if (!r.dur) return 0;
  if (o.rate === "size") return (+o.size_mb || 0) * 1e6;
  if (o.rate === "bitrate") return (((+o.kbps || 0) + abr) * 1000 * r.dur) / 8;
  if (ctx?.quickCut && ctx.srcBytes && ctx.srcDur) return (ctx.srcBytes * r.dur) / ctx.srcDur;
  if (!r.w || !r.h || !r.fps) return 0;
  const px = r.w * r.h * r.fps;
  const bpp = 0.1 * Math.pow(px / (1920 * 1080 * 60), -0.25);
  const q = { best: 1.8, high: 1, medium: 0.55, low: 0.32 }[o.quality] || 1;
  const c = { h264: 1, hevc: 0.65, av1: 0.5 }[o.codec] || 1;
  return ((px * bpp * q * c + abr * 1000) * r.dur) / 8;
}

function exsSummaryHtml(o) {
  const ctx = EXS.ctx;
  if (!ctx) return "";
  const r = exsResult(o, ctx), enc = exsEncoder(o);
  const len = (s) => (typeof fmtDurMs === "function" ? fmtDurMs(s) : `${s.toFixed(1)} s`);
  const size = (w, h) => (w && h ? `${w} × ${h}` : "");
  const fps = (f) => (f ? `${f} fps` : "");
  const src = [size(ctx.srcW, ctx.srcH), fps(ctx.fps), ctx.srcDur ? len(ctx.srcDur) : ""].filter(Boolean).join(" · ");
  const quick = ctx.quickCut && exsContentDefault(o);
  const out = [size(r.w, r.h), fps(r.fps), len(r.dur)].filter(Boolean).join(" · ");
  const up = +o.height && ctx.outH && ctx.outW && +o.height > Math.min(ctx.outW, ctx.outH);
  const video = quick ? t("Copied (quick cut, no re-encode)") : [EXS_CODEC_NAME[o.codec] || "H.264", (o.format || "mp4").toUpperCase(), enc.name].join(" · ");
  const est = exsEstimate(o, r, ctx);
  const audio = o.audio === "none" ? t("None") : quick ? t("Copied") : `${o.audio === "opus" ? "Opus" : "AAC"} · ${+o.audio_kbps || 160} kbps`;
  const rows = [
    [t("Source"), src],
    [t("Output"), out + (up ? ` (${t("upscaled")})` : "")],
    [t("Video"), video],
    [t("Audio"), audio],
    [t("Estimated size"), est ? `~${typeof fmtSize === "function" ? fmtSize(est) : Math.round(est / 1e6) + " MB"}` : "–"],
  ];
  return rows.map(([k, v]) => `<div class="exs-k">${esc(k)}</div><div class="exs-v" title="${esc(v)}">${esc(v)}</div>`).join("");
}

/** What the export gives, in one line: a file size that was asked for is a limit, any other is a guess. */
function exsGives(o = exsLoad(), ctx = EXS.ctx) {
  if (!ctx) return "";
  const r = exsResult(o, ctx), est = exsEstimate(o, r, ctx);
  return [r.w && r.h ? `${r.w} × ${r.h}` : "", r.fps ? `${r.fps} fps` : "", est ? (o.rate === "size" ? t("up to {size}", { size: fmtSize(est) }) : `~${fmtSize(est)}`) : ""].filter(Boolean).join(" · ");
}
const exsHas = (ctx = EXS.ctx) => (ctx ? [ctx.srcW && ctx.srcH ? `${ctx.srcW} × ${ctx.srcH}` : "", ctx.fps ? `${ctx.fps} fps` : "", ctx.srcBytes ? fmtSize(ctx.srcBytes) : ""].filter(Boolean).join(" · ") : "");
/** Whether these settings give a worse picture than the clip has. A crop or a turn is an edit and does not count. */
function exsWorse(o = exsLoad(), ctx = EXS.ctx) {
  if (!ctx || exsContentDefault(o)) return false;
  const r = exsResult(o, ctx), sw = ctx.outW || ctx.srcW || 0, sh = ctx.outH || ctx.srcH || 0;
  if (r.w * r.h < sw * sh * 0.98 || (ctx.fps && r.fps < ctx.fps - 0.5)) return true;
  if (o.rate === "quality") return o.quality === "medium" || o.quality === "low";
  const has = ctx.srcBytes && ctx.srcDur ? (ctx.srcBytes * 8) / ctx.srcDur : 0, gets = o.rate === "size" ? (r.dur ? ((+o.size_mb || 0) * 8e6) / r.dur : 0) : (+o.kbps || 0) * 1000;
  return !!has && !!gets && gets / ({ hevc: 0.65, av1: 0.5 }[o.codec] || 1) < has * 0.6;
}
/** What Blur's own file takes from the settings: the size of the picture, nothing else. */
const exsForBlur = (o = exsLoad()) => ({ ...EXS_DEFAULT, height: o.height });
function exsButtons() {
  const gives = exsGives(), worse = exsWorse();
  for (const el of document.querySelectorAll("[data-exs-gives]")) { el.textContent = gives; el.hidden = !gives; }
  for (const el of document.querySelectorAll("[data-exs-worse]")) { el.textContent = worse ? t("Lower quality than the original ({has}).", { has: exsHas() }) : ""; el.hidden = !worse; }
}
/** "keep", "replace" or null. */
function exsAskWorse(o) {
  return new Promise((resolve) => {
    const el = $("#confirm"), row = (k, v) => `<div class="exs-k">${esc(k)}</div><div class="exs-v">${esc(v)}</div>`;
    el.innerHTML = `<div class="confirm-box ed-unsaved exs-ask" role="alertdialog" aria-modal="true"><h3>${esc(t("Replace with a lower quality?"))}</h3><div class="exs-sum">${row(t("Original"), exsHas())}${row(t("Export"), exsGives(o))}</div><p>${esc(t("The original goes to the Recycle Bin."))}</p>
      <div class="confirm-row"><button class="btn danger ed-leave" data-c="replace">${esc(t("Replace anyway"))}</button><button class="btn" data-c="">${esc(t("Cancel"))}</button><button class="btn primary" data-c="keep">${esc(t("Keep the original"))}</button></div></div>`;
    el.hidden = false;
    const done = (v) => { el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null; resolve(v || null); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done("keep"); else if (e.code === "Escape") done(null); };
    el.onclick = (e) => { const b = e.target.closest("[data-c]"); if (b) done(b.dataset.c); else if (e.target === el) done(null); };
  });
}

function exsSummary() {
  exsButtons();
  const html = exsSummaryHtml(exsLoad());
  for (const box of [EXS.el?.querySelector(".exs-sum"), EXS.dlg?.querySelector(".exs-sum")]) if (box) box.innerHTML = html;
  const head = EXS.el?.querySelector(".exs-det-v");
  if (head) head.textContent = exsHeadline(exsLoad());
}

function exsKit(busy) {
  const opt = (v, label, cur, dis) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}${dis ? " disabled" : ""}>${esc(label)}</option>`;
  const sel = (key, list, cur, title, extra = "") => `<select class="field exs-sel" data-exs="${key}" aria-label="${esc(title)}" ${busy ? "disabled" : ""} ${extra}>${list.map((x) => opt(x[0], x[1], cur, x[2])).join("")}</select>`;
  const row = (label, ctl, hint) => `<label class="exs-row"${hint ? ` title="${esc(hint)}"` : ""}><span class="exs-l">${esc(label)}</span>${ctl}</label>`;
  return { opt, sel, row };
}

function exsPresetRow(o, busy, full) {
  const { sel } = exsKit(busy);
  const pre = exsPresetOf(o), users = exsUserPresets();
  const presetList = [...EXS_BUILTIN.map((p) => ["b:" + p.id, t(p.name)]), ...users.map((p) => ["u:" + p.name, p.name]), ...(pre ? [] : [["", t("Custom")]])];
  const btns = `${pre && pre.startsWith("u:") ? `<button type="button" class="btn sm" data-exs-act="del-preset" ${busy ? "disabled" : ""}>${esc(t("Delete"))}</button>` : ""}
    <button type="button" class="btn sm" data-exs-act="save-preset" ${busy ? "disabled" : ""}>${esc(t("Save preset"))}</button>`;
  if (!full) return `<div class="exs-row exs-pre-side">${sel("preset", presetList, pre || "", t("Preset"))}<button type="button" class="btn exs-open" data-exs-act="open" ${busy ? "disabled" : ""}>${ICON_EXS_GEAR}<span>${esc(t("Export settings…"))}</span></button></div>`;
  return `<div class="exs-row exs-pre exs-pre-full"><span class="exs-l">${esc(t("Preset"))}</span>${sel("preset", presetList, pre || "", t("Preset"))}${btns}</div>`;
}

function exsFieldsHtml(o, ctx, busy) {
  const { sel, row } = exsKit(busy);
  const sw = ctx.outW || ctx.srcW, sh = ctx.outH || ctx.srcH, short = sw && sh ? Math.min(sw, sh) : 0;
  const resList = [[0, short ? `${t("Source")} (${sw} × ${sh})` : t("Source")], ...EXS_HEIGHTS.filter((h) => h !== short).map((h) => [h, h === 2160 ? "2160p (4K)" : `${h}p`])];
  const srcFps = ctx.fps || 0;
  const fpsList = [[0, srcFps ? `${t("Source")} (${srcFps} fps)` : t("Source")], ...EXS_RATES.filter((f) => !srcFps || f < srcFps).map((f) => [f, `${f} fps`])];
  if (+o.fps && !fpsList.some((x) => +x[0] === +o.fps)) fpsList.push([o.fps, `${o.fps} fps`]);
  const codec = o.codec || "h264";
  const fmtList = [["mp4", "MP4"], ["mkv", "MKV"], ["mov", "MOV", codec === "av1" || o.audio === "opus"]];
  const codecList = [["h264", "H.264"], ["hevc", "HEVC (H.265)"], ["av1", "AV1", o.format === "mov"]];
  const avail = EXS.encoders?.[codec];
  const setEnc = (typeof S !== "undefined" && S.settings?.encoder) || "auto";
  const encList = [["", setEnc === "auto" ? t("Auto") : `${t("Auto")} (${t("Settings")}: ${EXS_ENC_NAME[setEnc] || EXS_CPU_NAME.h264})`]];
  for (const e of ["nvenc", "amf", "qsv"]) if (!avail || avail.includes(e) || o.encoder === e) encList.push([e, EXS_ENC_NAME[e] + (avail && !avail.includes(e) ? ` (${t("not available")})` : "")]);
  encList.push(["cpu", `${EXS_CPU_NAME[codec]} (CPU)`]);
  const rateList = [["quality", t("Constant quality")], ["bitrate", t("Bitrate")], ["size", t("File size")]];
  const qList = [["best", t("Best")], ["high", t("High")], ["medium", t("Medium")], ["low", t("Low")]];
  const rateCtl = o.rate === "bitrate"
    ? row(t("Bitrate"), `<span class="exs-num"><input class="field" type="number" min="0.5" max="400" step="0.5" data-exs="mbps" value="${(+o.kbps || 20000) / 1000}" ${busy ? "disabled" : ""}> Mbps</span>`, t("Average video bitrate"))
    : o.rate === "size"
      ? row(t("File size"), `<span class="exs-num"><input class="field" type="number" min="1" max="100000" step="0.5" data-exs="size_mb" value="${+o.size_mb || 10}" ${busy ? "disabled" : ""}> MB</span>`, t("If the separate audio tracks do not fit, only the Mix is kept."))
      : row(t("Quality"), sel("quality", qList, o.quality || "high", t("Quality")), t("High is visually lossless for most clips. Best makes much bigger files."));
  const speedList = [["fast", t("Fast")], ["balanced", t("Balanced")], ["slow", t("Slow")]];

  const audioList = [["aac", "AAC"], ["opus", "Opus", o.format === "mov"], ["none", t("None")]];
  const abrList = EXS_ABR.map((k) => [k, `${k} kbps`]);

  const name = EXS.names[EXS.clip] || "";
  const rep = !!ctx.replace;
  const dirText = o.dir || t("Same folder as the clip");

  return `<div class="exs-col">
    <div class="exs-h">${esc(t("Video"))}</div>
    ${row(t("Resolution"), sel("height", resList, +o.height || 0, t("Resolution")))}
    ${row(t("Frame rate"), sel("fps", fpsList, +o.fps || 0, t("Frame rate")), "")}
    ${row(t("Format"), sel("format", fmtList, o.format || "mp4", t("Format")), t("MP4 plays everywhere. MKV keeps a file readable if the export stops part way."))}
    ${row(t("Codec"), sel("codec", codecList, codec, t("Codec")), t("HEVC and AV1 make smaller files, but older devices and some sites cannot play them."))}
    ${row(t("Encoder"), sel("encoder", encList, o.encoder || "", t("Encoder")), "")}
    ${row(t("Rate control"), sel("rate", rateList, o.rate || "quality", t("Rate control")))}
    ${rateCtl}
    ${row(t("Encoding speed"), sel("speed", speedList, o.speed || "balanced", t("Encoding speed")), t("Slower looks slightly better at the same size"))}
    </div><div class="exs-col">
    <div class="exs-h">${esc(t("Audio"))}</div>
    ${row(t("Codec"), sel("audio", audioList, o.audio || "aac", t("Audio codec")))}
    ${o.audio === "none" ? "" : row(t("Bitrate"), sel("audio_kbps", abrList, +o.audio_kbps || 160, t("Audio bitrate")), t("Per audio track"))}
    <div class="exs-h">${esc(t("File"))}</div>
    ${row(t("File name"), `<input class="field exs-name" type="text" maxlength="120" spellcheck="false" data-exs-name value="${esc(name)}" placeholder="${esc(rep ? t("The original's name") : t("Automatic"))}" ${busy || rep ? "disabled" : ""}>`)}
    <div class="exs-row exs-dir"><span class="exs-l">${esc(t("Save to"))}</span><span class="exs-path small" title="${esc(dirText)}">${esc(rep ? t("The original's place") : dirText)}</span>
      <button type="button" class="btn sm" data-exs-act="pick-dir" ${busy || rep ? "disabled" : ""}>${esc(t("Browse…"))}</button>
      ${o.dir && !rep ? `<button type="button" class="btn sm" data-exs-act="clear-dir" ${busy ? "disabled" : ""} title="${esc(t("Same folder as the clip"))}">${esc(t("Reset"))}</button>` : ""}</div>
    </div>`;
}

function exsDraw() {
  const o = exsLoad(), ctx = EXS.ctx || {}, busy = !!ctx.busy;
  if (EXS.el) {
    EXS.el.innerHTML = `<details class="exs-det"${exsSumOpen() ? " open" : ""}><summary class="exs-det-h" title="${esc(t("Details"))}">${ICON_EXS_FOLD}<span class="exs-det-v">${esc(exsHeadline(o))}</span></summary><div class="exs-sum">${exsSummaryHtml(o)}</div></details>
      ${exsPresetRow(o, busy, false)}`;
    EXS.el.querySelector(".exs-det")?.addEventListener("toggle", (e) => { try { localStorage.setItem(EXS_SUM_KEY, e.target.open ? "1" : "0"); } catch {} });
  }
  if (EXS.dlg) exsDrawDialog(o, ctx, busy);
  exsButtons();
}

const EXS_SUM_KEY = "glint.exportSumOpen";
const exsSumOpen = () => { try { return localStorage.getItem(EXS_SUM_KEY) === "1"; } catch { return false; } };
const ICON_EXS_FOLD = '<svg class="exs-det-i" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
function exsHeadline(o) {
  const ctx = EXS.ctx;
  if (!ctx) return "";
  const r = exsResult(o, ctx), est = exsEstimate(o, r, ctx);
  const len = r.dur ? (typeof fmtDurMs === "function" ? fmtDurMs(r.dur) : `${r.dur.toFixed(1)} s`) : "";
  return [r.w && r.h ? `${Math.min(r.w, r.h)}p` : "", r.fps ? `${r.fps} fps` : "", len, est ? `~${typeof fmtSize === "function" ? fmtSize(est) : Math.round(est / 1e6) + " MB"}` : ""].filter(Boolean).join(" · ");
}
const ICON_EXS_GEAR = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>';

function exsDrawDialog(o, ctx, busy) {
  const box = EXS.dlg.querySelector(".exs-box");
  const keepScroll = box.querySelector(".exs-body")?.scrollTop || 0;
  box.innerHTML = `<div class="exs-top"><div class="exs-title">${esc(t("Export settings"))}</div>
      <button type="button" class="e-ibtn exs-x" data-exs-act="close" aria-label="${esc(t("Close"))}" title="${esc(t("Close"))}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <div class="exs-body">
      <div class="exs-sum">${exsSummaryHtml(o)}</div>
      ${exsPresetRow(o, busy, true)}
      <div class="exs-cols">${exsFieldsHtml(o, ctx, busy)}</div>
    </div>
    <div class="exs-foot"><span class="exs-worse" data-exs-worse hidden></span><button type="button" class="btn" data-exs-act="close">${esc(t("Done"))}</button>
      <button type="button" class="btn primary" data-exs-act="export" ${busy || !ctx.canExport ? "disabled" : ""}>${esc(ctx.replace ? t("Export and replace") : t("Export"))}</button></div>`;
  const body = box.querySelector(".exs-body");
  if (body) body.scrollTop = keepScroll;
}

function exsOpenDialog(byKey = false) {
  if (EXS.dlg) return;
  EXS.byKey = byKey;
  const d = document.createElement("div");
  d.className = "exs-dlg";
  d.setAttribute("role", "dialog");
  d.setAttribute("aria-modal", "true");
  d.innerHTML = '<div class="exs-box" tabindex="-1"></div>';
  d.addEventListener("change", exsOnChange);
  d.addEventListener("click", (e) => { if (e.target === d) return exsCloseDialog(); exsOnClick(e); });
  d.addEventListener("input", exsOnInput);
  (document.fullscreenElement || document.body).appendChild(d);
  EXS.dlg = d;
  EXS.prevAsk = typeof askKey !== "undefined" ? askKey : null;
  exsTakeKeys();
  EXS.watch = setInterval(() => { if (!EXS.el?.isConnected) exsCloseDialog(); }, 500);
  exsDraw();
  // Not a field: the first key would change it.
  d.querySelector(".exs-box")?.focus();
}
function exsTakeKeys() {
  askKey = (e) => {
    if (e.code === "Escape") { if (!edEscFieldExs(e.target)) exsCloseDialog(); return; }
    return "pass";
  };
}
function edEscFieldExs(el) {
  if (el && el.matches?.("input[type=text],input[type=number]") && EXS.dlg?.contains(el)) { el.blur(); return true; }
  return false;
}
function exsCloseDialog() {
  if (!EXS.dlg) return;
  EXS.dlg.remove();
  EXS.dlg = null;
  clearInterval(EXS.watch);
  askKey = EXS.prevAsk || null;
  EXS.prevAsk = null;
  // After a click the next key is the editor's. On the button, Enter opened this window again.
  if (EXS.byKey) EXS.el?.querySelector(".exs-open")?.focus();
  else document.activeElement?.blur?.();
}
function exsOnInput(e) {
  if (!e.target.matches("[data-exs-name]")) return;
  EXS.names[EXS.clip] = e.target.value;
  exsSummary();
}

function exsSet(patch) {
  const o = { ...exsLoad(), ...patch };
  if (o.format === "mov" && (o.codec === "av1" || o.audio === "opus")) o.format = "mp4";
  exsSave(o);
  exsDraw();
  exsChanged();
}
function exsChanged() {
  try { S.player?.ed?.renderExport?.(); } catch {}
}

function exsOnChange(e) {
  const k = e.target.dataset.exs;
  if (!k) return;
  const v = e.target.value;
  e.target.blur?.();
  if (k === "preset") {
    if (!v) return;
    const set = v.startsWith("b:") ? EXS_BUILTIN.find((p) => "b:" + p.id === v)?.set : exsUserPresets().find((p) => p.name === v.slice(2))?.set;
    if (!set) return;
    const keep = exsLoad();
    return exsSet({ ...EXS_DEFAULT, ...set, dir: keep.dir });
  }
  if (k === "mbps") return exsSet({ kbps: Math.round(Math.max(0.5, Math.min(400, +v || 20)) * 1000) });
  if (k === "size_mb") return exsSet({ size_mb: Math.max(1, +v || 10) });
  const num = ["height", "fps", "audio_kbps"].includes(k);
  exsSet({ [k]: num ? +v || 0 : v });
}

async function exsOnClick(e) {
  const b = e.target.closest("[data-exs-act]");
  if (!b) return;
  const act = b.dataset.exsAct;
  try {
    if (act === "open") return exsOpenDialog(e.detail === 0);
    if (act === "close") return exsCloseDialog();
    if (act === "export") { exsCloseDialog(); if (typeof edExport === "function") await edExport(false); return; }
    if (act === "pick-dir") {
      const dir = await invoke("pick_folder");
      if (dir) exsSet({ dir });
    } else if (act === "clear-dir") exsSet({ dir: "" });
    else if (act === "save-preset") {
      const cur = exsPresetOf(exsLoad());
      const name = await askText(t("Name this export preset"), cur && cur.startsWith("u:") ? cur.slice(2) : "", t("Save preset"));
      if (EXS.dlg) exsTakeKeys();
      if (!name) return;
      const low = name.toLowerCase();
      if (EXS_BUILTIN.some((p) => p.name.toLowerCase() === low || t(p.name).toLowerCase() === low)) return flash(t("A built-in preset already has that name"), true);
      const o = exsLoad(), set = Object.fromEntries(EXS_FIELDS.map((k) => [k, o[k]]));
      const list = exsUserPresets().filter((p) => p.name.toLowerCase() !== low);
      list.push({ name, set });
      exsSaveUserPresets(list);
      exsDraw();
      flash(t('Saved preset "{name}"', { name }));
    } else if (act === "del-preset") {
      const pre = exsPresetOf(exsLoad());
      if (!pre || !pre.startsWith("u:")) return;
      const name = pre.slice(2);
      const yes = await ask(t('Delete the export preset "{name}"?', { name }), t("Delete"));
      if (EXS.dlg) exsTakeKeys();
      if (!yes) return;
      exsSaveUserPresets(exsUserPresets().filter((p) => p.name !== name));
      exsDraw();
    }
  } catch (err) {
    console.error("Glint: export settings", err);
    if (typeof fail === "function") fail(err);
  }
}
