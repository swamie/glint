---
name: verify-clip-library
description: Model-check that Glint never loses a saved clip or its name and star (library.rs load, save and backup, core.rs and naming.rs moves and renames, the start-up search, util.rs file writes) with TLA+. Use before merging any change to how library.json is written or read, how clip files are moved, renamed, copied or deleted, or what happens to an entry whose file is missing.
---

# Verify the clip library

A clip is two things: a video file, and an entry in `library.json` with its name, star, game and folder. Glint can end, the power can go out, the disk can be full, another program can hold a file and the clips folder can be away, at any moment. A TLA+ model (`tools/verify/library/ClipLibrary.tla`) checks every order of those events within small bounds.

## What is promised

| Rule (TLA+ invariant) | In plain words | Harm if it breaks |
| --- | --- | --- |
| `EveryClipListed` | Once Glint has started and searched the clips folder, every clip whose file is there is in the library. | "My clip disappeared": the video is on the disk, but Glint does not show it. |
| `NamesAndStarsKept` | Once `library.json` or its backup has a clip's entry, name and star, they are never lost again. | Clips come back as "Imported", without their name, game and star. |
| `SetAsideOnlyIfGone` | An entry is set aside (hidden, but remembered) only when its file was deleted or taken away. | A clip vanishes from the library while its file is there, for example because the clips folder was not connected yet. |
| `VideosSafe` | No step of Glint loses the only whole copy of a video that was safely on the disk. | The video itself is gone. |
| `ListReadable` | At every moment `library.json` or `library.json.bak` is whole. | The whole library is empty at the next start. |

The promise does not cover a clip that you deleted, a file that another program deleted (its entry is remembered and comes back with the file), or a video that a power cut ruined before Windows had written it to the disk. What returns while Glint runs (a file, another drive, the real clips folder in place of a new one) is found at the next start or rescan.

## The model in short

Each TLA+ action is one step on the disk, or one change of the library while its `Mutex` is held.

- **Saving.** `Library::save_now` calls `util::write_pair`: `library.json` (`SaveSwaps`, `SaveHasNoRoom`), then the backup (`BackupSwaps`, `BackupHasNoRoom`, `BackupHolds`). When another program holds `library.json`, the backup gets the new list first, and only then is `library.json` written over in place (`SaveSwapRefused`, `SaveEmpties`, `SaveWritesInPlace`). `disk.ahead` (`library.json.ahead`) says that only the backup has the newest list. A save that fails leaves `dirty` set for `SaveDue`.
- **Moving.** A move first saves where the file can end up (`MoveNotesPlace`, `Library::note_moves`), and only then touches the file: a rename (`MoveRenames`), a rename with a name in between (`MoveParks`, bulk rename), or a flushed copy to another drive (`MoveFlushesSource`, `MoveCopies`, `MoveCopied`, `MoveFlushes`, `MoveDeletesSource`). `MoveListed` puts the new path in the entry. `moving` in the entry says that a move was noted and has not ended: only then does another drive that is away keep an entry from being set aside. `world.near` says that a rename has shown the place outside the clips folder to be on the same drive.
- **Starting.** `GlintStarts` is `Library::start`: `ReadLists` chooses between the two files, each of which another program can hold. While the newest list can be in a held file the library is `unread`: it has only the clips made since, saves nothing and moves nothing, until `ListReadLater` takes the real list over. Otherwise it finds moved files in `also` and sets entries without a file aside (`away`). It writes nothing: the list is only marked `dirty`, and `app.rs` saves it once this is the only Glint. If a Glint that was still closing saved the list meanwhile, `app.rs` reads it again first (`Library::start_again`), so the model reads and starts in one step. `GlintSearchesFolder` and `SearchNoted` are `Core::find_unlisted`. It waits for a clips folder that is away, and it ends the search only when a listed clip is in the folder. `disk.mark` is `library.searched`: which clips existed when the last search ended. `SaveNotesOldSearch` writes it before `library.json` when it is missing or too new.
- **What can be away.** `world.absent`: the clips folder (`FolderGoes`), the same with a new, empty folder in its place (`FolderReplaced`: Glint makes one when it needs it, or another drive gets the letter), or the drive with the place outside the clips folder.
- **What a power cut can take.** `disk.soft` says for each file whether its video or only its name is not on the disk yet, and `disk.undo` holds the renames that can be taken back. `PowerCut` takes any of the first and any tail of the second.

