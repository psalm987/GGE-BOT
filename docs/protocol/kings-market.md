# King's Market services and event shops

This page is reference for the game commands that Overseers auto-buy (P13) and Blacksmith and event shops (P15) need. Overseers buys and renews the King's Market services with rubies. Event shops buy packages with event currency through `sbp`, the command the Armourer and Native village modules already send. The first version of this page was written offline. The live trace of 2026-11-30 on the second test account (client build 1173016) then showed the King's Market's pages and the `boi` state with nothing running. It sent no hire and found no event shop. Facts from it are marked "live". A second trace on 2026-12-09, on a third test account, opened the Master Blacksmith, the Armorer and the King's Market, bought one package in the Master Blacksmith and extended one overseer. Facts from it are marked "live, 2026-12-09", and its frames are in `packages/bot-core/test/fixtures/protocol/shops-20261209.json`. A read-only probe on 2026-12-19, on the second test account in India 1, recorded the login `sei` messages. Facts from it are marked "live, 2026-12-19", and its Armourer and Master Blacksmith entries are in `packages/bot-core/test/fixtures/protocol/sei-shops-20261219.json`. Facts read from the client bundle `Game.bundle.0a573a85e2a663c5b880.js` give its byte offset. The sources and confidence levels are the ones in [assets.md](assets.md#sources).

## The King's Market services

The King's Market is the client's `premiummarket_title`. P13's nine services map to these requests. The request classes and reply constants come from `cmd-names.json`.

| Service | Request | Client class or reply | Confidence |
|---|---|---|---|
| Food, wood, stone, mead, honey and beef overseers | `ovs` | `C2SOverseerStartVO`, `S2C_OVERSEER_START` | confirmed for food, `T` 2 (live, 2026-12-09). The other five are wood 0, stone 1, honey 3, mead 4 and beef 5 (client, `BoosterConst`). |
| Marauder | `bms {PO}` | `C2SMarauderStartVO`, `S2C_MARAUDER_START` | confirmed (live, 2027-01-02) |
| Drill instructor | `bis {PO}` | `C2SInstructorStartVO`, `S2C_INSTRUCTOR_START` | confirmed (live, 2027-01-02) |
| Tax collector bribe | `btx {PO}` | `S2C_BRIBE_TAX_COLLECTOR` | confirmed (live, 2027-01-02) |
| Read every running service | `boi` | `C2SBoosterInfoVO`, `S2C_BOOSTER_INFO` | high for the class |

The client strings name six production overseers: `overseer_wood_copy_short`, `overseer_food_copy_short`, `overseer_stone_copy_short`, `overseer_mead_copy_short`, `overseer_honey_copy_short` and `overseer_beef_copy_short`. Event 20 (`eventType` "Overseer", `comment2` "Event Overseer") is the veteran overseer, a bonus on top of the normal one (`eventOverseer_title`). The client has other services that P13 does not cover, such as the merchant (`bcs`, `C2SCaravanOverloaderStartVO`) and the return speed booster (`brs`, `C2SReturnSpeedBoosterStartVO`).

### Start an overseer

The client read of 2026-11-21 gives `ovs {T, PO}` ([capture-backlog.md](capture-backlog.md#overseers-boosters)). A guessed request for one overseer:

```json
{"T": 1, "PO": -1}
```

| Field | Type | Meaning | Confidence |
|---|---|---|---|
| `T` | number | The overseer's type | high for the field. Its values are not known. |
| `PO` | number | Not known. Only `rbu` is documented with `PO` -1 by default ([capture-backlog.md](capture-backlog.md#repairs)). | low |

The trace of 2026-12-09 extended the running food overseer by 7 days for 157 rubies (a 75% sale) and sent:

```json
{"T": 2, "PO": -1}
```

So `T` 2 is the food overseer and `PO` was -1 (live, 2026-12-09). The client showed one confirm dialog ("Would you like to extend the supervision time?", 7 days, cost 157) and then sent this one request. No code 440 came back and the client sent no second request. Rubies went from 203,255 to 203,098 and the card's time from 2.3 to 2.6 months. The reply is the new `boi` block (see [Read the running services](#read-the-running-services)), followed by `sce` pushes.

The marauder, the tax collector and the drill instructor take `PO` alone. On 2027-01-02 each was hired once in the client, for 990, 750 and 347 rubies (the last on a 65% sale). The frames are `hire_marauder`, `hire_tax_collector` and `hire_drill_instructor` in `packages/bot-core/test/fixtures/protocol/shops-20270102.json`.

### The ruby confirmation

A player can pick an amount of rubies above which the game asks before it spends (`CC2T` in the `opt` settings, -1 for never). The account of 2027-01-02 had 50. A hire above it takes two requests (live, 2027-01-02):

| Step | Frame |
|---|---|
| The client asks | `bms {"PO": -1}` |
| The server answers 440, `C2_CONFIRMATION_REQUIRED`, and buys nothing | `{"PO": -1, "CC2T": 990}` |
| The player confirms and the client sends the request again with the price | `bms {"cmdID": "bms", "PO": -1, "CC2T": 990}` |
| The server answers 0 and takes the rubies | the new `boi` block |

The client handles 440 in its shared error handler (`CastleHandleServerErrorCommand`), so every command that spends rubies can get it. `rubySpend.js` does the same for the services, the movement boost and the castle gates (`mos`). It confirms only a price no higher than the one the bot worked out and checked against the player's limits. A higher price is left unconfirmed, which costs nothing. The gates and the boost have not been confirmed live.

### Renew

The client's renew dialogs reuse the hire action: "Do you want to extend the duration of the {0}?" (`dialog_booster_renew_generic`), "Increase supervision time" (`dialog_resourcesBoost_extendOverseer`) and "Would you like to bribe the tax collector again? That will extend the time." (`dialog_bribetaxcollector2_copy`). A renew is the same request sent while the service runs, and the time adds on: the trace of 2026-12-09 extended a running food overseer with the hire request `ovs {T: 2, PO: -1}` (live, 2026-12-09).

### Read the running services

`boi {}` comes at login. The bot already reads one key of its reply, `bfs`, the running feast `{T, RT}` (`plugins/feast.js`). The live `gbd` of the test account holds the same block as `gbd.boi`, with nothing running (all three sessions):

```json
{"BO": [], "PA": 0, "PT": -1, "SU": [-1, -1, 0, 0, 0], "ST": [-1, -1, 0, 0, 0], "bfs": {"T": -1, "RT": 0}}
```

| Key | Idle value | Meaning |
|---|---|---|
| `BO` | `[]` | The list of running services. |
| `PA`, `PT` | 0, -1 | Not known |
| `SU`, `ST` | `[-1, -1, 0, 0, 0]` | Two five-item lists. Not known. |
| `bfs` | `{T: -1, RT: 0}` | The running feast. -1 means none. |

The trace of 2026-11-30 never ran a service. The `ovs` reply of 2026-12-09 holds the same block with four services running (live, 2026-12-09):

```json
{"BO": [{"L": 50, "ID": 19, "RT": 350919657}, {"PC": 24, "ID": 2, "RT": 6635629}, {"PC": 19, "ID": 4, "RT": 5786806}, {"L": 6, "ID": 11, "RT": 350919657}],
 "PA": 0, "PT": -1, "SU": [-1, -1, 4375293, 4375293, 4375293], "ST": [-1, -1, 4375293, 4375293, 4375293], "bfs": {"T": -1, "RT": 0}}
```

| Key in a `BO` entry | Meaning |
|---|---|
| `ID` | The service, by its id in the client's `BoosterConst`. Live purchases showed 2 (food overseer), 6 (marauder), 8 (tax collector) and 10 (drill instructor). |
| `RT` | Seconds left. 6,635,629 s is about 2.6 months, which matches the food overseer card after the extension. |
| `PC` | The purchases in a row: 0 after a first hire (live, 2027-01-02), 24 on a food overseer extended many times. From 1 a renewal is 10 points cheaper. |
| `L` | A level, on services that have one (50 and 6 here) |

`SU` and `ST` changed from the idle `[-1, -1, 0, 0, 0]` to carry the same number in their last three slots. Their meaning is still not known.

### The window and its tabs

The client sends nothing when the player switches tabs in the King's Market. The recording holds no request between the window's first tab and its last page, about 20 minutes of recording (live, 2026-11-30). The marker says the hire dialog was opened and cancelled, and the recording holds no request for it either. Opening the window does send reads. About 1.7 s after the click, the client sent `dcl {CD: 0}`, `gpa {}`, `spl {LID: 0}` and `gui {}`, and the server pushed `gkl`, `gml` and `gll`. None of those reads a price by its name or its use. The window then showed its prices, so the client most likely took them from data it already holds. That is an inference.

### Prices

The game sends no price. The client works it out as `ceil(base * (1 - 0.01 * discount))`:

- `base` is a constant in the client: 625 for the wood, stone, food, honey and mead overseers, 4900 for beef, 990 for the marauder and the drill instructor, 750 for the tax collector.
- The sale is `sei` event 75, with the service ids on sale in `BID` and the percent in `DIS`. Both sales seen were 65.
- Renewing a service that still runs, with `PC` 1 or more, takes 10 points more.

This gives every price seen live: 347 for the drill instructor and 219 for the food overseer at 65%, and 157 for the food overseer's extension at 65% and 10%. A private offer, a VIP account or a sale on all rubies can lower the client's price further. The bot reads none of those, so its price is the most the game takes.

The King's Market showed these on 2026-11-21 ([capture-backlog.md](capture-backlog.md#overseers-boosters)): a production overseer 625 rubies for 7 days, the marauder 990, the drill instructor 347 on a 65% sale and the tax collector bribe 750. The same screen on 2026-11-30 showed every service with one duration (the operator's reading of all pages, with the first page checked against its screenshot), 7 days for the overseers and the marauder, and the transport capacity +7 for 80, the marauder 990, a production overseer 625, the food overseer 219 on a 65% sale and the maps 50 (live, from the screen, not from the wire). `levelBoosters` has a `boosterType` 11 whose level 1 costs 80 rubies for 7, which fits the merchant's "+7 barrows for 80". That match is an inference.

`kingsMarkets` lists two King's Market tabs with packages: `VIPPoints` (packages 167, 168 and 169) and `VIPTime` (170, 171 and 172). Neither is an overseer.

### Refusals

| Code | Name |
|---|---|
| 11 | `NOT_ENOUGH_CURRENCY2` |
| 264 | `BOOSTER_REACHED_MAX_LEVEL` |
| 415 | `PREMIUMSKIP_BLOCKED` |
| 440 | `C2_CONFIRMATION_REQUIRED` |

Code 440 is not a refusal. See [The ruby confirmation](#the-ruby-confirmation).

## What the Overseers module sends

The Overseers module (`plugins/overseers.js`) takes every game shape from `overseersProtocol.js`. The module starts with its master switch off and Log only on. It never sends a purchase while Log only is on.

| Step | What the module needs | State in code and what the module does |
|---|---|---|
| Read the running services | The `boi` reply's `BO` entry for each running service. | Done. `readState` reads the `ID`, `RT` and `PC` of each entry. A service the reply leaves out is not running. |
| Read the price | The client's own price rule. See [Prices](#prices). | Done. `readOffers` works the price out from the running sale and the last `boi`. |
| Hire or renew | The request for each of the nine services. | Done for all nine. `hire` builds the request. |
| Ruby confirmation | Whether a hire can refuse with code 440 and what the client sends next. | Done. See [The ruby confirmation](#the-ruby-confirmation). Any other non-zero reply is a refusal: nothing counts as spent, and the module waits before it tries again. |

Log only stays on by default, so the operator first reads the lines the module writes and then turns it off.

## Event shops

### Buy

`sbp` is `C2SBuyEventPackageVO`. The client builds it with `(PID, BT, TID, AMT, KID, AID = -1, PC2 = -1, BA, _PO, PWR)` ([tools.md](tools.md#which-castle-receives-a-package), client). The bot sends two variants today:

| Shop | `BT` | `TID` | Opened first with | Where |
|---|---|---|---|---|
| Armourer, event 27 | 0 | 27, the event id | `gbc {CID, KID}` | `armourer.js` |
| Native village | 3 | -1 | `gbc {CID, KID}` | `plugins/nativeVillage.js` |
| Storm Islands shop | 3 | -1 | none | `plugins/attack/attackStormForts.js` |

A guessed request for package 3307 of the Samurai invasion shop (event 80, which lists it in `packageIDs`), by analogy with the Armourer. The package costs 100 `costSamuraiToken` and has a stock of 15:

```json
{"PID": 3307, "BT": 0, "TID": 80, "AMT": 1, "KID": 0, "AID": -1, "PC2": -1, "BA": 0, "PWR": 0, "_PO": -1}
```

| Field | Type | Meaning |
|---|---|---|
| `PID` | number | The package, a row of `packages` |
| `BT` | number | The buy type. 0 for the Armourer, 3 for the native village and the Storm shop. Other values are not known. |
| `TID` | number | The event id for the Armourer. -1 for the native village. |
| `AMT` | number | How many packages |
| `KID` | number | The kingdom |
| `AID` | number | -1, or a castle id for a building package |
| `PC2`, `BA`, `PWR`, `_PO` | number | -1, 0, 0 and -1 in every `sbp` the bot sends |

The reply names no purchase, so the bot runs `gbc` and `sbp` in the `shopTurn` line ([castle-state.md](castle-state.md)).

### The shops in the game data

These `events` rows are package shops. The event id is what `sei`, `eventStart` and `eventStop` name ([event-list.md](event-list.md)).

| Event id | `eventType` | `comment2` |
|---|---|---|
| 27 | `Armorer` | Armorer |
| 116 | `apprenticeTokenVendor` | apprenticeTokenVendor, with `comment1` "compensation shop" |
| 94 | `NomadInvasionVendor` | Nomad Invasion Vendor |
| 49 | `NomadHunter` | Nomad hunter's camp |
| 80 | `SamuraiInvasion` | Herald of the Samurai Invasion, with its own `packageIDs` |
| 111 | `DaimyoShop` | Daimyo Shop |
| 81 | `SamuraiHunter` | none |
| 92 | `apprenticeSmith` | apprenticeSmith |
| 138 | `RaidbossShopEvent` | ARE |
| 101 | `EquipmentMerchant` | Equipment trader |

The Master Blacksmith is event 116. Its window, `ApprenticeSmithEventDialog`, opens on `EVENTTYPE_APPRENTICE_TOKEN_VENDOR` unless it is told otherwise (`ApprenticeSmithEventDialogProperties`, offset 6966649), and the client names it `eventBuilding_apprenticeSmith`, "Master Blacksmith". The same window also serves event 138, the alliance raid boss shop (`dialog_are_raidbossShopEvent_title`), which the Store does not show. Event 92 is not the Master Blacksmith's window.

Other shop commands in `cmd-names.json`: `gbc` (`C2SGetPackageBuyCountVO`) reads how many of each package the player bought, `spl` (`C2SShowPackageListVO`) shows a package list, `gpp` (`S2C_GET_PACKAGE_PRICE`) is a price push, and `vsh` (`C2SVisitedShopVO`, no reply) marks a shop as visited.

### What a shop window shows

The client builds a shop window from data it already holds, and no request reads a catalog. `shopView.js` does the same, step by step:

1. **The packages.** A shop event is a `BuyPackagesEventVO`. Its packages are the `events` row's `packageIDs` (split on `+`) followed by the `sei` entry's `PIDS` (split on `,`) (offsets 817406 and 817618). An id that `packages` lacks is skipped. The client keeps a package that both lists name twice, and the Store keeps it once.
2. **What the player sees.** `EventPackageVO.isVisible(level, legendLevel, areaType)` (offset 4095309) hides a package in a castle (area type 1) when `excludedAreaTypes` holds 1, when `hideInShop` is 1, or when the player's level is outside `minLevel` to `maxLevel` or the legend level outside `minLegendLevel` to `maxLegendLevel`. An absent bound is 0, 99 for `maxLevel`, and the legend cap for `maxLegendLevel`. The player's levels are `gxp` `LVL` and `LL`. The client also checks the rubies the player ever spent (`c2LifetimeSpentMin`, `c2LifetimeSpentMax`) and hides a `fillAllStorages` package from a player with one kingdom. One package of each kind exists, and the Store checks neither.
3. **The order.** The visible packages are sorted by `sortOrder`.
4. **The tabs.** `ADynamicTabPackageShopDialog.initTabsByPackages` (offset 11813369) makes one tab for each currency that is the first price of a visible package, in order of first sight, and shows up to 12. The Master Blacksmith then moves Sceat, gold and silver to the front, in that order (`sortTabs`, offset 4619819).
5. **A tab's packages.** A tab lists every visible package priced in its currency, whether or not that price comes first (`getEventPackagesByCurrencyType`, offset 13436678).

A package's prices come from `createCostList` (offset 7469677): `packagePriceC1` is coins, `packagePriceC2` is rubies, and `cost<Currency>` is that currency. Coins and rubies come first. No package of event 27 or 116 had two prices on 2026-12-19.

The Nomad and Khan shop (event 94) shows the same tabs by currency, Khan tablets and Khan medals. The Samurai shop (event 80) lists its row's `packageIDs` and any `PIDS`. The Armourer (event 27) lists its `PIDS`.

### How a card names and pictures a package

The Master Blacksmith's list item, `InfiniteScrollPackageShopListItem` (offset 11819592), draws `EventPackageVO.reward` and titles the card with that reward's `getNameTextId()`. `packages/bot-core/packageRewards.js` reads both the same way, and the Store's names and pictures come from it.

1. **The rewards.** `CollectableParserX2CEventPackages.createRewardList` (offset 7470324) lists every `add<Currency>`, then every `amount<Resource>`, then each field that is a reward's own key (`equipmentIDs`, `relicEquipments`, `lootBox`, `rewardBags`, `vipTime`, `vipPoints`, `gemIDs`), then `buildingID`, `unitID`, `constructionItemID`, `packageIDs` (a bundle gives the rewards of each package it holds), and `equipmentAmount`, `gemAmount` or `heroAmount` without listed ids (a random reward).
2. **Package or first reward.** `usePackageIcon` (offset 4096361) is true for a random reward, more than one reward, or more than one random item of a rareness. Then `reward` (offset 4102272) is the package itself, else the first reward.
3. **The name.** The package's `nameTextID` (offset 4096361) is `equipmentPackageName_<id>` when that text exists and the card shows the package, the package is one relic, or it has `ignoreResourceStorageCapacity`. Else it is the first reward's text: `currency_name_<assetName or Name>` (offset 730762), `ci_<appearance|primary|secondary>_<name>` plus `_premium` (offset 5648797, slot types 0 to 2 from the dll), `<name>_<type>_name` for a decoration and `<name>_name` for another building (offsets 3499811 and 3845426), `equipment_unique_<id>` or of its `reuseAssetOfEquipmentID` (offset 950222), `mysteryBox_boxName_<name>_<rarity>` for a loot box (offset 6113345), `ciMaterialSack_<size>_<rareness>`, or `_Focused` with the material's name as `{0}` (offset 4438791), `dialog_VipScreen_vipTime` and `dialog_VipScreen_premiumPoints_v2`, and the resource's own key such as `mead`. The client looks texts up without regard to case. The Buy window titles the package with this `nameTextID` (`ModernPackageShopBuyElementCommonInfoBundle`, offset 8434957), so the Store does too. The card of a single relic differs: it shows the relic's own name, such as "Undefined weapon" (offset 3073354). Confidence: high for the order and the keys, all read in code. On the 2026-12-19 lists the rule names every package of event 116 and all of event 27 but 479, which items 791.04 lacks.
4. **The picture.** A card that shows the package draws `Package<id>` when the game has that asset, else `EventPackageBundle_Default`, or `EventPackageBundle_Temporary` when a reward is equipment that runs out (`CollectableItemEventPackageVE.iconCreate`, offset 10359179). Otherwise the first reward's picture: `Collectable_Currency_<assetName or Name>` (offset 10276931), `<name>_<group>_<type>` for a unit or a building (`getVisualClassName`), `ConstructionItem_<Name>` for a construction item's effect (offset 2450145; the game also draws a frame of its slot and rarity), `Item_Unique_<reuse>` or `Hero_Unique_<reuse>` for unique equipment, and `Collectable_<name>` on `Collectable_BG_rarity_<rarity>` for a loot box (offset 10367567). Relics, material sacks, VIP, resources, coins and rubies are drawn from parts in shared libraries, so the Store keeps its glyph for them. The asset list is `ItemVersions.fill` in the live `ggs.dll`. Confidence: high for the asset names; the tool's cut of a sheet with several frames is a guess (see `tools/store-art/fetch.mts`).

### The Master Blacksmith window

The Master Blacksmith stands in the camp outside the castle ("Click to talk"). On 2026-12-09 its window held six tabs, each paid in its own currency (live, 2026-12-09):

| Tab | Currency | Balance as shown |
|---|---|---|
| 1 | Sceat, `sce` key `STP`, price field `costSceatToken` | 6,279 / 99,999 |
| 2 | Gold pieces, `sce` key `GTO`, price field `costGoldToken` | 132,188 |
| 3 | Silver pieces, `sce` key `STO`, price field `costSilverToken` | 89,507 |
| 4 | Imperial ducats, price field `costImperialDucat` | 0 / 2,000 |
| 5 | Rubies, `packagePriceC2` | the ruby balance |
| 6 | Fire Wyrm tokens, price field `costDragonriderLTPEToken` | 200 |

The 2026-12-09 notes called tab 1 "Blacksmith tokens" and gave tab 6 the price field `costRiftCoin`. Both were wrong. The game's English names are "Sceat" (`currency_name_sceatToken`) and "Fire Wyrm tokens" (`currency_name_dragonriderLTPEToken`), and 99,999 is Sceat's `softCap` in `currencyCaps`. The window shows a cap when the currency's `currencyCaps` row has one and `hideClientCapDisplay` is not 1. The tabs change with the events: on 2026-12-19 event 116 also sold Wintertide charms (`costXmasLTPEToken`) and an Offering Shard package.

The window shows its time left ("6.3 days" on the day). Each card shows the pack size, the name and the price. A card that costs more than the balance shows its price in red.

**Open.** Opening the window, and switching to any of its tabs, sends `gbc {CID, KID: 0}` in the main castle and gets `gbc {PL: []}` back. `PL` is the purchase-limit list, empty because nothing with a stock had been bought. The Armorer sends the same `gbc` when it opens (live, 2026-12-09).

**Buy.** The Buy dialog has a quantity slider and shows "Cost: 1 / 132.19k". One pack of package 3021 ("Gold to Silver": 1 gold piece for 2 silver pieces) sent:

```json
{"PID": 3021, "BT": 0, "TID": 116, "AMT": 1, "KID": 0, "AID": -1, "PC2": -1, "BA": 0, "PWR": 0, "_PO": -1}
```

`AMT` counts packs: the dialog said 2 because the pack holds 2. The server first pushed `sce [["GTO", 132187]]` and `sce [["STO", 89509]]`, the new balances, then replied with `{gcu, cpi, gui, grc, PID, AMT}`. That is the Armourer's request with the shop's event as `TID` (live, 2026-12-09).

**Event 116 is in `sei`.** The login sends several `sei` messages, each with the event list so far. On 2026-12-19 event 116 first came in the fifth, about 26 seconds after login, with `RS` 516,816 seconds (about 6 days) and 412 package ids in `PIDS`. Event 27 came in the second, with 67 (live, 2026-12-19). The 2026-12-09 notes said 116 was not in `sei` and that the gold and silver vendor was always open. They read only the first `sei` message, so that was wrong: 116 is a timed event like the others.

Against items version 791.04, the first prices of 116's 412 packages were: 111 silver pieces, 82 gold pieces, 81 Wintertide charms, 81 Fire Wyrm tokens, 23 Sceat, 18 rubies, 15 imperial ducats and 1 Offering Shard. For a player of level 70 and legend level 50, 263 of them are visible: the Wintertide charm and Fire Wyrm packages come in four legend level bands of about 20, and 17 gold packages are for levels 20 to 69. `shop-view.test.mjs` checks these counts.

**The Armorer** (event 27) sold ruby packages that day behind four tabs (Strong witch's brew 1,666 rubies, Purified water 100, Affluence tickets 8,000, and others). Its coin purchase in `armourer.js` was confirmed earlier, so nothing was bought there (live, 2026-12-09).

### Event shop command values

Every shop is one row of `SHOPS` in `packages/bot-core/shopTable.js`, and the table below is that file in words. `shop-table.test.mjs` fails when the two disagree. The Store (`shops.js`) and the Blacksmith and event shops plugins (P15) both read their rows from it, and the Store, the Armourer and those plugins build their `sbp` in `shops.js`. The native village and the Storm Islands shop still send their own (`BT` 3). The Store opens a shop with `gbc {CID, KID: 0}` in the main castle of kingdom 0, as the capture did. The Armourer module opens it in the castle its row names.

A shop is one event, and the bot does not list its tabs. `shopView.js` builds them from the game's data, as the client does (see [What a shop window shows](#what-a-shop-window-shows)). A tab is named by its currency, the key of the balance in the bot's `resources`: `coins`, `rubies`, or the name after `cost` in the price field with its first letter in lower case (`costSceatToken` is `sceatToken`). `gcu` fills coins and rubies, and `sce` fills the rest under the `Name` of the currency's `currencies` row.

`BT` is 0 and `TID` is the event id for every shop here. The client sends that for every `BuyPackagesEventVO` (`getBuyTypeId`, offset 4943075, and the `buyType` getter, offset 820245). Live purchases showed it for the Armourer, for event 116 and for event 94.

Each tab has one `trust` level in the code: `readOnly`, `store` or `automation`. A shop's row names the currencies it trusts, and every other tab is `readOnly`. The table shows them as two columns:

- **Store buys on** lists the tabs a player's own purchase from the Store may be sent on (`store` and `automation`). A tab is listed only from a live purchase on that tab, not from analogy with another tab. Any other tab can be read but never bought from, and `shops.js` refuses to build its request.
- **Plugins buy on** lists the tabs a plugin may buy from on its own (`automation`). The Store may buy there too.

| Shop | Event | `BT` | `TID` | Tabs first | Store buys on | Plugins buy on | Plugin |
|---|---|---|---|---|---|---|---|
| Armourer | 27 | 0 | 27 | `coins` | `coins` | `coins` | none |
| Master Blacksmith | 116 | 0 | 116 | `sceatToken`, `goldToken`, `silverToken` | `goldToken` | none | `eventShopBlacksmith` on `sceatToken` |
| Nomad and Khan shop | 94 | 0 | 94 | none | `khanTablet`, `khanMedal` | `khanTablet` | `eventShopNomadKhan` on `khanTablet` |
| Samurai shop | 80 | 0 | 80 | none | none | none | `eventShopSamurai` on `samuraiToken` |

**The Khan tablet purchase.** On 2027-01-02 one pack of package 3204 (1 Khan tablet for 150 coins) was bought in the client: `sbp {"PID": 3204, "BT": 0, "TID": 94, "AMT": 1, "KID": 0, "AID": -1, "PC2": -1, "BA": 0, "PWR": 0, "_PO": -1}`. The server pushed `gcu` and `sce [["KT", 514632]]`, then replied 0 with the new coins. The frames are in `packages/bot-core/test/fixtures/protocol/shops-20270102.json`.

**The Khan medal purchase.** On the same day one pack of package 3298 (1 Khan tablet for 7 Khan medals) was bought with the same request and its own `PID`. The server pushed `sce [["KM", 4287]]` and `sce [["KT", 514633]]`, then replied 0. The Store buys on that tab. No plugin does.

The client shows this shop as a tab of the Nomad window, and it opens that window only once the player has chosen a difficulty for event 72 (`sede {EID: 72, EDID: 301, C2U: 0}` for Easy, which can't be changed during the event). No trace shows what the server answers to a purchase before that choice. A refusal is logged and buys nothing.

**Tabs first.** The Master Blacksmith window puts Sceat, gold and silver first (`ApprenticeSmithEventDialog.sortTabs`, offset 4619819). The Armourer's window sorts its packages by kind, not by currency, so the Store puts the coin tab first, as it is the one the bot buys on.

**What a plugin sends.** Each event shop plugin automates one tab of its shop: the Master Blacksmith plugin the Sceat tab, the Nomad and Khan plugin the Khan tablet tab, and the Samurai plugin the Samurai token tab. `SHOPS` in `eventShopPlan.js` is derived from those rows, and a plugin has a command to send only when its tab is trusted for automation. Until then it writes what it would buy to the log and refuses to send, whatever the Log only switch says. The gold tab is trusted for the Store only, so no plugin buys there.

**What the Store reads.** A shop shows nothing while its event is not open, and the Store calls it closed. While it is open, `shopView.js` lists its packages from the `events` row's `packageIDs` and the `sei` entry's `PIDS`, hides the ones the client hides from the player's level and legend level (`gxp` `LVL` and `LL`), and makes the tabs. A package that is not on a tab can't be bought. The shape of a `gbc` `PL` entry is not known, so the Store shows a package's stock but not how many packs are left. A tab shows the currency's cap when the window does: the `softCap` of its `currencyCaps` row, unless `hideClientCapDisplay` is 1 (99,999 Sceat and 2,000 ducats).

**The King's Market services** are the rows of `SERVICES` in the same file, and the Store can hire all nine. The food overseer, the marauder, the tax collector and the drill instructor were hired live. The other five overseers send the food overseer's request with their own `T`, as the client does. The Store's hire works the price out first through `overseersProtocol.js`.

### Refusals

| Code | Name |
|---|---|
| 10 | `NOT_ENOUGH_CURRENCY1` |
| 145 | `NO_EVENT` |
| 154 | `STORAGE_CAPACITY_REACHED` |
| 158 | `PACKAGE_NOT_IN_EVENT` |
| 159 | `PACKAGE_NOT_FOUND` |
| 209 | `SPECIALEVENT_NOT_RUNNING` |
| 237 | `PACKAGE_MAX_BUY_REACHED` |
| 327 | `NOT_ENOUGH_SPECIAL_CURRENCY` |
| 444 | `TOO_MANY_PACKAGES` |

## Questions for the live trace

The trace of 2026-11-30 answered one of the eight questions and part of another. The trace of 2026-12-09 answered three more, and the client bundle with the probe of 2026-12-19 answered the question of the shop lists and balances. The 2026-12-09 trace hired no service (the marker says the hire dialog was cancelled), and it found no event shop to open: the marker for that step reads "no event shop found in time". The capture steps are in [capture-backlog.md](capture-backlog.md#checklist-for-the-asset-pvp-and-kings-market-trace).

### Answered

| Question | Answer |
|---|---|
| Does the King's Market offer more than one duration for a service, and which field picks it? | No. Every service showed one duration, so no field picks it. See [The window and its tabs](#the-window-and-its-tabs). |
| What does the `boi` reply hold for each running service? | A `BO` entry `{ID, RT}` per service, plus `PC` or `L`. `RT` is seconds left (live, 2026-12-09). See [Read the running services](#read-the-running-services). |
| Is a renew the same request as a hire, and does the reply give the new time left? | Yes. The extension was `ovs {T: 2, PO: -1}`, and the reply's `boi` carried the new `RT` (live, 2026-12-09). |
| What does the Master Blacksmith send when it opens, and how does it buy? | `gbc {CID, KID: 0}` on opening and on each tab, then `sbp` with `BT` 0 and the shop's event, 116, as `TID` (live, 2026-12-09). See [The Master Blacksmith window](#the-master-blacksmith-window). |
| Where does an event shop get its list and the balance of each event currency? | The list is the `events` row's `packageIDs` and the `sei` entry's `PIDS`, filtered and sorted as the client does (client). The prices come from `packages`, and each balance from `sce` under the currency's `currencies` row (live, 2026-12-09 and 2026-12-19). See [What a shop window shows](#what-a-shop-window-shows). |
| Which `T` does `ovs` send for each overseer, and which `BO` `ID` is which service? | They share the ids in the client's `BoosterConst`: wood 0, stone 1, food 2, honey 3, mead 4, beef 5, marauder 6, tax collector 8, drill instructor 10 (client; 2, 6, 8 and 10 confirmed live). |
| Does the game accept `bms`, `bis` and `btx` with `PO` -1? | Yes (live, 2027-01-02). |
| Does the client confirm rubies with a second request (code 440)? | Yes, above the amount the player picked (live, 2027-01-02). See [The ruby confirmation](#the-ruby-confirmation). |
| Do the King's Market pages send a price read before the hire? | No. Opening the window and switching its tabs sent none, and the client works the price out. See [Prices](#prices). |

### Still open

| Question | Why it matters |
|---|---|
| Does a purchase on the Master Blacksmith's other tabs and in the Samurai shop go through with `BT` 0 and the event as `TID`, as the client's code says? The gold tab, the Armourer's coins and both tabs of the Nomad and Khan shop have been bought live. | The Store and P15 buy only on a tab a live purchase confirmed. On 2027-01-02 the Samurai shop was not running, and the test account had 35 Sceat where the cheapest Sceat package costs 250. |
| What does a `gbc` `PL` entry hold? | The Store shows a package's stock but not how many packs are left. |
