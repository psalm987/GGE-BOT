---
name: commander-pool
description: Formal check (TLA+ model plus a conformance run of the real code) that GGE-BOT's attack plugins and Auto Station never use one commander twice and never send a commander that is out on a march. Use before and after any change to plugins/commander.js, to commanderSends.js, to waitToAttack or sendAttack in plugins/attack/attack.js, to how an attack plugin borrows or frees a commander (waitForCommanderAvailable, freeCommander, useCommander), to how plugins/autoStation.js claims one or marks one stationed (claimFirst, releaseClaim, commanderStationed, commanderHome), to the safety net that frees a commander whose return the bot missed, or to the movement "outgoing"/"return" events in protocols.js. Also use when debugging LORD_IS_USED errors or a bot that pauses with "tooManyImportantErrors".
---

# Commander pool verification

The code and the harness live in `packages/bot-core/`. Paths below are relative to that folder unless they start with `packages/`.

## What it checks

Every attack plugin borrows commanders from one pool in `plugins/commander.js`. Auto Station claims one from the same pool for each castle under attack, ahead of every attack, and may take one an attack holds but has not sent. A commander it stationed stays busy in the pool until its march home ends. The check proves five rules for every order in which their steps can interleave, within the bounds below:

| Rule | Plain sentence | Harm when broken |
|---|---|---|
| `NoDoubleBooking` | No two of the attack loops and the castles under attack own the same commander at once. | Both send it. The second gets `LORD_IS_USED`. |
| `NoBusyLordSent` | The bot never sends an attack or a station with a commander that is out on a march or stationed with troops. | `LORD_IS_USED`. `checkForIssues` in `ggeBot.js` counts it, and at 8 it pauses the websocket, so the bot stops. |
| `NoStrandedWaiter` | No loop and no castle waits while a commander sits free. | An attack plugin stalls forever, or troops stay in an attacked castle. |
| `NoLeakedLord` | Every commander marked in use is out on a march, or a loop or a castle owns it. | That commander is never freed. The pool shrinks until plugins stall. |
| `TakenOnlyWhenLeaving` | A commander Auto Station took from an attack that has not found out is held only by a castle whose army leaves now or whose `cds` is on its way. | An attack loses its commander minutes before any castle needs it, which breaks a chain of attacks. |

## Run it

```sh
pnpm test:formal   # from the repo root; runs packages/bot-core/verification/commander-pool/check.sh
```

The check needs Java 11+ and Node. The first run downloads `tla2tools.jar` 1.7.4 to `~/.cache/gge-bot-tla/` and checks its SHA-256. The script reads `TLA2TOOLS_JAR` if the jar is somewhere else. A full run takes 2 to 4 minutes.

The script runs two layers and compares each result with the `EXPECTED` table inside it:

1. **`conformance.js`** loads the real `plugins/commander.js` with the game connection stubbed out. It checks 26 facts the model relies on, such as "freeCommander wakes only the first waiter", "the loop a commander was taken from cannot send with it" and "the safety net leaves a stationed commander alone". The last four run the safety net on a mocked clock (`node:test` timers). If you edit `commander.js`, this layer notices on its own.
2. **TLC** checks each rule on four groups of runs:
   - `code-as-is` models the code as it is: one Khan-shaped loop, two sendHit-shaped loops and one castle under attack.
   - `sendHit-loops-only` has no Khan-shaped loop.
   - `two-castles` has two castles under attack at once.
   - Eight `broken:` variants each must fail their rule. They prove the rules can fail.

   Each group also has a `Deadlock` row: TLC checks that the model always has a next step. A deadlock means every loop is stuck, which usually comes with a `NoStrandedWaiter` or `NoLeakedLord` break.

Exit 0 means every result matches `EXPECTED`. Exit 1 prints a `DIFF` line for each result that changed and saves TLC's output under `verification/commander-pool/out/`, which git ignores.

Read every TLC result, passing or failing, with the pstack `/statechart` skill. On a violation it gives the shortest path to the broken rule in plain words. On a pass it draws how the pool moves between states. Give `/statechart` `verification/commander-pool/CommanderPool.tla` and `CommanderPool.cfg` (that config is the `code-as-is` run with all five rules).

## Findings

