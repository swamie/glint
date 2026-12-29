---
name: verify-replay-buffer
description: Model-check Glint's replay buffer (recorder.rs VideoRing spill to disk and its writer thread, spill.rs buffer files, clip, recording and screenshot readers) with TLA+. Use before merging any change to how GOPs are added, evicted, written to buffer files, swapped, snapshotted, read back or deleted, or to the ring lock around them.
---

# Verify the replay buffer

Glint keeps the last N seconds of video in a ring of GOPs (`VideoRing` in `src-tauri/src/recorder.rs`). With the buffer set to "mixed" or "disk", GOPs that leave the RAM window are written to buffer files (`Seg` in `src-tauri/src/spill.rs`). Several threads share the ring, and the files are written and read **without** the ring lock. A TLA+ model (`tools/verify/buffer/ReplayBuffer.tla`) checks every interleaving of those threads within small bounds.

## What is promised

| Rule (TLA+ invariant) | In plain words | Harm if it breaks |
| --- | --- | --- |
| `ClipGetsItsOwnPicture` | A clip (or a recording or screenshot) reads back exactly the bytes of every GOP it took, even if the buffer moves on while it is saved. | Saved clips with garbage, a gap or another moment's video. When a read fails, a clip keeps the part of the GOP that was already read and logs it, a recording leaves the GOP out without a line in the log, and a screenshot fails. |
| `DiskGopsHoldTheirBytes` | Every GOP marked "on disk", in the ring or held by a clip, points at a file that still exists and holds its bytes at that place. | Same as above, for any later reader. |
| `CountersMatch` | `bytes` and `disk_bytes` equal the RAM and disk GOPs in the ring. | `usize` underflow: panic in the capture thread, or a wrong RAM figure. |
| `DiskPrefix` | The first `ram_start` GOPs are on disk. | `spill_plan` starts at `ram_start`, so RAM GOPs below it never leave RAM: RAM grows. |

## The model in short

Each TLA+ action is one critical section (ring `Mutex` held) or one step done without the lock.

- **Capture thread.** `CaptureFeeds` is one `feed_ram`: it looks at `alive`, closes a GOP and evicts old ones, all under the lock. `begin_epoch`, `end_epoch` and the eviction of a parked capture take the lock without looking at `alive` again, so one of them can still run after the capture was stopped: `CaptureFinishes`.
- **Writer thread.** With the buffer on disk, `spill_writer` moves GOPs to the files on a thread of its own ("wr"), while the capture thread ("cap") goes on feeding and evicting. `WriterPlans` starts a plan (alive check and `spill_plan`, lock held). When that thread could not be started, the capture thread plans and writes itself, right after `feed_ram` (`inline`). With the buffer in RAM only, every plan is empty. The rest is the same for both threads: `PlanSkipsDisk`, `PlanReserves`, `PlanReserveFails` and `PlanEnds` are the `spill_plan` loop (no order of steps gets to `PlanSkipsDisk`: a GOP on disk is always below `ram_start`), `CaptureWrites` is `Spill::write` (no lock, may fail), `CaptureReports` is `spill_done` (lock).
- **Stopping.** `HaltClearsAlive` and `HaltEmptiesRing` are `Pipe::halt`. Emptying the ring also drops the open GOP, so that `CaptureFinishes` has none left to close.
- **Readers.** `ClipSnapshots` takes GOPs under the lock (`VideoRing::snapshot`, `gops_since`, `newest_live`). `ClipReads` reads one GOP without the lock and lets go of it. A recording does exactly that. A clip or screenshot keeps all its GOPs until it is done, which can only keep files longer.
- **Files.** `FileDeleted` is `Drop for Seg`, which hands the file to the `buf-delete` thread (`deleter`): a file may be deleted any time after the last `Arc<Seg>` is gone (file being filled, GOPs in the ring, planned spills, GOPs a reader still has). GOP ids are never reused, so record equality stands for `Arc::ptr_eq`.

## Coverage
The last column is the checksum of each piece of code when the model was last confirmed to describe it. `node tools/verify/buffer/check.js --drift` lists the rows whose code has changed since.

