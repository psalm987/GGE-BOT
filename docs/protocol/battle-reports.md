# Battle reports

When an attack on an event camp lands, the server tells the client with a `sne` push. The client can then ask for the full report with `bls`. The report carries the glory and the loot of the hit. Foreign Lords and Bloodcrow camps share the flow.

## The push

`sne` carries `MSG`, a list of messages `[id, type, header, ...]`. Type 6 is a battle report (`MESSAGE_TYPE_BATTLE_LOG`). The live trace had:

```
sne {"MSG":[[325886158,6,"34+0+0#0+-1002","",-1,0,0,0,0]]}
```

The header reads `areaType+subtypeAttack+subtypeResult[+...]#kingdomID+ownerID[+areaName]`.

| Part | Value in the trace | Meaning |
|---|---|---|
| `areaType` | 34 | The target's area type. 34 is the Bloodcrow castle. Foreign Lords camps are 21. |
| `subtypeAttack`, `subtypeResult` | 0, 0 | Not read for event camps. The Khan defence reports use 2 and 1 or 3, see [nomad-khan.md](nomad-khan.md). |
| `kingdomID` | 0 | The Great Empire |
| `ownerID` | -1002 | The Bloodcrow owner. A spy report has type 4 and a header like `1+0+34#0+-1002+`. |

`packages/bot-core/battleReports.js` splits the header in `battleReportHeader`.

## Reading the log

`bls` (`C2SBattleLogShortVO`) takes `{"MID": <message id>, "IM": 0}`. The client sent it right after the push, without marking the message read. The reply has code 0 and a payload that starts:

```
{"DW":0,"H":0,"SR":10,"PBI":[[<player>,0,33704,-744,[["W",218500],["S",218500],["F",198500],["C1",11736],["HONEY",188500],["MEAD",188500]],8681411,1053,0,-1,32,38,0,0],[-1002,1,21055,-21055,[["W",-218500],["S",-218500],["F",-198500],["C1",-11736],["HONEY",-188500],["MEAD",-188500]],7798,0,0,-1,0,0,-100,0]],"AI":{"N":"","DP":-1002,"AT":34,"K":0,"X":630,"Y":489,"DL":70,...},...}
```

`PBI` has one row per side: `[ownerID, side, ?, ?, loot pairs, glory, ...]`. Side 0 is the attacker and side 1 the defender. The defender's loot is the attacker's, negated. The fields after the glory are not understood and the bot does not read them. `AI` describes the target camp (`AT` area type, `X`, `Y`, `DL` its level).

`parseBattleLog` takes the glory from `PBI[row][5]` and the loot from `PBI[row][4]`, for the row whose owner is the player. `readBattleLog` does the request.

## What the bot does with it

While a glory run is active, each report on the plugin's area type in the Great Empire is read. The log shows the glory of the hit and the run's total. A failed read is skipped and the run goes on.

