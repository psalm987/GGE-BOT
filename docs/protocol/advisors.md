# Attack advisors: `aa`, `aao` and the advisor `cra`

An attack advisor repeats one attack for the player on the server. The player activates the advisor for an event, opens a camp or tower, picks **Advisor attack** on the attack screen with a repeat count, and sends the attack once. The server then sends the same army again and again until the count runs out, the army loses, or the player cancels. There are four advisors: Nomad camps, Samurai camps, Berimond Kingdom towers and Robber Barons. This page covers the first three; the Baron advisor is a subscription and works differently.

The Berimond advisor was recorded live on 2026-12-23 (server `EmpireEx_26`): activation, a run of 2, a run of 5 that ran out of troops after 3, and a cancelled run of 5. Facts from it are marked **live**. The Nomad and Samurai advisors have not been recorded in use. The bot's support for them (`packages/bot-core/advisor.js`) is inferred from the client's code and from the event entries below.

Every other fact on this page was read from the client as text (build `Game.bundle.0a573a85e2a663c5b880.js`, `ggs.dll.1f38cd64732e9519fb9d.js` and `items_v790.09.json`, fetched 2026-12-06). The table at the end gives each fact its source and confidence. To read the code at an offset, run `tools/protocol/ctx.py` with a pattern from the cited line.

## The advisor types

| `AAT` | Advisor | Event | Target area type | Token currency |
|---|---|---|---|---|
| 1 | Nomad | 72 (Nomad Invasion, alliance) | Nomad camp | `NAT` (77, NomadAdvisorToken) |
| 2 | Samurai | 80 (Samurai Invasion) | Samurai camp | `SAT` (78, SamuraiAdvisorToken) |
| 3 | Berimond | 3 (Battle for Berimond) | Faction tower | `BERAT` (90, BerimondAdvisorToken) |
| 4 | Baron | none | Robber Baron tower | `BAT` (79, BaronAdvisorToken), by subscription |

`AFT` (76, AdvisorFreeToken) is the universal token that any of the three event advisors accepts. The account's tokens arrive in `sce` like any other currency, so `protocols.js` keeps them as `resources.nomadAdvisorToken`, `samuraiAdvisorToken`, `berimondAdvisorToken` and `advisorFreeToken`.

## Whether the advisor is offered and active

Each event entry of `sei.E[]` carries three advisor fields at its top level:

| Field | Meaning |
|---|---|
| `AAA` | 1 when the advisor is active for this event |
| `AAF` | 1 when activating it is free for this event |
| `ACI` | The currency id that activation spends. 0 means the event offers no advisor |

The client offers the advisor only when the event is active and `ACI` is above 0 (`getAdvisorTypeByEventID`). The Nomad, Samurai and Berimond event classes all read the same three keys.

**Live:** event 3 had `ACI` 90, `AAF` 0 and `AAA` 0 before activation, and `AAA` 1 in the next `sei`. `AAA` was still 1 after a new login, so the advisor stays active for the event.

**Live, before activation:** event 80 (Samurai) had `ACI` 78, `AAF` 0 and `AAA` 0 in the trace of 2026-11-21, and event 72 (Nomad) had `ACI` 77, `AAF` 0 and `AAA` 0 in the trace of 2026-11-22. So both events offer their advisor for their own token, as Berimond does.

## Activate: `aa`

```json
{"AAT": 1}
```

`aa` has one field, the advisor type. **Live:** the server pushed `sce [["BERAT",0]]`, one token fewer than the 1 held, and answered `aa` with result 0 and `{"AAT":3}`. So Berimond activation costs one token. The next `sei` showed `AAA` 1.

The token count is in the currency list of `gbd` at login (`["BERAT",1]`) and in each later `sce`.

Which token the server takes when both the event token and `AFT` are held is unknown. CitadelOps tells its users that "the game chooses the eligible token".

## The overview: `aao`

```json
{"AAT": 1}
```

The reply describes the player's advisor attacks of that type:

| Field | Meaning |
|---|---|
| `AAT` | The advisor type |
| `C` | The commanders running advisor attacks |
| `G` | Loot gained, as a collectable list |
| `GP` | Gallantry points gained (Berimond); 0 when absent |
| `L` | Loot lost, as a collectable list |
| `LU` | Units lost |
| `LT` | Tools lost |
| `W` | Wins |
| `D` | Defeats |
| `P` | Attacks that were never sent or were cancelled |

**Live:** the totals cover the whole event, not one run. `C` stays 1 between the repeats of a run and is 0 once the army of the last one is home. `L` grows when each attack starts, `W`, `GP` and `LU` when it lands, and `G` when the army is home. `LU` counts wounded troops too: it said 72 while 94 of 115 troops were left and 20 were in the hospital.

## The advisor attack: `cra` with `AAT`, `AAC` and `AASM`

An advisor attack is an ordinary `cra` that carries three more fields, which the client adds in `C2SCreateArmyAttackMovementAdvisorVO.setAdvisor`:

| Field | Meaning |
|---|---|
| `AAT` | The advisor type, taken from the target's area type |
| `AAC` | How many attacks to send. The picker allows 2 to 9,999 and starts at 2 |
| `AASM` | 1 to send a battle report for every attack. The switch starts on, turns off by itself when the count goes above 25, and turns on again when it comes back to 25 or less |

The regular attack button calls the same `setAdvisor` with `AAT` from the area type, `AAC` 0 and `AASM` 0. So a plain attack on a camp or tower may carry `AAT` with a count of 0. A plain attack on a tower captured on 2026-11-26 carried none of the three fields, and the game took it.