**Fixed: Khan-shaped loops double-booked commanders (`NoDoubleBooking`, `NoBusyLordSent`).** `attackKhan`, `attackNomads`, `attackSamurai` and `attackBerimondInvasion` free a commander and then `continue` back to `waitForCommanderAvailable` in the same synchronous run. `freeCommander` handed that commander to a waiting loop through `resolve()`, but the waiter only marked it used one microtask later, so the same-run re-acquire took it too. The second send got `LORD_IS_USED`, and its handler passed the busy commander on to the next waiter. The listener now marks it with `handOut` before `resolve()` (`claimNextFreed`, `commander.js:290`). `conformance.js` reports `sameRunReacquireGetsWokenCommander: false`, and TLC finds all four rules hold for `code-as-is`. The `broken:wake-skips-useCommander` run models the old code and must keep failing both rules.

**Fixed: Auto Station's claim left the attack its handle (`NoDoubleBooking`, `NoBusyLordSent`).** `claimFirst` took a commander an attack loop held and recorded nothing. The loop still freed it, so a waiting loop got the commander Auto Station was using, or sent its `cra` with it after Auto Station's `cds`. Plugins name a commander by its id alone, so the pool now keeps two sets. `claimed` holds what Auto Station holds. `suspended` (in `commanderSends.js`) holds what it took from a loop that has not found out. For a suspended commander `freeCommander` frees nothing and `commitSend`, which `sendAttack` asks in the run that sends, refuses the send with the local error `LORD_TAKEN`. The loop holds its commander again when Auto Station lets go (`releaseClaim`) or the station's army comes home (`commanderHome`) before it found out. The `broken:claim-keeps-the-attacks-handle` run models the old code. The `broken:march-ends-the-suspension` run models a design that forgets the suspension once the station's army left. Both must keep failing both rules.

**Fixed: a castle that left minutes later held an attack's commander (`TakenOnlyWhenLeaving`).** A later army that left took a commander an attack held, and the loop at the end of `ask` handed it to a more urgent castle whose first army left 4 minutes later. The attack lost its commander for those minutes. The loop now hands a commander the pool reports as suspended (`isSuspended`) only to the castle whose army is the one leaving. A later army takes one from an attack only while enough stay for the first armies that leave before its own commanders can be home (`mayTakeHeld`, which counts with `heldCommanderCount`). The `broken:hand-over-before-leaving` run models the old loop and must keep failing the rule.

**Fixed: the safety net freed a commander that was still stationed (`NoBusyLordSent`).** The pool read a stationed commander's state from the movement list. A `cds` reply that names no stay (`UM.TWD`) makes the list end the station at its arrival (`Movement.endsAt` in `protocols.js`). With no march listed, the safety net took the commander to be home 60 seconds after one more trip and freed it, and the next castle's `cds` named it and got `LORD_IS_USED`. Auto Station now marks each commander it stations (`commanderStationed`) with the time its army is home at the latest: after the stay and the trip there and back. The safety net leaves it alone until 60 seconds after that time. Only the end of its march home (`commanderHome`, from the "return" event) frees it sooner. The model's `Reclaim` step is the safety net for a station the list has dropped, and `conformance.js` reports `netFreesAStationWithNoHold: true` and `stationedOutlivesTheNet: true`. The `broken:station-skips-the-hold` run models the code before the hold and must keep failing the rule.

These are findings, not modeling errors. Don't weaken a rule or the model to make them pass.

## Does my change touch the verified code?

These files and functions were last confirmed to match the model at sync commit **`d5e3fcceb00af352857251890cdcd3a8be802099`**.

