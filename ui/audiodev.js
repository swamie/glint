"use strict";

const AUD = { list: null, loading: false, failed: false, at: 0 };

async function audLoad() {
  if (AUD.loading) return;
  AUD.loading = true;
  const before = JSON.stringify([AUD.list, AUD.failed]);
  try {
    const list = await invoke("audio_devices");
    AUD.list = { outputs: (list && list.outputs) || [], inputs: (list && list.inputs) || [] };
    AUD.failed = false;
  } catch (e) {
    AUD.failed = true;
    if (!AUD.list) AUD.list = { outputs: [], inputs: [] };
  } finally {
    AUD.loading = false;
    AUD.at = Date.now();
  }
  if (S.page === "settings" && before !== JSON.stringify([AUD.list, AUD.failed])) render();
}
const audFresh = () => { if (Date.now() - AUD.at > 3000) audLoad(); };

function audFind(devs, want) {
  const w = String(want || "").trim();
  if (!w) return -1;
  const exact = devs.findIndex((d) => d.name === want);
  if (exact >= 0) return exact;
  return devs.findIndex((d) => String(d.name).trim().toLowerCase() === w.toLowerCase());
}

function audOptions(devs, want) {
  const def = devs.find((d) => d.default);
  const opts = [["", def ? t("Default ({name})", { name: def.name }) : t("Windows default")]];
  for (const d of devs) opts.push([d.name, d.name]);
  const i = audFind(devs, want);
  const missing = !!AUD.list && !!String(want || "").trim() && i < 0;
  if (i < 0 && String(want || "").trim()) opts.push([want, missing ? t("{name} (not connected)", { name: want }) : want]);
  const value = !String(want || "").trim() ? "" : i >= 0 ? devs[i].name : want;
  return { opts, value, missing, def };
}

