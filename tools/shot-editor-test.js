// The screenshot editor: layout, layers, today's tools, and that the screen shows what is saved.
const { start, check } = require("./shot-page.js");

const PIX = [300, 200, 500, 300];
const same = (out, src) => { if (out.w !== src.w || out.h !== src.h) return `${out.w}x${out.h}`; let n = 0; for (let i = 0; i < out.d.length; i++) if (out.d[i] !== src.d[i]) n++; return n; };

(async () => {
  const { open, end, asked } = await start();
  {
    const p = await open({ start: false }), { page, E } = p;
    check("nothing of the editor is loaded before it is opened", !asked.some((a) => a.startsWith("/ui/shot/")) && await E(() => SE === null));
    await E(() => openClip(shot.id));
    await page.click('[data-v="shot-edit"]');
    await page.waitForFunction(() => SE?.env.src);
    await p.still();
    check("it opens from the screenshot viewer", await page.locator(".sx-ed").isVisible());
    const box = await page.locator(".sx-ed").boundingBox();
    check("it fills the window", box.x === 0 && box.y === 0 && box.width === 1280 && box.height === 720, JSON.stringify(box));
    check("the picture settings are shown when nothing is selected", (await page.locator(".sx-set .sx-h").textContent()) === "Picture");
    check("nothing to undo, nothing changed", await page.locator('[data-sx="undo"]').isDisabled() && !(await E(() => SE.dirty)));
    check("every pixel is kept when nothing is edited", (await p.pixels(same)) === 0);
    await page.keyboard.press("Escape");
    await p.still();
    check("Esc leaves an untouched picture without a question", await E(() => SE === null && $("#confirm").hidden && !document.querySelector(".sx-ed") && !!document.querySelector(".shot-viewer")));
    await page.keyboard.press("a");
    check("its keys do nothing outside of it", await E(() => SE === null));
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await E(() => { SE.style.hide.mode = "pixelate"; });
    await p.drag([100, 100], [400, 300], { key: "a" });
    await p.drag([600, 100], [900, 400], { key: "r" });
    await p.drag([PIX[0], PIX[1]], [PIX[2], PIX[3]], { key: "p" });
    await page.keyboard.press("t");
    await p.click(700, 550);
    await page.keyboard.type("Nice one");
    await page.keyboard.down("Shift"); await page.keyboard.press("Enter"); await page.keyboard.up("Shift");
    await page.keyboard.type("two lines");
    await page.keyboard.press("Enter");
    const l = await p.layers();
    check("arrow, rectangle, pixelate and text are layers", l.map((x) => x.type).join() === "arrow,rect,hide,text" && l[3].text === "Nice one\ntwo lines", l.map((x) => x.type).join());
    check("the arrow is where the mouse was", Math.abs(l[0].x1 - 100) < 2 && Math.abs(l[0].y2 - 300) < 2, JSON.stringify([l[0].x1, l[0].y2]));
    check("the new text is selected and named by its words", (await page.locator(".sx-set .sx-h").textContent()) === "Nice one" && (await page.locator(".sx-layer.on .sx-ln").textContent()) === "Nice one");
    check("the list shows the top layer first", (await page.locator(".sx-ln").allTextContents()).join() === "Nice one,Pixelate,Rectangle,Arrow");

    const blocks = await p.pixels((out, src, [x0, y0, x1, y1]) => {
      let changes = 0, kept = 0;
      for (let y = y0 + 2; y < y1 - 2; y++) for (let x = x0 + 2; x < x1 - 2; x++) {
        const i = (y * out.w + x) * 4;
        if (out.d[i] !== out.d[i + 4] || out.d[i + 1] !== out.d[i + 5] || out.d[i + 2] !== out.d[i + 6]) changes++;
        if (out.d[i] === src.d[i] && out.d[i + 1] === src.d[i + 1] && out.d[i + 2] === src.d[i + 2]) kept++;
      }
      return { changes: changes / ((x1 - x0) * (y1 - y0)), kept: kept / ((x1 - x0) * (y1 - y0)) };
    }, PIX);
    check("under Pixelate there are only blocks", blocks.changes < 0.09 && blocks.kept < 0.005, JSON.stringify(blocks));

    const eq = await E(async () => {
      const { finished } = await import("./shot/render.js");
      SE.select([]);
      SE.stage.view = { s: 1, ox: -200, oy: -60 };
      SE.stage.drawNow();
      const { pic } = SE.stage, w = pic.width, h = pic.height, a = pic.getContext("2d").getImageData(0, 0, w, h).data, b = finished(SE.doc, SE.env).getContext("2d").getImageData(200, 60, w, h).data;
      let off = 0, most = 0;
      for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) off++; most = Math.max(most, d); }
      return { off, most, w, h };
    });
    check("at 100 % the screen is the saved picture, pixel by pixel", eq.off === 0, JSON.stringify(eq));
    for (const s of [0.5, 0.37, 2]) {
      const far = await E(async (z) => {
        const { finished } = await import("./shot/render.js");
        SE.stage.view = { s: z, ox: 0, oy: 0 };
        SE.stage.drawNow();
        const small = Object.assign(document.createElement("canvas"), { width: 300, height: 200 }), x = small.getContext("2d", { willReadFrequently: true });
        const read = (c, sw, sh) => { x.imageSmoothingQuality = "high"; x.drawImage(c, 0, 0, sw, sh, 0, 0, 300, 200); return x.getImageData(0, 0, 300, 200).data; };
        const w = Math.min(1280 * z, SE.stage.pic.width), h = Math.min(720 * z, SE.stage.pic.height);
        const a = read(SE.stage.pic, w, h), b = read(finished(SE.doc, SE.env), w / z, h / z);
        let sum = 0;
        for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
        return sum / a.length;
      }, s);
      check(`at ${s * 100} % it looks the same`, far < 3, far.toFixed(2));
    }
    await E(() => SE.stage.fit());

    for (let i = 0; i < 4; i++) await page.keyboard.press("Control+z");
    check("four steps back to the original", (await p.layers()).length === 0 && !(await E(() => SE.dirty)) && (await p.pixels(same)) === 0);
    for (let i = 0; i < 4; i++) await page.keyboard.press("Control+Shift+z");
    check("and forward again", JSON.stringify(await p.layers()) === JSON.stringify(l));

    await page.keyboard.press("v");
    await p.click(600, 170);
    check("a click on its line selects the rectangle", (await page.locator(".sx-set .sx-h").textContent()) === "Rectangle");
    await p.drag([600, 170], [650, 220]);
    let now = (await p.layers())[1];
    check("it moves with the mouse", Math.abs(now.x - l[1].x - 50) <= 1 && Math.abs(now.y - l[1].y - 50) <= 1, JSON.stringify([now.x, now.y]));
    await p.drag([now.x + now.w, now.y + now.h], [now.x + now.w + 40, now.y + now.h + 30]);
    const wide = (await p.layers())[1];
    check("a corner changes its size, the opposite corner stays", Math.abs(wide.w - now.w - 40) < 2 && Math.abs(wide.h - now.h - 30) < 2 && Math.abs(wide.x - now.x) < 0.01, JSON.stringify(wide));
    const clash = await E(() => {
      const theirs = "[data-page],[data-tab],[data-size],[data-clip],[data-act],[data-v],[data-folder],[data-m],[data-corner],[data-theme]", sel = SE.sel, tool = SE.tool, found = new Set();
      const look = () => document.querySelectorAll(`.sx-ed :is(${theirs})`).forEach((e) => found.add(e.outerHTML.slice(0, 90)));
      for (const b of document.querySelectorAll("[data-tool]")) { if (b.dataset.tool === "drop") continue; SE.use(b.dataset.tool); look(); }
      SE.use(tool);
      for (const l of SE.doc.layers) { SE.select([l.id]); look(); }
      SE.select(sel);
      return [...found];
    });
    check("no button of the editor is also one of the library behind it", !clash.length, clash.join(" "));
    await page.click(".sx-colors [data-val='#34c759']");
    const slide = page.locator(".sx-slide input").first();
    await slide.focus();
    await page.keyboard.press("End");
    await p.still();
    now = (await p.layers())[1];
    check("the panel changes color and thickness", now.stroke === "#34c759" && now.sw > wide.sw * 2, JSON.stringify([now.stroke, now.sw]));
    await page.keyboard.press("Tab");

    await page.locator(".sx-layer", { hasText: "Arrow" }).locator('[data-l="hide"]').click();
    check("a layer can be hidden", (await p.layers())[0].hidden === true);
    await page.locator(".sx-layer", { hasText: "Arrow" }).locator('[data-l="lock"]').click();
    await page.locator(".sx-layer", { hasText: "Rectangle" }).dblclick();
    await page.keyboard.type("Enemy");
    await page.keyboard.press("Enter");
    check("and renamed", (await p.layers())[1].name === "Enemy" && (await page.locator(".sx-ln").allTextContents()).includes("Enemy"));
    const row = async (name) => page.locator(".sx-layer", { hasText: name }).boundingBox();
    const from = await row("Arrow"), to = await row("Nice one");
    await page.mouse.move(from.x + 40, from.y + 16); await page.mouse.down(); await page.mouse.move(to.x + 40, to.y + 4, { steps: 5 }); await page.mouse.up();
    check("and dragged to the top", (await p.layers()).at(-1).type === "arrow", (await p.layers()).map((x) => x.type).join());
    await page.locator(".sx-layer", { hasText: "Enemy" }).click();
    await page.keyboard.press("Control+d");
    check("Ctrl+D makes a copy and selects it", (await p.layers()).length === 5 && (await E(() => SE.sel[0] === SE.doc.layers.at(-1).id)));
    await page.keyboard.press("Delete");
    check("Delete takes it away", (await p.layers()).length === 4);

    await page.keyboard.press("t");
    await p.click(l[3].x + 20, l[3].y + 20);
    check("a click on a text opens it again", (await page.locator(".sx-write").inputValue()) === "Nice one\ntwo lines");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("GG");
    await page.keyboard.press("Enter");
    check("and changes its words", (await p.layers()).find((x) => x.type === "text").text === "GG");

    await page.locator(".sx-layer", { hasText: "Enemy" }).click();
    await page.locator(".sx-slide input").first().focus();
    await page.keyboard.press("ArrowLeft");
    await page.locator(".sx-layer", { hasText: "Pixelate" }).click();
    check("the panel follows the selection, also after a slider was used", (await page.locator(".sx-set .sx-h").textContent()) === "Pixelate");
    const steps = await E(() => SE.hist.past.length);
    await page.locator(".sx-layer", { hasText: "Arrow" }).click();
    await page.keyboard.press("Delete"); await page.keyboard.press("Delete");
    check("Delete on a locked layer is no step", (await E(() => SE.hist.past.length)) === steps);
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    await page.click('[data-sx="more"]');
    await page.keyboard.press("Escape");
    check("Esc closes the menu and nothing else", await E(() => !!SE && $("#confirm").hidden && !document.querySelector(".sx-menu")));
    const asks = E(() => edCloseAsk());
    await page.waitForFunction(() => !$("#confirm").hidden);
    await page.click('#confirm [data-c="no"]');
    await asks;
    check("a keybind that opens another page asks first", await E(() => !!SE && SE.doc.layers.length === 4));

    const compare = await page.locator('[data-sx="compare"]').boundingBox();
    await page.mouse.move(compare.x + 10, compare.y + 10); await page.mouse.down(); await p.still();
    check("Compare shows the original while it is held", await E(() => SE.comparing && SE.shownDoc.layers.length === 0));
    await page.mouse.up(); await p.still();
    check("and the edit after that", await E(() => !SE.comparing));
    await p.close();
  }
  {
    const p = await open(), { page, E } = p;
    await p.drag([640, 360], [900, 500], { key: "r" });
    await p.drag([200, 100], [1000, 600], { key: "c" });
    let crop = await E(() => SE.doc.crop);
    check("a crop is drawn", Math.abs(crop.x - 200) < 3 && Math.abs(crop.w - 800) < 4, JSON.stringify(crop));
    await page.locator('.sx-chips [data-val="1:1"]').click();
    crop = await E(() => SE.doc.crop);
    check("and set to a shape", crop.w === crop.h, JSON.stringify(crop));
    const cut = await p.pixels((out, src, c) => { let n = 0; for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) for (let k = 0; k < 3; k++) if (out.d[(y * out.w + x) * 4 + k] !== src.d[((y + c.y) * src.w + x + c.x) * 4 + k]) n++; return { n, w: out.w, h: out.h }; }, crop);
    check("the saved picture is that part, exactly", cut.n === 0 && cut.w === crop.w && cut.h === crop.h, JSON.stringify(cut));
    await page.keyboard.press("v");
    check("outside of Crop only that part is on screen", JSON.stringify(await E(() => SE.stage.shown)) === JSON.stringify(crop));
    await page.keyboard.press("c");
    await page.locator(".sx-set button", { hasText: "Turn right" }).click();
    const [layer] = await p.layers();
    check("a turn takes the layers along", Math.abs(layer.w - 140) < 3 && Math.abs(layer.h - 260) < 3 && Math.abs(layer.x - (720 - 500)) < 3, JSON.stringify(layer));
    await page.locator(".sx-set button", { hasText: "Reset" }).click();
    await page.keyboard.press("Control+z"); await page.keyboard.press("Control+z");
    check("undo goes through turn and reset", await E((c) => SE.doc.view.turn === 0 && JSON.stringify(SE.doc.crop) === c, JSON.stringify(crop)));
    await E(() => { SE.set({ ...SE.doc, crop: null, layers: [] }); SE.turn(1); });
    const turned = await p.pixels((out, src) => { let n = 0; for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) { const a = (y * src.w + x) * 4, b = (x * out.w + (src.h - 1 - y)) * 4; if (out.d[b] !== src.d[a] || out.d[b + 2] !== src.d[a + 2]) n++; } return { n, w: out.w }; });
    check("a turned picture has every pixel of the original", turned.n === 0 && turned.w === 720, JSON.stringify(turned));
    await p.close();
  }
  for (const dpr of [1, 1.25, 1.5]) {
    const p = await open({ dpr, w: 1300, h: 760, size: [2560, 1440] }), { page, E } = p;
    const ends = [[400, 300], [1500, 900]], [a, b] = [await p.at(...ends[0]), await p.at(...ends[1])];
    await page.keyboard.press("r");
    await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 4 }); await page.mouse.up();
    const [l] = await p.layers(), k = await E(() => SE.stage.view.s);
    check(`at ${dpr * 100} % scaling a drag lands under the mouse`, [l.x - 400, l.y - 300, l.x + l.w - 1500, l.y + l.h - 900].every((d) => Math.abs(d) <= 1.01 / k), JSON.stringify([l.x, l.y, l.w, l.h]));
    const m = (await p.at(1000, 700)).map(Math.round), spot = await E(([x, y]) => SE.stage.point({ clientX: x, clientY: y }), m);
    await page.mouse.move(...m);
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -240);
    await page.waitForFunction((from) => SE.stage.view.s > from * 3, k, { timeout: 5000 }).catch(() => {});
    const n = await p.at(...spot);
    check(`at ${dpr * 100} % the wheel zooms to the mouse`, Math.hypot(m[0] - n[0], m[1] - n[1]) < 1.5 && (await E(() => SE.stage.view.s)) > k * 3, JSON.stringify([m, n]));
    await page.keyboard.down("Space");
    await page.mouse.down(); await page.mouse.move(m[0] + 80, m[1] + 40, { steps: 3 }); await page.mouse.up();
    await page.keyboard.up("Space");
    const q = await p.at(...spot);
    check(`at ${dpr * 100} % Space moves the picture`, Math.abs(q[0] - n[0] - 80) < 1.5 && Math.abs(q[1] - n[1] - 40) < 1.5 && (await p.layers()).length === 1);
    await page.keyboard.press("Control+0");
    check("Ctrl+0 fits it again", await E(() => SE.stage.fitted));
    await p.close();
  }
  for (const ext of ["png", "jpg"]) {
    const p = await open({ ext, name: `Overwatch ${ext}` }), { page, E } = p, had = await E(() => S.clips.length);
    await p.drag([100, 100], [400, 300], { key: "r" });
    await page.keyboard.press("Control+c");
    check(`${ext}: Ctrl+C with a layer selected copies that, not the picture`, await E(() => !window.__mockShot));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+c");
    await page.waitForFunction(() => window.__mockShot);
    const sent = await E(() => ({ to: __mockShot.to, w: __mockShot.w, h: __mockShot.h, format: __mockShot.format, open: !!SE }));
    check(`${ext}: Ctrl+C copies and stays open`, sent.to === "clipboard" && sent.w === 1280 && sent.h === 720 && sent.format === ext && sent.open, JSON.stringify(sent));
    await page.click('[data-sx="more"]');
    await page.click('[data-sx="save-as"]');
    await page.waitForFunction(() => __mockShot.to === "file" && !SE.busy);
    check(`${ext}: Save as leaves the edit open and unsaved`, await E(() => !!SE && SE.dirty));
    await E(() => { SE.save("copy"); SE.host.leave(); });
    await page.waitForFunction(() => !SE);
    check(`${ext}: Ctrl+S adds a copy and shows it`, await E((n) => S.clips.length === n + 1 && __mockShot.to === "copy" && !!document.querySelector(".shot-viewer") && S.clips.some((c) => c.id === shot.id), had));
    await E(() => { closeClip(); seOpen(shot); });
    await page.waitForFunction(() => SE?.env.src);
    await p.still();
    await p.drag([100, 100], [400, 300], { key: "p" });
    await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
    check(`${ext}: leaving a changed picture asks first`, await E(() => !!SE && !$("#confirm").hidden));
    await page.click('#confirm [data-c="no"]');
    check(`${ext}: and stays when the answer is no`, await E(() => !!SE && SE.doc.layers.length === 1));
    await page.click('[data-sx="more"]');
    await page.click('[data-sx="replace"]');
    await page.waitForFunction(() => !SE);
    check(`${ext}: Replace original puts it in the place of the old one`, await E((n) => S.clips.length === n + 1 && !S.clips.some((c) => c.id === shot.id), had));
    await p.close();
  }
  {
    const p = await open(), { page, E } = p, words = () => E(() => SE.doc.layers.find((l) => l.type === "text"));
    await page.keyboard.press("t"); await p.click(300, 300);
    await page.keyboard.type("Hello");
    await page.click('.sx-colors [data-val="#34c759"]');
    await page.click('[data-tool="select"]');
    check("a color that is picked while a new text is typed counts for it", (await words())?.color === "#34c759" && (await words()).text === "Hello", JSON.stringify(await words()));
    await E(() => { SE.select([SE.doc.layers[0].id]); SE.write(SE.sel[0]); });
    await page.keyboard.press("End"); await page.keyboard.type(" world");
    await page.click('.sx-colors [data-val="#0a84ff"]');
    await page.locator(".sx-write").focus();
    await page.keyboard.press("Enter");
    check("and one that is changed later is kept, together with the new words", (await words()).color === "#0a84ff" && (await words()).text === "Hello world", JSON.stringify(await words()));
    await E(() => SE.write(SE.sel[0]));
    await page.keyboard.press("End"); await page.keyboard.type("!");
    await page.click('.sx-colors [data-val="#ffcc00"]');
    await page.locator(".sx-set button", { hasText: "Edit text" }).click();
    await page.keyboard.type("!");
    await page.keyboard.press("Enter");
    check("Edit text goes back to the words that are being typed", (await words()).text === "Hello world!!" && (await words()).color === "#ffcc00", JSON.stringify(await words()));
    const size = page.locator(".sx-slide", { hasText: "Size" }).locator("input"), box = page.locator(".sx-write");
    await E(() => SE.write(SE.sel[0]));
    await page.keyboard.press("End"); await page.keyboard.type(" more");
    await page.click('.sx-colors [data-val="#ffffff"]');
    check("after a color the keyboard is back in the text", await E(() => document.activeElement?.className === "sx-write"));
    await size.focus();
    await page.keyboard.press("Escape");
    check("Escape drops the new words, also from the panel", (await words()).text === "Hello world!!" && (await box.count()) === 0 && !(await E(() => SE.env.skip)));
    await page.keyboard.press("Escape"); await page.keyboard.press("t"); await p.click(700, 500);
    await page.keyboard.type("Typo");
    await size.focus();
    await page.keyboard.press("Backspace"); await page.keyboard.type("e");
    check("Backspace from the panel corrects a new text, it does not delete it", (await box.count()) === 1 && (await box.inputValue()) === "Type", await box.inputValue().catch(() => "gone"));
    await size.focus();
    await page.keyboard.press("Escape");
    check("and Escape drops it", (await box.count()) === 0 && (await p.layers()).length === 1);
    await page.click('[data-tool="select"]');
    await E(() => { SE.select([SE.doc.layers[0].id]); SE.write(SE.sel[0]); });
    await page.keyboard.press("End"); await page.keyboard.type("ab");
    await page.click('[data-sx="compare"]');
    await page.keyboard.press("Backspace"); await page.keyboard.type("r");
    check("after Compare the keys still go to the text", (await box.inputValue()) === "Hello world!!ar" && (await E(() => SE.tool)) === "select");
    await page.click('[data-sx="compare"]');
    await page.keyboard.press("Space");
    check("Space after Compare is a space, not Compare again", (await box.inputValue()) === "Hello world!!ar " && !(await E(() => SE.comparing)));
    await page.keyboard.press("Backspace");
    await size.focus();
    await E(() => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", code: "KeyR", bubbles: true, cancelable: true })));
    check("a Korean letter after a slider goes to the text and picks no tool", (await E(() => SE.tool)) === "select" && (await E(() => document.activeElement?.className === "sx-write")));
    await size.focus();
    await page.keyboard.press("Shift+Enter");
    check("Shift+Enter from a slider starts a new line", (await box.inputValue()).includes("\n"));
    await page.keyboard.press("Backspace");
    await page.locator(".sx-set .dd-btn").first().click();
    await page.keyboard.press("Escape");
    await page.keyboard.type("p"); await page.keyboard.press("Backspace"); await page.keyboard.type("t");
    check("also after the font list was opened and closed", (await box.inputValue()) === "Hello world!!art" && (await E(() => !DD.list)), await box.inputValue());
    await page.locator(".sx-color.pick").first().click();
    await page.keyboard.press("Escape");
    check("and after the color picker", (await page.locator(".cpk").count()) === 0 && (await E(() => document.activeElement?.className === "sx-write")));
    await page.locator(".sx-set .dd-btn").first().click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    check("Enter finishes the text from there", (await box.count()) === 0 && (await words()).text === "Hello world!!art" && (await E(() => !DD.list)));
    await page.locator(".sx-set .dd-btn").first().click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    check("the shortcuts work after the font list too", (await words()).text === "Hello world!!");
    await E(() => { SE.select([SE.doc.layers[0].id]); });
    await E(() => SE.write(SE.sel[0]));
    await page.locator(".sx-set button", { hasText: "Delete" }).click();
    check("deleting a text while it is typed takes the field away too", (await p.layers()).length === 0 && (await page.locator(".sx-write").count()) === 0);
    await p.drag([100, 100], [300, 200], { key: "r" }); await p.drag([500, 300], [700, 400], { key: "e" });
    await page.keyboard.press("t"); await p.click(300, 550); await page.keyboard.type("Gone"); await page.keyboard.press("Enter");
    await E(() => SE.write(SE.sel[0]));
    await page.keyboard.press("Control+a"); await page.keyboard.press("Backspace");
    await page.locator(".sx-layer", { hasText: "Gone" }).hover();
    await page.locator(".sx-layer", { hasText: "Gone" }).locator('[data-l="hide"]').click();
    check("hiding a text that was just emptied takes it away", (await p.layers()).every((l) => l.type !== "text"));
    await page.click('[data-tool="select"]');
    await page.locator(".sx-layer").first().dblclick();
    await page.locator(".sx-name").dblclick();
    await page.keyboard.press("Control+a"); await page.keyboard.type("Ring");
    await page.click('[data-tool="arrow"]');
    check("a click on a button finishes the name of a layer", (await page.locator(".sx-name").count()) === 0 && (await page.locator(".sx-ln").allTextContents()).includes("Ring") && (await E(() => SE.tool)) === "arrow", (await page.locator(".sx-ln").allTextContents()).join());
    await page.keyboard.press("v");
    check("and the shortcuts are back", (await E(() => SE.tool)) === "select");
    await page.locator(".sx-layer", { hasText: "Ring" }).dblclick();
    await page.keyboard.press("Control+a"); await page.keyboard.type("Other");
    const past = await E(() => { const n = SE.hist.past.length; SE.set({ ...SE.doc, layers: SE.doc.layers.filter((l) => l.name !== "Ring") }); return n; });
    await page.keyboard.press("Enter");
    check("a name for a layer that is gone changes nothing", (await E(() => SE.hist.past.length)) === past + 1 && !(await E(() => SE.panel.renaming)));
    await page.keyboard.press("Control+z");
    const row = await page.locator(".sx-layer").first().boundingBox(), order = await E(() => SE.doc.layers.map((l) => l.type).join());
    await page.mouse.move(row.x + 60, row.y + 10); await page.mouse.down(); await page.mouse.move(row.x + 60, row.y + 60, { steps: 4 });
    await E(() => window.dispatchEvent(new Event("blur")));
    await page.mouse.up();
    check("dragging a layer ends when the window loses the mouse", (await page.locator(".sx-layer:is(.moving, .before, .after)").count()) === 0 && (await E(() => SE.doc.layers.map((l) => l.type).join())) === order);
    await E(() => SE.panel.pick(document.querySelector(".sx-color.pick"), [...SE.panel.fields.values()].find((f) => f.kind === "color")));
    check("the color picker opens", (await page.locator(".cpk").count()) === 1);
    await E(() => { SE.hist.saved = SE.hist.doc; seCancel(); });
    await page.waitForFunction(() => !SE);
    check("and closes with the editor", (await page.locator(".cpk").count()) === 0);
    await E(() => { closeClip(); seOpen(shot); });
    await page.waitForFunction(() => SE?.env.src);
    check("the window may close", await E(async () => !unsavedEdit() && (await closeEditOk())));
    await E(() => seOpen(shot));
    await page.waitForFunction(() => SE?.env.src);
    check("but not in the middle of saving", await E(async () => { SE.busy = true; const no = unsavedEdit() && !(await closeEditOk()) && !!SE; SE.busy = false; return no; }));
    await p.close();
  }
  {
    // An arrow key that is held moves the layer in one step.
    const p = await open(), { page, E } = p;
    for (const y of [100, 220, 340]) await p.drag([100, y], [300, y + 80], { key: "r" });
    await page.keyboard.press("v");
    const before = await E(() => { SE.select([SE.doc.layers[2].id]); return { past: SE.hist.past.length, x: SE.doc.layers[2].x }; });
    await page.keyboard.down("ArrowRight");
    for (let i = 0; i < 219; i++) await page.keyboard.down("ArrowRight");
    await page.keyboard.up("ArrowRight");
    check("a held arrow key moves by each repeat", (await p.layers())[2].x === before.x + 220);
    check("in one step of the history", (await E(() => SE.hist.past.length)) === before.past + 1, String(await E(() => SE.hist.past.length)));
    await page.keyboard.press("Control+z");
    check("one undo brings the layer back", (await p.layers())[2].x === before.x);
    for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
    check("and the steps before are all there", (await p.layers()).length === 0);
    for (let i = 0; i < 4; i++) await page.keyboard.press("Control+Shift+z");
    await E(() => { SE.select([SE.doc.layers[2].id]); });
    await page.keyboard.press("ArrowRight");
    check("after an undo or redo a new step begins", (await E(() => SE.hist.past.length)) === before.past + 2);
    await E(() => { SE.select([SE.doc.layers[0].id]); });
    await page.keyboard.press("ArrowDown");
    check("and for another layer too", (await E(() => SE.hist.past.length)) === before.past + 3);
    await page.waitForTimeout(1100);
    await page.keyboard.press("ArrowDown");
    check("and after a pause", (await E(() => SE.hist.past.length)) === before.past + 4);
    await p.close();
  }
  for (const [name, w, h, theme] of [["a small window", 980, 620, ""], ["1280 x 720", 1280, 720, ""], ["a light theme", 1280, 720, "morning"]]) {
    const p = await open({ w, h, theme });
    if (theme) check("the light theme is on", await p.E(() => parseInt(getComputedStyle(document.querySelector(".sx-side")).color.match(/\d+/)[0], 10) < 100));
    await p.drag([100, 100], [600, 300], { key: "r" });
    const bad = await p.E(() => {
      const out = [], all = document.querySelector(".sx-ed").getBoundingClientRect();
      for (const el of document.querySelectorAll(".sx-ed button, .sx-ed input, .sx-ed select, .sx-h")) {
        const r = el.getBoundingClientRect();
        if (!r.width || el.closest(".sx-layers")) continue;
        if (r.left < all.left - 1 || r.right > all.right + 1 || r.top < all.top - 1) out.push(el.title || el.textContent.trim() || el.className);
        if (el.matches("button") && el.scrollWidth > el.clientWidth + 2) out.push(`cut: ${el.textContent.trim()}`);
      }
      return out;
    });
    check(`everything fits in ${name}`, !bad.length, bad.join(", "));
    await p.close();
  }
  await end();
})().catch((e) => { console.error(e); process.exit(2); });
