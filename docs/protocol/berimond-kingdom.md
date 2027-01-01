# Berimond kingdom watchtowers

Berimond is kingdom 10, a faction kingdom. A player joins a faction there, owns one camp (a castle of area type 15) and attacks the enemy faction's watchtowers (area type 17) for faction points. This is not the Berimond Invasion event of [event-camps.md](event-camps.md) and [invasions.md](invasions.md), which the bot already attacks from `plugins/attack/attackBerimondInvasion.js`. That event uses invasion camps of type 30 in the home kingdoms. This page is about the towers of kingdom 10 and the commands a towers plugin sends.

Each fact below is labelled. **Live** was seen in the trace. **Client** comes from the client's class names (`tools/trace/cmd-names.json`), its error names (`packages/bot-core/err.json`) or the existing protocol pages. **Inferred** is a reading of the live data that the data supports but the server never states. **Lazy Lord** comes from Lazy Lord's own plugin for these towers, `be/plugins/berimondKingdom.js` (MIT), which we read but did not run. Its facts are in "What Lazy Lord's plugin adds".

The page comes from one recorder session of the player's own account, `20261126-032939-2aa831` of 2026-11-26 (zone `EmpireEx_26`, 360 s, 200 steps). The player joined the camp, attacked one tower twice, moved troops in from the Green kingdom and left the camp again. The masked capture is `packages/bot-core/test/fixtures/protocol/berimond-kingdom.json`. The client bundle was not read for this page, so no field order here comes from a `C2S*VO` constructor.

## The flow of one tower attack

| Step | Command | Live sample (seconds into the session) |
|---|---|---|
| 1. Ask for the next tower | `fnt {}` | 6.8 |
| 2. Count spies | `ssi {TX, TY, KID}` | 8.0 |
| 3. Spy | `csm {SID, TX, TY, SC, ST, SE, HBW, KID, PTT, SD}` | 10.6 |
| 4. Read the defence | `aci {TX, TY, SX, SY, KID}` | 14.7 |
| 5. Pick an army | `gas {}` (see [presets.md](presets.md)) | 15.1 |
| 6. Attack | `cra {...}` | 31.9 |
| 7. Wait for the landing, 88 s later | pushes `ufp`, `pep`, `gaa`, `gie` | 120.6 |

The client sent the steps in this order the first time. The second run was `fnt`, `ssi`, `csm`, `ssu`, `aci`, `sas`, `cra`, with no `gas`. Nothing in the trace proves that `ssi` or `csm` is required before `aci` or `cra`. The attack ran 21 s after the spies landed (live).

## Finding the tower: `fnt`

`fnt {}` has no fields (live). The client class is `C2SFindNextTowerVO` (client). The reply, both times:

| Field | Value | Meaning |
|---|---|---|
| `X`, `Y` | 1409, 110 | The tower's coordinates (live) |
| `gaa` | `{KID: 10, uap, OI: [], AI: [[...]]}` | The same area record `ssi` and the map pushes carry, with the tower as the only entry in `AI` (live) |

The server chose the tower. The client sent no coordinates and no side. The same tower came back 183 s later, after one attack on it had landed, so a hit does not remove a tower (live). The tower was blue, owner `-410`, and the player's faction id is 1 (see "Sides"). Whether `fnt` always returns a tower of the enemy side is inferred from this one sample.

## Tower `AI` layout

The tower's area record, `AI` in `fnt`, `ssi` and the `gaa` pushes, and `TA` in the `csm` and `cra` movements:

```
[17, 1409, 110, -410, 0, [], -1, 55, 4383, 85]
```

