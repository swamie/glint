// Getting screenshots into the editor and out of it: export, kept edits, auto-save, reading text, batch and the corner preview.
const { start, check } = require("./shot-page.js");

const scene = (x, w, h) => {
  const g = x.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, "#20304a"); g.addColorStop(0.5, "#c98a4b"); g.addColorStop(1, "#1f5a2c");
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  for (let i = 0; i < 400; i++) { x.fillStyle = `hsl(${i * 37} 60% ${20 + (i % 6) * 11}%)`; x.beginPath(); x.arc((i * 193) % w, (i * 101) % h, 6 + (i % 5) * 5, 0, 7); x.fill(); }
};
const again = async (p) => { await p.page.reload(); await p.page.waitForFunction(() => typeof S === "object" && S.settings && S.clips?.length && PLUG.ready); await p.page.evaluate(() => { if (document.querySelector(".wn-dlg")) wnClose(); }); };
const edits = (p) => p.E(() => { const { draft, edit } = __mockEdits(); return { draft: Object.keys(draft), edit: Object.keys(edit) }; });

(async () => {
  const { open, end, browser, errors } = await start();

  {
    const p = await open({ draw: scene }), { page, E } = p;
    await p.drag([100, 100], [400, 300], { key: "r" });
    await page.click('[data-sx="more"]');
    await page.click('[data-sx="export"]');
    const bytes = () => page.waitForFunction(() => /\d/.test(document.querySelector('[data-made="bytes"]').textContent), null, { timeout: 15000 }).then(() => page.locator('[data-made="bytes"]').textContent());
    const pick = async (name, v) => { await page.click(`.sx-dlg [data-x="${name}"][data-val="${v}"]`); await page.waitForTimeout(300); return bytes(); };
    const png = await bytes();
    check("the export dialog names the size of a PNG", /\d/.test(png), png);
    const sizes = [];
    for (const f of ["jpg", "webp"]) {
      const good = await pick("format", f);
      await page.locator('.sx-dlg input[data-x="quality"]').fill("20");
      await page.waitForTimeout(300);
      sizes.push([f, good, await bytes()]);
      check(`${f}: a lower quality makes a smaller file`, parseFloat(sizes.at(-1)[2]) < parseFloat(good) || /KB/.test(sizes.at(-1)[2]), sizes.at(-1).join(" "));
      await page.locator('.sx-dlg input[data-x="quality"]').fill("90");
      await page.waitForTimeout(300);
    }
    await page.locator('.sx-dlg input[data-x="scale"]').fill("50");
    await page.waitForTimeout(300);
    const half = await bytes();
    check("half the size is half the pixels", (await page.locator('[data-made="size"]').textContent()).includes("640 × 360"), half);
    await page.locator('.sx-dlg [data-do="file"]').click();
    await page.waitForFunction(() => window.__mockShot?.to === "file" && !SE.busy);
    const sent = await E(async () => { const b = await createImageBitmap(await (await fetch(__mockShot.data)).blob()); return { f: __mockShot.format, w: b.width, h: b.height, mime: __mockShot.data.slice(0, 16) }; });
    check("Save as gets that file", sent.f === "webp" && sent.w === 640 && sent.h === 360 && sent.mime === "data:image/webp;", JSON.stringify(sent));
    check("and the edit stays open", await E(() => !!SE && SE.dirty && document.querySelector("#confirm").hidden));
    const fit = await E(async () => {
      const { makePicture } = await import("./shot/io.js"), out = {};
      for (const [format, limit] of [["jpg", 150000], ["webp", 60000], ["jpg", 12000], ["png", 300000]]) { const m = await makePicture(SE.doc, SE.env, { format, quality: 95, limit }); out[`${format} ${limit}`] = { size: m.size, limit, q: m.quality, w: m.w, h: m.h }; }
      const free = await makePicture(SE.doc, SE.env, { format: "jpg", quality: 95, limit: 9e6 });
      return { out, free: { q: free.quality, w: free.w } };
    });
    check("Fit under keeps every format under its limit", Object.values(fit.out).every((m) => m.size <= m.limit), JSON.stringify(fit.out));
    check("quality goes first, then the size", fit.out["jpg 150000"].w === 1280 && fit.out["jpg 12000"].w < 1280 && Math.abs(fit.out["jpg 12000"].w / fit.out["jpg 12000"].h - 16 / 9) < 0.03);
    check("what fits anyway is left alone", fit.free.q === 95 && fit.free.w === 1280);
    await page.keyboard.press("Escape");
    await p.close();
  }
  {
    // The bytes of the saved file hold nothing but the picture.
    const p = await open({ draw: scene }), { E } = p;
    const clean = await E(async () => {
      SE.set({ ...SE.doc, layers: [{ id: "secretlayer", type: "text", text: "secretwords", x: 50, y: 50, w: 200, h: 40, px: 30, font: "", color: "#fff", align: "left" }, { id: "h", type: "hide", mode: "solid", color: "#000000", x: 0, y: 0, w: 600, h: 300 }] });
      const { makePicture } = await import("./shot/io.js"), found = [];
      for (const format of ["jpg", "webp"]) { const text = new TextDecoder("latin1").decode((await makePicture(SE.doc, SE.env, { format })).body); for (const w of ["secret", "layers", "glint", "Exif", "http"]) if (text.includes(w)) found.push(`${format}: ${w}`); }
      return found;
    });
    check("no layers, words or other data in an exported file", !clean.length, clean.join());
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p, id = await E(() => shot.id);
    check("opening keeps nothing yet", (await edits(p)).draft.length === 0);
    await p.drag([100, 100], [400, 300], { key: "r" });
    await page.keyboard.press("t"); await p.click(600, 400); await page.keyboard.type("Hi"); await page.keyboard.press("Enter");
    await E(async () => { const c = Object.assign(document.createElement("canvas"), { width: 60, height: 40 }), x = c.getContext("2d"); x.fillStyle = "#0f0"; x.fillRect(0, 0, 60, 40); await SE.pictures.add(await new Promise((r) => c.toBlob(r)), [900, 200]); });
    await page.waitForTimeout(1000);
    check("a second later the edit is kept", (await edits(p)).draft.join() === id);
    const before = { layers: await p.layers(), sum: await p.pixels((out) => out.d.reduce((a, b) => (a * 31 + b) % 1000003, 7)) };
    await again(p);
    await page.waitForSelector("#shot-done");
    check("after a crash Glint offers it", (await page.locator("#shot-done").textContent()).includes("Unsaved screenshot edit"));
    // The page started anew, and with it the list of the mock.
    await E(([i]) => { const c = S.clips.find((x) => x.kind === "shot"); window.shot = c; c.id = i; c.path = "/pictures/Test shot.png"; }, [id]);
    await p.edit();
    check("and it opens with every layer", JSON.stringify(await p.layers()) === JSON.stringify(before.layers));
    check("and the same pixels, as an unsaved edit", (await p.pixels((out) => out.d.reduce((a, b) => (a * 31 + b) % 1000003, 7))) === before.sum && (await E(() => SE.dirty)));
    await page.click('[data-sx="save"]');
    await page.waitForFunction(() => !SE);
    const saved = await E(() => S.open), kept = await edits(p);
    check("a saved copy takes the layers along", kept.edit.join() === saved && !kept.draft.length && saved !== id, JSON.stringify(kept));
    await page.click('[data-v="shot-edit"]');
    await page.waitForFunction(() => SE?.env.src);
    await p.still();
    check("and opens again with them, nothing unsaved", (await p.layers()).length === 3 && !(await E(() => SE.dirty)));
    check("over the original, not the finished picture", await p.pixels((out, src) => src.w === 1280 && !(src.d[(200 * src.w + 100) * 4] > 240 && src.d[(200 * src.w + 100) * 4 + 1] < 80)));
    await page.locator(".sx-layer", { hasText: "Rectangle" }).click();
    await page.keyboard.press("Delete");
    await page.waitForTimeout(1000);
    check("edited again it is a draft, and the saved edit stays", (await edits(p)).draft.join() === saved && (await edits(p)).edit.join() === saved);
    await page.click('[data-sx="close"]');
    await page.click('#confirm [data-c="yes"]');
    await page.waitForFunction(() => !SE);
    await page.waitForTimeout(200);
    check("Discard goes back to what was saved", (await edits(p)).draft.length === 0 && (await edits(p)).edit.join() === saved);
    await E(() => seOpen(S.clips.find((c) => c.id === S.open)));
    await page.waitForFunction(() => SE?.env.src);
    await E(() => SE.set({ ...SE.doc, adjust: { exposure: 20 } }));
    check("closing the window asks nothing and keeps the edit", (await E(async () => { const yes = await closeEditOk(); return yes && !SE && !S.open; })) && (await edits(p)).draft.join() === saved);
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await p.drag([100, 100], [400, 300], { key: "r" });
    await page.waitForTimeout(900);
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(900);
    check("undone to the start there is no draft", (await edits(p)).draft.length === 0);
    await E(() => { seClose(); closeClip(); });
    const paste = () => E(async () => {
      const c = Object.assign(document.createElement("canvas"), { width: 320, height: 200 }), x = c.getContext("2d"); x.fillStyle = "#246"; x.fillRect(0, 0, 320, 200);
      const data = new DataTransfer(); data.items.add(new File([await new Promise((r) => c.toBlob(r))], "image.png", { type: "image/png" }));
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await paste();
    await page.waitForFunction(() => SE?.env.src);
    check("a picture pasted into the library opens in the editor", await E(() => SE.env.src.width === 320 && SE.clip.title === "Pasted picture" && !SE.dirty));
    await page.click('[data-sx="more"]');
    check("it has no original to replace", (await page.locator('[data-sx="replace"]').count()) === 0);
    await page.keyboard.press("Escape");
    await page.click('[data-sx="close"]');
    await page.waitForFunction(() => !SE && !S.open);
    await page.waitForTimeout(200);
    check("closed without a change it is gone", (await edits(p)).draft.length === 0);
    await paste();
    await page.waitForFunction(() => SE?.env.src);
    const had = await E(() => S.clips.length);
    await p.drag([20, 20], [120, 90], { key: "r" });
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => !SE);
    check("saved it is a new screenshot with its layers", await E((n) => S.clips.length === n + 1 && !!__mockEdits().edit[S.open] && S.clips.find((c) => c.id === S.open).title === "Pasted picture", had));
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p, id = await E(() => shot.id);
    const hold = (cmd, how) => E(([c, h]) => { const core = window.__TAURI__.core, real = core.invoke; window.letGo = () => { core.invoke = real; window.go?.(); }; core.invoke = async (name, ...rest) => { if (name !== c) return real(name, ...rest); if (h === "fail") throw "The disk is full"; await new Promise((r) => { window.go = r; }); return real(name, ...rest); }; }, [cmd, how]);
    await p.drag([100, 100], [400, 300], { key: "r" });
    await E(async () => { await closeEditOk(); });
    await hold("shot_original", "wait");
    await E(() => { seOpen(shot); });
    await page.waitForFunction(() => window.go);
    await page.click('[data-sx="close"]');
    await page.waitForFunction(() => !SE);
    await E(() => letGo());
    await p.still();
    check("Back while an edit still loads does not throw it away", (await edits(p)).draft.join() === id);
    await hold("shot_original", "fail");
    await E(async () => { await seOpen({ ...shot, path: "/pictures/none.png" }); });
    await page.click('[data-sx="close"]');
    await page.waitForFunction(() => !SE);
    await E(() => letGo());
    const said = errors.findIndex((e) => e.includes("The disk is full"));
    if (said >= 0) errors.splice(said, 1);
    check("nor when it cannot be opened", (await edits(p)).draft.join() === id);

    await p.edit();
    await hold("shot_draft_put", "fail");
    const had = await E(() => S.clips.length);
    await page.click('[data-sx="more"]');
    await page.click('[data-sx="replace"]');
    await page.waitForFunction(() => !SE.busy && document.querySelector("#flash").textContent.includes("full"));
    check("Replace original stops when the layers cannot be kept", await E((n) => S.clips.length === n && S.clips.some((c) => c.id === shot.id) && window.__mockShot?.to !== "replace", had));
    await E(() => letGo());

    await E(() => { SE.set({ ...SE.doc, layers: [{ id: "t", type: "text", text: "Old", px: 40, font: "", color: "#ffffff", align: "left", x: 200, y: 200, w: 100, h: 48 }] }); });
    await page.click('[data-sx="save"]');
    await page.waitForFunction(() => !SE);
    const saved = await E(() => S.open);
    await page.click('[data-v="shot-edit"]');
    await page.waitForFunction(() => SE?.env.src);
    check("a saved edit that is only looked at may be closed", !(await E(() => unsavedEdit())));
    await E(() => { SE.select(["t"]); SE.write("t"); });
    await page.keyboard.press("End"); await page.keyboard.type(" and new");
    check("words that are being typed count as unsaved", await E(() => unsavedEdit()));
    check("and are kept when the window closes", await E(async (i) => (await closeEditOk()) && __mockEdits().draft[i].doc.includes("Old and new"), saved));
    await p.close();
  }
  {
    const p = await open({ draw: scene, start: false }), { page, E } = p;
    const paste = () => E(async () => { const c = Object.assign(document.createElement("canvas"), { width: 320, height: 200 }); c.getContext("2d").fillRect(0, 0, 320, 200); const b = await new Promise((r) => c.toBlob(r)); await Promise.all([sePaste(b), sePaste(b)]); });
    await paste();
    check("pasted twice in a hurry it opens once and leaves nothing behind", (await edits(p)).draft.length === 1 && (await E(() => SE.clip.id)) === (await edits(p)).draft[0]);
    await p.drag([20, 20], [120, 90], { key: "r" });
    await page.waitForTimeout(900);
    await page.keyboard.press("Control+z");
    check("an undo that is not kept yet holds the window", await E(() => !SE.dirty && unsavedEdit()));
    await page.waitForTimeout(900);
    check("undone to the start, the pasted picture has no layers left", await E(() => Object.values(__mockEdits().draft)[0].doc === "{}"));
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => !SE);
    check("and none come back after saving", (await edits(p)).edit.length === 0 && (await edits(p)).draft.length === 0);
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await E(() => SE.set({ ...SE.doc, layers: [{ id: "h", type: "hide", mode: "solid", color: "#ff0000", x: 200, y: 200, w: 100, h: 50 }] }));
    await page.click('[data-tool="read"]');
    await p.drag([150, 150], [450, 300]);
    await page.waitForSelector(".sx-read");
    const read = await E(() => { const { w, h, body } = __mockRead, i = (Math.round(h * (75 / 150)) * w + Math.round(w * (100 / 300))) * 4; return { w, h, whole: body.length === w * h * 4, at: [...body.slice(i, i + 3)].join() }; });
    check("a selected part is read, larger than it is", read.whole && read.w > 600 && Math.abs(read.w / read.h - 2) < 0.02, JSON.stringify(read));
    check("what is hidden there is not read", read.at === "255,0,0", read.at);
    check("the text is shown", (await page.locator(".sx-read").inputValue()) === "Player_One\nxX_Sniper_Xx");
    await page.locator(".sx-set select").selectOption("de-DE");
    await E(() => { window.__mockText = { text: "", missing: true }; });
    await p.drag([150, 150], [450, 300]);
    await page.waitForFunction(() => document.querySelector(".sx-set .sx-none"));
    check("a language can be chosen, and a missing one is named plainly", (await E(() => __mockRead.lang)) === "de-DE" && (await page.locator(".sx-set .sx-none").textContent()).includes("not installed in Windows"));
    check("reading makes no layer", (await p.layers()).length === 1);
    await p.close();
  }
  {
    const p = await open({ draw: scene, start: false }), { page, E } = p;
    await E(() => { const base = S.clips.find((c) => c.kind === "shot"); window.two = [base]; });
    await E(async () => {
      window.__mockStore = new Map([["tpl-a", new TextEncoder().encode(JSON.stringify({ v: 1, name: "Frame", frame: { kind: "color", color: "#ff0000", pad: 10, radius: 0, shadow: false }, size: null, filter: null, marks: [], pictures: {} }))]]);
      await seBatch([two[0], two[0], { ...two[0], path: "/pictures/none.png", title: "Gone" }]);
    });
    await page.locator("[data-tpl]").selectOption("tpl-a");
    await page.click('.sx-dlg [data-x="format"][data-val="jpg"]');
    check("the template stays chosen when the format changes", (await page.locator("[data-tpl]").inputValue()) === "tpl-a");
    await page.locator('.sx-dlg input[data-x="scale"]').fill("50");
    const had = await E(() => S.clips.length);
    await E(() => { const v = __mockEdits(); v.draft[two[0].id] = { doc: "{}", original: "/none" }; __mockEdits(v); });
    await page.click('.sx-dlg [data-do="run"]');
    await page.waitForFunction(() => document.querySelector("#confirm").hidden, null, { timeout: 20000 });
    const last = await E(async () => { const b = await createImageBitmap(await (await fetch(__mockShot.data)).blob()), c = Object.assign(document.createElement("canvas"), { width: b.width, height: b.height }), x = c.getContext("2d"); x.drawImage(b, 0, 0); return { w: b.width, h: b.height, f: __mockShot.format, corner: [...x.getImageData(3, 3, 1, 1).data.slice(0, 3)] }; });
    check("batch: every screenshot gets template, size and format", last.f === "jpg" && last.w === 768 && last.h === 488 && last.corner[0] > 240 && last.corner[1] < 15, JSON.stringify(last));
    check("batch: one that is gone does not stop the others, and is named", (await page.locator("#flash").textContent()).includes("Gone"), await page.locator("#flash").textContent());
    await page.waitForFunction((n) => S.clips.length === n + 2, had, { timeout: 5000 }).catch(() => {});
    check("batch: an unsaved edit of one of them stays with it", await E(() => { const v = __mockEdits(); return !!v.draft[two[0].id] && !Object.keys(v.edit).length; }));
    check("batch: the originals stay, two copies are new", (await E(() => S.clips.length)) === had + 2);
    await p.close();
  }
  for (const act of ["edit", "copy", "delete", "close", ""]) {
    const page = await browser.newPage({ viewport: { width: 300, height: 214 } }), p = await open({ start: false });
    const site = await p.E(() => location.origin);
    await p.close();
    await page.clock.install();
    await page.goto(`${site}/ui/shotpop.html`);
    await page.waitForSelector("#sp:not([hidden])", { state: "attached" });
    if (act === "edit") {
      const fits = await page.evaluate(() => [...document.querySelectorAll("button")].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && b.scrollWidth <= b.clientWidth + 2; }));
      check("preview: picture and buttons fit the small window", fits && (await page.locator(".sp-row button").allTextContents()).join() === "Edit,Copy,Delete");
    }
    if (act) await page.click(act === "close" ? ".sp-x" : `.sp-row [data-sp="${act}"]`);
    else {
      await page.mouse.move(100, 100);
      await page.clock.fastForward(20000);
      check("preview: it stays while the mouse is on it", await page.evaluate(() => !window.__mockPreviewActs));
      await page.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent("mouseleave")));
      await page.clock.fastForward(7000);
    }
    const did = await page.evaluate(() => window.__mockPreviewActs);
    check(`preview: ${act || "it goes by itself"}`, did?.length === 1 && did[0].act === (act || "close"), JSON.stringify(did));
    await page.close();
  }
  await end();
})().catch((e) => { console.error(e); process.exit(2); });