## Coverage
The last column is the checksum of each piece of code when the model was last confirmed to describe it. `node tools/verify/library/check.js --drift` lists the rows whose code has changed since.

| File | Code | Region (from / to) | Model actions | Checksum |
| --- | --- | --- | --- | --- |
| `src-tauri/src/util.rs` | `write_pair` | | the order of the save and backup actions, SaveSwapRefused, BackupHolds, `Holds` | `e04af46e2b28` |
| `src-tauri/src/util.rs` | `read_pair` | | `ReadLists` | `dd0b23903571` |
| `src-tauri/src/util.rs` | `write_swapped` | | SaveSwaps, SaveHasNoRoom, SaveEmpties, SaveWritesInPlace, and the same for the backup | `555bcd85f0d4` |
| `src-tauri/src/util.rs` | `read_kept` | | `ReadLists` (`heldMain`, `heldBak`, `Unusable`) | `49e7071dd08e` |
| `src-tauri/src/util.rs` | `flush_file` | | MoveFlushesSource, MoveFlushes | `2f8a1a8792e5` |
| `src-tauri/src/util.rs` | `copy_checked` | | MoveFlushesSource, MoveCopied, MoveFlushes | `58710df09f33` |
| `src-tauri/src/util.rs` | `rename_new` | | MoveRenames, MoveReturns (`Free`) | `eb107751e8e5` |
| `src-tauri/src/util.rs` | `copy_whole` | | MoveCopies, MoveCopied, MoveFlushes | `aeb73ad0acbe` |
| `src-tauri/src/util.rs` | `move_new` | | MoveRenames, MoveCopies, MoveDeletesSource, MoveFails | `4be482a6af59` |
| `src-tauri/src/library.rs` | `ClipMeta::note_place` | | MoveNotesPlace | `dd41526d4057` |
| `src-tauri/src/library.rs` | `ClipMeta::moved_to` | | MoveListed, `Located` | `b92d3e36d4dc` |
| `src-tauri/src/library.rs` | `ClipMeta::listed` | | `Refreshed` (`ours`) | `640f289a134e` |
| `src-tauri/src/library.rs` | `ClipMeta::is_at` | | `Fits` | `6ef13dbd2e89` |
| `src-tauri/src/library.rs` | `ClipMeta::locate` | | `Located` | `1b45a39440f4` |
| `src-tauri/src/library.rs` | `deleted` | | `Refreshed` (`lost`) | `2f02f21b6769` |
| `src-tauri/src/library.rs` | `Library::start` | | GlintStarts | `eec02951c2d3` |
| `src-tauri/src/library.rs` | `Library::start_again` | | GlintStarts (reads and starts in one step) | `745f91288b8a` |
| `src-tauri/src/library.rs` | `Library::read` | | GlintStarts, ListReadLater, `Loaded` | `bf26c9aaf591` |
| `src-tauri/src/library.rs` | `Library::take_over` | | ListReadLater | `9b737df2c703` |
| `src-tauri/src/library.rs` | `Library::take_in` | | ListReadLater, `Loaded` (`new`, `had`) | `3f6b44b365df` |
| `src-tauri/src/core.rs` | `Core::read_held` | | ListReadLater | `50f7f2f0a1cc` |
| `src-tauri/src/library.rs` | `Library::refresh` | | `Refreshed` | `7dd44f0b7217` |
| `src-tauri/src/library.rs` | `Library::replaced` | | `Refreshed` (`ours`), FolderReplaced | `8b44df56fe84` |
| `src-tauri/src/library.rs` | `drive_offline` | | `Unplugged` | `2b9ba14d4333` |
| `src-tauri/src/library.rs` | `Library::claim` | | `Claimed` | `bf4061e5e85c` |
| `src-tauri/src/library.rs` | `Library::save` | | `Changed` | `df9d05ab137f` |
| `src-tauri/src/library.rs` | `Library::save_now` | | SaveNotesOldSearch, `Finish` | `3d0ca33a9518` |
| `src-tauri/src/library.rs` | `Library::save_due` | | SaveDue | `ac876d816a1e` |
| `src-tauri/src/library.rs` | `Library::note_searched` | | SearchNoted | `2f26c414ae96` |
| `src-tauri/src/library.rs` | `Library::note_moves` | | MoveNotesPlace | `627f972dff5e` |
| `src-tauri/src/library.rs` | `Library::add` | | ClipListed | `c4f8f250f282` |
| `src-tauri/src/library.rs` | `Library::remove` | | ClipUnlisted | `44489b6f1228` |
| `src-tauri/src/core.rs` | `Core::save_clip` | `lib.add(meta.clone())` / `util::flush_file(&path)` | ClipListed, TimePasses | `c5599444177d` |
| `src-tauri/src/core.rs` | `Core::refresh` | | GlintSearchesFolder (no job is running) | `6cd52b3a1d93` |
| `src-tauri/src/core.rs` | `Core::list_new` | | GlintSearchesFolder (`adopts`) | `30f99186ac85` |
| `src-tauri/src/core.rs` | `Core::find_unlisted` | | GlintSearchesFolder, SearchNoted | `62c82acde49b` |
| `src-tauri/src/core.rs` | `Core::rename_folder` | | MoveNotesPlace, MoveRenames, MoveListed | `de87049f2ee6` |
| `src-tauri/src/core.rs` | `Core::rename_clip` | | MoveNotesPlace, MoveRenames, MoveFails, MoveListed | `6b8f7e611149` |
| `src-tauri/src/core.rs` | `Core::move_files` | | MoveNotesPlace, MoveListed, MoveFails | `21a930cc7522` |
| `src-tauri/src/core.rs` | `Core::move_kept` | | MoveNotesPlace, MoveRenames, MoveCopies, MoveListed | `7fca36e45977` |
| `src-tauri/src/naming.rs` | `move_files` | | MoveNotesPlace, MoveParks, MoveRenames, MoveReturns, MoveNotesOther, MoveStaysParked | `9bd9491a2567` |
| `src-tauri/src/core.rs` | `Core::bin_clip` | | ClipBinned, ClipUnlisted | `dfb08fd6a43c` |

