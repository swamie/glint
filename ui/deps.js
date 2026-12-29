"use strict";

const DEPS = {
  items: null,
  checking: false,
  checked: false,
  busy: "",
  pending: false,
  recheck: false,
  prog: null,
  error: "",
  queue: [],
  plug: [],
  plugBusy: "",
};

const DEPS_NAMES = { ffmpeg: "ffmpeg", blur: "Blur" };

function depsKnownTexts() {
  return [
    t("GitHub could not be reached. Check your internet connection and try again."),
    t("The download failed. Check your internet connection and try again."),
    t("Cancelled."),
    t("The download could not be unpacked."),
    t("The downloaded ffmpeg does not run on this PC."),
    t("Glint could not put the files in place. Close any program that is using ffmpeg and try again."),
    t("Another install is already running."),
    t("curl.exe or tar.exe is missing. They are part of Windows 10 version 1803 and newer."),
    t("The download was not found on GitHub."),
    t("Blur's installer did not finish. Install it yourself from github.com/f0e/blur."),
    t("Nothing to install for that."),
    t("Optional. Motion blur for clips."),
    t("This is not available in the Microsoft Store version of Glint."),
    t("Older than ffmpeg 8, so Glint captures with Desktop Duplication. Reinstall to get a newer one."),
    t("This ffmpeg needs a newer NVIDIA driver than this PC has, so Glint cannot record on the NVIDIA card. Install it again to get one that fits."),
    t("The file is there but does not run."),
    t("Records the replay buffer and saves clips. Required."),
    t("Reads clip lengths and sizes for the library."),
    t("Optional. Motion blur for clips. Windows may ask for permission while it installs."),
    t("Only needed to install the parts above."),
    t("Comes with Linux (package curl). Used for downloads, updates and share links."),
    t("Records games at their full frame rate. Glint uses it by itself when Capture method is Auto."),
    t("Low frame rate: install GPU Screen Recorder (Settings, Components)"),
    t("Optional, recommended for games: records them at their full frame rate, the way OBS does on Wayland. Install adds it from Flathub."),
  ];
}

const depsTarget = (it) => (it.id === "ffprobe" ? "ffmpeg" : it.id);

function depsStateText(state) {
  return { ok: t("Installed"), missing: t("Missing"), old: t("Too old"), misfit: t("Does not fit this PC") }[state] || state;
}

function depsProgHTML(small) {
  if (!DEPS.busy) return `<span class="deps-prog" hidden></span>`;
  const p = DEPS.prog && DEPS.prog.id === DEPS.busy ? DEPS.prog : { phase: "download", done: 0, total: 0 };
  const name = DEPS_NAMES[DEPS.busy] || DEPS.busy;
  const pct = p.total > 0 ? Math.min(100, (p.done / p.total) * 100) : 0;
  const text = p.phase === "unpack" ? t("Unpacking {name}…", { name })
    : p.phase === "install" ? t("Installing {name}…", { name })
    : p.total > 0 ? t("Downloading {name}… {done} of {total}", { name, done: fmtSize(p.done || 0), total: fmtSize(p.total) })
    : t("Downloading {name}…", { name });
  const width = p.phase === "download" ? pct : 100;
  const cancel = p.phase === "download" ? `<button class="btn sm" data-deps="cancel">${t("Cancel")}</button>` : "";
  return `<span class="deps-prog${small ? " small" : ""}"><span class="deps-bar"><i style="width:${width.toFixed(1)}%"></i></span><span class="deps-prog-text">${esc(text)}</span>${cancel}</span>`;
}

function depsErrorHTML() {
  return DEPS.error ? `<span class="deps-err">${esc(t(DEPS.error))}</span>` : "";
}

function depsItemRow(it) {
  const state = `<b class="deps-state ${esc(it.state)}">${esc(depsStateText(it.state))}</b>`;
  const ver = it.version ? ` · ${esc(t("Version {v}", { v: it.version }))}` : "";
  const path = it.path ? `<br><span class="path" title="${esc(it.path)}">${esc(it.path)}</span>` : "";
  const note = it.note ? `<br>${esc(t(it.note))}` : "";
  const target = depsTarget(it);
  const btn = it.installable
    ? `<button class="btn sm${it.state === "ok" ? "" : " primary"}" data-deps="install" data-id="${esc(target)}"${DEPS.busy ? " disabled" : ""}>${it.state === "ok" ? t("Reinstall") : t("Install")}</button>`
    : "";
  return row(esc(it.name), state + ver + path + note, btn);
}

