# Recruit and tools: ordering with `bup`

The Recruit and tools plugin keeps each castle's troops and tools at a target by ordering them from the barracks and the workshops. This page holds what a live session showed on 2026-11-21 (client build 1173012, recorder session `20261121-203724-f52bfe`) and what is still unknown. The captured calls are in `packages/bot-core/test/fixtures/protocol/daily-20261121.json` as `bup_1` and `bup_2`, with the castle id replaced by 1000001.

## Production lists

| List | `LID` | Orders |
|---|---|---|
| Units | 0 | Troops from the barracks |
| Tools | 1 | Attack and defence tools from both workshops |

`docs/protocol/tools.md` covers list 1 in depth.

## Read a list

`spl {"LID": 0}` or `spl {"LID": 1}` (`C2SShowPackageListVO`). The client sends it for the castle it is in, so switch with `jca` first. A reply with nothing in production:

```json
{"PS": {}, "QS": [{"SI": {"RUT": -1, "VIP": 0}}, {"SI": {"RUT": -1, "VIP": 0}}, {"SI": {"RUT": 0, "VIP": 0}}, {"SI": {"RUT": 0, "VIP": 0}}, {"SI": {"RUT": 0, "VIP": 0}}], "RM": 0, "TCT": 0, "LID": 0}
```

| Field | Meaning |
|---|---|
| `PS` | The order in production, or `{}` when there is none |
| `PS.WID` | The item's `wodID` |
| `PS.TUA` | How many the order makes |
| `PS.RCT` | Seconds left |
| `PS.ICT` | Seconds the whole order takes |
| `PS.CBS`, `PS.RAH`, `PS.PID`, `PS.SPID` | Seen as `0`, `false` and two ids. Not used |
| `QS` | One entry for each queue slot, five in all |
| `QS[].SI.RUT` | `-1` on the two slots the UI showed as free, `0` on the three it showed locked behind rubies |
| `QS[].SI.VIP` | Seen as `0` |
| `RM` | Seen as `0` |
| `TCT` | Seconds left on the order in production, `0` when none |
| `LID` | The list id |

The game also pushes an `spl` when an order finishes, for example `{"PS": {}, "QS": [], "RM": 0, "TCT": 0, "LID": 1}`. Its `QS` is an empty array. A client that takes the first `spl` after its own request can read that push as the answer, so the plugin checks `LID` against the list it asked for.

## Queue an order

```json
{"LID": 0, "WID": 308, "AMT": 1, "PO": -1, "PWR": 0, "SK": 73, "SID": 0, "AID": 1000001}
```

| Field | Value |
|---|---|
| `LID` | 0 to recruit, 1 for a tool |
| `WID` | The item's `wodID`. The capture used 308 (Elitehalberd) and 614 (ladder) |
| `AMT` | How many |
| `PO` | -1 |
| `PWR` | 0 |
| `SK` | 73, the client's default |
| `SID` | The kingdom id |
| `AID` | The castle's object id |

The fields go in this order, as `C2SBuyUnitPackageVO` assigns them (`LID, WID, AMT, SID, AID, PO = -1, PWR = false, SK = 73`).

The reply carries `res` 0 and three objects.

| Reply field | Meaning |
|---|---|
| `spl` | The list after the order. The order is in `PS` when nothing was in production before |
| `grc` | The castle's resources: `W`, `S`, `F`, `C`, `O`, `G`, `A`, `I`, `HONEY`, `MEAD`, `BEEF`, `AID`, `KID` |
| `gcu` | The account's coins `C1` and rubies `C2` |

Both captured orders went into `PS`, and the free slots stayed at two. The items file prices an Elitehalberd at 180 coins (`costC1`) and a ladder at 28 wood and 12 stone.

When an order finishes the game pushes `rue {"AID", "SID", "WID", "NUA", "RUA"}`, where `NUA` is the castle's new count of that item and `RUA` how many the order added, then `gui` and `gpa`.

## Castle stock

`gui {}` (`C2SGetUnitInventoryVO`) answers `{"I": [[wodID, count], ...]}` for the castle the client is in, troops and tools together. The plugin reads every castle's stock from `dcl` instead, which carries `AC` for each castle, and counts what is in production and queued on top.

