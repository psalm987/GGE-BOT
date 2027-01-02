# Attacks: the attack screen, limits, refusals and targets

This page is reference for how the attack plugins talk to the game around a `cra`: the attack screen the client opens first, the daily count, what each refusal means, and how barons, fortresses, camps, glory castles and the Khan are judged ready. Most of it comes from Lazy Lord's backend (MIT, a fork of the same upstream), read on 2026-11-26. Their code is evidence, not proof. Each fact's confidence says whether anything of ours backs it.

Sources: Lazy Lord's `be/plugins/attack/attack.js`, `sharedFortressAttackLogic.js`, `sharedBarronAttackLogic.js`, `sharedRealmInvasionLogic.js`, `attackKhan.js`, `be/plugins/commander.js`, `be/protocols.js`, `be/eventDifficulty.js`, `be/attackTemplates.js` and `be/reportCleaner.js`. The bot code that follows them names the file.

## The attack screen

The client opens the attack screen before every attack. The bot now does the same (`openAttackScreen` in `plugins/attack/attack.js`).

| Target area type | Request |
|---|---|
| 11 (fortress) | `abi` |
| 17 | `aci` |
| 24 (storm resource island) | none: its screen names no source castle |
| any other | `adi` |

The request is `{SX, SY, TX, TY, KID}`: the source castle, the target and the kingdom. The reply carries:

| Field | Meaning | Use |
|---|---|---|
| `SCID` | The source castle's id | The troop count below is taken only when it names this castle. |
| `gui.I` | The castle's troops and tools, `[[wodID, count]]`, as the screen shows them | Replaces the castle's unit count. The bot's own count lags after an attack leaves, and an army built on it is refused with `MISSING_UNITS`. |
| `gaa.AI` | The target as the game sees it now: `[type, x, y, ...extraData]` | Replaces the target's `extraData`, so a camp still cooling down is seen before the `cra`. |
| `gli.C` | Each commander as the server sees it for this castle and target | The plugin's commander for this attack, built with `ClassTypes.Lord`. |
| `AE` | Effects of this castle for this attack, such as construction items | Become the commander's area effects. |

A refused screen means the target is not ready. The bot sends no `cra`, and the plugin holds that target for a while. The refusal is logged at debug level for `COOLING_DOWN`, which is another player's hit landing first, and as a warning otherwise.

With `humanize.attack_dialog` the client's other steps follow the screen: `gas`, then `gdi`, then the `cra`, with pauses that add up to 1.8 to 4.9 seconds.

## The pace of the `cra`

The attack delay is the gap from one `cra` to the next. `sendAttack` waits for the time the last `cra` set and sets the next one right after it sends, so what an attack does before it sends (the attack screen, the dialog above, a target search) counts toward the gap and adds nothing to it. The gap is the plugin's delay plus a random part: 6 seconds plus up to 4 by default, so a `cra` goes out every 6 to 10 seconds. The default was 4 seconds plus up to 2 until 2026-12-20, and 10 plus up to 5 for a few hours after the ban below, which players found too slow. At 6 to 10 seconds a full attack queue never reaches the limits below. The delay is never set below 3 seconds and its random part never below 1. A refused `cra` or an error after it doubles the next gap, counted from that `cra`. A dry run is paced the same way, at the point where it would send. An attack that sends nothing, such as one that finds no troops, leaves no gap.

Every attack plugin of an account shares limits on `cra`, refused ones included, whatever the delay: 36 in any 3 minutes, 120 in any 10 minutes and 720 in any hour. The windows slide. The 3-minute limit is the hour's share, so the hour is never used up early and no rest passes 3 minutes. The operator set these on 2027-01-02, so that 34 commanders leave in one go, and dropped the slower limits that held an account for 2 hours after refusals: a refusal is mostly about one plugin's target or commander, and it slowed every other plugin too. Until then they were 90 in 10 minutes and 540 an hour, and 40 and 240 after refusals. `attack.js` keeps the send times in its plugin memory (`sentAt`), so a restart does not hand out the limits again. The game's own limits are 50 attacks out at once and 4,500 a day.

