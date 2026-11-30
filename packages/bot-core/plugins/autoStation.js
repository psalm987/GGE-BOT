/**
 * Auto Station: when a player attacks one of the account's castles, moves the troops out to a protected alliance
 * castle just before the attack lands and calls them home once it is over. See docs/protocol/stationing.md.
 */
const GATE_CHOICES = ["Off", "Open the gates for 6 hours", "Open the gates for 12 hours"]
const optionDefs = [
    { type: "Number", key: "stationLeadSeconds", min: 20, max: 600, step: 5, unit: "seconds", default: 60 },
    { type: "Select", key: "stationDestination", selection: ["Auto: the nearest alliance castle under protection", "Fixed: the castles listed below"], default: 0 },
    { type: "Number", key: "stationMinProtectionHours", min: 1, max: 168, step: 1, unit: "hours", default: 1 },
    {
        type: "Rows", key: "stationFixedDestinations", default: [], columns: [
            { key: "stationKingdom", type: "kingdom" },
            { key: "stationX", type: "number", min: 0, max: 1300 },
            { key: "stationY", type: "number", min: 0, max: 1300 },
        ],
    },
    { type: "Select", key: "stationTroops", selection: ["Every troop", "Attack troops only"], default: 0 },
    {
        type: "Rows", key: "stationReserve", default: [], columns: [
            { key: "castle", type: "castle" },
            { key: "troop", type: "troop" },
            { key: "stationKeep", type: "number", min: 0, max: 10_000_000 },
        ],
    },
    ...require("../commanderOptions.js").commanderOptions(),
    { type: "Select", key: "stationGateFallback", selection: GATE_CHOICES, default: 0 },
    { type: "Number", key: "stationGateMaxRubies", min: 0, max: 60_000, step: 10, unit: "rubies", default: 700 },
    { type: "Number", key: "stationMinArmy", min: 0, max: 10_000_000, step: 1, unit: "troops", default: 0 },
    { type: "Checkbox", key: "stationAllowOutposts", default: false },
    { type: "Number", key: "stationMaxCommanders", min: 0, max: 20, step: 1, default: 0 },
    { type: "Number", key: "stationHours", min: 1, max: 12, step: 1, unit: "hours", default: 12 },
    { type: "Checkbox", key: "stationScopeMain", default: true },
    { type: "Checkbox", key: "stationScopeOutposts", default: true },
    { type: "Checkbox", key: "stationScopeCaptures", default: true },
    { type: "Checkbox", key: "stationDryRun", default: false },
]

if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: optionDefs, checks: require("../commanderOptions.js").commanderChecks, breaksPeace: true }

require("./incoming.js")
const err = require("../err.json")
const { castles, movements, AreaType, KingdomID, ClientCommands } = require("../protocols.js")
const { claimFirst, wouldClaim, releaseClaim, isClaimed, commanderRefused, commanderHome, mappedOut } = require("./commander.js")
const { lockCastle, unlockCastle } = require("../castleLock.js")
const { sendXT, waitForResult, xtHandler, events, playerInfo, botConfig } = require("../ggeBot.js")
const { statusReporter, notifyOwner } = require("../pluginStatus.js")
const { lognormalDelay } = require("../timing.js")
const { armyGap } = require("../armyGap.js")

const DEFAULTS = Object.fromEntries(optionDefs.filter(def => def.key && def.type != "Label").map(def => [def.key, def.default]))
const setting = key => botConfig.plugins.autoStation?.[key] ?? DEFAULTS[key]
const reportStatus = statusReporter(__filename)

/** Never move troops sooner than this after first seeing an attack. */
const MIN_REACTION_MS = 5_000
/**
 * A commander is kept for a castle's first army from this long before it leaves: a free one, or the first to come
 * home. Sooner, every commander stays with the attacks, so an attack hours away costs them nothing.
 */