## What the plugin does with it

1. It orders only when there is room: `PS` is `{}`, or a slot of `QS` is shown free. A free slot is one that holds nothing but `SI`, with `RUT` other than 0.
2. It trusts an order only when the reply shows it: the item in `PS` when nothing was, otherwise one free slot fewer. A reply that shows neither ends the plugin's orders for that list.
3. It never orders an item that costs rubies (`costC2`), whatever else the item costs. `packages/bot-core/orderable.js` holds the rule, and the Toolsmith plugin follows the same rule.
4. It pays only prices it can read a balance for, and orders nothing while that balance is unknown. Coins come from `gcu`. Wood, stone and the other castle resources come from the castle. The Toolsmith's components (`costComponent1` to `costComponent8`) and the dragon hoard's goods (`costDragonGlassArrows`, `costTwinFlameAxes`, `costDragonScaleArmor`, `costDragonScaleArrows`) come from the account's `sce` balances.
5. It keeps the account's coins above the coin floor and each castle resource above the resource floor. Components and dragon goods have no floor.
6. It never sends `ups`, which unlocks a slot for rubies.
7. It never orders a unit that the castle's recruit or produce list would leave out, by the rules in [What Recruit and tools skips](#what-recruit-and-tools-skips).
8. Troops have no stock target: it fills every free barracks slot. With several troop rows in a castle, the next slot goes to the troop with the fewest orders in the queue, then to the one that ordered longest ago. Tools are ordered row by row up to their stock.

## How big one troop order is

One order of troops holds at most what one slot of the castle's barracks takes. The plugin works the size out from the castle's `jaa`.

- The building's `stackSize` in `items/buildings.json` is the base. A level 6 barracks (1741) has 90.
- Each build item fitted in the barracks adds its `stackSize` from `items/constructionItems.json`. The game's text `ci_effect_stackSize` reads "+{0} troops per recruitment queue slot". Items 11 to 14 add 16, 32, 48 and 80.
- `gca.CI` lists the fitted items as `{OID, CIL: [{CID, S}]}`. `OID` is the object id of the building, the second value of its `gca.BD` row. The plugin counts an item only when the barracks' `constructionItemGroupIDs` names the item's `constructionItemGroupID`. Temporary items such as `elvenFarm` carry a `stackSize` that means something else.
- Research adds nothing to the size. Research 423 to 426 has effect 113 (`enableConstructionItemRecipes`), which unlocks the item. It counts once it is fitted.
- With several barracks, the best one counts.

A join that carries no `CI` doesn't show what is fitted. The game sends `CI` in `jaa` when items are fitted, so its absence most likely means none are. The plugin then orders at most the building's own `stackSize` until the items can be read, so it causes no refusal it could avoid.

The tier 10 subscription carries effect 189, `recruitmentSlotsBonus` (+40). It is a player-level value that no castle data holds, so the plugin leaves it out.

## Every troop and tool

The lever `node apps/runner/scripts/list-items.ts [dataDir]` lists every unit of the game's `items/units.json` once. Each line gives the unit's id, the building the file names, its kind in the pickers, its level, its name key and English name, its prices, and why a plugin can or can't make it (`make`) or buy it from the armourer (`buy`). A count of each reason follows on stderr. The runner publishes the same verdicts to the pickers, which grey out an item the plugin can't get, with the reason.

The run below is on items version 789.02, the dev seed of 2026-11-14.

| `make` | Units | Buildings | Meaning |
|---|---|---|---|
| `ok` | 404 | 195 `Barracks`, 101 `Workshop`, 108 `Dworkshop` | Ordered with `bup` into list 0 or 1 and paid as rule 4 says, where the castle's list offers it |
| `rubies` | 217 | 2 `Barracks`, 6 `Workshop`, 5 `Dworkshop`, 43 `Elitetool`, 96 `Eventtool`, 65 `Eventunit` | Costs rubies. Never ordered |
| `rewardOnly` | 284 | 78 `Elitetool`, 27 `Eventtool`, 165 `Eventunit`, 2 `Keep`, 8 `Kingdomunit`, 1 `QuickAttack`, 2 `Unknown`, 1 `Workshop` (the Warwagon, 567) | Has no price. Events and rewards give it |
| `otherBuilding` | 106 | 12 `Barracks`, 69 `Eventtool`, 25 `Eventunit` | Has a price without rubies, but the barracks and the workshops don't make it. The 66 tools priced in Sceat and legendary tokens and the event troops sold for coins are here. No order command for them is confirmed. The 12 `Barracks` troops are those [What Recruit and tools skips](#what-recruit-and-tools-skips) greys out for every account |
| `unknownPrice` | 0 | | A barracks or workshop item priced in something the bot can't count |

