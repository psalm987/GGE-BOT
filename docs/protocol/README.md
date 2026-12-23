# Game protocol notes

These pages describe the game commands that four planned plugins need: Foreign Lords glory attacks, Bloodcrow glory attacks, Auto Station and tooling. Each page is reference: request and reply fields, costs, limits and how sure each fact is.

| Page | Covers |
|---|---|
| [invasions.md](invasions.md) | Foreign Lords and Bloodcrow events, camps, targets, difficulty, points and glory |
| [banners.md](banners.md) | Glory banners, the wave tool slots, support tools (`AST`) and the courtyard wave (`RW`) |
| [dethrone.md](dethrone.md) | Replacing an invader camp with `rae`, and what it costs |
| [stationing.md](stationing.md) | Sending troops to an ally castle with `cds`, recalling them, opening gates and the protection fields |
| [tools.md](tools.md) | Workshop production, Sceat tool levels, the armourer and the coin cap |
| [recruit-tools.md](recruit-tools.md) | Ordering troops and tools with `bup`, the production lists as captured, and what is still unknown |
| [event-camps.md](event-camps.md) | The side of a Berimond invasion camp, how Daimyo castles are attacked and read, and the aquamarine packages of the Storm Islands shop |
| [vip-commanders.md](vip-commanders.md) | Premium ("VIP") commanders, the free daily allowance per VIP level, the `vip` push and what a capture must still confirm |
| [wheel.md](wheel.md) | The Wheel of Fortune and the Wheel of Unimaginable Affluence: the spin, the tickets, the event list and what is never sent |
| [nomad-khan.md](nomad-khan.md) | Nomad and Khan camps of event 72, rage and taunts, the points a defended taunt earns, and the castle defence commands `dfc`, `dfw`, `dfm` and `dfk` |
| [battle-reports.md](battle-reports.md) | The `sne` push that announces a battle report, reading it with `bls`, and the glory and loot of one hit |
| [castle-state.md](castle-state.md) | The castle the player is in, when the bot joins again, the production lists in a join, and which castle updates keep old values |
| [castle-layout.md](castle-layout.md) | The ground plan in a castle's `gca` block: buildings, ground and expansion pieces, free and expansion spots, and build times |
| [build.md](build.md) | Building and upgrading in a castle with `ebu`, `eup` and `eud`, expansions with `ebe`, the chest, time skips, which buildings a plan may name, the requests never sent and the hook for Build Supply, from Lazy Lord's source |
| [commander-bonuses.md](commander-bonuses.md) | Where a commander's bonuses come from (gear, relics, gems, sets, its own effects, its general) and how they are totalled per target |
| [event-list.md](event-list.md) | The running events from `sei`, `eventStart` and `eventStop`, the end-time backstop and the event gate for event-only plugins |
| [movements.md](movements.md) | How a march ends: the `mrm` push, when the bot counts a march as over, and why `dms` is not a movement command |
| [berimond-kingdom.md](berimond-kingdom.md) | Kingdom 10 watchtowers: finding one with `fnt`, spying, `aci`, attacking from the Berimond camp, faction points, and moving troops in with `kut` and `msk` |
| [presets.md](presets.md) | The player's in-game army presets: listing them with `gas`, saving with `sas`, and how a preset becomes the slots of a `cra` |
| [attacks.md](attacks.md) | The attack screen (`adi`, `abi`, `aci`), the daily count, what each refusal means, how targets are judged ready, the commander safety net, difficulty unlocks, wave plan limits and spy reports |
| [heal.md](heal.md) | The hospital: opening it with `hfl`, healing with `hru`, the `PIDL` slots and which troops heal for coins |
| [alliance-help.md](alliance-help.md) | Asking the alliance for help with `ahr` (no reply on success, confirmed by `ahh`), and the `ahl`/`ahh`/`ahd` help list |
| [blade-coast.md](blade-coast.md) | Blade Coast (event 4): the maps, the camp, troop and goods transfers, ports, island attacks and the requests never sent, all from Lazy Lord's capture |
| [troop-transfer.md](troop-transfer.md) | Sending troops and tools between kingdoms with `kut`, skipping the transfer with `msk`, and the one-transfer-per-kingdom rule |
| [alliance-donation.md](alliance-donation.md) | Giving resources and coins to the alliance's funds with `gdr` and `ado`, and the refusals that end a round |
| [native-village.md](native-village.md) | The native villages of the three kingdoms: their packs and prices, opening one with `gbc`, buying with `sbp` `BT` 3, and full building item storage |
| [crafting.md](crafting.md) | The Refinery and the Toolsmith: reading the buildings with `crin`, crafting with `crst`, renting slots with `crun`, research with `rei`, effect 616 unlocks and the slot model, from Lazy Lord's source |
| [colossus.md](colossus.md) | Giving wood and stone to the Colossus with `cde`, the kept share, and waiting out refusal 209 when no event runs |
| [storm-transfer.md](storm-transfer.md) | Goods transfers into the Storm Islands with `kgt` and `msk`, the one-transfer slot that mead, food and Build Supply share, the 10% lost on the way, the arbiter's priority rule and API, and how Build Supply sends wood and stone for Build |
| [carts.md](carts.md) | Sending resources by market cart with `crm`, reading the markets with `cmi`, the carts' way back, checking the target with `gaa`, and how a cart's load is worked out and learned |
| [gge-tracker.md](gge-tracker.md) | gge-tracker.com's fortress and Storm fort timetables: the opt-in, the three endpoints the runner reads, what each request sends, the cache windows and how the plugins still check each target in the game |
| [assets.md](assets.md) | Capitals and metropolises for the Asset Monitor: their area types, how an owned one and an occupation show, the `ali`, `cci` and `cti` screens and what only the trace can confirm |
| [pvp.md](pvp.md) | Player attacks: the `aci` screen on a player's castle, the Generals roster (`gie`), assigning a General (`gla`), gear (`eeq`) and the two meanings of "general" |
| [kings-market.md](kings-market.md) | The King's Market services (`ovs`, `bms`, `bis`, `boi`) for Overseers, and the event shops' `sbp` variants for Blacksmith and event shops |
| [global-effects.md](global-effects.md) | The global effect events (610, 612), the boosts they sell (`GEB`), `bie` and buying a boost with `agb`, for Accelerated movement in Overseers |
| [rift-raid.md](rift-raid.md) | Rift Raid (event 133): the portal (area type 43, owner -1202), the boss state (`BSE`, `bbs`), the player's points (`BLPP`, `pep`), the reward tables and what is not done yet, all from Lazy Lord's source |
| [advisors.md](advisors.md) | The Nomad, Samurai and Berimond attack advisors: activating with `aa`, the `aao` overview, the advisor `cra` fields `AAT`, `AAC` and `AASM`, chain movements and cancelling with `mcm` |
| [capture-backlog.md](capture-backlog.md) | What the 2026-11-21 trace captured, the features that still need a capture, and a checklist for the next trace |

