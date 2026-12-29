export const title = "Clip library: saving, moving and finding clips while things go wrong";
const has = (set, x) => (Array.isArray(set) ? set.includes(x) : Object.values(set || {}).includes(x));
const saving = { idle: "nothing", main: "library.json", refused: "library.json, after the backup", "in place": "library.json, in place", backup: "library.json.bak", "backup in place": "library.json.bak, in place" };
const moving = { none: "", binned: "in the Recycle Bin", noted: "saving where it goes", go: "being moved", copying: "being copied", copied: "copied, not flushed", flushed: "copied and flushed", moved: "moved, not listed there yet" };
export const state = (v) => {
  const { disk = {}, run = {}, world = {} } = v;
  const places = Object.entries(disk.file || {}).filter(([, f]) => f.c !== "none").map(([p, f]) => `${f.c} ${p}${f.good ? "" : " (ruined)"}`);
  const listed = Object.entries(run.list || {}).filter(([, e]) => e.path !== "none").map(([c, e]) => `${c} ${has(run.away, c) ? "set aside" : e.path}`);
  const jobs = Object.entries(run.job || {}).filter(([, j]) => moving[j]).map(([c, j]) => `${c} ${moving[j]}`);
  const one = (l) => (l && l.st === "good" ? "whole" : "unusable");
  return {
    Glint: run.up ? "running" : "closed",
    Files: places.join(", ") || "none",
    Library: run.up ? listed.join(", ") || "empty" : "-",
    "On disk": `library.json ${one(disk.main)}, backup ${one(disk.bak)}`,
    Saving: run.up ? saving[run.save] + (run.dirty ? ", one still due" : "") : "-",
    Moves: jobs.join(", ") || "-",
    Folder: { folder: "clips folder is away", replaced: "a new, empty clips folder is there", outside: "the other drive is away" }[world.absent] ?? "clips folder is there",
  };
};
export const step = (a) => ({
  ClipWritten: "a clip's file is written",
  ClipListed: "the clip enters the library",
  ClipStarred: "you star a clip",
  ClipBinned: "you delete a clip: its file goes to the Recycle Bin",
  ClipUnlisted: "the deleted clip leaves the library",
  SaveDue: "a save that failed is tried again",
  SaveSwaps: "library.json is saved",
  SaveHasNoRoom: "library.json cannot be saved, the disk is full",
  SaveNotesOldSearch: "Glint notes from when it still has to search",
  SaveSwapRefused: "another program holds library.json",
  SaveEmpties: "library.json is emptied, to be written in place",
  SaveWritesInPlace: "library.json is written in place",
  BackupHolds: "the backup has the new list already",
  BackupSwaps: "the backup is saved",
  BackupHasNoRoom: "the backup cannot be saved, the disk is full",
  BackupSwapRefused: "another program holds the backup",
  BackupWritesInPlace: "the backup is written in place",
  MoveNotesPlace: "you move or rename a clip: Glint notes where it goes",
  MoveParks: "the file gets a name in between",
  MoveRenames: "the file gets its new name",
  MoveReturns: "the file gets its old name back",
  MoveNotesOther: "both names are taken: Glint notes another one",
  MoveStaysParked: "the file keeps the name in between",
  MoveFlushesSource: "the file is flushed before it is copied",
  MoveCopies: "a copy to another drive starts",
  MoveCopied: "the copy is written",
  MoveFlushes: "the copy is flushed",
  MoveDeletesSource: "the original is deleted",
  MoveFails: "the move fails",
  MoveListed: "the library gets the new place",
  GlintStarts: "Glint starts and reads the list",
  ListReadLater: "the list that another program held can be read now",
  GlintSearchesFolder: "Glint searches the clips folder",
  SearchNoted: "Glint notes that the search is done",
  GlintQuits: "you quit Glint",
  GlintEnds: "Glint ends without warning",
  PowerCut: "the power goes out",
  TimePasses: "Windows writes everything to the disk",
  ListDamaged: "something damages library.json",
  FileTaken: "somebody takes a clip's file away",
  FileReturns: "the file is put back",
  FolderGoes: "the clips folder or the other drive is away",
  FolderReplaced: "a new, empty folder takes the place of the clips folder",
  FolderReturns: "what was away is back",
}[a] ?? a);
