"use strict";

const DUPE_OVERLAP = 0.5;
const DUPE_MODES = () => [["off", t("Duplicates")], ["exact", t("Exact copies")], ["moment", t("Same moment")]];

const dupeIsRecording = (c) => c.kind === "clip" && !(Array.isArray(c.made) && c.made.length) && c.duration > 0;
const dupeEnd = (c) => c.created / 1000;
const dupeStart = (c) => dupeEnd(c) - c.duration;
const dupeSharedSeconds = (a, b) => Math.max(0, Math.min(dupeEnd(a), dupeEnd(b)) - Math.max(dupeStart(a), dupeStart(b)));
const dupeSameMoment = (a, b) => dupeSharedSeconds(a, b) >= DUPE_OVERLAP * Math.min(a.duration, b.duration);

function dupeMomentGroups(clips) {
  const byGame = new Map();
  for (const c of clips) if (dupeIsRecording(c)) byGame.set(c.game, [...(byGame.get(c.game) || []), c]);
  const groups = [];
  for (const recordings of byGame.values()) {
    recordings.sort((a, b) => dupeStart(a) - dupeStart(b));
    let group = [];
    for (const c of [...recordings, null]) {
      if (c && group.some((member) => dupeSameMoment(member, c))) { group.push(c); continue; }
      if (group.length > 1) groups.push(group.map((member) => member.id));
      group = c ? [c] : [];
    }
  }
  return groups;
}

function dupeKeepFirst(group, mode) {
  const byMode = mode === "moment" ? (a, b) => b.duration - a.duration || a.created - b.created : (a, b) => a.created - b.created;
  return [...group].sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || byMode(a, b));
}

function dupeGroupsShown(clips, idGroups, mode) {
  const byId = new Map(clips.map((c) => [c.id, c]));
  return idGroups
    .map((ids) => dupeKeepFirst(ids.map((id) => byId.get(id)).filter(Boolean), mode))
    .filter((group) => group.length > 1)
    .sort((a, b) => Math.max(...b.map((c) => c.created)) - Math.max(...a.map((c) => c.created)));
}

const dupeExtras = (groups) => groups.flatMap((group) => group.slice(1));

if (typeof module !== "undefined" && module.exports) {
  module.exports = { DUPE_OVERLAP, dupeMomentGroups, dupeKeepFirst, dupeGroupsShown, dupeExtras };
}
