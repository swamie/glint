const fs = require("fs");
const path = require("path");

const id = process.argv[2] || "";
const parts = (v) => String(v).split(".").map(Number);
const lower = (a, b) => { const x = parts(a), y = parts(b); const i = [0, 1, 2].find((k) => x[k] !== y[k]); return i !== undefined && x[i] < y[i]; };

let listed;
try { listed = JSON.parse(fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "")).plugins; } catch {}
if (!Array.isArray(listed)) {
  console.error("Could not read the list of released plugins from swamie/glint. Is gh signed in? Nothing was changed.");
  process.exit(1);
}
const wrong = listed.flatMap((p) => {
  if (p.locked && p.id !== id) return [];
  const file = ["official", "locked"].map((kind) => `plugins/${kind}/${p.id}/plugin.json`).find((f) => fs.existsSync(path.join(__dirname, "..", f)));
  if (!file) return [];
  const here = JSON.parse(fs.readFileSync(path.join(__dirname, "..", file), "utf8")).version;
  if (!lower(here, p.version)) return [];
  const [major, minor, patch] = parts(p.version);
  return [`${file} has version ${here}, but ${p.version} is released. Installed copies only take a higher version, so nobody would get this one.
  To undo ${p.version}: set "version" to "${major}.${minor}.${patch + 1}" in that file and run this again.
  If you did not mean to go back: this folder is out of date, run git pull.`];
});
if (wrong.length) {
  console.error(`${wrong.join("\n")}\nNothing was changed.`);
  process.exit(1);
}
