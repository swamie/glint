// The Store logos of the listing: node store/art/make.js
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const font = fs.readFileSync(path.join(__dirname, "..", "..", "website", "fonts", "geist-latin.woff2")).toString("base64");
const out = __dirname;
fs.mkdirSync(out, { recursive: true });

const BIG = "M21 6l3.9 12.6L37.5 22.5l-12.6 3.9L21 39l-3.9-12.6L4.5 22.5l12.6-3.9z";
const SMALL = "M37 5l1.6 4.7L43.3 11.3l-4.7 1.6L37 17.6l-1.6-4.7L30.7 11.3l4.7-1.6z";
const star = (id) => `<svg viewBox="0 0 48 48" width="100%" height="100%" style="overflow:visible">
  <defs><linearGradient id="a${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fd0ff"/><stop offset=".5" stop-color="#62b6f7"/><stop offset="1" stop-color="#3f8fd6"/></linearGradient></defs>
  <path fill="url(#a${id})" d="${BIG}"/><path fill="#c4e4ff" d="${SMALL}"/></svg>`;

// The replay buffer: frames that fade into the past, and the last few that a key press keeps.
function strip(w, frames, kept, h) {
  const p = h * 0.24, gap = w * 0.012, room = p * 1.6, fw = (w - room - gap * (frames - 1)) / frames;
  let s = "";
  for (let i = 0; i < frames; i++) {
    const on = i >= frames - kept, age = (i + 1) / (frames - kept);
    s += `<rect x="${i * (fw + gap) + (on ? room : 0)}" y="0" width="${fw}" height="${h}" rx="${fw * 0.12}" fill="${on ? "#62b6f7" : "#1b2636"}" opacity="${on ? 0.35 + 0.65 * ((i - frames + kept + 1) / kept) : 0.12 + 0.88 * age * age}"/>`;
  }
  const x = (frames - kept) * (fw + gap) + room;
  s += `<rect x="${x - p}" y="${-p}" width="${w - x + 2 * p}" height="${h + 2 * p}" rx="${fw * 0.2}" fill="none" stroke="#c4e4ff" stroke-width="${h * 0.035}"/>`;
  return `<svg width="${w}" height="${h}" style="overflow:visible;display:block">${s}</svg>`;
}

const page = (w, h, body) => `<!doctype html><style>
@font-face { font-family: Geist; font-weight: 400 700; src: url(data:font/woff2;base64,${font}); }
* { box-sizing: border-box; margin: 0; } html, body { width: ${w}px; height: ${h}px; overflow: hidden; background: transparent; font-family: Geist; color: #eef4fc; }
.art { position: relative; width: 100%; height: 100%; background: radial-gradient(circle at 50% 33%, #17324d 0%, #0d1828 34%, #070a10 68%); }
.art > * { position: absolute; }
.name { left: 0; right: 0; text-align: center; font-weight: 600; letter-spacing: -.045em; line-height: 1; }
.sub { left: 0; right: 0; text-align: center; font-weight: 500; letter-spacing: -.01em; color: #9fb4cc; line-height: 1; }
</style>${body}`;

const JOBS = [
  ["1-poster-1440x2160.png", 1440, 2160, `<div class="art" style="background-position:0 0">
    <div style="left:270px;top:230px;width:900px;height:900px">${star("p")}</div>
    <div class="name" style="top:1150px;font-size:330px">Glint</div>
    <div class="sub" style="top:1512px;font-size:92px">Game Clipper</div>
    <div style="left:150px;top:1800px">${strip(1140, 19, 5, 130)}</div></div>`],
  ["2-box-art-2160x2160.png", 2160, 2160, `<div class="art">
    <div style="left:625px;top:190px;width:910px;height:910px">${star("b")}</div>
    <div class="name" style="top:1130px;font-size:360px">Glint</div>
    <div class="sub" style="top:1530px;font-size:104px">Game Clipper</div>
    <div style="left:350px;top:1820px">${strip(1460, 23, 6, 130)}</div></div>`],
];

(async () => {
  const b = await chromium.launch();
  for (const [name, w, h, body] of JOBS) {
    const p = await b.newPage({ viewport: { width: w, height: h } });
    await p.setContent(page(w, h, body));
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(out, name), omitBackground: true });
    await p.close();
  }
  await b.close();
})();
