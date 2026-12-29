---------------------------- MODULE ReplayBuffer ----------------------------
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
    MaxGops,
    Lens,
    SegLimit,
    MaxSegs,
    Bug

Segs == 1..MaxSegs
Offs == 0..(2 * SegLimit)  \* room past the limit, so a wrong offset shows as a rule break, not a TLC error
NoSeg == 0

VARIABLES
    ring,
    ramStart,
    bytes,
    diskBytes,
    nextGop,
    curSeg,
    used,
    nextSeg,
    fileData,
    deleted,
    lock,
    alive,
    cleared,
    th,
    inline,
    plan,
    wres,
    pi,
    clip,
    held,
    readBad

vars == << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
           fileData, deleted, lock, alive, cleared, th, inline, plan, wres, pi,
           clip, held, readBad >>

Threads == {"cap", "wr"}
Waits(t) == IF t = "cap" THEN "feed" ELSE "idle"
Set(t, st) == th' = [th EXCEPT ![t] = st]

Entry(g, l, st, s, o) == [g |-> g, len |-> l, st |-> st, seg |-> s, off |-> o]
RamE(g, l) == Entry(g, l, "ram", NoSeg, 0)

RECURSIVE SumLen(_, _)
SumLen(q, st) ==
    IF q = << >> THEN 0
    ELSE (IF Head(q).st = st THEN Head(q).len ELSE 0) + SumLen(Tail(q), st)

Range(q) == { q[i] : i \in 1..Len(q) }
Covers(e) == { e.off + k : k \in 0..(e.len - 1) }

Kept == IF Bug = "clip_no_hold" THEN << >>
        ELSE IF Bug = "drops_before_read" /\ held # << >> THEN Tail(held)
        ELSE held
Held == { e.seg : e \in { x \in Range(Kept) : x.st = "disk" } }
Refs == {curSeg}
        \cup { e.seg : e \in { x \in Range(ring) : x.st = "disk" } }
        \cup { s.seg : s \in Range(plan) }
        \cup Held

Swap(i, s, o) ==
    LET e == ring[i] IN
    /\ ring' = [ring EXCEPT ![i] = Entry(e.g, e.len, "disk", s, o)]
    /\ bytes' = bytes - e.len
    /\ diskBytes' = diskBytes + e.len
    /\ ramStart' = IF i = ramStart + 1 THEN ramStart + 1 ELSE ramStart

Evict(r, b, k) ==
    LET gone == SubSeq(r, 1, k) IN
    /\ ring' = SubSeq(r, k + 1, Len(r))
    /\ bytes' = IF Bug = "evict_wrong_counter"
                THEN b - SumLen(gone, "ram") - SumLen(gone, "disk")
                ELSE b - SumLen(gone, "ram")
    /\ diskBytes' = IF Bug = "evict_wrong_counter" THEN diskBytes
                    ELSE diskBytes - SumLen(gone, "disk")
    /\ ramStart' = IF Bug = "evict_keeps_ramstart" THEN ramStart
                   ELSE IF ramStart > k THEN ramStart - k ELSE 0

Init ==
    /\ ring = << >>
    /\ ramStart = 0
    /\ bytes = 0
    /\ diskBytes = 0
    /\ nextGop = 1
    /\ curSeg = NoSeg
    /\ used = 0
    /\ nextSeg = 1
    /\ fileData = [x \in Segs \X Offs |-> 0]
    /\ deleted = {}
    /\ lock = "none"
    /\ alive = TRUE
    /\ cleared = FALSE
    /\ inline \in BOOLEAN
    /\ th = [t \in Threads |-> IF t = "cap" THEN "feed" ELSE IF inline THEN "stopped" ELSE "idle"]
    /\ plan = << >>
    /\ wres = TRUE
    /\ pi = 0
    /\ clip = "idle"
    /\ held = << >>
    /\ readBad = FALSE

-----------------------------------------------------------------------------

CaptureStops ==
    /\ th["cap"] = "feed" /\ lock = "none" /\ ~alive
    /\ Set("cap", "stopped")
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, lock, alive, cleared, inline, plan, wres, pi,
                    clip, held, readBad >>

CaptureFeeds ==
    /\ th["cap"] = "feed" /\ lock = "none" /\ alive
    /\ \E add \in BOOLEAN, l \in Lens :
         /\ add => nextGop <= MaxGops
         /\ (~add) => l = CHOOSE x \in Lens : TRUE
         /\ LET r1 == IF add THEN Append(ring, RamE(nextGop, l)) ELSE ring
                b1 == bytes + (IF add THEN l ELSE 0)
            IN \E k \in 0..Len(r1) : Evict(r1, b1, k)
         /\ pi' = IF inline THEN ramStart' + 1 ELSE pi
         /\ nextGop' = IF add THEN nextGop + 1 ELSE nextGop
    /\ IF inline
         THEN /\ lock' = "cap"
              /\ Set("cap", "plan")
              /\ plan' = << >>
         ELSE UNCHANGED << lock, th, plan >>
    /\ UNCHANGED << curSeg, used, nextSeg, fileData, deleted, alive, cleared, inline, wres,
                    clip, held, readBad >>

