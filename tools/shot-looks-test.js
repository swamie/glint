// Adjust, filters, backgrounds, sizes and templates of the screenshot editor.
const { start, check } = require("./shot-page.js");

/** How far the screen is from the saved picture, both at the same size: at full size, or as the screen shows it when fitted. */
const against = (p, fitted = false) => p.E(async (fit) => {
  const { finished, newCanvas } = await import("./shot/render.js");
  const { pageRect, outSize } = await import("./shot/frame.js");
  SE.select([]); SE.mouse = null;
  const keep = SE.stage.view, was = SE.stage.fitted, r = pageRect(SE.doc), k = fit ? 0.45 : outSize(SE.doc).scale;
  SE.stage.fitted = false;
  SE.stage.view = { s: k, ox: -r.x * k, oy: -r.y * k };
  SE.stage.drawNow();
  let out = finished(SE.doc, SE.env);
  if (fit) { const c = newCanvas(Math.round(r.w * k), Math.round(r.h * k)), x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(out, 0, 0, c.width, c.height); out = c; }
  const w = Math.min(SE.stage.pic.width, out.width) - 1, h = Math.min(SE.stage.pic.height, out.height) - 1;
  const a = SE.stage.pic.getContext("2d").getImageData(0, 0, w, h).data, b = out.getContext("2d").getImageData(0, 0, w, h).data;
  SE.stage.view = keep; SE.stage.fitted = was;
  let sum = 0, most = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; most = Math.max(most, d); }
  return { mean: +(sum / a.length).toFixed(3), most };
}, fitted);
const scene = (x, w, h) => {
  const g = x.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, "#20304a"); g.addColorStop(0.5, "#c98a4b"); g.addColorStop(1, "#1f5a2c");
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  for (let i = 0; i < 60; i++) { x.fillStyle = `hsl(${i * 37} 60% ${20 + (i % 6) * 11}%)`; x.beginPath(); x.arc((i * 193) % w, (i * 101) % h, 12 + (i % 5) * 9, 0, 7); x.fill(); }
};