Left out on purpose:

- Finding a file by its size or name (`relink`): only an extra chance.
- Project drafts, clips that are only online, and the settings file, which holds the path of the clips folder.
- Exports to a folder outside the clips folder, and replacing a clip or screenshot by its edit. They flush and save first; `--folders-test` covers them.
- Two clips of exactly the same size. The model knows a clip by its identity, Glint by its size, so after a crash those two could be taken for each other.
- `MoveNotesOther`: it needs three clips that take each other's names, more than the bounds have. `--folders-test` covers it.
- Copies of imported and dropped files (`import.rs`: `import_one`, `copy_dropped`). The copy is flushed before the clip uses it, and the original is not touched.
- A clip that is saved into a new folder that has the place of the clips folder. `--folders-test` covers it. If the user deleted the whole clips folder on purpose, its clips stay listed until they are deleted in Glint.
- A clip whose move to another drive was cut off, when a new clip then takes its old file name. It is set aside until that drive is back at a start or rescan (two things that go wrong and two clips, more than the bounds have).
- More than one thing away at once, or a drive that goes away in the middle of a copy. In the code the entry then stays listed, or comes back with the drive.
- One drive with two names (a mapped letter and its network path) of which only one is away.
- Both list files unusable at once. The model damages only `library.json`, and only while the backup has everything that is in it.
- A power cut that takes back the swap of `library.json` during the save itself. That save was not finished, so nothing relied on it: flushing the backup also writes that rename to the disk.
- `library.since.json`, the clips made while the list was `unread`, for a Glint that ends before it could read it (`Library::read_since`). The model loses those entries when Glint ends and lets the search find the files; `--folders-test` covers their names and stars.
- A clip's file that another program changed. Glint then takes the new size for its own (`Library::refresh`).
- Recordings that get their markers after they ended (`longrec.rs`): a flushed copy takes the place of the file. `--folders-test` covers it.
- The mark file `library.json.ahead` that cannot be written although the backup can.
- A list file that the user replaces by hand. `--folders-test` covers it.
- The day of margin that the start-up search adds (`SEARCH_MARGIN_MS`). The model searches without it, which is harder.

## When to use this