async function depsPlugCheck() {
  if (typeof PLUG === "undefined") return;
  const out = [];
  for (const [id, p] of PLUG.defs) {
    try {
      for (const d of (await invoke("plugin_dl_state", { plugin: id })) || []) if (d.installed) out.push({ ...d, plugin: id, title: p.info.name || id });
    } catch (e) { console.warn(`Glint: the downloads of plugin ${id} could not be listed`, e); }
  }
  DEPS.plug = out;
}

function depsPlugHTML() {
  if (!DEPS.plug.length) return "";
  const rows = DEPS.plug.map((d) => row(
    esc(t(d.name)),
    `${esc(t(d.title))} · ${esc(fmtSize(d.size || 0))}`,
    `<button class="btn sm" data-deps="plug-remove" data-plugin="${esc(d.plugin)}" data-id="${esc(d.id)}"${DEPS.plugBusy || d.busy ? " disabled" : ""}>${t("Remove")}</button>`,
  )).join("");
  return `<div class="deps-sub"><div class="name">${t("Plugin components")}</div><div class="hint">${t("Files your plugins downloaded. They download again when needed.")}</div></div>${rows}`;
}

async function depsPlugRemove(plugin, id) {
  if (DEPS.plugBusy) return;
  DEPS.plugBusy = `${plugin}/${id}`;
  DEPS.error = "";
  depsPaint();
  try {
    await invoke("plugin_dl_remove", { plugin, id });
    const p = PLUG.defs.get(plugin);
    if (p?.def.onDownload) plugSafe(plugin, "onDownload", () => p.def.onDownload({ plugin, id, phase: "removed", done: 0, total: 0, error: "" }, p.ctx));
  } catch (e) {
    DEPS.error = String(e);
    if (typeof sfx === "function") sfx("error");
  }
  DEPS.plugBusy = "";
  await depsPlugCheck();
  depsPaint();
}

function depsSection() {
  if (!DEPS.checked && !DEPS.checking) setTimeout(depsCheck, 0);
  const items = DEPS.items || [];
  const missing = items.filter((i) => i.installable && i.state === "missing");
  const head = row(
    t("Check and repair"),
    DEPS.checking ? t("Checking…") : !DEPS.items ? "" : missing.length ? t("Missing: {list}", { list: [...new Set(missing.map((i) => i.name))].join(", ") }) : t("Everything Glint needs is installed."),
    `<button class="btn sm" data-deps="check"${DEPS.checking || DEPS.busy ? " disabled" : ""}>${t("Check")}</button>` +
      (missing.length ? `<button class="btn sm primary" data-deps="all"${DEPS.busy ? " disabled" : ""}>${t("Install everything missing")}</button>` : ""),
  );
  return `<div class="section deps" id="deps-sec"><h2>${t("Components")}</h2>
    ${head}
    <div class="deps-live">${depsProgHTML(false)}${depsErrorHTML()}</div>
    ${items.map(depsItemRow).join("")}
    ${depsPlugHTML()}
  </div>`;
}

function depsErrorExtra(text) {
  if (S.store || !/ffmpeg\.exe was not found/i.test(String(text || ""))) return "";
  const body = DEPS.busy ? depsProgHTML(true) : `<button class="btn sm primary" data-deps="install" data-id="ffmpeg">${t("Install ffmpeg")}</button>`;
  return ` <span class="deps-sb">${body}${depsErrorHTML()}</span>`;
}

function depsPaint() {
  const sec = document.getElementById("deps-sec");
  if (sec) {
    const cat = sec.dataset.cat;
    sec.outerHTML = depsSection();
    if (cat) document.getElementById("deps-sec").dataset.cat = cat;
    if (typeof applySettingsFilter === "function") applySettingsFilter();
  }
  depsPaintProgress();
}

