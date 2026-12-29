"use strict";

const NB_ZONE = 20;
const nbHasArrows = (el) => el instanceof HTMLInputElement && el.type === "number" && !el.disabled && !el.readOnly && !el.hasAttribute("data-native") && !el.closest(".cpk");
function nbDir(rect, x, y) {
  if (x < rect.right - NB_ZONE || x > rect.right || y < rect.top || y > rect.bottom) return 0;
  return y < rect.top + rect.height / 2 ? 1 : -1;
}
function nbStep(el, dir) {
  const before = el.value;
  try {
    if (el.value === "") el.value = el.min !== "" ? el.min : "0";
    else if (dir > 0) el.stepUp();
    else el.stepDown();
  } catch { return false; }
  if (el.value === before) return false;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

if (typeof document !== "undefined") {
  let held = null;
  const release = () => {
    if (!held) return;
    clearTimeout(held.timer);
    clearInterval(held.timer);
    const h = held;
    held = null;
    if (h.changed) h.el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  document.addEventListener("pointerdown", (e) => {
    const el = e.target;
    if (e.button !== 0 || !nbHasArrows(el)) return;
    const dir = nbDir(el.getBoundingClientRect(), e.clientX, e.clientY);
    if (!dir) return;
    e.preventDefault();
    el.focus();
    release();
    held = { el, dir, changed: nbStep(el, dir), timer: 0 };
    held.timer = setTimeout(() => {
      if (!held) return;
      held.timer = setInterval(() => { if (held && nbStep(held.el, held.dir)) held.changed = true; }, 60);
    }, 380);
  }, true);
  for (const ev of ["pointerup", "pointercancel", "blur"]) window.addEventListener(ev, release, true);
  document.addEventListener("pointermove", (e) => {
    const el = e.target;
    if (!nbHasArrows(el)) return;
    const on = nbDir(el.getBoundingClientRect(), e.clientX, e.clientY) !== 0;
    if (el.classList.contains("nb-arrow") !== on) el.classList.toggle("nb-arrow", on);
  }, true);
}
