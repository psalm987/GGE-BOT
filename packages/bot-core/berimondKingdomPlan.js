/**
 * Berimond Kingdom (event 3) decisions, all pure: which tower is next, what a look or a refusal does to the tower list,
 * how many soldiers and tools each side of an attack may hold, how autofill fills the first wave, and what goes to the
 * camp. plugins/berimondKingdom.js reads the game and sends; this module only decides. Ported from Lazy Lord's
 * be/plugins/berimondKingdom.js (MIT). The requests and replies are in docs/protocol/berimond-kingdom.md.
 */
const { toolAllowedAt } = require("./attackTargets.js")

const EVENT = 3
const KINGDOM = 10
/** A watchtower of the Berimond kingdom, for the tools a target bars. */
const TARGET = Object.freeze({ kingdom: KINGDOM, areaType: 17 })
const TOWER_BOXES = Object.freeze([1, 2, 3, 4, 5].map(n => `berimondTower${n}`))
/** The fewest soldiers the first wave sends, as Lazy Lord's editor checks. */
const WAVE_ONE_MIN = 32
/** Tools a side holds in Berimond. */
const TOOL_ROOM = Object.freeze({ flank: 30, front: 40 })
/** Soldiers a side holds when the tower's level is unknown. */
const TYPED_ROOM = Object.freeze({ flank: 52, front: 156 })
const MINUTE = 60_000
/** After a failed look the tower is looked at again after these waits; one failure more drops it. */
const LOOK_WAITS_MS = Object.freeze([2 * MINUTE, 4 * MINUTE])
const ALL_CUT_STEP = 2, ALL_CUT_MAX = 20
const NO_CUT = Object.freeze({ cut: 0, allCut: 0 })
const RESUPPLY_FIRST_WAIT_MS = 2 * MINUTE, RESUPPLY_MAX_WAIT_MS = 30 * MINUTE

const num = value => Number(value) || 0
/** The Berimond attack advisor's type in `aa` and `cra` (docs/protocol/advisors.md). */
const ADVISOR = 3

/** A position as the game writes it, where a comma groups thousands: "1,264:67" is 1264:67. */
function parseTower(text) {
    const match = String(text ?? "").replace(/[\s,.]/g, "").match(/^(\d+):(\d+)$/)
    if (!match)
        return undefined
    const x = Number(match[1]), y = Number(match[2])
    return { x, y, key: `${x}:${y}` }
}

/** The towers in the player's boxes, in order, without repeats or the `dropped` keys; `bad` counts boxes that hold no position. */
function readTowers(options, dropped = []) {
    const filled = TOWER_BOXES.map(box => String(options?.[box] ?? "").trim()).filter(Boolean)
    const parsed = filled.map(parseTower)
    const towers = []
    for (const tower of parsed)
        if (tower && !dropped.includes(tower.key) && !towers.some(t => t.key == tower.key))
            towers.push(tower)
    return { towers, bad: parsed.filter(tower => !tower).length }
}

// ---- Lanes ----
/** The lanes to the enemy capital, by the `berimondLane` choice; the first choice is the player's own list. */
const LANES = Object.freeze([undefined, "top", "middle", "bottom"])
/** The first and last camp number of each lane's towers on the red side, from the player's end to the capital. */
const LANE_CAMPS = Object.freeze({ middle: [4, 19], top: [20, 33], bottom: [34, 47] })
/** The blue side numbers its towers this much higher. */
const BLUE_CAMPS = 44
const BLUE_KING = -410

/** A tower's map record as the lanes use it (docs/protocol/berimond-kingdom.md, "Tower AI layout"). */
const readTowerRecord = ({ x, y, extraData = [] }) => ({
    x: Number(x), y: Number(y), key: `${x}:${y}`, owner: Number(extraData[0]),
    fallen: Number(extraData[1]) == 1, locked: Array.isArray(extraData[2]) && extraData[2].length > 0, camp: Number(extraData[6]),
})

/** The standing towers of `owner`'s `lane`, the one nearest the player's side first, without the `dropped` keys. */
function laneTowers(areaInfos, owner, lane, dropped = []) {
    const [first, last] = LANE_CAMPS[lane].map(camp => camp + (owner == BLUE_KING ? BLUE_CAMPS : 0))
    return areaInfos.filter(info => Number(info?.type) == TARGET.areaType).map(readTowerRecord)
        .filter(t => t.owner == owner && t.camp >= first && t.camp <= last && !t.fallen && !dropped.includes(t.key))
        .sort((a, b) => a.camp - b.camp).map(({ x, y, key }) => ({ x, y, key }))
}

