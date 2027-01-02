# Stationing, gates and protection

Stationing sends your troops to defend an alliance member's castle and keeps them there for a set number of hours. Auto Station needs it to move troops out of a castle before an attack lands. This page also covers recalling troops, opening the gates and the protection fields that decide where troops can safely go.

## Station troops

`cds` (`C2SCreateDefenceSupportMovementVO`, G@14793558). The client builds it in `CastleAttackData.sendSupport` and sends the fields in this order:

| Field | Value | Compared with `cra` |
|---|---|---|
| `SID` | The source castle's object id | `cra` sends `SX`, `SY` |
| `TX`, `TY` | The target castle | The same |
| `LID` | The commander | The same |
| `WT` | Hours to stay, 1 to 99 | `cra` sends 0 |
| `HBW` | The horse `wodID`, or -1 with a feather | The same |
| `BPC` | Premium commander | The same |
| `PTT` | 1 to use a feather (pegasus ticket) | The same |
| `SD` | Slow-down | The same |
| `A` | A flat list of `[wodID, amount]`, with no waves | `cra` sends waves |

### Kingdom

`cds` names no kingdom. The game looks for `TX`, `TY` in the kingdom of the castle the player is in, not in the kingdom of `SID`. Live on India 1 (2026-12-08), the same `cds` from a Burning Sands castle to a Burning Sands castle got `INVALID_POSITION` (6) while the player was in the Great Empire main castle, and `NOT_IN_SAME_ALLIANCE` (123) once the player was in the Sands castle. Auto Station sends each `cds` inside `setCastle(castle, ...)`, so the player is in the source castle first ([castle-state.md](castle-state.md)). When the game won't let the player in, no `cds` goes out and the log says the troops stay home (`stationNoJoin`).

### Cost

Stationing is free for up to 12 hours. The free time is 24 hours when the target is occupied and 72 hours for a capital or metropolis. Each hour past that costs 275 rubies (`getSupportDurationCostC2`, D@2682411, constants at D@2685769 to D@2685962).

### Reply

`{gcu, O, A}`, where `A` is the new movement (`CDSCommand`, G@14217710).

### Who you can support

A castle that is not yours and whose owner is in your alliance (`CastleMapobjectVO.canBeSupported`, G@2317177). An outpost has its own rule (G@2305223). It must belong to a player and be held by you or an alliance member.

### Fixed destinations

