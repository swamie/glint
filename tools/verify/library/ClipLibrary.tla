---------------------------- MODULE ClipLibrary ----------------------------
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
    A, B, In1, In2,
    Clips,
    Folder,
    Outside,
    MaxMoves,
    MaxStops,
    Bug

None == "none"
\* The name in between of a bulk rename is written as the clip itself.
Park(c) == c
Places == Folder \cup Outside
Paths == Places \cup { Park(c) : c \in Clips }
Has(b) == b \in Bug

\* The clips are alike, and so are the places in the folder: TLC checks one of each such set of states.
Alike == Permutations(Clips) \cup Permutations(Folder)

NoFile == [c |-> None, good |-> FALSE]
Video(c, ok) == [c |-> c, good |-> ok]
Entry(p, a, s) == [path |-> p, also |-> a, star |-> s, moving |-> FALSE]
NoEntry == Entry(None, {}, 0)
NoList == [c \in Clips |-> NoEntry]
Saved(list, away, made, soft) == [st |-> "good", list |-> list, away |-> away, made |-> made, soft |-> soft]
Unusable == [st |-> "bad", list |-> NoList, away |-> {}, made |-> {}, soft |-> FALSE]

VARIABLES
    disk,
    run,
    world

vars == << disk, run, world >>

Off == [up |-> FALSE, unread |-> FALSE, list |-> NoList, away |-> {}, save |-> "idle", half |-> FALSE, why |-> None, dirty |-> FALSE,
        look |-> "no", since |-> {}, born |-> {}, owed |-> FALSE,
        job |-> [c \in Clips |-> "none"], to |-> [c \in Clips |-> None],
        at |-> [c \in Clips |-> None], pend |-> [c \in Clips |-> None]]

Init ==
    /\ disk = [file |-> [p \in Paths |-> NoFile], soft |-> [p \in Paths |-> "no"], undo |-> << >>, marked |-> FALSE, mark |-> {},
               main |-> Saved(NoList, {}, {}, FALSE), bak |-> Saved(NoList, {}, {}, FALSE), newer |-> "bak", ahead |-> FALSE]
    /\ run = Off
    /\ world = [near |-> FALSE, made |-> {}, ruined |-> {}, safe |-> {}, binned |-> {}, taken |-> [c \in Clips |-> None],
                gone |-> {}, back |-> {}, absent |-> "no", saved |-> [c \in Clips |-> -1], moves |-> 0, stops |-> 0]

InFolder(p) == p \notin Outside
\* `world.absent`: "folder" the clips folder, "replaced" the same with a new, empty folder in its place,
\* "outside" the drive of the other places. `world.near`: a rename
\* has shown that those are on the drive of the clips folder.
There(p) == p # None /\ world.absent \in (IF InFolder(p) THEN {"no", "outside"} ELSE {"no", "folder", "replaced"})
\* `drive_offline`. `offline`: the whole drive of the clips folder is away, not only the folder.
Unplugged(p, offline) == ~There(p) /\ (p \in Outside \/ (offline /\ world.absent = "folder"))
Fits(p, c) == There(p) /\ disk.file[p].c = c
Free(p) == There(p) /\ disk.file[p] = NoFile
Entered(c) == run.list[c] # NoEntry
Listed(c) == Entered(c) /\ c \notin run.away
Idle == run.up /\ run.save = "idle"

Changed(r) ==
    \/ ~r.unread /\ run' = [r EXCEPT !.save = "main"]
    \/ run' = [r EXCEPT !.dirty = TRUE]

-----------------------------------------------------------------------------
\* Clips

\* `Library::claim`: clip c has the file at p, so another entry with that path has lost its own,
\* unless that file is just being moved from there.
ClaimedIn(list, p, c) ==
    { x \in Clips \ {c} : /\ list[x] # NoEntry /\ list[x].path = p
                          /\ Has("claims_moving") \/ \A q \in list[x].also : ~Fits(q, x) }
Claimed(p, c) == ClaimedIn(run.list, p, c)