| Code | Model |
|---|---|
| `plugins/commander.js`: `release`, `freeCommander`, `commanderHome`, `commanderRefused`, `useCommander`, `handOut`, `claimNextFreed`, `waitForCommanderAvailable`, the `movementEvents` "outgoing"/"return" handlers | `Release`, `PluginFree`, `Home`, `Refused`, `Acquired`, `Resume`, `MarchReturns`, `Outgoing` |
| `plugins/commander.js`: the "return" handler's advisor guard and the `advisorRuns` set, with `Movement.advisor` in `protocols.js`. The game repeats an advisor run's attack with the same commander by itself, and its march home frees nobody until the one with `last` | To the model, a run is one long march that returns once: `Outgoing` is its first attack and `MarchReturns` the end of its last trip home. A run that dies early is freed by the safety net, which the model leaves out for attacks. `test/commander-safety-net.test.mjs` covers it |
| `plugins/commander.js`: `commanderStationed`, the `stationedUntil` map, and the safety net (the `setInterval` after `armyOut`), which skips a commander while `stationedUntil` holds it | `Stationed`, `pool.stationed`, `Reclaim` |
| `plugins/commander.js`: `claimable`, `heldUnsent`, `heldCommanderCount`, `isSuspended`, `claimFirst`, `releaseClaim`, the `claimed` set and the "reserved" tier of `WAKE_TIERS` | `Claimed`, `ClaimAhead`, `ClaimLeaving`, `ReleaseClaim`, `pool.reserved`, the guard of `StationHandsOver` |
| `commanderSends.js`: `suspended`, `sending`, `commitSend` | `pool.suspended`, `pool.sending`, the send branch of `Run` |
| `plugins/attack/attack.js`: `waitToAttack` and `runQueue` (one callback at a time; sleep only after a truthy result; no sleep after a local error), `sendAttack` (`commitSend` in the run that sends `cra`, else `LORD_TAKEN`) | `Run`, `queueSleeping`, `QueueWakes` |
| `plugins/autoStation.js`: `ask`, `request`, `give`, `mayAsk`, `mayTakeHeld`, `askFor`, `commanderNow`, `commanderBy`, `giveBack`, the claim timer in `plan`, the send loop in `sendSets`, `station` and `freeIfHome`. `sendSets` calls `commanderStationed` for each accepted `cds`, on the microtasks of the reply and so before any timer runs. `recallArmy` moves that time to the end of the march home, and `takeBack` sets it for a station found again after a restart. An army called home stays in `comingHome`, and counts against `stationMaxCommanders`, until its march home ends. A castle's troops make one army per 10 troop types, and each army has its own claim and its own `cds`, so the model's castles stand for armies. Auto Station asks for an army's commander only once the army before it has left. Only the castle whose army leaves now claims a commander an attack holds. `station` names the commander in the run that sends the `cds`. `ask` hands a less urgent army's commander to a more urgent one, and one taken from an attack only to the army that leaves now. Which army a commander that comes home goes to (`give`) changes nothing in the pool | `ClaimAhead`, `Leaves`, `ClaimLeaving`, `StationHandsOver`, `StationSends`, `StationResponds`, `GiveUp`, `MarchReturns`. A station's `MarchReturns` is the end of its march home: the commander is away from the `cds` until then, through the recall |
| `attackKhan`, `attackBerimondInvasion`, and `sharedEventCampLogic` and `sharedGloryLogic` for the event camps (loop shape: free, then back to `waitForCommanderAvailable` in the same run; `LORD_TAKEN` handled as a retry) | `LoopPlugins`, the loop branch of `React` |
| `sharedBarronAttackLogic.js`, `sharedFortressAttackLogic.js`, `attackStormForts.js`, `berimondKingdom.js`, `assetMonitor.js` (sendHit shape; `LORD_TAKEN` handled as a retry, which `assetMonitor.js` does by leaving the capture open for the next check) | the other branches of `React`, `Reacquire` |
| `sharedBarronAttackLogic.js` `sendHit`: a commander handed to a kingdom with a clearly shorter trip (`baronCoordinator.js` `handOverTo`), freed before any attack is queued | `HandOver` |
| `attackCastleLords.js` `send` (sendHit shape): any error, `LORD_TAKEN` included, frees the commander (`commanderRefused` on `LORD_IS_USED`) and retries the profile after 30 minutes, or after 2 hours or a change in the castle's troops for `NO_MORE_TROOPS`. A send that the settings stop before `cra` frees the commander | the other branches of `React`, `Reacquire` |
| `protocols.js`: `newMovement` and the "outgoing"/"return" emits, the `cra` and `cds` handlers. In `newMovement`, a movement listed again with no commander (`UM.L`) keeps the one it had, so the "return" event of a recalled station's march home names the commander to free, and a new end time moves its end timer (`endWhenDone`) | `Respond`, `StationResponds`, `MarchReturns` |
| `protocols.js`: `Movement.endsAt`, which ends a station at its arrival when the listing names no stay (`UM.TWD`), and `endMovement`, which takes it off the list | `stationOut`, the guard of `Reclaim` |
| `ggeBot.js`: `checkForIssues` | the harm behind `NoBusyLordSent` |

To see what changed since the sync commit:

```sh
git diff -M d5e3fcceb00af352857251890cdcd3a8be802099 -- packages/bot-core/plugins/commander.js packages/bot-core/commanderSends.js packages/bot-core/plugins/attack/ \
  packages/bot-core/plugins/autoStation.js packages/bot-core/plugins/berimondKingdom.js packages/bot-core/plugins/assetMonitor.js packages/bot-core/protocols.js packages/bot-core/ggeBot.js
```

A new attack plugin that borrows commanders is covered code too. Add it to the table under the shape it uses. It must send through `sendAttack`, which asks `commitSend`, and must treat `LORD_TAKEN` as a retry.

## When a result changes

