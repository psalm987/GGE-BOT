/**
 * What the Rift Raid plugin works out from the game's data, with no I/O: the boss as the event's data and its `bbs`
 * pushes describe it, the reward ladder from the item tables, whether the player's points cover a level, which tools a
 * boss lets through, and when an attack should leave so it lands clear of the others. After Lazy Lord's
 * be/plugins/attackRift.js (MIT). The shapes are in docs/protocol/rift-raid.md.
 */

/** Each boss's name in the bot's catalog, which the log and the module page show. */
const BOSS_NAME_KEYS = Object.freeze({ 1: "riftBoss_1", 2: "riftBoss_2", 3: "riftBoss_3" })

/** The boss before the game has said anything. `id` is kept when the boss goes down, so the card can still name it. */
const NO_BOSS = Object.freeze({ active: false, id: 0, levelId: 0, stage: 0, health: 0 })

/**
 * The boss after `bse`, the event's `BSE` object or a `bbs` push (`BID` boss, `BLID` boss level, `BS` stage, `HP` health
 * in percent). Neither `BID` nor `BLID` means no boss now, which is a boss just killed with the next one not up yet.
 * `up` and `down` say whether the boss came up or went down with this read, so callers never compare states themselves.
 */
function readBoss(boss, bse) {
    if (!bse || typeof bse != "object")
        return { boss, up: false, down: false }
    const active = Number(bse.BID) > 0 || Number(bse.BLID) > 0
    if (!active)
        return { boss: { ...boss, active: false }, up: false, down: boss.active }
    return {
        boss: {
            active: true,
            id: Number(bse.BID) > 0 ? Number(bse.BID) : boss.id,
            levelId: Number(bse.BLID) || 0,
            stage: "BS" in bse ? Number(bse.BS) || 0 : boss.stage,
            health: Number(bse.HP) || 0,
        },
        up: !boss.active,
        down: false,
    }
}

/** The amount of every unit in a reward's `units` text, "215+6000#216+6000" being 12000. */
const troopsIn = units => String(units ?? "").split("#").reduce((sum, part) => sum + (Number(part.split("+")[1]) || 0), 0)

/**
 * The reward ladder of boss `bossId`, lowest level first: for each level the points a player needs on it, and what the
 * rewards hold, summed over the level's `rewardIDs`. `tables` is `{ raidBossLevels, rewards }` as the game's items give them.
 */
function bossLevels({ raidBossLevels, rewards }, bossId) {
    const rewardById = new Map(rewards.map(reward => [String(reward.rewardID), reward]))
    return raidBossLevels
        .filter(row => Number(row.raidBossID) == Number(bossId))
        .map(row => {
            const given = String(row.rewardIDs ?? "").split(",").map(id => rewardById.get(id.trim())).filter(Boolean)
            return {
                levelId: Number(row.raidBossLevelID),
                level: Number(row.level),
                minPoints: Number(row.minPointsForBossRewards) || 0,
                riftCoins: given.reduce((sum, reward) => sum + (Number(reward.addRiftCoin) || 0), 0),
                troops: given.reduce((sum, reward) => sum + troopsIn(reward.units), 0),
                lootBox: given.some(reward => Boolean(reward.lootBox)),
            }
        })
        .sort((a, b) => a.level - b.level)
}

/**
 * Whether the player's points on the level reach what its rewards need, counting the attacks still on their way as worth
 * what the last landing brought. False while `needed` is unknown.
 */
function levelRewardsCovered({ points, needed, onTheWay, lastGain }) {
    return Number.isFinite(needed) && points + onTheWay * lastGain >= needed
}

/** Effect id -> the boss it belongs to, from the item table `effects`: only the rows that name a raid boss. */
const bossEffectsOf = effects => new Map(effects.filter(row => Number(row.raidBossID) > 0).map(row => [String(row.effectID), Number(row.raidBossID)]))

/**
 * Whether a tool works against boss `bossId`, as the game client's AttackHelper.isToolUsableAgainstActiveRaidBoss: a tool
 * whose effects name no boss, or name every boss, works against all of them. Otherwise it works only against the bosses it names.
 * `bossEffects` is `bossEffectsOf`'s map.
 */
function usableAgainstBoss(unitInfo, bossId, bossEffects) {
    const named = new Set()
    for (const effect of String(unitInfo?.effects ?? "").split(",")) {
        const boss = bossEffects.get(effect.split("&")[0])
        if (boss !== undefined)
            named.add(boss)
    }
    return named.size == 0 || named.size == new Set(bossEffects.values()).size || named.has(Number(bossId))
}

/**
 * The wave plan with the tools `blocked` (a wodID test) names taken out: their slots are left empty and their support
 * slots cleared. A plan that names a tool made for another boss then still goes out against this one, as the game's
 * client greys such a tool out and sends the rest. Waves that name an in-game preset are left as they are.
 */
function withoutBlockedTools(plan, blocked) {
    const keep = slot => slot && !blocked(slot.item) ? slot : null
    const flank = side => ({ ...side, tools: side.tools.map(keep) })
    return {
        ...plan,
        waves: plan.waves.map(wave => wave.kind == "custom" ? { ...wave, left: flank(wave.left), front: flank(wave.front), right: flank(wave.right) } : wave),
        ast: plan.ast.map(item => item !== null && blocked(item) ? null : item),
    }
}

/**
 * How long a send has to wait so its army lands `gapMs` or more from every attack in `arrivals` (when each lands, in ms
 * since the epoch), leaving `now` with `travelMs` on the way. 0 means send now. A landing too close to one is moved to just
 * after it, and then checked against the next, which may have moved it again.
 */
function landingDelay(arrivals, now, travelMs, gapMs) {
    const wanted = now + travelMs
    let landsAt = wanted
    for (const at of [...arrivals].sort((a, b) => a - b))
        if (Math.abs(at - landsAt) < gapMs)
            landsAt = at + gapMs
    return landsAt - wanted
}

/** The card the dashboard shows, from the boss, the ladder and the player's points. Null before the game names a boss. */
function riftStatus({ boss, levels, points, onlyLevelRewards }) {
    if (boss.id <= 0)
        return null
    const level = levels.find(row => row.levelId == boss.levelId)
    return {
        bossId: boss.id,
        active: boss.active,
        level: level?.level ?? null,
        health: Math.min(100, Math.max(0, Math.round(boss.health * 10) / 10)),
        points,
        needed: level?.minPoints ?? null,
        onlyLevelRewards,
        levels: levels.slice(0, 30).map(({ level, minPoints, riftCoins, troops, lootBox }) => ({ level, minPoints, riftCoins, troops, lootBox })),
    }
}

module.exports = { BOSS_NAME_KEYS, NO_BOSS, readBoss, bossLevels, levelRewardsCovered, bossEffectsOf, usableAgainstBoss, withoutBlockedTools, landingDelay, riftStatus }
