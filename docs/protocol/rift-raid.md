# Rift Raid (event 133)

The Rift Raid plugin (`packages/bot-core/plugins/attack/attackRift.js`) attacks the alliance's raid boss and reports it. `packages/bot-core/rift.js` holds what it works out from the game's data as pure functions.

Every command, field and reply on this page is **from Lazy Lord's source, not yet captured by us**, apart from the item tables, which we read from the game's own data (version 791.04). Lazy Lord is an MIT-licensed fork of the same upstream bot. Its `be/plugins/attack/attackRift.js` is the source of the portal lookup, the boss state and the points. None of our fixtures holds a Rift Raid frame. The tests in `packages/bot-core/test/rift-raid.test.mjs` play against a hand-made game (`test/harness/rift-game.cjs`) built from this page, so they check the code against this page, not against the game.

## The portal

| Fact | Value |
|---|---|
| Event | 133 (its shop is event 138) |
| Area type | 43, in the Great Empire (kingdom 0) |
| Owner | -1202, an NPC |
| Defender level | 120. The attack screen's troop and tool limits go by it (`RAID_BOSS_DEFENDER_LEVEL` in the game client) |
| Travel distance | Always 50, for every castle |

Our `AreaType.riftPortal` is 43. It is in `PVE_AREA_TYPES` in `protocols.js`, so an attack on it counts as an attack on a game target and not on a player.

The portal is found as the game client's "jump to" button does:

| Command | Request | Reply | Notes |
|---|---|---|---|
| `fnm` | `{ T: 43, KID: 0, LMIN, LMAX, NID: -1202 }` | `fnm { AI: [43, x, y, ...] }` | The area info of the portal. `NID` is the owner. A reply that is not area type 43 means no portal |

The attack is an ordinary dungeon attack: `adi` opens the attack screen, `cra` sends it. See [attacks.md](attacks.md). The plugin looks the portal up once for a boss and reuses it. It looks again after `ATTACK_SCREEN_REFUSED`, `TARGETAREA_DOES_NOT_EXSIST` or `NO_TARGET`, and when a new boss comes.

## The boss

The state comes in the event's data (`BSE`, in the `eventStart` data for event 133) and in `bbs` pushes.

| Field | Meaning |
|---|---|
| `BID` | The boss, 1 to 3 |
| `BLID` | The boss level's id, a row of `raidBossLevels` |
| `BS` | The stage |
| `HP` | Health in percent |
| `WI` | The walls, `{ L, M, R: { PL, RT } }`: the share of the wall left and the seconds until it regenerates. Only in `BSE`, or in the reply to `bse {}` |

No `BID` and no `BLID` means no boss right now: one was just killed and the next is not up yet. A `bbs` push carries health only.

The player's points on the boss's current level are `BLPP`, in the event data and in `pep` (`EID` 133, `obj.BLPP`). `pep`'s `OP[0]` is the player's total points for the event and `OP[1]` the alliance's. The plugin reports `BLPP`.

## The tables

All from the game's items. The ladder of a boss is its rows of `raidBossLevels`, joined to `rewards`.

| Table | Fields used |
|---|---|
| `raidBosses` | The three bosses |
| `raidBossLevels` | `raidBossLevelID`, `raidBossID`, `level`, `minPointsForBossRewards`, `rewardIDs`. 60 rows, 20 for each boss. The ids of boss 1 are 1 to 10, 21 and 32 to 40 |
| `rewards` | `addRiftCoin`, `units` (`"wod+amount#wod+amount"`), `lootBox` |
| `effects` | 25 rows carry `raidBossID`: the effect belongs to that boss |
| `units` | A unit's `effects` field is `"effectID&value,..."` |

A tool that has an effect naming a raid boss works only against that boss (`AttackHelper.isToolUsableAgainstActiveRaidBoss` in the game client). `rift.usableAgainstBoss` follows it, and the plugin leaves other bosses' tools out of an attack.

The ladder in `status.rift` (`packages/contracts/src/rift.ts`) is the boss's levels with their least points, Rift coins, troops and loot box.

## Not done yet

The walls and the recall are the second step of the port:

- The walls (`bse {}`, `WI`) are not read before an attack, and no attack on its way is recalled. Lazy Lord asks for the walls shortly before the last retreat moment and recalls an attack when the boss is about one hit from a stage line and other attacks land in the same moment (`retreat.js`).
- The Rift log window, the admin notes, the `RIFT_ACCOUNTS` restriction and stopping when the boss is beaten.

What the plugin does instead: it keeps its own landings at least 4 seconds apart from any other attack heading for the portal, so a hit does not land in the same moment as another.

## Not confirmed

| Claim | Confidence | Source | How to confirm |
|---|---|---|---|
| `fnm { T: 43, KID: 0, NID: -1202 }` finds the portal | medium | Lazy Lord | Log the reply on an account whose alliance has the event |
| The attack goes through `adi` and `cra` like any dungeon | medium | Lazy Lord | Send one attack with Log only off |
| `BLPP` is the points on the current level, in `BSE` and `pep` | medium | Lazy Lord | Compare it with the game's reward screen after one landing |
| The attack screen's limits for defender level 120 | medium | The game client | Read the limits in the `adi` reply |
| A tool naming a raid boss is refused against another boss | medium | The game client | Send one wrong-boss tool and read the refusal |
