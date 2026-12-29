//   node tools/plugin-index.js            write plugins/index.json
//   node tools/plugin-index.js stream     the same for releasing `stream`: locked plugins keep the listing they have
//   node tools/plugin-index.js --check    exit 1 if plugins/index.json is not up to date (nothing is written)
// To take a locked plugin out of the list, delete its folder and its entry in plugins/index.json.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = path.join(__dirname, "..", "plugins");
const official = path.join(root, "official");
const out = path.join(root, "index.json");
const ENDINGS = [".js", ".css", ".json", ".svg", ".png", ".md", ".txt", ".html"];

function files(dir, rel = "") {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.name.startsWith(".")) return [];
    if (e.isDirectory()) return files(dir, r);
    return r === "market.json" ? [] : [r];
  }).sort();
}

const releasing = process.argv.slice(2).find((a) => !a.startsWith("--")) || "";
const listed = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")).plugins : [];
const lockedDir = path.join(root, "locked");
const folders = (base) => (fs.existsSync(base) ? fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ id: e.name, base })) : []);
const all = [...folders(official), ...folders(lockedDir)].sort((a, b) => a.id.localeCompare(b.id));
for (const [i, f] of all.entries()) if (i && all[i - 1].id === f.id) throw new Error(`${f.id}: is in both official/ and locked/`);
const RETIRED = ["bass"];
// The public repository has no folder of a locked plugin, and its listing has to stay: installed copies read it there.
const elsewhere = listed.filter((p) => p.locked && !RETIRED.includes(p.id) && !all.some((f) => f.id === p.id));
const plugins = all.flatMap(({ id, base }) => {
  const dir = path.join(base, id);
  const locked = base === lockedDir;
  if (!fs.existsSync(path.join(dir, "plugin.json"))) return [];
  // A locked plugin's files are on the share server, so its listing may only change when they are sent there.
  const kept = locked && releasing && releasing !== id && listed.find((p) => p.id === id);
  if (kept) return [kept];
  const m = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
  const market = fs.existsSync(path.join(dir, "market.json")) ? JSON.parse(fs.readFileSync(path.join(dir, "market.json"), "utf8")) : {};
  if (m.id !== id) throw new Error(`${id}/plugin.json: "id" must be the folder's name`);
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) throw new Error(`${id}: a plugin's id is lower-case letters, digits and dashes`);
  if (!/^\d+\.\d+\.\d+$/.test(m.version || "")) throw new Error(`${id}/plugin.json: "version" must look like 1.2.3`);
  const list = files(dir).map((rel) => {
    if (!ENDINGS.some((x) => rel.endsWith(x)) || !/^[A-Za-z0-9._\/-]+$/.test(rel)) throw new Error(`${id}/${rel}: Glint does not install this kind of file`);
    // Hashed as the bytes git serves: a checkout that turned line ends into CRLF would give other sums.
    const data = fs.readFileSync(path.join(dir, rel));
    if (data.includes(13)) throw new Error(`${id}/${rel}: has CRLF line ends; plugin files must use LF (see .gitattributes)`);
    if (!data.length) throw new Error(`${id}/${rel}: is empty`);
    return { path: rel, sha256: crypto.createHash("sha256").update(data).digest("hex"), size: data.length };
  });
  return [{ id, name: m.name || id, description: m.description || "", author: m.author || "Glint developers", version: m.version, min_glint: m.min_glint || "", icon: market.icon || "", tag: market.tag || "", ...(locked ? { locked: true } : {}), files: list }];
}).concat(elsewhere).sort((a, b) => a.id.localeCompare(b.id));

for (const id of RETIRED) if (plugins.some((p) => p.id === id)) throw new Error(`${id}: is retired but still has a folder`);

const text = JSON.stringify({ schema: 1, plugins, retired: RETIRED }, null, 2) + "\n";
if (process.argv.includes("--check")) {
  const same = fs.existsSync(out) && fs.readFileSync(out, "utf8") === text;
  console.log(same ? "plugins/index.json is up to date" : "plugins/index.json is OUT OF DATE: run node tools/plugin-index.js");
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(out, text);
console.log(`plugins/index.json: ${plugins.map((p) => `${p.id} ${p.version} (${p.files.length} files)`).join(", ") || "no plugins"}`);
