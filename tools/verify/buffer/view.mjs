export const title = "Replay buffer: a GOP going to disk while a clip is saved";
const word = { feed: "reading ffmpeg", idle: "waiting", plan: "planning", write: "writing to file", done: "write finished", stopped: "stopped" };
export const state = (v) => {
  const disk = Object.values(v.ring || {}).filter((e) => e.st === "disk").length;
  const th = v.th || {};
  return {
    Capture: word[th.cap],
    Writer: v.inline ? "none (capture thread writes)" : word[th.wr],
    Clip: v.clip === "read" ? "clip reading" : "no clip",
    Buffer: `${disk} GOP(s) marked on disk`,
  };
};
export const step = (a) => ({
  CaptureFeeds: "a new GOP arrives / old ones age out",
  WriterPlans: "the writer thread is woken and takes the lock",
  WriterStops: "the writer thread exits",
  PlanEnds: "the spill plan ends",
  PlanSkipsDisk: "plan skips a GOP already on disk",
  PlanReserves: "a GOP gets a place in a buffer file",
  PlanReserveFails: "no new buffer file can be made",
  CaptureWrites: "the GOP's bytes are written (or the write fails)",
  CaptureReports: "the ring swaps the GOP to its file copy",
  HaltClearsAlive: "capture is stopped",
  HaltEmptiesRing: "the buffer is emptied",
  CaptureStops: "the capture thread exits",
  CaptureFinishes: "the capture thread closes its last GOP, or lets old ones go, and exits",
  ClipSnapshots: "you press the clip key",
  ClipReads: "the clip reads one GOP",
  FileDeleted: "an unused buffer file is deleted",
  AllStopped: null,
}[a] ?? a);