| File | Code | Region (from / to) | Model actions | Checksum |
| --- | --- | --- | --- | --- |
| `src-tauri/src/recorder.rs` | `Gop::write_to` | | ClipReads | `eace4c90ba75` |
| `src-tauri/src/recorder.rs` | `Gop::write_using` | | ClipReads | `95134d1a05d8` |
| `src-tauri/src/recorder.rs` | `Spill::write` | | CaptureWrites | `c133765f3992` |
| `src-tauri/src/recorder.rs` | `VideoRing::clear` | | HaltEmptiesRing | `27771d6fce17` |
| `src-tauri/src/recorder.rs` | `VideoRing::set_spill` | | `Init` (runs before any other thread has the ring) | `38c1794e9ee9` |
| `src-tauri/src/recorder.rs` | `VideoRing::reserve_seg` | | PlanReserves, PlanReserveFails (`Full`) | `64ddd92d215b` |
| `src-tauri/src/recorder.rs` | `VideoRing::spill_plan` | | PlanSkipsDisk, PlanReserves, PlanReserveFails, PlanEnds | `2ceacfa39d8c` |
| `src-tauri/src/recorder.rs` | `VideoRing::spill_due` | | PlanEnds (planning may stop at any GOP) | `04be9a74b7f8` |
| `src-tauri/src/recorder.rs` | `VideoRing::spill_backlog` | | WriterPlans (the writer may start at any time) | `fe0e85774558` |
| `src-tauri/src/recorder.rs` | `VideoRing::spill_done` | | CaptureReports, `Swap` | `a15aa6f39ba7` |
| `src-tauri/src/recorder.rs` | `VideoRing::spill_failed` | | PlanReserveFails, CaptureReports | `91e2c4f00422` |
| `src-tauri/src/recorder.rs` | `VideoRing::begin_epoch` | | CaptureFeeds (evicts nothing), CaptureFinishes | `a310e461130e` |
| `src-tauri/src/recorder.rs` | `VideoRing::end_epoch` | | CaptureFeeds (evicts nothing), CaptureFinishes | `c5e482572033` |
| `src-tauri/src/recorder.rs` | `VideoRing::close_gop` | | CaptureFeeds, CaptureFinishes | `aeed60292630` |
| `src-tauri/src/recorder.rs` | `VideoRing::evict` | | `Evict` | `423aee595393` |
| `src-tauri/src/recorder.rs` | `VideoRing::feed_ram` | | CaptureFeeds | `e67a65d6e523` |
| `src-tauri/src/recorder.rs` | `VideoRing::packet` | | CaptureFeeds | `fbd23aa25137` |
| `src-tauri/src/recorder.rs` | `VideoRing::open_gop` | | ClipSnapshots (a copy, left out) | `7b85a8e844f9` |
| `src-tauri/src/recorder.rs` | `VideoRing::newest_live` | | ClipSnapshots (one GOP) | `a48bb83e927c` |
| `src-tauri/src/recorder.rs` | `VideoRing::snapshot` | | ClipSnapshots | `309e7875c0b4` |
| `src-tauri/src/recorder.rs` | `Pipe::halt` | | HaltClearsAlive, HaltEmptiesRing | `6d82f1cb983b` |
| `src-tauri/src/recorder.rs` | `spill_writer` | | WriterPlans, WriterStops, CaptureWrites, CaptureReports | `fdc2da47e338` |
| `src-tauri/src/recorder.rs` | `ring_spill_bell` | | WriterPlans (the writer may start at any time) | `e50163fc558c` |
| `src-tauri/src/recorder.rs` | `supervise` | `let mut spiller =` / `buf-write-` | `inline` | `ac7bb7937023` |
| `src-tauri/src/recorder.rs` | `supervise` | `while pipe.is_parked()` / `evict(now_secs())` | CaptureFeeds (evict only), CaptureFinishes | `bcfac6d5a622` |
| `src-tauri/src/recorder.rs` | `supervise` | `let mut slot = pipe.child` / `begin_epoch(now_secs())` | CaptureFeeds (evicts nothing), CaptureFinishes | `0e54c28e6d86` |
| `src-tauri/src/recorder.rs` | `supervise` | `if let Some(bell) = &spiller` / `end_epoch()` | CaptureStops, CaptureFeeds, CaptureWrites, CaptureReports, CaptureFinishes | `3d8fb34705f3` |
| `src-tauri/src/recorder.rs` | `Recorder::snapshot` | | ClipSnapshots | `4620a6c963ab` |
| `src-tauri/src/recorder.rs` | `Recorder::gops_since` | | ClipSnapshots | `86a4354f85dd` |
| `src-tauri/src/recorder.rs` | `watch_black` | `let newest = pipe.ring` / `gop.write_to(&mut data)` | ClipSnapshots, ClipReads | `cf0d3e915363` |
| `src-tauri/src/spill.rs` | `Seg::create` | | PlanReserves (a new, unique file) | `b336ba0bc179` |
| `src-tauri/src/spill.rs` | `Seg::write_at` | | CaptureWrites | `ac92331cbc8d` |
| `src-tauri/src/spill.rs` | `Seg::read_at` | | ClipReads | `18edced017af` |
| `src-tauri/src/spill.rs` | `Seg::drop` | | FileDeleted | `d61dabbc7c5a` |
| `src-tauri/src/spill.rs` | `deleter` | | FileDeleted (deletes only the file it was given) | `727c01a56e28` |
| `src-tauri/src/clip.rs` | `write_as` | `if let Some(mut stdin)` / `could not be read from the buffer` | ClipReads | `b8ef8fbe4f94` |
| `src-tauri/src/longrec.rs` | `feed_video` | `in gops.into_iter()` / `in gops.into_iter()` | ClipReads (lets go of each GOP) | `c864e544babe` |
| `src-tauri/src/longrec.rs` | `feed_video` | `Gop::write_to(&g, &mut data)` / `Gop::write_to(&g, &mut data)` | ClipReads | `119866f12f02` |
| `src-tauri/src/screenshot.rs` | `buffer_picture` | `let snapped =` / `g.write_to(&mut f)` | ClipSnapshots, ClipReads | `5b75e3c277ef` |