function audSelect(path, devs, on, label) {
  const { opts, value } = audOptions(devs, getPath(S.settings, path));
  return `<select class="field aud-dev" data-set="${path}" aria-label="${esc(label)}"${on ? "" : " disabled"}>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
}

function audHint(text, devs, want, none) {
  const { missing, def } = audOptions(devs, want);
  let out = text;
  if (AUD.failed) out += `<br><b>${t("The devices could not be listed.")}</b>`;
  else if (AUD.list && !AUD.loading && !devs.length) out += `<br><b>${none}</b>`;
  else if (AUD.list && missing) {
    out += `<br><b class="aud-warn">${def
      ? t("{name} is not connected, so {other} is recorded instead.", { name: esc(want), other: esc(def.name) })
      : t("{name} is not connected, so the Windows default is recorded instead.", { name: esc(want) })}</b>`;
  }
  return out;
}

const AUD_DB_MIN = -40, AUD_DB_MAX = 12;
const AUD_FLOOR = -60;
const audStrips = () => [
  ["desktop", "desktop_audio", "desktop_gain_db", t("Desktop audio")],
  ["mic", "mic", "mic_gain_db", t("Microphone")],
  ["game", "game_audio", "game_gain_db", t("Game audio")],
  ...(typeof IS_LINUX !== "undefined" && IS_LINUX ? [] : [["discord", "discord_audio", "discord_gain_db", "Discord"]]),
];
const audLinux = () => typeof IS_LINUX !== "undefined" && IS_LINUX;
/** Separate tracks are on and there is a Desktop to take apart (split.rs). */
const audSplit = (s = S.settings) => !audLinux() && !!s.split_audio && !!(s.capture_mode === "game" ? s.game_desktop_audio : s.desktop_audio);
const audApps = () => (Array.isArray(S.settings?.app_sources) ? S.settings.app_sources : []);
const AUD_APP_MAX = 8;
const audDbText = (db) => `${db > 0 ? "+" : ""}${(Math.round(db * 10) / 10).toFixed(1)} dB`;
const audFill = (db) => Math.min(1, Math.max(0, (db - AUD_FLOOR) / -AUD_FLOOR));
const audFallTo = (shown, level, fall) => Math.max(level, shown - fall, -120);
const AUD_METER = { shown: {}, hold: {}, busy: false, timer: 0, box: new WeakMap() };

function audMixerHtml() {
  audMeterArm();
  const s = S.settings, st = S.status || {};
  const gameMode = s.capture_mode === "game";
  const marks = [0, -10, -20, -30, -40, -50, -60];
  const strip = ([id, onKey, gainKey, name]) => {
    const split = audSplit() && (id === "game" || id === "discord"), forced = split || (gameMode && id === "game");
    if (gameMode && id === "desktop") onKey = "game_desktop_audio";
    const on = forced ? true : !!s[onKey];
    const db = Math.min(AUD_DB_MAX, Math.max(AUD_DB_MIN, +s[gainKey] || 0));
    const muteTip = split ? t("On its own track while Separate tracks is on")
      : forced ? t("Always recorded in GAME mode")
      : gameMode && id === "desktop" ? (on ? t("Recorded with the game. Click to record only the game's sound") : t("Not recorded in GAME mode. Click to record everything you hear as well"))
        : on ? t("Recorded. Click to turn it off") : t("Not recorded. Click to turn it on");
    const nameTip = id === "discord" ? audAppTip("discord", name, on) : name;
    return `<div class="aud-strip${on ? "" : " off"}" data-aud-strip="${id}"${id === "discord" ? ' data-aud-level="discord"' : ""}>
        <div class="aud-name" title="${esc(nameTip)}">${esc(name)}</div>
        <div class="aud-db">${audDbText(db)}</div>
        <div class="aud-body">
          <input type="range" class="aud-fader" data-native min="${AUD_DB_MIN}" max="${AUD_DB_MAX}" step="0.5" value="${db}" data-aud-gain="${gainKey}" aria-label="${esc(t("{name} volume", { name }))}" title="${esc(t("Double-click for 0 dB"))}">
          <div class="aud-meter" aria-hidden="true"><div class="aud-bar"><i></i><u></u></div><div class="aud-bar"><i></i><u></u></div></div>
          <div class="aud-scale" aria-hidden="true">${marks.map((m) => `<span style="top:${(1 - audFill(m)) * 100}%">${m}</span>`).join("")}</div>
        </div>
        <button type="button" class="aud-mute" data-aud-mute="${onKey}" aria-pressed="${on}"${forced ? " disabled" : ""} title="${esc(muteTip)}" aria-label="${esc(muteTip)}">${on ? PICON.vol : PICON.mute}</button>
      </div>`;
  };
  const note = st.recording ? t("The faders set the volume in new clips.")
    : t("The meters move while the replay buffer is on");
  const appStrip = (a) => {
    const on = !!a.on, db = Math.min(AUD_DB_MAX, Math.max(AUD_DB_MIN, +a.gain_db || 0)), name = a.name || a.exe;
    const muteTip = on ? t("Recorded. Click to turn it off") : t("Not recorded. Click to turn it on");
    return `<div class="aud-strip${on ? "" : " off"}" data-aud-strip="app-${esc(a.id)}" data-aud-level="${esc(a.id)}">
        <div class="aud-name" title="${esc(audAppTip(a.id, name, on))}">${esc(name)}</div>
        <div class="aud-db">${audDbText(db)}</div>
        <div class="aud-body">
          <input type="range" class="aud-fader" data-native min="${AUD_DB_MIN}" max="${AUD_DB_MAX}" step="0.5" value="${db}" data-aud-app-gain="${esc(a.id)}" aria-label="${esc(t("{name} volume", { name }))}" title="${esc(t("Double-click for 0 dB"))}">
          <div class="aud-meter" aria-hidden="true"><div class="aud-bar"><i></i><u></u></div><div class="aud-bar"><i></i><u></u></div></div>
          <div class="aud-scale" aria-hidden="true">${marks.map((m) => `<span style="top:${(1 - audFill(m)) * 100}%">${m}</span>`).join("")}</div>
        </div>
        <div class="aud-foot">
          <button type="button" class="aud-mute" data-aud-app-mute="${esc(a.id)}" aria-pressed="${on}" title="${esc(muteTip)}" aria-label="${esc(muteTip)}">${on ? PICON.vol : PICON.mute}</button>
          <button type="button" class="aud-mute aud-remove" data-aud-app-remove="${esc(a.id)}" title="${esc(t("Remove this source"))}" aria-label="${esc(t("Remove this source"))}">${ICON.trash}</button>
        </div>
      </div>`;
  };
  const plus = typeof IS_LINUX !== "undefined" && IS_LINUX || audApps().length >= AUD_APP_MAX ? ""
    : `<button type="button" class="aud-strip aud-add" data-aud-add title="${esc(t("Add a program's sound as its own source"))}" aria-label="${esc(t("Add a program's sound as its own source"))}">${ICON.plus}<span>${esc(t("Add a source"))}</span></button>`;
  return `<div class="aud-mixer-row"><div class="aud-mixer">${audStrips().map(strip).join("")}${audApps().map(appStrip).join("")}${plus}</div><div class="small aud-mixer-note">${esc(note)}</div></div>`;
}

const audNotSeparated = (status) => status === "failed" || status === "blocked";

function audAppTip(id, name, on) {
  const st = (S.status && S.status.app_audio && S.status.app_audio[id]) || "";
  if (!on) return name;
  if (st === "waiting") return t("{name} is not running. Its sound is recorded as soon as it starts", { name });
  if (audNotSeparated(st)) return t("{name} audio couldn't be separated", { name });
  if (st === "unavailable") return t("Not available on this version of Windows.");
  return t("Only {name}'s sound, saved as its own track", { name });
}

function askAppSource() {
  return new Promise((resolve) => {
    const el = $("#confirm");
    let list = null, pick = null, nameTouched = false;
    const taken = new Set(audApps().map((a) => String(a.exe || "").toLowerCase()).concat(["discord", "discordptb", "discordcanary", "discorddevelopment", "vesktop", "legcord", "armcord"]));
    const rows = () => list === null ? `<div class="small aud-pick-note">${esc(t("Looking for programs…"))}</div>`
      : !list.length ? `<div class="small aud-pick-note">${esc(t("No programs found. Start the program, then refresh"))}</div>`
        : list.map((p, i) => `<button type="button" class="aud-pick${pick === p ? " on" : ""}" data-ap="${i}" title="${esc(p.exe)}.exe"><span>${esc(p.name)}</span>${p.playing ? `<i>${esc(t("Playing sound"))}</i>` : ""}</button>`).join("");
    el.innerHTML = `<div class="confirm-box aud-pick-box"><p>${esc(t("Which program's sound should have its own fader?"))}</p>
      <div class="aud-pick-list">${rows()}</div>
      <div class="aud-pick-name"><span class="small">${esc(t("Name"))}</span><input class="field ask-input" type="text" maxlength="40" spellcheck="false" value=""></div>
      <div class="confirm-row"><button class="btn" data-c="refresh">${ICON.refresh}${t("Refresh")}</button><span class="aud-pick-gap"></span><button class="btn" data-c="no">${t("Cancel")}</button><button class="btn primary" data-c="yes" disabled>${esc(t("Add source"))}</button></div></div>`;
    el.hidden = false;
    const input = $(".ask-input", el);
    const paint = () => { $(".aud-pick-list", el).innerHTML = rows(); $('[data-c="yes"]', el).disabled = !pick || !input.value.trim(); };
    const load = () => { list = null; paint(); invoke("audio_programs").then((v) => { list = (Array.isArray(v) ? v : []).filter((p) => !taken.has(p.exe)); }).catch(() => { list = []; }).then(() => { if (pick) pick = list.find((p) => p.exe === pick.exe) || null; paint(); }); };
    const done = (yes) => { const v = input.value.trim(); if (yes && (!pick || !v)) return; el.hidden = true; el.innerHTML = ""; el.onclick = null; el.oninput = null; askKey = null; resolve(yes ? { exe: pick.exe, name: v } : null); };
    askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter") done(true); else if (e.code === "Escape") done(false); else return "pass"; };
    el.oninput = () => { nameTouched = true; paint(); };
    el.onclick = (e) => {
      const p = e.target.closest("[data-ap]");
      if (p && list) { pick = list[+p.dataset.ap] || null; if (pick && (!nameTouched || !input.value.trim())) input.value = pick.name; paint(); input.focus(); return; }
      const b = e.target.closest("[data-c]");
      if (b && b.dataset.c === "refresh") return load();
      if (b) done(b.dataset.c === "yes"); else if (e.target === el) done(false);
    };
    load();
  });
}

// Chromium snaps laid-out edges to device pixels but not transformed ones, so the meter rounds its edges itself.
function audBarBox(bar, dpr) {
  let b = AUD_METER.box.get(bar);
  if (!b || b.dpr !== dpr) {
    const r = bar.getBoundingClientRect();
    b = { dpr, top: r.top * dpr, h: r.height * dpr };
    if (r.height) AUD_METER.box.set(bar, b);
  }
  return b;
}

function audMeterArm() {
  if (!AUD_METER.timer && !document.hidden) AUD_METER.timer = setInterval(audMeterTick, 70);
}

function audMeterWake() {
  const mixer = document.querySelector(".aud-mixer");
  if (mixer && !mixer.closest("[hidden]")) audMeterArm();
}

async function audMeterTick() {
  const mixer = document.querySelector(".aud-mixer");
  if (!mixer || document.hidden || mixer.closest("[hidden]")) { clearInterval(AUD_METER.timer); AUD_METER.timer = 0; return; }
  if (AUD_METER.busy) return;
  AUD_METER.busy = true;
  let lv = null;
  try { lv = await invoke("audio_levels"); } catch { }
  AUD_METER.busy = false;
  if (!lv) return;
  const now = performance.now(), dpr = window.devicePixelRatio || 1;
  for (const el of mixer.querySelectorAll("[data-aud-strip]")) {
    const id = el.dataset.audStrip, lvKey = el.dataset.audLevel, off = el.classList.contains("off");
    const src = (lvKey ? (lv.apps || {})[lvKey] : lv[id]) || {};
    [src.left, src.right].forEach((raw, ch) => {
      const key = `${id}${ch}`, level = off || !Number.isFinite(raw) ? -120 : raw;
      const shown = audFallTo(AUD_METER.shown[key] ?? -120, level, 2.2);
      AUD_METER.shown[key] = shown;
      const hold = AUD_METER.hold[key];
      if (!hold || shown >= hold.db || now - hold.at > 1000) AUD_METER.hold[key] = { db: hold && shown < hold.db ? Math.max(shown, hold.db - 3) : shown, at: hold && shown < hold.db ? hold.at : now };
      const bar = el.querySelectorAll(".aud-bar")[ch];
      if (!bar) return;
      const b = audBarBox(bar, dpr), line = bar.lastElementChild, h = AUD_METER.hold[key].db;
      if (!b.h) return;
      const top = Math.round(b.top), edge = Math.round(b.top + (1 - audFill(shown)) * b.h), mid = b.top + (1 - audFill(h)) * b.h;
      const lineTop = Math.round(mid - dpr), lineBottom = Math.round(mid + dpr);
      bar.firstElementChild.style.transform = `scaleY(${(edge - top) / b.h})`;
      line.style.transform = `translateY(${(lineTop - top) / dpr}px) scaleY(${(lineBottom - lineTop) / (2 * dpr)})`;
      line.style.opacity = h > AUD_FLOOR ? "1" : "0";
    });
  }
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { if (!document.hidden) audMeterWake(); });
  const audApp = (id) => audApps().find((a) => a.id === id);
  document.addEventListener("input", (e) => {
    const f = e.target.closest?.("[data-aud-app-gain]");
    const a = f && S.settings && audApp(f.dataset.audAppGain);
    if (!a) return;
    a.gain_db = +f.value;
    const label = f.closest(".aud-strip")?.querySelector(".aud-db");
    if (label) label.textContent = audDbText(+f.value);
    saveSettings();
  });
  document.addEventListener("dblclick", (e) => {
    const f = e.target.closest?.("[data-aud-app-gain]");
    if (!f || !S.settings) return;
    f.value = "0";
    f.dispatchEvent(new Event("input", { bubbles: true }));
  });
  document.addEventListener("click", async (e) => {
    if (!S.settings) return;
    const m = e.target.closest?.("[data-aud-app-mute]");
    if (m) { const a = audApp(m.dataset.audAppMute); if (a) { a.on = !a.on; saveSettings(true); } return; }
    const r = e.target.closest?.("[data-aud-app-remove]");
    if (r) {
      const a = audApp(r.dataset.audAppRemove);
      if (!a || !(await ask(t("Remove {name} from the mixer? Clips you already saved keep its track.", { name: a.name || a.exe }), t("Remove")))) return;
      S.settings.app_sources = audApps().filter((x) => x !== a);
      saveSettings(true);
      return;
    }
    if (!e.target.closest?.("[data-aud-add]")) return;
    const got = await askAppSource();
    if (!got || !S.settings) return;
    const list = audApps().slice();
    list.push({ id: `a${Date.now().toString(36)}`, name: got.name, exe: got.exe, on: true, gain_db: 0 });
    S.settings.app_sources = list;
    saveSettings(true);
    if (typeof flash === "function") flash(t("{name} added. Its sound is saved as its own track", { name: got.name }));
  });
  document.addEventListener("input", (e) => {
    const f = e.target.closest?.("[data-aud-gain]");
    if (!f || !S.settings) return;
    S.settings[f.dataset.audGain] = +f.value;
    const label = f.closest(".aud-strip")?.querySelector(".aud-db");
    if (label) label.textContent = audDbText(+f.value);
    saveSettings();
  });
  document.addEventListener("dblclick", (e) => {
    const f = e.target.closest?.("[data-aud-gain]");
    if (!f || !S.settings) return;
    f.value = "0";
    f.dispatchEvent(new Event("input", { bubbles: true }));
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-aud-mute]");
    if (!b || b.disabled || !S.settings) return;
    S.settings[b.dataset.audMute] = !S.settings[b.dataset.audMute];
    saveSettings(true);
  });
}

function audSectionHtml() {
  const s = S.settings;
  const st = S.status || {};
  setTimeout(audFresh, 0);
  const outs = (AUD.list && AUD.list.outputs) || [];
  const ins = (AUD.list && AUD.list.inputs) || [];
  const gameMode = s.capture_mode === "game";
  const split = audSplit(s), gameOn = s.game_audio || split;
  const gameNote = gameOn && st.game_audio === "unavailable" ? `<br><b>${t("Not available on this version of Windows.")}</b>`
    : gameOn && audNotSeparated(st.game_audio) ? `<br><b>${t("Game audio couldn't be separated")}</b>` : "";
  return `<div class="section aud-section"><h2>${t("Audio")}</h2>
      ${audMixerHtml()}
      ${row(gameMode ? t("Desktop audio in GAME mode") : t("Desktop audio"),
        audHint(gameMode ? t("On: everything you hear. Off: only the game and your microphone") : t("Everything you hear on these headphones or speakers"), outs, s.desktop_device, t("No output device was found.")),
        audSelect("desktop_device", outs, gameMode ? s.game_desktop_audio : s.desktop_audio, t("Desktop audio device")) + toggle(gameMode ? "game_desktop_audio" : "desktop_audio"))}
      ${row(t("Microphone"), audHint(t("Your voice, saved as its own track"), ins, s.mic_device, t("No microphone was found.")),
        audSelect("mic_device", ins, s.mic, t("Microphone device")) + toggle("mic"))}
      ${row(t("Microphone noise suppression"), "", toggle("mic_denoise"))}
      ${row(t("Mono microphone"), t("Your voice on both sides, for a microphone that is only heard on one"), toggle("mic_mono"))}
      ${audLinux() ? "" : row(t("Separate tracks"), t("The game, Discord and everything else, each on its own track. Needs Windows 10 version 2004 or newer") + (split ? gameNote : ""), toggle("split_audio"))}
      ${split ? "" : row(t("Separate game audio track"), t("Adds a track with only the game's sound. Needs Windows 10 version 2004 or newer") + gameNote, toggle("game_audio"))}
      ${split || audLinux() ? "" : row(t("Discord audio"), t("Adds a track with only Discord's sound. Desktop audio still includes it"), toggle("discord_audio"))}
    </div>`;
}

window.addEventListener("focus", () => { if (S.page === "settings" && document.querySelector(".aud-section")) audFresh(); });
window.addEventListener("load", () => {
  T.event.listen("audio-not-separated", ({ payload: name } = {}) => flash(name ? t("{name} audio couldn't be separated", { name }) : t("Game audio couldn't be separated"), true));
});
