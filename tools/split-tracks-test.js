"use strict";
// Usage: node tools/split-tracks-test.js
// What the editor plays of clips whose programs are each on a track of their own, alone and beside older clips.
const em = require("../ui/editmodel.js");
let failed = 0;
const check = (name, ok, extra = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !extra ? "" : ` (${extra})`}`); };
const tracks = (list) => list.map((title, index) => ({ index, title, path: "" }));
const SPLIT = tracks(["Mix", "Microphone", "Game", "Discord", "Other"]), OLD = tracks(["Mix", "Desktop", "Microphone", "Game", "Discord"]), PLAIN = tracks(["Mix", "Desktop", "Microphone"]);
const rows = (m) => m.audio.filter((r) => r.kind === "track");
const row = (m, name) => rows(m).find((r) => r.title === name);
/** What is heard at `at` seconds. */
const heard = (m, at) => rows(m).filter((r) => em.emGainAt(m, r, at) > 0.005).map((r) => r.title).join(" ");

{
  const m = em.emNewRoles(10, SPLIT, "");
  check("one clip: a row for each track and none for the Mix", rows(m).map((r) => r.title).sort().join() === "Discord,Game,Microphone,Other", rows(m).map((r) => r.title).join());
  check("one clip: all of them are heard", heard(m, 2).split(" ").length === 4, heard(m, 2));
  row(m, "Game").muted = true;
  check("one clip: Game muted leaves all the others", !heard(m, 2).includes("Game") && heard(m, 2).split(" ").length === 3, heard(m, 2));
  row(m, "Other").muted = row(m, "Discord").muted = true;
  check("one clip: only the microphone is left", heard(m, 2) === "Microphone", heard(m, 2));
  const old = em.emNewRoles(10, OLD, "");
  old.inDesktop = ["Discord"];
  check("an older clip: Desktop stands for the game and Discord, as before", heard(old, 2).split(" ").sort().join() === "Desktop,Mic" || heard(old, 2).split(" ").sort().join() === "Desktop,Microphone", heard(old, 2));
  row(old, "Desktop").muted = true;
  check("an older clip: with Desktop muted they are heard", /Game/.test(heard(old, 2)) && /Discord/.test(heard(old, 2)), heard(old, 2));
}

{
  const src = (clip, start, list, inDesktop) => ({ clip, start, duration: 10, tracksAll: list, tracks: em.emShownTracks(list), game: "", inDesktop });
  const m = em.emNew(30, []);
  m.sources = [src("old", 0, OLD, ["Discord"]), src("new", 10, SPLIT, []), src("plain", 20, PLAIN, [])];
  const { rows: list } = em.emRoleRows(m.sources);
  m.audio = list.map((x, k) => ({ id: `t${k}`, kind: "track", index: k, title: x.title, role: x.role, volume: 1, muted: false, gains: [1] }));
  m.trackTitles = list.map((x) => x.title);
  m.rowsMode = "roles";
  m.cuts = [10, 20]; m.removed = [false, false, false];
  for (const r of m.audio) r.gains = [1, 1, 1];
  const at = (s) => heard(m, s).split(" ");
  check("a project: in the older clip the game and Discord are not heard twice", at(5).includes("Desktop") && !at(5).includes("Game") && !at(5).includes("Discord"), at(5).join());
  check("a project: in the new clip they are not taken for a part of Desktop", ["Game", "Discord", "Other"].every((x) => at(15).includes(x)), at(15).join());
  const opts = em.emToOpts(m), gains = (title) => { const a = (opts.audio || opts.tracks).find((x) => x.source === "track" && x.index === m.audio.findIndex((r) => r.title === title)); return a ? a.regions.map((r) => `${r.start}-${r.end}:${r.gain}`).join() : "no row"; };
  check("a project: the export mutes them in the older clip only", [gains("Game"), gains("Discord")].every((g) => g.startsWith("0-10:0") && !g.includes("10-20")) && gains("Other") === "", `${gains("Game")} | ${gains("Discord")} | ${gains("Other")}`);
  const map = opts.track_map.map((x) => x.streams);
  check("a project: every row finds its track in every clip, or none", map[1][m.audio.findIndex((r) => r.title === "Other")] === 4 && map[0][m.audio.findIndex((r) => r.title === "Other")] === -1 && map[1][m.audio.findIndex((r) => r.title === "Desktop")] === -1, JSON.stringify(map));
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