ClipWritten(c) ==
    /\ run.up /\ c \notin world.made
    /\ \E p \in Folder :
         /\ Free(p)
         /\ disk' = [disk EXCEPT !.file[p] = Video(c, TRUE), !.soft[p] = "data"]
         /\ run' = [run EXCEPT !.pend[c] = p]
    /\ world' = [world EXCEPT !.made = @ \cup {c}]

ClipListed(c) ==
    /\ Idle /\ run.pend[c] # None
    /\ Changed([run EXCEPT !.list[c] = Entry(run.pend[c], {}, @.star), !.pend[c] = None,
                           !.away = (@ \ {c}) \cup Claimed(run.pend[c], c)])
    /\ UNCHANGED << disk, world >>

ClipStarred(c) ==
    /\ Idle /\ Listed(c) /\ run.list[c].star = 0
    /\ Changed([run EXCEPT !.list[c].star = 1])
    /\ UNCHANGED << disk, world >>

ClipBinned(c) ==
    /\ Idle /\ Listed(c) /\ run.job[c] = "none" /\ c \notin world.binned
    /\ Fits(run.list[c].path, c)
    /\ disk' = [disk EXCEPT !.file[run.list[c].path] = NoFile, !.soft[run.list[c].path] = "no"]
    /\ world' = [world EXCEPT !.binned = @ \cup {c}]
    /\ run' = [run EXCEPT !.job[c] = "binned"]

ClipUnlisted(c) ==
    /\ Idle /\ run.job[c] = "binned"
    /\ Changed([run EXCEPT !.list[c] = NoEntry, !.away = @ \ {c}, !.job[c] = "none"])
    /\ UNCHANGED << disk, world >>

-----------------------------------------------------------------------------
\* Saving library.json, then library.json.bak

Now(soft) == Saved(run.list, run.away, world.made, soft)
Same(a, b) == a.st = "good" /\ b.st = "good" /\ a.list = b.list /\ a.away = b.away
Holds(f) == f.st = "good" /\ f.list = run.list /\ f.away = run.away

MainIs(d, f) == [d EXCEPT !.main = f, !.newer = "main"]
BackupIs(d, f) == [d EXCEPT !.bak = f, !.newer = "bak"]

\* Says that only the backup has the newest list (`library.json.ahead`).
Ahead(yes) == yes /\ ~Has("no_ahead_mark")
Noted(d) == [d EXCEPT !.ahead = Ahead(run.half)]

\* One of the two files has the list now, so what is in it may not be lost any more.
Written == world' = [world EXCEPT !.saved = [x \in Clips |-> IF Entered(x) THEN run.list[x].star ELSE @[x]]]

Finish(ok) ==
    LET c == run.why IN
    run' = [run EXCEPT !.save = "idle", !.half = FALSE, !.why = None, !.dirty = ~ok,
              !.job = IF c = None THEN @
                      ELSE [@ EXCEPT ![c] = IF ok \/ run.at[c] = Park(c) THEN "go" ELSE "none"],
              !.to = IF c = None \/ ok \/ run.at[c] # Park(c) THEN @ ELSE [@ EXCEPT ![c] = Park(c)]]

SaveDue ==
    /\ Idle /\ run.dirty /\ ~run.unread
    /\ run' = [run EXCEPT !.save = "main"]
    /\ UNCHANGED << disk, world >>

SaveMain == run.save = "main" /\ (~run.owed \/ Has("mark_not_first"))

SaveNotesOldSearch ==
    /\ run.save = "main" /\ run.owed /\ ~Has("mark_not_first")
    /\ \/ /\ disk' = [disk EXCEPT !.marked = TRUE, !.mark = run.since]
          /\ run' = [run EXCEPT !.owed = FALSE]
       \/ /\ Finish(FALSE)
          /\ UNCHANGED disk
    /\ UNCHANGED world

NoBackupStep == Has("no_backup") \/ Has("backup_is_a_copy")

OldBackup(d) ==
    IF Has("backup_is_a_copy") /\ disk.main.st = "good"
    THEN { d, [d EXCEPT !.bak = [disk.main EXCEPT !.soft = TRUE]] }
    ELSE { d }

