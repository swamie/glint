// Every tool of the screenshot editor: alone, and together with crop, turn, undo and each other.
const { start, check } = require("./shot-page.js");

/** The screen at 100 % against the saved picture. */
const sameAsSaved = async (p) => p.E(async () => {
  const { finished } = await import("./shot/render.js");
  const { visibleRect } = await import("./shot/doc.js");
  SE.select([]); SE.mouse = null;
  const keep = SE.stage.view, fitted = SE.stage.fitted, r = visibleRect(SE.doc);
  SE.stage.fitted = false;
  SE.stage.view = { s: 1, ox: -r.x, oy: -r.y };
  SE.stage.drawNow();
  const out = finished(SE.doc, SE.env), w = Math.min(SE.stage.pic.width, out.width), h = Math.min(SE.stage.pic.height, out.height);
  const a = SE.stage.pic.getContext("2d").getImageData(0, 0, w, h).data, b = out.getContext("2d").getImageData(0, 0, w, h).data;
  SE.stage.view = keep;
  SE.stage.fitted = fitted;
  let off = 0, most = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) { off++; most = Math.max(most, d); } }
  return { off, most };
});
const changed = (out, src, [x0, y0, x1, y1]) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * out.w + x) * 4; if (Math.abs(out.d[i] - src.d[i]) + Math.abs(out.d[i + 1] - src.d[i + 1]) + Math.abs(out.d[i + 2] - src.d[i + 2]) > 6) n++; } return n / ((x1 - x0) * (y1 - y0)); };

const TOOLS = [
  ["pen", async (p) => { await p.page.keyboard.press("b"); await p.drag([200, 200], [500, 400]); }],
  ["marker", async (p) => { await p.page.keyboard.press("h"); await p.drag([200, 200], [500, 230]); }],
  ["arrow", async (p) => { await p.drag([200, 200], [500, 400], { key: "a" }); }],
  ["rect", async (p) => { await p.drag([200, 200], [500, 400], { key: "r" }); }],
  ["ellipse", async (p) => { await p.drag([200, 200], [500, 400], { key: "e" }); }],
  ["text", async (p) => { await p.page.keyboard.press("t"); await p.click(300, 300); await p.page.keyboard.type("Hello"); await p.page.keyboard.press("Enter"); }],
  ["step", async (p) => { await p.page.keyboard.press("n"); await p.click(300, 300); }],
  ["solid", async (p) => { await p.E(() => { SE.style.hide.mode = "solid"; }); await p.drag([200, 200], [500, 400], { key: "p" }); }],
  ["pixelate", async (p) => { await p.E(() => { SE.style.hide.mode = "pixelate"; }); await p.drag([200, 200], [500, 400], { key: "p" }); }],
  ["blur", async (p) => { await p.E(() => { SE.style.hide.mode = "blur"; }); await p.drag([200, 200], [500, 400], { key: "p" }); }],
  ["spot", async (p) => { await p.drag([200, 200], [500, 400], { key: "s" }); }],
  ["mag", async (p) => { await p.page.click('[data-tool="mag"]'); await p.drag([300, 300], [600, 250]); }],
  ["image", async (p) => { await p.E(async () => { const c = Object.assign(document.createElement("canvas"), { width: 300, height: 150 }), x = c.getContext("2d"); x.fillStyle = "#0f0"; x.fillRect(0, 0, 300, 150); x.fillStyle = "#00f"; x.fillRect(0, 0, 150, 75); await SE.pictures.add(await new Promise((r) => c.toBlob(r))); }); }],
];

