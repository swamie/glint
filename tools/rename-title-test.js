// Renaming a clip or a project in the editor's top bar, in a headless browser on the preview (ui/mock.js):
//   node tools/rename-title-test.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ui = path.join(__dirname, "..", "ui");
const PORT = 8837;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ui, rel === "/" ? "index.html" : rel);
  if (!file.startsWith(ui)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, body) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  });
});

let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => typeof S !== "undefined" && S.settings && S.clips?.length);
  await page.evaluate(() => {
    const core = window.__TAURI__.core, inv = core.invoke.bind(core);
    window.__renames = [];
    core.invoke = async (cmd, args) => {
      if (/^rename_(clip|project)$/.test(cmd)) {
        window.__renames.push([cmd, args.title ?? args.name]);
        if (window.__refuse) throw "The file is open in another program";
        if (window.__slow) await new Promise((r) => setTimeout(r, window.__slow));
        const got = await inv(cmd, args);
        return cmd === "rename_clip" ? { ...got, path: `C:\\Videos\\${args.title}.mp4` } : got;
      }
      return inv(cmd, args);
    };
    window.__clip = S.clips.find((x) => x.kind === "clip").id;
    openClip(window.__clip);
  });
  const name = page.locator(".ws-name"), field = page.locator(".ws-name input");
  const shown = () => page.evaluate(() => document.querySelector(".ws-name").textContent);
  const renames = () => page.evaluate(() => window.__renames.splice(0));
  const type = async (text) => { await name.dblclick(); await field.fill(text); };
  // The preview has no video file to load, so the editor's layout is switched on by hand.
  await page.evaluate(() => { S.player.setEdit(true); document.querySelector(".viewer").classList.add("editing"); });
  await page.waitForSelector(".ws-name");
  const first = await shown();

  check("the name does not drag the window, the bar around it does", await page.evaluate(() => !document.querySelector(".ws-name").hasAttribute("data-tauri-drag-region") && document.querySelector(".ws-top").hasAttribute("data-tauri-drag-region")));
  await name.dblclick();
  check("a double-click opens a field with the name selected", await page.evaluate((n) => { const i = document.querySelector(".ws-name input"); return i === document.activeElement && i.value === n && i.selectionStart === 0 && i.selectionEnd === n.length; }, first));

  const before = await page.evaluate(() => JSON.stringify(S.player.model?.parts ?? S.player.model));
  await field.fill("");
  await page.keyboard.type("My s clip ");
  await page.keyboard.press("Delete");
  check("typing does not reach the editor's shortcuts", await field.inputValue() === "My s clip " && before === await page.evaluate(() => JSON.stringify(S.player.model?.parts ?? S.player.model)));
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  let sent = await renames();
  check("Enter renames the clip once", JSON.stringify(sent) === '[["rename_clip","My s clip"]]', JSON.stringify(sent));
  check("the name, its tooltip and the side panel follow", await page.evaluate(() => { const n = document.querySelector(".ws-name"); return n.textContent === "My s clip" && n.title.startsWith("My s clip\n") && document.querySelector(".v-info .v-title").value === "My s clip"; }));
  check("the editor goes on with the renamed file", await page.evaluate(() => !S.player.model || S.player.model.clipPath === "C:\\Videos\\My s clip.mp4"));

  await type("Not this");
  await page.keyboard.press("Escape");
  check("Escape keeps the old name and stays in the editor", (await shown()) === "My s clip" && !(await renames()).length && await page.evaluate(() => S.open === window.__clip));
  await type("Half ty");
  // Chromium tells the page of the field's focus again when the window gets it back.
  await page.evaluate(() => document.querySelector(".ws-name input").dispatchEvent(new FocusEvent("focusin", { bubbles: true })));
  await page.keyboard.press("Escape");
  check("Escape keeps the old name after a look at another window too", (await shown()) === "My s clip" && !(await renames()).length);
  await type("   ");
  await page.keyboard.press("Enter");
  check("an empty name is not sent", (await shown()) === "My s clip" && !(await renames()).length);
  await type("From a click");
  await page.locator(".ws-left").click({ position: { x: 2, y: 2 } });
  await page.waitForTimeout(150);
  sent = await renames();
  check("a click elsewhere saves once", sent.length === 1 && (await shown()) === "From a click", JSON.stringify(sent));
  await type("Refused");
  await page.evaluate(() => { window.__refuse = true; });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  check("a refused rename shows the old name again", (await shown()) === "From a click" && (await renames()).length === 1);
  await page.evaluate(() => { window.__refuse = false; });

  await page.evaluate(() => { window.__slow = 400; });
  await type("First");
  await page.keyboard.press("Enter");
  await name.dblclick();
  check("no second rename starts while one is running", await field.count() === 0);
  await page.waitForTimeout(600);
  await page.evaluate(() => { window.__slow = 0; });
  check("and the first one arrives", JSON.stringify(await renames()) === '[["rename_clip","First"]]' && (await shown()) === "First");
  await name.dblclick();
  check("a screen reader hears what the field holds", await field.getAttribute("aria-label") === "Clip name");
  await page.keyboard.press("Escape");
  await page.evaluate(() => { S.player.model.parts = [{ title: "First" }, { title: "Another clip" }]; });
  await type("Second");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  await renames();
  check("the timeline and the library panel follow", await page.evaluate(() => { const m = S.player.model, row = [...document.querySelectorAll(".pj-lib")].map((x) => x.textContent).join(" "); return m.clipTitle === "Second" && m.parts.map((p) => p.title).join() === "Second,Another clip" && (!row || !/First/.test(row)); }));
  check("a rename is not an edit", await page.evaluate(async () => {
    const m = S.player.model, before = edState(m);
    await edRenameClip(document.querySelector(".viewer"), clipById(S.open), "Third");
    return m.parts[0].title === "Third" && edState(m) === before;
  }));
  check("Undo and Redo keep the new name on the timeline", await page.evaluate(async () => {
    const m = S.player.model, part = (len) => ({ src: 0, len, title: "Third" });
    m.undo = [JSON.stringify({ ...JSON.parse(emState(m)), parts: [part(1), { src: -1, len: 1, title: "", gap: true }] })];
    m.redo = [JSON.stringify({ ...JSON.parse(emState(m)), parts: [part(2)] })];
    await edRenameClip(document.querySelector(".viewer"), clipById(S.open), "Fourth");
    return [...m.undo, ...m.redo].map((step) => JSON.parse(step).parts.map((p) => p.title).join()).join("|") === "Fourth,|Fourth";
  }));
  await renames();
  await page.evaluate(async () => { const i = document.querySelector(".v-info .v-title"); i.value = "From the side"; i.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForTimeout(150);
  check("the tooltip follows a rename in the side panel", await page.evaluate(() => document.querySelector(".ws-name").title.startsWith("From the side\n")));
  await page.evaluate(() => { document.querySelector(".ws-name").textContent = "x ".repeat(60); });
  check("a long name leaves room to drag the window", await page.evaluate(() => {
    const b = document.querySelector(".ws-top").getBoundingClientRect(), y = b.top + b.height / 2;
    let n = 0;
    for (let x = b.left; x < b.right; x++) if (document.elementFromPoint(x, y)?.closest("[data-tauri-drag-region]") === document.elementFromPoint(x, y)) n++;
    return n > 400;
  }));
  await renames();

  const devtools = await page.context().newCDPSession(page);
  const pressListeners = async () => {
    const { result } = await devtools.send("Runtime.evaluate", { expression: "document" });
    return (await devtools.send("DOMDebugger.getEventListeners", { objectId: result.objectId })).listeners.filter((l) => l.type === "pointerdown").length;
  };
  const idle = await pressListeners();
  const removals = {
    "the viewer is closed": () => closeClip(),
    "another clip is opened": () => openClip(S.clips.find((x) => x.kind === "clip" && x.id !== window.__clip).id),
    "the bar is rebuilt": () => { const bar = document.querySelector(".ws-top"), fresh = bar.cloneNode(true); fresh.querySelector(".ws-name").textContent = "Rebuilt"; bar.replaceWith(fresh); },
  };
  for (const away of [true, false]) for (const [what, remove] of Object.entries(removals)) {
    await page.evaluate(() => { openClip(window.__clip); S.player.setEdit(true); document.querySelector(".viewer").classList.add("editing"); });
    await type(`Left behind: ${what} ${away}`);
    if (away) await page.evaluate(() => { document.hasFocus = () => false; document.querySelector(".ws-name input").dispatchEvent(new FocusEvent("blur")); });
    await page.evaluate(remove);
    await page.evaluate(() => { delete document.hasFocus; });
    const left = await pressListeners() - idle;
    await page.mouse.click(700, 450);
    await page.waitForTimeout(100);
    sent = await renames();
    check(`${what} during a rename${away ? " while another window is in front" : ""}: nothing is renamed and no listener stays`, !sent.length && left === 0, `${JSON.stringify(sent)}, ${left} left`);
  }

  await page.evaluate(async () => { closeClip(); const p = await window.__TAURI__.core.invoke("create_project", { name: "Montage" }); projUpsert(p); projOpenEmpty(p); });
  await page.waitForSelector(".pj-blank .ws-name");
  await type("Best of 2026");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  sent = await renames();
  check("a project is renamed too, in the bar, the panel and the list", JSON.stringify(sent) === '[["rename_project","Best of 2026"]]' && (await shown()) === "Best of 2026" && await page.evaluate(() => document.querySelector(".v-draft-title").textContent === "Best of 2026" && projList().some((p) => p.name === "Best of 2026")), JSON.stringify(sent));
  await type("x".repeat(140));
  check("a project's name stops at 100 characters and the window buttons stay in view", (await field.inputValue()).length <= 140 && await page.evaluate(() => document.querySelector(".ws-name input").maxLength === 100 && document.querySelector(".ws-right").getBoundingClientRect().right <= innerWidth));
  await page.keyboard.press("Escape");
  check("no page errors", !errors.length, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
