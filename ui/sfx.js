"use strict";

let sfxCtx = null;
let sfxBusyUntil = 0;
let sfxIdleTimer = 0;
let sfxMaster = null;
const sfxCfg = { enabled: false, hover: false, volume: 0.5, preset: "soft" };
// Linux: WebKitGTK plays Web Audio through GStreamer straight into PipeWire / PulseAudio at full
// stream level, and the same gains came out far louder than in WebView2 on Windows. This trim
// (about -10 dB) brings them back in line; the Volume slider still works on top of it.
const SFX_PLATFORM_TRIM = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? 0.32 : 1;
function sfxGain() { return sfxCfg.volume * SFX_PLATFORM_TRIM; }
let sfxPointerAt = 0;

function sfxConfigure({ enabled, hover, volume, preset } = {}) {
  sfxCfg.enabled = !!enabled;
  sfxCfg.preset = typeof preset === "string" && preset ? preset : "soft";
  sfxCfg.hover = !!hover;
  sfxCfg.volume = Math.min(1, Math.max(0, Number(volume) || 0));
  if (sfxMaster) sfxMaster.gain.value = sfxGain();
}

function sfxFromSettings(s) {
  if (!s) return;
  sfxConfigure({ enabled: s.ui_sounds === true, hover: s.ui_sounds_hover === true, volume: (s.ui_sounds_volume ?? 50) / 100, preset: s.ui_sounds_preset });
}

function sfxAudio() {
  if (!sfxCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    sfxCtx = new AC();
    sfxMaster = sfxCtx.createGain();
    sfxMaster.gain.value = sfxGain();
    const lp = sfxCtx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 5200;
    sfxMaster.connect(lp).connect(sfxCtx.destination);
  }
  if (sfxCtx.state === "suspended") sfxCtx.resume().catch(() => {});
  return sfxCtx;
}

function sfxNoteSound(c, end) {
  sfxBusyUntil = Math.max(sfxBusyUntil, end + 0.05);
  clearTimeout(sfxIdleTimer);
  sfxIdleTimer = setTimeout(sfxSuspendIdle, Math.max(0, sfxBusyUntil - c.currentTime) * 1000 + 3000);
}
function sfxSuspendIdle() {
  sfxIdleTimer = 0;
  if (!sfxCtx || sfxCtx.state !== "running") return;
  const left = sfxBusyUntil - sfxCtx.currentTime;
  if (left > 0) { sfxIdleTimer = setTimeout(sfxSuspendIdle, left * 1000 + 3000); return; }
  sfxCtx.suspend().catch(() => {});
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.hidden) sfxSuspendIdle(); });

function sfxTone({ f0, f1 = f0, dur = 0.08, gain = 0.15, type = "sine", delay = 0, attack = 0.004 }) {
  const c = sfxAudio();
  if (!c) return;
  const at = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, at);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(g).connect(sfxMaster);
  osc.start(at);
  osc.stop(at + dur + 0.02);
  sfxNoteSound(c, at + dur + 0.02);
}

function sfxNoise({ dur = 0.03, gain = 0.04, freq = 2400, q = 0.9, delay = 0 }) {
  const c = sfxAudio();
  if (!c) return;
  const at = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = q;
  const g = c.createGain();
  g.gain.value = gain;
  src.connect(bp).connect(g).connect(sfxMaster);
  src.start(at);
  sfxNoteSound(c, at + dur);
}

function sfxBell(f, delay = 0, gain = 0.11) {
  sfxTone({ f0: f, dur: 0.42, gain, delay, attack: 0.006 });
  sfxTone({ f0: f * 2, dur: 0.22, gain: gain * 0.28, delay, attack: 0.006 });
}