Auto Station checks each row of `stationFixedDestinations` against that rule before any attack: when the bot starts, when a settings change touches the rows or the destination choice, and when `gal` names the alliance. It reads the map once per row, as a `gaa` of the 7 by 7 square around it (`whyNotAt` in `plugins/autoStation.js`), since the game may not answer for a single empty tile ([carts.md](carts.md#check-the-target-gaa)). The tile's `AI` entry is `[type, x, y, castleId, ownerId, ...]` ([pvp.md](pvp.md)) and its owner is in `OI`, with the alliance as `AID`.

| What the read shows | Verdict |
|---|---|
| No area at the tile, or an area that is not a player's castle (types 1, 3, 4, 12, 22) | No player's castle there |
| Your own castle or outpost | Your own castle |
| A castle whose owner's `AID` is not your alliance, or you are in none | Outside your alliance |
| An alliance member's castle | Usable |
| No answer, no owner entry with an `AID`, or your alliance not known yet (no `gal`) | Unknown: the row is kept |

A row with a verdict is skipped, logged once (`stationFixedNoCastle`, `stationFixedOwn`, `stationFixedNotAlliance`) and named in the plugin status with its kingdom (the `kingdom` param, a kingdom id the client shows by name). A kingdom with no row uses the Auto choice. The first army tries the usable rows first, in order, up to `MAX_SENDS` (3) tries. Its first refusal starts the `ain` read of the Auto choice in the background, so no row's `cds` waits for it. When every try so far was refused, the army gets one more try, at the nearest protected alliance castle from that read that no try asked yet. The bot waits for the read only until the last try's deadline (`LAST_TRY_MS` before the landing) and makes no Auto try after it. A kingdom with no usable row uses the Auto choice as Auto mode does, with up to `MAX_SENDS` tries. Both fallbacks run only when they leave enough commanders for the other castles Auto Station watches (`maySpareForFallback`). After the commander the army uses (the castle's own, or one it would claim), `reserveForOthers` more must stay free (`freeCommanderCount`). A commander an attack plugin holds unsent does not count, because the attack may send it before the other castle's troops leave. A claim takes a free commander before a held one, so the army's own comes out of the free ones too. That reserve is the most armies any other watched castle makes (`setsFor`, one per 10 troop types it would move now), at least one, plus one for each other castle under attack that has none yet, since the biggest covers only one of them. A commander held for another castle under attack does not count as free. All of them count against `stationMaxCommanders`, so a limit no larger than the reserve turns both fallbacks off. `sendSets` checks the rule before every army bound for the fallback (the Auto try, each later army that follows it, and each army of a kingdom with no usable row) and again in `pick` when its turn comes, so a commander taken during the `ain` read or the wait for the turn is seen. Such an army waits for no commander to come home. A later army refused with `LORD_IS_USED` at the Auto castle tries one other commander there, within `MAX_SENDS_LATER`, as at a row. Without them the bot skips the Auto try, a later army stays home (`noCommander`), and a kingdom with no usable row gets no destination (`stationNoDestination`) when the check before its `ain` read fails. The reserve counts each castle's armies as its troops stand when the check runs, so two castles attacked after the fallback, or a castle whose troops grew past another set of 10 types, can still find too few commanders and keep the rest home. An attack plugin can also take a free commander after the check, so in rare cases a castle attacked later still finds too few. Auto mode has no such rule. A refused try leaves the soldiers home, so the gates stay shut after it (`stationGateTroopsHome`) and the extra try costs the gate fallback nothing. A destination that refused the first army (for any reason but `LORD_IS_USED`), or was full for a later one, is not asked again in that run of `sendSets`, by a fixed row or by the Auto choice. A later evacuation of the same castle starts with every destination again, since a full castle may have room by then. With nothing left it logs `stationAllRefused` once. `station` passes every refusal of `cds` to `waitForResult` as handled and keeps it on the Problems list (`keepOnProblems`), so the connection logs no raw `cdsINVALID_POSITION` beside the plain `stationRefused` line, and the Problems list reads "Stationing troops was refused because ...". A refused `gaa` of the check goes to the Problems list as "A look at the map", put down to `protocols` (Game messages), since `getAreaInfo` sends it from its own queue.

The client can send `sdi {TX, TY, SX, SY}` (`C2SSupportDefenceInfoVO`, G@8369567) before `cds`. The reply has the source castle id (`SCID`), the target (`gaa`), your inventory (`gui`) and the unit limits for the yard and wall (`UYL`, `AUYL`, `UWL`).

### Supporting drops your own protection

Sending support from a castle while you have beginner or peace protection removes your protection. The client warns first: "If you start supporting another player, you will lose your attack protection." (`dialog_supportWithNoobProtection`, `ButtonSupportDefenceComponent.onClick`, G@5374329). In Berimond the same warning applies to beginner and faction protection.

## List stationed troops

A stationed army is a `gam` movement with `M.T == 1` (`MOVEMENTTYPE_DEFENCE`, G@146569), `M.OID` equal to your player id, and `M.PT >= M.TT`. `UM.TWD` is the total station time and `UM.PWD` the time passed, both in seconds (G@2362591). `protocols.js` turns every `gam` movement into a `Movement`, so a stationed army is a `Movement` with `type == 1`.

## Recall troops

`mcm {MID}` (`C2SCancelMovementVO`, G@3921158), where `MID` is the movement's `M.MID`. The reply `{A}` is the same movement turned into a return march (`MCMCommand`, G@14224130).

Auto Station sends `mcm` once the battle report of each attack that landed on the castle has come, or 60 s after the last landing without one ([battle-reports.md](battle-reports.md#what-auto-station-does-with-it)). With the option `stationRecallAfterReport` off (it is on by default), no report calls anything home: `mcm` goes out 60 s after the last landing or call-off. The option is read at each decision, and a settings change re-plans the recall of troops already away. It calls the armies one at a time, 1 to 4 s apart, and stops while a new attack on the castle is on its way. A refused `mcm` is sent once more 1.5 to 3 s later, while the army is still listed as stationed and no attack is on its way. An `mcm` with no answer is not sent again in that run, since it may have gone through.

A stationed commander stays busy in the commander pool from the `cds` until its march home ends, whatever the movement list shows. The bot's list ends a station at its arrival when the `cds` reply gives no stay (`UM.TWD`), and a commander with no listed march once counted as home 60 s after one more trip. Auto Station now tells the pool at each accepted `cds` that the commander is stationed (`commanderStationed` in `plugins/commander.js`) and when its army is home at the latest: after the stay (`stationHours`) and the trip there and back. Only the end of its march home frees it sooner. A station found again after a restart is held the same way.

The reply's `TT` minus `PT` is how long the march home takes, and the march it carries joins the movement list. A reply with no march makes Auto Station ask for the movement list (`gam`). If that shows no march home either, nothing says when the army is home: its commander stays busy, and counts against the limit, until the march's end is announced or the stay would have run out. 1 s after the march home ends Auto Station reads the castle list (`dcl`). When a new attack on the castle is on its way and the troops can leave before it lands, they leave again then, not when the bot counts the march over 10 s later (`MOVEMENT_DONE_AFTER_MS` in `protocols.js`). If the commander that led them home is still on that march, Auto Station waits for it and asks for the movement list (`gam`) 6.5 s after the march ends. The game freed the commander about 6 s after the march ended in Lazy Lord's one capture, and a list without the march frees it at once.

A recall reply carries no commander when the bot no longer lists the station. The bot's list ends a station at its arrival when the `cds` reply gives no stay (`UM.TWD`). Auto Station then gives the march home the army's commander, so that commander is freed the same way as above, never 1 s after the march ends. A later `gam` that lists the march without `UM.L` keeps that commander on it (`newMovement` in `protocols.js`).

The army counts against `stationMaxCommanders` until 1 s after its march home ends, just before the castle list is read. That holds when its castle's threat is over first, as it is once the last army is called home. Its commander stays busy in the commander pool until the march is over in the movement list, so no `cds` names it while the game still holds it. The castle's claim takes a free commander, or waits for one and gets the one that led the troops home once the pool frees it. So for up to about 6 s after the march ends, the game can hold that commander while a free one leads the troops out: one more commander is busy in the game than the limit, but never more commanders are away with troops than the limit. A castle the limit left without a commander waits for an army Auto Station called home whose march ends `GAME_FREES_AFTER_MS` (6.5 s) before the castle's last try, and claims a commander when that march ends (log `stationWaitingForRoom`).

The troops leave again only if `mayEvacuateAgain` holds: now plus `MIN_REACTION_MS` (5 s) is before the first landing minus `LAST_TRY_MS` (2 s). Seen home at the 1 s read, they leave in time for an attack that lands more than 8 s after the march ends. An attack that lands 0 to 8 s after it finds them home. The number of commanders makes no difference, because the 1 s read and the 5 s and 2 s margins set the gap, not the commander. The stand-in lanes measured troops home for landings 0.5 to 8 s after the march ended, with one or two commanders, and gone from 9 s. With `stationMaxCommanders` at 2, two armies away and two or three commanders, they were home at 6 and 8 s and gone from 9 s to 90 s.

The report recall moves that gap about a minute earlier. An attack seen after the early recall that lands 0 to 8 s after the troops get home finds them home, while a 60 s recall would still have them away. The code before the report recall had the mirror case after its later recall. It moved troops out again only on the march's end event, 10 s after the march ended, plus `MIN_REACTION_MS`, so an attack that landed up to at least 18 s after they got home found them home. With `stationRecallAfterReport` off the recall comes at that later time, and the gap after it is the same 8 s.

Auto Station keeps the march ids of the armies it stationed in the plugin's memory, until the game accepts the recall. After a restart it asks for the movement list (`gam`) and takes back the ones still listed as its stations (`M.T == 1`, its own `OID`). It calls them home 60 s later, or keeps them away as an earlier evacuation's while an attack on the castle is on its way. A station whose recall was refused twice or got no answer stays in memory, so the next restart calls it home if the game still lists it. A recall that went through turned the station into a march home (`M.T == 2`), which is not taken back. When the movement list does not come, the memory is kept as it was for the restart after that.

`sti` and `cat` move troops only between your own castles.

## Attacks from a castle under attack

Auto Station sets one guard per castle (`castleLock.js`), and the attack engine asks it before every look, screen and send:

| Guard | When | An attack is refused (`CASTLE_LOCKED`) |
|---|---|---|
| `home` | An attack is on its way and the troops have not left | When it would come home between 15 s before the troops leave and 15 s after the last landing. An unknown trip is allowed. |
| `moving` | From 30 s before the troops leave until every army is out, and for the whole stay of a maintenance station | Always |
| `away` | The troops are out, until they are called home | When no soldier is to spare, or it would come home sooner than 15 s after the last landing. An unknown trip is refused. |

A trip is twice the distance times the slowest and fastest pace of the last 20 marches sent in that kingdom, kept in memory only. While the guard is `away`, the soldiers Auto Station would not move (`stationReserve`, or defence troops with "Attack troops only") are taken off the castle's unit count while an attack is planned. An army planned before the troops moved out is not sent after it.

When another attack is still on its way, the troops are called home anyway if the march home, 30 minutes there (`MIN_HOME_MS`) and leaving again all fit before it lands. The rest of the attacks then start a new threat, so the owner is told of the next one.

## Open the gates

`mos` (`C2SOpenGateStartVO`, G@5537195):

| Field | Value |
|---|---|
| `CID` | The castle id |
| `KID` | The kingdom |
| `CD` | 0 for 6 hours, 1 for 12 hours, -1 to cancel |

The reply is `{gcu, CID, KID, RPT}`, where `RPT` is the open-gate time left in seconds (`MOSCommand`, G@14164218). Error 2 (`INVALID_PARAMETER_VALUE`) means a protection mode is active.

### Cost

`getOpenGateCosts` (D@2643873) gives the ruby cost before discounts:

`10 * round(base[CD] * n^(1.1 + n/10) / 10)`, with `base = [450, 700]` and `n = min(9, OGC + 1)`.

| `OGC` | 6 hours | 12 hours |
|---|---|---|
| 0 | 450 | 700 |
| 1 | 1,110 | 1,720 |
| 2 | 2,090 | 3,260 |
| 4 | 5,910 | 9,190 |
| 8 or more | 36,450 | 56,700 |

`cost-tables.json` in the fixtures has every row. `getFinalCostsC2` applies discounts on top.

### Counters

Each castle in the castle list (`dcl`, `gcl`) carries `OGC`, the open-gate count, and `OGT`, the open-gate time left (G@1683898). The client adds 1 to `OGC` whenever a `mos` reply has `RPT > 0` (`parse_MOS`, G@1267535). The game's Open gate dialog says the price rises each time a castle's gates open over one week and is reset at the start of each week, so `OGC` most likely returns to 0 then.

`protocols.js` keeps `OGT` as `openGateUntil`, the time the gates shut, read as seconds from when the list came. An `OGT` of 0 replaces an older time, so a castle whose gates shut reads as shut. Auto Station also sets `openGateUntil` from the `RPT` of its own `mos` reply.

The worker's read-back snapshot gives each castle's `OGC` and the next opening's cost for 6 and 12 hours (`ReadBackCastle.openGate`). The player's ruby balance is `gcu.C2`, which the status report carries as `gold`. A `C2` of 0 is left out of the report, so a balance of 0 shows as unknown.

### When Auto Station pays

Auto Station opens the gates only when no soldier can be in the castle when the attack lands (`defendersAt` in `plugins/autoStation.js`). It reads a fresh castle list first. Each of these keeps the gates shut:

| Source | Where the bot reads it | Keeps the gates shut when |
|---|---|---|
| Soldiers at home | `AC` and `SHI` in the castle list | Any soldier is there |
| Marches into the castle, ours or an ally's station | `gam` movements | One with soldiers arrives before the landing. A march of ours out of the castle counts at its end, since the way back takes an unknown time |
| A kingdom transfer into the castle | `kpi.UT` ([troop-transfer.md](troop-transfer.md)), stamped with the time it came, since `RS` never counts down | It carries soldiers and lands before the attack, or Troop transfer may skip it: the plugin is on with time skips, not only logging, and has a rule into the castle's kingdom. One that landed more than 10 seconds before the castle list was read is in that list already |
| The barracks (`spl` LID 0) | `spl0` of the join the bot makes just before paying, or the `spl` of a later `bup` reply (`castleQueue`) | The order in production finishes before the landing, or alliance help may finish it (below). Queued orders start after it |
| The hospital (`spl` LID 2) | `spl2` of that join, or the `spl` of a later `hru` reply | A healing batch (`PIDL` slot) finishes before the landing, or alliance help may finish it (below) |
| Units on the road | `TU` in the castle list or `gui` | It holds more soldiers than the castle's own marches and the transfer the bot sees |

Before paying, Auto Station joins the castle (`jca`) inside `setCastle`, so no other plugin orders there meanwhile. It joins even when the player is in the castle already. It waits 1.5 to 3 seconds, reads the castle list and decides on the lists that join showed. A `bup` or `hru` reply names no castle, but its `spl` is the list after the order in the castle the player is in, so `protocols.js` keeps it as that castle's newest list. Before the join, the bot checks everything else first, so a castle whose troops are home, or whose newest list shows soldiers finishing in time, is not joined.

Alliance help ([alliance-help.md](alliance-help.md)) can finish a batch at any moment, since the game doesn't say how much one helper's press takes off. The bot counts it as possible, and keeps the gates shut over any batch in that list, while an own request of that type (6 recruiting, 2 healing) for the castle is listed and short of `maxHelpersCount` helpers, or was asked and isn't listed yet. It also counts it as possible while the plugin that asks for that help (Recruit and tools, Heal troops) is on, has **Ask the alliance for help** on, has a row for the castle and isn't only logging its orders. Outside an alliance no help comes.

After the join, a list counts as unknown, and keeps the gates shut, when the join did not carry it, when a bare `spl` for that list came after the join (a bare `spl` names no castle, so any castle's counts), or when its shape can't be read. A join that fails keeps the gates shut. A castle list or join that says the castle has no barracks (`B`) or no hospital (`H`) needs no list for it.

`TU` fills the client's `unitInCourse` (`CastleMilitaryData.parse_GUI`). The client's only reader adds it to the castle's own units to count a Berimond camp's auxiliaries against its capacity (`FactionUnitCampBuildingVO.auxiliaryCount`), so `TU` is the castle's units away on the road. It carries no arrival times, so the bot cannot tell whether they are back before the landing. The marches that carry them are `gam` movements with times, which the bot reads first. More soldiers in `TU` than those marches and the transfer carry are on a march the bot can't time, so they may be home in time. Only the castle's own marches count: a march of ours into the castle from another of our castles carries that castle's soldiers, so it counts neither toward `TU` nor as the castle's soldiers away. A march of the castle's with a unit the items file doesn't know keeps the gates shut, since its soldiers can't be counted. An army the game doesn't show counts as no soldiers, which leaves any soldiers on it to the `TU` comparison.

Once Auto Station has paid, or may have paid, for a castle's gates, Recruit and tools orders no soldiers there, Heal troops heals none there, neither asks the alliance for help there, and Troop transfer sends nothing into it, until the attack is over (`gatesPaidFor` in `openGate.js`). Each says so in its status, and the log names the castle. Tools are still ordered.

An account that asks before it spends rubies gets 440 with the price first. Auto Station confirms it once, if it is no higher than the cost it worked out ([kings-market.md](kings-market.md#the-ruby-confirmation)).

When the game accepts a `mos` but its reply has no `RPT`, or never answers it, the gates may or may not be open, and the rubies may be spent. Auto Station tells the owner the gates may be open (`gates_unsure`) and pays for that castle's gates no more until the chosen length, 6 or 12 hours, has passed. When the gates are needed but one opening costs more than the limit (`gates_over_cap`) or more rubies than the account has (`gates_no_rubies`), it tells the owner the price instead.

## Protection fields

`WorldMapOwnerInfoVO.fillFromParamObject` (G@1354360) reads protection from every owner info. `OwnerInfo` in `protocols.js` already parses all three.

| Field | Meaning | `OwnerInfo` property |
|---|---|---|
| `RPT` | Peace time left | `remainingPeaceTime` |
| `RNP` | Beginner protection left | `remainingNoobTime` |
| `FN.PMS`, `FN.PMT` | Berimond faction protection status and end time | `factionID.protectionStatus`, `factionID.protectionTime` |

`uap {KID}` returns your own beginner time in that kingdom as `NS` (`C2SUserAttackProtectionVO`, G@7643639).

Peace is bought with `mps {CD}` (`C2SPeaceModeStartVO`, G@5537647). `CD` 0 to 3 buys 7, 14, 21 or 60 days for 5,000, 7,500, 10,000 or 20,000 rubies (`PEACE_MODE_C2`, D@2640011). `CD: -1` cancels.

## Alliance castles

`ain {AID}` returns the alliance as `A`, with its members in `A.M` (`AllianceInfoVO.parseMemberList`, G@3115173). Each member is an owner info with `OID`, `N`, `L`, `RPT`, `RNP` and `AP`. `AP` is the member's castle list, each entry `[KID, objectId, X, Y, areaType]`. `OwnerInfo` exposes it as `castlePositionList`.

At the alliance level, `A.AP` is the alliance's aqua points, not castle positions.

A castle attackers cannot hit is an `AP` entry in your kingdom whose member has `RPT > 0`. An attack on it fails with error 131, `TARGET_HAS_PEACE`.

## The maintenance warning: `ssd`

`ssd` is `S2C_SERVER_SHUTDOWN`. The client's `SSDCommand` (byte 14171591 of `Game.bundle.0a573a85e2a663c5b880.js`, read on 2026-12-13) reads nothing from the frame. On `ALL_OK` it shows the `servershutdownpremonition_registered_copy` warning, built with the number 60. The operator confirmed on 2026-12-13 that the warning comes 60 minutes before the shutdown, and that troops already on the march are safe through it.

Auto Station's **Station the troops when the game warns of maintenance** option acts on this frame. No live `ssd` has been captured yet.

## Evidence and confidence

| Fact | Confidence | Confirm with |
|---|---|---|
| `cds` fields, order and reply | high | |
| The server accepts `cds` without a prior `sdi` | medium | Station 1 cheap unit with `WT: 1` without `sdi`, then recall it. |
| Free hours and the ruby rate | high | |
| Who can be supported | high on the client | |
| A `gaa` reply's `OI` entry carries the owner's alliance as `AID` | high: on 2026-12-04 (recorder session `20261204-154123-d96c3e`) all 52 owner entries in 5 `gaa` replies carried `AID`. It is `-1` for a player in no alliance. A player in an alliance also has `AN` (the alliance's name) and `AR` (the rank). The test account is in no alliance (`gal.AID` `-1`), so the castle read was another alliance's, not a member's | |
| Your own outpost can't be supported from a castle in its kingdom | high on the client: `OutpostMapobjectVO.canBeSupported` refuses an own outpost while `canBeTroupsSended()`, which holds whenever you have more than one castle in that kingdom (`hasOutpostsInKingdom`). "Held by you" means conquered by you (`isConqueredByMe`) | |
| Supporting drops your own protection | high on the client | |
| Stationed troops are `gam` movements with `M.T == 1` | high | The same station-and-recall check. |
| `mcm` recalls a stationed army | high on the client, medium on the server | The same station-and-recall check. |
| `mos` fields, reply and cost formula | high | Skip: at least 450 rubies. |
| When `OGC` resets | medium: the Open gate dialog says the price resets at the start of each week | Log `OGC` from `dcl` before and after the week turns. |
| `OGT` is seconds left | medium: `RPT` in the `mos` reply is | Log `OGT` from `dcl` while the gates are open. |
| `TU` is the castle's units on the road | medium: the client's only reader (G@15612281 in `Game.bundle.0a573a85e2a663c5b880.js`) | Log `TU` from `dcl` while one march is out, then after it is home. |
| The castle list (`dcl`) carries `TU` | low: `protocols.js` reads it, no capture shows it | The same log. |
| Protection fields | high | |
| `ain` member entries include `AP` | medium | Log one `ain` reply. |
