# Global effects and their boosts

What the Overseers module reads and sends for **Accelerated movement**. Everything here comes from the game client `Game.bundle.0a573a85e2a663c5b880.js` and `dll/ggs.dll.1f38cd64732e9519fb9d.js`, read on 2026-12-13. No purchase has been captured in a live game yet.

## Events

| Event | `eventID` | `eventType` in `events.json` |
|---|---|---|
| Global effects | 610 | `GlobalEffect` |
| Global effect boosts | 612 | `GlobalEffectBuff` |

The ids are `EventConst.EVENTTYPE_GLOBAL_EFFECTS` and `EVENTTYPE_GLOBAL_EFFECTS_BOOSTER` in `ggs.dll`. Both come in the event list (`sei`, or `sei` inside `fjf`) with `RS`, the seconds left.

## What is for sale

`GlobalEffectBuffEventVO.parseParamObject` (byte 13634083 of the game bundle) keeps the 612 entry's `GEB` as the boosts on sale. Each is `{ GEID, C2, BV }`:
- `GEID` is the global effect, a `globalEffectID` of `globalEffects.json`;
- `C2` is its price in rubies;
- `BV` is the strength the boost adds.

A boost ends with event 610. The client takes its end time from 610's `RS`.

**Accelerated movement** is the global effect named `SpeedBoost` (`globaleffect_name_SpeedBoost`). In the item data of 2026-12-13 that is `globalEffectID` 2 and 11, effect 426. The bot finds the ids by that name, so new rows are picked up.

## What is already boosted

`bie` (`S2C_GLOBAL_EFFECT_BOOSTER_INFO_EVENT`) carries `{ GE: [GEID, ...] }`, the effects the player has boosted. `GlobalEffectData.parse_GIE` (byte 16011891) reads it, from the frame itself (`BIECommand`, byte 14280734) and from `bie` inside the login's `gbd` (byte 14730179).

## Buying

`C2SActivateGlobalEffectBuffVO` (byte 13649875) is `agb` with `{ GEID }`. The client sends it from the event dialog's buy button when the ruby balance covers `C2`. `AGBCommand` (byte 14277614) reads only the result: on `ALL_OK` it does nothing more, and any other result shows the error dialog.

Whether the server sends a new `bie` after `agb` is not known. The bot counts a purchase with result 0 as boosted until the next `bie` says otherwise, so it never buys the same boost twice because no `bie` came.

## Live reads

- 2026-12-13, India 1, read-only, test account: the event list had neither 610 nor 612, and the login `bie` was `{"GE": []}`. Nothing was sent.
- 2026-12-28, India 1, read-only, test account: again neither 610 nor 612 in the event list, and `bie` was `{"GE": []}`. No boost was on sale, so the plugin had nothing to buy. Since then it gives the reason `eventOff` while 612 is not in the list, and `offerMissing` only when 612 runs without the boost.
