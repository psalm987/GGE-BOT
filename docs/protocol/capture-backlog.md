# Capture backlog

This page lists the non-seasonal features that still need a live capture before a plugin can be written, and what each capture must contain. It comes from the recorder trace of 2026-11-21 (session `20261121-203724-f52bfe`) and from the client build `Game.bundle.b13ef28e9bb95fa622bd.js` fetched the same day.

The fields below are the order in which each `C2S*VO` constructor assigns them, read from the client as text. A field the client fills from game state is marked "from state". Nothing on this page was sent to the server unless the Captured column says so. To read a class, run `tools/protocol/ctx.py` with its class name.

## Already captured

| Feature | Commands | Where |
|---|---|---|
| Login bonus | `alb {}`, `clb {ID:-1, I:<reward key>, SP:null}` | `packages/bot-core/test/fixtures/protocol/daily-20261121.json` |
| Recruiting and tool production | `bup {LID, WID, AMT, PO, PWR, SK, SID, AID}`, `spl {LID}`, `gui {}` | The same fixture, and [recruit-tools.md](recruit-tools.md) |
| Event wheel spin | `pep {EID}`, `lws {LWET:1}` | The same fixture, and [wheel.md](wheel.md) |
| Resource carts | `rcc {RT}`: 0 wood, 1 stone, 2 food. The reply's `rci.RC` gives each cart's `RS`, the seconds until it is full | `packages/bot-core/test/fixtures/protocol/free-rewards-20270102.json` |
| Mercenary post | `mpe {MID}`: -1 reads the list, and a mission's id starts it or claims it. `S` 0 open, 1 running, 2 done, 3 claimed. `Q` 0 is the free kind, `P` its price, `RD` its seconds left, `NM` the seconds until new missions | The same fixture |
| Repairs | `rbu {OID, PO: -1, PWR: 0}` | The same fixture, and [castle-layout.md](castle-layout.md#repairs) |
| VIP state | the `vip` push and `gbd.vip`: `VP` points, `VRL` highest level reached, `VRS` seconds of VIP left, `UPG` premium commanders used today | [vip-commanders.md](vip-commanders.md) |
| Daily tasks | the `dql` push: `RDQ` open tasks with progress `P`, `FDQ` finished task ids, `RS` milestone rewards | This page, under Daily tasks |
| Spying | `ssi {TX, TY, KID}`, `csm {SID, TX, TY, SC, ST, SE, HBW, KID, PTT, SD}` | `nomad-20261122.json`, and [nomad-khan.md](nomad-khan.md) |
| Castle defence | `dfc`, `dfw`, `dfm`, `dfk` | `khan-20261122.json`, and [nomad-khan.md](nomad-khan.md) |
| Berimond kingdom towers | `fnt {}`, `aci {TX, TY, SX, SY, KID}`, `gfp {}`, `kut {SCID, SKID, TKID, CID, A}`, `msk` for kingdom 10, `cra` from the camp, and the `ufp`, `fgb` and `pep` pushes | `berimond-kingdom.json`, and [berimond-kingdom.md](berimond-kingdom.md) |
| Generals | `gie {}` (reply `{G}`), `gla {LID, GID}` (reply `{gli, GID}`), then `gei {}` | `generals-assign-20261130.json`, and [pvp.md](pvp.md#assign-a-general) |
| Attack screen on a player's main castle | `aci {TX, TY, SX, SY, KID}`, then `gas {}` | `attack-screen-player-20261129.json`, and [pvp.md](pvp.md#the-attack-screen-on-a-players-castle) |
| Defence report | `mmr {MID}` (no reply), then `bls {MID, IM: 0}` | `battle-report-defence-20261130.json`, and [battle-reports.md](battle-reports.md#a-live-defence-report) |

## Needs a capture

Each entry names the cheapest safe action that would capture it. Actions marked "costs rubies" need the owner's approval first.

### Premium (VIP) commanders in an attack

- **Command**: `cra` with `BPC: 1`. The client sends `BPC` from its premium flag (`C2SCreateArmyAttackMovementVO`). The bot always sends 0.
- **Unknown**: the `LID` the client sends for the premium commander, and the `UPG` change in the next `vip` push.
- **Capture**: one attack with a premium commander on an account whose VIP mode is on (level 5 or higher). Without VIP the game asks for rubies instead, so the capture needs a VIP account.

### Login bonus: troops and the special rewards

- **Known from the client**: a troop reward is claimed with the unit's `wodID` as `ID` (`clb {ID:655, I:"U", SP:null}`); every other kind sends `ID: -1`. The two special rewards are claimed with `SP: "ALLI"` or `SP: "VIP"` and come back in entries `[2].ALLI` and `[3].VIP` of that day. The plugin claims troops this way but never the special rewards.
- **Capture**: one day where troops are picked, and, on an account in an alliance or with VIP on, one special reward.

### The classic Wheel of Fortune

- **Known from the client**: `lws {LWET:0}`, event 15, tickets `LWT`, 30 a spin (300 in Pro mode). The plugin leaves it off by default.
- **Capture**: one classic spin, and the classic wheel's `sei` entry, to see whether it carries `PMA` as the event wheel does.

### A filled production queue slot

- **Unknown**: what a queue slot of `spl` holds once an order waits in it, the largest `AMT` one `bup` accepts for troops, and the refusal codes. The plugin only orders when nothing is in production or a slot shows bare (`SI` alone), so an unknown shape costs at most one order.
- **Capture**: queue two small orders of the same list back to back, and read `spl` after each.

### Healing

- **Commands**: `hru {U, A}` (`C2SReviveUnitPackageVO`: `U` the unit `wodID`, `A` the amount). `hfl {KID, AID, HRF}` was captured: `HRF: -1` was answered with `HRF: 1`, and its meaning is unknown.
- **Unknown**: the coin cost in the reply, and whether healing queues like recruiting.
- **Capture**: heal a few units that heal for coins. Some units heal only for rubies (a veteran composite bowman cost 162 rubies each); a plugin must leave those alone.
- **Edge case**: the test account's hospital was full (171 of 171), so new casualties were being lost.

### Resource transfers between castles

- **Commands**: `crm {KID, SID, TX, TY, HBW, G, PTT, SD}` (`C2SCreateMarketMovementVO`: `SID` the source castle, `TX`/`TY` the target, `HBW` the horse or -1 with a feather, `G` the goods, `PTT` 1 with a feather, `SD` slow-down). `cmi {S:1, KID:-1}` reads the market in every kingdom. `gctb {}` lists the transport buildings.
- **Shape of `G`** (from Lazy Lord's source and the client, pending our own capture): `[[code, amount]]` with the goods codes `cmi` uses, such as `[["W", 1000]]`. See [carts.md](carts.md#send-carts-crm).
- **Cart capacity** (from Lazy Lord's source and the client, pending our own capture): 100 per cart plus the capacity boost, effect 90, in %. Bonuses `cmi` doesn't list can add more, so the Send resources by cart plugin learns the load from the carts each send takes. See [carts.md](carts.md#cart-capacity).
- **Capture**: send one cart of food from one castle to another in the same kingdom, and keep the `crm` reply and the way-back push. This confirms both answers above and feeds Castle manager's material transfers. Food manager (`plugins/foodManager.js`) already sends food this way and starts in Log only, so its first live cart also settles this.

### Overseers (boosters)

- **Commands**: `ovs {T, PO}` starts an overseer (`C2SOverseerStartVO`). `boi {}` reads the boosters (`C2SBoosterInfoVO`).
- **Prices seen in the King's Market**: production overseers +25% for 7 days at 625 rubies each, marauder 990, drill instructor 347 (on sale at -65%), tax collector bribe 750, maps 50, transport +7 barrows 80.
- **Known**: the price rule and every service's id. See [kings-market.md](kings-market.md#prices).
- **Captured** (2027-01-02): one live hire each of the marauder, the drill instructor and the tax collector, with the ruby confirmation ([kings-market.md](kings-market.md#the-ruby-confirmation)).
- **Offline read**: the other King's Market services and their commands are in [kings-market.md](kings-market.md).

### Gacha spins

- **Known**: `gachaEvents` prices a pull in the event's own currency. Event 126 (2x2 decorations) takes 20 `SoldierBiscuit`, and event 127 (Christmas) 100 `FrozenCarrot`. Both ran on 2027-01-02, but the test account had neither currency.
- **Capture**: one pull in any gacha event, on an account that holds its currency.

### Offers

- **Commands**: `oop {OID, ODI, C}` (`C2SOfferOfferPayVO`), `bso {OID, AMT, POID}` (`C2SBuyBestsellerOfferVO`), `odc` (offer duration check). Opening the sale popup sent `core_osd {OID: 1002000}` with no reply. The offer list arrives in `core_pol`, about 430 KB at login; each offer's `additionalComponents` holds its cost, such as `{"name":"cost","params":{"AMT":13599,"CID":"C2"}}`.
- **Edge case**: ruby offers sit beside real-money popups. One "Go to shop" button opened the payment page. A plugin must only consider offers whose cost currency is `C2` (rubies), within a budget, and never open the payment shop.

### Crafting

- **Commands**: `ceq {I, EX}` (`C2SCraftEquipmentVO`), `cge {MID, UG, C2}` (`C2SCraftGemVO`; `C2` 1 pays rubies and must stay 0).
- **Capture**: craft one item or gem in the smithy without rubies. It is one of the daily tasks.

### Equipment auto-sell

- **Commands**: `aes {ECS}` (`C2SSetAutoSellEquipmentConditionsEventVO`: `ECS` a list of `[slot, rareness]`), `ags` for gems. The game sells by these rules itself, which is safer than selling item by item.
- **Capture**: open the auto-sell settings and save them once.

### Event advisors

- The Nomad advisor (Temujin Mergen) lets you attack Nomad camps back to back during the Nomad Invasion and costs one advisor token. The client also has Samurai, Berimond and Baron advisors (`description_advisorInformation_*` strings).
- **Known from the client**: `aa {AAT}` activates, `aao {AAT}` is the overview, and an advisor attack is a `cra` with `AAT`, `AAC` and `AASM`. See [advisors.md](advisors.md).
- **Captured 2026-12-23**: the Berimond advisor, from activation to a cancelled run.
- **Capture**: the points under [Still unknown](advisors.md#still-unknown). Activate the Nomad or Samurai advisor on an account that holds its token, and send a run of 2.

### Building upgrades

- **Commands**: `eup {OID, PO, PWR}` (`C2SIsoUpgradeObjectVO`), `msb {MST, OID}` skips building time, `sub` lists buildings that can be upgraded. Opening the build menu sent `sin ""` and got the storage inventory.
- **Capture**: upgrade one cheap building for resources.

## Daily tasks

The `dql` push lists the day's tasks. On 2026-11-21 there were 12, and the milestone chests at 3, 6, 9 and 12 finished tasks were granted by the server on its own: no claim command was sent, and a "Reward received" popup followed the third task. A bot therefore earns them just by doing the tasks.

| Task (UI text) | Command | Plugin |
|---|---|---|
| Log in once a day | login | always |
| Collect at least N coins from taxes | `txc` | Tax collector |
| Defeat a robber baron castle level 25 or higher | `cra` | Towers |
| Defeat a barbarian tower in Everwinter Glacier | `cra` | Towers |
| Recruit units | `bup` with `LID` 0 | Recruit and tools |
| Produce tools | `bup` with `LID` 1 | Recruit and tools |
| Collect the wheelbarrows 5 times | `rcc` | Resource carts |
| Complete one mission at the mercenary post | `mpe` | Mercenary missions |
| Spy on 5 targets | `csm` | captured, no plugin yet |
| Make an equipment item or a gem | `ceq` or `cge` | needs a capture |
| Perform a successful sabotage | spy movement | not planned: it attacks other players |
| Spend rubies | any | never |

## Pushes no feature reads yet

The 2026-11-22 traces hold these game messages, and nothing in the project uses them. All but `klh` and `kss` came from the server unasked. The meanings are best guesses from the trace and the items file, so check them in the next trace before building on them.

| Command | Shape seen | When | Best guess | To confirm |
|---|---|---|---|---|
| `klh` | sent `{}`, reply `[[63,0],[64,6],[67,0],[68,4]]` | Opening the Nomad event's ranking, next to `hgh` | The ranking window's reward tiers or the player's standing in each | Open the ranking with a marker and compare the window with the reply |
| `kss` | sent `{KLS:1, KLSE:1}`, empty reply | The same window, after `kli` | Marks something in that window as seen | Same step |
| `gho` | `{H:1606, RP:44}` | Each defended taunt | Honour (`H`) and a rank or reputation figure (`RP`) | Compare with the profile's honour before and after a taunt |
| `esl` | `{E:-1, G:0, TE:400, TG:480}` | The first defended taunt | Unknown | Record it again and look for the same numbers in the event window |
| `sin` | `[{SID:1, RD:[[id, count, flag], …]}]` | The first defended taunt | A storage list (`SID` 1) of items and counts | Compare the ids with the items file |
| `msp` | `{P:[{POP, VAL:{R:[[kind, n]], OP, RID, SID}}]}` | 79 times, often in bursts with `sce` | Progress pushes of several kinds (`POP` 23, 61, 84). `POP` 61 carries a reward id and the event points (`OP` 227,537 matches `pep`) | Group by `POP` across a longer trace |
| `irc` | `{G:[["S",5]]}`, `[["C1",12]]`, `[["F",10]]` | 40 times | Small resource gains: stone, coins, food | Compare with the castle's resources before and after |
| `qst`, `qpg`, `qfi` | `{QIDS:[3290]}`, `{P:[3487]}`, `{QID:3289, IC:0, GEQ:[]}` | During play | A quest started, progressed and finished. The bot reads only the quest list, `qli` | A quest reward claim, which neither trace holds |
| `ahd` | `{LID:23087}` | 58 times | An alliance help request answered. The help requests plugin handles `ahh` | Answer one help request with a marker |

## Checklist for the next trace

Record on the second test account with the recorder, add a marker before each step, and stop after the last one. Every step is free unless marked.

1. Done on 2027-01-02: collect the carts in front of the main castle.
2. Done on 2027-01-02: open the mercenary post and start one free mission.
3. Craft one piece of equipment or one gem without rubies.
4. Heal two units that heal for coins.
5. Done on 2027-01-02: repair one damaged building for resources.
6. Send 100 food to another castle in the same kingdom.
7. Open the equipment auto-sell settings and save them unchanged.
8. Upgrade one cheap building.
9. Open the overseers tab of the King's Market (no purchase), so `boi` and the booster state are recorded.
10. On a VIP account only: one attack with a premium commander.
11. During a Nomad Invasion only: buy or use one advisor token.
12. During a Nomad Invasion only: open the castle defence after a Khan attack lands, so `dfc` shows what the defence used up, and change one courtyard slot, so `dfk` shows what `S` and `STS` hold.
13. Queue two small troop orders back to back, so `spl` shows a filled slot.
14. Pick troops on a login bonus day that offers them.
15. Spin the classic Wheel of Fortune once while it runs, outside Pro mode.
16. During a Nomad Invasion only: open the event ranking window, then defend one Khan taunt after the profile and the mystery box window have been opened once, so the pushes under "Pushes no feature reads yet" have totals to compare with.

## Checklist for the asset, PvP and King's Market trace

This trace answers the questions at the end of [assets.md](assets.md#questions-for-the-live-trace), [pvp.md](pvp.md#questions-for-the-live-trace), [kings-market.md](kings-market.md#questions-for-the-live-trace) and [battle-reports.md](battle-reports.md#questions-for-the-live-trace). Record on the second test account with every `BOT_HUMANIZE` flag on, at a normal hour. Add a marker before each step, and stop after the last one. The plan caps the session at 30 minutes, with no command sent more than 3 times in a minute. Every step is free unless it is marked.

1. Open the castle list, so `gcl` and `dcl` are recorded with every owned castle.
2. If the account owns a capital or a metropolis, open it, then open its attack screen from another castle without sending. If it owns neither, open the attack screen of any capital and any metropolis on the map without sending, and say so in the marker.
3. On the same capital, pick **Capture** and close the screen without sending, so the conquer screen request (`cci` or `cti`) is recorded.
4. Open the attack screen on another player's main castle without sending, so `aci` and its reply are recorded for a player target.
5. Open the Generals roster, then one General's attack abilities, without changing anything, so `gie` and any ability read are recorded.
6. Assign one General to one free commander, so the assign request and its reply are recorded.
7. Open each King's Market tab that sells a P13 service, without buying, so `boi` and any price read are recorded.
8. Costs rubies, and needs the owner's approval and a budget. Hire or extend one overseer, so `ovs` and the new `boi` state are recorded.
9. Open the Nomad shop, the Samurai shop and the Master Blacksmith (event 92, `apprenticeSmith`) while each runs, without buying, so the opening requests are recorded.
10. Only if the account has no beginner or peace protection, station one cheap unit at an alliance member's castle with `WT` 1, then recall it, so `cds`, `gam` and `mcm` are recorded. Supporting while protected removes the account's own protection ([stationing.md](stationing.md#supporting-drops-your-own-protection)).
11. If a player's attack lands on the account during the session, keep its `sne` entry and open the report, so `bls` is recorded for a defence. Never provoke an attack for this step.

When the account cannot do a step, such as step 2 without a capital, write "skipped" in its marker. Steps 1 and 2 show an occupation only while another player occupies an asset the account owns. Without one, the occupation question stays open after this trace.

### Result of the trace of 2026-11-29 and 2026-11-30

The trace ran on the second test account, with client build 1173016. It sent no request that the server refused. The table shows each step of the checklist above.

| Step | Result |
|---|---|
| 1. Castle list | Done. `gcl` and `dcl` list a main castle and three kingdom castles. |
| 2. Capital or metropolis screens | Skipped. The account owns neither, and the recording holds no `ali`, `cci`, `cti`, `coi`, `adi` or `abi`. |
| 3. **Capture** on a capital | Skipped, for the same reason. |
| 4. Attack screen on a player's main castle | Done. `aci` and `gas` are in `attack-screen-player-20261129.json`. |
| 5. Generals roster | Done. The roster read is `gie` at login. Opening the screens sent `gnr`, `ggm`, `gei` and `gli`. |
| 6. Assign a General | Done. Two `gla` calls are in `generals-assign-20261130.json`. |
| 7. King's Market tabs | Done. No tab sent a request. The idle `boi` came with `gbd`. |
| 8. Hire an overseer | Not done. It costs rubies. |
| 9. Event shops | Skipped. No event shop was running, and the event list showed only offer stalls. |
| 10. Station and recall | Not in the trace. |
| 11. Defence report | Partly. The recording opened one old report (`mmr`, `bls`). No attack landed during the session, so the push and its timing were not seen. |

The questions this answers are marked in [assets.md](assets.md#questions-for-the-live-trace), [pvp.md](pvp.md#questions-for-the-live-trace), [kings-market.md](kings-market.md#questions-for-the-live-trace) and [battle-reports.md](battle-reports.md#questions-for-the-live-trace).

## Recorder defects found

The trace showed three defects in `apps/recorder`. Each needs its own fix, and none is part of the documentation change that records this trace.

- **The service worker stalled.** Part 1 stopped recording at 22:35 on 2026-11-29, and the operator restarted the browser for part 2. The likely cause is one event queue blocked by an attach on an ad iframe, whose CDP command never resolves. The events queued behind it were lost. Nothing confirmed the cause, so reproduce it before the fix.
- **`gla.gli` commander names are not redacted.** The recorder masked the names in `gli` at login and left them in the `gla` reply, where short commander names stayed readable. The fixtures in this repository replace them by hand.
- **The `aci` reply's target castle name is not masked.** `gaa.AI[10]` of the reply held the target castle's name. The same trace's map `gaa` replies also kept other players' names, alliance names, ids and coordinates, so a fixture made from them needs a manual pass first. The `-fixture.json` files stay local.