/** The map squares, 100 tiles wide, that hold `owner`'s towers of `lane`. The bottom lane alone lies on both rows. */
const laneBoxes = (owner, lane) => (lane == "bottom" ? [0, 100] : [0]).flatMap(y =>
    (owner == BLUE_KING ? [1300, 1400, 1500] : [1200, 1100, 1000]).map(x => [x, y, x + 99, y + 99]))

/** What a look's map record says of a tower: "tower" when it can be attacked, "fallen", "locked" behind another, or "notTower". */
function readLook(areaInfo) {
    if (Number(areaInfo?.type) != TARGET.areaType)
        return "notTower"
    const { fallen, locked } = readTowerRecord(areaInfo)
    return fallen ? "fallen" : locked ? "locked" : "tower"
}

/**
 * The tower list. `ordered` means a lane: every tower is locked behind the one before it, so the first is dropped only
 * once it is gone. `find` means the player listed none and the game's own finder picks each tower, so nothing is
 * dropped and the list never runs out. `stop` is set once the plugin is done for this event.
 */
function newQueue(towers, { find = false, ordered = false } = {}) {
    return { towers: [...towers], order: towers.map(t => t.key), find, ordered, seen: [], lookFails: {}, refusedInARow: 0, stop: !find && towers.length == 0 ? "towersDone" : undefined }
}

function drop(queue, key, reason) {
    const towers = queue.towers.filter(t => t.key != key)
    const { [key]: _, ...lookFails } = queue.lookFails
    const stop = queue.stop ?? (!queue.find && towers.length == 0 ? "towersDone" : undefined)
    return { queue: { ...queue, towers, lookFails, stop }, effect: { drop: key, reason } }
}

/** How long a tower that isn't ready waits before the plugin looks at it again. */
const HOLD_MS = 5 * 60_000
/** With no other tower to go on with, it is looked at again this soon. */
const ONLY_HOLD_MS = 60_000

/** The tower `key` isn't ready: it waits at the back of the list, or in its place in a lane. No refusal is counted. */
function holdTower(queue, key, now) {
    const tower = queue.towers.find(t => t.key == key)
    if (!tower)
        return queue
    const only = queue.ordered || queue.towers.length == 1
    return {
        ...queue, towers: queue.ordered ? queue.towers : [...queue.towers.filter(t => t.key != key), tower],
        heldUntil: { ...queue.heldUntil, [key]: now + (only ? ONLY_HOLD_MS : HOLD_MS) },
    }
}

/**
 * How long until the first tower may be looked at: 0 when it may now. Towers whose wait is over go back to the order
 * the player typed them in, ahead of the towers still waiting.
 */
function firstFree(queue, now) {
    if (queue.ordered)
        return { queue, waitMs: Math.max(0, (queue.heldUntil?.[queue.towers[0].key] ?? 0) - now) }
    const held = key => (queue.heldUntil?.[key] ?? 0) > now
    const typed = key => { const i = queue.order?.indexOf(key) ?? -1; return i < 0 ? Infinity : i }
    const free = queue.towers.filter(t => !held(t.key)).sort((a, b) => typed(a.key) - typed(b.key))
    const waiting = queue.towers.filter(t => held(t.key))
    if (free.length)
        return { queue: { ...queue, towers: [...free, ...waiting] }, waitMs: 0 }
    return { queue, waitMs: Math.min(...waiting.map(t => queue.heldUntil[t.key] - now)) }
}

/**
 * What a look (`ssi`) at the first tower means: "tower", "fallen", "locked", "empty" (INVALID_POSITION), "notTower" or
 * "failed". A fallen tower stays on the map and is dropped, and one locked behind another is held. An empty
 * spot or something else there drops the tower and is no refusal: destroyed where a tower was seen this event, else
 * never found. A failed look waits and tries again, and the third failure in a row drops the tower.
 */
