// node tools/dupes-test.js
const path = require("path");
const assert = require("assert");
const { dupeMomentGroups, dupeGroupsShown, dupeExtras } = require(path.join(__dirname, "..", "ui", "dupes.js"));
let n = 0;
const ok = (c, what) => { assert(c, what); n++; };
const at = (seconds) => 1700000000000 + seconds * 1000;
const clip = (id, endsAt, duration, more = {}) => ({ id, kind: "clip", game: "Valorant", created: at(endsAt), duration, size: 1000, favorite: false, ...more });

const clips = [
  clip("first", 100, 30),
  clip("pressed-again", 105, 30),
  clip("held-longer", 110, 60),
  clip("next-round", 400, 30),
  clip("other-game", 104, 30, { game: "CS2" }),
  clip("trimmed", 103, 20, { made: ["trim"] }),
  clip("import", 102, 30, { kind: "import" }),
  clip("barely", 130, 30),
];
const moment = dupeMomentGroups(clips);
ok(moment.length === 1 && moment[0].join() === "held-longer,first,pressed-again", "recordings of one game that share most of their time are one group");
ok(!moment.flat().includes("barely"), "a clip that shares under half of the shorter one's time is left out");

const shown = dupeGroupsShown(clips, moment, "moment");
ok(shown[0][0].id === "held-longer" && dupeExtras(shown).map((c) => c.id).join() === "first,pressed-again", "same moment keeps the longest recording");
const starred = dupeGroupsShown(clips.map((c) => (c.id === "first" ? { ...c, favorite: true } : c)), moment, "moment");
ok(starred[0][0].id === "first", "a favorite is kept before a longer clip");

const exact = dupeGroupsShown(clips, [["pressed-again", "first"], ["next-round", "deleted"], ["gone", "also-gone"]], "exact");
ok(exact.length === 1 && exact[0].map((c) => c.id).join() === "first,pressed-again", "exact copies keep the oldest, and a group with one clip left is dropped");
ok(dupeGroupsShown(clips.filter((c) => c.id !== "first"), [["pressed-again", "first"]], "exact").length === 0, "after the extra copy is deleted the group is gone");
console.log(`dupes-test: ${n} checks passed`);