const CLAIM_LEAD_MS = 5 * 60_000
/** Attacks stop leaving a castle this long before its troops do, so none is half built when they go. */
const LOCK_LEAD_MS = 30_000
/** Troops come home this long after the last attack on their castle lands. */
const RECALL_DELAY_MS = 60_000
/** A destination tried later than this before the attack lands could not get the troops out in time. */
const LAST_TRY_MS = 2_000
/** The game's Support screen has this many troop slots, so an army carries at most this many troop types. */
const SET_SIZE = 10
// lognormalDelay now and then adds a break of up to 6 times its maximum, which the gap must never include.
const humanGap = (min, max) => Math.min(lognormalDelay(min, max), max)
const SET_GAP_MIN_MS = 30_000
const SET_GAP_MAX_MS = 60_000
const RECALL_GAP_MIN_MS = 1_000
const RECALL_GAP_MAX_MS = 4_000
const MAX_SENDS = 3
const MAX_SENDS_LATER = 2
const REPLY_MS = 10_000
const MAIN_TYPES = [AreaType.mainCastle, AreaType.externalKingdom]
/** Why armies stayed home, as the log line that says so. An attack called off needs none, and a silent `cds` has its own. */
const LEFT_HOME = {
    tooLate: "stationSetsLeftHomeTooLate",
    noCommander: "stationSetsLeftHomeNoCommander",
    cap: "stationSetsLeftHomeCap",
    refused: "stationSetsLeftHomeRefused",
}
/** `mos` CD and the base of its cost formula, by gate choice. */
const GATES = [undefined, { CD: 0, base: 450 }, { CD: 1, base: 700 }]

/** The ruby cost of opening the gates before discounts, from the castle's open-gate count (`getOpenGateCosts`). */
function openGateCost(gate, openGateCount) {
    const n = Math.min(9, openGateCount + 1)
    return 10 * Math.round(gate.base * n ** (1.1 + n / 10) / 10)
}

const inScope = castle => MAIN_TYPES.includes(castle.areaInfo.type) ? setting("stationScopeMain")
    : castle.areaInfo.type == AreaType.outpost ? setting("stationScopeOutposts")
    : setting("stationScopeCaptures")
const watched = () => castles.filter(castle => castle.areaInfo && inScope(castle))
const nameOf = castle => String(castle.areaInfo.extraData[7] || `${castle.areaInfo.x}:${castle.areaInfo.y}`)
const distance = (from, to) => (from.x - to.x) ** 2 + (from.y - to.y) ** 2
const isAttackTroop = info =>
    Number(info.meleeAttack ?? 0) + Number(info.rangeAttack ?? 0) > Number(info.meleeDefence ?? 0) + Number(info.rangeDefence ?? 0)

/**
 * A castle under player attack, from the first sighting until it is over. Its phase moves one way:
 * threatened (troops leave at `evacuateAt`) → evacuating → stationed, gated, unprotected or empty → over,
 * where stationed troops are recalled RECALL_DELAY_MS after the last attack lands (recalling → over).
 * @typedef {Object} Threat
 * @property {Object} castle
 * @property {String} name the castle's name when the threat began; a march's map data can overwrite the castle's own
 * @property {"threatened"|"evacuating"|"stationed"|"recalling"|"gated"|"unprotected"|"empty"} phase
 * @property {Map<Number, import("./incoming.js").IncomingAttack>} attacks the attacks still on their way
 * @property {Number} evacuateAt
 * @property {Number} [recallAt]
 * @property {Boolean} locked
 * @property {Boolean} [hit] an attack landed while its armies were leaving, so the troops still home may have fought
 * @property {Number} [askedAt] since when it wants a commander for its next army
 * @property {import("../protocols.js").ClassTypes.Lord} [commander] the one held for its next army
 * @property {import("../protocols.js").ClassTypes.Lord} [leaving] the one whose `cds` is on its way
 * @property {Army[]} armies the armies that left
 * @property {Number} [tripMs] how long its armies march to the castle that took them
 * @property {() => void} [wake] ends a later army's wait for a commander
 * @property {NodeJS.Timeout} [timer]
 */
/**
 * @typedef {Object} Army
 * @property {import("../protocols.js").ClassTypes.Lord} [commander]
 * @property {Number|null} movementId
 */
/** @type {Map<String, Threat>} by kingdom and castle id */
const threats = new Map()
const keyOf = castle => `${castle.kingdomID}:${castle.id}`
function later(ms, run) {
    const timer = setTimeout(run, Math.max(0, ms))
    timer.unref?.()
    return timer
}

