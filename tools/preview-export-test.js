const fs = require("fs"), os = require("os"), path = require("path");
const { harness } = require("./preview-export/common");
const { CASES } = require("./preview-export/cases");

const HELP = `Compares what the editor shows with what it exports, and the ffmpeg arguments with args.txt.

  node tools/preview-export-test.js                     every part, one after the other
  node tools/preview-export-test.js color items         these parts, about a minute each
  node tools/preview-export-test.js --only gamma,flash  the cases with one of these words in their name
  node tools/preview-export-test.js args --write        writes tools/preview-export/args.txt anew
  node tools/preview-export-test.js --save-edits        writes tools/preview-export/edits.json anew
  --out <folder>    pictures of the failed frames
  --work <folder>   test clips and the built export code, kept for the next run

Needs ffmpeg, cargo and, for the pictures, playwright (NODE_PATH). CHROME names another browser.
Parts: `;
const PARTS = ["args", "times", ...new Set(CASES.map((c) => c.part))];
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? false : (argv.splice(i, 1), true); };
const value = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv.splice(i, 2)[1]; };
const work = path.resolve(value("--work") || path.join(os.tmpdir(), "glint-preview-export")), out = path.resolve(value("--out") || path.join(work, "preview-export-failed"));
const only = value("--only")?.toLowerCase().split(","), write = flag("--write"), saveEdits = flag("--save-edits");
if (flag("--help")) { console.log(HELP + PARTS.join(", ")); process.exit(0); }
const parts = argv.length ? argv : PARTS;
const stop = (text) => { console.error(text); process.exit(1); };
if (parts.some((p) => !PARTS.includes(p))) stop(`Unknown part. The parts: ${PARTS.join(", ")}`);
if (only && only.some((x) => !x)) stop("--only needs at least one word");
const wanted = (name) => !only || only.some((x) => name.toLowerCase().includes(x));

(async () => {
  fs.mkdirSync(work, { recursive: true });
  const tool = harness(work), { pictures } = require("./preview-export/pictures"), args = require("./preview-export/args"), { times } = require("./preview-export/times");
  if (saveEdits) return console.log(args.saveEdits(await pictures({ cases: CASES, tool, work, out, save: true })));
  if (write) return console.log(args.write(tool, work));
  const count = { ok: 0, known: 0, FAIL: 0, GONE: 0 }, reasons = new Map();
  for (const part of parts) {
    const t0 = Date.now(), cases = CASES.filter((c) => c.part === part && wanted(c.name));
    const rows = part === "args" ? args.check(tool, work, wanted) : part === "times" ? times({ tool, work, wanted }) : cases.length ? await pictures({ cases, tool, work, out }) : [];
    if (!rows.length) { if (only) continue; stop(`${part}: no case ran`); }
    console.log(`\n${part} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    for (const r of rows) {
      if (r.name !== "plain") count[r.state]++;
      if (r.state === "known") reasons.set(r.known, (reasons.get(r.known) || new Set()).add(r.name));
      const num = r.found ? ["mean", "p95", "tile"].map((k) => `${k} ${r.found[k].toFixed(k === "p95" ? 0 : 1).padStart(5)}${r.most ? ` of ${r.most[k].toFixed(k === "p95" ? 0 : 1)}` : ""}`).join("  ") : "";
      console.log(`  ${r.state.padEnd(5)} ${r.name.padEnd(42)} ${r.what.padEnd(20)} ${num}`.trimEnd());
    }
  }
  const total = Object.values(count).reduce((a, b) => a + b, 0);
  if (!total) stop("No case ran.");
  if (reasons.size) console.log(`\nKnown differences:\n${[...reasons].map(([why, names]) => `  ${[...names].join(", ")}:\n    ${why}`).join("\n")}`);
  if (count.GONE) console.log("\nGONE: a known difference is not there any more. Take its `known` out of the case, so that it stays gone.");
  if (count.FAIL && fs.existsSync(out)) console.log(`\nPictures of the failed frames: ${out}`);
  console.log(`\n${total} checks: ${count.ok} ok, ${count.known} known, ${count.FAIL} failed, ${count.GONE} gone`);
  process.exitCode = count.FAIL || count.GONE ? 1 : 0;
})().catch((e) => stop(e.stack && !/^The export code/.test(e.message) ? e.stack : e.message));