| Index | Seen | Meaning | Confidence |
|---|---|---|---|
| 0 | 17 | Area type, `AreaType.watchTower` (live, and `ssu` names it `AT`) | high |
| 1, 2 | 1409, 110 | X and Y (live) | high |
| 3 | -410 | Owner. `ssu` names it `DP`. -410 is the blue faction king in `DungeonConst.BLUE_FACTION_KING` (client, see [event-camps.md](event-camps.md)) | high |
| 4 | 0, 1 | 1 once the tower has fallen. The tower stays on the map as type 17 (live, 2026-12-23) | high |
| 5 | `[]` | A list of `[x, y]` pairs. Empty for the tower `fnt` returned. A second tower at 1420,123 held `[[1409,110]]`. The towers that must fall first; a fallen tower leaves the lists of the ones behind it (live, 2026-12-23, over 84 towers) | high |
| 6 | -1, 0, 4, 21, 42 | Seconds since the spies landed. It read 0 at 0.8 s after the `csm`, 4 at the next `aci` (3.3 s later), 21 at the `cra` (20.5 s after the spies landed) and 42 in the second run, matching `aci`'s `AS` each time. It read -1 again by 109 s, and in the `fnt` and `ssi` replies sent before any spy. The window is somewhere between 42 and 109 s | medium (inferred) |
| 7 | 55 | The tower's level. `ssu` names it `DL`. The middle blue front tower read 114 on 2026-12-23 | medium |
| 8 | 4383 down to 4363 | A counter that fell by 1 about every 14 to 18 s (4383, 4382, 4380, 4375, 4371, 4370, 4363 over 313 s), also before the first hit landed. The second tower's value stayed 9316. Inferred to be the attacks the tower still takes from all players. A fallen tower holds 1 | medium (inferred) |
| 9 | 85 | The tower's camp number, which gives its lane. `ssu` names it `SPC` | high |

`ssu` is a spy-report command the client sent 2 s after the second spy. Its reply names the same record: `AI: {N, DP, AT, K, X, Y, DL, KL, WL, GL, TL, ML, RT, MID, NID, EID, SPC}` with `K` 10, `DL` 55, `SPC` 85 and `KL`, `WL`, `GL`, `TL`, `ML` all 0 (live). `KL` to `ML` read as keep, wall, gate, tower and moat levels at 0, an inference from the letters. `ssu` also repeats the defence `B` and `S` that `aci` returns. It is in the fixture as `ssu_1`.

### Lanes to the capital

A read of the kingdom's map on 2026-12-23 at 22:02Z (zone `EmpireEx_26`, account 2, `gaa` only) gave the 84 towers in `packages/bot-core/test/fixtures/protocol/berimond-towers.json`. X 1000 to 1099 was not read, so four red camps are missing.

| Lane | Red camps (owner -411) | Blue camps (owner -410) | Last tower before the blue capital |
|---|---|---|---|
| Middle | 4 to 19 | 48 to 63 | 1512:80 |
| Top | 20 to 33 | 64 to 77 | 1516:32 |
| Bottom | 34 to 47 | 78 to 91 | 1500:113 |

The camp numbers of a lane go up toward the capital. The blue capital is type 18 at 1539:60, camp 3, and its links name the last tower of each lane (live). An attack on the capital has never been recorded, so the bot does not send one.

Type 16 records appeared in the `gaa` pushes at each landing: `[16, 1407, 108, -410, [[1409,110]], -1, 30, 0, 1]` and two more around the tower (1411,112 and 1405,113), each linking back to the tower (live). They have a different layout from type 17, with the link list at index 4. What they are is unknown. Type 16 is not in `AreaType`.

## Spying: `ssi` and `csm`

The bot's `ssi` helper (`packages/bot-core/protocols.js`) sends exactly the live request, `{TX, TY, KID}`. The reply carried `TX`, `TY`, `gaa`, `AS` 38, `APM` 0, `TPM` 0 and `GC` 50 (live). `AS` is the spies available, as in [nomad-khan.md](nomad-khan.md). `GC` is a cost, 50 in both runs. `APM` and `TPM` were 0 and their meaning is unknown.

`csm` sent `{SID: 55, TX, TY, SC: 38, ST: 0, SE: 100, HBW: -1, KID: 10, PTT: 1, SD: 0}` (live). `SID` is the player's camp id, 55, not a castle id of the home kingdom. `SC` was every spy available. The reply is `{A: {M, S}, O}` (live). `M` is the movement with `T` 3, `TT` 1 s and `TA` the tower record. `S` is `{SC: 38, ST: 0, SA: 100, SR: 4}`, and `SR` 4 is unexplained. `O` holds the player's own info block and is left out of the fixture. The movement carried `HBW` 1023. [nomad-khan.md](nomad-khan.md) recorded 1009 for a home-kingdom spy, so `HBW` is not fixed.