Of the 1,011 units, 1,010 are in a picker: 475 troops, 396 tools, 53 banners and 86 support tools. Unit 665 (`Unknown`, "Soldiers") is neither a troop nor a tool. The armourer sells 10 of them for coins (`buy` `ok`). The other 1,001 are greyed out in the Armourer module's picker as `notSold`.

Before this run, the pickers left out most of these items:

- The Recruit and tools pickers listed 173 items, those paid only with coins and castle resources. They now list every item and offer 404 of them.
- A tool column listed kind `tool` only. The 11 glory towers and the War banner and Banner are kind `banner`, and the 44 workshop support tools are kind `supportTool`, so none of them showed. A tool column now lists all three kinds.
- The Toolsmith offered 10 workshop tools that cost only rubies, such as the Iron ram (641) for 14 rubies, and would have ordered them. It now refuses them as "not orderable".
- The 11 dragon troops named by `ScaleBoundGuardian` showed their type, not a name. Their name key is `ScaleboundGuardian_name`, which differs only in case. The runner now finds such a key.

### Glory tower

"Glory tower" is `SceatFameShield` (`SceatFameShield_name`, Italian "Torre della gloria"), units 256 to 266. These are the 11 levels of a siege workshop tool (`Workshop`, `typ` `Attack`, building level 4). Each level costs 1 saw (`costComponent3`) and 1 metal plate (`costComponent8`) and adds 1 to 3 percent glory (`fameBonus`). The glory bonus made each level kind `banner`, so the Toolsmith's tool picker never listed it and showed "No data". Its components price also hid it from the Recruit and tools picker. Both pickers now offer it, and both plugins order it with `bup` list 1 and pay for it with the account's saws and metal plates. Sceat skills unlock levels 2 to 11, as [tools.md](tools.md) describes. The game also names a Sceat skill "Glory tower" (`dialog_legendTemple_sceat_27_name`), the skill that unlocks those levels. The event banner 779, "The glory of Berimond", costs 124 rubies and is greyed out.

### Versions of one item

The pickers show an item's name and level. They add a Jade tier, "Battleground" or a bonus only where different items share both. Some items are true versions of one item. They share a kind, name and level, and each later one names the one before it as its `downgradeWodID`. The runner publishes each earlier version with `supersededBy`, the highest version up that chain. A Jade or battleground tool is never a version. A chain that forks or loops hides nothing. The rule is `latestVersionsOf` in `packages/bot-core/gameItems.js`, which the runner's catalog (`apps/runner/src/game-items.ts`) and Recruit and tools both read.

A picker that orders an item (a Rows column with a `source`: Recruit and tools, the Toolsmith, the Armourer) offers only the highest version. A saved setting there that names an earlier version reads as the highest version when the API lists an account and when the runner builds a bot's options, and a save stores the highest version (`withLatestItems` in `packages/contracts/src/plugins.ts`). Two rows that then name the same item for the same castle become one row: the first, with the larger stock. A picker that picks from what a castle holds (an OrderedList such as the support tools and banners, a Rows column with no `source` such as Troop transfer, and Waves plans) offers every version and keeps the one saved, because the castle may hold only the earlier one.

Items version 789.02, the dev seed, has no version group. Items version 790.09 has three, all Sceat tools, and no troop group:

| Item | Earlier versions | Highest version |
|---|---|---|
| Warwagon level 3 (support tool) | 403 | 709 |
| Fire trap | 696 | 697 |
| Wooden hoarding level 10 | 450, 694 | 695 |