No two `cra` go out less than 4 seconds apart, whatever the player's delay, the "about 2 seconds faster" options or a restart (`MIN_CRA_GAP_MS`). On 2027-01-02 one account ran a 3-second delay with the faster option on. In the hour of send times read that day, the game refused all 3 `cra` sent 2.8 to 3.0 seconds after the last one with `CANT_START_NEW_ARMIES`, and took the 3 sent after 3.3 seconds and every one sent later than that.

**Attack pace did not cause Venom's ban.** The operator has verified this several times and settled it on 2027-01-02. Don't raise it again as a finding or a risk, and don't lower the limits because of it. What the account did is kept here as a record only. Venom (server 22) was kicked mid-run on 2026-12-19 and refused `IS_BANNED` for 24 hours. In its last 70 minutes it attacked robber baron towers in two kingdoms at once on the old pace (4 seconds plus up to 2, 900 an hour). Its towers were 1 to 6 minutes away, and its commanders could attack again about a minute after landing, so the delay was the only brake. It sent 80 `cra` in its busiest 10 minutes and 296 in its busiest hour, and 100 of its `cra` were refused `LORD_IS_USED`. In the same three days no other account passed 44 in 10 minutes or 193 in an hour, and none had a `LORD_IS_USED`. Neither the pace nor those refusals are to be read as the cause.

## The daily count

The game sends `gai {AC, ACTH}` at login. `AC` is the attacks counted today. The bot adds 1 for each `cra` the game accepts, takes `AC` whenever `gai` comes again, and starts again from 0 on a new UTC day. Before, the count moved only at login, so the limit was overshot or never released. Where the game's own day ends is not known. Lazy Lord uses 19:30 UTC for Indian servers, which we do not copy.

## Refusals and the attack queue