MainDone(ok) == IF NoBackupStep THEN Finish(ok) ELSE run' = [run EXCEPT !.save = "backup", !.half = ~ok]

SaveSwaps ==
    /\ SaveMain
    /\ \E d \in OldBackup(disk) : disk' = MainIs(d, Now(Has("no_flush")))
    /\ MainDone(TRUE)
    /\ Written

SaveHasNoRoom ==
    /\ SaveMain
    /\ disk' = IF Has("full_disk_empties") THEN MainIs(disk, Unusable) ELSE disk
    /\ MainDone(FALSE)
    /\ UNCHANGED world

\* library.json is held by another program: it is written over only after the backup has the new list.
SaveSwapRefused ==
    /\ SaveMain
    /\ \/ /\ ~Has("in_place_unchecked")
          /\ disk' = [BackupIs(disk, Now(Has("no_flush"))) EXCEPT !.ahead = Ahead(TRUE)]
          /\ run' = [run EXCEPT !.save = "refused"]
          /\ Written
       \/ /\ Has("in_place_unchecked")
          /\ run' = [run EXCEPT !.save = "refused"]
          /\ UNCHANGED << disk, world >>
       \/ /\ MainDone(FALSE)
          /\ UNCHANGED << disk, world >>

SaveEmpties ==
    /\ run.save = "refused"
    /\ \E d \in OldBackup(disk) : disk' = MainIs(d, Unusable)
    /\ run' = [run EXCEPT !.save = "in place"]
    /\ UNCHANGED world

SaveWritesInPlace ==
    /\ run.save = "in place"
    /\ \/ /\ disk' = MainIs(disk, Now(Has("no_flush") \/ Has("in_place_unflushed")))
          /\ MainDone(TRUE)
          /\ Written
       \/ /\ MainDone(FALSE)
          /\ UNCHANGED << disk, world >>

BackupHolds ==
    /\ run.save = "backup" /\ Holds(disk.bak)
    /\ disk' = Noted(disk)
    /\ Finish(~run.half)
    /\ Written

BackupSwaps ==
    /\ run.save = "backup" /\ ~Holds(disk.bak)
    /\ disk' = Noted(BackupIs(disk, Now(Has("no_flush"))))
    /\ Finish(~run.half)
    /\ Written

BackupHasNoRoom ==
    /\ run.save = "backup" /\ ~Holds(disk.bak)
    /\ disk' = Noted(disk)
    /\ Finish(FALSE)
    /\ UNCHANGED world

BackupSwapRefused ==
    /\ run.save = "backup" /\ ~Holds(disk.bak)
    /\ Holds(disk.main) \/ Has("in_place_unchecked")
    /\ disk' = BackupIs(disk, Unusable)
    /\ run' = [run EXCEPT !.save = "backup in place"]
    /\ UNCHANGED world

BackupWritesInPlace ==
    /\ run.save = "backup in place"
    /\ \/ /\ disk' = Noted(BackupIs(disk, Now(Has("no_flush") \/ Has("in_place_unflushed"))))
          /\ Finish(~run.half)
          /\ Written
       \/ /\ disk' = Noted(disk)
          /\ Finish(FALSE)
          /\ UNCHANGED world

-----------------------------------------------------------------------------
\* Moving and renaming a clip's file

Note(c, q, more) ==
    IF Has("move_saved_after")
    THEN run' = [run EXCEPT !.job[c] = "go", !.to[c] = q, !.at[c] = IF @ = None THEN run.list[c].path ELSE @]
    ELSE run' = [run EXCEPT !.job[c] = "noted", !.to[c] = q, !.at[c] = IF @ = None THEN run.list[c].path ELSE @,
                            !.list[c].also = @ \cup {q} \cup more, !.list[c].moving = TRUE, !.save = "main", !.why = c]

MoveNotesPlace(c) ==
    /\ Idle /\ ~run.unread /\ Listed(c) /\ run.job[c] = "none" /\ c \notin world.binned
    /\ world.moves < MaxMoves
    /\ Fits(run.list[c].path, c)
    /\ \E q \in Places : Free(q) /\ Note(c, q, IF Has("park_not_noted") THEN {} ELSE {Park(c)})
    /\ world' = [world EXCEPT !.moves = @ + 1]
    /\ UNCHANGED disk