const PHASE_ORDER = ["evacuating", "threatened", "recalling", "stationed", "unprotected", "gated", "empty"]
function report() {
    const [threat] = [...threats.values()].sort((a, b) => PHASE_ORDER.indexOf(a.phase) - PHASE_ORDER.indexOf(b.phase) || a.evacuateAt - b.evacuateAt)
    const castle = threat?.name
    if (!threat) {
        const none = mappedOut(__filename)
        return none ? reportStatus("waiting", none.reasonKey, none.params) : reportStatus("running", "statusStationWatching", { count: watched().length })
    }
    if (threat.phase == "threatened")
        return reportStatus("running", "statusStationThreat", { castle, at: new Date(threat.evacuateAt).toISOString() })
    if (threat.phase == "evacuating")
        return reportStatus("running", "statusStationEvacuating", { castle })
    if (threat.phase == "stationed" || threat.phase == "recalling")
        return threat.recallAt
            ? reportStatus("running", "statusStationRecalling", { castle, at: new Date(threat.recallAt).toISOString() })
            : reportStatus("running", "statusStationed", { castle })
    if (threat.phase == "gated")
        return reportStatus("running", "statusStationGated", { castle })
    if (threat.phase == "empty")
        return reportStatus("running", "statusStationEmpty", { castle })
    reportStatus("waiting", "statusStationUnprotected", { castle })
}

/** A commander that went out with troops is home, unless one of our tracked marches shows it is still away. */
function freeIfHome(lordID) {
    if (!movements.some(m => m.owner?.ownerID == playerInfo.playerID && m.lord?.lordID == lordID))
        commanderHome(lordID)
}
/** The commander of troops whose return no tracked march will announce comes home when the station time is up at the latest. */
const freeWhenStationEnds = lordID => later(Number(setting("stationHours")) * 3600 * 1000, () => freeIfHome(lordID))

const setsOf = troops => Array.from({ length: Math.ceil(troops.length / SET_SIZE) }, (_, i) => troops.slice(i * SET_SIZE, (i + 1) * SET_SIZE))
const setsFor = castle => setsOf(troopsToMove(castle)).length

// The last army leaves stationLeadSeconds before the landing, so the first leaves one longest gap earlier for each further army.
const leadFor = castle => Number(setting("stationLeadSeconds")) * 1000 + Math.max(0, setsFor(castle) - 1) * SET_GAP_MAX_MS

const firstLanding = threat => Math.min(...[...threat.attacks.values()].map(attack => attack.arrivesAt))
const evacuateAtFor = (castle, arrivesAt) => Math.max(arrivesAt - leadFor(castle), Date.now() + MIN_REACTION_MS)

const cap = () => Number(setting("stationMaxCommanders")) || Infinity
/** Claims that wait for a commander to come home. None belongs to a castle: `give` decides who gets the one that comes. */
let waiting = []
/** The commanders Auto Station holds, waits for or has away with troops, which `stationMaxCommanders` caps. */
const taken = () => [...threats.values()].reduce((sum, t) => sum + Boolean(t.commander) + Boolean(t.leaving) + t.armies.length, waiting.length)
const firstNotOut = threat => threat.armies.length == 0
/** The castles that want a commander and have none: those whose first army has not left, then whoever asked first. */
const lacking = () => [...threats.values()].filter(t => t.askedAt != undefined && !t.commander)
    .sort((a, b) => firstNotOut(b) - firstNotOut(a) || a.askedAt - b.askedAt)
/** Whether the limit, and not a shortage of commanders, leaves a castle without one. A dry run holds none and waits for none. */
const capped = () => dryRun() ? taken() >= cap() : lacking().length > waiting.length

function give(commander) {
    const [threat] = lacking()
    if (!threat)
        return releaseClaim(commander.lordID)
    threat.commander = commander
    console.log("stationCommanderReserved", threat.name)
    threat.wake?.()
}

function request(held) {
    const waiter = {}
    waiter.cancel = claimFirst(setting("commanderWhiteList"), __filename, commander => {
        waiter.served = true
        waiting = waiting.filter(w => w != waiter)
        give(commander)
    }, { held })
    if (!waiter.served)
        waiting.push(waiter)
}