function afterLook(queue, look) {
    const tower = queue.towers[0]
    const seen = queue.seen.includes(tower.key)
    if (look == "tower") {
        const { [tower.key]: _, ...lookFails } = queue.lookFails
        return { queue: { ...queue, lookFails, seen: seen ? queue.seen : [...queue.seen, tower.key] }, effect: { use: tower } }
    }
    if (look == "locked")
        return { queue, effect: { hold: tower.key } }
    if (look == "fallen")
        return drop(queue, tower.key, "destroyed")
    if (look == "empty")
        return drop(queue, tower.key, seen ? "destroyed" : "notFound")
    if (look == "notTower")
        return drop(queue, tower.key, seen ? "destroyed" : "wrongCoordinates")
    const fails = (queue.lookFails[tower.key] ?? 0) + 1
    if (fails > LOOK_WAITS_MS.length && queue.ordered)
        return { queue, effect: { waitMs: LOOK_WAITS_MS.at(-1) } }
    if (fails > LOOK_WAITS_MS.length)
        return drop(queue, tower.key, "lookFailed")
    return { queue: { ...queue, lookFails: { ...queue.lookFails, [tower.key]: fails } }, effect: { waitMs: LOOK_WAITS_MS[fails - 1] } }
}

/** An attack on `key` was "sent" or "refused". A refused tower is dropped, or held in a lane, and a second refusal in a row stops the plugin. */
function afterAttack(queue, key, outcome) {
    if (outcome == "sent")
        return { queue: { ...queue, refusedInARow: 0 }, effect: {} }
    const refusedInARow = queue.refusedInARow + 1
    const counted = { ...queue, refusedInARow, stop: queue.stop ?? (refusedInARow >= 2 ? "twoRefusals" : undefined) }
    if (queue.ordered)
        return { queue: counted, effect: { hold: key } }
    return queue.find ? { queue: counted, effect: { refused: key } } : drop(counted, key, "refused")
}

/**
 * What the plugin does about an error from building or sending an attack. Anything not listed is the game refusing
 * the tower, as Lazy Lord's plugin reads it.
 */
const ATTACK_OUTCOMES = Object.freeze({
    // The tower isn't ready: another hit is landing or it is cooling down. It waits at the back of the list, as the other
    // attack plugins hold a target that isn't ready, and is no refusal. A tower that fell is dropped by its next look.
    ATTACK_SCREEN_REFUSED: "cooling", COOLING_DOWN: "cooling",
    MISSING_UNITS: "retry", LORD_IS_USED: "retry", TIMED_OUT: "retry", CASTLE_LOCKED: "retry", LORD_TAKEN: "retry", CANT_START_NEW_ARMIES: "retry",
    ATTACK_TOO_MANY_UNITS: "tooMany",
    WONT_REACH_IN_TIME: "eventOver", EVENT_ALREADY_ENDED: "eventOver",
    NOT_ENOUGH_CURRENCY1: "coins",
    ATTACK_LIMIT_REACHED: "dailyLimit",
    NO_MORE_TROOPS: "troops",
})
const attackOutcome = error => ATTACK_OUTCOMES[error] ?? "refused"

/** The tower's level: field 7 of its map record, `extraData[4]`. Lazy Lord matched it to the soldiers the game showed. */
function towerLevel(areaInfo) {
    const level = Number(areaInfo?.extraData?.[4])
    return level > 0 ? level : undefined
}

/**
 * The soldiers each side may hold against a tower of `level`: attackers are 5 x level + 8, at most 260, and 320 from
 * level 70; a flank takes 20% of them, rounded up, and the middle the rest. The commander's `effects` raise each side,
 * all commanders lose `allCut` percent, and this commander `cut` soldiers more, after refusals for too many units.
 */
function troopRoom(level, effects = {}, { cut = 0, allCut = 0 } = {}) {
    let base = { ...TYPED_ROOM }
    if (level > 0) {
        const attackers = level <= 69 ? Math.min(260, 5 * level + 8) : 320
        const flank = Math.ceil(0.2 * attackers)
        base = { flank, front: attackers - 2 * flank }
    }
    const share = 1 - allCut / 100
    const side = (amount, bonus) => Math.max(1, Math.floor(amount * (1 + num(bonus) / 100) * share) - cut)
    return { flank: side(base.flank, effects.attackUnitAmountFlank), front: side(base.front, effects.attackUnitAmountFront) }
}

/** The cuts after the game refused a commander's attack for too many units: double its own, and 2% more for all. */
const cutAfterTooMany = ({ cut, allCut }) => ({ cut: cut == 0 ? 1 : cut * 2, allCut: Math.min(ALL_CUT_MAX, allCut + ALL_CUT_STEP) })