Spy reports, and which reports the cleanup never deletes, are in [attacks.md](attacks.md#spy-reports).

## Reports of an attack on the player's castle

Autostation's recall (P7) waits for the report of the attack on the castle it emptied, then sends `mcm`. The first version of this section was an offline read. The live trace of 2026-11-30 then opened one defence report. That attack was not a player's: the attacker's id in the report is -1117, a negative id, so it is not a player. Nothing here comes from a player's attack.

The defender gets a type 6 `sne` entry too. Our Khan capture has one for a defended taunt ([nomad-khan.md](nomad-khan.md#battle-report)). Here the player id and the castle name are masked:

```
[324182170, 6, "1+2+1#0+2000001+<castle>", "", -1, 0, 0, 0, 0]
```

| Part | Value | Meaning |
|---|---|---|
| `areaType` | 1 | The attacked castle's area type, the main castle |
| `subtypeAttack` | 2 | `SUBTYPE_ATTACK_NPC` |
| `subtypeResult` | 1 | `DEFENDER_SUCCESS`. 3 is `DEFENDER_FAILED`. |
| `kingdomID` | 0 | The Great Empire |
| `ownerID` | 2000001 | The player |
| `areaName` | `<castle>` | The castle's name |

The header names the castle by area type, kingdom and name. It has no castle id and no position. The `bls` reply's `AI` carries `X`, `Y` and `K` of the area the battle was at, so reading the log gives the castle's position. The live defence report confirms it: `AI.X` and `AI.Y` were the position of the defended main castle, the same as the castle's entry in `gcl`, and `AI.DP` was the defender's player id (live, `battle-report-defence-20261130.json`).

### A live defence report

The test account held at least four type 6 entries with the header `1+0+3#0+<ownerID>+<castle>` in the `sne` list of its `gbd` at login. The recording opened one of them in the message list. The client sent two requests, 2.3 s apart (live):

| Step | Request | Reply |
|---|---|---|
| 1 | `mmr {MID}`, the message id of the report | none, as `cmd-names.json` says |
| 2 | `bls {MID, IM: 0}` | code 0 and the log below |

The `sne` entry and the log:

| Item | Value | Meaning |
|---|---|---|
| `sne` entry | `[MID, 6, "1+0+3#0+<ownerID>+<castle>", "", -1, <age>, 0, 0, 0]` | `<age>` is the seconds since the report, 68,962 here. |
| Header `areaType`, `subtypeAttack`, `subtypeResult` | 1, 0, 3 | A main castle, attack subtype 0, `DEFENDER_FAILED` |
| `bls` `MT`, `MS` | 6, `"1+0+3"` | The message type, and the header up to its `#` |
| `bls` `AI` | `{N, DP, AT: 1, K: 0, X, Y, DL: 70, ...}` | `DP` is the defender's player id. `X` and `Y` are the defended castle. |
| `bls` `DHC` | the defended castle's id | It matched the main castle's id in `gcl`. |
| `PBI` rows | `[-1117, 0, ...]` and `[<defender>, 1, ...]` | Side 0 attacked, side 1 defended. The loot was `["ES", 180]` and its negation. |

The client marked the message read (`mmr`) before it asked for the log, which differs from the Bloodcrow flow above, where it did not. The attacker's id -1117 means the attack came from the game, not from a player, so the `subtypeAttack` of a player's attack is still not known. Our own glory attacks gave 0 and this defence gave 0 too, so 0 does not separate a player from the game.

A player's attack gives a `subtypeAttack` that is not known. The Khan defence gave 2, our own glory attacks gave 0, and the live defence against a game attacker gave 0.

### What Auto Station does with it

Auto Station reads only the `sne` entry. It sends no `mmr` and no `bls`, so the report stays unread for the player. A type 6 entry counts as the report of an attack on a castle Auto Station emptied when all of these hold:

| Header part | Must be |
|---|---|
| `ownerID` | The player |
| `kingdomID` and `areaType` | The castle's, the area type as it was when the attack was first seen |
| `areaName` | The castle's name when the attack was first seen. A name may hold a `+`, so the rest of the header after the owner is the name. No other castle of the player in that kingdom and of that area type may have that name, as the header carries no castle id or position. |
| `<age>` (entry index 5) | Small enough that the report came no sooner than 15 s before the castle's first landing |

A march's map data can overwrite a castle's own area info, so Auto Station keeps the area type and name from when the attack was first seen, and every castle's kingdom, area type and name from the castle list (`gcl`). With two castles of one name in one kingdom and of one area type, no report counts for either, and the troops are called home 60 s after the last landing. Castles of one name in different kingdoms, or of different area types, keep their reports apart.

Each message id counts once. With the option `stationRecallAfterReport` off, Auto Station still notes each report but calls nothing home on it, so switching the option on while the troops are away uses the reports that came. Once every attack on the castle that landed has a report, the last of them heard no sooner than 15 s before the last landing, and no attack is on its way, the troops are called home 2 to 6 s later (`reported` and `recallTime` in `plugins/autoStation.js`). Without a report they are called home 60 s after the last landing, as before. An attack called off gets no report, so the recall waits 60 s after it.

Assumed, not confirmed by a capture:

- A player's attack on the castle gives the defender a type 6 `sne` push while the player is online, as the Khan taunt and our own glory attacks did. If it comes as `nmg` instead, or not at all, the 60 s fallback calls the troops home.
- One landed attack gives one report. More reports than attacks can call the troops home before the last attack's own report, though never before the last landing. Fewer leave the fallback to call them.
- Any report on the castle counts, whatever its `subtypeAttack`, since a player's is unknown. An NPC's attack on the same castle in the same minutes may stand in for the player's report.

The client has more message commands, from `cmd-names.json`. None of them is needed to read a report.

| Command | Client class or reply |
|---|---|
| `nmg` | `S2C_NEW_MESSAGE`, a push |
| `blm`, `bld` | `C2SBattleLogMiddleVO`, `C2SBattleLogDetailVO` |
| `rms` | `C2SReadMessagesVO` |
| `mmr` | `C2SMarkMessageReadVO`, no reply |
| `dms` | `C2SDeleteMessagesVO` |
| `ams` | `C2SArchiveMessageVO` |

### Questions for the live trace

The trace answered one of the four questions and part of another. The capture steps are in [capture-backlog.md](capture-backlog.md#checklist-for-the-asset-pvp-and-kings-market-trace).

#### Answered

| Question | Answer |
|---|---|
| Does the `bls` of a defence report give the defended castle's `X` and `Y` in `AI`? | Yes. `AI.X` and `AI.Y` were the defended main castle's position, and `AI.K` its kingdom. See [A live defence report](#a-live-defence-report). |

#### Partly answered

| Question | What is known | What is open |
|---|---|---|
| What header does the defender's report of a player's attack carry: `subtypeAttack`, `subtypeResult` and `areaName`? | A defence report against a game attacker (id -1117) reads `1+0+3#0+<ownerID>+<castle>`. The `areaName` is the castle's name. | The `subtypeAttack` of a player's attack. The trace held no player's attack. |

#### Still open

| Question | Why it matters |
|---|---|
| Does one landed attack give one report, whatever its number of waves, and how long after the movement's arrival does it come? | P7 counts reports against the attacks it expects. The trace saw reports only at login, from earlier attacks, so it has no arrival time to compare. |
| Does the report come as `sne` or as `nmg` while the player is online? | P7 listens to the right push. The one `sne` push of the trace held a type 126 entry, and the type 6 reports came only inside `gbd`. |

## Evidence and confidence

| Fact | Confidence | Confirm with |
|---|---|---|
| The `sne` push with type 6 and this header, right after the attack landed | high | One trace, one hit. |
| `bls {MID, IM: 0}` gets the report, reply code 0 | high | |
| `PBI[row][5]` is the glory of the hit | high | The player's own glory (`CF`) rose from 1,203,441,119 to 1,212,122,530 across the report, exactly 8,681,411. |
| `PBI[row][4]` is the loot, the defender's row is its negation | medium | The live defence report shows the same negation (`ES` 180 and -180). Compare with the castle's resource push. |
| Side 0 is the attacker, side 1 the defender | high | Our glory attack and the live defence report agree. |
| `bls` `AI.X` and `AI.Y` give the defended castle, `MT` is 6 and `MS` is the header up to its `#` | high | The live defence report, with the castle's entry in `gcl`. |
| The `subtypeAttack` of the defence report of a player's attack | unknown | The live report came from a game attacker. Log one player's attack. |
| Foreign Lords camps give area type 21 in the header | low | Read from the event data, not seen in a header. Log one Foreign Lords report. |
| Other `PBI` fields | unknown | Not named. |