CaptureFinishes ==
    /\ th["cap"] = "feed" /\ lock = "none" /\ ~alive
    /\ \/ /\ nextGop <= MaxGops
          /\ ~cleared \/ Bug = "clear_keeps_open"
          /\ \E l \in Lens :
               /\ ring' = Append(ring, RamE(nextGop, l))
               /\ bytes' = IF cleared THEN bytes ELSE bytes + l
          /\ nextGop' = nextGop + 1
          /\ UNCHANGED << ramStart, diskBytes >>
       \/ /\ \E k \in 1..Len(ring) : Evict(ring, bytes, k)
          /\ UNCHANGED nextGop
    /\ Set("cap", "stopped")
    /\ UNCHANGED << curSeg, used, nextSeg, fileData, deleted, lock, alive, cleared, inline,
                    plan, wres, pi, clip, held, readBad >>

WriterPlans ==
    /\ th["wr"] = "idle" /\ lock = "none" /\ alive
    /\ lock' = "wr"
    /\ Set("wr", "plan")
    /\ plan' = << >>
    /\ pi' = ramStart + 1
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, alive, cleared, inline, wres,
                    clip, held, readBad >>

WriterStops ==
    /\ th["wr"] = "idle" /\ lock = "none" /\ ~alive
    /\ Set("wr", "stopped")
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, lock, alive, cleared, inline, plan, wres, pi,
                    clip, held, readBad >>

PlanEnds(t) ==
    /\ th[t] = "plan"
    /\ lock' = "none"
    /\ Set(t, IF plan = << >> THEN Waits(t) ELSE "write")
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, alive, cleared, inline, plan, wres, pi,
                    clip, held, readBad >>

PlanSkipsDisk(t) ==
    /\ th[t] = "plan" /\ pi <= Len(ring) /\ ring[pi].st = "disk"
    /\ ramStart' = IF pi = ramStart + 1 THEN ramStart + 1 ELSE ramStart
    /\ pi' = pi + 1
    /\ UNCHANGED << ring, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, lock, alive, cleared, th, inline, plan, wres,
                    clip, held, readBad >>

Full(e) == curSeg = NoSeg \/ (used > 0 /\ used + e.len > SegLimit)

PlanReserveFails(t) ==
    /\ th[t] = "plan" /\ pi <= Len(ring) /\ ring[pi].st = "ram" /\ Full(ring[pi])
    /\ curSeg' = NoSeg
    /\ lock' = "none"
    /\ Set(t, IF plan = << >> THEN Waits(t) ELSE "write")
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, used, nextSeg,
                    fileData, deleted, alive, cleared, inline, plan, wres, pi,
                    clip, held, readBad >>

PlanReserves(t) ==
    /\ th[t] = "plan" /\ pi <= Len(ring) /\ ring[pi].st = "ram"
    /\ LET e == ring[pi]
           full == Full(e)
           s == IF full THEN nextSeg ELSE curSeg
           o == IF full THEN 0 ELSE used
       IN /\ full => nextSeg <= MaxSegs
          /\ curSeg' = s
          /\ nextSeg' = IF full THEN nextSeg + 1 ELSE nextSeg
          /\ used' = IF Bug = "reserve_no_advance" THEN o ELSE o + e.len
          /\ deleted' = IF Bug = "delete_on_rollover" /\ full /\ curSeg # NoSeg
                        THEN deleted \cup {curSeg} ELSE deleted
          /\ plan' = Append(plan, [gop |-> e, seg |-> s, off |-> o,
                                    at |-> IF Bug = "report_by_index" THEN pi ELSE 0])
          /\ IF Bug = "publish_before_write"
               THEN Swap(pi, s, o)
               ELSE UNCHANGED << ring, bytes, diskBytes, ramStart >>
    /\ pi' = pi + 1
    /\ UNCHANGED << nextGop, fileData, lock, alive, cleared, th, inline, wres,
                    clip, held, readBad >>

CaptureWrites(t) ==
    /\ th[t] = "write" /\ plan # << >>
    /\ LET s == Head(plan) IN
       \E ok \in BOOLEAN :
         /\ wres' = ok
         /\ fileData' = IF ok
                        THEN [x \in Segs \X Offs |->
                                IF x[1] = s.seg /\ x[2] \in Covers([s.gop EXCEPT !.off = s.off])
                                THEN s.gop.g ELSE fileData[x]]
                        ELSE fileData
    /\ Set(t, "done")
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    deleted, lock, alive, cleared, inline, plan, pi,
                    clip, held, readBad >>