1. **`conformance.js` DIFF.** `commander.js` no longer behaves the way the model assumes. Read the check in `conformance.js`. Each one names the model step it backs. Then update that step in `CommanderPool.tla` to match the new code. A fix for finding 1 flips `sameRunReacquireGetsWokenCommander` to false. Then make `Resume` part of `FreeState` (or whatever the fix does), and set `code-as-is / NoDoubleBooking` to `holds` in `EXPECTED`.
2. **TLC DIFF on `code-as-is` or `sendHit-loops-only`.** Read the path with `/statechart`. Walk each step against the code it cites. If a step does something the code can't do, the model is wrong: fix the model and say so. If every step matches the code, it is a real bug: report it as a numbered path in the code's words, and leave `EXPECTED` as it is until the user decides.
3. **A `broken:` variant now holds.** The model no longer has a way to break that rule, so the rule has stopped checking anything. Fix the model until the variant fails again.
4. **`tlc-error` or `type-error`.** The spec or a config is malformed. Read the saved TLC output.

When you change covered code on purpose, mirror the change in `CommanderPool.tla` before running. The model doesn't read the JavaScript. Keep every comment's file:line pointer accurate. One TLA+ step must stay one synchronous run of JavaScript: a step ends wherever the code awaits.

## Scope

Verified: two commanders, three attack loops (one Khan-shaped, two sendHit-shaped, plus a run with all three sendHit-shaped) and one castle under attack, plus a run with two castles. Every interleaving of their steps is explored: 9,516 distinct states for `code-as-is`, 10,165 for `sendHit-loops-only` and 34,180 for `two-castles`.

The model assumes, and does not check:
- **No commander whitelists.** Every loop accepts every commander (`commanderWhiteList` empty, the default). With whitelists, `freeCommander` skips waiters that reject the commander. That isn't modeled.
- **A woken waiter resumes before any other already-queued job.** In Node it resumes one microtask later, so a job queued before the wake-up could run first. The model doesn't explore that order, so it can miss a double booking that depends on it.
- **No one else moves commanders.** The player playing by hand or a second bot on the account would cause `LORD_IS_USED` that the model never sees. Auto Station handles that refusal in `evacuate` (`commanderRefused`, then another commander), which the model's `StationResponds` covers only for a commander the model knows is away.
- **The server answers every `cra` and `cds`.** A reply that comes after `waitForResult`'s timeout (`TIMED_OUT`, then a late success) isn't modeled. After a `cds` with no sure answer Auto Station reads the castle list. Troops still home are a refusal, which `StationResponds` covers. Troops that left, or a list that does not tell, keep the claim until the march is seen or the station time ends.
- **Every handle ends once.** A loop frees its commander once, or sends once and then frees or reports it once. A loop that freed the same commander twice could free one Auto Station holds.
- **The safety net is modeled only for a station.** `Reclaim` frees a commander that is away with a station the movement list no longer shows, unless the pool holds it as stationed. For an attack the model assumes the list shows the march until it ends, so the net has no step there. The model has no clock, so the end of a hold, 60 seconds after the army is home at the latest, has no step either. `test/commander-safety-net.test.mjs` and the last conformance check cover it.
- **The time Auto Station gives the pool is right.** `commanderStationed` takes when the army is home at the latest. Auto Station computes it from the `stationHours` setting and the trip time in the `cds` reply. A stay the game made longer than the setting, or a reply with no trip time, would end the hold early. The model does not check the number.
- **A station with no sure answer is held by its claim.** Its commander stays claimed and held, which the safety net never frees, until Auto Station frees it when the station time is up (`freeWhenStationEnds`).
- **Which castle gets a commander is not modeled.** The order is a castle's first army before any later one, then whichever leaves first (`byUrgency` in `plugins/autoStation.js`). `StationHandsOver` lets any castle that waits take any other's commander, so the pool rules hold for any order. The model also has no clock, so `mayTakeHeld` is a castle that takes no step. `test/auto-station.test.mjs` checks the order ("several castles under attack share the commanders").
- **A dry run is not modeled.** Auto Station's dry run only reads the pool (`wouldClaim`).
- **Commanders are loaded** (`gli` has arrived), and the commander list doesn't change while plugins run.

Not covered: the troop math in `getAttackInfo`/`assignUnit`, the attack-limit check in `waitToAttack`, target selection, and the `dms` handler in `protocols.js` (a deleted movement emits `return`, which frees its commander; the model's `MarchReturns` covers the effect).

## Keeping in step

Move the sync commit forward only after you have confirmed that the model and the coverage table describe the code at the new commit. Running the check green isn't enough. Edit the commit in two places in this file, in "Does my change touch the verified code?" and in the `git diff` command. If covered code changed without anyone rechecking it, use `/maintain-formal-verification-skill`.