## Reading the defence: `aci`

`aci {TX, TY, SX, SY, KID}` is `C2SGetAttackCastleInfosVO` (client). `SX`, `SY` are the coordinates of the castle attacking from, here the Berimond camp at 1296,111. The reply keys (live):

| Key | Seen | Meaning |
|---|---|---|
| `KID`, `TX`, `TY` | 10, 1409, 110 | Echo |
| `SCID` | 55 | The attacking camp's id |
| `gaa` | The tower, with `AI[6]` set | `AI[6]` was 4 and then 2 here (live) |
| `AS` | 4, then 2 | Equal to `AI[6]` both times, so it is not a spy count here (live) |
| `HAWL` | 4 both times | Unknown. The second attack used four waves, so it may be an attack wave limit |
| `B` | `{DLID: -106, GID: 114, GEM: [], E, AE: [], GASAIDS: [], SIDS: []}` | The defending commander. `GID` 114 is its general id and `E` its equipment (left out of the fixture) |
| `S` | Seven lists of `[unitId, count]` | The defence by slot, here `[[710,88],[711,21],[647,1],[647,1]]`, three more filled lists and three empty ones. What each list is (wave, flank or yard) was not confirmed |
| `gui` | `{I, SHI, HI, TU}` | The attacking camp's inventory. `I` is `[id, count]` for units and tools |
| `gli` | Commanders and their equipment, 33 KB | Left out of the fixture |
| `MB`, `AE` | 1.2592592, a list of `[id, [value], kind]` | Bonuses. Left out, meaning unknown |

The defence was identical in both reads, so one attack at 100 spies did not change it (live). That is one tower and one defence, so how the defence scales with the tower's level is unknown.

## Attacking: `cra`

The bot's attack engine already builds `cra` ([presets.md](presets.md) explains how a preset becomes the waves). The two live requests had the same shape as other kingdoms:

```
{SX: 1296, SY: 111, TX: 1409, TY: 110, KID: 10, LID: 3, WT: 0, HBW: -1, BPC: 0, ATT: 0, AV: 1,
 LP: 0, FC: 0, PTT: 1, SD: 0, ICA: 0, CD: 99, A: [<wave>, ...], BKS: [], AST: [-1,-1,-1],
 RW: [[-1,0] x 8], ASCT: 0}
```

`SX`, `SY` are the Berimond camp and `KID` is 10 (live). `LID` 3 is the commander (live), and the reply's `UM.L.ID` is 3 too. A wave is `{L: {T, U}, R: {T, U}, M: {T, U}}`, each part a tools list `T` and a units list `U` (live). Reading `L`, `R` and `M` as the left flank, right flank and middle is inferred. The first attack sent one wave. The second sent four. Waves two to four each held one unit of 507 with tool 17, and `sas` had saved those into preset 7 about 9 s earlier (live), so the extra waves came from a preset.

The reply is `{AAM: {M, UM, FA, AST, ATT, ASCT, FC}, O}` (live). `M` is the movement, `T` 18 with `TT` 88 s and `TID` -410. `M.TA` is the tower record as it was sent, and `AI[6]` there was 21 and then 42. `FA` repeats the army as sent (inferred from its contents). `UM.L` is the commander. `O` is the player's info block, left out.

The camp's inventory (`gui.I`) shows what an attack costs. Unit 546 went from 546 in the first `aci` to 623 in the second. That is 81 moved in by `kut` minus 4, and `HI` listed `[546, 4]` (live). The 4 are inferred to be losses of the first attack. Tools 614 fell by 7 and 651 by 32, the totals of the waves' `T` lists (live). So tools and losses come out of the camp, not out of any home castle.

The landing is a push 88 s later (live, 88.6 s and 87.4 s). It brings `gie`, `gmu`, `uar`, `gpc`, `cat`, `gaa`, `ufp` and `pep`. No battle report or win flag arrived. Whether the hit won can only be read from the faction points.

### Whether a hit won