const SFX_SOUNDS = {
  click() { sfxTone({ f0: 740, f1: 400, dur: 0.075, gain: 0.17 }); sfxNoise({ dur: 0.018, gain: 0.035, freq: 2600 }); },
  tap() { sfxTone({ f0: 560, f1: 380, dur: 0.07, gain: 0.13, type: "triangle" }); },
  hover() { sfxTone({ f0: 1280, f1: 1120, dur: 0.028, gain: 0.022 }); },
  on() { sfxTone({ f0: 500, f1: 620, dur: 0.07, gain: 0.13 }); sfxTone({ f0: 760, f1: 940, dur: 0.1, gain: 0.11, delay: 0.06 }); },
  off() { sfxTone({ f0: 760, f1: 620, dur: 0.07, gain: 0.12 }); sfxTone({ f0: 500, f1: 390, dur: 0.1, gain: 0.1, delay: 0.06 }); },
  open() { sfxTone({ f0: 330, f1: 600, dur: 0.16, gain: 0.085 }); sfxNoise({ dur: 0.09, gain: 0.018, freq: 1500, q: 0.5 }); },
  close() { sfxTone({ f0: 540, f1: 300, dur: 0.14, gain: 0.075 }); },
  star() { sfxBell(1174.66, 0, 0.09); sfxBell(1567.98, 0.07, 0.08); },
  launch() { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => sfxBell(f, i * 0.08, 0.1)); },
  success() { sfxBell(880, 0, 0.09); sfxBell(1318.51, 0.1, 0.08); },
  error() { sfxTone({ f0: 230, f1: 170, dur: 0.16, gain: 0.16, type: "triangle" }); sfxTone({ f0: 190, f1: 140, dur: 0.2, gain: 0.14, type: "triangle", delay: 0.13 }); },
};

function sfxAir({ dur = 0.2, gain = 0.1, f0 = 1200, f1 = f0, q = 1.2, type = "bandpass", attack = 0.05, delay = 0 }) {
  const c = sfxAudio();
  if (!c) return;
  const at = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  let y = 0;
  for (let i = 0; i < len; i++) { y += 0.5 * ((Math.random() * 2 - 1) - y); d[i] = y * 1.6; }
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, at);
  f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), at + dur);
  const g = c.createGain();
  const peak = Math.min(attack, dur * 0.8);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(gain, at + peak);
  g.gain.setTargetAtTime(0.0001, at + peak, Math.max(0.01, (dur - peak) / 4));
  src.connect(f).connect(g).connect(sfxMaster);
  src.start(at);
  src.stop(at + dur);
  sfxNoteSound(c, at + dur);
}

function sfxThock(f = 240, delay = 0, gain = 0.2) {
  sfxTone({ f0: f, f1: f * 0.55, dur: 0.07, gain, delay, attack: 0.002 });
  sfxTone({ f0: f * 2.3, f1: f * 1.6, dur: 0.035, gain: gain * 0.25, delay, attack: 0.002, type: "triangle" });
  sfxAir({ dur: 0.03, gain: gain * 0.55, f0: 900, f1: 500, q: 0.7, type: "lowpass", attack: 0.002, delay });
}

function sfxMallet(f, delay = 0, gain = 0.15, dur = 0.16) {
  sfxTone({ f0: f, f1: f * 0.985, dur, gain, delay, attack: 0.003 });
  sfxTone({ f0: f * 3.93, dur: dur * 0.22, gain: gain * 0.22, delay, attack: 0.002 });
}

function sfxPing(f, delay = 0, gain = 0.07, dur = 0.12) {
  sfxTone({ f0: f, dur, gain, delay, attack: 0.002 });
  sfxTone({ f0: f * 2.76, dur: dur * 0.35, gain: gain * 0.22, delay, attack: 0.002 });
}

function sfxChime(f, delay = 0, gain = 0.06) {
  sfxTone({ f0: f, dur: 0.6, gain, delay, attack: 0.008 });
  sfxTone({ f0: f * 2.01, dur: 0.25, gain: gain * 0.2, delay, attack: 0.008 });
}

