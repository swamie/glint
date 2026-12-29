"use strict";

const JOIN_MAX_CLIPS = 500;
const JOIN_MAX_MIN = 240;
const JOIN_ICON = '<svg viewBox="0 0 24 24"><rect x="2.500" y="6" width="7.500" height="12" rx="1.500"/><rect x="14" y="6" width="7.500" height="12" rx="1.500"/><path d="M10 12h4"/></svg>';
const joinPending = [];
let joinPendingTimer = 0;

function joinProjectOf(id) {
  if (id == null || typeof S === "undefined" || !Array.isArray(S.projects)) return null;
  return S.projects.find((p) => p && p.id === id) || null;
}

function clipById(id) {
  if (id == null) return null;
  const lib = typeof S !== "undefined" && Array.isArray(S.clips) ? S.clips.find((c) => c.id === id) : null;
  if (lib) return lib;
  const p = joinProjectOf(id);
  return p && p.clip && p.clip.id === id ? p.clip : null;
}

function joinKeepDraft(clip) {
  if (!clip || clip.id == null) return;
  const p = joinProjectOf(clip.id);
  if (p) p.clip = clip;
  if (typeof S !== "undefined" && Array.isArray(S.clips)) {
    const i = S.clips.findIndex((c) => c.id === clip.id);
    if (i >= 0) S.clips.splice(i, 1);
  }
}

function joinMenuItem(clips) {
  if (!Array.isArray(clips) || clips.length < 2) return "";
  const secs = clips.reduce((s, c) => s + (+c.duration || 0), 0);
  const why = clips.length > JOIN_MAX_CLIPS ? t("At most {n} clips can be edited together", { n: JOIN_MAX_CLIPS })
    : secs > JOIN_MAX_MIN * 60 ? t("At most {n} minutes of clips can be edited together", { n: JOIN_MAX_MIN }) : "";
  const tip = t("Opens the clips in the editor as a new project, in the order you selected them.");
  if (why) {
    return `<button data-m="join" disabled aria-disabled="true" title="${esc(why)}" style="opacity:.5;cursor:default">${JOIN_ICON}<span>${esc(t("Edit together"))}</span></button><div class="menu-hint">${esc(why)}</div>`;
  }
  return `<button data-m="join" data-arg="" title="${esc(tip)}" data-sfx="launch">${JOIN_ICON}<span>${esc(t("Edit together"))}</span></button>`;
}

function joinError(e) {
  const msg = String(e?.message ?? e).trim();
  let m = /The video file of "(.*)" is missing/.exec(msg);
  if (m) return t('The video file of "{title}" is missing', { title: m[1] });
  m = /^"(.*)" has no picture/.exec(msg);
  if (m) return t('"{title}" has no picture', { title: m[1] });
  m = /project takes at most (\d+) clips/i.exec(msg);
  if (m) return t("A project takes at most {n} clips", { n: +m[1] });
  m = /at most (\d+) clips/i.exec(msg);
  if (m) return t("At most {n} clips can be edited together", { n: +m[1] });
  m = /at most (\d+) minutes/i.exec(msg);
  if (m) return t("At most {n} minutes of clips can be edited together", { n: +m[1] });
  return t(msg);
}

async function joinClips(ids) {
  ids = [...new Set(ids)];
  try {
    const p = await invoke("join_clips", { ids });
    projUpsert(p);
    projRefreshUI();
    sfx("success");
    joinPending.push(p.id);
    if (joinBusy()) flash(t("The clips are ready for the editor. They open when you close what is open now."));
    joinOpenPending();
  } catch (e) {
    flash(joinError(e), true);
  }
}

function joinBusy() {
  if (typeof S === "undefined") return true;
  if (S.open || !$("#modal").hidden || !$("#confirm").hidden) return true;
  return !!document.querySelector(".bug-dlg, .wn-dlg");
}

function joinOpenPending() {
  clearTimeout(joinPendingTimer);
  joinPendingTimer = 0;
  while (joinPending.length && !joinProjectOf(joinPending[0])) joinPending.shift();
  if (!joinPending.length) return;
  if (joinBusy()) { joinPendingTimer = setTimeout(joinOpenPending, 500); return; }
  const id = joinPending.shift();
  if (typeof projOpen === "function") projOpen(id); else openClip(id);
  if (joinPending.length) joinPendingTimer = setTimeout(joinOpenPending, 500);
}

function joinDraftExported(meta) {
  if (!meta || meta.draft || typeof S === "undefined") return;
  const p = joinProjectOf(S.open);
  if (p && meta.id !== S.open) p.exported = true;
}
