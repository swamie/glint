// The Changelog window: its name, the rail and its nodes, opening and closing, colors that follow the theme and can be read.
// On the preview (ui/mock.js), in a headless browser:
//   node tools/changelog-test.js
"use strict";
const fs = require("fs");
const http = require("http");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => { res.writeHead(err ? 404 : 200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }); res.end(data); });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra !== "" ? ` (${extra})` : ""}`); };
const errors = [];

async function open(browser, { width = 1280, height = 800, language = "", reducedMotion = "no-preference", seen = "99.0.0" } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(([language, seen]) => {
    localStorage.setItem("glint.tour", "done");
    localStorage.setItem("glint.seenVersion", seen);
    if (language) localStorage.setItem("mock.settings", JSON.stringify({ language }));
  }, [language, seen]);
  await page.goto(`http://127.0.0.1:${server.address().port}/ui/index.html`);
  await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && S.clips?.length && PLUG.ready);
  if (seen === "99.0.0") await page.evaluate(() => { if (document.querySelector(".wn-dlg")) wnClose(); document.querySelectorAll(".tour, .poll-card").forEach((el) => el.remove()); });
  return page;
}

const sameColor = ([r, g, b], [x, y, z]) => Math.abs(r - x) + Math.abs(g - y) + Math.abs(b - z) < 4;

/** Runs in the page. The colors of the window's parts, and every text in it with its contrast on what lies under it. */
const look = () => {
  const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const color = (css) => { g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = css; g.fillRect(0, 0, 1, 1); const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data; return [r, gr, b, a / 255]; };
  const over = (c, under) => under.map((x, i) => c[i] * c[3] + x * (1 - c[3]));
  const ground = (el) => {
    if (!el) return [0, 0, 0];
    const cs = getComputedStyle(el), own = color(cs.backgroundColor);
    let at = own[3] >= 1 ? own.slice(0, 3) : over(own, ground(el.parentElement));
    for (const stop of (cs.backgroundImage.match(/(?:rgba?|oklab|oklch|color)\([^()]*\)/g) || []).map(color).reverse()) at = over(stop, at);
    return at;
  };
  const lum = (c) => c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const box = document.querySelector(".wn-box"), style = getComputedStyle(document.documentElement);
  const texts = [];
  for (const el of box.querySelectorAll("*")) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || !el.checkVisibility()) continue;
    const at = ground(el), ink = over(color(getComputedStyle(el).color), at);
    texts.push({ c: contrast(ink, at), what: `${el.className || el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 24)}"` });
  }
  const css = (sel, prop) => { const el = box.querySelector(sel); return el ? color(getComputedStyle(el)[prop]).slice(0, 3) : null; };
  return {
    texts,
    ground: ground(box), accent: color(style.getPropertyValue("--accent")).slice(0, 3), isDark: lum(ground(box)) < 0.18,
    latest: css(".wn-rel:first-child .wn-node", "backgroundColor"), opened: css(".wn-rel:not(:first-child)[open] .wn-node", "borderTopColor"),
    closed: css(".wn-rel:not(:first-child):not([open]) .wn-node", "borderTopColor"), closedFill: getComputedStyle(box.querySelector(".wn-rel:not(:first-child):not([open]) .wn-node")).backgroundColor,
    new: css(".wn-grp-new .wn-lab", "color"), improved: css(".wn-grp-better .wn-lab", "color"), fixed: css(".wn-grp-fixed .wn-lab", "color"),
  };
};