/**
 * Gets a commander for each castle that lacks one, within the limit: a free one, else with `held` one an attack holds
 * but has not sent, else the first to come home. A castle whose first army has not left is served before any later
 * army, and takes the commander a later army holds when there is no other.
 */
function ask({ held = false } = {}) {
    if (dryRun())
        return
    for (const threat of threats.values())
        // A march the player sent by hand ends the claim.
        if (threat.commander && !isClaimed(threat.commander.lordID)) {
            threat.commander = undefined
            threat.askedAt ??= Date.now()
        }
    // A claim that waits takes no commander an attack holds, so each is made again.
    for (const waiter of held ? waiting.splice(0) : [])
        waiter.cancel()
    while (waiting.length < lacking().length && taken() < cap())
        request(held)
    for (const first of lacking().filter(firstNotOut)) {
        const later = [...threats.values()].find(t => !firstNotOut(t) && t.commander)
        if (!later)
            break
        first.commander = later.commander
        later.commander = undefined
        later.askedAt ??= Date.now()
    }
    while (waiting.length > lacking().length)
        waiting.pop().cancel()
}

function askFor(threat, options) {
    threat.askedAt ??= Date.now()
    ask(options)
}

/**
 * Asks for the next army's commander once the army before it has left. A castle whose troops leave before this one's
 * commanders can be home asks for its first army's commander now, so the later army never takes it.
 */
function askForNext(threat) {
    const homeAt = Math.max(...[...threat.attacks.values()].map(attack => attack.arrivesAt)) + RECALL_DELAY_MS + (threat.tripMs ?? 0)
    for (const other of threats.values())
        if (other.phase == "threatened" && other.evacuateAt < homeAt && setsFor(other.castle) > 0)
            other.askedAt ??= Date.now()
    askFor(threat)
}

function giveBack(threat) {
    threat.askedAt = undefined
    for (const commander of [threat.commander, threat.leaving])
        if (commander)
            releaseClaim(commander.lordID)
    threat.commander = threat.leaving = undefined
    ask()
}

function lock(threat) {
    if (threat.locked)
        return
    threat.locked = true
    lockCastle(threat.castle.kingdomID, threat.castle.areaInfo.x, threat.castle.areaInfo.y)
}

function end(threat) {
    clearTimeout(threat.timer)
    threats.delete(keyOf(threat.castle))
    if (threat.locked)
        unlockCastle(threat.castle.kingdomID, threat.castle.areaInfo.x, threat.castle.areaInfo.y)
    giveBack(threat)
    report()
}

/** Schedules what comes next for a threat whose attacks changed. */
function plan(threat) {
    clearTimeout(threat.timer)
    threat.timer = undefined
    threat.wake?.()
    if (threat.phase == "threatened") {
        if (threat.attacks.size == 0)
            return end(threat)
        threat.evacuateAt = Math.min(threat.evacuateAt, evacuateAtFor(threat.castle, firstLanding(threat)))
        const untilClaim = threat.evacuateAt - CLAIM_LEAD_MS - Date.now()
        if (untilClaim <= 0 && setsFor(threat.castle) > 0)
            askFor(threat)
        const untilLock = threat.evacuateAt - LOCK_LEAD_MS - Date.now()
        if (untilLock <= 0)
            lock(threat)
        threat.timer = untilLock > 0
            ? later(untilClaim > 0 ? untilClaim : untilLock, () => plan(threat))
            : later(threat.evacuateAt - Date.now(), () => {
                threat.phase = "evacuating"
                report()
                evacuate(threat).catch(e => {
                    console.error(e)
                    end(threat)
                })
            })
    } else if (threat.phase == "stationed") {
        threat.recallAt = threat.attacks.size == 0 ? Date.now() + RECALL_DELAY_MS : undefined
        if (threat.recallAt)
            threat.timer = later(RECALL_DELAY_MS, () => recall(threat).catch(e => {
                console.error(e)
                end(threat)
            }))
    } else if (!["evacuating", "recalling"].includes(threat.phase) && threat.attacks.size == 0)
        end(threat)
    report()
}

