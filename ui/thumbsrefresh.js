"use strict";

function thrKeyAction(e, ctx) {
  if (!e || e.code !== "F5" || e.altKey || e.shiftKey || e.metaKey || e.repeat) return null;
  if (!ctx || !ctx.library || ctx.open || ctx.inField) return null;
  return e.ctrlKey ? "all" : "missing";
}

function thrReason(x) {
  const s = String(x || "");
  const m = /^ffmpeg could not read the video: (.*)$/.exec(s);
  if (m) return t("ffmpeg could not read the video: {error}", { error: m[1] });
  const w = /^the file did not answer within (\d+) s$/.exec(s);
  if (w) return t("the file did not answer within {n} s", { n: +w[1] });
  return t(s);
}

const THR_REASON_MAX = 140;

function thrShort(s) {
  s = String(s || "");
  return s.length > THR_REASON_MAX ? s.slice(0, THR_REASON_MAX - 1).trimEnd() + "…" : s;
}

function thrResultText(r) {
  if (!r) return "";
  const made = +r.made || 0, failed = +r.failed || 0;
  if (r.cancelled) return t("Thumbnails: stopped, {made} made.", { made });
  if (!failed) return made === 1 ? t("Thumbnails: 1 made.") : t("Thumbnails: {made} made.", { made });
  const reasons = Array.isArray(r.reasons) ? r.reasons : [];
  let text = t("Thumbnails: {made} made, {failed} failed.", { made, failed });
  if (reasons.length) text += " " + t("Most often: {reason}.", { reason: `${thrShort(thrReason(reasons[0][0]))} (${reasons[0][1]})` });
  const others = reasons.length - 1;
  if (others === 1) text += " " + t("1 other reason.");
  else if (others > 1) text += " " + t("{n} other reasons.", { n: others });
  return text;
}

function thrDetails(r) {
  if (!r) return "";
  const reasons = Array.isArray(r.reasons) ? r.reasons : [];
  const head = `Thumbnails: ${+r.made || 0} made, ${+r.failed || 0} failed of ${+r.total || 0}`;
  return [head, ...reasons.map(([x, n]) => `${n} x ${x}`), "Each file is listed in glint.log (thumbnails refresh: ...)."].join("\n");
}

async function thrStart(what) {
  const all = what === "all";
  try {
    const r = await invoke("thumbs_refresh", { all });
    const n = +(r && r.count) || 0;
    if (!n) return flash(all ? t("There are no clips to make thumbnails for.") : t("No thumbnails are missing."));
    if (r.job && typeof jobsSet === "function" && Array.isArray(jobsList) && !jobsList.some((j) => j.id === r.job.id)) jobsSet([...jobsList, r.job]);
    flash(n === 1 ? t("Making 1 thumbnail…") : t("Making {n} thumbnails…", { n }));
  } catch (e) {
    fail(e);
  }
}

function thrDone(r) {
  const text = thrResultText(r);
  if (!r || !(+r.failed > 0) || r.cancelled) return flash(text);
  const el = document.getElementById("confirm");
  if (!el || !el.hidden) return flash(text, true);
  el.innerHTML = `<div class="confirm-box"><p class="thr-text">${esc(text)}</p><div class="confirm-row"><button class="btn" data-c="copy">${esc(t("Copy details"))}</button><button class="btn" data-c="log">${esc(t("Show the log"))}</button><button class="btn primary" data-c="ok">${esc(t("OK"))}</button></div></div>`;
  el.hidden = false;
  const done = (log) => {
    el.hidden = true; el.innerHTML = ""; el.onclick = null; askKey = null;
    if (log) { if (typeof projExpShowLog === "function") projExpShowLog(); else if (typeof bugOpen === "function") bugOpen(); }
  };
  askKey = (e) => { if (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Escape") done(false); };
  el.onclick = (e) => {
    const b = e.target.closest("[data-c]");
    if (b && b.dataset.c === "copy") {
      Promise.resolve(typeof copyText === "function" ? copyText(thrDetails(r)) : navigator.clipboard.writeText(thrDetails(r))).then(() => flash(t("Copied")), () => {});
      return;
    }
    if (b) done(b.dataset.c === "log"); else if (e.target === el) done(false);
  };
}

if (typeof window !== "undefined" && window.__TAURI__) {
  window.__TAURI__.event?.listen?.("thumbs-done", ({ payload }) => { try { thrDone(payload); } catch (e) { console.error("Glint: thumbs-done failed", e); } });
}
