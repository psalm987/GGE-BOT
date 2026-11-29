# Player attacks: the castle screen, generals and gear

This page is reference for the game commands that Player attacks (P10) needs: the attack screen on another player's castle, the Generals roster, assigning a General to a commander, and equipping gear. The bot picks the General only and never equips gear (operator, 2026-11-28). `eeq` is here so that the bot can recognise it, not so that it sends it. Nothing on this page was sent to the game. The sources and confidence levels are the ones in [assets.md](assets.md#sources).

## Two meanings of "general"

The game data uses "general" for two different things. Code and logs must keep them apart.

| Word in the game data | Means | Where |
|---|---|---|
| `wearerID` 2, `name` "general" | A commander, the lord who leads an army. `wearerID` 1, "baron", is a castellan. | `equipment_wearers`, `lords` |
| `generalID`, `GID` | A General, the hero assigned to a commander, with level, stars, skills and abilities | `generals`, `generalSkills`, `generalAbilities`, `generalSlots` |

This page says "commander" for the first and "General" for the second.

## The attack screen on a player's castle

`aci` is `C2SGetAttackCastleInfosVO`. The bot sends it today only for area type 17. `screenCommand` in `plugins/attack/attack.js` sends `abi` for type 11, no screen for type 24, and `adi` for every other type, which includes types 1, 3, 4, 12 and 22. The class name says "castle", so the client most likely sends `aci` for a player's main castle (1), outpost (4) and kingdom castle (12). That is an inference from the name. Landmarks have their own screens ([assets.md](assets.md#the-attack-and-conquer-screens)).

The request below is the capture of a kingdom 10 tower request. Its values are examples:

```json
{"TX": 450, "TY": 1003, "SX": 412, "SY": 977, "KID": 0}
```

| Field | Type | Meaning |
|---|---|---|
| `TX`, `TY` | number | The target castle's position |
| `SX`, `SY` | number | The source castle's position |
| `KID` | number | The kingdom |