The later versions are unlocked differently from the first. Sceat skill 352 enables 450 (`46&450`) and skill 332 enables 403, but no Sceat skill enables 694, 695, 697 or 709. Decorations enable 694 and 695 in the castle they stand in, through `areaSpecificEffects` in `buildings.json`: "Jade - Hoardin Unlock V2" (4566) enables 694, and "Jade - Hoardin Unlock V3" (4567) enables 694 and 695. "Jade - FireTrap Unlock V2" (4569) and "V3" (4570) carry the same effects, naming 694 and 695 rather than 697. Nothing in the items file enables 697 or 709. The units file still gives 694 and 695 `skillUnlockID` 352, and 709 `skillUnlockID` 332, the skills that enable the earlier versions.

The game counts a refusal against the account, so Recruit and tools orders a later version only where it sees what unlocks it. For each castle it orders the highest version that one of these enables (`46&<wodID>`), and otherwise the earliest version, which is what a player could pick before the pickers showed only the highest:

- A building standing in the castle, by its `areaSpecificEffects`. The castle's building list (`gca.BD` in the join, `castle.buildings`) holds its decorations. The captured joins (`.audit/trace`, 2026-11-29 and 2026-11-30) list 84 buildings in the main castle, 30 of them `buildingGroundType` `DECO`, among them sale decorations with their own `areaSpecificEffects`. None of them was an unlock decoration.
- A Sceat skill the account has. Login data carries `skl` with the active Sceat skills as `SIDS`, and so does each `skl` reply the Toolsmith asks for.
- A research the account bought. Login data carries `rei` with the bought research as `BR`. 85 research rows enable units in 790.09, none of them a later version.