Renamed(c, from, q) ==
    [disk EXCEPT !.file = [@ EXCEPT ![q] = disk.file[from], ![from] = NoFile],
                 !.soft = [@ EXCEPT ![q] = disk.soft[from], ![from] = "no"],
                 !.undo = Append(@, [c |-> c, from |-> from, to |-> q])]

MoveParks(c) ==
    /\ run.job[c] = "go" /\ run.at[c] # Park(c) /\ Fits(run.at[c], c)
    /\ InFolder(run.at[c])
    /\ disk' = Renamed(c, run.at[c], Park(c))
    /\ run' = [run EXCEPT !.at[c] = Park(c)]
    /\ UNCHANGED world

MoveRenames(c) ==
    LET q == run.to[c] IN
    /\ run.job[c] = "go" /\ Fits(run.at[c], c)
    /\ IF Has("rename_replaces") THEN There(q) ELSE Free(q)
    /\ disk' = Renamed(c, run.at[c], q)
    /\ run' = [run EXCEPT !.job[c] = "moved"]
    /\ world' = [world EXCEPT !.near = @ \/ InFolder(run.at[c]) # InFolder(q)]

MoveReturns(c) ==
    LET p == run.list[c].path IN
    /\ run.job[c] = "go" /\ run.at[c] = Park(c) /\ p # Park(c)
    /\ Fits(Park(c), c) /\ Free(p)
    /\ disk' = Renamed(c, Park(c), p)
    /\ run' = [run EXCEPT !.job[c] = "none", !.at[c] = None, !.to[c] = None]
    /\ UNCHANGED world

\* Neither the new nor the old name is free any more: another one is noted, and then used.
MoveNotesOther(c) ==
    /\ Idle /\ run.job[c] = "go" /\ run.at[c] = Park(c) /\ run.to[c] # Park(c)
    /\ ~Free(run.to[c]) /\ ~Free(run.list[c].path)
    /\ \E q \in Folder : Free(q) /\ Note(c, q, {})
    /\ UNCHANGED << disk, world >>

MoveStaysParked(c) ==
    /\ run.job[c] = "go" /\ run.at[c] = Park(c)
    /\ run' = [run EXCEPT !.job[c] = "moved", !.to[c] = Park(c)]
    /\ UNCHANGED << disk, world >>

MoveFlushesSource(c) ==
    /\ run.job[c] = "go" /\ run.at[c] # Park(c) /\ disk.soft[run.at[c]] # "no"
    /\ disk' = [disk EXCEPT !.soft[run.at[c]] = "no"]
    /\ UNCHANGED << run, world >>

MoveCopies(c) ==
    LET q == run.to[c] IN
    /\ run.job[c] = "go" /\ run.at[c] # Park(c) /\ Fits(run.at[c], c) /\ Free(q)
    /\ disk.soft[run.at[c]] = "no" \/ Has("source_unflushed")
    /\ InFolder(run.at[c]) # InFolder(q) /\ ~world.near
    /\ disk' = [disk EXCEPT !.file[q] = IF Has("copy_in_place") THEN Video(c, FALSE) ELSE Video(None, FALSE)]
    /\ run' = [run EXCEPT !.job[c] = "copying"]
    /\ UNCHANGED world

MoveCopied(c) ==
    LET q == run.to[c] IN
    /\ run.job[c] = "copying" /\ There(q) /\ Fits(run.at[c], c)
    /\ disk' = [disk EXCEPT !.file[q] = disk.file[run.at[c]],
                           !.soft[q] = IF Has("copy_unflushed") THEN "data" ELSE "name"]
    /\ run' = [run EXCEPT !.job[c] = IF Has("copy_unflushed") THEN "flushed" ELSE "copied"]
    /\ UNCHANGED world

MoveFlushes(c) ==
    /\ run.job[c] = "copied" /\ There(run.to[c])
    /\ disk' = [disk EXCEPT !.soft[run.to[c]] = "no"]
    /\ run' = [run EXCEPT !.job[c] = "flushed"]
    /\ UNCHANGED world

