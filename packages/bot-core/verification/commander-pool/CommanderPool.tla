---------------------------- MODULE CommanderPool ----------------------------
(***************************************************************************)
(* The commander pool in plugins/commander.js, as the attack plugins and   *)
(* Auto Station use it. Every attack plugin borrows a commander (Lord)     *)
(* with waitForCommanderAvailable, queues one attack with waitToAttack     *)
(* (plugins/attack/attack.js), and gives the commander back with           *)
(* freeCommander, either right away (no target, error) or when its march   *)
(* returns. Auto Station (plugins/autoStation.js) claims a commander for   *)
(* a castle under attack with claimFirst, ahead of every attack, and may   *)
(* take one an attack holds but has not sent.                              *)
(*                                                                         *)
(* One step of this spec is one synchronous run of JavaScript: nothing     *)
(* else can run in the middle of it. A step ends where the code awaits.    *)
(* Steps marked "macrotask" start from a timer or a websocket message,     *)
(* so they run only when no microtask is pending.                          *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Lords,        \* commanders loaded from "gli" (commander.js:20-25)
    Plugins,      \* attack loops running at once, one per enabled plugin
    LoopPlugins,  \* loops shaped like attackKhan: free, then `continue` to
                  \* the top of `while (!quit)` in the same synchronous run
                  \* (attackKhan, attackNomads, attackSamurai,
                  \* attackBerimondInvasion). The rest are shaped like
                  \* sendHit: free, `return`, and re-enter at least one
                  \* microtask later (sharedBarronAttackLogic,
                  \* sharedFortressAttackLogic, attackStormForts).
    Stations,     \* castles under attack that Auto Station moves out, each
                  \* a Threat in autoStation.js
    NoLord,       \* a loop or a castle holds no commander
    Mutation      \* "none" models the code as it is. The other values model
                  \* a deliberately broken variant, to show a rule can fail.

ASSUME LoopPlugins \subseteq Plugins
ASSUME NoLord \notin Lords
ASSUME Mutation \in {"none", "wakeSkipsUse", "freeSkipsWake",
                     "returnSkipsFree", "okFreesLord",
                     "claimKeepsHandle", "marchEndsSuspension",
                     "handOverBeforeLeaving", "stationSkipsHold"}

VARIABLES
    pool,          \* everything commander.js, commanderSends.js, the loops
                   \* and the threats hold
    away,          \* commanders the game server has out on a march
    stationOut,    \* those of them out with a station. The bot's movement
                   \* list drops a station whose "cds" reply named no stay
                   \* (UM.TWD) at its arrival, so no march shows they are
                   \* away (protocols.js Movement.endsAt).
    outcome,       \* how each loop's current attack ended
    stationBusy,   \* the game refused a station's commander as busy
    queueSleeping  \* attack.js runQueue: the queue waits on the limiter and
                   \* sleep after a successful attack

vars == <<pool, away, stationOut, outcome, stationBusy, queueSleeping>>

(* pool.used      = usedCommanders (commander.js:16)                       *)
(* pool.held      = held: handed out, neither marching nor freed           *)
(* pool.sending   = sending (commanderSends.js): its "cra" is on its way   *)
(* pool.claimed   = claimed: Auto Station holds it for a castle            *)
(* pool.suspended = suspended (commanderSends.js): Auto Station took it    *)
(*                  from a loop that has not found out                     *)
(* pool.stationed = stationedUntil (commander.js:43-47): Auto Station      *)
(*                  stationed it, and its march home has not ended         *)
(* pool.waiters   = "waiting" listeners, in the order they were added      *)
(*                  (claimNextFreed, commander.js:278-295)                 *)
(* pool.reserved  = "reserved" listeners: castles whose claim found no     *)
(*                  commander. They are served before every waiter         *)
(*                  (WAKE_TIERS, commander.js:31)                          *)
(* pool.lord[p]   = the commander loop p holds, or was woken with          *)
(* pool.pc[p]     = where loop p is:                                       *)
(*   "parked"   not in the pool; it starts again from a macrotask          *)
(*              (startup, the next map scan, or waiting for troops)        *)
(*   "acquire"  a sendHit loop returned true; `while (await sendHit())`    *)
(*              calls waitForCommanderAvailable on a later microtask       *)
(*   "waiting"  registered a listener (commander.js:423)                   *)
(*   "woken"    the listener resolved with a commander, but the await      *)
(*              continuation (commander.js:427) has not run                *)
(*   "queued"   holds a commander; its attack callback is in waitToAttack  *)
(*   "sent"     its callback sent "cra" and awaits the reply               *)
(*   "settled"  waitToAttack settled; the code after it has not run        *)
(* A "castle" s here is one army of troops: a castle whose troops make N   *)
(* sets of at most 10 types sends N armies, each with its own commander    *)
(* and its own `cds` (autoStation.js `ask`, `sendSets`), so it is N        *)
(* castles in the model. Auto Station asks for an army's commander only    *)
(* once the army before it has left, and waits a gap between armies. The   *)
(* interleavings of steps already cover that order and any gap.            *)
(* Auto Station decides which army a commander goes to: one that comes     *)
(* home goes to the most urgent army, a castle's first before any later    *)
(* one and then whichever leaves first (`give`), and that army takes the   *)
(* commander a less urgent one holds (`ask`, StationHandsOver). A later    *)
(* army that leaves a commander to other castles' first armies (`mayAsk`,  *)
(* `mayTakeHeld`) is a castle that takes no step.                          *)
(* pool.slord[s]  = the commander castle s claimed (a Threat's commander)  *)
(* pool.spc[s]    = where castle s is:                                     *)
(*   "idle"      no claim: no attack is near, or it is over                *)
(*   "reserved"  its claim found no commander and waits for one to come    *)
(*               home (an entry of `waiting`)                              *)
(*   "claimed"   holds a commander for an army that does not leave yet     *)
(*   "leaving"   holds a commander for the army that leaves now; its       *)
(*               "cds" has not gone                                        *)
(*   "sent"      sent "cds" and awaits the reply                           *)

PC == {"parked", "acquire", "waiting", "woken", "queued", "sent", "settled"}
SPC == {"idle", "reserved", "claimed", "leaving", "sent"}
Outcomes == {"none", "ok", "noTarget", "noTroops", "retry", "lordIsUsed", "lordTaken"}

Pending == {p \in Plugins : pool.pc[p] \in {"acquire", "woken", "settled"}}
NoPendingJobs == Pending = {}
NoneWoken == \A p \in Plugins : pool.pc[p] # "woken"

TypeOK ==
    /\ pool.used \subseteq Lords
    /\ pool.held \subseteq Lords
    /\ pool.sending \subseteq Lords
    /\ pool.claimed \subseteq Lords
    /\ pool.suspended \subseteq Lords
    /\ pool.stationed \subseteq Lords
    /\ pool.pc \in [Plugins -> PC]
    /\ pool.lord \in [Plugins -> Lords \cup {NoLord}]
    /\ pool.spc \in [Stations -> SPC]
    /\ pool.slord \in [Stations -> Lords \cup {NoLord}]
    /\ \A i \in 1..Len(pool.waiters) : pool.waiters[i] \in Plugins
    /\ \A i \in 1..Len(pool.reserved) : pool.reserved[i] \in Stations
    /\ away \subseteq Lords
    /\ stationOut \subseteq away
    /\ outcome \in [Plugins -> Outcomes]
    /\ stationBusy \in BOOLEAN
    /\ queueSleeping \in BOOLEAN

-----------------------------------------------------------------------------
(* Pool operations on a pool record s, so a step can chain them.           *)

Without(seq, x) == SelectSeq(seq, LAMBDA y : y # x)

(* release(l), commander.js:69-87. It clears l's marks and does nothing    *)
(* more unless l is in use. Otherwise it removes l and offers it to the    *)
(* first "reserved" listener, then to the first "waiting" one. With no     *)
(* whitelist set, the first listener takes it, marks it used and held      *)
(* again in the same run (commander.js:290), and stops propagation. A      *)
(* castle that takes it claims it (commander.js:364). "wakeSkipsUse" is    *)
(* the code before that mark, where only Resume marked it.                 *)
Release(s, l) ==
    LET c == [s EXCEPT !.held      = @ \ {l},
                       !.sending   = @ \ {l},
                       !.claimed   = @ \ {l},
                       !.stationed = @ \ {l}] IN
    IF l \notin s.used THEN c
    ELSE IF Mutation = "freeSkipsWake" \/ (c.reserved = <<>> /\ c.waiters = <<>>)
         THEN [c EXCEPT !.used = @ \ {l}]
    ELSE IF c.reserved # <<>>
         THEN LET st == Head(c.reserved) IN
              [c EXCEPT !.held     = @ \cup {l},
                        !.claimed  = @ \cup {l},
                        !.reserved = Tail(@),
                        !.spc      = [@ EXCEPT ![st] = "claimed"],
                        !.slord    = [@ EXCEPT ![st] = l]]
    ELSE LET q == Head(c.waiters) IN
         [c EXCEPT !.used    = IF Mutation = "wakeSkipsUse" THEN @ \ {l} ELSE @,
                   !.held    = IF Mutation = "wakeSkipsUse" THEN @ ELSE @ \cup {l},
                   !.waiters = Tail(@),
                   !.pc      = [@ EXCEPT ![q] = "woken"],
                   !.lord    = [@ EXCEPT ![q] = l]]

(* freeCommander(l), commander.js:50-53: a loop gives up its commander. A  *)
(* loop Auto Station took it from gives up nothing: the call only ends     *)
(* the suspension.                                                         *)
PluginFree(s, l) ==
    IF l \in s.suspended THEN [s EXCEPT !.suspended = @ \ {l}]
    ELSE Release(s, l)

(* commanderHome(l), commander.js:59-67: l is home with no army. The loop  *)
(* Auto Station took it from holds it again if it never found out.         *)
Home(s, l) ==
    IF l \in s.suspended
    THEN [s EXCEPT !.suspended = @ \ {l},
                   !.claimed   = @ \ {l},
                   !.stationed = @ \ {l},
                   !.used      = @ \cup {l},
                   !.held      = @ \cup {l}]
    ELSE Release(s, l)

(* releaseClaim(l), commander.js:377-380: Auto Station lets go of a        *)
(* commander it did not send. A loop it took it from holds it again.       *)
ReleaseClaim(s, l) ==
    IF l \notin s.claimed THEN s
    ELSE LET c == [s EXCEPT !.claimed = @ \ {l}] IN
         IF l \in s.suspended THEN [c EXCEPT !.suspended = @ \ {l}]
         ELSE Release(c, l)

(* The "outgoing" handler, commander.js:177-191: l left on a march.        *)
(* "marchEndsSuspension" is a design that forgets, once the army left,     *)
(* that the loop's handle is not the owner's.                              *)
Outgoing(s, l) ==
    [s EXCEPT !.used      = @ \cup {l},
              !.held      = @ \ {l},
              !.sending   = @ \ {l},
              !.claimed   = @ \ {l},
              !.suspended = IF Mutation = "marchEndsSuspension" THEN @ \ {l} ELSE @]

(* commanderRefused(l), commander.js:168-175: the game refused l as busy.  *)
(* It stays used and no listener is woken.                                 *)
Refused(s, l) ==
    [s EXCEPT !.used    = @ \cup {l},
              !.held    = @ \ {l},
              !.sending = @ \ {l},
              !.claimed = @ \ {l}]

(* commanderStationed(l), commander.js:102-105: Auto Station stationed l.  *)
(* It stays busy until its march home ends, whatever the movement list     *)
(* shows.                                                                  *)
Stationed(s, l) ==
    [s EXCEPT !.used      = @ \cup {l},
              !.stationed = @ \cup {l}]

(* waitForCommanderAvailable for loop p, commander.js:397-429, up to its   *)
(* first await. The first usable commander is picked and marked in the     *)
(* same run; with none usable, p adds a listener. Which usable commander   *)
(* comes first depends on commanders order and the sort callback, so the   *)
(* spec allows any.                                                        *)
Acquired(s, p, s2) ==
    LET usable == Lords \ s.used IN
    IF usable = {}
    THEN s2 = [s EXCEPT !.waiters = Append(@, p),
                        !.pc      = [@ EXCEPT ![p] = "waiting"],
                        !.lord    = [@ EXCEPT ![p] = NoLord]]
    ELSE \E l \in usable :
         s2 = [s EXCEPT !.used = @ \cup {l},
                        !.held = @ \cup {l},
                        !.pc   = [@ EXCEPT ![p] = "queued"],
                        !.lord = [@ EXCEPT ![p] = l]]

(* Castle st claims commander l (claimFirst, commander.js:361-374), for an *)
(* army that is at `at`: "claimed" ahead of its time, "leaving" now.       *)
Claimed(s, st, l, at) ==
    [s EXCEPT !.used    = @ \cup {l},
              !.held    = @ \cup {l},
              !.claimed = @ \cup {l},
              !.spc     = [@ EXCEPT ![st] = at],
              !.slord   = [@ EXCEPT ![st] = l]]

-----------------------------------------------------------------------------
(* Steps of the attack loops                                               *)

(* Macrotask: a parked loop starts and calls waitForCommanderAvailable.    *)
Start(p) ==
    /\ NoPendingJobs
    /\ pool.pc[p] = "parked"
    /\ Acquired(pool, p, pool')
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Microtask: a sendHit loop re-enters after `return true`.               *)
Reacquire(p) ==
    /\ NoneWoken
    /\ pool.pc[p] = "acquire"
    /\ Acquired(pool, p, pool')
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Microtask: the woken listener's await continues and calls handOut       *)
(* again (commander.js:427), a no-op unless the hand-off skipped it. This  *)
(* spec runs it before any other queued job; see "Scope" in the skill.     *)
Resume(p) ==
    /\ pool.pc[p] = "woken"
    /\ pool' = [pool EXCEPT
                  !.used = @ \cup {pool.lord[p]},
                  !.held = @ \cup {pool.lord[p]},
                  !.pc   = [@ EXCEPT ![p] = "queued"]]
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* The waitToAttack loop (attack.js runQueue, 444-493) runs p's callback.  *)
(* It runs one callback at a time. After a success it sleeps first; after  *)
(* an error or no target it runs the next one at once, inside the same     *)
(* macrotask. The callback finds no target, runs out of troops, or calls   *)
(* sendAttack. sendAttack asks commitSend in the run that sends            *)
(* (attack.js:769): a loop whose commander Auto Station took sends nothing *)
(* and gets the local error LORD_TAKEN. Otherwise "cra" goes.              *)
Run(p) ==
    /\ NoneWoken
    /\ pool.pc[p] = "queued"
    /\ ~queueSleeping
    /\ \A q \in Plugins : pool.pc[q] # "sent"
    /\ \/ /\ pool' = [pool EXCEPT !.pc = [@ EXCEPT ![p] = "settled"]]
          /\ outcome' = [outcome EXCEPT ![p] = "noTarget"]
       \/ /\ pool' = [pool EXCEPT !.pc = [@ EXCEPT ![p] = "settled"]]
          /\ outcome' = [outcome EXCEPT ![p] = "noTroops"]
       \/ IF pool.lord[p] \in pool.suspended
          THEN /\ pool' = [pool EXCEPT !.pc = [@ EXCEPT ![p] = "settled"]]
               /\ outcome' = [outcome EXCEPT ![p] = "lordTaken"]
          ELSE /\ pool' = [pool EXCEPT !.sending = @ \cup {pool.lord[p]},
                                       !.pc      = [@ EXCEPT ![p] = "sent"]]
               /\ UNCHANGED outcome
    /\ UNCHANGED <<away, stationOut, stationBusy, queueSleeping>>

(* Macrotask: the server answers "cra". A commander already out on a       *)
(* march gets LORD_IS_USED. Otherwise the attack leaves, and the           *)
(* "outgoing" movement event marks the commander used again                *)
(* (protocols.js:1301, commander.js:177-191), or it fails with an error    *)
(* the loops retry on (COOLING_DOWN, MISSING_UNITS, ...). The queue sleeps *)
(* after a rejection too (attack.js runQueue).                             *)
Respond(p) ==
    /\ NoPendingJobs
    /\ pool.pc[p] = "sent"
    /\ LET l == pool.lord[p] IN
       IF l \in away
       THEN /\ outcome' = [outcome EXCEPT ![p] = "lordIsUsed"]
            /\ pool' = [pool EXCEPT !.pc = [@ EXCEPT ![p] = "settled"]]
            /\ UNCHANGED <<away, queueSleeping>>
       ELSE \/ /\ outcome' = [outcome EXCEPT ![p] = "ok"]
               /\ away' = away \cup {l}
               /\ pool' = [Outgoing(pool, l) EXCEPT !.pc = [@ EXCEPT ![p] = "settled"]]
               /\ queueSleeping' = TRUE
            \/ /\ outcome' = [outcome EXCEPT ![p] = "retry"]
               /\ pool' = [pool EXCEPT !.pc = [@ EXCEPT ![p] = "settled"]]
               /\ queueSleeping' = TRUE
               /\ UNCHANGED away
    /\ UNCHANGED <<stationOut, stationBusy>>

(* Microtask: the loop handles the result.                                 *)
(*   ok         keeps the commander until its march returns                *)
(*   noTarget   freeCommander                                              *)
(*   noTroops   freeCommander, then wait for a march to return (parked)    *)
(*   retry      freeCommander                                              *)
(*   lordTaken  freeCommander, which frees nothing: it is Auto Station's   *)
(*   lordIsUsed commanderRefused: kept used, no waiter woken               *)
(* Then a loop plugin re-enters waitForCommanderAvailable in this same run *)
(* (e.g. attackKhan.js:719-730). A sendHit loop returns: false for no      *)
(* target (parked), true otherwise ("acquire", a later microtask)          *)
(* (e.g. sharedFortressAttackLogic.js:143-155).                            *)
React(p) ==
    /\ NoneWoken
    /\ pool.pc[p] = "settled"
    /\ LET l       == pool.lord[p]
           o       == outcome[p]
           freed   == IF o = "ok" /\ Mutation # "okFreesLord" THEN pool
                      ELSE IF o = "lordIsUsed" THEN Refused(pool, l)
                      ELSE PluginFree(pool, l)
           cleared == [freed EXCEPT !.lord = [@ EXCEPT ![p] = NoLord]]
       IN  IF o = "noTroops"
           THEN pool' = [cleared EXCEPT !.pc = [@ EXCEPT ![p] = "parked"]]
           ELSE IF p \in LoopPlugins
           THEN Acquired(cleared, p, pool')
           ELSE IF o = "noTarget"
           THEN pool' = [cleared EXCEPT !.pc = [@ EXCEPT ![p] = "parked"]]
           ELSE pool' = [cleared EXCEPT !.pc = [@ EXCEPT ![p] = "acquire"]]
    /\ outcome' = [outcome EXCEPT ![p] = "none"]
    /\ UNCHANGED <<away, stationOut, stationBusy, queueSleeping>>

(* Microtask: a baron loop that holds a commander hands it to a kingdom    *)
(* with a clearly shorter trip before it queues an attack                  *)
(* (sharedBarronAttackLogic.js sendHit, baronCoordinator.js handOverTo).   *)
(* It frees the commander and sleeps on a timer, so it re-enters at Start. *)
(* The code decides this in the run that hands it the commander; letting   *)
(* it happen at any later point too only adds interleavings.               *)
HandOver(p) ==
    /\ NoneWoken
    /\ p \notin LoopPlugins
    /\ pool.pc[p] = "queued"
    /\ LET freed == PluginFree(pool, pool.lord[p]) IN
       pool' = [freed EXCEPT !.lord = [@ EXCEPT ![p] = NoLord],
                             !.pc   = [@ EXCEPT ![p] = "parked"]]
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Macrotask: a commander's return movement arrives (protocols.js:1341)    *)
(* and commander.js:193-198 calls commanderHome, which ends a station's    *)
(* hold too. For a station this is the end of the march home: the         *)
(* commander is away from the `cds` until then, through the recall.        *)
MarchReturns(l) ==
    /\ NoPendingJobs
    /\ l \in away
    /\ away' = away \ {l}
    /\ stationOut' = stationOut \ {l}
    /\ pool' = IF Mutation = "returnSkipsFree" THEN pool ELSE Home(pool, l)
    /\ UNCHANGED <<outcome, stationBusy, queueSleeping>>

(* Macrotask (timer): the safety net (commander.js:129-147) frees a        *)
(* commander it takes to be home: marked busy, held by no plugin, with no  *)
(* march of the player's in the movement list, and past the time its army  *)
(* should be home by the march the bot saw leave. A station the list has   *)
(* dropped looks like that from 60 s after one more trip. The net leaves   *)
(* a commander alone while the pool holds it as stationed. The hold's own  *)
(* end, 60 s after the army is home at the latest, has no step: the model  *)
(* has no clock, and MarchReturns comes first. A march the list still      *)
(* shows keeps its commander busy, so the net has no step for an attack.   *)
Reclaim(l) ==
    /\ NoPendingJobs
    /\ l \in stationOut
    /\ l \in pool.used
    /\ l \notin pool.held
    /\ l \notin pool.stationed
    /\ pool' = Home(pool, l)
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Macrotask: the queue's limiter and sleep finish (attack.js:486-489).    *)
QueueWakes ==
    /\ NoPendingJobs
    /\ queueSleeping
    /\ queueSleeping' = FALSE
    /\ UNCHANGED <<pool, away, stationOut, outcome, stationBusy>>

-----------------------------------------------------------------------------
(* Steps of Auto Station, one castle under attack each                     *)

(* Macrotask (timer): CLAIM_LEAD_MS before a castle's first army leaves,   *)
(* plan() calls askFor() (autoStation.js `plan`, `askFor`). For a later    *)
(* army, sendSets() calls askFor() once the army before it has left        *)
(* (autoStation.js `sendSets`). ask() takes a free commander, else it      *)
(* waits in the "reserved" tier (autoStation.js `request`). It takes       *)
(* none an attack holds.                                                   *)
ClaimAhead(st) ==
    /\ NoPendingJobs
    /\ pool.spc[st] = "idle"
    /\ LET free == Lords \ pool.used IN
       IF free = {}
       THEN pool' = [pool EXCEPT !.reserved = Append(@, st),
                                 !.spc      = [@ EXCEPT ![st] = "reserved"]]
       ELSE \E l \in free : pool' = Claimed(pool, st, l, "claimed")
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Macrotask (timer): the time of an army comes that holds a commander     *)
(* already (evacuate and sendSets call commanderNow, which finds it).      *)
Leaves(st) ==
    /\ NoPendingJobs
    /\ pool.spc[st] = "claimed"
    /\ pool' = [pool EXCEPT !.spc = [@ EXCEPT ![st] = "leaving"]]
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Macrotask (timer): an army leaves and has no commander yet.             *)
(* commanderNow() (autoStation.js `commanderNow`) asks for the leaving     *)
(* castle: ask() calls one reservation off and claims again for that       *)
(* castle alone (the `leaving` branch of autoStation.js `ask`), a          *)
(* free commander, else one a loop holds and is not sending, which         *)
(* suspends that loop's handle (claimFirst, commander.js:367-372).         *)
(* "claimKeepsHandle" is the code before, where the loop could still free  *)
(* or send it. With no commander to take, the castle is left as            *)
(* ClaimAhead leaves it, until GiveUp.                                     *)
ClaimLeaving(st) ==
    /\ NoPendingJobs
    /\ pool.spc[st] \in {"idle", "reserved"}
    /\ LET s    == [pool EXCEPT !.reserved = Without(@, st)]
           free == Lords \ s.used
           held == (s.held \ s.claimed) \ s.sending
       IN  IF free # {}
           THEN \E l \in free : pool' = Claimed(s, st, l, "leaving")
           ELSE /\ held # {}
                /\ \E l \in held :
                     pool' = [Claimed(s, st, l, "leaving") EXCEPT
                                !.suspended = IF Mutation = "claimKeepsHandle"
                                              THEN @ ELSE @ \cup {l}]
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Same run as a claim (the `for (const threat of lacking())` loop at the  *)
(* end of autoStation.js `ask`): castle su, which                          *)
(* waits for a commander, takes the one a less urgent castle st holds, and *)
(* st waits in its place. One taken from a loop that has not found out     *)
(* goes only to a castle whose army leaves now: su is then the `leaving`   *)
(* castle of that ask(). "handOverBeforeLeaving" is the code before, where *)
(* a castle that left minutes later took it too.                           *)
StationHandsOver(st, su) ==
    /\ NoPendingJobs
    /\ st # su
    /\ pool.spc[st] \in {"claimed", "leaving"}
    /\ pool.spc[su] = "reserved"
    /\ LET l == pool.slord[st] IN
       \E at \in {"claimed", "leaving"} :
          /\ at = "leaving" \/ l \notin pool.suspended \/ Mutation = "handOverBeforeLeaving"
          /\ pool' = [pool EXCEPT !.reserved = Append(Without(@, su), st),
                                  !.spc      = [@ EXCEPT ![st] = "reserved", ![su] = at],
                                  !.slord    = [@ EXCEPT ![st] = NoLord, ![su] = l]]
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Macrotask: the alliance's castles are read and evacuate() sends "cds"   *)
(* with the castle's commander, once the shared army gap has passed        *)
(* (sendSets and station, autoStation.js `sendSets`, `station`).           *)
StationSends(st) ==
    /\ NoPendingJobs
    /\ pool.spc[st] = "leaving"
    /\ pool' = [pool EXCEPT !.spc = [@ EXCEPT ![st] = "sent"]]
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

(* Macrotask: the server answers "cds". The troops leave and the           *)
(* "outgoing" event ends the claim (protocols.js:1437). sendSets then      *)
(* marks the commander stationed (commanderStationed, commander.js:        *)
(* 102-105) on the microtasks of that same reply, before any timer can     *)
(* run. Or the game refuses the castle and the commander stays claimed     *)
(* for the next one, or it refuses a commander that is out on a march      *)
(* (LORD_IS_USED) and sendSets reports it with commanderRefused            *)
(* (autoStation.js `sendSets`). "stationSkipsHold" is the code before      *)
(* the hold, where the station was one more march in the movement list.    *)
StationResponds(st) ==
    /\ NoPendingJobs
    /\ pool.spc[st] = "sent"
    /\ LET l    == pool.slord[st]
           done == [pool EXCEPT !.spc   = [@ EXCEPT ![st] = "idle"],
                                !.slord = [@ EXCEPT ![st] = NoLord]]
       IN  IF l \in away
           THEN /\ stationBusy' = TRUE
                /\ pool' = Refused(done, l)
                /\ UNCHANGED <<away, stationOut>>
           ELSE \/ /\ away' = away \cup {l}
                   /\ stationOut' = stationOut \cup {l}
                   /\ pool' = IF Mutation = "stationSkipsHold" THEN Outgoing(done, l)
                              ELSE Stationed(Outgoing(done, l), l)
                   /\ UNCHANGED stationBusy
                \/ /\ pool' = [pool EXCEPT !.spc = [@ EXCEPT ![st] = "leaving"]]
                   /\ UNCHANGED <<away, stationOut, stationBusy>>
    /\ UNCHANGED <<outcome, queueSleeping>>

(* Macrotask: the threat ends before the troops left, or no castle took    *)
(* them: end() and evacuate() call giveBack() (autoStation.js `giveBack`), *)
(* and ask() calls off a wait no castle needs (the last loop of            *)
(* autoStation.js `ask`). sendSets() calls giveBack() too while the Auto   *)
(* choice is read, and a castle's Auto try claims again from "idle"        *)
(* through ClaimLeaving.                                                   *)
GiveUp(st) ==
    /\ NoPendingJobs
    /\ pool.spc[st] \in {"reserved", "claimed", "leaving"}
    /\ LET s == [pool EXCEPT !.reserved = Without(@, st),
                             !.spc      = [@ EXCEPT ![st] = "idle"],
                             !.slord    = [@ EXCEPT ![st] = NoLord]]
       IN  pool' = IF pool.spc[st] = "reserved" THEN s ELSE ReleaseClaim(s, pool.slord[st])
    /\ UNCHANGED <<away, stationOut, outcome, stationBusy, queueSleeping>>

Init ==
    /\ pool = [used      |-> {},
               held      |-> {},
               sending   |-> {},
               claimed   |-> {},
               suspended |-> {},
               stationed |-> {},
               waiters   |-> <<>>,
               reserved  |-> <<>>,
               pc        |-> [p \in Plugins |-> "parked"],
               lord      |-> [p \in Plugins |-> NoLord],
               spc       |-> [st \in Stations |-> "idle"],
               slord     |-> [st \in Stations |-> NoLord]]
    /\ away = {}
    /\ stationOut = {}
    /\ outcome = [p \in Plugins |-> "none"]
    /\ stationBusy = FALSE
    /\ queueSleeping = FALSE

Next ==
    \/ \E p \in Plugins : Start(p)
    \/ \E p \in Plugins : Reacquire(p)
    \/ \E p \in Plugins : Resume(p)
    \/ \E p \in Plugins : Run(p)
    \/ \E p \in Plugins : Respond(p)
    \/ \E p \in Plugins : React(p)
    \/ \E p \in Plugins : HandOver(p)
    \/ \E l \in Lords : MarchReturns(l)
    \/ \E l \in Lords : Reclaim(l)
    \/ QueueWakes
    \/ \E st \in Stations : ClaimAhead(st)
    \/ \E st \in Stations : Leaves(st)
    \/ \E st \in Stations : ClaimLeaving(st)
    \/ \E st, su \in Stations : StationHandsOver(st, su)
    \/ \E st \in Stations : StationSends(st)
    \/ \E st \in Stations : StationResponds(st)
    \/ \E st \in Stations : GiveUp(st)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Rules                                                                   *)

Holds(p) == pool.pc[p] \in {"woken", "queued", "sent", "settled"}
(* A loop whose commander Auto Station took still has its handle, but the  *)
(* commander is not its to send or free.                                   *)
Owns(p) == Holds(p) /\ pool.lord[p] \notin pool.suspended
StationHolds(st) == pool.spc[st] \in {"claimed", "leaving", "sent"}
Promised == {pool.lord[p] : p \in {q \in Plugins : pool.pc[q] = "woken"}}

(* No two of the attack loops and the castles under attack own the same    *)
(* commander at once.                                                      *)
NoDoubleBooking ==
    /\ \A p, q \in Plugins :
         (p # q /\ Owns(p) /\ Owns(q)) => pool.lord[p] # pool.lord[q]
    /\ \A p \in Plugins, st \in Stations :
         (Owns(p) /\ StationHolds(st)) => pool.lord[p] # pool.slord[st]
    /\ \A st, su \in Stations :
         (st # su /\ StationHolds(st) /\ StationHolds(su)) => pool.slord[st] # pool.slord[su]

(* The bot never sends an attack or a station with a commander that is out *)
(* on a march, so its own bookkeeping never causes LORD_IS_USED.           *)
NoBusyLordSent ==
    /\ \A p \in Plugins : outcome[p] # "lordIsUsed"
    /\ ~stationBusy

(* No loop and no castle waits while a commander sits free and unpromised. *)
NoStrandedWaiter ==
    ((\E p \in Plugins : pool.pc[p] = "waiting") \/ pool.reserved # <<>>)
        => Lords \subseteq (pool.used \cup Promised)

(* Every commander marked in use is out on a march, or a loop or a castle  *)
(* owns it, so something will free it.                                     *)
NoLeakedLord ==
    \A l \in pool.used :
        \/ l \in away
        \/ \E p \in Plugins : Owns(p) /\ pool.lord[p] = l
        \/ \E st \in Stations : StationHolds(st) /\ pool.slord[st] = l

(* A commander taken from a loop that has not found out is held only by a  *)
(* castle whose army leaves now or whose "cds" is on its way, so no attack *)
(* loses its commander minutes before a castle needs it.                   *)
TakenOnlyWhenLeaving ==
    \A st \in Stations :
        pool.spc[st] = "claimed" => pool.slord[st] \notin pool.suspended

=============================================================================