(async () => {
  const { open, end } = await start();
  const part = async (p, id) => { await p.E(() => { SE.use("select"); SE.select([]); }); await p.page.click(`[data-part="${id}"]`); await p.still(); };
  const slide = async (p, label, key) => { const s = p.page.locator(".sx-slide", { has: p.page.locator(`span:text-is("${label}")`) }).locator("input"); await s.focus(); await p.page.keyboard.press(key); await p.still(); };
  const mean = (out) => { const s = [0, 0, 0]; for (let i = 0; i < out.d.length; i += 4) for (let c = 0; c < 3; c++) s[c] += out.d[i + c]; return s.map((v) => v / (out.d.length / 4)); };

  {
    const p = await open({ draw: scene }), { page, E } = p;
    const flat = await p.pixels(mean);
    await part(p, "adjust");
    const expect = {
      Exposure: (a) => a[0] > flat[0] + 10, Contrast: () => true, Highlights: () => true, Shadows: (a) => a[1] > flat[1], Saturation: () => true, Vibrance: () => true,
      Temperature: (a) => a[0] - a[2] > flat[0] - flat[2] + 10, Tint: (a) => a[1] < flat[1] - 3, Sharpness: () => true, Vignette: (a) => a[1] < flat[1] - 5, Grain: () => true,
    };
    for (const [label, right] of Object.entries(expect)) {
      await slide(p, label, "End");
      const now = await p.pixels(mean), moved = await p.pixels((out, src) => { let n = 0; for (let i = 0; i < out.d.length; i += 4) if (Math.abs(out.d[i] - src.d[i]) + Math.abs(out.d[i + 1] - src.d[i + 1]) + Math.abs(out.d[i + 2] - src.d[i + 2]) > 5) n++; return n / (out.d.length / 4); });
      check(`${label}: changes the picture the right way`, moved > 0.01 && right(now), `${now.map((v) => v.toFixed(1))} ${moved.toFixed(2)}`);
      const full = await against(p), small = await against(p, true), loose = ["Sharpness", "Grain"].includes(label);
      check(`${label}: the screen is what is saved`, full.most <= 1 && small.mean < (loose ? 6 : 1.5), JSON.stringify([full, small]));
      await page.keyboard.press("Control+z");
      check(`${label}: undo gives back every pixel`, (await p.pixels((out, src) => out.d.every((v, i) => v === src.d[i]))) && !(await E(() => SE.doc.adjust)));
    }
    await slide(p, "Exposure", "End");
    await slide(p, "Exposure", "Home");
    const dark = await p.pixels(mean);
    check("a slider goes both ways", dark[0] < flat[0] - 10, dark.join());
    await page.locator(".sx-set button", { hasText: "Reset" }).click();
    check("Reset takes everything back", await E(() => !SE.doc.adjust));
    await page.locator(".sx-set button", { hasText: "Auto" }).click();
    check("Auto sets the sliders, not only the picture", await E(() => !!SE.doc.adjust && Object.keys(SE.doc.adjust).length >= 2), JSON.stringify(await E(() => SE.doc.adjust)));
    await p.close();
  }
  {
    const p = await open({ draw: scene });
    const hand = await p.E(async () => {
      const { Looks } = await import("./shot/look.js"), { FILTERS } = await import("./shot/filters.js");
      const src = await createImageBitmap(SE.env.src, 200, 100, 220, 140), a = new Looks(), b = new Looks(), out = [];
      b.card = undefined;
      for (const f of FILTERS) {
        const doc = { filter: { id: f.id, look: f.look, strength: 0.8 }, adjust: { exposure: 12, highlights: -30, shadows: 40, sharpness: 50, temperature: -20 } };
        const read = (l) => l.of(src, doc, 1).getContext("2d").getImageData(0, 0, 220, 140).data, one = read(a), two = read(b);
        let most = 0;
        for (let i = 0; i < one.length; i++) most = Math.max(most, Math.abs(one[i] - two[i]));
        out.push([f.id, most]);
      }
      const card = !!a.card;
      a.end(); b.end();
      return { card, out };
    });
    check("without a graphics card every filter looks the same", hand.card && hand.out.length >= 10 && hand.out.every(([, d]) => d <= 2), JSON.stringify(hand));
    const tiles = await p.E(async () => {
      const { Looks } = await import("./shot/look.js"), doc = { adjust: { contrast: 40, sharpness: 80 } }, a = new Looks(), b = new Looks();
      b.engine().most = 300;
      const read = (l) => l.of(SE.env.src, doc, 1).getContext("2d").getImageData(0, 0, 1280, 720).data, one = read(a), two = read(b);
      a.end(); b.end();
      return one.every((v, i) => v === two[i]);
    });
    check("a picture in parts has no seams", tiles);
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await part(p, "filters");
    const cards = await page.locator(".sx-filter").count();
    check("None and at least ten filters", cards >= 11, cards);
    const thumbs = await E(() => [...document.querySelectorAll("[data-thumb]")].map((c) => c.toDataURL()));
    check("each thumbnail is another picture", new Set(thumbs).size === cards, new Set(thumbs).size);
    for (let i = 1; i < cards; i++) {
      await page.locator(".sx-filter > button:first-child").nth(i).click();
      await p.still();
      const id = await E(() => SE.doc.filter.id), full = await against(p);
      check(`${id}: the screen is what is saved`, full.most <= 1, JSON.stringify(full));
    }
    await slide(p, "Strength", "Home");
    check("at strength 0 the picture is the original", await p.pixels((out, src) => out.d.every((v, i) => Math.abs(v - src.d[i]) <= 1)));
    await slide(p, "Strength", "End");
    await part(p, "adjust");
    await slide(p, "Temperature", "End");
    await part(p, "filters");
    const before = await p.pixels(mean);
    await page.locator(".sx-set button", { hasText: "Save as filter" }).click();
    await page.keyboard.type("Mine");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".sx-filter.on")?.textContent.includes("Mine"));
    const after = await p.pixels(mean);
    check("an own filter holds the adjustments too", await E(() => !SE.doc.adjust && SE.doc.filter.look.temperature > 0 && SE.doc.filter.look.contrast > 0), JSON.stringify([before, after]));
    await page.locator(".sx-filter > button:first-child").first().click();
    await page.locator(".sx-filter", { hasText: "Mine" }).hover();
    await page.locator(".sx-filter", { hasText: "Mine" }).locator(".sx-x").click();
    check("and can be deleted", (await page.locator(".sx-filter").count()) === cards);
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await part(p, "background");
    for (const kind of ["color", "gradient", "blur"]) {
      await page.click(`.sx-set .chip[data-val="${kind}"]`);
      await p.still();
      const eq = await against(p), size = await p.pixels((out) => [out.w, out.h, out.d.every((v, i) => i % 4 !== 3 || v === 255)]);
      check(`${kind}: larger than the picture, nothing see-through`, size[0] > 1280 && size[1] > 720 && size[2], size.join());
      check(`${kind}: the screen is what is saved`, eq.most <= 4 && eq.mean < 0.01, JSON.stringify(eq));
      const inner = await p.pixels((out, src) => { const px = (out.w - src.w) / 2, py = (out.h - src.h) / 2; let n = 0; for (let y = 200; y < 500; y++) for (let x = 100; x < 1100; x++) for (let c = 0; c < 3; c++) if (out.d[((y + py) * out.w + x + px) * 4 + c] !== src.d[(y * src.w + x) * 4 + c]) n++; return n; });
      check(`${kind}: the screenshot itself keeps every pixel`, inner === 0, inner);
    }
    const png = await E(() => new Promise((r) => { const c = Object.assign(document.createElement("canvas"), { width: 400, height: 300 }), x = c.getContext("2d"); x.fillStyle = "#123456"; x.fillRect(0, 0, 400, 300); c.toBlob(async (b) => { const made = await SE.pictures.open(b); SE.set({ ...SE.doc, frame: { ...SE.doc.frame, kind: "picture", asset: made.asset, shadow: false } }); r(true); }); }));
    check("an own picture lies behind it", png && (await p.pixels((out) => [...out.d.slice(0, 3)].join())) === "18,52,86");
    await E(() => SE.set({ ...SE.doc, crop: { x: 300, y: 100, w: 400, h: 300 }, layers: [{ id: "h", type: "hide", mode: "solid", color: "#ff0000", x: 200, y: 50, w: 300, h: 200 }, { id: "s", type: "spot", shape: "rect", dim: 0.6, soft: 0, radius: 0, x: 420, y: 260, w: 100, h: 60 }] }));
    const eq = await against(p);
    check("also with a crop, a hidden part and a spotlight", eq.most <= 2, JSON.stringify(eq));
    await page.keyboard.press("c");
    await p.still();
    check("the crop tool shows the plain picture", await E(() => SE.env.bare && SE.stage.shown.w === 1280));
    await page.keyboard.press("v");
    await p.still();
    check("and the background is back after it", await E(() => !SE.env.bare && SE.stage.shown.w > 400 && SE.stage.shown.w < 500), await E(() => SE.stage.shown.w));
    await p.close();
  }
  {
    // The secret is a pattern that only the hidden box holds. Nothing of it may show up behind the picture or in a magnifier.
    const p = await open({ draw: (x, w, h) => { x.fillStyle = "#336699"; x.fillRect(0, 0, w, h); x.fillStyle = "#ff0000"; x.fillRect(400, 200, 400, 300); } }), { E } = p;
    await E(() => SE.set({ ...SE.doc, adjust: { contrast: 30 }, frame: { kind: "blur", pad: 20, radius: 0, shadow: false }, layers: [{ id: "h", type: "hide", mode: "solid", color: "#336699", x: 380, y: 180, w: 440, h: 340 }] }));
    const red = await p.pixels((out) => { let n = 0; for (let i = 0; i < out.d.length; i += 4) if (out.d[i] > out.d[i + 2]) n++; return n; });
    check("nothing that is hidden shows in the blurred background", red === 0, red);
    await E(() => SE.set({ ...SE.doc, adjust: null, frame: null, crop: { x: 0, y: 0, w: 380, h: 720 }, layers: [] }));
    await E(() => SE.set({ ...SE.doc, frame: { kind: "blur", pad: 20, radius: 0, shadow: false } }));
    check("what is cropped away is not in the background either", (await p.pixels((out) => { let n = 0; for (let i = 0; i < out.d.length; i += 4) if (out.d[i] > out.d[i + 2]) n++; return n; })) === 0);
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await part(p, "size");
    const want = { "16:9": 16 / 9, "1:1": 1, "4:5": 4 / 5, "9:16": 9 / 16, youtube: [1280, 720], discord: [960, 540], x: [1600, 900] };
    for (const frame of [null, { kind: "color", pad: 5 }]) for (const [id, w] of Object.entries(want)) {
      await E((f) => SE.set({ ...SE.doc, frame: f }), frame);
      await page.click(`.sx-set .chip[data-val="${id}"]`);
      await p.still();
      const [ow, oh, solid] = await p.pixels((out) => [out.w, out.h, out.d.every((v, i) => i % 4 !== 3 || v === 255)]);
      check(`${id}${frame ? " with a background" : ""}: the right size, no empty edge`, solid && (Array.isArray(w) ? ow === w[0] && oh === w[1] : Math.abs(ow / oh - w) < 0.005), `${ow}x${oh}`);
      const eq = await against(p);
      if (!check(`${id}${frame ? " with a background" : ""}: the screen is what is saved`, eq.mean < 0.6, JSON.stringify(eq))) break;
    }
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await E(async () => {
      const c = Object.assign(document.createElement("canvas"), { width: 200, height: 100 }), x = c.getContext("2d");
      x.fillStyle = "#00ff00"; x.fillRect(0, 0, 200, 100);
      await SE.pictures.add(await new Promise((r) => c.toBlob(r)), null, { mark: true });
      const { FILTERS } = await import("./shot/filters.js");
      SE.set({ ...SE.doc, size: "1:1", filter: { id: "mono", look: FILTERS.find((f) => f.id === "mono").look, strength: 1 }, frame: { kind: "gradient", pad: 8, radius: 30, shadow: true, color: "#112233", color2: "#445566", angle: 90 } });
    });
    await part(p, "templates");
    await page.locator(".sx-set button", { hasText: "Save as template" }).click();
    await page.keyboard.type("My posts");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sx-tpl");
    const had = await E(() => ({ ...SE.doc }));
    // On a slow computer the edit is kept by now and would open again.
    await E(async () => { await SE.auto.drop(); seClose(); });
    await p.edit();
    await E(() => SE.set({ ...SE.doc, layers: [{ id: "keep", type: "rect", x: 10, y: 10, w: 100, h: 50, stroke: "#ff0000", sw: 5 }] }));
    await part(p, "templates");
    await page.waitForSelector(".sx-tpl");
    await page.locator(".sx-tpl", { hasText: "My posts" }).locator("button").first().click();
    await page.waitForFunction(() => SE.doc.size === "1:1");
    const now = await E(() => ({ ...SE.doc })), mark = now.layers.find((l) => l.mark), old = had.layers[0];
    check("a template comes back in one click, after closing the editor", now.filter.id === "mono" && now.frame.kind === "gradient" && now.frame.radius === 30 && !!mark);
    check("the layers that were there stay", now.layers.some((l) => l.id === "keep"));
    check("the watermark sits where it was", ["x", "y", "w", "h"].every((k) => Math.abs(mark[k] - old[k]) < 0.5), JSON.stringify([mark, old]));
    check("and is drawn", (await p.pixels((out) => { let n = 0; for (let i = 0; i < out.d.length; i += 4) if (out.d[i] === 0 && out.d[i + 1] === 255 && out.d[i + 2] === 0) n++; return n; })) > 1000);
    await part(p, "templates");
    const steps = await E(() => SE.hist.past.length);
    await page.locator(".sx-tpl button").first().click();
    await page.waitForFunction((n) => SE.hist.past.length === n + 1, steps);
    check("twice does not add a second watermark", (await E(() => SE.doc.layers.filter((l) => l.mark).length)) === 1);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    check("undo takes the template off again", await E(() => !SE.doc.filter && !SE.doc.frame && SE.doc.layers.length === 1));
    await part(p, "templates");
    await page.locator(".sx-tpl").hover();
    await page.locator(".sx-tpl .sx-x").click();
    await p.still();
    check("and it can be deleted", (await page.locator(".sx-tpl").count()) === 0 && (await E(() => [...window.__mockStore.keys()].filter((k) => k.startsWith("tpl-")).length)) === 0);
    const gone = await E(async () => { const { look } = SE.env; await import("./shot/look.js"); SE.set({ ...SE.doc, adjust: { exposure: 20 } }); SE.stage.drawNow(); const had = look.done.size; seClose(); return [had, look.done.size, look.levels.size, look.card]; });
    check("closing frees everything", gone[0] > 0 && !gone[1] && !gone[2] && !gone[3], JSON.stringify(gone));
    await p.close();
  }
  {
    const p = await open({ draw: scene }), { page, E } = p;
    await E(() => { SE.set({ ...SE.doc, frame: { kind: "color", pad: 20, color: "#223344" } }); });
    await page.keyboard.press("t");
    await p.click(300, -100);
    await page.keyboard.type("Above"); await page.keyboard.press("Enter");
    check("text can lie on the background", (await p.layers())[0]?.text === "Above" && (await p.layers())[0].y < 0);
    await E(async () => {
      SE.set({ ...SE.doc, frame: null, size: "9:16", layers: [] });
      const c = Object.assign(document.createElement("canvas"), { width: 200, height: 100 }); c.getContext("2d").fillRect(0, 0, 200, 100);
      window.logo = await new Promise((r) => c.toBlob(r));
      await SE.pictures.add(logo, null, { mark: true });
    });
    const inPage = () => E(async () => { const { pageRect } = await import("./shot/frame.js"), r = pageRect(SE.doc), l = SE.doc.layers.at(-1); return l.x >= r.x - 1 && l.x + l.w <= r.x + r.w + 1; });
    check("a watermark lies inside a cut size", await inPage());
    for (const how of ["left", "right"]) { await E((h) => SE.align(h), how); check(`Align ${how} stays inside a cut size`, await inPage()); }
    await E(async () => { SE.set({ ...SE.doc, size: null, layers: [] }); await SE.pictures.add(logo); await SE.pictures.keepMark(SE.doc.layers[0]); SE.select([]); });
    await part(p, "templates");
    check("a picture saved as a watermark goes into a template", !(await page.locator(".sx-set button", { hasText: "Save as template" }).isDisabled()) && (await E(() => SE.doc.layers[0].mark)));
    await E(() => { const h1 = { id: "h1", type: "hide", mode: "blur", strength: 1, x: -200, y: 100, w: 150, h: 300 }; SE.set({ ...SE.doc, frame: { kind: "blur", pad: 25, radius: 0, shadow: false }, layers: [h1] }); SE.stage.drawNow(); SE.set({ ...SE.doc, layers: [h1, { id: "h2", type: "hide", mode: "solid", color: "#ff0000", x: 0, y: 0, w: 1280, h: 720 }] }); });
    const red = await p.pixels((out) => { const x = 320 - 125, y = 320 + 250, i = (y * out.w + x) * 4; return [...out.d.slice(i, i + 3)]; });
    check("a hidden part over the blurred background follows what is hidden later", red[0] > 240 && red[1] < 15 && red[2] < 15, red.join());
    const huge = await E(async () => { const { outSize } = await import("./shot/frame.js"), { newDoc } = await import("./shot/doc.js"), d = { ...newDoc(9600, 2160), size: "9:16", frame: { kind: "color", pad: 30 } }, o = outSize(d); return { ...o, plain: outSize(newDoc(9600, 2160)) }; });
    check("a tall background around several monitors stays within what a canvas can hold", huge.w * huge.h <= 50.1e6 && Math.abs(huge.w / huge.h - 9 / 16) < 0.001 && huge.plain.w === 9600, JSON.stringify(huge));
    await p.close();
  }
  await end();
})().catch((e) => { console.error(e); process.exit(2); });