/** The castle an attack is aimed at, when it is one of ours that Auto Station watches. */
function targetOf(attack) {
    if (attack.defender.ownerID != playerInfo.playerID)
        return
    const castle = castles.find(c => c.kingdomID == attack.kingdom && c.areaInfo?.x == attack.targetCastle.x && c.areaInfo?.y == attack.targetCastle.y)
    return castle && inScope(castle) ? castle : undefined
}

const tooSmall = attack => attack.army != undefined && attack.army < Number(setting("stationMinArmy"))

function onAttack(/** @type {import("./incoming.js").IncomingAttack} */ attack) {
    const castle = targetOf(attack)
    if (!castle)
        return
    let threat = threats.get(keyOf(castle))
    if (tooSmall(attack)) {
        if (threat?.attacks.delete(attack.movementId)) {
            console.log("stationAttackTooSmall", threat.name, " ", attack.army)
            plan(threat)
        }
        return
    }
    if (threat?.attacks.has(attack.movementId))
        return

    const evacuateAt = evacuateAtFor(castle, attack.arrivesAt)
    if (!threat) {
        threat = { castle, name: nameOf(castle), phase: "threatened", attacks: new Map(), evacuateAt, locked: false, armies: [] }
        threats.set(keyOf(castle), threat)
        notifyOwner("incoming_attack", { attacker: attack.attacker.name, castle: threat.name, arrival: new Date(attack.arrivesAt).toISOString() },
            `${keyOf(castle)}:${attack.movementId}`)
    }
    threat.attacks.set(attack.movementId, attack)
    threat.evacuateAt = Math.min(threat.evacuateAt, evacuateAt)
    console.log("stationThreat", threat.name, " ", attack.attacker.name, " ", new Date(attack.arrivesAt).toISOString())
    plan(threat)
}

events.on("incoming:new", onAttack)
events.on("incoming:updated", onAttack)
/** An attack is gone: called off, which `incoming:cancelled` says first, or landed. */
function onGone(/** @type {import("./incoming.js").IncomingAttack} */ attack, landed) {
    for (const threat of threats.values())
        if (threat.attacks.delete(attack.movementId)) {
            threat.hit ||= landed && threat.phase == "evacuating"
            plan(threat)
        }
}
events.on("incoming:cancelled", attack => onGone(attack, false))
events.on("incoming:cleared", attack => onGone(attack, true))
events.once("load", report)
// The commander map, or the account's commanders, may now leave Auto Station none to send, or give it one again.
events.on("configModified", report)
xtHandler.on("gli", report)

/** The troops that leave `castle`, as `cds` lists them: every soldier, or attack troops only, minus the reserve. */
function troopsToMove(castle) {
    const keep = new Map(setting("stationReserve")
        .filter(row => row.castle?.kingdom == castle.kingdomID && row.castle?.id == castle.id)
        .map(row => [row.troop, Number(row.stationKeep)]))
    const attackOnly = Number(setting("stationTroops")) == 1
    return (castle.unitInventory ?? [])
        .filter(unit => ["melee", "ranged"].includes(unit.unitInfo?.role) && (!attackOnly || isAttackTroop(unit.unitInfo)))
        .map(unit => [unit.unitInfo.wodID, unit.amount - (keep.get(unit.unitInfo.wodID) ?? 0)])
        .filter(([, amount]) => amount > 0)
}

/** Where the troops of `castle` may go, best first: `{ x, y, label }`. */
async function destinationsFor(castle) {
    if (Number(setting("stationDestination")) == 1)
        return setting("stationFixedDestinations")
            .filter(row => row.stationKingdom == castle.kingdomID)
            .map(row => ({ x: row.stationX, y: row.stationY, label: `${row.stationX}:${row.stationY}` }))

    if (!(playerInfo.alliance?.id >= 0)) {
        console.warn("stationNoAlliance")
        return []
    }
    const alliance = await ClientCommands.getAllianceByID(playerInfo.alliance.id).catch(() => ({}))
    const protectedFor = Number(setting("stationMinProtectionHours")) * 3600
    return (alliance.members ?? [])
        .filter(member => member.ownerID != playerInfo.playerID && member.remainingPeaceTime >= protectedFor)
        .flatMap(member => (member.castlePositionList ?? [])
            .filter(at => at.kingdomID == castle.kingdomID && (at.type != AreaType.outpost || setting("stationAllowOutposts")))
            .map(at => ({ x: at.X, y: at.Y, label: `${member.name} (${at.X}:${at.Y})` })))
        .sort((a, b) => distance(castle.areaInfo, a) - distance(castle.areaInfo, b))
}

