"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const PORT = 8826;
const URL = `http://127.0.0.1:${PORT}/ui/index.html`;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webp": "image/webp", ".woff2": "font/woff2", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => (err ? (res.writeHead(404), res.end("not found")) : (res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }), res.end(data))));
});
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };
const SHOTS = process.env.SHOTS || "";
const INTRO = "This is a new Suggestions button. We are always looking to appeal to our userbase and improve Glint as much as possible. If you have any ideas, please submit them here.";

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch();
  const errors = [];
  const open = async (stored, size = { width: 1400, height: 860 }) => {
    const ctx = await browser.newContext({ viewport: size });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((s) => { if (!localStorage.length) for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); }, stored);
    await page.goto(URL);
    await page.waitForFunction(() => typeof S === "object" && S.status && S.settings && typeof sgBegun !== "undefined" && sgBegun);
    return page;
  };
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  const picture = (page, w, h, noise) => page.evaluate(async ([w, h, noise]) => {
    const cv = new OffscreenCanvas(w, h), ctx = cv.getContext("2d");
    const im = ctx.createImageData(w, h);
    for (let i = 0; i < im.data.length; i++) im.data[i] = i % 4 === 3 ? 255 : noise ? (Math.random() * 256) | 0 : (i / 997) & 255;
    ctx.putImageData(im, 0, 0);
    const b = new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer());
    let s = "";
    for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
    return btoa(s);
  }, [w, h, noise]).then((b64) => ({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") }));

  let page = await open({});
  await page.waitForTimeout(1500);
  check("a new install gets no popup", await page.evaluate(() => !document.querySelector(".sg-intro") && localStorage.getItem("glint.suggestIntro") === "1"));
  await page.context().close();

  page = await open({ "glint.seenVersion": "2.5.0" });
  await page.waitForSelector(".wn-dlg");
  await page.waitForTimeout(1500);
  check("after an update the popup waits until What's new is closed", await page.evaluate(() => !document.querySelector(".sg-intro")));
  await page.keyboard.press("Escape");
  await page.waitForSelector(".sg-intro");
  check("the popup has the owner's text", (await page.locator(".sg-intro p").textContent()) === INTRO);
  check("the popup points at the light bulb", await page.evaluate(() => {
    const b = document.querySelector("#sg-slot .sg-btn").getBoundingClientRect(), r = document.querySelector(".sg-intro").getBoundingClientRect();
    const tip = r.left + parseFloat(document.querySelector(".sg-intro").style.getPropertyValue("--tip"));
    return r.top > b.bottom && r.top - b.bottom < 20 && Math.abs(tip - (b.left + b.width / 2)) < 2;
  }));
  await shot(page, "intro");
  await page.reload();
  await page.waitForSelector(".sg-intro");
  check("the popup comes back after a restart until it is answered", true);
  await page.locator('[data-sg-intro="later"]').click();
  await page.reload();
  await page.waitForFunction(() => typeof sgBegun !== "undefined" && sgBegun);
  await page.waitForTimeout(1500);
  check("Not now ends the popup for good", await page.evaluate(() => !document.querySelector(".sg-intro")));
  await page.context().close();

  page = await open({ "glint.seenVersion": "2.5.0" }, { width: 900, height: 620 });
  await page.waitForSelector(".wn-dlg");
  await page.keyboard.press("Escape");
  await page.locator('[data-sg-intro="open"]').click();
  await page.waitForSelector(".sg-dlg");
  check("the popup's button opens the dialog and ends the popup", await page.evaluate(() => !document.querySelector(".sg-intro") && localStorage.getItem("glint.suggestIntro") === "1"));
  check("the dialog fits a small window", await page.evaluate(() => { const r = document.querySelector(".sg-dlg .bug-box").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
  await shot(page, "small");
  await page.context().close();

  page = await open({});
  check("the light bulb sits right after the Feedback button", await page.evaluate(() => document.getElementById("fb-slot").nextElementSibling.id === "sg-slot" && document.querySelector(".sg-btn").title === "Suggest an idea"));
  await page.locator(".sg-btn").click();
  await page.waitForSelector(".sg-dlg");
  check("the text field has the focus", await page.evaluate(() => document.activeElement.matches(".sg-text")));
  check("Send is off without text", await page.locator(".sg-send").isDisabled());
  await page.locator(".sg-text").fill("More");
  check("Send is off for a word", await page.locator(".sg-send").isDisabled() && (await page.locator(".sg-hint").textContent()) === "Write a few more words");
  await page.locator(".sg-text").fill("offline: sort clips by length");
  await page.locator(".sg-name").fill("Sam");
  await page.locator(".sg-file").setInputFiles([await picture(page, 3840, 2160, false), { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("no") }]);
  await page.waitForFunction(() => sgDraft.shots.length === 1 && !sgAdding);
  check("a file that is no picture is refused", (await page.locator(".sg-dlg .bug-err").textContent()) === "Only pictures can be added.");
  await page.locator(".sg-file").setInputFiles({ name: "b.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
  await page.waitForFunction(() => /could not be opened/.test(document.querySelector(".sg-dlg .bug-err").textContent));
  check("a broken picture is refused", await page.evaluate(() => sgDraft.shots.length === 1));
  const noisy = await picture(page, 1920, 1080, true);
  await page.evaluate((b64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "image.png", { type: "image/png" }));
    document.querySelector(".sg-text").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, noisy.buffer.toString("base64"));
  await page.waitForFunction(() => sgDraft.shots.length === 2 && !sgAdding);
  check("a pasted picture is added", true);
  await page.locator(".sg-file").setInputFiles([await picture(page, 640, 360, false), await picture(page, 640, 360, false)]);
  await page.waitForFunction(() => sgDraft.shots.length === 3 && !sgAdding);
  check("a fourth screenshot is refused", (await page.locator(".sg-dlg .bug-err").textContent()) === "You can add up to 3 screenshots." && await page.locator(".sg-add").isDisabled() && (await page.locator(".sg-shot").count()) === 3);
  const sizes = await page.evaluate(() => Promise.all(sgDraft.shots.map(async (s) => { const b = await (await fetch(s)).blob(); const p = await createImageBitmap(b); return { type: b.type, bytes: b.size, w: p.width, h: p.height }; })));
  check("screenshots are JPEG, at most 1 MB and 2560 wide", sizes.every((s) => s.type === "image/jpeg" && s.bytes <= 1048576 && s.w <= 2560 && Math.abs(s.w / s.h - 16 / 9) < 0.01), sizes.map((s) => `${s.w}x${s.h} ${Math.round(s.bytes / 1024)} KB`).join(", "));
  await page.locator(".sg-del").nth(1).click();
  check("a screenshot can be removed", (await page.locator(".sg-shot").count()) === 2 && !(await page.locator(".sg-add").isDisabled()));
  await page.locator(".sg-sent summary").click();
  check("What will be sent lists everything", /^Suggestion · Glint [\d.]+\n\noffline: sort clips by length\n\nName for credit: Sam\nScreenshots: 2\nGlint: [\d.]+ · language en$/.test(await page.locator(".sg-preview").textContent()));
  await shot(page, "dialog");

  await page.locator(".sg-send").click();
  await page.waitForFunction(() => !sgSending && !document.querySelector(".sg-dlg .bug-err").hidden);
  check("a failed send says why and keeps the draft", (await page.locator(".sg-dlg .bug-err").textContent()).startsWith("Could not reach Discord.") && await page.evaluate(() => sgDraft.shots.length === 2 && sgDraft.name === "Sam"));
  await page.keyboard.press("Escape");
  await page.locator(".sg-btn").click();
  await page.waitForSelector(".sg-dlg");
  check("the draft is still there after closing", (await page.locator(".sg-text").inputValue()).startsWith("offline") && (await page.locator(".sg-shot").count()) === 2);
  await page.locator(".sg-text").fill("Sort clips by length");
  await page.keyboard.press("Control+Enter");
  await page.waitForSelector(".sg-done");
  const sent = await page.evaluate(() => window.__mockCalls.filter(([c]) => c === "send_suggestion").at(-1)[1]);
  check("Ctrl+Enter sends the text, name and screenshots", sent.text === "Sort clips by length" && sent.name === "Sam" && sent.shots.length === 2 && sent.shots.every((s) => s.startsWith("data:image/jpeg;base64,/9j/")));
  await shot(page, "done");
  await page.keyboard.press("Escape");
  check("a sent draft is gone and the button has the focus", await page.evaluate(() => !sgDraft.text && !sgDraft.shots.length && document.activeElement.matches(".sg-btn")));
  await page.locator(".fb-btn").click();
  await page.waitForSelector(".fb-dlg");
  await page.evaluate(() => sgOpen());
  check("only one dialog opens at a time", await page.evaluate(() => document.querySelectorAll(".bug-dlg").length === 1));

  check("no page errors", !errors.length, errors.join("; "));
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