## How the findings were obtained

The study read the public HTML5 client and its static data as text on 2026-11-17. It executed no client code, opened no socket and used no account.

| File | Source |
|---|---|
| `Game.bundle.58d319efe36aacf6c6ab.js` | Game code, 15.9 MB, with class names intact |
| `dll/ggs.dll.1510ece3613739fd91ea.js` | Shared constants and enums |
| `items/items_v789.02.json` | Game data: units, tools, packages, events and costs |
| `lang/en.json` (version 4403) | English strings |

All four come from `https://empire-html5.goodgamestudios.com/default/index.html` and the files it names.

The client sends a request with `sendCommandVO`, which writes `JSON.stringify(vo)` (D@455752). A request is therefore exactly the fields of its `C2S*VO` class, in the order the constructor assigns them.

### Offsets

`G@n` is a byte offset into `Game.bundle.58d319efe36aacf6c6ab.js`. `D@n` is a byte offset into `ggs.dll.1510ece3613739fd91ea.js`. The offsets are valid for those two builds only. To read the code at an offset, run `tools/protocol/ctx.py` with a pattern from the cited line.

### Confidence

| Level | Meaning |
|---|---|
| high | Read directly from client code or game data. |
| medium | Inferred from the client. The server can differ. |
| low | The client does not show it. |

Each page ends with a table that gives every fact its level and the single live read or action that would confirm it.

## Fixtures and data

`packages/bot-core/test/fixtures/protocol/` holds one JSON file per area. Each file is derived from the client, not captured from a session, and its `_label` field says so. Replace a fixture with sanitised captured frames after a live check confirms it.

`docs/protocol/data/` holds the tables the pages draw on:

| File | Rows |
|---|---|
| `fame-tools.tsv` | The 53 tools with a `fameBonus` |
| `armorer-packages.tsv` | Every armourer package, with prices, stock and level limits |
| `tool-unlocks.tsv` | Each Sceat skill and research that enables or disables a workshop tool |
| `error-codes.tsv` | The 433 server error codes. `packages/bot-core/err-classes.json` sorts them into severe and "not now" for the logs |

To regenerate the tables and fixtures from a newer client, follow [`tools/protocol/README.md`](../../tools/protocol/README.md).

## Live checks

Each open item needs one live read or action. The reads cost nothing and happen at login. The actions are for a second, expendable account.

| Check | Confirms | Cost |
|---|---|---|
| Log the login `sei` frame | `sei` fields for events 71, 103 and 27 ([invasions](invasions.md), [dethrone](dethrone.md), [tools](tools.md)) | None |
| Log one `ain` reply | `ain` member entries include `AP` ([stationing](stationing.md)) | None |
| Log the `skl` reply and compare `SIDS` with the recruit list | Sceat tool levels ([tools](tools.md)) | None |
| Log `OGC` from `gcl` or `dcl` on two different days | When the open-gate counter resets ([stationing](stationing.md)) | None |
| Log `gcu.C1` on an account with many coins | The coin cap ([tools](tools.md)) | None |
| One Foreign Lords attack with 1 Flag (660), then one without, comparing the `pep` deltas | Banner acceptance and stacking ([banners](banners.md)) | 125 coins and the attack |
| Station 1 cheap unit with `WT:1` without sending `sdi`, then recall it with `mcm` | `cds` without `sdi`, and recall ([stationing](stationing.md)) | Travel coins |
| Queue 1 ladder (614) with `bup` | `bup` on list 1 ([tools](tools.md)) | 28 wood, 12 stone |
| Buy armourer package 28 once | Armourer `sbp` ([tools](tools.md)) | 220 coins |
| One Exile dethrone | The `rae` reply and the dethrone counts ([dethrone](dethrone.md)) | 24,000 coins for the first |

Skip `mos`. Opening the gates costs at least 450 rubies, and the client already shows its request, reply and cost formula.