const dryRun = () => Boolean(setting("stationDryRun"))

// Two army starts close together can get the connection closed, so one `cds` leaves at a time, after the shared gap.
let cdsQueue = Promise.resolve()
const inTurn = run => {
    const done = cdsQueue.then(run)
    cdsQueue = done.catch(() => {})
    return done
}
/** The `cds` commands whose answer is awaited, oldest first. A refusal names no army, and the game answers in the order it was asked. */
let unanswered = []

/**
 * Sends one `cds` when its turn comes, unless `over()` by then: `{ late }`. Else `{ movementId, tripMs }` once
 * stationed (a null id in a dry run), `{ refused }`, with `commanderBusy` when the game refused the commander and
 * `full` when the castle has no room, or `{ timedOut }` when the game didn't answer, so the troops may or may not
 * have left. `sentAt` is when the command left.
 */
async function station(castle, destination, commander, army, over) {
    const request = {
        SID: castle.id, TX: destination.x, TY: destination.y, LID: commander.lordID,
        WT: Number(setting("stationHours")), HBW: -1, BPC: 0, PTT: 0, SD: 0, A: army,
    }
    if (dryRun()) {
        console.log("dryRunCds", JSON.stringify(request))
        return { movementId: null, sentAt: Date.now() }
    }
    const mine = {}
    try {
        const sent = await inTurn(async () => {
            await armyGap()
            if (over())
                return
            unanswered.push(mine)
            const reply = waitForResult("cds", REPLY_MS, (obj, result) => result != 0 ? unanswered[0] == mine
                : obj.A?.M?.SA?.[3] == castle.id && obj.A?.M?.TA?.[1] == destination.x && obj.A?.M?.TA?.[2] == destination.y)
            await sendXT("cds", JSON.stringify(request))
            return { reply, sentAt: Date.now() }
        })
        if (!sent)
            return { late: true }
        const { sentAt } = sent
        const [obj, result] = await sent.reply.catch(() => [])
        if (result === undefined) {
            console.warn("stationTimedOut", destination.label)
            await sendXT("dcl", JSON.stringify({ CD: 1 }))
            return { timedOut: true, sentAt }
        }
        if (result != 0) {
            console.warn("stationRefused", destination.label, " ", err[result] ?? result)
            return { refused: true, commanderBusy: err[result] == "LORD_IS_USED", full: err[result] == "TOO_MUCH_UNITS", sentAt }
        }
        for (const [wodID, amount] of army) {
            const unit = castle.unitInventory.find(u => u.unitInfo?.wodID == wodID)
            if (unit)
                unit.amount -= amount
        }
        return { movementId: Number(obj.A?.M?.MID), tripMs: Number(obj.A?.M?.TT) * 1000 || 0, sentAt }
    } finally {
        unanswered = unanswered.filter(waiter => waiter != mine)
    }
}

/** Opens the gates of `castle` when the settings allow it. Returns the rubies it cost, or undefined when it didn't. */
async function openGates(castle) {
    const gate = GATES[Number(setting("stationGateFallback"))]
    if (!gate)
        return
    if (castle.kingdomID == KingdomID.berimond) {
        console.warn("stationGateBerimond")
        return
    }
    if (!(castle.openGateCount >= 0)) {
        console.warn("stationGateCountUnknown")
        return
    }
    const cost = openGateCost(gate, castle.openGateCount)
    if (cost > Number(setting("stationGateMaxRubies"))) {
        console.warn("stationGateOverCap", cost)
        return
    }
    if (!(playerInfo.rubies >= cost)) {
        console.warn("stationGateNoRubies", cost)
        return
    }
    const request = { CID: castle.id, KID: castle.kingdomID, CD: gate.CD }
    if (dryRun()) {
        console.log("dryRunMos", JSON.stringify(request), " ", cost)
        return cost
    }
    const reply = waitForResult("mos", REPLY_MS, (obj, result) => result != 0 || obj.CID == castle.id)
    await sendXT("mos", JSON.stringify(request))
    try {
        const [obj, result] = await reply
        if (result != 0 || !(Number(obj.RPT) > 0)) {
            console.warn("stationGateRefused", err[result] ?? result)
            return
        }
        if (obj.gcu)
            xtHandler.emit("gcu", obj.gcu)
        castle.openGateCount++
        console.log("stationGateOpened", cost)
        return cost
    } catch {
        console.warn("stationGateRefused", "TIMED_OUT")
    }
}

