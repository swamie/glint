// Custom CSS the way an AI answers the prompt in Settings > Appearance, for tools/theme-sweep-test.js.
module.exports = {
paper: `:root {
  --bg: #f4ecdf; --panel: #fbf6ec; --raised: #efe4d2; --raised-2: #e5d6bf;
  --line: #e0d2ba; --line-2: #c9b797;
  --text: #2e241a; --muted: #6b5a47; --dim: #8c7a65;
  --accent: #a4412a; --accent-2: #c25b41; --accent-ink: #fff8ee;
  --danger: #a3261b; --ok: #3f6b2f; --warn: #8a5a00;
  --paper-shadow: 0 1px 0 #fff inset, 0 8px 24px -12px rgba(80, 50, 20, .35);
}
body { background: #f4ecdf radial-gradient(#e6d8c0 1px, transparent 1.5px) 0 0 / 14px 14px; color: var(--text); }
.topbar { background: #fbf6ec; border-bottom: 1px solid #d9c8aa; }
.side { background: #efe4d2; border-right: 1px solid #d9c8aa; --text: #2e241a; --muted: #6b5a47; --raised: #e5d6bf; --raised-2: #dac8ac; --line: #d3c1a2; --line-2: #bfa980; }
.nav-item { color: #4a3b2b; }
.nav-item:hover { background: #e5d6bf; }
.nav-item.active { background: #a4412a; color: #fff8ee; }
.page-head h1 { color: #7a2d1b; font-family: Georgia, serif; font-style: italic; }
.section { background: #fffaf0; border: 1px solid #e0d2ba; box-shadow: var(--paper-shadow); --text: #2e241a; --muted: #6b5a47; --raised: #f3e9d8; --raised-2: #e8dac2; --line: #eadcc4; --line-2: #cdbb9b; }
.section > h2 { color: #a4412a; font-variant: small-caps; }
.row { border-bottom: 1px dashed #e0d2ba; }
.card { background: #fffaf0; border: 1px solid #e0d2ba; box-shadow: var(--paper-shadow); }
.card h3 { color: #2e241a; }
.btn { background: #f3e9d8; color: #4a3b2b; border: 1px solid #cdbb9b; }
.btn:hover { background: #e8dac2; }
.btn.primary { background: #a4412a; color: #fff8ee; border-color: #8a3421; }
.btn.primary:hover { background: #8a3421; }
.chip { background: #f3e9d8; color: #5a4936; border: 1px solid #d9c8aa; }
.chip.active { background: #2e241a; color: #fbf6ec; }
.statusbar { background: #efe4d2; color: #6b5a47; border-top: 1px solid #d9c8aa; }
.viewer { background: #fbf6ec; --text: #2e241a; --muted: #6b5a47; --raised: #efe4d2; --raised-2: #e5d6bf; --line: #e0d2ba; --line-2: #c9b797; }`,

candy: `:root {
  --bg: #fff0f6; --panel: rgba(255, 255, 255, .72); --raised: #ffffff; --raised-2: #ffe3ef;
  --line: rgba(214, 51, 132, .14); --line-2: rgba(214, 51, 132, .3);
  --text: #3b1530; --muted: #7d4a69; --dim: #a0708d;
  --accent: #c2266f; --accent-2: #e0488e; --accent-ink: #ffffff;
  --candy: linear-gradient(120deg, #ffd6e8 0%, #e5dbff 50%, #d0ebff 100%);
}
body { background: var(--candy) fixed; }
.topbar, .side, .statusbar { background: rgba(255, 255, 255, .55); backdrop-filter: blur(20px); }
.section { background: rgba(255, 255, 255, .7); border: 1px solid rgba(255, 255, 255, .9); box-shadow: 0 10px 30px -16px rgba(194, 38, 111, .45); }
.section > h2, .page-head h1 { color: #8f1a52; }
.card { background: rgba(255, 255, 255, .8); border: 1px solid #fff; }
.nav-item.active { background: linear-gradient(90deg, #c2266f, #8a4bd6); color: #fff; }
.btn { background: #fff; border: 1px solid rgba(214, 51, 132, .3); }
.btn:hover { background: #ffe3ef; }
.btn.primary { background: linear-gradient(90deg, #c2266f, #a3339e); color: #fff; }
.chip { background: rgba(255, 255, 255, .8); }
.chip.active { background: #c2266f; color: #fff; }
.viewer { background: #fff7fb; }`,

nordic: `:root {
  --ice: #eaf1f7; --ink: #1d2b3a;
  --bg: var(--ice); --panel: #ffffff; --raised: #f3f7fb; --raised-2: #e1eaf3;
  --line: #d9e3ec; --line-2: #b9c8d6;
  --text: var(--ink); --muted: #51657a; --dim: #76899c;
  --accent: #1f6feb; --accent-2: #4b8ef5; --accent-ink: #ffffff;
  --danger: #c0303b; --ok: #1c7a4a; --warn: #8f5b00;
}
.side { background: #1d2b3a; border-right: 0; color: #e7eef5; --text: #e7eef5; --muted: #a8bacb; --dim: #7e92a6; --raised: #28394b; --raised-2: #33485e; --line: #2b3d50; --line-2: #3d546c; }
.side .nav-item { color: #c9d6e2; }
.side .nav-item.active { background: #1f6feb; color: #ffffff; }
.topbar { background: #ffffff; box-shadow: 0 1px 0 #d9e3ec; }
.section { background: #ffffff; border: none; box-shadow: 0 6px 24px -10px rgba(29, 43, 58, .25); }
.section > h2 { color: #1f6feb; }
.card { background: #ffffff; border: 1px solid #d9e3ec; }
.btn { background: #f3f7fb; border: 1px solid #b9c8d6; color: #1d2b3a; }
.btn.primary { background: #1f6feb; border-color: #1f6feb; color: #fff; }
.chip { background: #ffffff; border: 1px solid #b9c8d6; }
.chip.active { background: #1d2b3a; color: #fff; }
.statusbar { background: #ffffff; color: #51657a; }
.viewer { background: #101a24; color: #e7eef5; --text: #e7eef5; --muted: #a8bacb; --dim: #7e92a6; --panel: #16222e; --raised: #1f2e3d; --raised-2: #2a3d50; --line: #243546; --line-2: #365069; }`,

terminal: `@charset "utf-8";
:root {
  --sans: "Cascadia Mono", Consolas, monospace; --serif: "Cascadia Mono", Consolas, monospace;
  --bg: #0c0c0c; --panel: #0c0c0c; --raised: #141414; --raised-2: #1f1f1f;
  --line: #2a2a2a; --line-2: #3f3f3f;
  --text: #ffb000; --muted: #c98a00; --dim: #8f6400;
  --accent: #ffb000; --accent-2: #ffd060; --accent-ink: #0c0c0c;
}
* { text-shadow: 0 0 2px rgba(255, 176, 0, .35); }
body::after { content: ""; position: fixed; inset: 0; z-index: 9999; pointer-events: none; background: repeating-linear-gradient(0deg, rgba(0, 0, 0, .18) 0 1px, transparent 1px 3px); }
.section, .card, .topbar, .side, .statusbar { background: #0c0c0c; border: 1px solid #3f3f3f; }
.section > h2::before { content: "> "; color: #ffb000; }
.nav-item.active { background: #ffb000; color: #0c0c0c; }
.nav-item.active::before { content: "> "; }
.btn { background: #0c0c0c; border: 1px solid #ffb000; color: #ffb000; }
.btn:hover { background: #ffb000; color: #0c0c0c; }
.btn.primary { background: #ffb000; color: #0c0c0c; }
.chip { border: 1px solid #3f3f3f; background: transparent; }
.chip.active { background: #ffb000; color: #0c0c0c; }
.row .hint { color: #c98a00; }
.viewer { background: #0c0c0c; }`,

synth: `:root {
  --bg: #1a0b2e; --panel: #241040; --raised: #321758; --raised-2: #432074;
  --line: #3b1c66; --line-2: #5c2f98;
  --text: #ffe9fb; --muted: #c9a4dc; --dim: #9474ab;
  --accent: #ff4fa3; --accent-2: #ff8ac4; --accent-ink: #2a0018;
  --sun: linear-gradient(180deg, #ffd166 0%, #ff6b9d 50%, #a742ff 100%);
}
body { background: linear-gradient(180deg, #12061f 0%, #2a0f4a 55%, #5a1a5f 100%) fixed; }
.topbar { background: #1a0b2ecc; border-bottom: 2px solid #ff4fa3; }
.side { background: linear-gradient(180deg, #241040, #1a0b2e); border-right: 1px solid #5c2f98; }
.nav-item.active { background: linear-gradient(90deg, #ff4fa3, #a742ff); color: #fff; }
.page-head h1 { background: var(--sun); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
.section { background: linear-gradient(180deg, #2a1249, #210e3a); border: 1px solid #5c2f98; }
.section > h2 { color: #ffd166; }
.row { border-color: #3b1c66; }
.card { background: #241040; border: 1px solid #5c2f98; }
.card .thumb { border-bottom: 2px solid #ff4fa3; }
.btn { background: linear-gradient(180deg, #432074, #321758); border: 1px solid #5c2f98; color: #ffe9fb; }
.btn:hover { background: linear-gradient(180deg, #54298f, #432074); }
.btn.primary { background: linear-gradient(90deg, #ff4fa3, #ff8a5c); color: #2a0018; border: 0; }
.chip { background: #321758; color: #c9a4dc; }
.chip.active { background: #ff4fa3; color: #2a0018; }
.statusbar { background: #12061f; color: #c9a4dc; }
.viewer { background: #1a0b2e; }`,

carbon: `:root {
  --gold: #d4af37; --gold-soft: color-mix(in srgb, var(--gold) 18%, transparent);
  --bg: #121212; --panel: #181818; --raised: #212121; --raised-2: #2b2b2b;
  --line: #2a2a2a; --line-2: #444036;
  --text: #f1ede2; --muted: #b0a88f; --dim: #7f7860;
  --accent: var(--gold); --accent-2: #ecd078; --accent-ink: #1a1400;
}
body {
  background-color: #121212;
  background-image: linear-gradient(45deg, #171717 25%, transparent 25%, transparent 75%, #171717 75%), linear-gradient(45deg, #171717 25%, transparent 25%, transparent 75%, #171717 75%);
  background-size: 8px 8px; background-position: 0 0, 4px 4px;
}
.topbar { background: linear-gradient(180deg, #1d1d1d, #141414); border-bottom: 1px solid var(--gold); }
.side { background: #151515; }
.nav-item.active { background: var(--gold-soft); color: var(--gold); border-left: 3px solid var(--gold); }
.section { background: linear-gradient(180deg, rgba(255, 255, 255, .03), transparent), var(--panel); border: 1px solid var(--line-2); }
.section > h2 { color: var(--gold); }
.card { background: linear-gradient(160deg, #222, #161616); border: 1px solid var(--line-2); }
.btn { background: linear-gradient(180deg, #2c2c2c, #1f1f1f); border: 1px solid #444036; color: var(--text); }
.btn.primary { background: linear-gradient(180deg, #ecd078, #b8932a); color: #1a1400; border-color: #8f7220; }
.chip.active { background: var(--gold); color: var(--accent-ink); }
.statusbar { background: #141414; }
.viewer { background: #121212; }`,
};