**Live** (2026-12-23, five won hits): the points (`pep`) came 0.09 to 0.43 s after the march landed, and the march home (`cat`) within 0.1 s after them. The `cat` names the commander in `UM.L` and the troops left in `A.A`. A battle report (`sne`, type 6) followed only because the run had asked for them (`AASM` 1). A run of more than 25 attacks asks for none.

So `berimondResults.js` counts a hit as won when the points rise within 2 s of it, and as home when a march home follows. A lost hit has not been recorded. That it brings neither push is an inference. The game's own wins and defeats come from `aao`, which the plugin asks for about every 15 minutes while the advisor is on, and they settle it.

In the event of December 2026 one account's `aao` read 2,131 wins, 2,294 defeats and 25,632,084 attacks never sent, on runs of 9,999. The unsent ones make about 2,560 runs that ended early, so a defeat ends the run (inferred). The bot then started the next run with the same army on the same tower. Since then `towerLosses` in `berimondResults.js` leaves a tower alone for 15 minutes after three losses in a row, then tries it with one attack. An army that comes home without points did not lose: it found its tower fallen (inferred).

The plugin keeps the tally of the event in its memory under `results`: `total` and `commanders` (by the number the player sees) with `landed`, `won` and `home`, `stops` with the runs that ended early by failure code ([advisors.md](advisors.md#failure-codes)), and `game` with the `aao` totals. In Grafana:

```sql
select c.key::int as commander, (c.value->>'landed')::int as landed, (c.value->>'won')::int as won, (c.value->>'home')::int as home
from plugin_memory m join game_accounts a on a.id = m.account_id, jsonb_each(m.data->'results'->'commanders') c
where m.plugin = 'berimondKingdom' and a.name = '<account>' order by 1
```

## Faction points and sides

| Source | Fields | Live values |
|---|---|---|
| `gfp {}` (`C2SGetFactionPointsVO`, client) | `BFP`, `RFP` | 1250 and 1450. Twelve calls, 109 s to 134 s, all the same, across the first landing |
| push `ufp` (`S2C_USER_FACTION_POINTS`) | `CFP`, `HFP`, `NHT` | `CFP` 6,412,633 then 6,417,598. `HFP` 9,497,875 both times. `NHT` -1 |
| push `pep` for `EID` 3 | `OP: [n]`, `OR: [17]` | 2,446,751 then 2,451,716 |
| push `fgb` (`S2C_GET_FACTION_BALANCE`) | `RP`, `BP` | 106 and 92, sent when the camp was joined |
| `sei` entry `EID` 3 | `RS`, `OP`, `FN`, `LID`, `RSID`, `AC`, `KL`, `KLAP`, `ACI`, ... | `FN: {MC: 55, FID: 1, TID: -1, NS: -1, PMS: -1, PMT: 0, SPC: 0}` |

The second attack raised `CFP` by 4,965 and event 3's `OP` by the same 4,965, 87.4 s after the send (live). Event 3 is therefore the Berimond kingdom's point event (inferred from the equal deltas). The first attack's gain is unknown, since the trace holds no reading from before it. `gfp` did not change over the first landing, so `BFP` and `RFP` are not the player's own points. They read as the two factions' totals but did not move, so what they count is unknown (low). `BP` and `RP` read as blue and red, an inference from the letters.

`FN` is the player's faction record. `FID` is 1 and `MC` is 55, the main camp id. `TID` is -1 in `sei` and 125 in the `jaa` reply, and 115 for another player in `hgh`, so `TID` looks like a team or town id and is not the side. The player's tower targets are owned by -410 (blue), and the player's `FID` is 1. The player presumably attacks the enemy faction's towers, so `FID` 1 is probably red (-411) by elimination. That is an inference from one account and is not confirmed.

## Berimond titles: `ufp` and `uar` at login

The game pushes `ufp` and `uar` right after login, before the bot's `load` event, with no request from the bot. A read-only login on account 2 on 2026-12-13 received both:

| Push | Fields read | Value seen |
|---|---|---|
| `ufp` (`S2C_USER_FACTION_POINTS`) | `CFP`, the player's Berimond points | 4,979 |
| `uar` (`S2C_USER_ACHIEVED_RANKS`) | `BTM.CTXT`, the player's current Berimond rank, -1 when unranked | -1 |

`uar` also carries `FTM` (glory), `ITM` (islands), `PFX` and `SFX`. `BTM.NTFP` holds the points of the top-X places, highest first.

The client's `CastleTitleData.setupThisUsersTitlesinSystem` (byte 2550073 of `Game.bundle.0a573a85e2a663c5b880.js`, read on 2026-12-13) works out the titles a player holds. It walks the `titles` rows of type `FACTION` from the first title of the chain:
- a points title is held when `CFP` reaches its `threshold`;
- a top-X title is held while `CTXT` is above 0 and no higher than its `topX`;
- the first title not held ends the walk.

Two titles unlock troops (`46&`): 116 (top 20) unlocks Mead Ranger level 11 (508), and 126 (top 10) unlocks Scaleshard Marksman level 11 (507). A player reported on 2026-12-12 that their Berimond title let them make both, so the effects of every held title count. `heldTitles.js` follows this walk, and Recruit and tools reads it.

The glory titles (type `FAME`) follow the same walk with other fields: points are `ufa`'s `CF` and the rank is `uar`'s `FTM.CTXT` (`parseUFA` and `parseUAR` in the same bundle). Title 30 (top 100) unlocks Mead Mace level 11 (489) and title 31 (top 50) unlocks 493. Nobody has captured a live `ufa` for this yet. When a title that unlocks a troop is not held, Recruit and tools orders the highest lower level of that troop the castle can make.

## The Berimond camp: `jaa`, `dcl`, `laa`

The camp's coordinates are in the player's `AP` list as `[[10, 55, 1296, 111]]`, the kingdom, the camp id and the position (live).

| Command | Request | Reply (live) |
|---|---|---|
| `jaa` (`C2SJoinAreaVO`) | `{PX: 1296, PY: 111, KID: 10}` | `{KID, T: 15, gca, grc, gpa, gui, ...}`. `gca.A` is `[15, 1296, 111, 55, <player>, ...]`, the camp as an area of type 15. `gca.BG` lists the buildings. The player's `FN` block is inside |
| `dcl` (`C2SGetDetailedCastleListVO`) | `{CD: 1}` | `{PID, C}` |
| `laa` (`C2SLeaveAreaVO`) | `{}` | An empty payload, `res` 0 |

`packages/bot-core/protocols.js` sends `joa` (`C2SJoinOpenAllianceVO`) in `clientJoinArea` and waits for the `jaa` reply. The trace shows the client sending `jaa` with the same three fields, so a towers plugin should send `jaa`. The `jaa` reply also arrived with a `fgb` push and three list pushes (`gkl`, `gml`, `gll`) the first time and the second.

Other commands the player sent in the camp, with replies not studied here. `eup {OID, PWR, PO}` upgrades a building and `msb {OID, MST}` skips its build time with `MS5`, `MS4` or `MS2`. `fco {OID, FS}` was sent once on a building. `fuc {CID: 55}` returned `{FUC: 185}`, which reads as the camp's unit capacity (client name `S2C_GET_CAMP_UNIT_CAPACITY`). `hgh` and `klh` read rankings and are not needed to attack.

## Opening Berimond: `fsc`

`fsc { ID, PWR: 0, OC2: 0, SID: 10 }` joins the battle with a camp (`C2SSelectFactionCampVO` in the game client). `ID` is the row of `prebuiltcastles`, `PWR` 1 pays with rubies and `OC2` 1 asks for the premium camp. The bot sends 0 for both. The main castle in the Great Empire pays, at level 15 or higher:

| `ID` | Camp | Price |
|---|---|---|
| 1 | Simple | 900 wood, 900 stone |
| 2 | Veterans | 9,000 wood, 9,000 stone |
| 3 | Warlords | 49,000 rubies, never sent |

The game pushes `fjf`, whose castle list holds the new camp, and answers `fsc` with result 0 and no payload just after it. Error 353, `FACTION_LAST_MAN_STANDING_ACTIVE`, means nobody can join this event any more. `ID` 1 was sent live once, on 2026-12-22, by an account at level 70. The main castle paid 900 wood and 900 stone, no rubies were spent, and the camp (area type 15) had room for 115 troops (`fuc`). In the same second the balance rose by 5,000 coins and 60 rubies, probably a joining gift. `ID` 2 and error 353 are read from the client's code and the game data and have not been tried live.

## Moving troops in: `kut` and `msk`

The camp has its own garrison. The player moved troops from the Green kingdom (kingdom 0, castle id masked as 1000001):

```
kut {SCID: <castle>, SKID: 0, TKID: 10, CID: -1, A: [[546, 81], [507, 104]]}
```

`SCID` is the source castle and `SKID` its kingdom, `TKID` the target kingdom. `CID` -1 and `A`, a list of `[unitId, count]`, are as sent (live). The reply is a `kpi` record with `UT: [{KID: 10, RS: 7200, I: [[546,81],[507,104]]}]` and `fki` (live). `UT` is the transfer in flight and `RS` the seconds left, here two hours.

`msk {MST: "MS5", KID: "10", TT: "1"}` skipped it. Both `KID` and `TT` are strings (live). The first reply had `RS` 3598, which is 3600 s skipped plus the 2 s that had passed. The second reply no longer had `UT`, so the troops had arrived (live). So `MS5` skips one hour, and two skips cleared the 7200 s. The same reply shape (`kpi`) arrives as a push after each skip.

`packages/bot-core/protocols.js` already sends `msk` with this shape (`clientSkipResourceTransfer`, `KID` as a string) and reads `kut`, `msk`, `kgt` and `fjf` replies through `skipUnitTransferList`. It has no sender for `kut`. Its unit-transfer helper sends `kgt`, which is a goods transfer (`C2SKingdomGoodsTransferVO`, client). A towers plugin that tops up the camp has to add a `kut` call. `kpi`'s `UL` entry for kingdom 10 read `{KID: 10, U: 1, C: 0}` (live).

## What Lazy Lord's plugin adds

Lazy Lord's plugin attacks these towers from a list the player types, and refills the camp. What its code says about the game, with each fact's source and how far we trust it. "Lazy Lord" means its code or its comments. None of these was seen in our trace unless the row says so. `packages/bot-core/plugins/berimondKingdom.js` and `packages/bot-core/berimondKingdomPlan.js` follow them.

| Fact | Source | Confidence |
|---|---|---|
| Event 3 is the Berimond Kingdom event. The player's points in it are `pep {EID: 3}` `OP[0]`, pushed when they change and answered when asked with `pep {EID: 3}` | Lazy Lord, and live for the push (see "Faction points and sides") | high |
| `ssi {TX, TY, KID: 10}` looks at a tower. `INVALID_POSITION` (6) means nothing stands there: the tower was destroyed, or the position was never a tower | Lazy Lord; the request is live | medium |
| A look that fails some other way is no refusal. Lazy Lord looks again after 2 minutes, then 4, and drops the tower at the third failure in a row | Lazy Lord's own choice | not a game fact |
| The tower's level is `AI[7]`, `extraData[4]`. Lazy Lord matched it to a tower where the game showed 111 soldiers on a flank with a +73.6% bonus: level 87 gives 64 a flank, and 64 x 1.736 is 111 | Lazy Lord, one sample | medium |
| A side holds at most 52 soldiers on a flank and 156 in the middle when the numbers are typed | Lazy Lord | medium |
| A side holds 30 tools on a flank and 40 in the middle against levels 50 to 68, and 40 and 50 from level 69. The legend skill for more flank tools counts only against real players and alien or collector castles, never a tower (its owner is -410) | Client code, `CombatConst.getTotalAmountTools` and `CastleAttackWaveVO` | high for the formula; that the tower's level is `AI[7]` is medium |
| A side set to the maximum holds what the game allows the commander: attackers are 5 x level + 8, at most 260, and 320 from level 70. A flank takes 20% of them, rounded up, and the middle the rest. The commander's flank and front bonuses raise each side, rounded down. The camp's castle bonuses (`AE` in the `aci` reply) count too | Lazy Lord; the same formula as `getMaxAttackers` in `plugins/attack/attack.js` | medium |
| The first wave needs at least 32 soldiers | Lazy Lord's settings editor | low (why 32 is not stated) |
| `aci {TX, TY, SX, SY, KID: 10}` opens the attack screen from the camp. Its reply is matched on `gaa.AI[1]` and `gaa.AI[2]`. `INVALID_AREA` (203) means the tower is gone | Lazy Lord; the request is live | medium for `INVALID_AREA` |
| `cra` against a tower carries `AV: 1` and a courtyard `RW` of 8 slots, and its reply is matched on `AAM.M.KID == 10` and `AAM.M.TA[1..2]` | Live (`cra_1`, `cra_2`), and Lazy Lord | high |
| An attack the game refuses means the tower should not be tried again, except `MISSING_UNITS`, `ATTACK_TOO_MANY_UNITS` and `WONT_REACH_IN_TIME`. Lazy Lord stops after two refusals in a row | Lazy Lord's own choice | not a game fact |
| `TOO_MANY_TOOLS` (240), `ATTACK_TOO_MANY_UNITS` (313) or `ATTACK_TOO_MANY_UNIT_TYPES` (467): the attack goes again smaller, up to 4 times, and the size the game takes is kept for a day (`attackRoom.js`, every attack module). 467 has not been seen live, and what it counts is a guess | The bot's own choice | not a game fact |
| `WONT_REACH_IN_TIME` (315) means the event ends before the attack lands | Lazy Lord | medium |
| `fuc {CID}` returns `{FUC}`, the camp's free places. It counts troops out on attacks and follows camp upgrades. `CID` is the camp's id, which is new each event (Lazy Lord saw 120 and then 41). `INVALID_AREA` means the id is wrong | Lazy Lord; one reply is live (`{FUC: 185}` for camp 55) | medium |
| A `kut` with tools and no soldier is refused with `MOVEMENT_HAS_NO_UNITS` (100), so the bot sends one soldier with them | Inferred: `tut` does the same ([blade-coast.md](blade-coast.md)), and one account was refused on each try on 23 Dec 2026 while it was short of tools and troops | medium |
| A refill is `kut` from the main castle, then `msk` with `TT` 1 to skip its trip (see "Moving troops in") | Live, and Lazy Lord | high |
| Two army starts (`cra`, `kut`) too close together can get the connection closed with `CANT_START_NEW_ARMIES`. Lazy Lord keeps 3.5 to 6 seconds between them | Lazy Lord | medium |
| The bot's count of the main castle lags behind attacks that left it, and a `kut` built on it was refused with `MISSING_UNITS` (Lazy Lord, 26 Nov 2026). Lazy Lord asks for `dcl` right before a `kut`, and after troops come home to the camp | Lazy Lord | medium |
| A refill that fails, or finds too few troops at home, waits 2 minutes, then 3 minutes each time (up to 30 until 2026-12-27) | Lazy Lord's own choice | not a game fact |
| Each event has a new camp and new towers. Lazy Lord forgets everything at each event's start and switches the plugin off when the event ends | Lazy Lord | medium |

## What a towers plugin needs

1. **Find a tower.** Send `fnt {}`. Read `X`, `Y` and the `gaa.AI[0]` record. Skip the tower if `AI[3]` is the player's own side. Which sign that is, see "Sides".
2. **Spy it.** Send `csm` from camp 55 with all spies and `KID` 10. Optionally `ssi` first for `AS`. Wait about 1 s for the spies to land.
3. **Read the defence.** Send `aci` with the camp's coordinates as `SX`, `SY`. Read `S` for the defenders and `gui.I` for the camp's units and tools. `AS` equals the seconds since the spy and so doubles as a freshness check.
4. **Attack from the camp.** Send `cra` with `SX`, `SY` of the camp, `KID` 10 and a preset's waves. Expect `TT` 88 s and a landing push of `ufp`, `pep` and `gaa`.
5. **Measure the result.** On the landing, read `ufp.CFP` and the `pep` push for `EID` 3. The rise in `OP` (4,965 for one hit) is the faction points of the hit. A hit that adds nothing would show as no change. That case was not captured.
6. **Keep the camp stocked.** `aci`'s `gui.I` is the camp's own inventory. When units run low, send `kut` from the Green castle and `msk` to skip the 2 h. Tools are consumed per attack (`cra`'s `T` lists), so a tool shortage needs a transfer too.

Cases the trace did not show:

- What `fnt` returns when no tower is left. `err.json` has `205 NO_MORE_TOWERS` and `1009 TOWER_DEPLETED`, which are the likely replies (inferred from the names alone).
- Where the tower's level comes from. `AI[7]` (55) and `ssu`'s `DL` (55) are candidates, but the camp id is also 55. Lazy Lord reads `AI[7]` as the level (see below).
- The side mapping from `FID` to -410 and -411, and what a player of the other side is shown by `fnt`.
- How the defence `S` scales with the tower, and how many towers one account can hit or how often (a cooldown). The same tower was attacked again 117 s after the first landing.
- The failure replies of `cra`, `aci` and `csm` against a tower, such as a tower under attack by someone else.
- What a lost attack looks like in `ufp` and `pep`.
- The units a general may carry here, and the `gas` presets' own limits in a faction kingdom.

## Evidence and confidence

| Fact | Confidence | Confirm with |
|---|---|---|
| `fnt` takes `{}` and returns `X`, `Y`, `gaa` | high | |
| The tower record's indices 0 to 3 | high | |
| `AI[6]` is seconds since the spies landed, and expires between 42 and 109 s | medium | Log `AI[6]` at 30 s steps after a spy |
| `AI[7]`, `AI[9]` and `ssu`'s `DL`, `SPC` pair up | medium | Compare two towers' `ssu` replies |
| `AI[8]` falls slowly with time | low | Log it at a minute step with no attack |
| `AI[5]` lists towers that must fall first | high | |
| `ssi` and `csm` fields and replies | high | |
| `aci` keys, `S` and `B` | high for presence, low for what each `S` list is | One `aci` on a tower with a known defence |
| `HAWL` is an attack wave limit | low | `cra` with more waves than 4 |
| `cra` request and reply fields | high | |
| An attack takes 88 s from the camp to this tower | high for this tower | A tower at another distance |
| Tools and losses come out of the camp's inventory | high | |
| Event 3 is the Berimond kingdom's point event, and `ufp.CFP` and `pep.OP` rise together | medium, from one hit | Log the rise of a first hit |
| `gfp` is the two factions' totals | low | Log `gfp` before and after a hit that wins |
| `FID` 1 is the red side | low | A second account, on the other side |
| `kut` request and reply, `msk` skips 3600 s per `MS5` | high | |
| `packages/bot-core/protocols.js` has no `kut` sender and sends `joa` where the client sent `jaa` | high (read from the code) | |
| `fnt` replies `NO_MORE_TOWERS` when none is left | low | Attack until no tower is free |
| The tower's level source | medium: Lazy Lord reads `AI[7]`, one sample | `ssu` on towers of different `AI[7]`, and the most soldiers the attack screen allows |
| `fuc {CID}` returns the camp's free places | medium | One `fuc` before and after a `kut` |
| `ssi` answers `INVALID_POSITION` for a destroyed tower | medium (Lazy Lord) | A look after a tower falls |
| `aci` answers `INVALID_AREA` for a tower that is gone | medium (Lazy Lord) | An attack screen on a tower that just fell |

## Troops that eat mead desert the camp

A new camp holds no mead and makes none (`dcl`: `MEAD` 0, `DMEAD` 0). On 2026-12-23, 115 Mead Rangers (unit 216, `meadSupply` 2) landed there at 20:51:48Z. An `aci` at 20:55:53Z still showed 115. At 20:57:53Z the game pushed `sne` with a message of type 70 and the text `115+<camp>+10+193+15+MEAD`, and `fuc` said 115 places were free again. The text reads as the units lost, the area's name, kingdom, id and type, and what ran out. 

Asking for the castle list (`dcl`) seems to be what makes the game settle it. Both desertions seen live came in the same reply as the bot's own `dcl`, and rangers stayed at least 19 minutes in a session that sent none. The second one took 98 units, 78 of them on a march: the game pushed `mrm` for that attack 12 seconds after it left. The bot asks for `dcl` after every trip home to the camp and before every transfer.