const SFX_PRESETS = {
  soft: SFX_SOUNDS,
  creamy: {
    click() { sfxThock(250, 0, 0.21); },
    tap() { sfxThock(290, 0, 0.15); },
    hover() { sfxTone({ f0: 460, f1: 380, dur: 0.026, gain: 0.028 }); },
    on() { sfxThock(240, 0, 0.17); sfxThock(320, 0.075, 0.14); },
    off() { sfxThock(320, 0, 0.15); sfxThock(230, 0.075, 0.15); },
    open() { sfxThock(260, 0, 0.13); sfxTone({ f0: 300, f1: 470, dur: 0.15, gain: 0.07, delay: 0.02 }); },
    close() { sfxTone({ f0: 430, f1: 270, dur: 0.12, gain: 0.07 }); sfxThock(230, 0.07, 0.12); },
    star() { sfxBell(659.25, 0, 0.1); sfxBell(880, 0.08, 0.085); },
    launch() { [392, 493.88, 587.33, 783.99].forEach((f, i) => sfxBell(f, i * 0.085, 0.1)); },
    success() { sfxBell(523.25, 0, 0.1); sfxBell(783.99, 0.1, 0.09); },
    error() { sfxThock(170, 0, 0.22); sfxThock(140, 0.13, 0.2); },
  },
  breeze: {
    click() { sfxAir({ dur: 0.09, gain: 0.3, f0: 1700, f1: 1100, q: 1.1, attack: 0.012 }); },
    tap() { sfxAir({ dur: 0.07, gain: 0.24, f0: 1400, f1: 1000, q: 1.1, attack: 0.01 }); },
    hover() { sfxAir({ dur: 0.05, gain: 0.03, f0: 2200, f1: 1900, q: 1.4, attack: 0.012 }); },
    on() { sfxAir({ dur: 0.2, gain: 0.26, f0: 700, f1: 2100, q: 1.6, attack: 0.08 }); },
    off() { sfxAir({ dur: 0.2, gain: 0.26, f0: 2100, f1: 700, q: 1.6, attack: 0.06 }); },
    open() { sfxAir({ dur: 0.3, gain: 0.24, f0: 550, f1: 1700, q: 1.3, attack: 0.11 }); },
    close() { sfxAir({ dur: 0.26, gain: 0.24, f0: 1700, f1: 550, q: 1.3, attack: 0.07 }); },
    star() { sfxAir({ dur: 0.25, gain: 0.12, f0: 1200, f1: 2400, q: 1.2, attack: 0.08 }); sfxChime(1318.51, 0.05, 0.06); sfxChime(1760, 0.13, 0.05); },
    launch() { sfxAir({ dur: 0.45, gain: 0.14, f0: 600, f1: 2200, q: 1.2, attack: 0.15 }); [1046.5, 1174.66, 1318.51, 1567.98].forEach((f, i) => sfxChime(f, 0.06 + i * 0.09, 0.055)); },
    success() { sfxAir({ dur: 0.3, gain: 0.12, f0: 900, f1: 2000, q: 1.2, attack: 0.1 }); sfxChime(1046.5, 0.05, 0.065); sfxChime(1567.98, 0.15, 0.055); },
    error() { sfxAir({ dur: 0.34, gain: 0.22, f0: 900, f1: 320, q: 1.0, type: "lowpass", attack: 0.05 }); sfxTone({ f0: 220, f1: 175, dur: 0.28, gain: 0.08, type: "triangle", delay: 0.03 }); },
  },
  glass: {
    click() { sfxPing(1760, 0, 0.144, 0.07); },
    tap() { sfxPing(1479.98, 0, 0.12, 0.06); },
    hover() { sfxTone({ f0: 2349.32, dur: 0.022, gain: 0.022 }); },
    on() { sfxPing(1318.51, 0, 0.12, 0.08); sfxPing(1760, 0.06, 0.112, 0.11); },
    off() { sfxPing(1760, 0, 0.112, 0.08); sfxPing(1318.51, 0.06, 0.112, 0.11); },
    open() { sfxPing(987.77, 0, 0.104, 0.1); sfxPing(1479.98, 0.05, 0.096, 0.16); },
    close() { sfxPing(1479.98, 0, 0.096, 0.1); sfxPing(987.77, 0.05, 0.096, 0.14); },
    star() { sfxPing(1975.53, 0, 0.112, 0.32); sfxPing(2637.02, 0.07, 0.088, 0.3); },
    launch() { [1318.51, 1567.98, 1975.53, 2637.02].forEach((f, i) => sfxPing(f, i * 0.07, 0.1, 0.3)); },
    success() { sfxPing(1567.98, 0, 0.12, 0.3); sfxPing(2349.32, 0.09, 0.096, 0.32); },
    error() { sfxPing(415.3, 0, 0.12, 0.14); sfxPing(349.23, 0.12, 0.12, 0.18); },
  },
  wood: {
    click() { sfxMallet(659.25, 0, 0.16, 0.09); },
    tap() { sfxMallet(587.33, 0, 0.13, 0.08); },
    hover() { sfxTone({ f0: 1046.5, dur: 0.025, gain: 0.02 }); },
    on() { sfxMallet(523.25, 0, 0.13, 0.1); sfxMallet(783.99, 0.07, 0.12, 0.13); },
    off() { sfxMallet(783.99, 0, 0.12, 0.1); sfxMallet(523.25, 0.07, 0.12, 0.13); },
    open() { sfxMallet(440, 0, 0.1, 0.12); sfxMallet(659.25, 0.06, 0.09, 0.16); },
    close() { sfxMallet(659.25, 0, 0.09, 0.12); sfxMallet(440, 0.06, 0.09, 0.15); },
    star() { sfxMallet(1046.5, 0, 0.1, 0.3); sfxMallet(1318.51, 0.08, 0.09, 0.32); },
    launch() { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => sfxMallet(f, i * 0.08, 0.11, 0.3)); },
    success() { sfxMallet(783.99, 0, 0.11, 0.3); sfxMallet(1174.66, 0.1, 0.1, 0.34); },
    error() { sfxMallet(220, 0, 0.13, 0.18); sfxMallet(185, 0.13, 0.12, 0.22); },
  },
};
const SFX_NAMES = Object.keys(SFX_SOUNDS);
const SFX_PRESET_NAMES = Object.keys(SFX_PRESETS);

