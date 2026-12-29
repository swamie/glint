"use strict";
// Is this source fit to be public? It looks for keys, private files, jobs that would run on somebody's own PC, places
// that still have to be filled in, and official plugins that differ from plugins/index.json. It changes nothing.
//   node tools/public-check.js [folder]    the folder of this script's own source, or another copy of it
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const NEEDED = ["LICENSE", "NOTICE", "README.md", "SECURITY.md", "docs/dev.md", "src-tauri/Cargo.lock", "plugins/index.json", "server/polls/address.txt"];
const PRIVATE = [
  /^(docs\/)?HANDOFF\.md$/i, /^docs\/(antivirus|GAMEDETECT_REPORT)\.md$/i, /^docs\/superpowers\//, /^\.claude\/(?!skills\/)/,
  /^plugins\/locked\//, /^tools\/(party-|rtc-driver\/)/, /^server\/share\/test\/party/, /^tools\/closed\//, /^tools\/pages-on-pc/,
  /^tools\/glint-doctor\//, /^server\/doctor\//, /(^|\/)bug-webhook\.txt$/, /(^|\/)\.dev\.vars/, /(^|\/)\.env(\.|$)/, /\.(key|pfx|p12|pem|snk)$/i,
];
const SECRETS = {
  "a private key": /-----BEGIN [A-Z ]*PRIVATE KEY/,
  "a minisign secret key": /RWRTY0Iy[A-Za-z0-9+/]{20}/,
  "a GitHub token": /gh[opsur]_[A-Za-z0-9]{30}|github_pat_[A-Za-z0-9_]{30}/,
  "an Amazon key": /AKIA[0-9A-Z]{16}/,
  "a Google key": /AIza[0-9A-Za-z_-]{30}|ya29\.[0-9A-Za-z_-]{20}|GOCSPX-[0-9A-Za-z_-]{20}/,
  "a Slack token": /xox[abeprs]-[0-9A-Za-z-]{10}/,
  "a Telegram token": /[0-9]{8,10}:AA[0-9A-Za-z_-]{30}/,
  "a Discord webhook": /discord(app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]{20}|aHR0cHM6Ly9kaXNjb3Jk[A-Za-z0-9+/]{20}/,
  "a Twitch stream key": /live_[0-9]{6,}_[A-Za-z0-9]{20}/,
  "a payment key": /[rs]k_live_[0-9A-Za-z]{16}/,
  "a sign-in token": /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\./,
};

const isPrivate = (file) => PRIVATE.some((p) => p.test(file));

function walk(root, rel = "") {
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (r === ".git") return [];
    return e.isDirectory() ? walk(root, r) : [r];
  });
}
function filesOf(root) {
  if (!fs.existsSync(path.join(root, ".git"))) return walk(root);
  const r = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`git does not list the files of ${root}`);
  return r.stdout.split("\0").filter(Boolean);
}

function problemsOf(root) {
  const files = filesOf(root);
  const out = NEEDED.filter((f) => !files.includes(f)).map((f) => `${f} is missing.`);
  for (const file of files) {
    if (isPrivate(file)) out.push(`${file} is private and must not be in the public source.`);
    const full = path.join(root, file);
    if (!fs.lstatSync(full).isFile()) { out.push(`${file} is not a plain file.`); continue; }
    fs.readFileSync(full).toString("latin1").split("\n").forEach((raw, i) => {
      // Without the zero bytes, UTF-16 text reads like any other.
      const line = raw.replace(/\0/g, "");
      // Only the place is shown: this output ends up in logs that everyone can read.
      for (const [kind, pattern] of Object.entries(SECRETS)) if (pattern.test(line)) out.push(`${file} line ${i + 1} looks like ${kind}.`);
      if (/\[[O]WNER/.test(line)) out.push(`${file} line ${i + 1} still has a place that the owner has to fill in.`);
      if (file.startsWith(".github/") && /^[^#]*self-hosted/.test(line)) out.push(`${file} line ${i + 1} uses a self-hosted runner. In a public repository a stranger could run code on that PC.`);
    });
  }
  const index = spawnSync(process.execPath, [path.join(root, "tools", "plugin-index.js"), "--check"], { encoding: "utf8" });
  if (index.status !== 0) out.push(`The official plugins are not what plugins/index.json lists, so nobody could install or update them. ${(index.stdout + index.stderr).trim().split("\n").find((l) => /Error:|OUT OF DATE/.test(l)) || ""}`.trim());
  return out;
}

module.exports = { isPrivate };
if (require.main === module) {
  const problems = problemsOf(path.resolve(process.argv[2] || path.join(__dirname, "..")));
  if (problems.length) {
    console.error(`${problems.map((p) => `  ${p}`).join("\n")}\nNot fit to be public: ${problems.length} problem(s), listed above.`);
    process.exit(1);
  }
  console.log("Nothing private was found.");
}
