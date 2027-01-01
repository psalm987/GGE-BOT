/**
 * Berimond Kingdom (event 3): attacks the watchtowers of the Berimond kingdom (10) from the player's camp there: the
 * lane to the enemy capital the player picked, one tower of the player's list after another, or the tower the game's
 * own finder picks when the list is empty. It keeps the camp stocked with the troops and tools the player picks, from the castles they pick, and skips the two-hour trip.
 * With the advisor on, one attack starts a run that the game repeats by itself (docs/protocol/advisors.md).
 * It can open Berimond with a camp that costs wood and stone. It never pays with rubies: skips come from the player's skip items, and the only horses are the coin horse and feathers.
 * The decisions live in berimondKingdomPlan.js; this file reads the game and sends. Ported from Lazy Lord's
 * be/plugins/berimondKingdom.js (MIT). The requests and replies are in docs/protocol/berimond-kingdom.md.
 */
const EVENT = 3

if (require("node:worker_threads").isMainThread) {
    const { commanderOptions, commanderChecks } = require("../commanderOptions.js")
    const { armyOptions, horseOption } = require("../army.js")
    const { TOWER_BOXES, TARGET } = require("../berimondKingdomPlan.js")
    return module.exports = {
        eventOnly: EVENT,
        targets: [TARGET],
        checks: commanderChecks,
        pluginOptions: [
            { type: "Select", key: "berimondOpen", selection: ["berimondOpenNever", "berimondOpenSimple", "berimondOpenVeterans"], default: 0 },
            { type: "Select", key: "berimondLane", selection: ["berimondLaneList", "berimondLaneTop", "berimondLaneMiddle", "berimondLaneBottom"], default: 0 },
            ...TOWER_BOXES.map(key => ({ type: "Text", key, default: "", showWhen: { key: "berimondLane", in: [0] } })),
            ...commanderOptions(),
            horseOption(0),
            { type: "Checkbox", key: "berimondFaster", default: false },
            { type: "Checkbox", key: "berimondAdvisor", default: false },
            { type: "Number", key: "berimondAdvisorAttacks", min: 2, max: 9999, default: 25, showWhen: { key: "berimondAdvisor", in: [1] } },
            { type: "Checkbox", key: "berimondAdvisorActivate", default: false, showWhen: { key: "berimondAdvisor", in: [1] } },
            ...armyOptions({ sides: { left: true, front: true, right: true }, waves: 1, tools: [], whenNoTools: "berimondSiegeTools" }),
            { type: "Rows", key: "berimondSources", columns: [{ key: "castle", type: "castle" }], default: [] },
            { type: "OrderedList", key: "berimondResupplyTroops", catalog: "troops", default: [] },
            { type: "Number", key: "berimondResupplyAt", min: 1, max: 100_000, unit: "troops", default: 100 },
            {
                type: "Rows", key: "toolRules", default: [],
                columns: [{ key: "tool", type: "tool" }, { key: "below", type: "number", min: 1, max: 10_000_000, default: 100 }, { key: "upTo", type: "number", min: 1, max: 10_000_000, default: 500 }],
            },
            { type: "Number", key: "berimondHourlyCap", min: 0, max: 1_000_000, default: 0 },
            { type: "Checkbox", key: "berimondUseSkips", default: true },
            { type: "Checkbox", key: "dryRun", default: false },
        ],
    }
}