function sfxPlay(name, force = false) {
  if (typeof pageWaits !== "undefined" && pageWaits) return;
  if (!force && (!sfxCfg.enabled || (name === "hover" && !sfxCfg.hover))) return;
  if (force && sfxMaster) sfxMaster.gain.value = sfxGain();
  const set = SFX_PRESETS[sfxCfg.preset] || SFX_SOUNDS;
  try { (set[name] || SFX_SOUNDS[name])?.(); } catch { }
}

function sfxEventPlay(name) {
  if (performance.now() - sfxPointerAt < 600) return;
  sfxPlay(name);
}

const SFX_CLICKABLE = 'button, [role="option"], [role="tab"], [role="button"], a[href], summary, [data-sfx], #view .card';
const SFX_HOVER = "[data-hover], .topbar .btn";
function sfxHoverKey(el) {
  const d = el.dataset || {};
  for (const k of ["clip", "pj", "page", "folder", "tab", "act"]) if (d[k] !== undefined) return `${k}:${d[k]}`;
  return el.id ? `#${el.id}` : "";
}
const sfxIsToggle = (el) => !!el.matches?.('input[type="checkbox"], input[type="radio"]');

function sfxGlintKind(el, e) {
  if (el.closest("[data-win]")) return null;
  if (el.matches("[data-page], [data-tab], [data-folder], [data-size]")) return "tap";
  if (el.matches("#view .card")) {
    if (e.target.closest(".ctitle") && !e.ctrlKey && !e.shiftKey) return null;
    const sel = typeof S !== "undefined" && S.sel && S.sel.size;
    return sel || e.ctrlKey || e.shiftKey || e.target.closest(".check") ? "tap" : "open";
  }
  if (el.matches('[data-v="close"]')) return "close";
  if (el.matches('[data-v="fav"]')) {
    const c = typeof S !== "undefined" && S.clips.find((x) => x.id === S.open);
    return c && c.favorite ? "off" : "star";
  }
  return undefined;
}

function sfxKindFor(target, e) {
  if (!target?.closest) return null;
  if (sfxIsToggle(target) || target.closest("label")?.querySelector('input[type="checkbox"], input[type="radio"]')) return null;
  if (target.closest("canvas")) return null;
  const el = target.closest(SFX_CLICKABLE);
  if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return null;
  const marked = el.closest("[data-sfx]")?.dataset.sfx;
  if (marked) return marked === "none" ? null : marked;
  const own = sfxGlintKind(el, e);
  return own === undefined ? "click" : own;
}

