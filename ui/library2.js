"use strict";

function libLineInfo(row) {
  const kids = [...row.children].filter((el) => !el.hidden && !el.classList.contains("sp") && el.offsetWidth > 0);
  if (!kids.length) return { first: 0, one: true };
  const top = Math.min(...kids.map((el) => el.offsetTop));
  const first = kids.filter((el) => el.offsetTop - top < 8).length;
  return { first, one: first === kids.length };
}

function libMoreText(more, open, n) {
  const span = more.querySelector("span") || more;
  span.textContent = open ? t("Show fewer") : t("{n} more", { n });
}

function libFitRow(row) {
  const open = row.classList.contains("open");
  const chips = [...row.querySelectorAll("[data-fit]")];
  const more = row.querySelector("[data-fit-more]");
  row.classList.remove("tight");
  for (const c of chips) c.hidden = false;
  if (!more) return;
  more.hidden = true;
  const all = libLineInfo(row).one;
  if (open) {
    libMoreText(more, true, 0);
    more.hidden = all;
    return;
  }
  if (all) return;
  more.hidden = false;
  const active = chips.find((c) => c.classList.contains("active"));
  libMoreText(more, false, chips.length);
  const gap = parseFloat(getComputedStyle(row).columnGap) || 6;
  const room = row.clientWidth;
  const fixed = [...row.children].filter((el) => !el.hasAttribute("data-fit") && !el.classList.contains("sp") && el.offsetWidth > 0);
  let used = fixed.reduce((s, el) => s + el.offsetWidth + gap, 0);
  if (active) used += active.offsetWidth + gap;
  const keep = new Set(active ? [active] : []);
  for (const c of chips) {
    if (c === active) continue;
    const w = c.offsetWidth + gap;
    if (used + w > room) break;
    used += w;
    keep.add(c);
  }
  const apply = () => {
    let n = 0;
    for (const c of chips) { c.hidden = !keep.has(c); if (c.hidden) n++; }
    libMoreText(more, false, n);
    return n;
  };
  apply();
  for (let guard = chips.length; guard > 0 && !libLineInfo(row).one; guard--) {
    const last = [...keep].filter((c) => c !== active).pop();
    if (!last) break;
    keep.delete(last);
    apply();
  }
  if (!libLineInfo(row).one) row.classList.add("tight");
}

function gridCardSize(root = document.getElementById("view")) {
  for (const grid of root ? root.querySelectorAll(".grid") : []) {
    const h = grid.firstElementChild?.getBoundingClientRect().height || 0;
    const px = h.toFixed(2) + "px";
    if (h > 0 && grid.style.getPropertyValue("--card-h") !== px) grid.style.setProperty("--card-h", px);
  }
}

const CARDS_ALL_DRAWN = 80;
const CARDS_FILL_SCREENS = 2;
const CARDS_KEEP_SCREENS = 4;
let cardsDrawnAt = 0;

const cardShellHtml = (c) => `<article class="card shell${S.sel.has(c.id) ? " sel" : ""}${sessClip(c) ? " sess" : ""}" data-clip="${esc(c.id)}" aria-label="${esc(c.title)}" data-hover></article>`;

function gridCardsHtml(list) {
  if (list.length <= CARDS_ALL_DRAWN) return list.map(cardHtml).join("");
  for (const c of list) if (!c.thumb && !c.draft) thumbAsk(c.id);
  return cardHtml(list[0]) + list.slice(1).map(cardShellHtml).join("");
}

function cardDraw(el, clip) {
  if (!el.classList.contains("shell") || !clip) return el;
  const box = document.createElement("template");
  box.innerHTML = cardHtml(clip);
  el.replaceChildren(...box.content.firstElementChild.childNodes);
  el.classList.remove("shell");
  el.removeAttribute("aria-label");
  return el;
}

function cardEmpty(el, clip) {
  if (el.classList.contains("shell") || el.contains(document.activeElement)) return;
  el.replaceChildren();
  el.classList.add("shell");
  if (clip) el.setAttribute("aria-label", clip.title);
}

function gridFirstBelow(cards, y) {
  let lo = 0, hi = cards.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cards[mid].getBoundingClientRect().bottom < y) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function gridDrawNear(view = document.getElementById("view")) {
  const grid = typeof isLib === "function" && isLib() ? view?.querySelector(".grid") : null;
  if (!grid || grid.childElementCount <= CARDS_ALL_DRAWN) return;
  const cards = grid.children, { top, height } = view.getBoundingClientRect();
  const from = gridFirstBelow(cards, top - CARDS_FILL_SCREENS * height), to = gridFirstBelow(cards, top + (1 + CARDS_FILL_SCREENS) * height);
  const keepFrom = gridFirstBelow(cards, top - CARDS_KEEP_SCREENS * height), keepTo = gridFirstBelow(cards, top + (1 + CARDS_KEEP_SCREENS) * height);
  const clips = new Map(S.clips.map((c) => [c.id, c]));
  for (let i = 1; i < cards.length; i++) {
    const clip = () => clips.get(cards[i].dataset.clip);
    if (i >= from && i <= to) cardDraw(cards[i], clip());
    else if (i < keepFrom || i > keepTo) cardEmpty(cards[i], clip());
  }
  cardsDrawnAt = view.scrollTop;
}

document.getElementById("view")?.addEventListener("scroll", (e) => {
  const view = e.currentTarget;
  if (Math.abs(view.scrollTop - cardsDrawnAt) > view.clientHeight / 2) gridDrawNear(view);
}, { passive: true });

function libFitRows() {
  for (const row of document.querySelectorAll("#view .chiprow")) libFitRow(row);
}

(() => {
  let queued = false;
  const again = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; libFitRows(); gridCardSize(); gridDrawNear(); });
  };
  window.addEventListener("resize", again);
  if (typeof ResizeObserver === "function") {
    let last = 0;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width || 0);
      if (w !== last) { last = w; again(); }
    });
    const watch = () => { const v = document.getElementById("view"); if (v) ro.observe(v); else setTimeout(watch, 200); };
    watch();
  }
})();

function libTrailHtml(folder, game, mainLabel) {
  if (folder === null && (game === "all" || !game)) return "";
  const steps = [{ step: "all", label: t("All clips") }];
  if (folder !== null) steps.push({ step: "folder", label: folder === "" ? mainLabel : folder });
  if (game && game !== "all") steps.push({ step: "game", label: game });
  const sep = `<span class="lib-trail-sep" aria-hidden="true">›</span>`;
  return `<nav class="lib-trail" aria-label="${esc(t("Where you are"))}">${steps.map((s, i) => {
    const here = i === steps.length - 1;
    return `<button class="lib-trail-step${here ? " here" : ""}" data-act="trail" data-step="${s.step}"${here ? ' aria-current="location"' : ""} title="${esc(s.label)}">${esc(s.label)}</button>`;
  }).join(sep)}</nav>`;
}