**Live:** the player sends one `cra`. The server starts every repeat itself and pushes a `cra` reply for it with result 0, which no request asked for. With the coin horse (`HBW` 1021) the trip out took 99 s and the trip home 20 s, and the next repeat left within a second of the army coming home. Each repeat costs the same coins, taken when it starts. The server refills the army from the camp's reserve, so a repeat sends the full army again while the camp has the troops. No time skip was spent on these repeats.

## Advisor movements

A movement in `gam` and the movement pushes carries:

| Field | Meaning |
|---|---|
| `AAT` | The advisor type |
| `AAC` | The attacks the chain was asked for |
| `AAN` | The number of this attack in the chain |
| `AAL` | 1 on the last attack of the chain |

**Live:** the fields are in `UM`, on the trip out (`cra`) and on the trip home (`cat`) alike. Each repeat, and each trip, has a new `MID`. `AAL` is 0 on every attack but the last.

A commander is therefore busy until its movement with `AAL` 1 has come home. A run can also end after a trip home with `AAL` 0, when the server can't send the next repeat.

The bot's own advisor `cra` was accepted live on 2026-12-23 with four waves, and the server sent the second attack of 2 by itself.

## When a run stops early

The army of a repeat can also desert on its way, for lack of mead: see [berimond-kingdom.md](berimond-kingdom.md#troops-that-eat-mead-desert-the-camp).

**Live:** a run of 5 had 70 troops left for an army of 75 after its third attack. At the moment the army came home the server sent no `cra`. It pushed `sne` with a message of type 120 and the text `3+0+4`, and `aao.P` grew by 2, the attacks left. The first number is probably `AAT` and the last the failure code below (4, not enough units or tools). Only this one example was seen.

## Cancel the rest of a chain: `mcm`

```json
{"MID": 123456}
```

The overview's cancel dialog sends one `mcm` (`C2SCancelMovementVO`) for each movement of the chain. The dialog asks "cancel all" when the chain has more than one movement.

**Live:** `MID` must be the movement on its way now. The id of an earlier repeat is refused with 108 (`UNKNOWN_MOVEMENT`) and the run goes on. With the right id the reply is result 0 and `A` holds the same `MID` turned home: `D` 1, `AAL` 1 and the troops in `A.A`. The army turns back without a fight, the rest of the run is dropped, and `aao.P` grows by the whole rest, the cancelled attack included (5 for attack 1 of 5). The coins of the cancelled attack are not returned.

The game's own cancel dialog keeps the id from when it opened. Left open into the next repeat, it sends the old id and gets 108.

## Failure codes

`AttackAdvisorConst` names the failures an advisor attack can meet:

| Code | Meaning |
|---|---|
| 0 | Generic |
| 1 | Not enough coins |
| 2 | Not enough rubies |
| 3 | Not enough pegasus tickets (travel feathers) |
| 4 | Not enough units or tools |
| 5 | Not enough time skips |

Code 4 was seen in an `sne` message ([above](#when-a-run-stops-early)). The others have not been seen.

## Still unknown

1. Which token goes when the event token and `AFT` are both held.
2. What a lost attack looks like: whether a trip home follows, and with which `AAL`.
3. The messages for too few coins, rubies, feathers or time skips.
4. Whether the Nomad and Samurai advisors behave the same. Their camps start a wait after some hits, which Berimond towers did not in the traces. The server may skip it with the player's time skips (failure code 5) or wait it out. The bot allows for both: when the next attack is a minute late it asks `aao`, and it keeps the camp and the commander while `C` counts the run.
5. How buying a token looks. It costs real money.
6. Whether the server takes a second run on a camp that already has one. The client code read for this page has no check against it. The bot starts up to **Commanders in advisor runs on each camp** runs (2 by default), and when the game refuses one it leaves that camp alone for 5 minutes and keeps the runs under way.

## Sources

| Fact | Source | Confidence |
|---|---|---|
| The types 1–4 and the failure codes | `AttackAdvisorConst`, D@2509468 | High |
| `AAA`, `AAF`, `ACI` and the other advisor keys | `CommKeys`, D@2562070 | High |
| The three fields in each `sei` event entry | `FactionEventVO.parseData` G@974664, `SamuraiInvasionEventVO` G@6520005, `AllianceNomadInvasionEventVO` G@13394715, `parse_SEI` G@15685827 | High |
| An advisor is offered only with `ACI` above 0 | `AdvisorAttackHelper.getAdvisorTypeByEventID`, G@783644 | High |
| The target area type picks `AAT` | `AdvisorAttackHelper.getAdvisorTypeByAreaType`, G@783180 | High |
| `aa {AAT}` | `C2SActivateAttackAdvisorVO`, G@11928865; reply `AACommand`, G@14176345 | High; Berimond live |
| `aao {AAT}` and its reply fields | `C2SAdvisorAttackOverviewVO` G@12377798, `AdvisorAttackOverviewVO.parseServerData` G@7153079 | High; Berimond live |
| `AAC`, `AASM` and `AAT` on `cra` | `C2SCreateArmyAttackMovementAdvisorVO`, G@15072173 | High |
| The 2–9,999 picker and the 25-report switch | `AttackDialogAdvisorAttackComponent`, G@11931464 and G@11934471 | High |
| `AAT`, `AAC`, `AAN`, `AAL` on movements | `BasicMapmovementVO.loadFromParamObject`, G@2063591 | High |
| `mcm {MID}` for each chain movement | `AdvisorAttackOverviewCancelDialog` G@2653400, `C2SCancelMovementVO` G@3991291 | High; Berimond live |
| The token currencies | `currencies` in `items_v790.09.json` | High |
| Everything marked live | Recorder traces `gge-trace-20261223-185041-4d0094` and `gge-trace-20261223-191725-8ab3f1`, kept outside the repo | High for Berimond, one account |
