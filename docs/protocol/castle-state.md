# Castle state

Many commands name no castle. The game applies them to the castle the player is in. This page covers how `protocols.js` keeps track of that castle, and what it reads from castle updates.

## The castle the player is in

`setCastle(castle, callback)` runs `callback` in `castle` and sends `jca {CID, KID}` first when needed. It joins when any of these is true:

- The bot is not in that castle.
- The last join is over 2 minutes old (`JOIN_FRESH_MS`).

`setCastle(undefined, callback)` means any castle will do. It keeps the castle the player is in.

These events change the castle the bot thinks it is in:

| Event | Effect |
|---|---|
| `jaa`, asked for or not | The bot is in that castle, or in none when the area is not one of the account's castles (`grc.KID`, `grc.AID`). The join time is now. |
| `notInOwnedCastle` from `ggeBot.js` | The game refused a command with `NOT_IN_OWNED_CASTLE` (53). The bot is in no castle. |
| `forgetCurrentCastle()` | A plugin moved the player somewhere the game sends no `jaa` for, such as the Blade Coast map. The bot is in no castle. |

## Production lists in a join

The `jaa` reply carries `spl0` to `spl3` at its top level. The client passes each one to `CastleModel.militaryData.parse_SPL`. `castleQueue(kingdomID, castleID, lid)` returns the list with that `LID` from the castle's last join, as `{ spl, at }`. A later `bup` or `hru` reply replaces it: the `spl` it carries is the list after the order in the castle the player is in. `plugins/stock.js` reads a castle's production queue from there, as Lazy Lord does. It sends `spl` only when the join carried no list with that `LID`, or when the list changed after the join: the bot queued an order on it, or the game sent an `spl` for it.

## Castle updates

| Update | What `protocols.js` keeps |
|---|---|
| `B`, `WS`, `DW`, `H` in a castle list or join | `hasBarracks`, `hasSiegeWorkshop`, `hasDefenseWorkshop`, `hasHospital`. An update without the field keeps the old value. |
| `gca.BD` | `buildings`, one `BuildingInfo` per row. `wodID` is `BD[0]` and `ownerID` is `BD[1]`. |
| `gca.CI` | `constructionItems`, the build items fitted in each building, as `[{ownerID, constructionItemSlot: [{constructionItemID}]}]`. `ownerID` is the object id of the building. An update without `CI` keeps the old value. |
| `hru {gui, gcu}` | `gui` sets the castle's `unitInventory`, `strongHoldInventory`, `hospitalInventory` and `travelingUnits`. An `hru` without `gui` changes no units. |

## Replies that name no request

Some replies do not say which request they answer. With two such requests in flight, one caller can take the other's reply, a refusal above all. Each kind goes through its own line, `oneAtATime()`, so the next request is sent only after the one before it is answered or has failed:

| Line | Commands | Senders in `protocols.js` |
|---|---|---|
| `lookTurn` | `ssi` | `preSpyInfo`, `getStormIslandInfo` |
| `shopTurn` | `sbp`, `gbc` | None. Plugins that buy run their requests through it. |
| `goodsTransferTurn` | `kgt` | `kingdomUnitTransfer` |
| `troopTransferTurn` | `kut` | `kingdomTroopTransfer` |
| `kingdomSkipTurn` | `msk` | `skipResourceTransfer` |

Camp skips (`msd`) have their own line inside `protocols.js`.

A look at an empty spot, such as a camp that is gone, is refused with `INVALID_POSITION` (6). Every caller handles that, so `preSpyInfo` passes it to `waitForResult` as a quiet error and the connection does not log it. Elsewhere `err-classes.json` leaves the code unclassified, so it logs as a warning, not as a severe error. It is not "not now" either, because a coordinate off the map gets the same code.

## Facts and confidence

| Fact | Confidence | Source |
|---|---|---|
| `jaa` carries `spl0` to `spl3`, read as production lists | high | Client: the `jaa` handler calls `parse_SPL(i.spl0)` to `parse_SPL(i.spl3)` |
| LID 0 is the barracks, 1 the siege workshop, 2 the hospital | medium | Lazy Lord's source. Confirm with one live `jaa`. |
| The game forgets the castle after a few minutes, without a message | medium | Lazy Lord found it live. Confirm by sending a castle-less command 3 minutes after a join. |
| Updates without `B`, `WS`, `DW` or `H` mean "unchanged" | medium | Lazy Lord's source: a castle join leaves them out. |
| `ssi`, `sbp`, `kgt`, `kut` and `msk` replies name no request, and refusals were misattributed | medium | Lazy Lord's logs, 2026-11-25 and 2026-11-26 (Berimond towers, a refill refused with `TOO_MUCH_UNITS`) |
| `kut {SCID, SKID, TKID, CID: -1, A: [[wodID, amount]]}` | high | Live capture ([berimond-kingdom.md](berimond-kingdom.md#moving-troops-in-kut-and-msk)) |
| `gca.CI` names each building by the object id in its `gca.BD` row (`BD[1]` equals `CI[].OID`) | high | Capture of 2026-11-30: all 13 `CI` entries map to a farm or the bakery. See `packages/bot-core/test/fixtures/protocol/barracks-castle-20261130.json` |
| A castle with no build items sends `CI: []` | medium | Inferred. The game sends other empty lists as `[]`. Not captured. |