CaptureReports(t) ==
    /\ th[t] = "done" /\ lock = "none"
    /\ LET s == Head(plan)
           at == IF Bug = "report_by_index"
                 THEN (IF s.at <= Len(ring) THEN {s.at} ELSE {})
                 ELSE { i \in 1..Len(ring) : ring[i] = s.gop }
       IN IF ~wres
          THEN
               /\ curSeg' = NoSeg
               /\ plan' = << >>
               /\ Set(t, Waits(t))
               /\ UNCHANGED << ring, ramStart, bytes, diskBytes >>
          ELSE /\ IF at = {}
                    THEN UNCHANGED << ring, ramStart, bytes, diskBytes >>
                    ELSE Swap(CHOOSE i \in at : TRUE, s.seg, s.off)
               /\ plan' = Tail(plan)
               /\ Set(t, IF Tail(plan) = << >> THEN Waits(t) ELSE "write")
               /\ UNCHANGED curSeg
    /\ UNCHANGED << nextGop, used, nextSeg, fileData, deleted, lock, alive, cleared,
                    inline, wres, pi, clip, held, readBad >>

-----------------------------------------------------------------------------

HaltClearsAlive ==
    /\ alive
    /\ alive' = FALSE
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, lock, cleared, th, inline, plan, wres, pi,
                    clip, held, readBad >>

HaltEmptiesRing ==
    /\ ~alive /\ ~cleared /\ lock = "none"
    /\ ring' = << >> /\ ramStart' = 0 /\ bytes' = 0 /\ diskBytes' = 0
    /\ curSeg' = NoSeg
    /\ cleared' = TRUE
    /\ UNCHANGED << nextGop, used, nextSeg, fileData, deleted, lock, alive,
                    th, inline, plan, wres, pi, clip, held, readBad >>

-----------------------------------------------------------------------------

ClipSnapshots ==
    /\ clip = "idle" /\ lock = "none" /\ Len(ring) > 0
    /\ \E st \in 1..Len(ring) : held' = SubSeq(ring, st, Len(ring))
    /\ clip' = "read"
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, lock, alive, cleared, th, inline, plan, wres, pi, readBad >>

ClipReads ==
    /\ clip = "read"
    /\ LET e == Head(held)
           bad == e.st = "disk"
                  /\ (e.seg \in deleted \/ \E o \in Covers(e) : fileData[<< e.seg, o >>] # e.g)
       IN readBad' = (readBad \/ bad)
    /\ held' = Tail(held)
    /\ clip' = IF Tail(held) = << >> THEN "idle" ELSE "read"
    /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                    fileData, deleted, lock, alive, cleared, th, inline, plan, wres, pi >>

-----------------------------------------------------------------------------

FileDeleted ==
    \E s \in 1..(nextSeg - 1) :
       /\ s \notin deleted /\ s \notin Refs
       /\ deleted' = deleted \cup {s}
       /\ UNCHANGED << ring, ramStart, bytes, diskBytes, nextGop, curSeg, used, nextSeg,
                       fileData, lock, alive, cleared, th, inline, plan, wres, pi,
                       clip, held, readBad >>

AllStopped ==
    /\ th["cap"] = "stopped" /\ th["wr"] = "stopped" /\ clip = "idle"
    /\ UNCHANGED vars

Next ==
    \/ CaptureStops \/ CaptureFeeds \/ CaptureFinishes
    \/ WriterPlans \/ WriterStops
    \/ \E t \in Threads :
         \/ PlanEnds(t) \/ PlanSkipsDisk(t) \/ PlanReserveFails(t) \/ PlanReserves(t)
         \/ CaptureWrites(t) \/ CaptureReports(t)
    \/ HaltClearsAlive \/ HaltEmptiesRing
    \/ ClipSnapshots \/ ClipReads
    \/ FileDeleted
    \/ AllStopped

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------

ClipGetsItsOwnPicture == ~readBad

DiskGopsHoldTheirBytes ==
    \A e \in Range(ring) \cup Range(held) :
       e.st = "disk" =>
          /\ e.seg \notin deleted
          /\ \A o \in Covers(e) : fileData[<< e.seg, o >>] = e.g

CountersMatch ==
    /\ bytes = SumLen(ring, "ram")
    /\ diskBytes = SumLen(ring, "disk")

DiskPrefix ==
    /\ ramStart <= Len(ring)
    /\ \A i \in 1..ramStart : ring[i].st = "disk"

=============================================================================
