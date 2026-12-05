# Player attacks: the castle screen, generals and gear

This page is reference for the game commands that Player attacks (P10) needs: the attack screen on another player's castle, the Generals roster, assigning a General to a commander, and equipping gear. The bot picks the General only and never equips gear (operator, 2026-11-28). `eeq` is here so that the bot can recognise it, not so that it sends it. The first version of this page was written offline. The live trace of 2026-11-29 and 2026-11-30 on the second test account (client build 1173016) then confirmed `aci` on a player's main castle, the `gie` entry, `gla` and the `gli` reply. Those facts are marked "live" and name their fixture in `packages/bot-core/test/fixtures/protocol/`. Every other fact keeps its earlier confidence. The sources and confidence levels are the ones in [assets.md](assets.md#sources).

## Two meanings of "general"

The game data uses "general" for two different things. Code and logs must keep them apart.

| Word in the game data | Means | Where |
|---|---|---|
| `wearerID` 2, `name` "general" | A commander, the lord who leads an army. `wearerID` 1, "baron", is a castellan. | `equipment_wearers`, `lords` |
| `generalID`, `GID` | A General, the hero assigned to a commander, with level, stars, skills and abilities | `generals`, `generalSkills`, `generalAbilities`, `generalSlots` |

This page says "commander" for the first and "General" for the second.

## The attack screen on a player's castle

`aci` is `C2SGetAttackCastleInfosVO`. The client sends it for a player's main castle (area type 1), in two clicks (live, `attack-screen-player-20261129.json`):

1. The castle's attack button sends nothing. It opens the "Start attack" dialog.
2. The green check on that dialog sends `aci`. The client then sends `gas {}` to read the attack presets.

The trace did not open the screen on an outpost (type 4) or a kingdom castle (type 12), so the request for those two stays unconfirmed. The class name is the only evidence that they use `aci`.

`screenCommand` in `plugins/attack/attack.js` sends `aci` for type 17 and, since P10, for type 1 (a player's main castle). It sends `abi` for type 11, no screen for type 24, and `adi` for every other type, which includes types 3, 4, 12 and 22. Type 1 had `adi` before. No other plugin attacks a player's main castle, so only the Player attacks plugin (`attackCastleLords.js`) is affected. Outposts and kingdom castles keep `adi` until a trace shows what the client sends. Landmarks have their own screens ([assets.md](assets.md#the-attack-and-conquer-screens)).

The request on a player's main castle in the Great Empire. The positions are masked:

```json
{"TX": 200, "TY": 200, "SX": 100, "SY": 100, "KID": 0}
```

| Field | Type | Meaning |
|---|---|---|
| `TX`, `TY` | number | The target castle's position |
| `SX`, `SY` | number | The source castle's position |
| `KID` | number | The kingdom |

The reply has code 0 and these keys (live). A tower's reply ([berimond-kingdom.md](berimond-kingdom.md#reading-the-defence-aci)) differs where noted.

| Key | Holds |
|---|---|
| `KID`, `TX`, `TY` | The request's kingdom and target position |
| `HAWL` | A number, 3 here. The meaning is not known. A tower reply has it too. |
| `SCID` | The id of the source castle. It matched the castle at `SX`, `SY`. |
| `gaa` | `{KID, uap, AI}`. `AI` is the target area `[type, x, y, castleId, ownerId, ..., name, ...]`, with type 1 here. It holds no owner info. |
| `E` | The target owner's crest: `{BGT, BGC1, BGC2, SPT, S1, SC1, S2, SC2, IS}`. The same keys sit in the crest of the owner info in a map `gaa` reply, which is how the match was made (inferred). |
| `gui` | Our own inventory: `{I, SHI, HI, TU}`. `I` is a list of `[wodID, count]`. |
| `gli` | Our own castellans `B` and commanders `C`, as `gli` returns them |
| `AE` | A list of `[effect id, values, source tag]`. The tags seen are `CS`, `GE`, `RH` and `DE`. The meaning is not known. |

A tower reply also has `B`, `S` and `AS`, the defender and the spy data. A player's castle has none of them. The reply holds no protection field either. The owner info of the target is in the map `gaa` reply the client read earlier (`gaa {KID, AX1, AY1, AX2, AY2}`, recorded in the same session but not kept in the fixture). That entry holds `RPT` peace and `RNP` beginner protection ([stationing.md](stationing.md#protection-fields)), with 0 and -1 on our target. Error 131 `TARGET_HAS_PEACE` refuses an attack on a castle with peace ([stationing.md](stationing.md#alliance-castles)). Error 132 `PLAYER_HAS_PEACE` reads, by its name, as a refusal for the attacker's own peace. The trace sent no attack, so it saw neither.

## Read the Generals roster

`gie {}` is `C2SGetGeneralsInfoVO`. The bot sends it at every login (`ggeBot.js`), and the reply's `G` is the list of the player's Generals (`protocols.js`, line `xtHandler.on("gie", ...)`). The bot reads two fields of each entry today. The live reply of the test account (`generals-assign-20261130.json`, `gie_1`) holds one General:

```json
{"GID": 104, "XP": 32400, "ST": 0, "IN": 0, "LU": 0, "W": 74, "D": 2, "SIDS": [104001, 10410183, 10410153, 10410013], "GASAIDS": [[101041, 10153], [101042, 10013]]}
```

| Field | Type | Meaning | Confidence |
|---|---|---|---|
| `GID` | number | The General's `generalID` | high (client, `LordVO`, and live) |
| `SIDS` | number[] | The General's unlocked skill ids, rows of `generalSkills` | high (client, `LordVO`, and live) |
| `XP` | number | The General's experience points, an inference from the name | medium |
| `ST` | number | The General's stars. It equals `ST` in the commander's `gli.C` entry (0 here), an inference. | medium |
| `GASAIDS` | number[][] | The chosen attack abilities, each `[slot id, ability id]`. The ability id is also the tail of an `SIDS` entry, such as 10153 in 10410153. That is an inference from the digits. | medium |
| `IN`, `LU`, `W`, `D` | number | Not known. The values were 0, 0, 74 and 2. | low |

The entry has no `L`. A General's level is in the commander's entry of `gli.C`, as `L` (10 for General 104), next to `GID` and `ST`. The entry has no busy flag. A General that a commander carries shows as that commander's `GID` in `gli.C`, so the roster can be matched against `gli.C` (inferred). The test account has one General, so the trace did not show a roster of several.

The game data has the static half of the roster:

- `generals`: 37 rows. 17 have `isNPCGeneral` 0, such as 101 Toril and 119 Tizi. Each row has `attackSlots` and `defenseSlots`, a `generalRarityID`, a `maxLevel` of 100 and a `maxStarLevel`.
- `generalSlots`: each slot id lists the `abilityGroupIDs` it can hold.
- `generalAbilities`: 87 rows, one per ability and level, with an `abilityTriggerID` from `generalAbilityTriggers` (1 `preCombat`, 2 `everyXWaves`, 3 `yard`, 4 `postCombat`).
- `generalRarities`: the level and star costs per rarity.

A commander carries its General. Our capture's march (`UM.L` of a `cra` reply in `berimond-kingdom.json`) reads:

```json
{"ID": 3, "WID": 2, "VIS": 2, "GID": 119, "L": 90, "ST": 8}
```

`ID` is the commander (the `cra` sent `LID` 3), `WID` 2 marks a commander, and `GID` 119 is Tizi. `L` 90 and `ST` 8 fit the General's level and stars, within Tizi's 100 and 10. The live `gli` of the test account confirms the reading: commander 0 carries `{"ID": 0, "WID": 2, "GID": 104, "L": 10, "ST": 0}`, and a commander without a General has `GID` -1 and no `L` or `ST` (`generals-assign-20261130.json`). `protocols.js` reads `L` as `generalLevel` and ignores `ST`.

On the attack screen, `B` is the defender's commander: `{DLID, GID, GEM, AE, GASAIDS, SIDS}`. `GASAIDS` reads as the General's chosen attack abilities. It was empty in the tower capture. The live `gie` entry of our own General shows its shape, above.

## Assign a General

`cra` has no General field (the captured fields are in [assets.md](assets.md#the-clearing-attack)). The General goes with the commander, so the client must assign it before the attack.

`gla` is `S2C_GENERAL_ASSIGN_LORD`. `cmd-names.json` has no request class for `gla`, because `gen-cmd-names.py` matches a request class only when its constant is defined in the game bundle. The client sends `gla` all the same (live, `generals-assign-20261130.json`). Its request constant most likely sits in `ggs.dll`, like the constants of the other General requests `gue`, `gsue` and `gaxp`.

The request has two fields:

```json
{"LID": 0, "GID": 104}
```

| Field | Type | Meaning | Confidence |
|---|---|---|---|
| `LID` | number | The commander's `ID` in `gli.C`. It is not the castellan's `ID` in `gli.B`. | high (live) |
| `GID` | number | The General's `generalID`. -1 unassigns the commander's General. | high (live) |

The sequence the client sent, one click each, on the test account:

| Step | Request | Reply |
|---|---|---|
| Unassign | `gla {LID: 0, GID: -1}` | `{gli: {B, C}, GID: -1}` |
| Read the equipment inventory | `gei {}` | `{I: [...]}` |
| Assign | `gla {LID: 0, GID: 104}` | `{gli: {B, C}, GID: 104}` |
| Read the equipment inventory | `gei {}` | `{I: [...]}` |

Both `gla` replies have code 0. `gli` in the reply is the full lords list as `gli {}` returns it, castellans in `B` and commanders in `C`, with the change applied: commander 0 has `GID` -1 and no `L` or `ST` after the unassign, and `GID` 104, `L` 10 and `ST` 0 after the assign. `GID` repeats the General that was set. The client sends `gei {}` after every `gla`. Nothing in the trace shows whether the server needs it.

Opening the Generals screens is not silent. About 3.7 s after the click that opened them, the client sent `gnr {}`, `ggm {}`, `gei {}` and `gli {}`, and none of them changes anything. It did not send `gie {}` again. The roster is the one read at login.

The assignment lasts. It is server state: `gbd.gli` at login showed General 104 on commander 0 in all three recorded sessions, two on 2026-11-29 and one on 2026-11-30. The earliest of them came before the `gla` pair, and no login followed the pair, so the trace never showed a login straight after a `gla`. So an assignment does not have to be sent before each attack. The attack screen shows the assignment: the `aci` reply carries our own `gli`, with `GID` 104 on commander 0 (`attack-screen-player-20261129.json`).

The refusals not seen are 97 `MISSING_GENERAL`, 222 `LORD_IN_MOVEMENT`, 256 `LORD_IS_USED` and 404 `LORD_NEEDED`, by name only. No request was refused in the trace.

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

**Which kind of lord an item is for.** The item's `wearer` field (`item[2]`) is read as the game's `wearerID` from `equipment_wearers`: 2 is a commander and 1 a castellan. Equip sell (`sellStoredEquipment`, option `sellWearer`) filters on it. Confidence is medium. The field list above comes from the client's `Lord` class and `wearerID` is the data's own name for the kind, but no capture of a `gei` reply is on file, so the values stored items carry are unconfirmed. The plugin therefore treats any value other than 1 or 2 as an unknown kind and keeps that piece when one kind is chosen. The default is both kinds, which never reads the field. A capture to settle it needs one `gei {}` reply from an account that holds loose commander gear and loose castellan gear, with the rows of a few pieces of each named by hand.

## Questions for the live trace

The trace of 2026-11-29 and 2026-11-30 answered most of them. The capture steps are in [capture-backlog.md](capture-backlog.md#checklist-for-the-asset-pvp-and-kings-market-trace).

### Answered

| Question | Answer |
|---|---|
| What does one `gie` entry hold beyond `GID` and `SIDS`? | `XP`, `ST`, `IN`, `LU`, `W`, `D` and `GASAIDS`. It has no level and no busy flag. The level is `L` in `gli.C`. See [Read the Generals roster](#read-the-generals-roster). |
| What request does the client send when the player assigns a General, and what is the reply? Is it `gla`? | Yes, `gla {LID, GID}`. `LID` is the commander's `ID` in `gli.C` and `GID` -1 unassigns. The reply is `{gli: {B, C}, GID}` and the client then sends `gei {}`. See [Assign a General](#assign-a-general). |
| Does the assignment last, or must it be sent before each attack? Does the attack screen show the General in `gli`? | It lasts, and `gbd.gli` shows it at login. The `aci` reply carries `gli` with the General on its commander. |
| What do `GASAIDS`, `L` and `ST` hold for a General with abilities? | `GASAIDS` holds `[slot id, ability id]` pairs, `L` the level (10) and `ST` the stars (0). The test General has two chosen abilities and no stars. |

### Partly answered

| Question | What is known | What is open |
|---|---|---|
| Does the client send `aci` for the attack screen on a player's main castle, outpost and kingdom castle? What does the reply hold for a player target? | Main castle: the green check on the "Start attack" dialog sends `aci`, and the reply keys are in [the attack screen](#the-attack-screen-on-a-players-castle). | Outpost and kingdom castle. The test account owns no outpost, and its kingdom castles (type 12) were not opened as an attack target. |

### Still open

| Question | Why it matters |
|---|---|
| What are the fields of `eeq` and its reply? Low priority. Read them from the client code, because the trace does not equip an item. | Recognising the command in a trace. The bot never sends it. |

## What the Player attacks plugin sends

`plugins/attack/attackCastleLords.js` reads each ready profile's target with `gaa` (a one-spot read of the map), the Generals roster with `gie`, and the game's attack presets with `gas` when a profile names a preset slot. While a profile cannot send, it reads that target at most once an hour, and it does not read a profile that is done or held by the daily limit. It sends nothing else while Log only is on or while `PLAYER_ATTACK_CONFIRMED` in `playerAttackPlan.js` is false, and that constant is false. The `cra` for a player target is the open question: the captured fields are an NPC target's, and the trace sent no attack on a player. Only a captured `cra` on a player's main castle lets the constant change. With it true and Log only off, the plugin would send, in order and for a type 1 target only, `gla {LID, GID}` when the commander carries another General, `aci`, then `cra` built as for an NPC target with the wave plan of the profile. The attack screen and the General assignment are confirmed. The `cra` fields for a player target are not.

### What is checked before each command

`attackOnce` asks `allowed()` before `gla`, again after the pause that follows `gla`, and once more after `aci` has returned, just before it calls `sendAttack`. `allowed()` reads the saved settings again, so Log only, the daily limit and a paused or deleted profile hold the attack at those three points. It does not cover what `sendAttack` does after that. With `humanize.attack_dialog` on, `sendAttack` in the shared `plugins/attack/attack.js` waits about 2 to 5 seconds and sends `gas` and `gdi` (`openAttackDialog`) before `cra`, and it takes no guard, so a change to the settings made in that window does not stop the `cra`. This must be closed before `PLAYER_ATTACK_CONFIRMED` flips: `sendAttack` has to take a pre-send check that runs after `openAttackDialog` and just before `commitSend`.