MoveDeletesSource(c) ==
    LET p == run.at[c] IN
    /\ run.job[c] = "flushed" /\ There(p)
    /\ disk' = [disk EXCEPT !.file[p] = NoFile, !.soft[p] = "no"]
    /\ run' = [run EXCEPT !.job[c] = "moved"]
    /\ UNCHANGED world

MoveFails(c) ==
    LET q == run.to[c] IN
    /\ run.at[c] = run.list[c].path
    /\ run.job[c] = "go" \/ (run.job[c] \in {"copying", "copied", "flushed"} /\ There(q) /\ Fits(run.at[c], c))
    /\ disk' = IF run.job[c] = "go" THEN disk ELSE [disk EXCEPT !.file[q] = NoFile, !.soft[q] = "no"]
    /\ run' = [run EXCEPT !.job[c] = "none", !.at[c] = None, !.to[c] = None]
    /\ UNCHANGED world

MoveListed(c) ==
    LET e == run.list[c] IN
    /\ Idle /\ run.job[c] = "moved"
    /\ Changed([run EXCEPT !.job[c] = "none", !.at[c] = None, !.to[c] = None,
                           !.away = @ \cup Claimed(run.to[c], c),
                           !.list[c] = Entry(run.to[c], IF Has("move_saved_after") THEN {} ELSE (e.also \cup {e.path}) \ {run.to[c]}, e.star)])
    /\ UNCHANGED << disk, world >>

-----------------------------------------------------------------------------
\* Starting

Located(e, c, offline) ==
    LET hits == { p \in e.also : Fits(p, c) } IN
    IF e # NoEntry /\ Fits(e.path, c) THEN [e EXCEPT !.moving = FALSE]
    ELSE IF \/ e = NoEntry \/ hits = {}
       \/ Unplugged(e.path, offline)
    THEN e
    ELSE LET p == CHOOSE x \in hits : TRUE IN Entry(p, (e.also \cup {e.path}) \ {p}, e.star)

\* `Library::refresh`
Refreshed(list, away, offline) ==
    LET at == [c \in Clips |-> Located(list[c], c, offline)]
        own(c) == at[c] # NoEntry /\ Fits(at[c].path, c)
        \* `Library::replaced`
        ours(p) == InFolder(p) /\ world.absent = "replaced" /\ Has("new_folder_is_ours")
        looked(p) == \/ There(p) \/ ours(p)
                     \/ InFolder(p) /\ world.absent = "folder" /\ Has("old_place_ignored")
        lost(c) == /\ at[c] # NoEntry /\ ~own(c)
                   /\ \/ c \in away
                      \/ \E x \in Clips \ {c} : own(x) /\ at[x].path = at[c].path
                      \/ /\ IF There(at[c].path)
                            THEN disk.file[at[c].path] = NoFile
                            ELSE ours(at[c].path) \/ Has("absent_folder_drops")
                         /\ \A p \in at[c].also : looked(p) \/ (~InFolder(p) /\ (~at[c].moving \/ Has("other_drive_ignored")))
    IN [list |-> at, away |-> { c \in Clips : lost(c) }]

\* `util::read_pair`. `heldMain`, `heldBak`: another program holds that file now.
ReadLists(heldMain, heldBak) ==
    LET mainOk == disk.main.st = "good" /\ ~heldMain
        bakOk == disk.bak.st = "good" /\ ~heldBak /\ ~Has("no_backup")
        bakHeld == heldBak /\ ~Has("no_backup")
        paired == mainOk /\ bakOk /\ Same(disk.main, disk.bak)
        behind == ~paired /\ disk.ahead /\ disk.newer = "bak"
        old == heldMain /\ disk.newer = "main" /\ ~Has("held_main_is_old")
        use(f) == [st |-> "read", from |-> f, paired |-> paired]
        none == [st |-> "none", from |-> Unusable, paired |-> FALSE]
        held == IF Has("locked_is_empty") THEN none ELSE [none EXCEPT !.st = "held"]
    IN IF mainOk
       THEN IF behind /\ bakOk THEN use(disk.bak)
            ELSE IF behind /\ bakHeld THEN held
            ELSE use(disk.main)
       ELSE IF bakOk /\ ~old THEN use(disk.bak)
       ELSE IF heldMain \/ bakHeld THEN held
       ELSE none