const path = require("node:path")
const { events, botConfig, playerInfo, xtHandler } = require("../ggeBot.js")
const err = require("../err.json")
const { castles, movementEvents, ClientCommands, ClassTypes, KingdomSkipType, AreaType, resources } = require("../protocols.js")
const { ADVISORS, advisorFields, eventAdvisor } = require("../advisor.js")
const { waitToAttack, waitOutDailyLimit, getAttackInfo, courtyardRoom, getTotalAmountToolsFlank, getTotalAmountToolsFront, sendAttack, openAttackScreen, waitForTroops } = require("./attack/attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("./commander.js")
const { readArmy, fillFromPlan, missingFor, choice, HORSES } = require("../army.js")
const { noteShortage, sayPlanShort } = require("../troopShortage.js")
const { presetsListed } = require("../gamePresets.js")
const { ask, chore } = require("../chores.js")
const { boxMullerRandom, sleep, pause } = require("../pacing.js")
const eventGate = require("../eventGate.js")
const { spendSkip, skipRefused, MinuteSkipType } = require("./skips.js")
const { statusReporter, finishPlugin } = require("../pluginStatus.js")
const { pluginMemory } = require("../pluginMemory.js")
const { MAIN_CASTLE } = require("../legacyOptions.js")
const plan = require("../berimondKingdomPlan.js")
const { LOSSES_TO_LEAVE, newResults, resultCounter, towerLosses, advisorTotals } = require("../berimondResults.js")

const { KINGDOM } = plan
const options = botConfig.plugins[path.basename(__filename, ".js")] ?? {}
const dryRun = Boolean(options.dryRun)
const useSkips = options.berimondUseSkips !== false && !dryRun
const threshold = Math.max(1, Math.floor(Number(options.berimondResupplyAt) || 100))
const resupplyTroops = (Array.isArray(options.berimondResupplyTroops) ? options.berimondResupplyTroops : []).map(Number)
const startingCamp = plan.STARTING_CAMPS[Number(options.berimondOpen)]
const rowsOf = value => Array.isArray(value) ? value : []
const toolRules = rowsOf(options.toolRules).map(row => ({ wodID: Number(row.tool), below: Math.min(Number(row.below), Number(row.upTo)), upTo: Number(row.upTo) }))
    .filter(rule => rule.wodID > 0 && rule.below >= 1)
/** Troops and tools sent in any hour, no limit at 0. */
const hourlyCap = Math.max(0, Math.floor(Number(options.berimondHourlyCap) || 0)) || Infinity
const horse = choice(HORSES, options.horse, HORSES[0])
/** What the player's faster attacks take off the gap the account's attack delay sets. armyGap still holds. */
const soonerMs = options.berimondFaster ? 2000 : 0
const lane = plan.LANES[Number(options.berimondLane)]
const useAdvisor = Boolean(options.berimondAdvisor)
const advisorAttacks = Math.floor(Number(options.berimondAdvisorAttacks)) || 25
const activateAdvisor = Boolean(options.berimondAdvisorActivate)

const reportStatus = statusReporter(__filename)
const memory = pluginMemory(__filename)

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE
/** The courtyard and the wave slots are worked out for a target of this level, as Lazy Lord's plugin does. */
const SLOT_LEVEL = 70
const jitter = ms => boxMullerRandom(0.8 * ms, 1.2 * ms)

/** The event ended or the plugin stopped for this event: nothing more is sent. */
let over = false
let queue = plan.newQueue([])
let attacks = 0
let points
/** The camp's free space as `fuc` last said, undefined until asked. */
let freeSpace
/** Counts how the attacks end, from the event's start. */
let counter
const losses = towerLosses()
const keyOf = area => `${area.x}:${area.y}`

const camp = () => castles.find(c => c.kingdomID == KINGDOM && c.areaInfo?.type == AreaType.beriCastle)
const mainCastle = () => castles.find(c => c.kingdomID == 0 && c.areaInfo?.type == AreaType.mainCastle)

xtHandler.on("pep", (obj, result) => {
    if (Number(result) != 0 || Number(obj?.EID) != EVENT)
        return
    const read = Number(Array.isArray(obj.OP) ? obj.OP[0] : obj.OP)
    if (Number.isFinite(read))
        points = read
    counter?.points(points)
})

/**
 * When the account last started an army. Two army starts close together can get the connection closed
 * (CANT_START_NEW_ARMIES), so an attack or a transfer keeps 3.5 to 6 seconds after the last one, whichever plugin sent it.
 */
let lastArmyAt = 0
for (const cmd of ["cra", "cat", "cds", "kut"])
    xtHandler.on(cmd, (_, result) => Number(result) == 0 && (lastArmyAt = Date.now()))
async function armyGap() {
    const wait = boxMullerRandom(3500, 6000) - (Date.now() - lastArmyAt)
    if (wait > 0)
        await sleep(wait)
    lastArmyAt = Date.now()
}

// ---- Memory across restarts ----
/** Takes the event's end in: towers dropped earlier this event stay dropped, and a new event forgets them. */
function noteEvent(info) {
    const endsAt = Date.now() + (Number(info?.RS) > 0 ? Number(info.RS) * SECOND : 7 * 24 * 60 * MINUTE)
    const sameEvent = Number(memory.get("eventEndsAt")) > Date.now()
    const kept = sameEvent ? memory.get("dropped") : undefined
    if (!sameEvent)
        memory.set("results", null)
    memory.set("eventEndsAt", endsAt)
    memory.set("dropped", Array.isArray(kept) ? kept : [])
    return memory.get("dropped")
}

// ---- The tower list ----
const DROP_LOGS = {
    destroyed: ["log", "berimondTowerDestroyed"],
    notFound: ["warn", "berimondTowerNotFound"],
    wrongCoordinates: ["warn", "berimondTowerWrongPlace"],
    lookFailed: ["warn", "berimondTowerLookFailed"],
    refused: ["warn", "berimondTowerRefused"],
}
function noteDrop({ drop, reason }) {
    const [level, key] = DROP_LOGS[reason]
    console[level](key, drop, queue.towers.length)
    memory.set("dropped", [...memory.get("dropped") ?? [], drop])
}

/**
 * The player's lane as a tower list, read from the map: the towers of the side the game's own finder points at. The
 * side never changes in an event. Undefined after a wait, or once the plugin stops.
 */
async function readLane() {
    const front = await findTower()
    if (!front || over)
        return undefined
    const owner = Number(front.extraData[0])
    const seen = []
    for (const box of plan.laneBoxes(owner, lane)) {
        await pause(3 * SECOND, 6 * SECOND)
        if (over)
            return undefined
        const read = await ClientCommands.getAreaInfo(KINGDOM, ...box, false, true).catch(() => undefined)
        if (read?.result != 0) {
            await sleep(jitter(MINUTE))
            return undefined
        }
        seen.push(...read.areaInfo)
    }
    return plan.laneTowers(seen, owner, lane, memory.get("dropped") ?? [])
}

/** The tower to attack next, looked at first, or undefined after a wait or once the plugin stops. */
async function nextTower() {
    if (lane && !queue.ordered) {
        const towers = await readLane()
        if (!towers)
            return undefined
        queue = plan.newQueue(towers, { ordered: true })
    }
    counter?.judge()
    if (queue.find) {
        const found = await findTower()
        const leftMs = found ? losses.leftFor(keyOf(found)) : 0
        if (leftMs == 0)
            return found
        // The game's finder may name another tower before the wait is over.
        await sleep(Math.min(leftMs, jitter(2 * MINUTE)))
        return undefined
    }
    while (!over && !queue.stop) {
        const free = plan.firstFree(queue, Date.now())
        queue = free.queue
        if (free.waitMs > 0) {
            await sleep(free.waitMs)
            return undefined
        }
        const tower = queue.towers[0]
        if (losses.leftFor(tower.key) > 0) {
            queue = plan.holdTower(queue, tower.key, Date.now())
            continue
        }
        const { areaInfo, result } = await ClientCommands.preSpyInfo(tower.x, tower.y, KINGDOM, false).catch(() => ({ result: -1 }))
        const look = result == 0 ? plan.readLook(areaInfo)
            : err[result] == "INVALID_POSITION" ? "empty" : "failed"
        const step = plan.afterLook(queue, look)
        queue = step.queue
        if (step.effect.use)
            return areaInfo
        if (step.effect.drop) {
            noteDrop(step.effect)
            continue
        }
        if (step.effect.hold) {
            queue = plan.holdTower(queue, tower.key, Date.now())
            continue
        }
        console.debug("[berimond] look failed", tower.key, err[result] ?? result)
        await sleep(jitter(step.effect.waitMs))
        return undefined
    }
    return undefined
}

/** How long the plugin waits when the game's finder names no tower. */
const FINDER_WAIT_MS = 2 * MINUTE
/** The tower the game's finder (`fnt`) picks, as the client's own "next tower" button asks for it. */
async function findTower() {
    const { reply, result } = await ask("fnt", {})
    const record = reply?.gaa?.AI?.[0]
    if (result === 0 && Number(record?.[0]) == AreaType.watchTower)
        return new ClassTypes.ServerGetAreaInfo(reply.gaa).areaInfo[0]
    console.debug("[berimond] fnt", err[result] ?? result)
    reportStatus("waiting", "statusBerimondNoTowerFound", { minutes: FINDER_WAIT_MS / MINUTE })
    await sleep(jitter(FINDER_WAIT_MS))
    return undefined
}

// ---- Attacks ----
function stopFor(reason) {
    over = true
    if (reason == "twoRefusals") {
        console.error("berimondTwoRefusals")
        reportStatus("stopped", "statusBerimondTwoRefusals")
    } else {
        console.warn("berimondTowersDone")
        reportStatus("stopped", "statusBerimondTowersDone")
    }
}

/** The event is over, or ends before an attack could land: the runner switches the plugin off until the next one. */
function eventOver() {
    if (finishedSaid)
        return
    finishedSaid = true
    over = true
    console.log("berimondEventOver")
    reportStatus("stopped", "statusBerimondEventOver")
    finishPlugin(__filename, "eventOver")
}
let finishedSaid = false

const reportAttacking = tower => reportStatus("running", "statusBerimondAttacking", { tower: `${tower.x}:${tower.y}`, attacks, points: points ?? 0 })

// ---- The attack advisor ----
const advisor = eventAdvisor(ADVISORS.berimond, EVENT, { activated: "berimondAdvisorActivated", refused: "berimondAdvisorRefused", inactive: "berimondAdvisorInactive" })

const reportAdvisor = (tower, number, count) => reportStatus("running", "statusBerimondAdvisor", { tower: `${tower.x}:${tower.y}`, number, count, attacks, points: points ?? 0 })

/** Counts the attacks the game repeats by itself. "outgoing" can fire again for one movement. */
const repeats = new WeakSet()
/** The attack loop runs. Once it stopped on an error, its status stays. */
let attacking = false
movementEvents.on("outgoing", movement => {
    const run = movement.advisor
    if (over || !attacking || run?.type != ADVISORS.berimond.type || !(run.number > 1) || movement.owner.ownerID != playerInfo.playerID ||
        movement.targetAttack.type != AreaType.watchTower || repeats.has(movement))
        return
    repeats.add(movement)
    attacks++
    reportAdvisor(movement.targetAttack, run.number, run.count)
})

// ---- How the attacks end ----
const RESULTS_EVERY_MS = MINUTE
/** The advisor's failure code for a run the camp could not fill (docs/protocol/advisors.md). */
const OUT_OF_UNITS = 4
const TOTALS_EVERY_MS = 15 * MINUTE
/** Keeps the tally in the plugin's memory, where Grafana reads it (docs/protocol/berimond-kingdom.md). */
function countResults() {
    const results = memory.get("results") ?? newResults(Date.now())
    counter = resultCounter(results, {
        onEnd(tower, lost) {
            if (!losses.ended(tower, lost) || over)
                return
            const minutes = Math.ceil(losses.leftFor(tower) / MINUTE)
            console.warn("berimondTowerTooStrong", tower)
            reportStatus("waiting", "statusBerimondTowerTooStrong", { tower, losses: LOSSES_TO_LEAVE, minutes })
        },
    })
    const own = movement => !over && movement.owner.ownerID == playerInfo.playerID && movement.kingdomID == KINGDOM
    movementEvents.on("outgoing", movement => {
        const { lordID, lordPosition } = movement.lord
        if (!own(movement) || !Number.isFinite(lordID))
            return
        if (movement.targetAttack.type == AreaType.watchTower)
            counter.sent({ id: movement.id, lordID, commander: lordPosition + 1, landsAt: movement.arrivesAt, tower: keyOf(movement.targetAttack) })
        else if (movement.sourceAttack.type == AreaType.watchTower)
            counter.home(lordID)
    })
    xtHandler.on("sne", obj => Array.isArray(obj?.MSG) && obj.MSG.forEach(message => {
        if (counter.message(message) === OUT_OF_UNITS)
            campIsShort()
    }))
    let kept = JSON.stringify(results)
    chore("berimondKingdom", async () => {
        counter.judge()
        const now = JSON.stringify(results)
        if (now != kept)
            memory.set("results", results)
        kept = now
        return over ? undefined : RESULTS_EVERY_MS
    }, RESULTS_EVERY_MS)
    if (useAdvisor && !dryRun)
        chore("berimondKingdom", async () => {
            if (over)
                return undefined
            if (attacks > 0) {
                const { reply, result } = await ask("aao", { AAT: ADVISORS.berimond.type }, 15_000, (reply, result) => result != 0 || Number(reply.AAT) == ADVISORS.berimond.type)
                if (result === 0)
                    results.game = advisorTotals(reply, Date.now())
            }
            return jitter(TOTALS_EVERY_MS)
        }, jitter(5 * MINUTE))
}

/**
 * One attack on `towerInfo` from the camp, inside the account's attack queue: the attack screen (`aci`), which
 * reads the camp's troops and the commander's bonuses there, then the army and the `cra`. Undefined once the plugin
 * stopped, or while the tower is left alone. Throws the game's error, or "NO_MORE_TROOPS" while the camp can't fill it.
 */
async function attackOnce(beri, towerInfo, commander, army) {
    // The attack may have waited minutes for a commander or the attack limits, and the tower may have beaten others since.
    const mayAttack = () => {
        counter?.judge()
        return !over && losses.leftFor(keyOf(towerInfo)) == 0
    }
    if (!mayAttack())
        return undefined
    const lord = await openAttackScreen(beri, towerInfo, KINGDOM, commander, { dryRun })
    const effects = lord.getEffects(towerInfo.type)
    const level = plan.towerLevel(towerInfo)
    const troops = plan.troopRoom(level, effects)
    const tools = level ? { flank: getTotalAmountToolsFlank(level, 0), front: getTotalAmountToolsFront(level) } : plan.TOOL_ROOM
    const room = { flankUnits: troops.flank, frontUnits: troops.front, flankTools: tools.flank, frontTools: tools.front, courtyard: courtyardRoom(SLOT_LEVEL, effects) }
    const attackInfo = getAttackInfo(KINGDOM, beri, towerInfo, lord, SLOT_LEVEL, army.mode == "waves" ? undefined : 1, horse, effects.additionalWaves)
    // The client ticks "share view" against a Berimond target (capture of 26 Nov 2026).
    attackInfo.AV = 1
    if (army.mode == "waves")
        fillFromPlan(attackInfo, army.waves, beri.unitInventory, room, plan.TARGET)
    else
        plan.autofillWave(attackInfo.A[0], beri.unitInventory, room, { campFull: freeSpace < threshold })
    if (plan.waveOneSoldiers(attackInfo) < plan.WAVE_ONE_MIN)
        throw "WAVE_ONE_SMALL"
    // Asked once the army is known to fill, so no token goes on an attack that can't leave.
    const advised = useAdvisor && await advisor.ready({ mayActivate: activateAdvisor, leftMs: Number(memory.get("eventEndsAt")) - Date.now(), dryRun })
    await pause(500, 1200)
    if (over)
        return undefined
    if (advised)
        Object.assign(attackInfo, advisorFields(ADVISORS.berimond.type, advisorAttacks))
    return sendAttack(attackInfo, KINGDOM, towerInfo.x, towerInfo.y, {
        dryRun, level, soonerMs,
        async beforeSend() {
            // The attack dialog's own seconds count toward the army gap.
            await armyGap()
            return mayAttack()
        },
    })
}

/** Wakes an attack that waits for troops: a transfer is no march, so no "return" says it landed. */
let transferLanded = () => {}

/** What the plugin does after `error` from an attack on `towerInfo`. */
async function afterError(error, towerInfo, beri, army) {
    const outcome = error == "WAVE_ONE_SMALL" ? "waveOneSmall" : plan.attackOutcome(error)
    console.debug("[berimond] attack", `${towerInfo.x}:${towerInfo.y}`, error, outcome)
    switch (outcome) {
        case "refused": {
            const step = plan.afterAttack(queue, `${towerInfo.x}:${towerInfo.y}`, "refused")
            queue = step.queue
            if (step.effect.drop)
                noteDrop(step.effect)
            if (step.effect.hold)
                queue = plan.holdTower(queue, step.effect.hold, Date.now())
            if (queue.stop)
                stopFor(queue.stop)
            return pause(10 * SECOND, 20 * SECOND)
        }
        case "cooling":
            if (!queue.find)
                queue = plan.holdTower(queue, `${towerInfo.x}:${towerInfo.y}`, Date.now())
            console.debug("[berimond] not ready, held", `${towerInfo.x}:${towerInfo.y}`)
            // A held tower leaves the turn to the next one. The game's finder may name the same tower again.
            return queue.find ? pause(10 * SECOND, 20 * SECOND) : pause(1 * SECOND, 3 * SECOND)
        case "eventOver":
            return eventOver()
        case "coins":
            console.warn("berimondNoCoins")
            return sleep(jitter(10 * MINUTE))
        case "dailyLimit":
            return waitOutDailyLimit(reportStatus)
        case "troops":
            reportStatus("waiting", "statusBerimondWaitingTroops")
            shortTools = missingFor(army.waves)
            noteShortage(__filename, beri, shortTools)
            sayPlanShort(__filename, beri, shortTools)
            campIsShort()
            return Promise.race([waitForTroops(movement => movement.kingdomID == KINGDOM), new Promise(resolve => transferLanded = resolve)])
        case "waveOneSmall":
            over = true
            console.error("berimondWaveOneSmall", plan.WAVE_ONE_MIN)
            return reportStatus("error", "statusBerimondWaveOneSmall", { min: plan.WAVE_ONE_MIN })
        default:
            return pause(10 * SECOND, 20 * SECOND)
    }
}

async function attackLoop() {
    const army = readArmy(options, reportStatus)
    if (!army || !await presetsListed(army, reportStatus))
        return
    attacking = true
    while (!over) {
        const beri = camp()
        if (!beri) {
            reportStatus("waiting", "statusBerimondNoCamp")
            await sleep(jitter(MINUTE))
            continue
        }
        const towerInfo = await nextTower()
        if (queue.stop && !over)
            stopFor(queue.stop)
        if (!towerInfo || over)
            continue
        const commander = await waitForCommanderAvailable(options.commanderWhiteList, undefined, undefined, __filename)
        try {
            const sent = await waitToAttack(() => attackOnce(beri, towerInfo, commander, army), __filename)
            if (!sent || sent.dryRun)
                freeCommander(commander.lordID)
            if (!sent)
                continue
            queue = plan.afterAttack(queue, keyOf(towerInfo), "sent").queue
            losses.sent(keyOf(towerInfo))
            shortTools = []
            attacks++
            if (!sent.dryRun)
                console.log("berimondAttacked", `${towerInfo.x}:${towerInfo.y}`)
            const runLength = sent.AAM?.UM?.AAC
            if (runLength > 0)
                reportAdvisor(towerInfo, 1, runLength)
            else
                reportAttacking(towerInfo)
            // A dry run changes nothing in the game, so it looks again only after a while.
            if (sent.dryRun)
                await sleep(jitter(5 * MINUTE))
        } catch (error) {
            error == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
            await afterError(error, towerInfo, beri, army)
        }
    }
}

// ---- Keeping the camp stocked ----
/** When each transfer timer was seen: `troopTransfer.remainingTime` is the seconds left when the game sent it. */
const seenAt = new WeakMap()
function transferLeftMs(castle) {
    const transfer = castle.troopTransfer
    if (!(transfer?.remainingTime > 0))
        return 0
    if (!seenAt.has(transfer))
        seenAt.set(transfer, Date.now())
    return Math.max(0, transfer.remainingTime * SECOND - (Date.now() - seenAt.get(transfer)))
}

/** Skips the transfer on its way into the camp (`msk` TT 1). A reply without a new timer counts the skip down on the old one. */
async function skipTransfer(beri) {
    while (transferLeftMs(beri) > 0 && !over) {
        const before = beri.troopTransfer
        const skip = spendSkip(transferLeftMs(beri) / SECOND)
        if (skip == undefined)
            return
        await pause(1000, 3000)
        const result = await ClientCommands.skipResourceTransfer(skip, KINGDOM, KingdomSkipType.sendTroops).catch(() => undefined)
        if (result != 0) {
            if (skipRefused(skip, result))
                continue
            return
        }
        if (beri.troopTransfer === before)
            before.remainingTime -= MinuteSkipType[skip] * 60
    }
}

/** The castles that send, as the player picked them, or the main castle when none is. Berimond itself never sends. */
function sendingCastles() {
    const refs = rowsOf(options.berimondSources).map(row => row?.castle).filter(ref => ref && ref.kingdom != KINGDOM)
    if (refs.length == 0)
        return [mainCastle()].filter(Boolean)
    return [...new Set(refs.map(ref => castles.find(c => c.kingdomID == ref.kingdom &&
        (ref.id == MAIN_CASTLE ? [AreaType.mainCastle, AreaType.externalKingdom].includes(c.areaInfo?.type) : c.id == ref.id))))].filter(Boolean)
}

const heldIn = (castle, wodID) => (castle.unitInventory ?? []).filter(u => Number(u.unitInfo?.wodID) == wodID).reduce((sum, u) => sum + u.amount, 0)
/** The wodIDs the last attack found too few of, empty once one left. */
let shortTools = []
/** What the camp lacks of the player's tools, `[wodID, amount]`: those under their mark, and those an attack waits for. */
const toolsNeeded = beri => toolRules.map(({ wodID, below, upTo }) => [wodID, heldIn(beri, wodID) < below || shortTools.includes(wodID) ? upTo - heldIn(beri, wodID) : 0]).filter(([, n]) => n > 0)

/** The transfers of the last hour, `{ at, units }`. */
let recent = []
function allowanceNow() {
    recent = recent.filter(sent => Date.now() - sent.at < HOUR)
    return Math.max(0, hourlyCap - recent.reduce((sum, sent) => sum + sent.units, 0))
}

let resupplyFailures = 0
function backOff(...parts) {
    resupplyFailures++
    const ms = plan.resupplyBackoffMs(resupplyFailures)
    console.warn(...parts, Math.round(ms / MINUTE))
    return jitter(ms)
}

let wakeResupply = () => {}
/** An attack waits for troops or tools: the camp is looked at now, unless refills fail or the listed troops must stay home. */
function campIsShort() {
    if (resupplyFailures == 0 && !meadLogged)
        wakeResupply(boxMullerRandom(2 * SECOND, 5 * SECOND))
}

/** From a transfer's start, or the skip that ends it, to the next look at the camp. */
const soon = () => boxMullerRandom(2 * SECOND, 4 * SECOND)
/** Between two looks at a camp that needs nothing: each asks its free space (`fuc`). */
const campLookWait = () => boxMullerRandom(30 * SECOND, 60 * SECOND)

let transferOnWay = false
let meadLogged = false
/** The most one transfer takes to the camp, learned: half of one the game refused for lack of tents, doubled by each that goes. */
let campTakes = Infinity

/**
 * One check of the camp: skip a transfer still on its way, else ask the camp's free space (`fuc`). Once that reaches
 * the threshold, or the camp is short of a tool, send the listed troops and tools from the castle that can send the
 * most (`kut`). Returns the wait before the next check.
 */
async function resupply() {
    if (over)
        return undefined
    const beri = camp()
    if (!beri)
        return 2 * MINUTE
    if (transferLeftMs(beri) > 0) {
        transferOnWay = true
        if (useSkips)
            await skipTransfer(beri)
        const left = transferLeftMs(beri)
        return left > 0 ? Math.min(left + soon(), 30 * MINUTE) : soon()
    }
    const { reply, result } = await ask("fuc", { CID: beri.id })
    if (err[result] == "INVALID_AREA") {
        console.error("berimondFreeSpaceRefused")
        return undefined
    }
    if (result !== 0 || !(Number(reply?.FUC) >= 0))
        return 2 * MINUTE
    freeSpace = Number(reply.FUC)
    // Autofill sends a part wave only once it knows the camp is full, so the attack wakes after that count.
    if (transferOnWay) {
        transferOnWay = false
        transferLanded()
    }
    if (allowanceNow() < 1)
        return jitter(MINUTE) + recent[0].at + HOUR - Date.now()
    const hasRoom = resupplyTroops.length > 0 && freeSpace >= threshold
    // Tools need a soldier with them, so a full camp waits for both.
    if (!hasRoom && (freeSpace < 1 || toolsNeeded(beri).length == 0))
        return campLookWait()
    const sending = sendingCastles()
    if (sending.length == 0)
        return backOff("berimondNoMainCastle")
    // The game's own count of the castles, read right before the transfer: the bot's lags behind attacks that left.
    await ask("dcl", { CD: 1 })
    const campMead = (camp() ?? beri).mead
    const listed = sending.flatMap(castle => (castle.unitInventory ?? []).filter(u => resupplyTroops.includes(Number(u.unitInfo?.wodID)) && u.amount > 0))
    const meadTroopsStay = listed.some(u => Number(u.unitInfo.meadSupply) > 0 && !plan.isSendable(u.unitInfo, campMead))
    if (meadTroopsStay && !meadLogged)
        console.warn("berimondMeadTroopsStay")
    meadLogged = meadTroopsStay
    const step = plan.transferPlan({
        freeSpace, threshold, needed: toolsNeeded(beri), allowance: Math.min(allowanceNow(), campTakes),
        sources: sending.map(castle => ({
            castle,
            troops: resupplyTroops.flatMap(wodID => (castle.unitInventory ?? [])
                .filter(u => Number(u.unitInfo?.wodID) == wodID && u.amount > 0 && plan.isSendable(u.unitInfo, campMead))
                .map(u => [wodID, u.amount])),
            tools: new Map(toolRules.map(({ wodID }) => [wodID, heldIn(castle, wodID)])),
        })),
    })
    if (!step.units && step.short === undefined && toolsNeeded(beri).length == 0)
        return meadTroopsStay ? jitter(10 * MINUTE) : boxMullerRandom(MINUTE, 2 * MINUTE)
    if (!step.units)
        return backOff("berimondResupplyShort", step.short ?? 0, freeSpace)
    const { source, units } = step
    const request = { SCID: source.id, SKID: source.kingdomID, TKID: KINGDOM, CID: -1, A: units }
    if (dryRun) {
        console.log("berimondDryRunKut", JSON.stringify(request))
        return 30 * MINUTE
    }
    await armyGap()
    if (over)
        return undefined
    const sent = await ClientCommands.kingdomTroopTransfer(source.id, source.kingdomID, KINGDOM, units).catch(error => error)
    const amount = units.reduce((sum, [, n]) => sum + n, 0)
    if (err[sent] == "TOO_MUCH_UNITS")
        campTakes = Math.max(1, Math.floor(amount / 2))
    if (sent !== 0)
        return backOff("berimondResupplyRefused", err[sent] ?? sent)
    campTakes *= 2
    resupplyFailures = 0
    recent.push({ at: Date.now(), units: amount })
    console.log("berimondResupplySent", JSON.stringify(units))
    return soon()
}

// ---- Opening Berimond ----
const OPEN_TRIES = 3
let openRefusals = 0
/** One try at opening Berimond with the camp the player chose. Returns the wait before the next one, nothing when done. */
async function openBerimond() {
    if (over || camp() || openRefusals >= OPEN_TRIES)
        return undefined
    const main = mainCastle()
    if (!main || !(playerInfo.playerLevel >= plan.MIN_LEVEL))
        return 10 * MINUTE
    await ask("dcl", { CD: 1 })
    if (over || camp())
        return undefined
    if (!(main.wood >= startingCamp.wood && main.stone >= startingCamp.stone)) {
        if (!openShortLogged)
            console.warn("berimondOpenWaiting", startingCamp.wood)
        openShortLogged = true
        return jitter(2 * MINUTE)
    }
    const [cmd, payload] = plan.openRequest(startingCamp)
    if (dryRun) {
        console.log("dryRunCrm", cmd, " ", JSON.stringify(payload))
        return undefined
    }
    const { result } = await ask(cmd, payload)
    if (result === 0) {
        console.log("berimondOpened")
        return undefined
    }
    openRefusals++
    console.warn("berimondOpenRefused", err[result] ?? result ?? "TIMED_OUT")
    // One faction has all but won, and nobody joins until the next event.
    return err[result] == "FACTION_LAST_MAN_STANDING_ACTIVE" ? undefined : jitter(10 * MINUTE)
}
let openShortLogged = false

/** Fresh castle data after troops come home to the camp, at most one request a few seconds after the return. */
let refreshing = false
movementEvents.on("return", movement => {
    if (over || refreshing || movement?.kingdomID != KINGDOM)
        return
    refreshing = true
    sleep(boxMullerRandom(1500, 3000)).then(() => ask("dcl", { CD: 1 })).catch(() => undefined).finally(() => refreshing = false)
})

// ---- Start and stop ----
function start(info) {
    const { towers, bad } = plan.readTowers(options, noteEvent(info))
    if (bad > 0 && !lane)
        console.warn("berimondBadTowers", bad)
    const listed = plan.TOWER_BOXES.some(box => String(options[box] ?? "").trim())
    // A lane's towers are read once the camp is there to attack from.
    queue = plan.newQueue(lane ? [] : towers, { find: Boolean(lane) || !listed })
    if (queue.stop)
        return stopFor(queue.stop)
    reportStatus("running", "statusBerimondStarting")
    countResults()
    ask("pep", { EID: EVENT }, 15_000, reply => Number(reply.EID) == EVENT).catch(() => undefined)
    attackLoop().catch(error => {
        attacking = false
        console.error(error)
        reportStatus("error", "statusBerimondFailed")
    })
    if (startingCamp && !camp())
        chore("berimondKingdom", openBerimond, boxMullerRandom(20 * SECOND, 60 * SECOND))
    if (resupplyTroops.length || toolRules.length)
        wakeResupply = chore("berimondKingdom", resupply, boxMullerRandom(5 * SECOND, 10 * SECOND))
}

eventGate.onStop(EVENT, eventOver)

reportStatus("waiting", "statusBerimondWaitingForEvent")
events.once("load", () => eventGate.whenActive(EVENT).then(info => {
    if (!over)
        start(info)
}))
