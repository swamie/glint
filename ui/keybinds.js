"use strict";

const kbNamed = (k) => Number.isInteger(k.monitor) && k.monitor >= 0;
const kbMon = (k) => (kbNamed(k) && S.monitors.some((m) => m.index === k.monitor) ? k.monitor : -1);
const kbExtraMons = () => {
  const cap = capMon().index;
  const idx = new Set(clipBinds().map(kbMon).filter((i) => i >= 0 && i !== cap));
  return S.monitors.filter((m) => idx.has(m.index));
};
const kbElsewhere = () => {
  const cap = capMon().index;
  return clipBinds().filter((k) => k.key && kbMon(k) >= 0 && kbMon(k) !== cap).map((k) => ({ keys: comboText(k), monitor: S.monitors.find((m) => m.index === kbMon(k)) }));
};

const DURATIONS = [15, 30, 60, 120, 180, 300, 600, 900, 1800];
const kbPluginActions = (current) => {
  if (typeof plugKbActions !== "function") return String(current).startsWith("plugin:") ? [[current, current]] : [];
  const missing = plugKbMissing(current);
  return [...plugKbActions(), ...(missing ? [missing] : [])];
};
const kbActions = (multi, current) => [
  ["clip", t("Save a clip")],
  ["toggle", t("Pause / resume clipping")],
  ["show", t("Open Glint")],
  ["tray", t("Minimise Glint to the tray")],
  ["library", t("Open the library")],
  ["editor", t("Open the editor")],
  ["edit", t("Edit the last clip")],
  ["screenshot", t("Take a screenshot")],
  ["record", t("Start / stop recording")],
  ["record-marker", t("Add a recording marker")],
  ["record-pause", t("Pause / resume recording")],
  ["record-split", t("Split recording")],
  ["favorite", t("Favorite the last clip")],
  ["folder", t("Open the clips folder")],
  ["settings", t("Open Settings")],
  ...(multi || current === "monitor" ? [["monitor", t("Switch the capture monitor")]] : []),
  ...kbPluginActions(current),
];
const KB_HOLD = ["record", "clip", "toggle", "screenshot", "record-marker", "record-pause"];
const kbCanHold = (k) => !String(k.action).startsWith("plugin:");
const kbHolds = (k) => !!k.hold_action && kbCanHold(k);
const kbActionName = (k) => (kbActions(true, k.action).find(([v]) => v === k.action) || [, k.action])[1];
const KB_OWN = { "ctrl+KeyK": () => t("search"), "F5": () => t("refresh the pictures"), "ctrl+F5": () => t("refresh the pictures"), "ctrl+KeyA": () => t("select every clip"), "Delete": () => t("delete the selected clips"), "Space": () => t("play and pause"), "ArrowLeft": () => t("step back in a clip"), "ArrowRight": () => t("step forward in a clip") };
const KB_WINDOWS = ["alt+Tab", "alt+F4", "ctrl+alt+Delete", "ctrl+shift+Escape", "win+KeyL", "win+KeyD", "win+KeyE", "win+KeyR", "win+Tab", "win+shift+KeyS", "win+KeyG", "win+alt+KeyR", "win+alt+KeyG", "PrintScreen", "win+PrintScreen", "alt+PrintScreen", "alt+Space", "ctrl+Escape"];
const kbSig = (k) => (k.key ? `${k.ctrl ? "ctrl+" : ""}${k.shift ? "shift+" : ""}${k.alt ? "alt+" : ""}${k.win ? "win+" : ""}${k.key}` : "");
const kbClash = (k, binds = S.settings.keybinds) => (kbSig(k) ? binds.find((o) => o !== k && kbSig(o) === kbSig(k)) : undefined);
function kbWarnings(k, first) {
  const combo = comboText(k), sig = kbSig(k), out = [];
  if (!sig) return "";
  if (!kbKeyOk(k.key)) return `<div class="kb-warn">${t("Rebind this key")}</div>`;
  if (first >= 0) out.push(t("{combo} is already used above for “{action}”. Only the first binding will fire.", { combo: esc(combo), action: esc(kbActionName(S.settings.keybinds[first])) }) + (kbCanHold(S.settings.keybinds[first]) && !kbHolds(S.settings.keybinds[first]) ? ` ${t("“When held” gives one key two actions.")}` : ""));
  if (k.action === "clip" && kbHolds(k) && S.settings.clip_press === "hold") out.push(t("With “When held” set, a tap saves the clip."));
  if (KB_WINDOWS.includes(sig)) out.push(t("Windows uses {combo} itself, so this keybind may never fire. Pick other keys.", { combo: esc(combo) }));
  else if (KB_OWN[sig]) out.push(t("{combo} is also a shortcut in Glint's window ({what}). While Glint is in front, the keybind fires instead.", { combo: esc(combo), what: esc(KB_OWN[sig]()) }));
  else if (k.ctrl && k.alt && KB_TYPING.test(k.key)) out.push(t("Ctrl + Alt is the same as AltGr, so typing a character with AltGr and this key fires it too."));
  return out.map((w) => `<div class="kb-warn">${w}</div>`).join("");
}
function kbHoldRow(k, i) {
  if (!kbHolds(k)) return "";
  const names = Object.fromEntries(kbActions(false, "")), kinds = [...new Set([...KB_HOLD.filter((v) => v === "clip" || v !== k.action), k.hold_action])];
  const secs = k.hold_seconds || 60, durs = DURATIONS.includes(secs) ? DURATIONS : [...DURATIONS, secs].sort((a, b) => a - b);
  return `<div class="kb-held"><span>${t("When held")}</span>
      <div class="kb-held-do"><select class="field" data-kb="${i}" data-kbf="hold_action" aria-label="${esc(t("When held"))}">${kinds.map((v) => `<option value="${esc(v)}"${v === k.hold_action ? " selected" : ""}>${esc(names[v] || v)}</option>`).join("")}</select>
      ${k.hold_action === "clip" ? `<select class="field kb-held-len" data-kb="${i}" data-kbf="hold_seconds" aria-label="${esc(t("Length"))}">${durs.map((d) => `<option value="${d}"${secs === d ? " selected" : ""}>${t("Last {length}", { length: fmtLen(d) })}</option>`).join("")}<option value="custom">${t("Custom…")}</option></select>` : ""}</div>
      <button class="icon-btn" data-kb="${i}" data-act="kb-hold-off" aria-label="${esc(t("Remove the action for holding"))}" title="${esc(t("Remove the action for holding"))}">${ICON.x}</button>
    </div>`;
}
function keybindSections() {
  const s = S.settings;
  const seen = {};
  const multi = S.monitors.length > 1;
  const cap = capMon();
  const rows = s.keybinds.map((k, i) => {
    const combo = kbSig(k);
    const first = combo && seen[combo] !== undefined ? seen[combo] : -1;
    if (combo && first < 0) seen[combo] = i;
    const listening = S.capturing === i;
    const clip = k.action === "clip";
    const swap = k.action === "monitor";
    const shot = k.action === "screenshot";
    const durs = DURATIONS.includes(k.seconds) ? DURATIONS : [...DURATIONS, k.seconds].sort((a, b) => a - b);
    const mon = kbMon(k);
    const lost = multi && clip && kbNamed(k) && mon < 0;
    const monSel = monPick({ kb: i, value: mon, cls: "kb-mon", special: { value: -1, label: swap ? t("Next monitor") : shot ? t("As set in Settings") : t("Capture monitor ({name})", { name: monName(cap) }) }, title: swap ? t("Which monitor this keybind switches to") : shot ? t("Which monitor this keybind screenshots") : t("Which monitor this keybind clips") });
    return `<div class="kb-row${clip || ((swap || shot) && multi) ? "" : " kb-other"}">
      <button class="kb-keys${listening ? " listening" : ""}${k.key ? "" : " unset"}" data-kb="${i}" data-act="capture">${listening ? t("Press a key combination…") : k.key ? comboHtml(k) : t("Click to set key")}</button>
      <select class="field kb-act" data-kb="${i}" data-kbf="action">
        ${kbActions(multi, k.action).map(([v, l]) => `<option value="${esc(v)}"${k.action === v ? " selected" : ""}>${esc(l)}</option>`).join("")}
      </select>
      ${clip ? `<select class="field kb-len" data-kb="${i}" data-kbf="seconds">${durs.map((d) => `<option value="${d}"${k.seconds === d ? " selected" : ""}>${t("Last {length}", { length: fmtLen(d) })}</option>`).join("")}<option value="custom">${t("Custom…")}</option></select>` : ""}
      ${(clip || swap || shot) && multi ? monSel : ""}
      <button class="icon-btn kb-del" data-kb="${i}" data-act="kb-del" aria-label="${esc(t("Remove keybind"))}">${ICON.trash}</button>
      ${kbHoldRow(k, i)}
      ${kbCanHold(k) && !kbHolds(k) ? `<button class="kb-hold-add" data-kb="${i}" data-act="kb-hold">${ICON.plus}${t("When held")}</button>` : ""}
      ${kbWarnings(k, first)}
      ${k.action === "tray" ? `<div class="kb-hint">${t("The same keys bring the window back.")}</div>` : ""}
      ${lost ? `<div class="kb-warn">${t("Its monitor is not connected, so this keybind clips the capture monitor until it is back.")}</div>` : ""}
    </div>`;
  });
  const extra = kbExtraMons();
  const bold = (m) => `<b style="color:var(--text)">${esc(monName(m))}</b>`;
  return `
    <div class="section kb-sec"><h2>${t("Bindings")}</h2>
      <button class="btn sm kb-add-top" data-act="kb-add">${ICON.plus}${t("Add keybind")}</button>
      ${rows.length ? `<div class="kb-list${multi ? " multi" : ""}">${rows.join("")}</div>` : `<div class="row"><div class="txt hint">${t("No keybinds yet.")}</div></div>`}
      ${extra.length ? `<div class="kb-foot"><span class="kb-multi">${t("Buffered at once: {list}. Each monitor uses the graphics card, memory and disk space again.", { list: [cap, ...extra].map(bold).join(", ") })}</span></div>` : ""}
    </div>
    <div class="section"><h2>${t("Clip key")}</h2>
      ${row(t("Clip key mode"), t("Double tap and Hold prevent accidental clips"), select("clip_press", [["single", t("Single press")], ["double", t("Double tap")], ["hold", t("Hold")]]))}
      ${S.settings.clip_press === "hold" || s.keybinds.some(kbHolds) ? row(t("Hold time"), "", select("clip_hold_ms", [...new Set([300, 500, 750, 1000, 1500, 2000, S.settings.clip_hold_ms || 500])].sort((a, b) => a - b).map((ms) => [ms, `${(ms / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} s`]), true)) : ""}
    </div>`;
}

function renderKeybinds() {
  const hidden = S.status.keys_hidden_in;
  $("#view").innerHTML = pageHead(t("Keybinds"), "") + `
    ${hidden ? `<div class="note bad"><b>${t("Keybinds do not work in {game}.", { game: esc(hidden) })}</b> ${t("The game seems to run as administrator, and Windows then hides its key presses from Glint. To use keybinds there, quit Glint and start it as administrator.")}</div>` : ""}
    ${keybindSections()}`;
}

function endCapture() {
  if (S.capturing === null) return;
  S.capturing = null;
  invoke("suspend_hotkeys", { on: false });
}
setInterval(() => { if (S.capturing !== null) invoke("suspend_hotkeys", { on: true }); }, 5000);

async function kbAct(d) {
  switch (d.act) {
    case "kb-add": {
      endCapture();
      S.settings.keybinds.push({ id: "kb-" + Date.now().toString(36), ctrl: false, shift: false, alt: false, win: false, key: "", action: d.action || "clip", seconds: 60, monitor: -1, hold_action: "", hold_seconds: 60 });
      if (d.action) { S.capturing = S.settings.keybinds.length - 1; await invoke("suspend_hotkeys", { on: true }); }
      return saveSettings(true);
    }
    case "kb-del":
      endCapture();
      S.settings.keybinds.splice(+d.kb, 1);
      return saveSettings(true);
    case "kb-hold": {
      const k = S.settings.keybinds[+d.kb];
      Object.assign(k, { hold_action: k.action === "record" ? "clip" : "record", hold_seconds: k.hold_seconds || 60 });
      return saveSettings(true);
    }
    case "kb-hold-off":
      S.settings.keybinds[+d.kb].hold_action = "";
      return saveSettings(true);
    case "capture":
      if (S.capturing === +d.kb) { endCapture(); return render(); }
      S.capturing = +d.kb;
      await invoke("suspend_hotkeys", { on: true });
      return render();
  }
}

function kbChange(el) {
  const k = S.settings.keybinds[+el.dataset.kb];
  const field = el.dataset.kbf;
  if (el.value === "custom") {
    return void askDuration(k[field]).then((secs) => { if (secs) { k[field] = secs; saveSettings(true); } else render(); });
  }
  k[field] = ["seconds", "hold_seconds", "monitor"].includes(field) ? +el.value : el.value;
  return saveSettings(true);
}

const kbBound = (code) => !!code && (S.settings?.keybinds || []).some((k) => k.key === code);
const kbSend = (e, down) => invoke("window_key", { code: e.code, down, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, win: e.metaKey }).catch(() => {});
window.addEventListener("keyup", (e) => { if (kbBound(e.code)) kbSend(e, false); }, true);
window.addEventListener("blur", () => invoke("window_left").catch(() => {}));

function kbListen(e) {
  e.preventDefault();
  e.stopPropagation();
  if (e.code === "Escape") { endCapture(); return render(); }
  if (/^(Control|Shift|Alt|Meta|OS)/.test(e.code)) return;
  const k = S.settings.keybinds[S.capturing];
  const next = { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, win: e.metaKey, key: e.code };
  endCapture();
  const other = kbClash({ ...k, ...next }, S.settings.keybinds.filter((o) => o !== k));
  if (!other) { Object.assign(k, next); return saveSettings(true); }
  render();
  return void ask(t("{combo} is already the key for “{action}”. Move it to this keybind? The other one is left without a key.", { combo: comboText({ ...k, ...next }), action: kbActionName(other) }), t("Move the key")).then((yes) => {
    if (!yes) return render();
    if (S.settings.keybinds.includes(other)) Object.assign(other, { ctrl: false, shift: false, alt: false, win: false, key: "" });
    if (S.settings.keybinds.includes(k)) Object.assign(k, next);
    return saveSettings(true);
  });
}

/** A bound mouse button is seen by hotkeys.rs, in Glint's own window too. Here it is only chosen. */
function kbMouse(e) {
  const code = { 1: "Mouse3", 3: "Mouse4", 4: "Mouse5" }[e.button];
  if (S.capturing === null || !code) return;
  e.preventDefault();
  kbListen({ code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, preventDefault() {}, stopPropagation: () => e.stopPropagation() });
}
window.addEventListener("mousedown", kbMouse, true);

function kbPressed(e) {
  const typing = e.target.matches?.("input, textarea") && !e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d+$/.test(e.code);
  if (!typing && S.settings) {
    const fits = (k) => k.key === e.code && !(k.ctrl && !e.ctrlKey) && !(k.shift && !e.shiftKey) && !(k.alt && !e.altKey) && !(k.win && !e.metaKey);
    if (e.code && S.settings.keybinds.some(fits)) {
      e.preventDefault();
      if (!e.repeat) kbSend(e, true);
      return true;
    }
  }
  return false;
}
