const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8827;
const shots = process.argv[2] || "";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glint-ovpanel-"));
const video = path.join(tmp, "test.mp4");
execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=60", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-vf", "eq=brightness=-0.32:saturation=0.45", "-t", "20", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mp4": "video/mp4", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = rel === "/__test.mp4" ? video : rel.startsWith("/plugins/") ? path.join(ui, "..", rel) : path.join(ui, rel === "/" ? "index.html" : rel);
  if (file !== video && !file.startsWith(path.dirname(ui))) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    const type = types[path.extname(file)] || "application/octet-stream";
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (r) {
      const a = r[1] ? +r[1] : 0, b = r[2] ? +r[2] : st.size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${a}-${b}/${st.size}`, "Accept-Ranges": "bytes", "Content-Length": b - a + 1 });
      return fs.createReadStream(file, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
    fs.createReadStream(file).pipe(res);
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(async () => {
    localStorage.removeItem("glint.ws");
    localStorage.removeItem("glint.ov.style");
    const c = S.clips.find((x) => x.path === "/__test.mp4");
    openClip(c.id);
    S.player.setEdit(true);
    await S.player.whenModel();
  });
  await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
  await page.evaluate(() => document.querySelector(".viewer").__wsSetTab?.("overlays", false));
  await sleep(300);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name + ".png") }); };
  const P = (fn, arg) => page.evaluate(fn, arg);
  const panel = () => P(() => {
    const q = (s) => document.querySelector(".e-ov " + s);
    return {
      grid: !!q(".ov-ptools"), empty: q(".ov-empty")?.textContent || "", adds: [...document.querySelectorAll(".e-ov .ov-add span")].map((x) => x.textContent),
      kind: q(".ov-hname small:not([hidden])")?.textContent || "", name: q("[data-ov-hname]")?.textContent || "",
      groups: [...document.querySelectorAll(".e-ov .ov-gt")].map((x) => x.textContent), inputs: [...document.querySelectorAll(".e-ov [data-ov-input]")].map((x) => x.dataset.ovInput),
      content: q("[data-ov-text]")?.value ?? null, sel: S.player.ov._st.sel, tlSel: S.player.tl.overlaySelected(), n: S.player.model.overlays.length,
    };
  });

  let s = await panel();
  check("no tool grid in the panel", !s.grid);
  check("nothing selected: the note and six things to add", s.empty === "Select an overlay to edit it" && s.adds.join("|") === "Text|Text mask|Shape|Blur box|Picture, GIF or clip|Color block", JSON.stringify(s));
  check("nothing selected: no settings shown", s.inputs.length === 0 && !s.name);
  const tool = await P(() => { const b = document.querySelector('.ov-tool[data-ov-tool="select"]'), cs = getComputedStyle(b), acc = getComputedStyle(document.querySelector(".viewer")).getPropertyValue("--accent").trim(); const cv = document.createElement("canvas").getContext("2d"); cv.fillStyle = acc; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return { on: b.classList.contains("on"), pressed: b.getAttribute("aria-pressed"), bg: cs.backgroundColor, solid: `rgb(${d[0]}, ${d[1]}, ${d[2]})`, ring: cs.boxShadow !== "none" }; });
  check("the tool in use is marked on the bar, with an outline and not a filled button", tool.on && tool.pressed === "true" && tool.bg !== tool.solid && tool.ring, JSON.stringify(tool));
  await shot("after-1-nothing-selected");

  await page.click('.ov-add[data-ov-new="text"]');
  await sleep(200);
  s = await panel();
  check("Add Text: added, selected on the picture and the timeline", s.n === 1 && !!s.sel && s.tlSel === s.sel, JSON.stringify(s));
  check("text: groups are Content, Timing, Style, Animation in that order", s.groups.join("|") === "Content|Timing|Style|Animation", s.groups.join("|"));
  check("text: only a text's settings", s.inputs.join("|") === "color|font|size|outline" && (await P(() => document.querySelectorAll(".e-ov [data-ov-align]").length)) === 3, s.inputs.join("|"));
  check("the Content box has the focus", await P(() => document.activeElement?.matches("[data-ov-text]")));
  await page.keyboard.type("Nice shot!");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second line");
  await sleep(150);
  s = await panel();
  const text = await P(() => S.player.model.overlays[0].text);
  check("typing in the Content box changes the text as it is typed", text === "Nice shot!\nsecond line", JSON.stringify(text));
  check("the header says Text and shows the first line", s.kind === "Text" && s.name === "Nice shot!", JSON.stringify([s.kind, s.name]));
  await P(() => document.activeElement.blur());
  await sleep(150);
  const size = await P(() => ({ out: document.querySelector('.e-ov [data-ov-input="size"]').parentElement.querySelector("output").textContent, tip: document.querySelector('.e-ov [data-ov-input="size"]').parentElement.title, want: Math.round(S.player.model.overlays[0].size * 720) }));
  check("Size is in pixels of the video's height", size.out === `${size.want} px` && /% of the video height/.test(size.tip), JSON.stringify(size));
  const sw = await P(() => ({ names: [...document.querySelectorAll(".e-ov .ov-sw")].map((b) => b.title), pick: document.querySelector(".e-ov .ov-pick")?.title, icon: !!document.querySelector(".e-ov .ov-pick svg"), outline: document.querySelector(".e-ov .ov-olrow span")?.textContent, prev: !!document.querySelector(".e-ov .ov-olprev") }));
  check("every swatch has its name, the custom one a picker icon", sw.names.join("|") === "White|Black|Red|Orange|Yellow|Green|Blue|Purple" && sw.pick === "Custom color" && sw.icon, JSON.stringify(sw));
  check("Outline, with a sample", sw.outline === "Outline" && sw.prev);
  const order = await P(() => { const top = (sel) => document.querySelector(".e-ov " + sel).getBoundingClientRect().top; return top(".ov-timing") < top('[data-ov-input="color"]'); });
  check("Timing is above Style", order);
  await shot("after-2-text-selected");

  const lb = await P(() => { const r = document.querySelector(".ov-layer").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const tb = await P(() => { const o = S.player.model.overlays[0], st = S.player.ov._st, b = ovTextBox(o, st.W, st.H, ovMeasure); return { x: b.x + b.w / 2, y: b.y + b.h / 2 }; });
  await page.mouse.dblclick(lb.x + tb.x, lb.y + tb.y);
  await sleep(200);
  check("double-click types on the picture", await P(() => !!S.player.ov._st.typing && !document.querySelector(".ov-edit").hidden));
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await sleep(100);
  check("typing on the picture shows in the Content box", await P(() => document.querySelector(".e-ov [data-ov-text]").value) === "Nice shot!\nsecond line!");
  await page.click(".e-ov [data-ov-text]");
  await sleep(200);
  check("the panel's box takes over: the one on the picture closes, the text is kept", await P(() => !S.player.ov._st.typing && document.querySelector(".ov-edit").hidden && S.player.model.overlays[0].text === "Nice shot!\nsecond line!" && document.activeElement.matches("[data-ov-text]")));
  await P(() => document.activeElement.blur());

  await page.keyboard.press("Escape");
  await sleep(150);
  s = await panel();
  check("Esc deselects: back to the note", !s.sel && !s.tlSel && !!s.empty, JSON.stringify(s));
  await page.click('.ov-add[data-ov-new="shape"]');
  await sleep(200);
  s = await panel();
  check("Add Shape: a rectangle, selected, with a shape's settings", s.name === "Rectangle" && s.content === null && s.inputs.join("|") === "color|width|fill" && s.groups.join("|") === "Timing|Style|Animation", JSON.stringify(s));
  await P(() => { const o = S.player.model.overlays[1]; Object.assign(o, { x: 0.55, y: 0.2, w: 0.25, h: 0.3, color: "#ff3b30" }); S.player.edSync("overlay"); });
  await sleep(150);
  await shot("after-3-shape-selected");
  await page.keyboard.press("Escape");
  await page.click('.ov-add[data-ov-new="blur"]');
  await sleep(200);
  s = await panel();
  check("Add Blur box: selected, with a blur box's settings", s.name === "Blur box" && s.inputs.join("|") === "strength|round|soft" && s.groups.join("|") === "Timing|Style|Animation", JSON.stringify(s));
  await P(() => { const o = S.player.model.overlays[2]; Object.assign(o, { x: 0.15, y: 0.55, w: 0.3, h: 0.3 }); S.player.edSync("overlay"); });
  await sleep(150);
  await shot("after-4-blur-box-selected");

  const ids = await P(() => S.player.model.overlays.map((o) => o.id));
  const rows = await P(() => { const r = document.querySelector(".tl-wrap, .timeline, .tl")?.getBoundingClientRect(); return r ? { y: r.y, h: r.height } : null; });
  let picked = null;
  for (let y = 690; y < 860 && picked !== ids[0]; y += 8) { await page.mouse.click(480, y); await sleep(60); picked = await P(() => S.player.ov._st.sel); }
  s = await panel();
  check("a click on the text's block on the timeline selects it on the picture and opens its settings", s.sel === ids[0] && s.tlSel === ids[0] && s.kind === "Text" && s.content !== null, JSON.stringify({ rows, picked, kind: s.kind }));
  await page.mouse.click(lb.x + lb.w * 0.675, lb.y + lb.h * 0.2);
  await sleep(150);
  s = await panel();
  check("a click on the rectangle on the picture selects its block and shows its settings", s.sel === ids[1] && s.tlSel === ids[1] && s.name === "Rectangle", JSON.stringify(s));

  await page.keyboard.down("Shift");
  await page.mouse.click(lb.x + tb.x, lb.y + tb.y);
  await page.keyboard.up("Shift");
  await sleep(200);
  s = await panel();
  const many = await P(() => S.player.tl.overlaySelections());
  check("Shift+click adds to the selection: the header says 2 overlays", many.length === 2 && s.name === "2 overlays" && s.groups.join("|") === "Style" && s.inputs.join("|") === "color", JSON.stringify({ many, s }));
  await shot("after-5-two-selected");
  await page.click('.e-ov .ov-sw[data-ov-color="#34c759"]');
  await sleep(150);
  check("a shared setting changes every selected overlay", await P(() => S.player.model.overlays.slice(0, 2).every((o) => o.color === "#34c759") && S.player.model.overlays.length === 3));
  await page.keyboard.press("Control+z");
  await sleep(150);
  check("and is one undo step", await P(() => S.player.model.overlays[0].color !== "#34c759" && S.player.model.overlays[1].color !== "#34c759"));

  await P((id) => S.player.ov.select(id), ids[1]);
  await sleep(100);
  await page.keyboard.press("Control+d");
  await sleep(200);
  s = await panel();
  check("Ctrl+D duplicates the selected overlay and selects the copy", s.n === 4 && s.sel !== ids[1] && s.name === "Rectangle" && s.tlSel === s.sel, JSON.stringify(s));
  await page.keyboard.press("Delete");
  await sleep(200);
  s = await panel();
  check("Delete removes it", s.n === 3 && !s.sel && !!s.empty, JSON.stringify(s));
  await P((id) => S.player.ov.select(id), ids[0]);
  await sleep(100);
  await page.click('.e-ov [data-ov-act="dup"]');
  await sleep(150);
  check("the header's Duplicate button", (await panel()).n === 4);
  await page.click('.e-ov [data-ov-act="delete"]');
  await sleep(150);
  check("the header's Delete button", (await panel()).n === 3);
  await P((id) => S.player.ov.select(id), ids[0]);
  await sleep(100);
  await page.click('.e-ov [data-ov-act="deselect"]');
  await sleep(150);
  s = await panel();
  check("the header's X deselects", !s.sel && !s.tlSel && !!s.empty);
  check("the overlays are listed while nothing is selected", await P(() => document.querySelectorAll(".e-ov .ov-item").length) === 3);

  await P((id) => { S.player.ov.select(id); }, ids[0]);
  await sleep(100);
  await P(() => { document.querySelector(".e-ov .ov-headwrap").style.width = "240px"; });
  await sleep(100);
  const narrow = await P(() => ({ full: [...document.querySelectorAll(".e-ov .ov-hfull")].every((b) => getComputedStyle(b).display === "none"), more: getComputedStyle(document.querySelector(".e-ov .ov-hmore")).display !== "none", cut: getComputedStyle(document.querySelector("[data-ov-hname]")).textOverflow }));
  check("under 260 px the buttons collapse into a menu", narrow.full && narrow.more && narrow.cut === "ellipsis", JSON.stringify(narrow));
  await page.click(".e-ov .ov-hmore");
  await sleep(150);
  await shot("after-6-narrow-menu");
  await page.click('[data-med="dup"]');
  await sleep(150);
  check("the menu's Duplicate works", (await panel()).n === 4);

  await page.keyboard.press("Escape");
  await page.click('.ov-tool[data-ov-tool="pen"]');
  await sleep(150);
  s = await panel();
  check("a tool picked on the bar: the panel shows that tool's style", s.kind === "Tool" && s.name === "Pen" && s.inputs.join("|") === "color|width" && !s.empty, JSON.stringify(s));
  await page.keyboard.press("Escape");
  await sleep(100);

  const old = [{ id: "a1", kind: "text", from: 1, to: 5, x: 0.2, y: 0.3, text: "old", color: "#ffcc00", size: 0.07, outline: true }, { id: "a2", kind: "blur", from: 0, to: 9, x: 0.1, y: 0.1, w: 0.2, h: 0.2, strength: 0.03 }];
  check("saved items are unchanged by loading", await P((old) => { const flat = (L) => JSON.stringify(L.map((o) => Object.keys(o).sort().map((k) => [k, o[k]]))); return flat(old.map(ovNorm)) === flat(old); }, old));
  check("no errors in the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