const DESIGN = { light: { improved: [27, 122, 94], fixed: [85, 99, 125] }, dark: { improved: [78, 196, 155], fixed: [146, 166, 204] } };
const luminance = (color) => color.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** New has the theme's accent, the others the design's color: exactly where it can be read on this ground, else one close to it. */
const labelsAre = (seen, set) => Object.entries({ new: seen.accent, ...DESIGN[set] }).every(([kind, color]) => (contrast(color, seen.ground) >= 4.5 ? sameColor(seen[kind], color) : seen[kind].every((v, i) => Math.abs(v - color[i]) < 40)));

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  let page = await open(browser);
  const E = (fn, arg) => page.evaluate(fn, arg);

  await E(() => goPage("settings", "program"));
  const button = page.locator('#view [data-act="whats-new"]');
  check("the button in Settings is called Changelog", (await button.innerText()) === "Changelog");
  await button.click();
  await page.waitForSelector(".wn-dlg");
  check("so is the window", (await page.locator("#wn-title").innerText()) === "Changelog" && !/What's new/.test(await page.locator(".wn-head").innerText()));
  check("the head has Check for updates and Close", await E(() => !!document.querySelector(".wn-head .wn-upd-check")?.checkVisibility() && !!document.querySelector('.wn-head .wn-x[aria-label="Close"]')));

  const count = await page.locator(".wn-rel").count();
  check("the newest release is the only open one", await E(() => [...document.querySelectorAll(".wn-rel")].map((r) => r.open).join() === ["true", ...Array(document.querySelectorAll(".wn-rel").length - 1).fill("false")].join()), `${count} releases`);
  check("Latest is on the newest release only", await E(() => document.querySelectorAll(".wn-latest").length === 1 && !!document.querySelector(".wn-rel:first-child .wn-latest")) && (await page.locator(".wn-latest").innerText()) === "Latest");
  const labels = await E(() => [...new Set([...document.querySelectorAll(".wn-lab")].map((l) => l.textContent))]);
  check("the sections are New, Improved and Fixed", labels.slice().sort().join() === "Fixed,Improved,New", labels.join());
  check("the lists have no markers", await E(() => [...document.querySelectorAll(".wn-grp ul")].every((ul) => getComputedStyle(ul).listStyleType === "none" && getComputedStyle(ul).paddingLeft === "0px") && getComputedStyle(document.querySelector(".wn-lab"), "::before").content === "none"));
  check("a title and its text are one paragraph", await E(() => { const b = document.querySelector(".wn-ttl"); return getComputedStyle(b).display === "inline" && b.parentElement.matches(".wn-txt") && b.parentElement.textContent.length > b.textContent.length; }));
  check("the window is 490 wide with 12px corners", await E(() => { const b = document.querySelector(".wn-box"); return b.getBoundingClientRect().width === 490 && getComputedStyle(b).borderRadius === "12px"; }));

  const second = page.locator(".wn-rel:nth-child(2) > summary");
  let seen = await E(look);
  check("the latest node is filled with the accent, a closed one is a gray ring", sameColor(seen.latest, seen.accent) && !sameColor(seen.closed, seen.accent) && seen.closedFill === "rgba(0, 0, 0, 0)", `${seen.latest} ${seen.closed}`);
  check("a closed release shows its preview on one line", await E(() => { const s = document.querySelector(".wn-rel:nth-child(2) .wn-sum"), cs = getComputedStyle(s); return s.checkVisibility() && cs.whiteSpace === "nowrap" && cs.textOverflow === "ellipsis" && s.textContent.trim().length > 0; }));
  await second.click();
  seen = await E(look);
  check("a click opens a release, and its node becomes a ring in the accent", await E(() => document.querySelector(".wn-rel:nth-child(2)").open && !document.querySelector(".wn-rel:nth-child(2) .wn-sum").checkVisibility()) && sameColor(seen.opened, seen.accent));
  check("the first one stays open beside it", await E(() => document.querySelector(".wn-rel").open));
  await second.click();
  check("a second click closes it", await E(() => !document.querySelector(".wn-rel:nth-child(2)").open));
  await second.focus();
  await page.keyboard.press("Enter");
  const byEnter = await E(() => document.querySelector(".wn-rel:nth-child(2)").open);
  await page.keyboard.press("Space");
  check("Enter opens and Space closes the release in focus", byEnter && await E(() => !document.querySelector(".wn-rel:nth-child(2)").open));
  await page.locator(".wn-rel:first-child > summary").click();
  check("the closed latest release may show two lines of preview, and keeps its filled node", await E(() => getComputedStyle(document.querySelector(".wn-rel:first-child .wn-sum")).whiteSpace === "normal" && getComputedStyle(document.querySelector(".wn-rel:first-child .wn-sum")).webkitLineClamp === "2") && sameColor((await E(look)).latest, seen.accent));
  await page.locator(".wn-rel:first-child > summary").click();

  await page.locator(".wn-x").focus();
  const stops = [];
  for (let i = 0; i < 6; i++) { await page.keyboard.press("Shift+Tab"); stops.push(await E(() => !!document.activeElement.closest(".wn-dlg"))); }
  for (let i = 0; i < 8; i++) { await page.keyboard.press("Tab"); stops.push(await E(() => !!document.activeElement.closest(".wn-dlg"))); }
  check("Tab stays in the window", stops.every(Boolean));

  const rail = await E(() => {
    const rels = [...document.querySelectorAll(".wn-rel")], main = document.querySelector(".wn-main"), gaps = [];
    rels.forEach((rel, i) => {
      const line = getComputedStyle(rel, "::before"), next = rels[i + 1];
      if (!next) { if (line.content !== "none") gaps.push("a rail after the last release"); return; }
      const box = rel.getBoundingClientRect(), node = rel.querySelector(".wn-node").getBoundingClientRect(), nextNode = next.querySelector(".wn-node").getBoundingClientRect();
      const top = box.top + parseFloat(line.top), bottom = box.bottom - parseFloat(line.bottom), x = box.left + parseFloat(line.left);
      if (Math.abs(top - node.bottom - 3) > 0.6 || Math.abs(nextNode.top - bottom - 3) > 0.6 || Math.abs(x + 0.5 - (node.left + node.width / 2)) > 0.6) gaps.push(rel.dataset.ver);
    });
    main.scrollTop = main.scrollHeight;
    const head = document.querySelector(".wn-head").getBoundingClientRect(), box = document.querySelector(".wn-box").getBoundingClientRect(), last = rels.at(-1).getBoundingClientRect();
    const out = { gaps, releases: rels.length, headStays: head.top - box.top < 2, lastShows: last.bottom <= box.bottom && last.bottom > box.top, sideways: main.scrollWidth > main.clientWidth };
    main.scrollTop = 0;
    return out;
  });
  check("the rail runs from every node to the next and ends at the last", rail.releases > 50 && !rail.gaps.length, rail.gaps.slice(0, 5).join(", "));
  check("the head stays in place when the list is at its end", rail.headStays && rail.lastShows && !rail.sideways);

  await E(() => { updInfo = { current: "2.7.1", current_name: "2.1.0", latest: "2.9.0", latest_name: "2.1.3", available: true }; updRender(); });
  check("the update row shows above the list", await E(() => { const row = document.querySelector(".wn-update"), main = document.querySelector(".wn-main"); return !row.hidden && /Update to v2\.1\.3/.test(row.textContent) && row.getBoundingClientRect().bottom <= main.getBoundingClientRect().top + 1; }));
  await E(() => { updInfo = { current: "2.7.1", latest: "2.7.1", available: false }; updRender(); });

  const dark = await E(look);
  await E(() => { S.settings.theme = "morning"; applyGlintTheme("morning", ""); document.querySelector(".wn-rel:nth-child(2)").open = true; });
  const light = await E(look);
  check("the window takes the colors of a new theme while it is open", dark.isDark && !light.isDark && !sameColor(dark.accent, light.accent) && sameColor(light.latest, light.accent) && sameColor(light.opened, light.accent) && !sameColor(dark.ground, light.ground), `${light.ground} ${light.accent}`);
  check("New has the theme's main color, Improved and Fixed keep their own, lighter on a dark theme", labelsAre(dark, "dark") && labelsAre(light, "light"), `${dark.new} | ${light.new}`);

  await E(() => document.querySelectorAll(".wn-rel").forEach((rel, i) => { rel.open = i % 2 === 0; }));
  for (const theme of await E(() => GLINT_THEMES.map((theme) => theme.id))) {
    await E((id) => { S.settings.theme = id; applyGlintTheme(id, ""); }, theme);
    const now = await E(look), low = now.texts.filter((text) => text.c < 4.5);
    check(`${theme}: every text in the window has a contrast of 4.5 or more`, now.texts.length > 200 && !low.length && sameColor(now.latest, now.accent) && labelsAre(now, now.isDark ? "dark" : "light"), low.map((text) => `${text.what} ${text.c.toFixed(2)}`).slice(0, 4).join(", "));
  }

  await page.keyboard.press("Escape");
  check("Esc closes the window", await E(() => !document.querySelector(".wn-dlg")));
  await page.context().close();

  for (const language of ["en", "el", "ko"]) {
    page = await open(browser, { width: 340, height: 420, language, reducedMotion: "reduce" });
    await page.evaluate(() => { wnOpen(); document.querySelectorAll(".wn-rel").forEach((rel, i) => { rel.open = i < 3; }); });
    const fit = await page.evaluate(() => {
      const box = document.querySelector(".wn-box").getBoundingClientRect(), main = document.querySelector(".wn-main"), head = document.querySelector(".wn-head");
      const out = [...document.querySelectorAll(".wn-box *")].filter((el) => el.checkVisibility() && (el.getBoundingClientRect().right > box.right + 0.5 || el.getBoundingClientRect().left < box.left - 0.5)).map((el) => el.className || el.tagName);
      return { out, inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, scrolls: main.scrollWidth <= main.clientWidth && head.scrollWidth <= head.clientWidth && document.querySelector("#wn-title").getBoundingClientRect().right <= (document.querySelector(".wn-upd-check").getBoundingClientRect().left || box.right) && main.scrollHeight > main.clientHeight, title: document.querySelector("#wn-title").textContent, still: getComputedStyle(document.querySelector(".wn-chev")).transitionDuration };
    });
    check(`${language}: a narrow window has no text out of the window or sideways scrolling`, fit.inside && fit.scrolls && !fit.out.length, `${fit.title} ${fit.out.slice(0, 4).join(", ")}`);
    if (language === "en") check("with reduced motion the arrow turns at once", fit.still === "0s", fit.still);
    else check(`${language}: the window has its translated name`, fit.title === { el: "Αρχείο αλλαγών", ko: "변경 내역" }[language], fit.title);
    await page.context().close();
  }

  page = await open(browser, { seen: "0.0.1" });
  await page.waitForFunction(() => document.querySelector(".wn-dlg .nt-tag"), null, { timeout: 5000 }).catch(() => {});
  const tags = await page.evaluate(() => ({ version: S.version, open: !!document.querySelector(".wn-dlg"), inNew: document.querySelectorAll(`.wn-rel[data-ver="${S.version}"] .wn-grp-new li > .wn-txt > .nt-tag`).length, items: document.querySelectorAll(`.wn-rel[data-ver="${S.version}"] .wn-grp-new li`).length, all: document.querySelectorAll(".wn-dlg .nt-tag").length }));
  check("after an update the window opens by itself, and what is new in this version wears the New tag", tags.open && tags.items > 0 && tags.inNew === tags.items && tags.all === tags.items, JSON.stringify(tags));
  await page.context().close();

  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