/**
 * The commander for an army that leaves now: the castle's own, else a free one, else one an attack holds but has not
 * sent. A dry run names the one it would take, within the limit, and takes none.
 */
function commanderNow(threat) {
    if (dryRun()) {
        const named = [...threats.values()].flatMap(t => t.armies.map(army => army.commander?.lordID))
        return capped() ? undefined : wouldClaim(setting("commanderWhiteList"), __filename, named)
    }
    askFor(threat, { held: true })
    return threat.commander
}

/** As `commanderNow`, but waits for a commander to come home until `over()`. */
async function commanderBy(threat, deadline, over) {
    for (;;) {
        const commander = commanderNow(threat)
        if (commander || dryRun() || over())
            return commander
        await new Promise(resolve => {
            const timer = later(deadline() - Date.now() + 1, resolve)
            threat.wake = () => {
                clearTimeout(timer)
                resolve()
            }
        })
        threat.wake = undefined
    }
}

async function paced(lastSentAt, deadline) {
    const gap = humanGap(SET_GAP_MIN_MS, SET_GAP_MAX_MS)
    const wait = dryRun() ? 0 : Math.max(0, lastSentAt + gap - Date.now())
    if (Date.now() + wait > deadline)
        return false
    if (wait > 0)
        await new Promise(resolve => later(wait, resolve))
    return true
}

/**
 * Sends the sets one army at a time. Returns the castle that took the first, and why the run stopped early:
 * "tooLate", "noCommander", "cap", "refused", "noAnswer" or "calledOff".
 */
async function sendSets(/** @type {Threat} */ threat, sets, destinations) {
    const { castle } = threat
    // An earlier attack seen while the armies go out brings the deadline forward.
    const deadline = () => firstLanding(threat) - LAST_TRY_MS
    const over = () => threat.hit ? "tooLate" : threat.attacks.size == 0 ? "calledOff" : Date.now() > deadline() ? "tooLate" : undefined
    let next = 0, destination, reason, lastSentAt = -Infinity
    nextSet: for (const [index, troops] of sets.entries()) {
        for (let sends = 0; sends < (destination ? MAX_SENDS_LATER : MAX_SENDS) && next < destinations.length; sends++) {
            // Looking for a castle to take the first army costs no gap between armies: every second counts.
            const searching = !destination && sends > 0
            reason = !searching && !(await paced(lastSentAt, deadline())) ? "tooLate" : over()
            if (reason)
                break nextSet
            const commander = destination ? await commanderBy(threat, deadline, over) : commanderNow(threat)
            if (!commander) {
                reason = threat.attacks.size == 0 ? over() : capped() ? "cap" : "noCommander"
                break nextSet
            }
            threat.commander = threat.askedAt = undefined
            threat.leaving = commander
            const sent = await station(castle, destinations[next], commander, troops, over)
            threat.leaving = undefined
            if (sent.late) {
                threat.commander = commander
                reason = over() ?? "tooLate"
                break nextSet
            }
            lastSentAt = sent.sentAt
            if (sent.refused && !sent.commanderBusy) {
                threat.commander = commander
                // A later army goes where the first went, unless that castle is full.
                if (!destination || sent.full)
                    next++
                continue
            }
            if (sent.commanderBusy) {
                commanderRefused(commander.lordID)
                continue
            }
            if (sent.timedOut) {
                reason = "noAnswer"
                freeWhenStationEnds(commander.lordID)
                break nextSet
            }
            threat.armies.push({ commander, movementId: sent.movementId })
            threat.tripMs ??= sent.tripMs
            destination ??= destinations[next]
            if (index < sets.length - 1)
                askForNext(threat)
            continue nextSet
        }
        reason = "refused"
        break
    }
    return { destination, reason }
}