Run `node tools/verify/library/check.js --drift`. If it lists a covered row, or your diff touches anything in the table, writes `library.json`, or moves, renames, replaces or deletes a file of a listed clip anywhere else (`grep -n "fs::rename\|fs::remove_file\|trash::delete" src-tauri/src/*.rs`), this skill applies. Otherwise you are done.

## Run it

If `--drift` lists a row, first change the model to match the new code (step 1 of [Update it](#update-it-after-an-intended-change)). Until then a pass describes the old code.

Needs Java 11+ and Node. The first run downloads `tla2tools.jar` 1.7.4 (checked by SHA-256) into `%LOCALAPPDATA%\glint-verify` (Windows) or `~/.cache/glint-verify`.

```sh
node tools/verify/library/check.js --quick    # one clip, 2 to 4 minutes
node tools/verify/library/check.js            # one clip, then two, 4 to 6 minutes
node tools/verify/library/check.js --mutants  # proves the rules can still fail
```

It keeps every processor core busy, so ask before you run it on a PC that somebody is using. On GitHub, for both models, on a branch you pushed:

```sh
gh workflow run windows.yml --ref <branch> -f run=verify
```

The bounds are `quick` and `full` in `tools/verify/library/check.js`, over `ClipLibrary.cfg`. Each run has two places in the clips folder and one move.

| Run | Clips | Place outside the clips folder | Things that go wrong |
| --- | --- | --- | --- |
| 1 (`quick`) | 1 | yes | 2: Glint ends, power cut or damaged list. As long as one of them is left, also file taken, or folder or drive away. |
| 2 | 2 | no | 0 |

A full disk or a held file can happen at every save in both and does not count. A pass means that no order of steps within those bounds breaks a rule. It says nothing about more clips or moves, about two clips in one crash, or about code the model leaves out. `--mutants` first checks the model without a break, then breaks it in the ways listed in `check.js`.

The model checks the design. The code itself is checked by the self-test, which breaks real files in the same ways. Always run it too, also when the model already fails: `-f run=test -f only=folders,naming`, or here `tools/selftest.ps1 -Exe <glint.exe> -Only folders,naming`.

## Read a result

Read every failure with the pstack `/statechart` skill. Give it `tools/verify/library/ClipLibrary.tla`, the config that `check.js` names under the failure (`ClipLibrary.cfg` has the bounds of neither run), and the view `tools/verify/library/view.mjs`, with an output folder outside the repo. It prints the shortest path to each broken rule in plain words. `check.js` stops at the first broken rule; `/statechart` lists the others and names those it did not check. A pass has far too many states for a chart, so read the last lines of `check.js` instead.

Then decide which it is:

1. **Real bug**: replay the path against the code, one action at a time, using the Model actions column to find the lines. If each step is possible in Rust, in that order, clips can be lost. Report it with the path in the code's words (for example: "the clip's file is written, Glint ends before `Library::add`, the next start does not search the folder"). This is high severity. Never weaken a rule to make it pass. `relink` may find the file again by its size or name. That does not make it a modeling error: say in the report which clips it cannot find.
2. **Modeling error**: some step in the path cannot happen in Rust (the model skips a check or a flush the code has, or carries something over a restart that only lived in memory). Fix the model to match the code, rerun, and rerun `--mutants`.

## Update it after an intended change

1. Read the diff of each changed row, also when you only review the change. Change the matching actions in `ClipLibrary.tla` so each action is still one step on the disk or one change under the library's lock. A new way to move, replace or delete a clip's file needs its own actions, and so does a step that is left out or comes in another order. When only one of several callers changed, add an action for it and leave the shared one (`MoveNotesPlace`) as it is.
   If a rule breaks now, stop and report it. Do not go on to steps 4 and 5.
2. If a rule's meaning changed by design, change the rule and its row in "What is promised", and say so to the user.
3. `check.js --quick`, then `check.js`, then `check.js --mutants`. Every mutant must still be caught. If the code made a mutant meaningless, replace it with a break of the new code, listed in `mutants` in `check.js` with the rule it must break, and add the `Has("...")` branch in the spec.
4. Update the Coverage table (rows, regions, actions) so `--drift` finds every covered piece.
5. Only after the model describes the new code, run `node tools/verify/library/check.js --accept`. It writes the new checksums into the table, and `--drift` then prints "No covered code changed".

To bring a stale verification back in line without a code change in hand, use pstack's `/maintain-formal-verification-skill`.
