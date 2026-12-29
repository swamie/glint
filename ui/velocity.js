const VEL_PRESETS = [
  ["hit", (a, b, u) => { const d = Math.min(0.35, (b - a) / 6), h = Math.min(0.25, (b - a) / 8); return [{ t: a, s: 2 }, { t: u - h - d, s: 2 }, { t: u - h, s: 0.5 }, { t: u + h, s: 0.5 }, { t: u + h + d, s: 2 }, { t: b, s: 2 }]; }],
  ["burst", (a, b, u) => { const d = Math.min(0.35, (b - a) / 6), h = Math.min(0.4, (b - a) / 6); return [{ t: a, s: 1 }, { t: u - h - d, s: 1 }, { t: u - h, s: 3 }, { t: u + h, s: 3 }, { t: u + h + d, s: 1 }, { t: b, s: 1 }]; }],
  ["up", (a, b) => [{ t: a, s: 0.5 }, { t: b, s: 2 }]],
  ["down", (a, b) => [{ t: a, s: 2 }, { t: b, s: 0.5 }]],
  ["dip", (a, b) => { const q = (b - a) / 4; return [{ t: a, s: 1.5 }, { t: a + q, s: 1.5 }, { t: a + 1.6 * q, s: 0.5 }, { t: b - 1.6 * q, s: 0.5 }, { t: b - q, s: 1.5 }, { t: b, s: 1.5 }]; }],
];
const VEL_ICONS = { hit: "M3 6c4 0 5 12 9 12s5-12 9-12M12 3v2", burst: "M3 18c4 0 5-12 9-12s5 12 9 12M12 19v2", up: "M3 18 21 6M15 6h6v6", down: "M3 6l18 12M15 18h6v-6", dip: "M3 7h4l3 10h4l3-10h4" };
const velName = (k) => ({ hit: t("Slow-mo hit"), burst: t("Speed burst"), up: t("Ramp up"), down: t("Ramp down"), dip: t("Slow-mo middle") })[k] || k;
const velTip = (k) => ({
  hit: t("Fast, then slow motion around the playhead, then fast again."),
  burst: t("Normal speed with a short rush of speed around the playhead."),
  up: t("Starts in slow motion and speeds up to the end of the clip."),
  down: t("Starts fast and slows down to slow motion by the end of the clip."),
  dip: t("Slow motion in the middle of the clip, faster at both ends."),
})[k] || "";
function velPresetKeys(key, a, b, u) {
  const p = VEL_PRESETS.find((x) => x[0] === key);
  if (!p || !(b - a > 0.1)) return null;
  const mid = Math.min(b - (b - a) * 0.15, Math.max(a + (b - a) * 0.15, Number.isFinite(u) ? u : (a + b) / 2));
  const out = [];
  for (const k of p[1](a, b, mid)) {
    const tt = Math.min(b, Math.max(a, k.t));
    if (out.length && tt - out[out.length - 1].t < 0.03) out[out.length - 1].s = k.s; else out.push({ t: tt, s: k.s });
  }
  return out;
}

function velMount(root, c, P) {
  const pane = root.querySelector(".v-edit");
  if (!pane) return null;
  const sec = document.createElement("section");
  sec.className = "e-sec e-fx e-fx-vel";
  pane.insertBefore(sec, pane.querySelector(".e-fx-adj")?.nextSibling || pane.querySelector(".e-export"));
  const st = { dead: false, html: null };
  const m = () => P.model;

  function piece() {
    const mm = m();
    if (!mm || typeof emPieceList !== "function") return null;
    const L = emPieceList(mm);
    let idx = [];
    try { idx = P.tl?.velPieces?.() || []; } catch { idx = []; }
    let i = idx.length ? idx[0] : -1;
    if (i < 0) { const now = P.time(); i = L.findIndex((p) => !p.gap && now >= p.at - 1e-6 && now < p.at + p.len - 1e-6); }
    const p = L[i];
    return p && !p.gap ? { ...p, i } : null;
  }
  function headSrc(p) {
    const now = P.time();
    return now >= p.at - 1e-6 && now <= p.at + p.len + 1e-6 ? emPartSrcAt(p, now - p.at) : p.src + p.flen / 2;
  }
  const lineOn = () => { try { return !!P.tl?.velLine?.(); } catch { return false; } };
  function apply(p, keys, flat) {
    let ok = false;
    try { ok = !!P.tl?.setPieceVel?.(p.i, keys, flat); } catch (e) { console.error("Glint: velocity", e); }
    st.html = null;
    render();
    return ok;
  }

  function render() {
    if (st.dead) return;
    const mm = m(), p = mm && P.editing ? piece() : null, on = lineOn();
    let html = `<div class="e-title">${esc(t("Velocity"))}</div>`;
    if (!mm) html += `<div class="small">${esc(t("Loading…"))}</div>`;
    else {
      html += `<div class="small">${esc(t("The green line is the clip's speed: up is faster, down is slower. Double-click it to add a point."))}</div>
        <div class="fx-btns"><button type="button" class="btn sm${on ? " on" : ""}" data-vel-act="line" aria-pressed="${on}" title="${esc(t("Also on clips with no points"))}">${esc(t("Speed line on every clip"))}</button></div>`;
      if (!p) html += `<div class="small">${esc(t("Select a clip on the video row, or put the playhead on one."))}</div>`;
      else {
        const has = !!p.vel;
        html += `<div class="fx-presets fx-tiles" role="group" aria-label="${esc(t("Velocity presets"))}">${VEL_PRESETS.map(([key]) => `<button type="button" class="fx-chip fx-tile" data-vel-preset="${key}" title="${esc(velTip(key))}"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${VEL_ICONS[key] || ""}"/></svg></i><span>${esc(velName(key))}</span></button>`).join("")}</div>
        <div class="fx-btns"><button type="button" class="btn sm" data-vel-act="off"${has ? "" : " disabled"}>${esc(t("Remove velocity"))}</button></div>
        <div class="small vel-note">${esc(t("Clip length {len}", { len: `${p.len.toFixed(2)} ${t("s")}` }))}${has ? ` · ${esc(t("average {x}x", { x: p.speed.toFixed(2) }))}` : ""}</div>`;
      }
    }
    if (html !== st.html) { st.html = html; sec.innerHTML = html; }
  }

  sec.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-vel-preset]"), btn = e.target.closest("[data-vel-act]");
    if (btn?.dataset.velAct === "line") { try { P.tl?.velLine?.(!lineOn()); } catch (err) { console.error("Glint: velocity", err); } st.html = null; return render(); }
    const p = piece();
    if (!p) return;
    if (chip) {
      const keys = velPresetKeys(chip.dataset.velPreset, p.src, p.src + p.flen, headSrc(p));
      if (!keys || !apply(p, keys)) flash(t("This clip is too short for that."));
      return;
    }
    if (btn?.dataset.velAct === "off") apply(p, null, Math.round(p.speed * 100) / 100);
  });
  sec.addEventListener("mousedown", (e) => { if (e.target.closest("button")) e.preventDefault(); });

  render();
  return {
    sync() { render(); },
    setEdit() { st.html = null; render(); },
    destroy() { st.dead = true; sec.remove(); },
  };
}

if (typeof module !== "undefined" && module.exports) module.exports = { VEL_PRESETS, velPresetKeys };