| Refusal | What the bot does |
|---|---|
| The same error again from one plugin | That plugin waits 30, 60, 120 and then 180 seconds before its next attack. A success clears it. The other plugins go on. |
| `CANT_START_NEW_ARMIES` | Every plugin waits 1 minute (3 until 2027-01-02, 30 until 2026-12-27), then the castle list is read again. It follows attacks under 3 seconds apart. |
| `LORD_IS_USED` | The game refused a commander the bot had as home. The log names the commander, kingdom, target and plugin (`attackCommanderBusy`). The commander stays busy 3 minutes and the marches are read again. The other plugins go on. |
| `NO_MORE_TROOPS`, `NOT_ENOUGH_TOOLS` | The queue goes on at once: no `cra` was sent. |
| `CASTLE_LOCKED` (the bot's own: Auto Station is moving the troops out, has them away with none to spare, or the army would come home at a bad time, see [stationing.md](stationing.md#attacks-from-a-castle-under-attack)) | Checked at the start of an attack's turn, before a look, a skip or a dethrone, then at each attack screen and spy trip, and once more just before the `cra`, since the wait for the gap can be long. A march home spends no skip on its target meanwhile. The plugin frees its commander and waits until the castle's guard changes, or 3 minutes at most, and never tries again at once. The other plugins go on. |
| `NOT_ENOUGH_CURRENCY1` | The plugin waits 10 minutes, then tries again. |
| `WONT_REACH_IN_TIME` | The target is held 5 minutes, an event camp 3. |
| `COOLING_DOWN`, a refused screen | The target is held 5 minutes, an event camp 3 (glory castles: see below). |
| `NO_SPY_REPORT` (the bot's own, see [Spy-filled wave 1](#spy-filled-wave-1)) | The plugin waits 10 minutes, then tries again. |
| `NOT_ENOUGH_TOOLS` from a spy-filled wave 1 | The plugin stops, with a status saying why. |

Before 31 Dec 2026 the lock was checked only at the `cra`, after the attack screen, and the plugin tried again at once. On 30 Dec 2026 that opened 111 screens (`adi`) in 45 seconds, for 15 `cra`, across all accounts. One account was refused `IS_BANNED` for 3 days in that minute.

Before, any 3 refusals from any plugin paused every plugin for 5 to 60 minutes.

A plugin out of troops waits for a march of its castle to come home, or 3 minutes at most (`waitForTroops`). Before, with no army out, it waited for ever.

## Targets

### Robber barons

The bot keeps its own record of when each tower is ready: the wait its own march home saw, or a 5-minute hold after a refusal. The map entry is shared, and any packet about the tower rewrites it. A tower whose map data is over 2 minutes old is looked at again (`ssi`, in the look queue) before its attack.

### Fortresses

After the player's own hit, a fortress stays closed to them for `bossdungeons.playerCooldownDelay` seconds (about 5 days). The map shows everyone only the global cooldown (1 day), so a hit sent on the map's word was refused again and again. A fortress's level is `extraData[1]`. The plugin's own level (20, 44, 51) is the fallback. Lazy Lord's fallbacks are 21, 45 and 55. Fortresses are looked for within Search radius of the castle, 10 to 1300 tiles. The default, 1300, covers the whole kingdom from any castle: above 100 tiles the scan reads the whole-map walk's 101-tile blocks that reach within the radius (`areasAround` in `mapScan.js`), map_grid on or off. Live on India 1 (2026-12-08) the whole Burning Sands took 169 reads in 69 s and found 83 fortresses, all within 148 tiles of a castle near the middle, so a castle near the edge may have none within 100. Lazy Lord looks within 50, but a live read on India 1 (2026-12-07) found every Fire Peaks fortress within 50 tiles cooling for 2 hours or more, so a 50-tile plugin waited without a word. Fortresses stand on a grid about 19 tiles apart: about 16 within 50 tiles and 40 to 45 within 100. Whole-map reads are paced 1.5 to 4 s apart and shared by every plugin, so since then a whole-kingdom scan takes about 7 minutes, and three fortress plugins at once took about 20 minutes before their first hit (a player, 2026-12-19). Fortresses stand together, so the fortress scan stops after the first ring of blocks that adds none once it has found some (`stopAtEmptyRing`). From a castle near the middle that is 25 reads instead of 169; until it finds one, the walk crosses empty rings as before. A group of fortresses beyond a 100-tile empty band would be missed, though India 1 had no such gap. So a full scan, which walks every block within the radius, runs in the background at the refresh after a plain scan, then every 7 days. Hits go on from the list in use meanwhile, and any fortress it finds joins them. The kept list records when a full scan last found it (`fullAt`). Neighbouring blocks share an edge, and the walk lists a fortress on it once. The plugin hits the first fortress the scan finds while the scan goes on (`onFound` in `areasAround`), and keeps the fortresses a scan found in its plugin memory (`fortresses`: the source castle, the radius, each fortress's place and, for one cooling down, when it opens). Without the opening times every restart looked (`ssi`) at every kept fortress, one after another at the 5 messages a second limit: one account had 1,242 kept over two kingdoms (2026-12-30). One turn of the attack queue now looks at 5 fortresses at most, then leaves the queue to other attacks for 2 to 4 s, so a list kept without the times is learned slowly, once. A start from the same castle with the same radius hits from that list at once and scans nothing. Each hit's fresh look still checks the fortress first, and a spot the look finds empty or holding something else is dropped along with the kept list, so the next refresh scans the map again.

### Event camps and Berimond Invasion

A camp whose skip is refused is held 3 minutes, and no `cra` goes to a camp still cooling down. With no skip left the plugin attacks only camps that are ready on their own for 3 minutes, then tries skips again. Before, it stopped.

### Foreign Lords and Bloodcrow castles

The map around the castle is read again before each attack (one request, 50 tiles each way), and the nearest open castle the player is not already attacking goes next. `extraData[2]` is the seconds until a beaten castle is back for the player, 0 when it is there. Before, only 1 counted as closed. `NO_PLAYER_SPAWNED_YET` (291), a refused screen and `COOLING_DOWN` leave the castle out for 5, 15, 30 and then 60 minutes, and the run goes on. Before, 291 stopped the run.

The castle's level is read from `extraData[0]`. Lazy Lord uses a fixed 70 instead. This is unconfirmed.

### The Khan

The camp is found again (`fnm`) before each attack. A taunt (`lta`) gets no reply when it works. The game empties the rage bar instead: our capture `khan-20261122.json` shows `lta` at 182.9 s and `rpr` with `PCRP` 0 at 183.0 s. The bot sends one taunt at a time and counts it as sent only when `rpr` drops below the cap within 15 seconds.

With the defender gate on (`tauntMinDefenders`):

- a wall side is defended when its troop share `dfw[side].UP` is above 0;
- every slot of a defended side needs 10 tools for each Khan army already on its way, plus 10 for the new one;
- the defenders are counted from the `dfc` reply's storage `gui.I`, or from the castle's own count when the reply has none.

## Commanders

A commander counts as free again once the bot sees its army come home. Every 15 seconds, a busy commander with no army of the player's out and no plugin holding it is freed:

- 3 minutes after the game refused it as busy (`LORD_IS_USED`);
- 60 seconds after its army should have been home: the march's end, plus its travel time again for an attack;
- 10 minutes after it was marked busy otherwise.

A commander Auto Station stationed is the exception. The movement list can drop its station while it is still away ([stationing.md](stationing.md#recall-troops)), so Auto Station tells the pool it is stationed (`commanderStationed`) and when its army is home at the latest. The pool keeps it busy until its march home ends. If the bot never sees that march, the pool frees it 60 seconds after that latest time.

Lazy Lord also frees a commander a plugin has held for 10 minutes. We do not: our queue can hold one longer (a pause after a refusal, the shared limits), and freeing it would lend it to a second plugin.

On `LORD_IS_USED` the plugin reports its commander with `commanderRefused` instead of freeing it. Freed, it went to the next waiting plugin, which was refused too. The refusal also asks for the movement list (`gam`) 10 seconds later, at most every 30 seconds. `syncMovements` in `protocols.js` ends the player's own marches the reply does not list.

### Commanders something else sends

The game's advisors (Baron, Nomad, Samurai, Berimond) attack by themselves with the player's commanders, and the player or another tool can send them too. The pool frees a commander when its march home ends, so it handed such a commander to a waiting plugin at once, and the game refused the attack with `LORD_IS_USED` because the advisor had already sent it again. This is the likeliest cause of the 100 refusals in an hour before the 2026-12-19 ban. Our logs can't confirm it, as they keep neither the march list nor the time skips.

The pool treats two things as a sign of outside use:
- a march by a commander the pool did not hand out, send or hold for a defence. It must be leaving now (within 30 seconds of its start), first seen, not a march home, and seen at least 2 minutes after login, so the marches the login lists don't count;
- a second `LORD_IS_USED` refusal of the same commander within an hour. A single refusal can be a march home racing the game's own count, so it holds the commander only the usual 3 minutes.

With the commander pool's setting `skipOutsideCommanders` on, the default, the pool keeps such a commander for an hour from the last sign of it, even once its march home ends. The log line `commanderUsedOutside` names the commander and the likely sender, which is the advisor that attacks the march's target type: barons (2), Nomad and Khan camps (27, 35), Samurai camps (29), Berimond camps (30), or `other`.

The owner gets a `commander_conflict` notice only while a plugin that has asked the pool for a commander is on. It names the likely sender, the commanders and those plugins, at most once a day for each sender. Refusals alone trigger it at 3 within 10 minutes, so a one-off race with a march home does not. The advisors' own commands are still uncaptured (capture backlog), so the bot can't see whether an advisor is on, only its marches.

## Event difficulty

A tier counts as unlocked when it is not locked (`isLocked`), or when the achievement that unlocks it (`achievements.unlocksDifficulty`) is in the player's finished achievements (`vli` `FA`). A tier above 10 with a ruby price can only be rented and never counts. "Highest unlocked difficulty" is the default for event camps.

## Wave plans

| Item field | Rule |
|---|---|
| `amountPerWave` | No more of the tool than this in one wave. |
| `canBeUsedToAttackNPC` "0" | Not sent against area types 2, 11, 17, 24, 25, 27, 29, 30, 35 or 37. Foreign Lords (21) and Bloodcrow (34) castles count as player targets. |
| A support tool with an effect of type 156 (`additionalWaves`) | Adds that many waves, on top of the commander's own. |

## Spy reports

`sne` entries are `[id, type, header, sender, playerID, age in seconds, read, archived, forwarded]`. Types 3 and 4 are spy reports, on a player's target and on an NPC's. Their header reads `spyKind+result[+areaType]#kingdomID+ownerID[+name]`. Our Bloodcrow capture's `1+0+34#0+-1002+` fits it. With "Delete reports" on, the report of the bot's own spies (an accepted `csm`) is deleted when they got through (result 0), and kept when they were caught (2). A spy report is deleted 2 to 3 minutes after it arrives, not 1 to 3 seconds like a battle report, so spy-filled wave 1 can still read it on the reopened attack screen. An archived or forwarded report is never deleted, battle or spy.

## Spy-filled wave 1

Foreign Lords (21), Bloodcrow (34), Khan camp (35) and Daimyo (37) plugins have the option "Fill wave 1 from a spy report". The bot spies the target before each attack and fills wave 1 from the report. The Khan plugin first opens the attack screen and spies only when `S` shows no report: a player reports that the report stays on the Khan, which no capture of ours shows yet. It fills wave 1 as the game's own "Fill waves" does. Everything in this section is from Lazy Lord's source (`be/waveOneAutofill.js` and `be/plugins/attack/attack.js`, MIT) unless it names our own evidence. The bot code is `spyTarget` and `spyWave` in `plugins/attack/attack.js` and the planner in `spyFill.js`.

### Spying

1. `ssi {TX, TY, KID}`. The reply's `AS` is the spies in the castle. With none, nothing is sent.
2. `csm {SID: castle id, TX, TY, SC: AS, ST: 0, SE: 100, HBW, KID, PTT, SD: 0}` sends every spy at 100 % accuracy. Lazy Lord rides a feather whenever the account has one. The bot rides one only when the plugin's own horse setting is the feather and one is left. Otherwise it takes the coin horse with the best `spyBoost` when the plugin rides any horse, and `HBW` -1 when it rides none. A horse paid in rubies is never taken.
3. The reply's movement is at `A.M`, `AAM.M` or `M`. The spies land after `TT - PT` seconds. The bot waits that long plus 5 to 10 seconds, 15 minutes at most. `NOT_ENOUGH_SPIES` (105) means no spies are left.
4. The bot opens the attack screen again. Its reply carries the report in `S` and the target's bonuses in `B.AIE`.

The other attacks in the queue go on while the spies travel. The attack steps out of the queue for the wait (`turn.outsideQueue` in `waitToAttack`) and carries on ahead of the queued attacks once the spies land. While the screen shows no report the bot spies again. After 10 trips without one it gives up with `NO_SPY_REPORT`.

### What the screen shows

| Field | Meaning |
|---|---|
| `S[0]`, `S[1]`, `S[2]`, `S[3]` | The left flank, front, right flank and courtyard, each `[[wodID, count]]`. A side counts as reported when one of the first three has an entry. |
| `B.AIE` | The target's bonuses, `[[effectID, [value]]]`: 10000 wall, 10001 gate, 10002 moat, 10004 ranged defence, 10007 defence. |
| `gaa.AI` 6 to 8 | A castle's own wall, gate and moat. Khan camps have them at 10 to 12 and Daimyo castles at 9 to 11. Our Daimyo capture (`daimyo-20261120.json`) holds 110, 110 and 0 there. |

### Filling wave 1

1. One troop fills every side: the ranged troop with the most `rangeAttack` times the commander's ranged bonus, among those the castle has enough of for both flanks and the front, else the strongest. A side takes as many as it has room for.
2. Each side, left, front, right, cancels in order its wall, then its gate (front only), then the defenders' ranged defence. The moat is left alone, except by the invasion events with **Wall, gate and moat**, which cancel it before the ranged defence.
   - Wall or gate: the target's own value, plus its bonus, plus the spied tools' `wallBonus` or `gateBonus`, minus the commander's `wallReduction` or `gateReduction`.
   - Ranged defence: 100, plus 10004 and 10007, plus the spied tools' `defRangeBonus`, the same on every side.
3. For each, the tool kind with the highest bonus that cancels it alone goes first, event and elite tools ahead at the same bonus. When none can, the one kind that cancels the most fills the room. A tool that lowers two defences counts for both.
4. A side never takes more tool kinds than it has tool slots (2 on a flank, 3 on the front at level 37 and up), more tools than its room, or more of a tool than its `amountPerWave` across the wave. A tool `allowedToAttack` or `canBeUsedToAttackNPC` bars from the target is left out.
5. The Khan plugin orders the tools its own way (`spyToolOrder` in `khan.js`): event tools by `khanTabletBooster`, then ordinary tools, then tools with an `amountPerWave`. The order above is used instead when the plugin's own would leave more of any defence standing.
6. A wall or gate left standing is `NOT_ENOUGH_TOOLS`. Ranged defence left over is allowed.

Wave 1 takes its troops and tools before the plugin builds its other waves, so they go to wave 1 first. The plugin's own wave 1 goes back to the castle, and the plan takes its place. With Waves, the plan's first wave is not filled at all.

Lazy Lord also counts the account's legendary skills in the wall and gate reduction at Foreign Lords and Bloodcrow castles. The bot does not read legendary skills yet, so it may send a few more tools than needed there.

A dry run sends no spies and opens no screen. It writes the `csm` it would send to the log, and plans wave 1 against the target's map entry alone.

## Evidence and confidence

| Fact | Confidence | Confirm with |
|---|---|---|
| `lta` gets no reply on success, and `rpr` drops below the cap within a second | high | Our capture `khan-20261122.json` |
| The `dfw` sides carry `UP` | high | Our capture: 30, 40, 30 |
| The attack screen commands by area type (`adi`, `abi`, `aci`, none for 24) | medium | One `adi` on a baron and one `abi` on a fortress on the test account |
| The screen reply's `SCID`, `gui.I`, `gaa.AI`, `gli.C` and `AE` | medium | The same captures: compare `gui.I` with the castle list |
| Refused screens mean "not ready" | medium | A screen on a camp still cooling down |
| `AC` rises only with accepted attacks; the game's day boundary | low | `gai` before and after a few attacks, and across midnight UTC |
| `CANT_START_NEW_ARMIES` holds the account about 30 minutes | medium | Lazy Lord's logs only |
| `bossdungeons.playerCooldownDelay` closes a fortress to its attacker | medium | Hit one fortress and look at it the next day |
| A fortress's level is `extraData[1]` | medium | One fortress look |
| Glory `extraData[2]` is the seconds until a castle is back | medium | Look at a castle just beaten |
| The glory castle level is `extraData[0]` | low | One Foreign Lords look, compared with its attack screen |
| Defenders in the `dfc` reply's `gui.I` | low | Our capture's `gui.I` held tools only. Read `dfc` on an account with defensive troops in storage. |
| 10 tools per slot for each Khan army on its way | low | Lazy Lord's reasoning, not measured |
| `gam` lists every movement of the player | medium | One `gam` with a march out |
| Achievement-unlocked tiers (`vli` `FA`, `unlocksDifficulty`) | medium | `sede` on a tier unlocked by achievement |
| `amountPerWave`, `canBeUsedToAttackNPC`, effect type 156 | medium | Lazy Lord's reading of the client |
| Spy report types 3 and 4 and their header | medium | One spy report in a trace |
| `sne` entry fields 7 and 8 are archived and forwarded | low | Archive one report while recording |
| The attack screen's `S` and `B.AIE` after a spy, and their sections | medium | Lazy Lord's source; one spy and attack screen on a Khan camp on the test account |
| Wall, gate and moat at `gaa.AI` 6 to 8, 10 to 12 (Khan) and 9 to 11 (Daimyo) | medium | Lazy Lord's source; our Daimyo capture fits. One Khan camp `adi` |
| The ranged defence base of 100 and the bonuses 10004 and 10007 | low | Lazy Lord's source, checked by them against the game with two commanders |
| The `csm` movement's `TT - PT` is the spies' trip | medium | Our Berimond capture's `TT` 1 s; one home-kingdom spy on the test account |