The reply on a tower held `KID`, `HAWL`, `TX`, `TY`, `SCID`, `gaa`, `B`, `S`, `AS` and `gui` ([berimond-kingdom.md](berimond-kingdom.md#reading-the-defence-aci)). On a player's castle the target's owner info in `gaa` carries its protection: `RPT` peace and `RNP` beginner protection ([stationing.md](stationing.md#protection-fields)). Error 131 `TARGET_HAS_PEACE` refuses an attack on a castle with peace ([stationing.md](stationing.md#alliance-castles)). Error 132 `PLAYER_HAS_PEACE` reads, by its name, as a refusal for the attacker's own peace.

## Read the Generals roster

`gie {}` is `C2SGetGeneralsInfoVO`. The bot sends it at every login (`ggeBot.js`), and the reply's `G` is the list of the player's Generals (`protocols.js`, line `xtHandler.on("gie", ...)`). The bot reads two fields of each entry today:

| Field | Type | Meaning | Confidence |
|---|---|---|---|
| `GID` | number | The General's `generalID` | high (client, `LordVO`) |
| `SIDS` | number[] | The General's unlocked skill ids, rows of `generalSkills` | high (client, `LordVO`) |

The other fields of an entry, such as level, stars, abilities and whether the General is free, are not known. No capture of ours holds a `gie` reply.

The game data has the static half of the roster:

- `generals`: 37 rows. 17 have `isNPCGeneral` 0, such as 101 Toril and 119 Tizi. Each row has `attackSlots` and `defenseSlots`, a `generalRarityID`, a `maxLevel` of 100 and a `maxStarLevel`.
- `generalSlots`: each slot id lists the `abilityGroupIDs` it can hold.
- `generalAbilities`: 87 rows, one per ability and level, with an `abilityTriggerID` from `generalAbilityTriggers` (1 `preCombat`, 2 `everyXWaves`, 3 `yard`, 4 `postCombat`).
- `generalRarities`: the level and star costs per rarity.

A commander carries its General. Our capture's march (`UM.L` of a `cra` reply in `berimond-kingdom.json`) reads:

```json
{"ID": 3, "WID": 2, "VIS": 2, "GID": 119, "L": 90, "ST": 8}
```

`ID` is the commander (the `cra` sent `LID` 3), `WID` 2 marks a commander, and `GID` 119 is Tizi. `L` 90 and `ST` 8 fit the General's level and stars, within Tizi's 100 and 10. That reading is medium. `protocols.js` reads `L` as `generalLevel` and ignores `ST`.

On the attack screen, `B` is the defender's commander: `{DLID, GID, GEM, AE, GASAIDS, SIDS}`. `GASAIDS` reads as the General's chosen attack abilities. It was empty in the capture, so that is a guess.

## Assign a General

`cra` has no General field (the captured fields are in [assets.md](assets.md#the-clearing-attack)). The General goes with the commander, so the client must assign it before the attack.

`gla` is `S2C_GENERAL_ASSIGN_LORD`. `cmd-names.json` has no request class for `gla`. `gen-cmd-names.py` matches a request class only when its constant is defined in the game bundle. The other General requests, `gue`, `gsue` and `gaxp`, have request classes and no reply constant. That reads as the General feature's constants being split between the bundle and `ggs.dll`. The client most likely sends `gla` too, with its request constant in `ggs.dll`. That is an inference.

The fields are not known. A guessed request:

```json
{"LID": 3, "GID": 119}
```

| Field | Type | Meaning | Confidence |
|---|---|---|---|
| `LID` | number | The commander, as `cra` names it | low (guess) |
| `GID` | number | The General's `generalID` | low (guess) |

A General has attack slots and defence slots, so the request may also name the wearer, a castellan or a commander. Error 97 `MISSING_GENERAL`, 222 `LORD_IN_MOVEMENT`, 256 `LORD_IS_USED` and 404 `LORD_NEEDED` are the likely refusals (error codes, by name).

Never sent by the bot, and listed so that a trace can be read:

| Request | Client class or reply | What it does, from the name |
|---|---|---|
| `gaae` | `S2C_GENERALS_SET_ABILITIES` | Chooses a General's abilities |
| `guse` | `C2SGeneralUnlockSkillVO` | Unlocks a skill |
| `gue` | `C2SGeneralUnlockVO` | Unlocks a General |
| `gsue` | `C2SGeneralStarUpgradeVO` | Raises a General's stars |
| `gaxp` | `C2SGeneralAddXpVO` | Gives a General experience |
| `grf`, `grs` | `C2SGeneralResetFlagsVO`, `S2C_GENERAL_RESET_SKILLS` | Resets |
| `gcs` | `C2SGeneralsHUBStatusVO` | The Generals hub's state |

## Equip gear

`eeq` is `C2SEquipEquipmentVO`, reply `S2C_EQUIP_EQUIPMENT`. The fields are not known. A guessed request:

```json
{"LID": 3, "EID": 51234567}
```

| Field | Type | Meaning | Confidence |
|---|---|---|---|
| `LID` | number | The commander or castellan | low (guess) |
| `EID` | number | The item's id, `EQ[i][0]` of the lord | low (guess) |

A lord's gear is its `EQ` list, each item `[id, slot, wearer, rarity, graphic, effects, uniqueID, setID, enchantment, duration, gemID, type, relic data]` (`Lord` in `protocols.js`, high, client). `equipment_slots` names 6 slots: 1 armor, 2 weapon, 3 helmet, 4 artifact, 5 skin and 6 hero. The inventory arrives in the `gei` push (`S2C_GET_EQUIPMENT_INVENTORY`). The refusals, by name, are 214 `EQUIPMENT_NOT_FOUND`, 219 `INVALID_LORD_ID`, 221 `EQUIPMENT_NOT_APPLICABLE`, 222 `LORD_IN_MOVEMENT`, 286 `COOLING_DOWN_EQUIPMENT` and 379 `TARGET_EQUIPMENT_INVENTORY_FULL`.

## Questions for the live trace

The capture steps are in [capture-backlog.md](capture-backlog.md#checklist-for-the-asset-pvp-and-kings-market-trace).

| Question | Why it matters |
|---|---|
| Does the client send `aci` for the attack screen on a player's main castle, outpost and kingdom castle? What does the reply hold for a player target? | P10 must open the same screen as the client. |
| What does one `gie` entry hold beyond `GID` and `SIDS`: level, stars, unlocked abilities, a busy flag? | P10 shows the roster and must never hard-code it. |
| What request does the client send when the player assigns a General to a commander, with which fields, and what is the reply? Is it `gla`? | P10's only new write. |
| Does the assignment last, or does it have to be sent before each attack? Does the attack screen show the assigned General in `gli`? | Decides whether P10 assigns once or per attack. |
| What do `GASAIDS`, `L` and `ST` hold for a General with abilities? | Confirms the roster fields. |
| What are the fields of `eeq` and its reply? Low priority. Read them from the client code, because the trace does not equip an item. | Recognising the command in a trace. The bot never sends it. |