Left out on purpose:

- The open GOP (`cur`). It is always in RAM, and readers get a copy of it.
- Times: PTS, epochs and how far a clip moves each GOP (`Snapshot::moves`). A snapshot may start at any GOP, and eviction may drop any number of the oldest.
- `retry_at` and the RAM window. Planning may stop at any GOP.
- What wakes the writer thread (`spill_backlog`, `ring_spill_bell`). The model may start it at any time, so it does not check that a GOP that is due wakes it, or that the capture waits when more than 64 MB are due.
- More than one reader at a time.
- The sound buffers (`audio.rs`, `procaudio.rs`). They have their own files and writer thread.
- Byte sizes (GOPs are 1 or 2 units), and file errors other than "create failed" and "write failed".
- `spill::clean`, which deletes the files that an ended Glint left behind. It never touches files of its own process.
- `VideoRing::feed` and `VideoRing::spill`. Only tests use them.

## When to use this

Run `node tools/verify/buffer/check.js --drift`. If it lists a covered row, or your diff touches anything in the table, the lock around the ring, `Store`, `Seg`, or adds a reader or writer of `VideoRing.gops` (`grep -n "ring.lock()\|write_to(\|write_using(\|gops_since\|\.snapshot" src-tauri/src/*.rs`), this skill applies. Otherwise you are done.

## Run it

If `--drift` lists a row, first change the model to match the new code (step 1 of [Update it](#update-it-after-an-intended-change)). Until then a pass describes the old code.

Needs Java 11+ and Node. The first run downloads `tla2tools.jar` 1.7.4 (checked by SHA-256) into `%LOCALAPPDATA%\glint-verify` (Windows) or `~/.cache/glint-verify`.

```sh
node tools/verify/buffer/check.js --quick    # seconds, MaxGops = 3
node tools/verify/buffer/check.js            # full bounds, 1 to 3 minutes
node tools/verify/buffer/check.js --mutants  # proves the rules can still fail, under a minute
```

Bounds are in `tools/verify/buffer/ReplayBuffer.cfg`: 4 GOPs of size 1 or 2, files of 3 units, at most 3 files, one capture thread, one writer thread, one reader that may save many clips, one halt. Both ways of writing are checked: on the writer thread and `inline`. A pass means no interleaving within those bounds breaks a rule; it says nothing about larger buffers, other threads, or code the model leaves out.

It keeps every processor core busy, so ask before you run it on a PC that somebody is using. The command to run it on GitHub is in the `verify-clip-library` skill and runs both models.

## Read a result

Read every failure with the pstack `/statechart` skill. Give it `tools/verify/buffer/ReplayBuffer.tla`, the config that `check.js` names under the failure, and the view `tools/verify/buffer/view.mjs`, with an output folder outside the repo. It prints the shortest path to each broken rule in plain words. `check.js` stops at the first broken rule; `/statechart` lists the others and names those it did not check. A pass has far too many states for a chart, so read the last lines of `check.js` instead.

`/statechart` gets TLC and Java with `mise`. Without `mise` it stops with "Cannot find TLC". Then set `TLA2TOOLS` to the full path of the `tla2tools-1.7.4.jar` that `check.js` downloaded (the folder is in [Run it](#run-it)); it then uses the `java` that `check.js` uses.

Then decide which it is:

1. **Real bug**: replay the path against the code, one action at a time, using the Model actions column to find the lines. If each step is possible in Rust (same lock boundaries, same order), it is a real bug. Say it with the path in the code's words (for example: "the writer thread reserves a place in file 1 for GOP 1 and marks it on disk, you press the clip key, the clip reads GOP 1 from file 1 before the write"). Never weaken a rule to make it pass. What comes next depends on where the bug is:
   - In the change you are making: fix that change or drop it, make the model match the code again, and run all the checks again. Tell the user what the model found.
   - In code that was there before, or in a change you only review: report it. Do not change product code unless the user asks.
2. **Modeling error**: some step in the path cannot happen in Rust (the model lets a thread act without a lock it really holds, or skips a check the code has). Fix the model to match the code, rerun, and rerun `--mutants`.

## Update it after an intended change

1. Read the diff of each changed row. Change the matching action(s) in `ReplayBuffer.tla` so each action is still one critical section or one lock-free step of the new code. Add an action for a new reader, writer or lock section.
2. If a rule's meaning changed by design, change the rule and its row in "What is promised", and say so to the user.
3. `check.js --quick`, then `check.js`, then `check.js --mutants`. If a rule breaks, go to [Read a result](#read-a-result) and do not go on to steps 4 and 5 until every rule holds. Every mutant must still be caught. If the code made a mutant meaningless, replace it with a break of the new code, listed in `mutants` in `check.js` with the rule it must break, and add the `Bug = "..."` branch in the spec.
4. Update the Coverage table (rows, regions, actions) so `--drift` finds every covered piece.
5. Only after the model describes the new code, run `node tools/verify/buffer/check.js --accept`. It writes the new checksums into the table, and `--drift` then prints "No covered code changed".

To bring a stale verification back in line without a code change in hand, use pstack's `/maintain-formal-verification-skill`.