So in 790.09 Recruit and tools orders 695 in a castle where "Jade - Hoardin Unlock V3" stands, 694 where V2 stands, and 450 where the account has Sceat skill 352. It orders 403 for Warwagon level 3 where the account has Sceat skill 332, and never 709. Without the skill it orders neither 450 nor 403, because both are `researchLocked` ([What Recruit and tools skips](#what-recruit-and-tools-skips)). A Fire trap can't be ordered at all, since 696 and 697 have no price. The Toolsmith is not affected, because it builds the highest level of a chain that a Sceat skill enables (`levelToBuild` in `packages/bot-core/plugins/toolsmith.js`).

### Price kinds

| Price | Order command | Balance | Status |
|---|---|---|---|
| Coins, `costC1` | `bup` list 0 or 1, captured (`bup_1`) | `gcu.C1`, captured | Confirmed |
| Castle resources, `costWood` and the like | `bup` list 1, captured (`bup_2`) | the castle's `grc` and `dcl`, captured | Confirmed |
| Components, `costComponent1` to `costComponent8` | `bup` list 1, which both workshops share ([tools.md](tools.md)). The Toolsmith already ordered Sceat tools this way | `sce` `CO1` to `CO8`, as [crafting.md](crafting.md) maps them | Used. No component order was captured |
| Dragon goods, `costDragonGlassArrows`, `costTwinFlameAxes`, `costDragonScaleArmor`, `costDragonScaleArrows` | `bup` list 0, the barracks list. These are `Barracks` troops | `sce` `DGA`, `TFA`, `DSAM` and `DSAW` (`items/currencies.json`). `sce` pushes balances, as [dethrone.md](dethrone.md) shows | Used. No dragon troop order was captured |
| Sceat and legendary tokens, `costSceatToken`, `costLegendaryToken` | Not known. Only `Eventtool` units have them | `sce` `STP` and `LT` | Greyed out as `otherBuilding` |
| Rubies, `costC2` | | | Never ordered |

A refused order of a used price kind is logged and held back like any other refusal, so a wrong guess costs one order.

### Game data on the server

The runner reads `items/`, `lang/` and `1.xml` from its data folder (`GGE_DATA_DIR`, `/data` in the image). With `REFRESH_GAME_DATA` on, the default, it checks the game's `ItemsVersion.properties` when it starts and then every hour. When the version changes, it downloads the new items and publishes them to the pickers again. It also reads the game's language version list (`config/languages/version.json`) and downloads the language file of each app locale the game serves whenever that list differs from the copy in `lang/version.json`, so a data folder that held only `en.json` gets the other languages on the first check. `ItemsVersion.properties` is written last, so a check that fails partway runs again an hour later. A bot reads the new items when it next starts. The game serves 20 of the 27 translated locales. Irish and Maltese have no file, and the version list names files for Ukrainian, Latvian, Croatian, Slovenian and Estonian that the CDN doesn't serve (version 152, answered 403 or 404 on 2026-12-03). Those locales show English names. The game calls Norwegian `no`.

On 2026-12-03 the CDN was at items version 790.09. The dev seed (`~/.cache/gge-bot-verify/seed`) was at 789.02, because the dev stack runs with `REFRESH_GAME_DATA=false`.

## What the live game offered

A look-only session on 2026-12-04 (client build 1173021, items 790.09, recorder session `20261204-154123-d96c3e`) opened the recruit and produce dialogs of the test account's four castles and sent no order. The account has a level 6 barracks in kingdoms 0, 1 and 2 and a level 5 barracks in kingdom 3. Its siege and defence workshops are level 3 in kingdom 0 and level 1 elsewhere. Every production list was empty.

- A join from a castle with no build items carries `CI: []`. Kingdom 3's join had it. The other joins listed items under other buildings' `OID`s, none under a barracks.
- The recruit dialog of a level 6 barracks (1741) with no fitted item lets a player pick at most 90 of a troop, its `stackSize`. The produce dialog lets a player pick at most 80 of a tool. The plugin's caps are the same.
- A join also carries `spl0` to `spl3`. `spl2` is `{"LID": 2, "PIDL": [[...8 numbers], ...]}`, five rows of 8 numbers, a free slot being `[-1,0,0,0,0,0,0,-1]`. It is the hospital list that Heal troops and Auto Station read ([heal.md](heal.md)). `spl3` was `{}`.
- Both workshops listed only items the plugin also offers or greys out. Each list also showed the ruby tools, which the plugin never orders, and two locked items with a stock badge: 245 Armored Ram and 256 Armored Siege Tower in the siege workshop, 300 Fire Bomb and 315 Trebuchet in the defence workshop, matching the castle's `gui` stock. Only kingdom 0's workshops and kingdom 3's siege workshop were read to the end; the other lists were read on their first pages, where every unread entry was locked.
- No workshop listed a Wooden hoarding, Warwagon or Fire trap at any level. They need a level 4 workshop. No castle has an unlock decoration (4566, 4567, 4569 or 4570), and the account has no active Sceat skill (`skl.SIDS` is `[]`).

The recruit list shows each troop once, at the level the account can make. Where the plugin and the game differ, it is always the plugin offering a troop that the list does not show. In each castle with a level 6 barracks the plugin offered 61 such troops:

| Troops | Units | Why the list leaves them out |
|---|---|---|
| Veteran halberdier, two-handed swordsman, longbowman and heavy crossbowman, levels 1 to 10 | 2000 to 2019, 2040 to 2059 | `researchLocked` is 1, and the research that enables each level (`46&<wodID>`, for example 331 for 2000) is not in the account's `rei.BR`. The list shows level 0 (308, 309, 311 and 312) |
| Swordsman, Spearman, Maceman, Crossbowman, Bowman | 601, 602, 603, 607, 608 | The account's research disables them (`84&<wodID>`) |
| Halberdier, Two-handed swordsman, Longbowman, Heavy crossbowman | 604, 605, 609, 610 | The level 6 barracks' `unlockIDs` leaves them out and lists the veteran troop's level 0 (308, 309, 311 and 312) instead. The level 5 barracks (164) lists these four, and the level 5 barracks in kingdom 3 showed them |
| Kingsguard crossbowman, knight, sentinel and scout | 664, 672, 686, 687 | `palaceLockedByKID` is 0. The Great Empire palace (224) unlocks them (`palaceUnlockID`), and no castle of the account has it |
| Elite Guard knight and crossbowman, Berserker, Spear woman | 75, 76, 22, 23 | No barracks level lists them in `unlockIDs`, and no research, Sceat skill or building enables them |
| Forsaken maiden, Forlorn ranger, and two gingerbread troops | 472, 473, 477, 478 | No `buildingLevel` and no `recruitmentTime`, and no barracks level lists them, so no barracks makes them. They are likely event troops; the units file names no event |

Each barracks and workshop level in `items/buildings.json` lists the units it makes in `unlockIDs`. Every troop and tool that the game listed in the four castles is in its building's `unlockIDs` at the castle's level, or enabled by research the account has. The 61 troops are not.

Whether the game refuses a `bup` for a troop its list does not show is not known, because no order was sent. If it does, each such order is a refusal against the account.

## What Recruit and tools skips

`packages/bot-core/recruitable.js` holds one table of rules, read from the items file and from what the bot already reads passively. A unit passes when each holds, in this order:

| Outcome | The rule | The data |
|---|---|---|
| `noBuilding`, `buildingLevel` | The castle has the building, at the unit's `buildingLevel` or higher | The castle's `gca.BD` in the join |
| `researchUnknown` | The game has listed the account's research and Sceat skills, when research decides the unit: a `researchLocked` unit, or one that some research or skill enables or disables | `rei` BR and `skl` SIDS, which `gbd` carries at login |
| `researchReplaced` | No research, Sceat skill or building of the account disables it (`84&<wodID>`) | Research 41 holds `46&628,84&602`: it enables the Veteran spearman and disables the Spearman |
| `researchLocked` | A `researchLocked` unit is enabled (`46&<wodID>`) by research, a Sceat skill, a title or a building of the account. A troop whose missing title is the cause is ordered at the highest lower level the castle can make | Research 331 enables the Veteran halberdier level 1 (2000) |
| `notOffered` | The building at the castle's level lists the unit in `unlockIDs`, or something of the account enables it | A level 6 barracks lists 308 and not 604 |
| `palaceLocked` | A unit with `palaceLockedByKID` needs a castle of the account in that kingdom with a building whose `palaceUnlockID` lists it, and is made only in that kingdom | The Great Empire palace (224) lists 664, 672, 686 and 687 |

While the castle's buildings are not known, the checks that read them pass. A row that fails is not ordered and sends nothing. The plugin logs one line for it per castle, such as "A castle in your plan can't make Halberd: it isn't offered at this level of its barracks", and the plugin's status names the reason when nothing was ordered. The plan is left as the player set it.

On the 2026-12-04 capture the rules skip all 61 troops in each castle with a level 6 barracks and keep every troop and tool the game listed in all four castles. 40 are `researchLocked` (the veterans 2000 to 2019 and 2040 to 2059), 5 `researchReplaced` (601, 602, 603, 607, 608), 4 `palaceLocked` (664, 672, 686, 687), and 8 `notOffered` (604, 605, 609, 610, 75, 76, 22, 23). The last 4 (472, 473, 477, 478) are not orderable for any account, as the list below says. `packages/bot-core/test/recruit-tools.test.mjs` replays the capture's castles and research (`test/fixtures/protocol/recruit-lists-20261204.json`) through the plugin.

A verdict that holds for every account is published to the pickers, which grey the unit out as `otherBuilding`:

- A troop with no `buildingLevel` or no `recruitmentTime` (`orderOf` in `packages/bot-core/orderable.js`).
- A troop or tool that no level of its building lists in `unlockIDs` and that no research, Sceat skill or building enables, unless another version of the same item is made somewhere (`madeNowhereIn` in `apps/runner/src/game-items.ts`). In 790.09 these are 75, 76, 22, 23, 472, 473, 477, 478, 489, 493, 507 and 508. Warwagon level 3 (709) stays, because its earlier version 403 is enabled by a Sceat skill.

The other rules depend on the account and the castle, so the pickers still offer those units. No path carries a castle's verdicts to the pickers.

## Not known

| Fact | Status | Confirm with |
|---|---|---|
| The shape of a filled queue slot in `QS` | Not captured. Every capture, including the four castles on 2026-12-04, had every slot free. The plugin treats any slot with more than `SI` as occupied, reads its order from `P` or from `WID` and `TUA` when it can, and otherwise reads the list as unknown and orders nothing | Queue 3 orders into list 0 and read `spl` |
| The most `AMT` one order may hold for a troop | The plugin caps it at one barracks slot, as [How big one troop order is](#how-big-one-troop-order-is) says. A tool order holds at most 80 (`MAX_TOOLS_PER_ORDER`). The cap for a castle with a fitted build item is worked from data, not captured | Order the base size plus a fitted item, for example 230 |
| A `jaa` from a castle with a barracks build item fitted | Not captured. In the 2026-11-30 capture the barracks (1741, OID 13) had no entry in `CI`, and on 2026-12-04 no barracks in the account's four castles had one | Read `gca.CI` for a `CID` under the barracks OID |
| Whether the game takes an order of base plus item, for example 230 | Not captured | Order 230 from a level 6 barracks with the 80 item fitted |
| Whether the tier 10 subscription's `recruitmentSlotsBonus` (+40) is slot capacity | Not known. The plugin leaves it out, so a subscriber's orders stay under what the game takes | Order 40 above the slot size with the subscription active |
| Whether the game takes an order of exactly the building's `stackSize` | Not captured. The items file gives it, and the plugin caps orders at it when a join carries no `CI`. The recruit dialog of a level 6 barracks lets a player pick 90 and no more (2026-12-04) | Order 90 from a level 6 barracks (1741) and read the result |
| Which troops the barracks list accepts | Only 308 was captured. The plugin orders a `Barracks` troop without a ruby price only where the castle's list would show it ([What Recruit and tools skips](#what-recruit-and-tools-skips)), and reads a refusal as "refused" | Order one of each kind, and one dragon troop |
| A tool paid with components | Not captured. The plugin orders it with `bup` list 1 like any workshop tool | Order 1 glory tower (256) and read `sce` for the saw and the metal plate |
| Kingdom limits on an item | The items file's `kIDs` is `1,2,3` for the ram and the ladder, yet a ladder was ordered in the Great Empire (`SID` 0). `kIDs` is therefore not used | Order a ram in kingdom 4 and 10 |
| What unlocks a later version of an item | The items file enables 694 and 695 only by decorations, and 697 and 709 by nothing, though 694, 695 and 709 carry the earlier version's `skillUnlockID` ([Versions of one item](#versions-of-one-item)). Recruit and tools orders a later version only where a decoration, Sceat skill or research it sees enables it, so it never orders 697 or 709 | On 2026-12-04 the test account could not answer it. It has no unlock decoration and no active Sceat skill, and its workshops are below level 4, so no list offered any version of these items. Confirm on an account with Sceat skill 352 or 332 and a level 4 workshop: open the produce dialog in a castle without an unlock decoration and read whether it offers 450 or 694 and 695, and 403 or 709 |
| What `TCT` counts, the order in production or the whole queue | Not captured. Every list on 2026-12-04 was empty (`PS` `{}`, `TCT` 0), so `TCT` could not be compared with `PS.RCT` | Read `spl` while one order is in production and one waits |
| Whether the game refuses a troop its recruit list does not show | Not captured. The plugin no longer orders the 61 troops the list left out in a castle with a level 6 barracks ([What Recruit and tools skips](#what-recruit-and-tools-skips)) | Order 1 Halberdier (604) where the list shows the Veteran halberdier |
| Whether research that enables a troop no barracks level lists makes the list show it | Inferred, not captured. The veterans 2000 to 2079 are in no `unlockIDs`; each is `researchLocked` and enabled by research (331 enables 2000 and disables 308). The plugin orders such a troop once it sees the research | Buy research 331 and open the recruit list of a level 6 barracks |
| Where a Kingsguard troop can be made once the account has the palace | Not captured. No castle of the test account has the Great Empire palace (224). The plugin orders a Kingsguard troop only in a castle of kingdom 0 while it sees the palace in a kingdom 0 castle of the account, and never elsewhere | Open the recruit list in a castle of each kingdom on an account with the palace |
| Healing. `hru {"U", "A"}` | Not captured live. Heal troops sends it per [heal.md](heal.md), from Lazy Lord's source | Heal 1 troop and record the call |
| A refusal's result code | No refusal was captured. The plugin logs the code and treats 10 and 11 as short of money | Order more than the castle can pay |