function sfxInstall() {
  let lastHover = null;
  let lastHoverKey = "";
  let lastHoverAt = 0;
  const pressed = (kind) => { sfxPointerAt = performance.now(); sfxPlay(kind); };
  const down = (e) => {
    try {
      if (e.button !== 0 || !sfxCfg.enabled) return;
      const kind = sfxKindFor(e.target, e);
      if (kind) pressed(kind);
    } catch {}
  };
  const click = (e) => {
    try {
      if (e.detail !== 0 || !sfxCfg.enabled) return;
      const kind = sfxKindFor(e.target, e);
      if (kind) pressed(kind);
    } catch {}
  };
  const change = (e) => {
    try {
      const el = e.target;
      if (el.dataset?.set === "ui_sounds") { sfxPointerAt = performance.now(); return sfxPlay(el.checked ? "on" : "off", true); }
      if (!sfxCfg.enabled || el.closest?.("[data-sfx=none]")) return;
      if (sfxIsToggle(el)) pressed(el.checked ? "on" : "off");
      else if (el.tagName === "SELECT") pressed("tap");
    } catch {}
  };
  const over = (e) => {
    try {
      if (!sfxCfg.enabled || !sfxCfg.hover) return;
      const el = e.target.closest?.(SFX_HOVER);
      if (!el || el === lastHover) return;
      const key = sfxHoverKey(el);
      const same = key !== "" && key === lastHoverKey;
      lastHover = el;
      lastHoverKey = key;
      if (same) return;
      const now = performance.now();
      if (now - lastHoverAt < 45) return;
      lastHoverAt = now;
      sfxPlay("hover");
    } catch {}
  };
  const out = (e) => {
    if (!lastHover) return;
    const to = e.relatedTarget?.closest?.(SFX_HOVER);
    if (lastHover.contains(e.relatedTarget) || (to && lastHoverKey !== "" && sfxHoverKey(to) === lastHoverKey)) return;
    if (!e.relatedTarget && !lastHover.isConnected) return;
    lastHover = null;
    lastHoverKey = "";
  };
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("click", click, true);
  document.addEventListener("change", change, true);
  document.addEventListener("pointerover", over, true);
  document.addEventListener("pointerout", out, true);
}

function sfxWatch() {
  const shown = (el) => !el.hidden;
  const onHidden = new MutationObserver((records) => {
    for (const r of records) {
      const was = r.oldValue === null;
      const now = shown(r.target);
      if (was !== now) sfxEventPlay(now ? "open" : "close");
    }
  });
  const watchHidden = (el) => { if (el && !el.sfxWatched) { el.sfxWatched = true; onHidden.observe(el, { attributes: true, attributeFilter: ["hidden"], attributeOldValue: true }); } };
  for (const id of ["modal", "menu", "confirm"]) watchHidden(document.getElementById(id));
  const DLG = ".bug-dlg, .wn-dlg";
  new MutationObserver((records) => {
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches(DLG)) sfxEventPlay("open");
        else if (n.matches(".jobs-pop")) { watchHidden(n); if (!n.hidden) sfxEventPlay("open"); }
      }
      for (const n of r.removedNodes) if (n.nodeType === 1 && n.matches(DLG)) sfxEventPlay("close");
    }
  }).observe(document.body, { childList: true });
  const logo = document.getElementById("ver");
  if (logo) {
    const check = () => {
      const ver = logo.classList.contains("upd-new") && typeof updInfo !== "undefined" && updInfo.available ? String(updInfo.latest || "") : "";
      if (!ver || pageWaits) return;
      let heard = "";
      try { heard = localStorage.getItem("glint.sfxUpdate") || ""; } catch {}
      if (heard === ver) return;
      try { localStorage.setItem("glint.sfxUpdate", ver); } catch {}
      sfxPlay("star");
    };
    new MutationObserver(check).observe(logo, { attributes: true, attributeFilter: ["class"] });
    pageWanted.then(check);
  }
  window.__TAURI__?.event?.listen("export-progress", ({ payload: p } = {}) => {
    if (p?.ended === "done") sfxPlay("success");
  })?.catch?.(() => {});
}

try {
  sfxInstall();
  sfxWatch();
  if (typeof S !== "undefined") sfxFromSettings(S.settings);
} catch (e) { console.error("Glint: interface sounds could not start", e); }