/** Moves the troops of the threatened castle out: to an alliance castle, else behind open gates when allowed. */
async function evacuate(/** @type {Threat} */ threat) {
    const { castle, name } = threat
    threat.phase = "evacuating"
    report()
    lock(threat)
    console.log("stationEvacuating", name)

    const sets = setsOf(troopsToMove(castle))
    let outcome, destination, rubies, left = 0
    if (sets.length == 0)
        console.log("stationNothingToMove", name)
    else {
        const commander = commanderNow(threat)
        if (!commander && capped())
            console.warn(LEFT_HOME.cap, name, " ", sets.length)
        else if (!commander)
            console.warn("stationNoCommander", name)
        const destinations = commander ? await destinationsFor(castle) : []
        if (commander && destinations.length == 0)
            console.warn("stationNoDestination", name)
        const run = await sendSets(threat, sets, destinations)
        destination = run.destination
        // An attack called off leaves nothing to protect, and after a `cds` with no answer the troops may have left.
        const calledOff = threat.attacks.size == 0 && !threat.hit
        const needsGates = !destination && !calledOff && run.reason != "noAnswer"
        const gatesInTime = needsGates && threat.attacks.size > 0 && Date.now() < firstLanding(threat)
        if (needsGates && !gatesInTime)
            console.warn("stationGateTooLate", name)
        rubies = gatesInTime ? await openGates(castle) : undefined
        left = destination && !calledOff ? sets.length - threat.armies.length : 0
        if (left > 0 && LEFT_HOME[run.reason])
            console.warn(LEFT_HOME[run.reason], name, " ", left)
        outcome = destination ? left > 0 ? "partial" : "stationed"
            : rubies !== undefined ? "gates_opened"
            : calledOff ? undefined : "unprotected"
    }

    if (destination)
        console.log("stationSent", name, " ", destination.label)
    if (outcome && !dryRun())
        notifyOwner("station_result", { castle: name, outcome, destination: destination?.label ?? null, rubies: rubies ?? null, left: left || null },
            `${keyOf(castle)}:${threat.evacuateAt}`)
    threat.phase = { stationed: "stationed", partial: "stationed", gates_opened: "gated", unprotected: "unprotected" }[outcome] ?? "empty"
    giveBack(threat)
    // Unprotected or gated, nothing waits for the troops: attacks may leave the castle again.
    if (threat.phase != "stationed" && threat.locked) {
        threat.locked = false
        unlockCastle(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y)
    }
    plan(threat)
}

async function recallArmy(name, /** @type {Army} */ { commander, movementId }) {
    if (movementId === null)
        return console.log("dryRunMcm", name)
    if (!(movementId >= 0)) {
        console.warn("stationRecallUnknown", name)
        return freeWhenStationEnds(commander?.lordID)
    }
    const reply = waitForResult("mcm", REPLY_MS)
    await sendXT("mcm", JSON.stringify({ MID: movementId }))
    const [obj, result] = await reply.catch(() => [{}, "TIMED_OUT"])
    if (result != 0) {
        console.warn("stationRecallRefused", name, " ", err[result] ?? result)
        return freeWhenStationEnds(commander?.lordID)
    }
    console.log("stationRecalled", name)
    const march = obj.A?.M
    const homeIn = (Number(march?.TT) - Number(march?.PT)) * 1000 || 0
    const tracked = movements.some(m => m.id == movementId && m.lord?.lordID == commander?.lordID)
    later(homeIn + 1000, async () => {
        if (!tracked)
            commanderHome(commander?.lordID)
        await sendXT("dcl", JSON.stringify({ CD: 1 }))
    })
}

async function recall(/** @type {Threat} */ threat) {
    threat.phase = "recalling"
    report()
    for (const [index, army] of threat.armies.entries()) {
        if (index > 0)
            await new Promise(resolve => later(humanGap(RECALL_GAP_MIN_MS, RECALL_GAP_MAX_MS), resolve))
        await recallArmy(threat.name, army)
    }
    const seenMeanwhile = [...threat.attacks.values()]
    end(threat)
    seenMeanwhile.forEach(onAttack)
}