\* `Library::read`. `made`: the clips made since the start, when the list was held then.
Loaded(read, offline, made) ==
    LET from == read.from
        new == { c \in Clips : made[c] # NoEntry }
        had == [c \in Clips |-> IF c \in new THEN made[c] ELSE from.list[c]]
        seen == Refreshed(had, (from.away \ new) \cup UNION { ClaimedIn(had, made[c].path, c) : c \in new }, offline)
        list == [c \in Clips |-> IF c \in seen.away /\ Has("forgets_missing") THEN NoEntry ELSE seen.list[c]]
        away == IF Has("forgets_missing") THEN {} ELSE seen.away
        since == IF read.st = "none" THEN {}
                 ELSE IF disk.marked THEN (IF Has("only_the_mark") THEN disk.mark ELSE disk.mark \cap from.made)
                 ELSE from.made
    IN IF read.st = "held"
       THEN [Off EXCEPT !.up = TRUE, !.unread = TRUE, !.dirty = TRUE, !.look = "search", !.born = world.made]
       ELSE [Off EXCEPT !.up = TRUE, !.list = list, !.away = away,
               !.dirty = \/ list # from.list \/ away # from.away
                         \/ (~read.paired /\ ~Has("no_backup") /\ ~Has("stale_backup_kept")),
               !.look = IF Has("never_looks") \/ (Has("looks_if_unusable") /\ read.st = "read") THEN "no" ELSE "search",
               !.since = since,
               !.owed = ~disk.marked \/ since # disk.mark,
               !.born = world.made]

GlintStarts ==
    /\ ~run.up
    /\ \E heldMain, heldBak, offline \in BOOLEAN : run' = Loaded(ReadLists(heldMain, heldBak), offline, NoList)
    /\ world' = [world EXCEPT !.back = IF world.absent = "no" THEN {} ELSE @]
    /\ UNCHANGED disk

\* `Core::read_held`, `Library::take_over`
ListReadLater ==
    /\ Idle /\ run.unread
    /\ \E offline \in BOOLEAN :
       run' = [Loaded(ReadLists(FALSE, FALSE), offline, run.list) EXCEPT
                    !.dirty = TRUE, !.job = run.job, !.pend = run.pend,
                    !.born = IF Has("late_search") THEN @ ELSE run.born]
    /\ world' = [world EXCEPT !.back = IF world.absent = "no" THEN {} ELSE @]
    /\ UNCHANGED disk