const isSoldier = info => Boolean(info?.role) && num(info.fightType) == 0
/** The camp's own auxiliaries are left out of autofill, as Lazy Lord's plugin leaves them. */
const autofillSoldier = info => isSoldier(info) && !num(info.isAuxiliary)
const fitsSide = (info, key) => info.slotTypes?.split(",").includes(key == "M" ? "1" : "2") ?? true
const TOOL_ROLES = Object.freeze({ wall: info => num(info.wallBonus) > 0, gate: info => num(info.gateBonus) > 0, shield: info => num(info.defRangeBonus) > 0 })
/** The role each tool slot takes, by side. */
const TOOL_SLOTS = Object.freeze({ L: ["wall", "shield"], R: ["wall", "shield"], M: ["wall", "gate", "shield"] })
const SIDE_KEYS = ["L", "R", "M"]
const isAttackTool = info => !info.role && Boolean(info.toolCategory) && info.typ == "Attack" && info.amountPerWave === undefined

/**
 * Fills the empty first wave `wave` from the camp's `inventory`: every side up to its `room` with the soldiers the camp
 * received, most numerous first, and its tool slots with wall, gate and archer tools. The attack waits for a full
 * wave, unless `campFull` says no more troops can come, and never goes with fewer than 32 soldiers. Takes what it
 * places out of `inventory` and returns the soldiers placed. Throws "NO_MORE_TROOPS", taking nothing, when it can't.
 */
function autofillWave(wave, inventory, room, { campFull = false, toolAllowed = info => toolAllowedAt(info, TARGET) } = {}) {
    const left = new Map(inventory.map(u => [u, u.amount]))
    const picks = []
    const take = (slot, unit, amount) => {
        left.set(unit, left.get(unit) - amount)
        picks.push([slot, unit, amount])
        return amount
    }
    const soldiers = inventory.filter(u => u.amount > 0 && autofillSoldier(u.unitInfo)).sort((a, b) => b.amount - a.amount)
    let placed = 0, full = true
    for (const key of SIDE_KEYS) {
        let space = key == "M" ? room.frontUnits : room.flankUnits
        for (const slot of wave[key].U) {
            const unit = soldiers.find(u => left.get(u) > 0)
            if (!unit || space <= 0)
                break
            space -= take(slot, unit, Math.min(space, left.get(unit)))
        }
        placed += (key == "M" ? room.frontUnits : room.flankUnits) - space
        full &&= space <= 0
    }
    if ((!full && !campFull) || placed < WAVE_ONE_MIN)
        throw "NO_MORE_TROOPS"
    const tools = inventory.filter(u => u.amount > 0 && isAttackTool(u.unitInfo) && toolAllowed(u.unitInfo))
    for (const key of SIDE_KEYS) {
        let space = key == "M" ? room.frontTools : room.flankTools
        wave[key].T.forEach((slot, i) => {
            const role = TOOL_ROLES[TOOL_SLOTS[key][i]]
            const unit = role && tools.find(u => left.get(u) > 0 && role(u.unitInfo) && fitsSide(u.unitInfo, key))
            if (unit && space > 0)
                space -= take(slot, unit, Math.min(Math.ceil(space / (wave[key].T.length - i)), left.get(unit)))
        })
    }
    for (const [slot, unit, amount] of picks) {
        slot[0] = unit.unitInfo.wodID
        slot[1] = amount
        unit.amount -= amount
    }
    return placed
}

/** The soldiers in a `cra`'s first wave. */
const waveOneSoldiers = attackInfo => SIDE_KEYS.reduce((sum, key) =>
    sum + (attackInfo.A?.[0]?.[key]?.U ?? []).reduce((n, slot) => n + (slot[0] > 0 ? num(slot[1]) : 0), 0), 0)

/**
 * A troop that may go to a camp that holds `campMead`: one that eats food, or mead while the camp has some, not beef,
 * and not Berimond's own auxiliaries. Troops that eat mead desert a camp without it.
 */
const isSendable = (info, campMead) => ["melee", "ranged"].includes(info?.role) && !num(info.isAuxiliary) &&
    info.beefSupply === undefined && (num(info.meadSupply) > 0 ? num(campMead) > 0 : num(info.foodSupply) > 0)

/**
 * What goes to the camp: once its `freeSpace` reaches the `threshold`, the `held` troops (`[wodID, amount]` in the
 * player's order) up to that space. `{ units }`, `{ noRoom }` while the camp has less room, or `{ short }` with what the
 * castle holds when that is under the threshold.
 */
