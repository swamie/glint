"use strict";

const SJ = { raf: 0, flash: null, stop: null };

function setJump(i) {
  const view = $("#view");
  const sec = $$("#view .section:not([hidden]) > h2")[i]?.closest(".section");
  if (!view || !sec) return;
  sjCancel();
  const pad = 12;
  const max = view.scrollHeight - view.clientHeight;
  const to = Math.max(0, Math.min(max, view.scrollTop + sec.getBoundingClientRect().top - view.getBoundingClientRect().top - pad));
  const from = view.scrollTop, dist = to - from;
  const flash = () => sjFlash(i);
  if (Math.abs(dist) < 2 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    view.scrollTop = to;
    return flash();
  }
  const dur = Math.min(650, 260 + Math.abs(dist) * 0.35);
  const t0 = performance.now();
  const stop = () => sjCancel();
  view.addEventListener("wheel", stop, { passive: true, once: true });
  view.addEventListener("pointerdown", stop, { once: true });
  window.addEventListener("keydown", stop, { once: true });
  SJ.stop = () => {
    view.removeEventListener("wheel", stop);
    view.removeEventListener("pointerdown", stop);
    window.removeEventListener("keydown", stop);
  };
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    view.scrollTop = from + dist * sjEase(k);
    if (k < 1) { SJ.raf = requestAnimationFrame(step); return; }
    SJ.raf = 0;
    SJ.stop?.(); SJ.stop = null;
    flash();
  };
  SJ.raf = requestAnimationFrame(step);
}

function sjCancel() {
  if (SJ.raf) cancelAnimationFrame(SJ.raf);
  SJ.raf = 0;
  SJ.stop?.(); SJ.stop = null;
}

const SJ_FLASH_MS = 1600;

function sjFlash(i) {
  SJ.flash = { i, t0: performance.now() };
  sjFlashApply();
}

function sjFlashApply() {
  const f = SJ.flash;
  if (!f) return;
  const gone = performance.now() - f.t0;
  for (const el of $$("#view .section.sj-flash")) el.classList.remove("sj-flash");
  if (gone >= SJ_FLASH_MS || !inSettings()) { SJ.flash = null; return; }
  const sec = $$("#view .section:not([hidden]) > h2")[f.i]?.closest(".section");
  if (!sec) return;
  sec.style.setProperty("--sj-c", sjOutlineColor(sec));
  sec.style.animationDelay = `-${Math.round(gone)}ms`;
  void sec.offsetWidth;
  sec.classList.add("sj-flash");
  clearTimeout(f.timer);
  f.timer = setTimeout(() => {
    sec.classList.remove("sj-flash");
    sec.style.removeProperty("--sj-c");
    sec.style.animationDelay = "";
    if (SJ.flash === f) SJ.flash = null;
  }, SJ_FLASH_MS - gone + 50);
}

function sjOutlineColor(sec) {
  const card = glintBackdrop(sec);
  const page = glintBackdrop(sec.parentElement || document.body);
  const cs = getComputedStyle(sec);
  const score = (hex) => Math.min(glintContrast(hex, card), glintContrast(hex, page));
  const theme = ["--accent", "--accent-2", "--text"].map((v) => glintOver(glintCssColor(cs.getPropertyValue(v)), card));
  return theme.find((hex) => score(hex) >= 3) || (score("#ffffff") >= score("#000000") ? "#ffffff" : "#000000");
}

function sjEase(k) { return k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2; }