GlintSearchesFolder ==
    /\ Idle /\ ~run.unread /\ run.look = "search" /\ (\A c \in Clips : run.job[c] = "none")
    /\ world.absent # "folder" \/ Has("searches_without_folder")
    /\ LET seen == IF Has("search_without_refresh") THEN [list |-> run.list, away |-> run.away]
                   ELSE Refreshed(run.list, run.away, FALSE)
           shown == { x \in Clips : seen.list[x] # NoEntry /\ x \notin seen.away }
           found(c) == { p \in Folder : /\ There(p) /\ disk.file[p] = Video(c, TRUE)
                                        /\ \A x \in shown : seen.list[x].path # p }
           adopts == { c \in run.born \ run.since : seen.list[c] = NoEntry /\ found(c) # {} }
           \* `Library::note_searched`: some clip is in this folder.
           known == adopts # {} \/ \E x \in shown : InFolder(seen.list[x].path) /\ Fits(seen.list[x].path, x)
           r == [run EXCEPT !.look = IF known \/ Has("any_folder_noted") THEN "note" ELSE "no",
                   !.away = seen.away,
                   !.list = [c \in Clips |-> IF c \in adopts THEN Entry(CHOOSE p \in found(c) : TRUE, {}, 0) ELSE seen.list[c]]]
       IN IF r.list = run.list /\ r.away = run.away THEN run' = r ELSE Changed(r)
    /\ world' = [world EXCEPT !.back = IF world.absent = "no" THEN {} ELSE @]
    /\ UNCHANGED disk

SearchNoted ==
    /\ Idle /\ run.look = "note"
    /\ ~run.dirty \/ Has("mark_before_saved")
    /\ disk' = [disk EXCEPT !.marked = TRUE, !.mark = run.born]
    /\ run' = [run EXCEPT !.look = "no", !.owed = FALSE]
    /\ UNCHANGED world

-----------------------------------------------------------------------------
\* What goes wrong around Glint

GlintQuits ==
    /\ Idle /\ (~run.dirty \/ run.unread)
    /\ \A c \in Clips : run.job[c] = "none" /\ run.pend[c] = None
    /\ run' = Off
    /\ UNCHANGED << disk, world >>

GlintEnds ==
    /\ run.up /\ world.stops < MaxStops
    /\ run' = Off
    /\ world' = [world EXCEPT !.stops = @ + 1]
    /\ UNCHANGED disk

\* The disk keeps its changes in order: when another file has the new name already, the rename is on the disk too.
RECURSIVE Undone(_, _)
Undone(f, u) ==
    IF u = << >> THEN f
    ELSE LET r == u[Len(u)] IN
         Undone(IF f[r.from] = NoFile /\ f[r.to].c = r.c THEN [f EXCEPT ![r.from] = f[r.to], ![r.to] = NoFile] ELSE f,
                SubSeq(u, 1, Len(u) - 1))

PowerCut ==
    /\ world.stops < MaxStops
    /\ \E lost \in SUBSET { p \in Paths : disk.soft[p] # "no" }, m, b \in BOOLEAN, keep \in 0..Len(disk.undo) :
         LET f1 == [p \in Paths |-> IF p \notin lost THEN disk.file[p]
                                   ELSE IF disk.soft[p] = "name" THEN Video(None, FALSE)
                                   ELSE [disk.file[p] EXCEPT !.good = FALSE]]
             f2 == Undone(f1, SubSeq(disk.undo, keep + 1, Len(disk.undo)))
         IN /\ disk' = [disk EXCEPT !.file = f2, !.soft = [p \in Paths |-> "no"], !.undo = << >>,
                          !.main = IF m /\ @.soft THEN Unusable ELSE [@ EXCEPT !.soft = FALSE],
                          !.bak = IF b /\ @.soft THEN Unusable ELSE [@ EXCEPT !.soft = FALSE]]
            /\ world' = [world EXCEPT !.stops = @ + 1,
                           !.ruined = @ \cup { c \in world.made \ world.safe : \A p \in Paths : f2[p] # Video(c, TRUE) }]
    /\ run' = Off

TimePasses ==
    /\ (\E p \in Paths : disk.soft[p] # "no") \/ disk.undo # << >> \/ disk.main.soft \/ disk.bak.soft
       \/ \E c \in world.made \ world.safe : \E p \in Paths : disk.file[p] = Video(c, TRUE)
    /\ disk' = [disk EXCEPT !.soft = [p \in Paths |-> "no"], !.undo = << >>, !.main.soft = FALSE, !.bak.soft = FALSE]
    /\ world' = [world EXCEPT !.safe = @ \cup { c \in Clips : \E p \in Paths : disk.file[p] = Video(c, TRUE) }]
    /\ UNCHANGED run

ListDamaged ==
    /\ run.save = "idle" /\ ~run.dirty
    /\ disk.main.st = "good" /\ disk.bak.st = "good" /\ ~disk.bak.soft
    /\ run.up \/ disk.newer = "bak" \/ Same(disk.main, disk.bak)
    /\ world.stops < MaxStops
    /\ disk' = [disk EXCEPT !.main = Unusable]
    /\ world' = [world EXCEPT !.stops = @ + 1]
    /\ UNCHANGED run

FileTaken(c) ==
    /\ c \in world.safe /\ world.saved[c] >= 0 /\ world.taken[c] = None
    /\ run.job[c] = "none" /\ run.pend[c] = None
    /\ world.stops < MaxStops
    /\ \E p \in Paths :
         /\ There(p) /\ disk.file[p] = Video(c, TRUE)
         /\ disk' = [disk EXCEPT !.file[p] = NoFile, !.soft[p] = "no"]
         /\ world' = [world EXCEPT !.taken[c] = p, !.gone = @ \cup {c}]
    /\ UNCHANGED run

FileReturns(c) ==
    LET p == world.taken[c] IN
    /\ p # None /\ Free(p)
    /\ disk' = [disk EXCEPT !.file[p] = Video(c, TRUE)]
    /\ world' = [world EXCEPT !.taken[c] = None, !.back = @ \cup {c}]
    /\ UNCHANGED run

FolderGoes ==
    /\ world.absent = "no" /\ world.stops < MaxStops
    /\ \A c \in Clips : run.job[c] = "none" /\ run.pend[c] = None
    /\ \E which \in {"folder"} \cup (IF world.near \/ Outside = {} THEN {} ELSE {"outside"}) :
         world' = [world EXCEPT !.absent = which]
    /\ UNCHANGED << disk, run >>

\* Glint makes the clips folder when it needs one, or another drive gets the letter.
FolderReplaced ==
    /\ world.absent = "folder"
    /\ world' = [world EXCEPT !.absent = "replaced"]
    /\ UNCHANGED << disk, run >>

\* The search waits for the clips folder. What else returns is seen at the next start or rescan.
FolderReturns ==
    /\ world.absent # "no"
    /\ world' = [world EXCEPT !.absent = "no", !.back = IF world.absent = "folder" THEN @ ELSE Clips]
    /\ UNCHANGED << disk, run >>

Next ==
    \/ \E c \in Clips :
         \/ ClipWritten(c) \/ ClipListed(c) \/ ClipStarred(c) \/ ClipBinned(c) \/ ClipUnlisted(c)
         \/ MoveNotesPlace(c) \/ MoveReturns(c) \/ MoveNotesOther(c) \/ MoveStaysParked(c) \/ MoveParks(c) \/ MoveRenames(c)
         \/ MoveFlushesSource(c) \/ MoveCopies(c) \/ MoveCopied(c) \/ MoveFlushes(c) \/ MoveDeletesSource(c)
         \/ MoveFails(c) \/ MoveListed(c)
         \/ FileTaken(c) \/ FileReturns(c)
    \/ SaveDue \/ SaveNotesOldSearch \/ SaveSwaps \/ SaveHasNoRoom
    \/ SaveSwapRefused \/ SaveEmpties \/ SaveWritesInPlace
    \/ BackupHolds \/ BackupSwaps \/ BackupHasNoRoom \/ BackupSwapRefused \/ BackupWritesInPlace
    \/ GlintStarts \/ ListReadLater \/ GlintSearchesFolder \/ SearchNoted
    \/ GlintQuits \/ GlintEnds \/ PowerCut \/ TimePasses \/ ListDamaged
    \/ FolderGoes \/ FolderReplaced \/ FolderReturns

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------

Settled(c) ==
    /\ run.up /\ run.look # "search" /\ world.absent = "no"
    /\ c \in world.made \ (world.binned \cup world.ruined)
    /\ world.taken[c] = None /\ c \notin world.back
    /\ run.pend[c] = None /\ run.job[c] = "none"

EveryClipListed ==
    \A c \in Clips : Settled(c) =>
        \E x \in Clips : Listed(x) /\ disk.file[run.list[x].path] = Video(c, TRUE)

NamesAndStarsKept ==
    \A c \in Clips : Settled(c) /\ world.saved[c] >= 0 =>
        Listed(c) /\ run.list[c].star >= world.saved[c]

SetAsideOnlyIfGone ==
    \A c \in Clips : run.up /\ c \in run.away => c \in world.binned \cup world.gone

VideosSafe ==
    \A c \in world.safe \ world.binned : world.taken[c] = None =>
        \E p \in Paths : disk.file[p] = Video(c, TRUE)

ListReadable ==
    disk.main.st = "good" \/ disk.bak.st = "good"

=============================================================================