function resupplyPlan({ freeSpace, threshold, held }) {
    if (freeSpace < threshold)
        return { noRoom: true }
    const total = held.reduce((sum, [, amount]) => sum + amount, 0)
    let remaining = Math.min(freeSpace, total)
    if (remaining < threshold)
        return { short: total }
    const units = []
    for (const [wodID, amount] of held) {
        if (remaining <= 0)
            break
        const sent = Math.min(amount, remaining)
        units.push([wodID, sent])
        remaining -= sent
    }
    return { units }
}

/**
 * The next transfer to the camp, from the one castle of `sources` that can send the most: `{ source, units }`, or
 * `{ short }` with the most troops a castle holds when the camp has room but none reaches the threshold, or `{}` when
 * there is nothing to send. Each source is `{ castle, troops, tools }`: `troops` as `held` in resupplyPlan, `tools` how
 * many of each it holds by wodID. `needed` is what the camp lacks of each tool, `[wodID, amount]`. No more than
 * `allowance` troops and tools go, troops first. The game takes one transfer into the camp at a time.
 */
function transferPlan({ freeSpace, threshold, sources, needed, allowance = Infinity }) {
    let best, short
    for (const { castle, troops, tools } of sources) {
        const step = resupplyPlan({ freeSpace: Math.min(freeSpace, allowance), threshold: Math.min(threshold, allowance), held: troops })
        if (step.short !== undefined && troops.length)
            short = Math.max(short ?? 0, step.short)
        const units = [...step.units ?? []]
        let left = allowance - units.reduce((sum, [, n]) => sum + n, 0)
        for (const [wodID, amount] of needed) {
            const n = Math.min(amount, tools.get(wodID) ?? 0, left)
            if (n > 0) {
                units.push([wodID, n])
                left -= n
            }
        }
        const total = units.reduce((sum, [, n]) => sum + n, 0)
        if (total > 0 && total > (best?.total ?? 0))
            best = { source: castle, units, total }
    }
    return best ? { source: best.source, units: best.units } : short === undefined ? {} : { short }
}

/** The camps wood and stone pay for, by the `berimondOpen` choice, from the game's prebuiltcastles.json. The third costs rubies. */
const STARTING_CAMPS = [undefined, { id: 1, wood: 900, stone: 900 }, { id: 2, wood: 9000, stone: 9000 }]
/** The game's level for Berimond. */
const MIN_LEVEL = 15
/** Opens Berimond with a camp: `PWR 0` and `OC2 0` never pay with rubies. */
const openRequest = start => ["fsc", { ID: start.id, PWR: 0, OC2: 0, SID: KINGDOM }]

/** The wait after `failures` refills in a row went wrong: 2 minutes, doubling, at most 30. */
const resupplyBackoffMs = failures => Math.min(RESUPPLY_MAX_WAIT_MS, RESUPPLY_FIRST_WAIT_MS * 2 ** (failures - 1))

/** What makes a `cra` an advisor run of `count` attacks. As the client, it asks for every report of a run of up to 25. */
function advisorFields(count) {
    const AAC = Math.min(9999, Math.max(2, Math.floor(count)))
    return { AAC, AASM: AAC <= 25 ? 1 : 0, AAT: ADVISOR }
}

/** A token is good for one event, so none goes with less of it left than this. */
const ADVISOR_MIN_LEFT_MS = 60 * MINUTE
/** Whether the advisor is "active" for the event in `info` (its `sei` entry), should be "activate"d, or is "off". */
function advisorStep({ info, tokens, mayActivate, leftMs }) {
    if (!(info?.ACI > 0))
        return "off"
    if (info.AAA == 1)
        return "active"
    return mayActivate && leftMs >= ADVISOR_MIN_LEFT_MS && (info.AAF == 1 || tokens > 0) ? "activate" : "off"
}

module.exports = {
    EVENT, KINGDOM, TARGET, TOWER_BOXES, WAVE_ONE_MIN, TOOL_ROOM, NO_CUT, ATTACK_OUTCOMES, HOLD_MS, ONLY_HOLD_MS, LANES, laneTowers, laneBoxes, readLook, holdTower, firstFree,
    parseTower, readTowers, newQueue, afterLook, afterAttack, attackOutcome,
    towerLevel, troopRoom, cutAfterTooMany, autofillWave, waveOneSoldiers,
    isSendable, resupplyPlan, transferPlan, resupplyBackoffMs, STARTING_CAMPS, MIN_LEVEL, openRequest,
    ADVISOR, advisorFields, advisorStep,
}