(async () => {
  const { open, end, errors } = await start();
  {
    const p = await open(), { page, E } = p;
    for (const [name, use] of TOOLS) {
      await use(p);
      const one = await p.layers();
      check(`${name}: makes one layer${["pen", "marker"].includes(name) ? "" : ", selected"}`, one.length === 1 && (await E(() => SE.sel.length)) === (["pen", "marker"].includes(name) ? 0 : 1), one.map((l) => l.type).join());
      let eq = await sameAsSaved(p);
      check(`${name}: the screen is what is saved`, eq.off === 0, JSON.stringify(eq));
      await E(() => { SE.set({ ...SE.doc, crop: { x: 150, y: 120, w: 700, h: 420 } }); });
      eq = await sameAsSaved(p);
      check(`${name}: also cropped`, eq.off === 0, JSON.stringify(eq));
      await E(() => SE.turn(1));
      eq = await sameAsSaved(p);
      check(`${name}: and turned`, eq.off === 0, JSON.stringify(eq));
      await E(async () => { const { straightenDoc } = await import("./shot/doc.js"); SE.set(straightenDoc(SE.doc, 4)); SE.flip("x"); });
      eq = await sameAsSaved(p);
      check(`${name}: and straightened and mirrored`, eq.off === 0, JSON.stringify(eq));
      for (let i = 0; i < 4; i++) await page.keyboard.press("Control+z");
      check(`${name}: undo gives back the first version`, JSON.stringify(await p.layers()) === JSON.stringify(one));
      await E(() => SE.select([SE.doc.layers[0].id]));
      const box = () => E(async () => { const { boundsOf } = await import("./shot/doc.js"); return boundsOf(SE.doc.layers); });
      const was = await box();
      await page.keyboard.press("ArrowRight"); await page.keyboard.press("Shift+ArrowDown");
      const is = await box();
      check(`${name}: arrow keys move it by 1 and 10`, Math.abs(is.x - was.x - 1) < 0.01 && Math.abs(is.y - was.y - 10) < 0.01, JSON.stringify([was, is]));
      await page.keyboard.press("Control+d");
      check(`${name}: can be duplicated`, (await p.layers()).length === 2);
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Delete");
      check(`${name}: can be deleted`, (await p.layers()).length === 0);
      await E(async () => { const { History, newDoc } = await import("./shot/doc.js"); SE.hist = new History(newDoc(1280, 720)); SE.changed(); });
    }
    await p.close();
  }
  {
    // A picture whose hidden part has a color that is nowhere else.
    const draw = (x, w, h) => { x.fillStyle = "#204060"; x.fillRect(0, 0, w, h); for (let i = 0; i < 40; i++) { x.fillStyle = i % 2 ? "#ff00ff" : "#00ff00"; x.fillRect(400 + i * 5, 200, 5, 100); } };
    const p = await open({ draw }), { E } = p;
    const secret = (out) => { let n = 0; for (let i = 0; i < out.d.length; i += 4) if ((out.d[i] > 230 && out.d[i + 1] < 25 && out.d[i + 2] > 230) || (out.d[i] < 25 && out.d[i + 1] > 230 && out.d[i + 2] < 25)) n++; return n; };
    check("the secret is in the picture at first", (await p.pixels(secret)) > 15000);
    const mag = { id: "m", type: "mag", shape: "ellipse", zoom: 3, stroke: "#ffffff", sw: 4, link: true, radius: 0, from: [500, 250], x: 700, y: 350, w: 300, h: 300 };
    for (const mode of ["solid", "pixelate", "blur"]) for (const strength of mode === "solid" ? [1] : [1, 4]) {
      const hide = { id: "h", type: "hide", mode, strength, color: "#000000", x: 395, y: 195, w: 210, h: 110, rot: 0 };
      const n = [];
      for (const layers of [[hide], [hide, mag], [mag, hide]]) { await E((l) => SE.set({ ...SE.doc, layers: l }), layers); n.push(await p.pixels(secret)); }
      await E(() => { SE.turn(1); });
      n.push(await p.pixels(secret));
      await E(async () => { const { straightenDoc } = await import("./shot/doc.js"); SE.set(straightenDoc(SE.doc, 7)); SE.flip("y"); });
      n.push(await p.pixels(secret));
      await E(async () => { const { straightenDoc } = await import("./shot/doc.js"); SE.flip("y"); SE.set(straightenDoc(SE.doc, 0)); SE.turn(-1); });
      check(`${mode} (${strength}): nothing of it is left, not in a magnifier over or under it, not turned, not mirrored`, n.every((x) => x === 0), n.join());
    }
    await E((m) => SE.set({ ...SE.doc, layers: [{ id: "h", type: "hide", mode: "solid", color: "#000000", hidden: true, x: 395, y: 195, w: 210, h: 110 }, m] }), mag);
    check("a hide layer that is switched off hides nothing", (await p.pixels(secret)) > 15000);
    await E(() => SE.set({ ...SE.doc, layers: [{ id: "r", type: "rect", fill: "#ff00ff", stroke: null, sw: 0, x: 100, y: 400, w: 60, h: 60 }, { id: "h", type: "hide", mode: "pixelate", strength: 1, x: 395, y: 195, w: 210, h: 110 }, { id: "g", type: "hide", mode: "pixelate", strength: 4, x: 60, y: 380, w: 180, h: 130 }] }));
    check("Pixelate also covers layers under it", (await p.pixels(secret)) === 0);
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    for (const [x, y] of [[200, 200], [300, 200], [400, 200], [500, 200]]) { await page.keyboard.press("n"); await p.click(x, y); }
    const numbers = () => E(async () => { const { stepNumbers } = await import("./shot/doc.js"); return [...stepNumbers(SE.doc).values()].join(); });
    check("steps count up", (await p.layers()).length === 4 && (await numbers()) === "1,2,3,4");
    await page.keyboard.press("v");
    await p.click(300, 200);
    await page.keyboard.press("Delete");
    check("and close the gap when one is deleted", (await numbers()) === "1,2,3");
    await p.click(200, 200);
    await page.locator(".sx-slide", { hasText: "Start at" }).locator("input").focus();
    await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
    check("they can start at another number", (await numbers()) === "3,4,5");
    await page.keyboard.press("Control+a");
    check("Ctrl+A selects all", await E(() => SE.sel.length === 3));
    await page.locator('.sx-aligns [title="Align top"]').click();
    await E(() => SE.set({ ...SE.doc, layers: SE.doc.layers.map((l, i) => ({ ...l, y: 100 + i * 40 })) }));
    await page.keyboard.press("Control+a");
    await page.locator('.sx-aligns [title="Align top"]').click();
    check("several are lined up with each other", new Set((await p.layers()).map((l) => l.y)).size === 1);
    await E(() => SE.select([SE.doc.layers[0].id]));
    await page.locator('.sx-aligns [title="Center horizontally"]').click();
    const [l] = await p.layers();
    check("one with the picture", Math.abs(l.x + l.w / 2 - 640) < 0.01, l.x + l.w / 2);
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await E(() => SE.set({ ...SE.doc, layers: [{ id: "a", type: "rect", x: 200, y: 200, w: 100, h: 100, fill: "#ff0000", sw: 0 }, { id: "b", type: "rect", x: 700, y: 450, w: 120, h: 80, fill: "#00ff00", sw: 0 }] }));
    await page.keyboard.press("v");
    const drop = async (to, more) => { await p.drag([760, 490], [760 + to[0], 490 + to[1]], more); const b = (await p.layers())[1]; await page.keyboard.press("Control+z"); return b; };
    let b = await drop([-497, -120]);
    check("a layer snaps to the edge of another", b.x === 200, JSON.stringify([b.x, b.y]));
    b = await drop([-117, 0]);
    check("and to the middle of the picture", b.x === 580, b.x);
    b = await drop([-497, -120], { hold: "Alt" });
    check("not while Alt is held", b.x === 203, b.x);
    check("guides are gone after the drag", await E(() => SE.guides.length === 0));
    await p.click(250, 250);
    await page.keyboard.down("Shift"); await p.click(760, 490); await page.keyboard.up("Shift");
    check("Shift adds to the selection", await E(() => SE.sel.join() === "a,b") && (await page.locator(".sx-set .sx-h").textContent()) === "2 layers");
    await p.drag([250, 250], [270, 260]);
    let now = await p.layers();
    check("both move together", now[0].x - 200 === now[1].x - 700 && now[0].x !== 200, JSON.stringify(now.map((q) => q.x)));
    await page.keyboard.press("Control+z");
    await p.click(1000, 100);
    await p.drag([150, 150], [900, 600]);
    check("a drag over nothing selects what it touches", await E(() => SE.sel.length === 2 && SE.marquee === null));
    await page.locator(".sx-layer").first().locator('[data-l="lock"]').click();
    await p.drag([250, 250], [300, 260]);
    now = await p.layers();
    check("a locked layer stays", now[1].x === 700 && now[0].x !== 200);
    await page.keyboard.press("Control+a"); await page.keyboard.press("Delete");
    check("and is not deleted", (await p.layers()).map((q) => q.id).join() === "b");
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await p.drag([200, 200], [700, 200], { key: "b", hold: "Shift" });
    await page.click('[data-tool="eraser"]');
    await p.drag([450, 150], [450, 250]);
    let [l] = await p.layers();
    check("the eraser cuts a line in two", l.lines.length === 2 && l.lines[0].at(-1)[0] < 445 && l.lines[1][0][0] > 455, JSON.stringify(l.lines.map((q) => [q[0], q.at(-1)])));
    await page.keyboard.press("Control+z");
    [l] = await p.layers();
    check("in one step of the history", l.lines.length === 1);
    await p.drag([150, 200], [750, 200]);
    check("a line that is wiped away is gone from the list", (await p.layers()).length === 0);
    await p.drag([200, 300], [500, 500], { key: "r" });
    await page.click('[data-tool="eraser"]');
    await p.drag([150, 400], [600, 400]);
    check("it leaves other layers alone", (await p.layers()).length === 1);

    await E(() => { SE.set({ ...SE.doc, layers: [{ id: "a", type: "arrow", x1: 200, y1: 300, x2: 600, y2: 300, stroke: "#ff0000", sw: 6, heads: 1 }] }); SE.use("select"); SE.select(["a"]); });
    await p.drag([400, 300], [400, 200]);
    [l] = await p.layers();
    check("the middle of an arrow bends it", Math.abs(l.bend + 0.25) < 0.02, l.bend);
    await page.locator('.sx-chips [title="Two arrows"]').click();
    check("it can have two ends", (await p.layers())[0].heads === 2);
    await page.locator('.sx-chips [title="None"]').click();
    check("or none, and is a line then", (await p.layers())[0].heads === 0 && (await page.locator(".sx-set .sx-h").textContent()) === "Line");
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await page.keyboard.press("t"); await p.click(500, 300); await page.keyboard.type("Look here"); await page.keyboard.press("Enter");
    await page.locator(".sx-row", { hasText: "Speech bubble" }).locator("input").click();
    let [l] = await p.layers();
    check("a text becomes a speech bubble with a tail", !!l.tail && !!l.box);
    await page.keyboard.press("v");
    await p.drag(l.tail, [300, 600]);
    [l] = await p.layers();
    check("the tail can be dragged", Math.abs(l.tail[0] - 300) < 2 && Math.abs(l.tail[1] - 600) < 2, JSON.stringify(l.tail));
    const before = l.tail;
    await p.drag([l.x + l.w / 2, l.y + l.h / 2], [l.x + l.w / 2 + 50, l.y + l.h / 2 - 40], { hold: "Alt" });
    [l] = await p.layers();
    check("and moves along with the text", Math.abs(l.tail[0] - before[0] - 50) < 4 && Math.abs(l.tail[1] - before[1] + 40) < 4, JSON.stringify(l.tail));
    for (const [name, look] of [["Shadow", (x) => !!x.shadow], ["Outline", (x) => !!x.outline]]) {
      const had = look((await p.layers())[0]);
      await page.locator(".sx-row", { hasText: name }).locator("input").click();
      check(`${name} can be switched`, look((await p.layers())[0]) !== had);
    }
    await p.close();
  }
  {
    const p = await open(), { page, E } = p, had = [640, 360];
    const real = await p.pixels((out, src, [x, y]) => { const i = (y * src.w + x) * 4; return `#${[0, 1, 2].map((k) => src.d[i + k].toString(16).padStart(2, "0")).join("")}`; }, had);
    await page.keyboard.press("r");
    await page.keyboard.press("i");
    const [x, y] = await p.at(had[0] + 0.5, had[1] + 0.5);
    await page.mouse.move(x, y); await page.mouse.click(x, y);
    check("the eyedropper takes the exact color", (await E(() => SE.style.rect.stroke)) === real, `${await E(() => SE.style.rect.stroke)} ${real}`);
    check("and it is among the recent ones", await E((c) => JSON.parse(localStorage.getItem("glint.shot.colors")).recent[0] === c, real));
    await page.locator(".sx-color.pick").first().click();
    await page.locator(".cpk-hex").fill("#12ab34");
    await page.locator('.sx-cpk [data-do="save"]').click();
    await page.keyboard.press("Escape");
    check("Esc in the picker changes nothing and stays in the editor", (await E(() => SE.style.rect.stroke)) === real && await E(() => !!SE));
    await page.locator(".sx-color.pick").first().click();
    await page.locator('.sx-cpk [data-c="#12ab34"]').last().click();
    await page.mouse.click(600, 690);
    check("a saved color comes back", (await E(() => SE.style.rect.stroke)) === "#12ab34", await E(() => SE.style.rect.stroke));
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await E(async () => { const c = Object.assign(document.createElement("canvas"), { width: 200, height: 100 }); c.getContext("2d").fillRect(0, 0, 200, 100); window.logo = await new Promise((r) => c.toBlob(r)); const d = new DataTransfer(); d.items.add(new File([logo], "logo.png", { type: "image/png" })); document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true })); });
    await page.waitForFunction(() => SE.doc.layers.length === 1);
    let [l] = await p.layers();
    check("a pasted picture becomes a layer, in its own size", l.type === "image" && l.w === 200 && l.h === 100);
    await p.drag([l.x + l.w, l.y + l.h], [l.x + l.w + 100, l.y + l.h + 10]);
    [l] = await p.layers();
    check("and keeps its shape", Math.abs(l.w / l.h - 2) < 0.01 && l.w > 280, JSON.stringify([l.w, l.h]));
    await page.locator(".sx-set button", { hasText: "Save as watermark" }).click();
    await page.waitForFunction(() => window.__mockStore?.size === 1);
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Delete");
    await E(() => document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: new DataTransfer(), bubbles: true })));
    await page.waitForFunction(() => SE.doc.layers.length === 1);
    check("a copied layer is pasted", (await p.layers())[0].type === "image" && (await p.layers())[0].x > l.x);
    await E(() => { SE.hist.saved = SE.hist.doc; seClose(); closeClip(); });
    await p.edit();
    await E(() => document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: new DataTransfer(), bubbles: true })));
    await page.waitForFunction(() => SE.doc.layers.length === 1);
    check("also into another screenshot, with its picture", await E(() => SE.pictures.all.has(SE.doc.layers[0].asset)));
    await E(() => { SE.select([]); SE.use("select"); });
    await page.click('[data-part="templates"]');
    await page.locator(".sx-mark button").first().click();
    await page.waitForFunction(() => SE.doc.layers.length === 2);
    l = (await p.layers())[1];
    check("a kept watermark is put in the corner with one click", l.x + l.w > 1200 && l.x + l.w < 1280 && l.y + l.h > 640 && l.y + l.h < 720, JSON.stringify([l.x, l.y, l.w, l.h]));
    await E(() => window.__mockEmit("tauri://drag-drop", { paths: ["/ui/logos/none.txt"], position: { x: 1, y: 1 } }));
    const [dx, dy] = await p.at(400, 300);
    await E(([x, y]) => { const c = Object.assign(document.createElement("canvas"), { width: 60, height: 60 }); window.__mockEmit("tauri://drag-drop", { paths: [shot.path], position: { x, y } }); }, [dx, dy]);
    await page.waitForFunction(() => SE.doc.layers.length === 3);
    l = (await p.layers())[2];
    check("a dropped picture lands where it was let go", Math.abs(l.x + l.w / 2 - 400) < 2 && Math.abs(l.y + l.h / 2 - 300) < 2, JSON.stringify([l.x + l.w / 2, l.y + l.h / 2]));
    await E(() => { window.kept = SE.pictures; window.src = SE.env.src; SE.hist.saved = SE.hist.doc; seClose(); });
    check("closing lets go of every picture", await E(() => kept.all.size === 0 && src.width === 0 && !document.querySelector(".sx-ed")));
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await page.keyboard.press("c");
    const [w, h] = [page.locator(".sx-num").first(), page.locator(".sx-num").last()];
    await w.fill("800"); await page.keyboard.press("Tab");
    await h.fill("300"); await page.keyboard.press("Tab");
    check("a crop can have an exact size", await E(() => SE.doc.crop.w === 800 && SE.doc.crop.h === 300), JSON.stringify(await E(() => SE.doc.crop)));
    const slide = page.locator(".sx-slide", { hasText: "Straighten" }).locator("input");
    await slide.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
    check("the picture is straightened", (await E(() => SE.doc.view.angle)) === 3);
    const empty = await p.pixels((out) => { let n = 0; for (let i = 3; i < out.d.length; i += 4) if (out.d[i] !== 255) n++; return n; });
    check("without an empty corner", empty === 0, empty);
    await page.locator(".sx-set button", { hasText: "Mirror" }).click();
    check("and mirrored", await E(() => SE.doc.view.flipX && SE.doc.view.angle === -3));
    await page.locator(".sx-set button", { hasText: "Reset" }).click();
    check("Reset takes back crop and straighten", await E(() => !SE.doc.crop && SE.doc.view.angle === 0));
    await E(async () => { const { newDoc } = await import("./shot/doc.js"); SE.set({ ...newDoc(1280, 720), layers: [{ id: "1", type: "spot", shape: "rect", dim: 0.6, soft: 0, radius: 0, x: 100, y: 100, w: 200, h: 200 }, { id: "2", type: "spot", shape: "ellipse", dim: 0.6, soft: 0, x: 600, y: 300, w: 200, h: 200 }] }); });
    const lit = [await p.pixels(changed, [120, 120, 280, 280]), await p.pixels(changed, [680, 380, 720, 420]), await p.pixels(changed, [900, 500, 1200, 700])];
    check("two spotlights both stay bright, the rest gets dark", lit[0] === 0 && lit[1] === 0 && lit[2] > 0.95, JSON.stringify(lit));
    const names = await page.locator(".sx-tool").evaluateAll((all) => all.map((b) => b.title));
    const want = { Select: "V", Crop: "C", Pen: "B", Highlighter: "H", Arrow: "A", Rectangle: "R", Ellipse: "E", Text: "T", Step: "N", Hide: "P", Spotlight: "S", Eyedropper: "I" };
    check("the keys are in the tooltips", Object.entries(want).every(([n, k]) => names.includes(`${n} (${k})`)), names.join());
    await E(() => SE.use("select"));
    for (const [n, k] of Object.entries(want)) { if (n === "Eyedropper") continue; await page.keyboard.press(k.toLowerCase()); if (!(await E((q) => SE.toolNow.name() === q, n))) check(`${k} picks ${n}`, false, await E(() => SE.toolNow.name())); }
    check("and pick their tool", true);
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await E(() => SE.pictures.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#00ff00"/></svg>'], "logo.svg", { type: "image/svg+xml" }), [400, 300]));
    const green = await p.pixels((out) => [...out.d.slice((300 * out.w + 400) * 4, (300 * out.w + 400) * 4 + 3)].join());
    check("an SVG logo can be used", green === "0,255,0", green);
    await E(() => SE.pictures.addPath("/pictures/nothing.png"));
    check("a picture that cannot be read says so", (await page.locator("#flash").textContent()).includes("nothing.png"));
    await E(() => SE.set({ ...SE.doc, layers: [] }));
    await page.keyboard.press("n");
    for (const x of [200, 400, 600]) await p.click(x, 200);
    await page.keyboard.press("v");
    await p.click(200, 200);
    await page.keyboard.press("Control+d");
    check("a doubled step becomes the last one", await E(async () => { const { stepNumbers } = await import("./shot/doc.js"); return [...stepNumbers(SE.doc).values()].join() === "1,2,3,4" && stepNumbers(SE.doc).get(SE.sel[0]) === 4; }));
    await E(() => SE.set({ ...SE.doc, layers: [] }));
    await page.keyboard.press("b");
    const a = await p.at(200, 200), b = await p.at(260, 260), c = await p.at(700, 220);
    await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 4 });
    await page.keyboard.down("Shift"); await page.mouse.move(...c, { steps: 4 }); await page.mouse.up(); await page.keyboard.up("Shift");
    const line = await E(() => SE.doc.layers[0].lines[0]);
    check("Shift in the middle of a line makes it straight up to the end", line.length === 2 && line[1][0] > 650, JSON.stringify(line));
    await E(() => SE.set({ ...SE.doc, layers: [] }));
    await page.mouse.move(...a); await page.mouse.down(); await page.keyboard.down("Shift"); await page.mouse.move(...c, { steps: 4 }); await page.keyboard.up("Shift");
    await page.mouse.move(c[0] + 2, c[1]); await page.mouse.up();
    const loose = await E(() => SE.doc.layers[0].lines[0].map((q) => q[0]));
    check("letting go of Shift first makes no hook back", loose.every((x, i) => !i || x >= loose[i - 1] - 1), JSON.stringify(loose));
    await page.keyboard.press("c");
    const slide = page.locator(".sx-slide", { hasText: "Straighten" }).locator("input");
    await slide.focus(); await page.keyboard.press("ArrowRight");
    await page.locator(".sx-set button", { hasText: "Reset" }).click({ timeout: 3000 }).catch(() => {});
    check("Reset works right after Straighten", (await E(() => SE.doc.view.angle)) === 0);
    await p.drag([100, 100], [300, 200], { key: "r" });
    await E(() => { const id = SE.doc.layers.at(-1).id; SE.set({ ...SE.doc, layers: SE.doc.layers.map((l) => (l.id === id ? { ...l, locked: true } : l)) }); SE.select([id]); });
    const was = await E(() => SE.doc.layers.at(-1).stroke);
    await page.keyboard.press("i"); await p.click(900, 600);
    check("the eyedropper leaves a locked layer alone", (await E(() => SE.doc.layers.at(-1).stroke)) === was);
    await E(() => { const id = SE.doc.layers.at(-1).id; SE.set({ ...SE.doc, layers: SE.doc.layers.map((l) => (l.id === id ? { ...l, locked: false } : l)) }); SE.select([id]); });
    await page.keyboard.press("i");
    await page.locator(".sx-layer").first().hover();
    await page.locator('.sx-layer [data-l="lock"]').first().click();
    await p.click(900, 600);
    check("also one that is locked while it waits", (await E(() => SE.doc.layers.at(-1).stroke)) === was && !(await E(() => SE.picking)));
    await E(() => { SE.select([]); SE.use("rect"); });
    await page.locator(".sx-color.pick").first().click();
    const save = page.locator('.sx-cpk [data-do="save"]'), saved = () => E(() => JSON.parse(localStorage.getItem("glint.shot.colors")).saved || []);
    await page.locator(".cpk-hex").fill("12AB34"); await save.click();
    await page.locator(".cpk-hex").fill("#12"); await save.click({ force: true });
    check("a typed color is saved in one spelling, half a one not at all", (await saved()).join() === "#12ab34", (await saved()).join());
    await page.locator(".cpk-n").first().fill("0"); await save.click();
    check("a color typed as red, green and blue is saved too", (await saved()).at(-1) === "#00ab34", (await saved()).join());
    await p.close();
  }
  {
    const p = await open({ start: false }), { page, E } = p;
    await E(async () => {
      const png = await new Promise((r) => { const c = Object.assign(document.createElement("canvas"), { width: 20, height: 20 }); c.getContext("2d").fillRect(0, 0, 20, 20); c.toBlob(async (b) => r(new Uint8Array(await b.arrayBuffer()))); });
      window.__mockStore = new Map([["mark-one", png], ["mark-bad", null], ["mark-two", png]]);
    });
    await p.edit();
    await E(async () => { SE.panel.show(); await SE.pictures.add(new Blob([window.__mockStore.get("mark-one")])); await SE.pictures.keepMark(SE.doc.layers[0]); });
    await p.still();
    check("one watermark that cannot be read does not hide the others, and a new one comes once", (await E(() => SE.pictures.marks.length)) === 3, await E(() => SE.pictures.marks.map((m) => m.name).join()));
    const said = errors.findIndex((e) => e.includes("a watermark could not be read"));
    check("and the log says which", said >= 0);
    if (said >= 0) errors.splice(said, 1);
    await p.close();
  }
  {
    // The color picker reads one pixel and makes no canvas as large as the layers.
    const p = await open(), { E } = p;
    const got = await E(async () => {
      SE.set({ ...SE.doc, layers: [
        { id: "a", type: "rect", x: 100, y: 100, w: 900, h: 500, stroke: "#ff0000", fill: "#336699", sw: 20, shadow: { color: "#000000", blur: 30, dy: 8 } },
        { id: "b", type: "ellipse", x: 300, y: 200, w: 700, h: 400, rot: 15, stroke: "#00ff00", sw: 12, opacity: 0.5 },
      ] });
      const { finished } = await import("./shot/render.js"), whole = finished(SE.doc, SE.env).getContext("2d");
      const all = HTMLCanvasElement.prototype, real = all.getContext, made = [];
      all.getContext = function (...r) { made.push(this.width * this.height); return real.apply(this, r); };
      let far = 0, most = 0;
      for (const [x, y] of [[100, 95], [105, 300], [500, 300], [1010, 620], [640, 205], [990, 610], [50, 50], [600, 625], [313, 380]]) {
        const hex = SE.colorAt(x, y), want = whole.getImageData(x, y, 1, 1).data;
        far = Math.max(far, ...[1, 3, 5].map((i, n) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - want[n])));
        most = Math.max(most, ...made.splice(0));
      }
      all.getContext = real;
      return { far, most };
    });
    check("the color picker makes only small canvases", got.most < 40000, JSON.stringify(got));
    check("and names the color of the picture", got.far <= 3, JSON.stringify(got));
    await p.close();
  }
  await end();
})().catch((e) => { console.error(e); process.exit(2); });
