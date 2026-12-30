let recNow = { state: "" };
let recScene = { state: "" };
let recTimer = 0;

const recOn = () => ["starting", "on", "stopping"].includes(recNow.state);
const recSceneOn = () => ["starting", "on"].includes(recScene.state);
window.recSceneTake = (v) => { recScene = { ...(v && typeof v === "object" ? v : { state: "" }) }; recRender(); };
const recCan = () => (window.GlintStudio && !GlintStudio.clipsMode()) || !!(S.status && S.status.recording);
const recClock = (secs) => {
  const s = Math.max(0, Math.floor(secs || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(x).padStart(2, "0")}`;
};
const recSecs = () => (recNow.state === "on" && !recNow.paused ? (recNow.secs || 0) + (Date.now() - (recNow.at || Date.now())) / 1000 : recNow.secs || 0);

function recRender() {
  const b = document.getElementById("btn-rec");
  if (!b || typeof S !== "object" || !S.settings) return;
  const scene = !recOn() && recSceneOn(), on = recOn() || scene;
  const hidden = S.settings.rec_button !== true && !on;
  if (b.hidden !== hidden) b.hidden = hidden;
  b.classList.toggle("rec-live", on);
  b.disabled = !on && !recCan();
  const kb = (S.settings.keybinds || []).find((k) => k.action === "record" && k.key);
  const keys = kb && typeof comboText === "function" ? ` (${comboText(kb)})` : "";
  b.title = on ? `${t("Stop recording")}${keys}` : (recCan() ? `${t("Record")}${keys}` : t("Resume clipping to record"));
  b.setAttribute("aria-label", on ? t("Stop recording") : t("Record"));
  const time = document.getElementById("rec-time");
  const sceneSecs = () => (recScene.started ? (Date.now() - recScene.started) / 1000 : 0);
  const txt = scene ? (recScene.state === "starting" ? t("Starting") : recClock(sceneSecs()))
    : on ? (recNow.state === "starting" ? t("Starting") : recNow.state === "stopping" ? t("Saving") : recClock(recSecs())) : "";
  const paused = !scene && on && !!recNow.paused;
  b.classList.toggle("rec-paused", paused);
  if (time) {
    if (time.textContent !== txt) time.textContent = txt;
    time.hidden = !on;
    time.classList.toggle("rec-paused", paused);
  }
  const mk = document.getElementById("btn-rec-mark");
  if (mk) {
    const n = scene ? recScene.markers : recNow.markers;
    mk.hidden = hidden || (scene ? recScene.state !== "on" : recNow.state !== "on");
    const markTip = t("Add a marker") + (n ? ` (${n})` : "");
    mk.title = markTip;
    mk.setAttribute("aria-label", markTip);
  }
  const runs = (recNow.state === "on" && !recNow.paused) || (scene && recScene.state === "on");
  if (runs && !recTimer) recTimer = setInterval(recRender, 1000);
  else if (!runs && recTimer) { clearInterval(recTimer); recTimer = 0; }
}

/** Says why a recording ended by itself, once for each and not before the player is there to read it. */
let recTold = "";
function recFailed(rec) {
  const id = String(rec.ended || "");
  try { recTold = recTold || localStorage.getItem("glint.recTold") || ""; } catch {}
  if (id && id === recTold) return;
  recTold = id;
  const [what, ...detail] = (rec.note || "").split(": ");
  const tell = () => flash(`${t("The recording stopped:")} ${[t(what), ...detail].join(": ")}`, true);
  const seen = () => { try { localStorage.setItem("glint.recTold", id); } catch {} };
  tell();
  if (document.visibilityState !== "hidden" && document.hasFocus()) return seen();
  window.addEventListener("focus", () => { tell(); seen(); }, { once: true });
}
window.recFailed = recFailed;

function recTake(v) {
  const was = recNow.state;
  recNow = { ...(v || { state: "" }), at: Date.now() };
  if (was && ["starting", "on", "stopping"].includes(was)) {
    if (recNow.state === "done") flash(t("Recording saved in {folder}", { folder: recNow.folder || S.settings.record_folder || "Recordings" }));
  }
  if (recNow.state === "failed" && was !== "failed") recFailed(recNow);
  recRender();
}

async function recToggle() {
  if (window.GlintStudio) return GlintStudio.toggleRecord();
  try { recTake(await invoke("record_toggle")); } catch (e) { fail(e); }
}
async function recPause() {
  try { recTake(await invoke("record_pause")); } catch (e) { fail(e); }
}
async function recSplit() {
  try { recTake(await invoke("record_split")); } catch (e) { fail(e); }
}
async function recMarker() {
  if (!recOn() && recSceneOn() && window.GlintStudio) return GlintStudio.marker();
  try { const n = await invoke("record_marker"); flash(t("Marker {n} added", { n })); recTake(await invoke("record_status")); } catch (e) { fail(e); }
}

function recMenu(x, y) {
  if (typeof mItem !== "function") return false;
  menuIds = [];
  const live = recNow.state === "on", scene = !recOn() && recScene.state === "on";
  document.getElementById("menu").innerHTML = (live ? (recNow.paused ? mItem("rec-pause", t("Resume recording"), PICON.play) : mItem("rec-pause", t("Pause recording"), PICON.pause) + mItem("rec-split", t("Split into a new file"), ICON.cut)) + mItem("rec-mark", t("Add a marker"), ICON.flag) + "<hr>" : "")
    + (scene ? mItem("rec-mark", t("Add a marker"), ICON.flag) + "<hr>" : "")
    + mItem("rec-folder", t("Open the recordings folder"), ICON.folder)
    + mItem("rec-hide", t("Remove from top bar"), ICON.x);
  placeMenu(x, y);
  return true;
}
function recHide() {
  S.settings.rec_button = false;
  saveSettings();
  flash(t("Record button removed."));
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    const b = document.getElementById("btn-rec");
    if (b) b.addEventListener("click", recToggle);
    const mk = document.getElementById("btn-rec-mark");
    if (mk) mk.addEventListener("click", recMarker);
  });
}
if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", () => {
  if (typeof T !== "object" || !T || !T.event) return;
  T.event.listen("record-changed", ({ payload } = {}) => recTake(payload));
  T.event.listen("record-saved", ({ payload: v } = {}) => { if (v && v.state === "failed") recFailed(v); if (v && v.state === "done" && recOn()) flash(t("Recording part saved in {folder}", { folder: v.folder || "Recordings" })); });
  setTimeout(() => invoke("record_status").then(recTake).catch(() => {}), 500);
});
