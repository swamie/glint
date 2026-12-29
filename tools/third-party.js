const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const TARGET = "x86_64-pc-windows-gnu";
const meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--filter-platform", TARGET], { cwd: path.join(root, "src-tauri"), maxBuffer: 1 << 28 }));
const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));

const inExe = new Set();
const stack = [meta.resolve.root];
while (stack.length) {
  const id = stack.pop();
  if (inExe.has(id)) continue;
  inExe.add(id);
  for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) stack.push(d.pkg);
}
inExe.delete(meta.resolve.root);

const crates = [...inExe].map((id) => pkgs.get(id)).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const spdx = (s) => String(s || "").replace(/\s*\/\s*/g, " OR ").trim();
const link = (p) => p.repository || p.homepage || `https://crates.io/crates/${p.name}`;
const LICENCE_FILE = /^(licen[sc]e|copying|notice|unlicense|copyright)/i;

const texts = new Map();
const noFile = [];
for (const p of crates) {
  const dir = path.dirname(p.manifest_path);
  const files = fs.readdirSync(dir).filter((f) => LICENCE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
  if (!files.length) { noFile.push(p); continue; }
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
    if (!text) continue;
    const key = crypto.createHash("sha256").update(text.replace(/\s+/g, " ")).digest("hex");
    if (!texts.has(key)) texts.set(key, { text, crates: [] });
    texts.get(key).crates.push(`${p.name} ${p.version} (${f})`);
  }
}

const comp = JSON.parse(fs.readFileSync(path.join(root, "third-party", "components.json"), "utf8"));
const RULE = "=".repeat(78);
const out = [];
out.push("GLINT: LICENCE AND THIRD-PARTY NOTICES", "");
out.push("Glint. Copyright (C) 2026 the Glint developers.", "");
out.push("Glint is free software. You may copy, share and change it under the GNU General", "Public License, version 3 (Part 4). It comes without any warranty. Glint's own", "files may also be used under any later version of that licence. ui/blurpage.js", "holds code from Blur and is under version 3 only.", "");
out.push("Source code: https://github.com/swamie/glint", "Each version from 2.7.7 on has a tag with its number, and the tag holds its", "source. Glint shows the address for your version under Settings, Credits.", "");
out.push("Glint is built with, and works together with, software and other work made by", "the people listed here. Thank you to all of them.", "");
out.push("Part 1 lists what is not a Rust crate. Part 2 lists the Rust crates compiled", "into Glint.exe. Part 3 holds their licence texts. Part 4 is the GNU General Public", "License, version 3.", "");
out.push("FFmpeg and Blur are separate programs that Glint runs. Glint's installer", "downloads them from their own publishers. The Microsoft Store version comes with", "FFmpeg. Its licence is in ffmpeg-LICENSE.txt beside it, and ffmpeg-SOURCE.txt", "says where its source is.", "");
out.push(RULE, "PART 1. COMPONENTS", RULE, "");
for (const g of comp.groups) {
  out.push(g.title.toUpperCase(), "");
  for (const c of comp.components.filter((c) => c.group === g.id)) {
    out.push(`${c.name}`, `  By: ${c.by}`, `  Licence: ${c.licence}`, `  ${c.url}`);
    if (c.source) out.push(`  Download source: ${c.source}`);
    out.push(`  ${c.use}`);
    if (c.text) out.push(`  Licence text: Part 3, "${c.name}"`);
    if (c.crate) out.push("  Licence text: Part 3, with the Rust crates");
    out.push("");
  }
}
out.push(RULE, `PART 2. RUST CRATES IN GLINT.EXE (${crates.length})`, RULE, "");
for (const p of crates) out.push(`${p.name} ${p.version}   ${spdx(p.license) || "see its licence file"}   ${link(p)}`);
out.push("");
out.push("The crates under MPL-2.0 (cssparser, cssparser-macros, dtoa-short, option-ext,", "selectors) are used unchanged. Their source code is at the links above.", "");
if (noFile.length) {
  out.push("These crates carry no licence file of their own. Each is under the licence its", "author declares, whose text is in Part 3:", "");
  for (const p of noFile) out.push(`  ${p.name} ${p.version}   ${spdx(p.license)}   ${(p.authors || []).join(", ") || link(p)}`);
  out.push("");
}
out.push(RULE, "PART 3. LICENCE TEXTS", RULE, "");
for (const c of comp.components.filter((c) => c.text)) {
  out.push("-".repeat(78), c.name, "-".repeat(78), "", fs.readFileSync(path.join(root, "third-party", "texts", c.text), "utf8").replace(/\r\n/g, "\n").trim(), "");
}
for (const t of [...texts.values()].sort((a, b) => b.crates.length - a.crates.length || a.crates[0].localeCompare(b.crates[0]))) {
  out.push("-".repeat(78), "Rust crates:", ...wrap(t.crates.join(", "), 76).map((l) => "  " + l), "-".repeat(78), "", t.text, "");
}
out.push(RULE, "PART 4. GNU GENERAL PUBLIC LICENSE, VERSION 3", RULE, "", fs.readFileSync(path.join(root, "LICENSE"), "utf8").replace(/\r\n/g, "\n").trimEnd());
function wrap(s, width) {
  const lines = [];
  let line = "";
  for (const part of s.split(", ")) {
    const next = line ? `${line}, ${part}` : part;
    if (next.length > width && line) { lines.push(line + ","); line = part; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}
const notices = out.join("\n") + "\n";

const data = {
  groups: comp.groups,
  components: comp.components.map(({ group, name, by, licence, url, use }) => ({ group, name, by, licence, url, use })),
  crates: crates.map((p) => [p.name, p.version, spdx(p.license), link(p)]),
};
const js = `"use strict";\n// Made by tools/third-party.js from Cargo.lock and third-party/components.json. Do not edit by hand.\nwindow.GLINT_CREDITS = ${JSON.stringify(data)};\n`;

for (const dir of ["ui", "website"]) {
  fs.writeFileSync(path.join(root, dir, "THIRD_PARTY_LICENSES.txt"), notices);
  fs.writeFileSync(path.join(root, dir, "credits-data.js"), js);
}
const by = {};
for (const p of crates) by[spdx(p.license)] = (by[spdx(p.license)] || 0) + 1;
console.log(`${crates.length} crates, ${texts.size} different licence texts, ${noFile.length} crates without a licence file, ${(notices.length / 1024).toFixed(0)} KB`);
console.log(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${String(n).padStart(4)}  ${l}`).join("\n"));
const copyleft = crates.filter((p) => /GPL/i.test(p.license || ""));
console.log(copyleft.length ? `GPL-family crates: ${copyleft.map((p) => `${p.name} (${p.license})`).join(", ")}` : "No GPL, LGPL or AGPL crates.");
