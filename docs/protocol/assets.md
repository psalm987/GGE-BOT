# Capitals and metropolises: area types, occupation and the conquer screens

This page is reference for the game commands the Asset Monitor needs. The Asset Monitor watches the capitals and metropolises a player owns and sends a clearing attack when another player occupies one. The first version was the offline half of P8, written before any trace. The live trace of 2026-11-29 and 2026-11-30 on the second test account (client build 1173016) then answered one of the questions below and part of another. The recording holds no `ali`, `cci`, `cti`, `coi`, `adi` or `abi`, and the account owns no capital, metropolis or outpost. [Questions for the live trace](#questions-for-the-live-trace) lists what is answered and what is still open.

## Sources

The study ran on 2026-11-29 and opened no socket. The client bundle was not on disk, and the study did not download it, so no request class could be read field by field.

| Source | What it gives |
|---|---|
| `tools/trace/cmd-names.json` | Each wire code with its client request class (`C2S...VO`) and reply constant (`S2C_...`), generated from the client bundle by `tools/trace/gen-cmd-names.py` |
| `items_v789.02.json` | Game data, the same version the [README](README.md) cites |
| `lang/en.json` | The client's English strings |
| `docs/protocol/data/error-codes.tsv` | The server's refusal codes |
| `packages/bot-core/test/fixtures/protocol/berimond-kingdom.json` | Our capture of 2026-11-26 with `aci` and `cra` |
| `packages/bot-core/test/fixtures/protocol/attack-screen-player-20261129.json` | The live `aci` and `gas` on a player's main castle, masked |
| the `gbd` push of the live sessions | The `gcl` and `boi` shapes in this page and in [kings-market.md](kings-market.md). No fixture keeps it, so the shapes are written out in the text. |

Confidence uses the levels in the [README](README.md). The Source column says which of the rows above backs each fact, or "guess".

## Area types

The world map, the castle list and every movement give an area as `[type, x, y, ...extraData]` (`GAAAreaInfo` in `packages/bot-core/protocols.js`).

| Type | Area | In `areaTypes.js` | Evidence | Confidence |
|---|---|---|---|---|
| 3 | Capital | `capital` | Five level 1 buildings with `comment1` "Capital", the Palace (`wodID` 224) among them, have `onlyInAreaTypes` 3. `emptyAreas` has an unowned type 3 area in kingdoms 0, 1, 2 and 3. | high |
| 22 | Trading metropolis | `metropolis` | Level 1 buildings with `onlyInAreaTypes` 22 include the Emporium (`wodID` 486) and the Metropolstorage (491), both with `comment1` "Metropolis", and building 1874, whose `comment1` is "Metropolis booster building". `emptyAreas` has an unowned type 22 area in kingdom 0 only. | high |
| 23 | Royal tower | missing | `emptyAreas` has type 23 with `lordID` -211. Alliance effects such as `allianceTravelMarketBoost` list 22, 23, 26 and 28 together. The game data never names it, so the name is inferred. | medium |
| 26 | Monument | missing | The same as 23, and the name is inferred too | medium |
| 28 | Laboratory | missing | `emptyAreas` has type 28 in kingdoms 0 to 3, and `laboratories` has a `kID`. The game data never names it. | medium |

To check the two high rows again, download the client data with `tools/protocol/fetch.sh` and run this from `tools/protocol/dl/items`:

```sh
python3 -I -c 'import glob, json; d = json.load(open(glob.glob("items_v*.json")[0])); print([(b["wodID"], b.get("comment1"), b["onlyInAreaTypes"]) for b in d["buildings"] if b.get("onlyInAreaTypes") in ("3", "22") and b.get("level") == "1"])'
```

`areaTypes.js` has `metropolis: 22` since the Asset Monitor (`assetMonitorPlan.js`), the first code that reads it.

The game limits ownership. Error 194 `ALREADY_HAS_CAPITAL` and error 252 `ALREADY_HAS_METROPOL` refuse a second capital or metropolis. The string for 252 reads "You can't control more than one trading metropolis at once." Error 429 `MAX_CONQUERABLE_ALLIANCE_LANDMARKS_REACHED` reads, by its name, as a limit for the whole alliance.

## How an owned capital or metropolis shows

`gcl` and `dcl` list the player's castles by kingdom. Each entry's `AI` is the area, so an owned capital is an entry whose `AI[0]` is 3 and an owned metropolis one whose `AI[0]` is 22. `CastleAreaInfo` in `protocols.js` reads `AI` this way for every owned castle. The bot already treats type 3 as a castle that can take resources (`RECEIVING` in `plugins/sendResources.js`). The live `gbd` of the test account (2026-11-29 and 2026-11-30) confirms the shape for the two types it owns, and it holds no type 3 or type 22 entry, so those two stay medium. Its `gcl` is `{PID, C}` with one element of `C` per kingdom, `{KID, AI: [{AI, AOT, TA}]}`:

```json
{"PID": 2000001, "C": [
	{"KID": 0, "AI": [{"AI": [1, 100, 100, 1000001, 2000001, 5, 5, 5, 5, 2, "<castle>", 0, 0, -1, -1, -1, 0, 0, [], 0], "AOT": -1, "TA": -1}]},
	{"KID": 1, "AI": [{"AI": [12, 101, 101, 1000002, 2000001, 5, 3, 2, 1, 1, "<castle>", 0, 0, -1, -1, -1, 1, 0, [], 0], "AOT": -1, "TA": -1}]},
	{"KID": 4, "AI": []}
]}
```

The values are masked and trimmed to kingdoms 0, 1 and 4. The account has a main castle (type 1) in kingdom 0 and one kingdom castle (type 12, `externalKingdom`) in each of kingdoms 1, 2 and 3. Kingdom 4 has an empty list. Inside `AI`, the first five items are the type, `x`, `y`, the castle id and the owner id, and the name is at index 10. The test account owns no capital (type 3), no metropolis (type 22) and no outpost (type 4).

## How an occupation shows

A capital or metropolis is not lost to the first winning attack. The attacker has to hold it for a time. The client strings say so:

- To the attacker: "You must now occupy this capital for {0} to make it yours for good." (`dialog_battleLog_youSiege24h_capital`)
- To the owner: "Your capital has been seized! The enemy who captured it will become the new owner if they can hold it for {0}." (`dialog_battleLog_youLostCapital`)
- A message header: "New occupying forces!" (`dialog_messageHeader_outpostNewConquering`)
- To the attacker, when the owner wins: "Your occupation has failed! ..." (`dialog_siegeMessage_yourFriendWasConquered`)

The client calls the held state a siege. `css` is `S2C_CREATE_SIEGE_MOVEMENT`, a push with no request class, which reads as the server announcing an occupying army. Errors 282 `IS_OCCUPYING` and 296 `IS_OCCUPIED` refuse actions on an area under occupation.

Where the bot can read the occupation is not known. The candidates, none of them seen:

1. A `css` push that names the area.
2. A `gam` movement of a type that is not 0, 1 (station), 4 (market), 18 (the Berimond attack in our capture), 20 or 21 ([nomad-khan.md](nomad-khan.md)).
3. A field in the `gcl` or `dcl` entry, or in the map's owner info for the area.
4. A battle report (`sne`, type 6) for the defence that was lost. Its header format is in [battle-reports.md](battle-reports.md).

### What the Asset Monitor relies on

The Asset Monitor reads who owns a capital or metropolis from the second item of `extraData` in the `gaa` reply for the one tile (`extraData[1]`, the owner id, as for a castle). That is **unconfirmed for types 3 and 22**: no trace has shown a `gaa` for either type. The monitor therefore trusts the read for an asset only when `extraData[1]` of the castle list's own entry for that asset equals the account's `playerID`. If it does not, the monitor treats the owner read as unusable for that asset, logs once and decides nothing. The check is kept once it has passed, because the list may show another owner after a capture.

The owner may also stay the player for the whole siege, since the client says the attacker must hold the area before it changes hands. Detection by owner may then flip only once the asset is lost, and the asset may leave the castle list at the same time. The monitor drops an asset from its record when it leaves the list without a capture recorded, so a capital the player gave up is not reported as a capture when someone else takes it.

## The attack and conquer screens

The client opens a screen before it sends an army. The bot already sends `adi`, `abi` and `aci` ([attacks.md](attacks.md#the-attack-screen)). The client has more screens, by area. Their request classes come from `cmd-names.json`. Their fields come from the screens we did capture.

| Request | Client class | Reply constant | Area, from the class name |
|---|---|---|---|
| `aci` | `C2SGetAttackCastleInfosVO` | `S2C_GET_ATTACK_CASTLE_INFOS` | A castle. Captured on a type 17 tower and on a player's main castle (type 1, [pvp.md](pvp.md#the-attack-screen-on-a-players-castle)). |
| `ali` | `C2SAttackInfoLandmarkVO` | `S2C_ATTACK_INFO_LANDMARK` | A landmark |
| `cci` | `C2SGetConquerCapitalInfosVO` | `S2C_GET_CONQUER_INFO_CAPITAL` | Conquering a capital |
| `cti` | `C2SGetConquerMetropolInfosVO` | `S2C_GET_CONQUER_INFO_METROPOL` | Conquering a metropolis |
| `coi` | `C2SGetConquerOutpostInfosVO` | `S2C_GET_CONQUER_INFO_OUTPOST` | Conquering an outpost |
| `cfi` | `C2SConquerInfoFactioncampVO` | `S2C_CONQUER_INFO_FACTIONCAMP` | Conquering a Berimond camp |

The game data numbers four landmarks, `landmarkID` 1 to 4 (`landmarks`), without naming them. The client files metropolis map art under `Landmarks` (`packages/bot-core/assets.json`), and `dialog_landmarkOwner_countCapitals_Tooltip` counts capitals as landmarks. Which of types 3, 22, 23, 26 and 28 open `ali` and which open `cci` or `cti` is not known.

### Request

Every screen we captured takes the same five fields: the source castle, the target and the kingdom. A guessed `cti` on a metropolis would read:

```json
{"SX": 412, "SY": 977, "TX": 450, "TY": 1003, "KID": 0}
```

| Field | Type | Meaning |
|---|---|---|
| `SX`, `SY` | number | The source castle's position |
| `TX`, `TY` | number | The target's position |
| `KID` | number | The kingdom |

| Fact | Confidence | Source |
|---|---|---|
| `aci` takes `{TX, TY, SX, SY, KID}` | high | capture (`aci_1` in `berimond-kingdom.json` and in `attack-screen-player-20261129.json`) |
| `adi` and `abi` take the same five fields | medium | Lazy Lord's source ([attacks.md](attacks.md)) |
| `ali`, `cci` and `cti` take the same five fields | low | guess, by analogy |

### Reply

Our `aci` reply on a tower holds `KID`, `HAWL`, `TX`, `TY`, `SCID`, `gaa`, `B`, `S`, `AS`, `O`, `gli` and `gui`. [attacks.md](attacks.md#the-attack-screen) and [berimond-kingdom.md](berimond-kingdom.md#reading-the-defence-aci) describe them. `B` is the defender's commander: `{DLID, GID, GEM, AE, GASAIDS, SIDS}`. `GID` 114 in the capture is a game-controlled general from `generals`. A conquer screen's reply is not known. It may add the occupation time.

## The clearing attack

The attack itself is `cra` (`C2SCreateArmyAttackMovementVO`). Our capture of a Berimond attack (`cra_1` in `berimond-kingdom.json`) sent these fields, in this order. The army lists `A` and `RW` are emptied here:

```json
{"SX": 1296, "SY": 111, "TX": 1409, "TY": 110, "KID": 10, "LID": 3, "WT": 0, "HBW": -1, "BPC": 0, "ATT": 0, "AV": 1, "LP": 0, "FC": 0, "PTT": 1, "SD": 0, "ICA": 0, "CD": 99, "A": [], "BKS": [], "AST": [-1, -1, -1], "RW": [], "ASCT": 0}
```

`ATT` and `ICA` are 0 in every attack we captured. Error 255 `INVALID_ATTACK_TYPE` exists, so `ATT` reads as the attack type, and a conquer attack may send another value. That is a guess. `cra` names no general, so the general rides with the commander (see [pvp.md](pvp.md#assign-a-general)).

## Protection

Attacking from beginner protection ends it. The client warns first: "If you start an attack, you'll also lose your attack protection." (`dialog_attackWithNoobProtection`). Supporting does the same ([stationing.md](stationing.md#supporting-drops-your-own-protection)). The client does not warn about paid peace on an attack. Error 132 `PLAYER_HAS_PEACE` reads as the server refusing an attack from a player who has peace, which would mean the attack never leaves rather than ending the peace. That reading is a guess. Whether an attack on an area you own counts as an attack for either rule is not known.

## Refusals

These codes name capitals, metropolises or occupation (error codes). When each is sent is inferred from its name.

| Code | Name |
|---|---|
| 81 | `AREA_NOT_ATTACKABLE` |
| 134 | `AREA_NOT_CONQUERABLE` |
| 193 | `ONLY_IN_CAPITAL` |
| 194 | `ALREADY_HAS_CAPITAL` |
| 196 | `NOT_IN_CAPITAL` |
| 233 | `TARGET_NOT_OWNED` |
| 252 | `ALREADY_HAS_METROPOL` |
| 253 | `NOT_IN_METROPOL` |
| 254 | `ONLY_IN_METROPOL` |
| 281 | `NO_SELF_TARGET` |
| 282 | `IS_OCCUPYING` |
| 288 | `NO_KAMIKAZE_CONQUER` |
| 296 | `IS_OCCUPIED` |
| 307 | `CAPITAL_NOT_OWNED_LONG_ENOUGH` |
| 310 | `METROPOL_NOT_OWNED_LONG_ENOUGH` |
| 402 | `AREA_ALREADY_ATTACKED` |
| 429 | `MAX_CONQUERABLE_ALLIANCE_LANDMARKS_REACHED` |

The client also has a cool-down string for capitals: "You can't attack this capital again yet." (`capitalHasCooldown`).

## Questions for the live trace

The trace answered one of the seven questions and part of another. The capture steps are in [capture-backlog.md](capture-backlog.md#checklist-for-the-asset-pvp-and-kings-market-trace).

### Answered

| Question | Answer |
|---|---|
| Does the test account own a capital or metropolis at all? | No. `gcl` lists a main castle (type 1) and three kingdom castles (type 12), and no type 3, 22 or 4 entry. The asset capture is blocked for this account. See [How an owned capital or metropolis shows](#how-an-owned-capital-or-metropolis-shows). |

### Partly answered

| Question | What is known | What is open |
|---|---|---|
| Does `gcl` list an owned capital with `AI[0]` 3 and a metropolis with 22, and what else does that entry hold? | The entry's shape for types 1 and 12: `{AI: [type, x, y, castleId, ownerId, ...], AOT, TA}`. | A type 3 or 22 entry, which the account cannot show. |

### Still open

| Question | Why it matters |
|---|---|
| Which request does the client send when the player opens the attack screen on a capital, a metropolis and a royal tower: `ali`, `cci`, `cti` or `aci`? And which when the player picks **Capture**? | The wrong screen gets a refusal, which counts toward the ban signals. |
| What are the fields of `ali`, `cci` and `cti`, and of their replies? | Only `aci` is captured. |
| How does an occupation of your own capital show: a `css` push, a `gam` movement type, a castle list field, an owner info field or a message? | The Asset Monitor has to see it to act. Without an occupied asset on the test account, record the attacker's side on any capital or outpost instead. |
| What do `ATT` and `ICA` hold in a `cra` sent from the **Capture** button, and in an attack on an occupied area you own? | They decide whether the clearing attack is a normal attack or a conquer attack. |
| Does an attack on an area you own refuse with 132 while you have peace, and does it end beginner protection? | `breaksPeace` and the "Don't break while protected" default depend on it. The plugin carries `breaksPeace` only once `CLEAR_COMMAND` is set, because it sends nothing before that. |
| Is `extraData[1]` of a `gaa` reply the owner id for a type 3 or type 22 area? Does it change when an occupation starts, or only when it ends? | The monitor reads the owner there, and checks it against the castle list before it trusts it. |