function depsPaintProgress() {
  const set = (el, html) => (typeof chromeHtml === "function" ? chromeHtml(el, html) : (el.innerHTML = html));
  for (const el of document.querySelectorAll(".deps-live")) set(el, depsProgHTML(false) + depsErrorHTML());
  for (const el of document.querySelectorAll(".deps-sb")) set(el, (DEPS.busy ? depsProgHTML(true) : `<button class="btn sm primary" data-deps="install" data-id="ffmpeg">${t("Install ffmpeg")}</button>`) + depsErrorHTML());
}

async function depsCheck() {
  if (DEPS.checking) return;
  DEPS.checking = true;
  DEPS.recheck = false;
  depsPaint();
  try {
    await depsPlugCheck();
    const r = await invoke("check_deps");
    DEPS.items = r.items || [];
    if (r.installing && !DEPS.busy && !DEPS.recheck) DEPS.busy = r.installing;
  } catch (e) {
    DEPS.error = String(e);
  } finally {
    DEPS.checking = false;
    DEPS.checked = true;
    depsPaint();
    if (DEPS.recheck) setTimeout(depsCheck, 0);
  }
}

async function depsInstall(id) {
  if (DEPS.busy) return;
  DEPS.busy = id;
  DEPS.error = "";
  DEPS.prog = { id, phase: "download", done: 0, total: 0 };
  depsPaint();
  let ok = false;
  DEPS.pending = true;
  try {
    DEPS.items = (await invoke("install_dep", { id })) || DEPS.items;
    ok = true;
  } catch (e) {
    DEPS.error = String(e);
    DEPS.queue = [];
  }
  DEPS.pending = false;
  DEPS.busy = "";
  DEPS.prog = null;
  if (ok) {
    if (typeof flash === "function") flash(t("{name} is installed.", { name: DEPS_NAMES[id] || id }));
    if (typeof refreshState === "function") { try { await refreshState(); } catch {} }
  } else if (typeof sfx === "function") sfx("error");
  depsPaint();
  const next = DEPS.queue.shift();
  if (next) return depsInstall(next);
}

function depsInstallMissing() {
  const ids = [...new Set((DEPS.items || []).filter((i) => i.installable && i.state === "missing").map(depsTarget))];
  if (!ids.length) return;
  DEPS.queue = ids.slice(1);
  depsInstall(ids[0]);
}

function depsAct(el) {
  const act = el.dataset.deps;
  if (act === "check") { DEPS.error = ""; return depsCheck(); }
  if (act === "install") return depsInstall(el.dataset.id);
  if (act === "all") return depsInstallMissing();
  if (act === "cancel") { DEPS.queue = []; return invoke("cancel_dep_install"); }
  if (act === "plug-remove") return depsPlugRemove(el.dataset.plugin, el.dataset.id);
}

document.addEventListener("pointerdown", (e) => {
  const el = e.target.closest?.("#sb-state [data-deps]");
  if (el && e.button === 0 && !el.disabled) { e.preventDefault(); depsAct(el); }
});
document.addEventListener("click", (e) => {
  const el = e.target.closest?.("[data-deps]");
  if (el && !el.closest("#sb-state") && !el.disabled) depsAct(el);
});

(function depsListen() {
  const T = window.__TAURI__;
  if (!T || !T.event) return;
  T.event.listen("plugin-download", ({ payload: d } = {}) => {
    if (d?.phase === "done" && document.getElementById("deps-sec")) depsPlugCheck().then(depsPaint);
  });
  T.event.listen("deps-progress", ({ payload: p } = {}) => {
    if (!p) return;
    if (p.phase === "done" || p.phase === "error") {
      if (DEPS.pending) return;
      DEPS.busy = "";
      DEPS.prog = null;
      if (p.phase === "error") DEPS.error = p.error || "";
      DEPS.recheck = true;
      depsCheck();
      if (p.phase === "done" && typeof refreshState === "function") Promise.resolve().then(refreshState).catch(() => {});
      return;
    }
    if (!DEPS.busy) DEPS.busy = p.id;
    DEPS.prog = p;
    depsPaintProgress();
  });
})();
