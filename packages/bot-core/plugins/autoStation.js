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
    { type: "Checkbox", key: "stationRecallAfterReport", default: true },
    { type: "Number", key: "stationHours", min: 1, max: 12, step: 1, unit: "hours", default: 12 },
    { type: "Checkbox", key: "stationOnMaintenance", default: false },
    { type: "Number", key: "stationMaintenanceHours", min: 1, max: 12, step: 1, unit: "hours", default: 12, showWhen: { key: "stationOnMaintenance", in: [1] } },
    { type: "Checkbox", key: "stationMaintenanceRecall", default: false, showWhen: { key: "stationOnMaintenance", in: [1] } },
    { type: "Number", key: "stationMaintenanceLeadMinutes", min: 1, max: 60, step: 1, unit: "minutes", default: 30, showWhen: { key: "stationOnMaintenance", in: [1] } },
    { type: "Checkbox", key: "stationScopeMain", default: true },
    { type: "Checkbox", key: "stationScopeOutposts", default: true },
    { type: "Checkbox", key: "stationScopeCaptures", default: true },
    { type: "Checkbox", key: "stationDryRun", default: false },
]

if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: optionDefs, checks: require("../commanderOptions.js").commanderChecks, breaksPeace: true }

require("./incoming.js")
const err = require("../err.json")
const { castles, movements, movementEvents, castleQueue, setCastle, syncMovements, AreaType, KingdomID, ClientCommands } = require("../protocols.js")
const { battleReportHeader } = require("../battleReports.js")
const { pluginMemory } = require("../pluginMemory.js")
const { parseQueue } = require("./stock.js")
const { claimFirst, wouldClaim, releaseClaim, isClaimed, isSuspended, freeCommanderCount, heldCommanderCount, commanderRefused, commanderStationed,
    commanderHome, mappedOut, mayUseCommander } = require("./commander.js")
const { guardCastle, unlockCastle } = require("../castleLock.js")
const { parentPort } = require("node:worker_threads")
const ActionType = require("../actions.json")
const { sendXT, waitForResult, xtHandler, events, playerInfo, botConfig, status } = require("../ggeBot.js")
const { statusReporter, notifyOwner, reportAction } = require("../pluginStatus.js")
const { lognormalDelay } = require("../timing.js")
const { pause } = require("../pacing.js")
const { confirmationOf } = require("../rubySpend.js")
const { armyGap, ARMY_GAP_MAX_MS } = require("../armyGap.js")
const { GATE_LENGTHS, openGateCost, setGatesPaidFor } = require("../openGate.js")
const { HELP_HEAL, HELP_RECRUIT, inAlliance, mayStillBeHelped } = require("../allianceHelp.js")
const { STATION_TYPE } = require("../readBack.js")

const DEFAULTS = Object.fromEntries(optionDefs.filter(def => def.key && def.type != "Label").map(def => [def.key, def.default]))
const setting = key => botConfig.plugins.autoStation?.[key] ?? DEFAULTS[key]
const reportStatus = statusReporter(__filename)

/** The game frees a commander about this long after its march ends: 6 s in Lazy Lord's one capture. */
const GAME_FREES_AFTER_MS = 6_500
/** Never move troops sooner than this after first seeing an attack. */
const MIN_REACTION_MS = 5_000
/**
 * A commander is kept for a castle's first army from this long before it leaves: a free one, or the first to come
 * home. Sooner, every commander stays with the attacks, so an attack hours away costs them nothing.
 */
const CLAIM_LEAD_MS = 5 * 60_000
/** Attacks stop leaving a castle this long before its troops do, so none is half built when they go. */
const LOCK_LEAD_MS = 30_000
const RECALL_DELAY_MS = 60_000
/** Between two attacks the troops come home only when they can attack from there for this long before they leave again. */
const MIN_HOME_MS = 30 * 60_000
/** Attacks must be home this long before the troops leave, or after the last landing: the bot counts a march over 10 s late. */
const RETURN_MARGIN_MS = 15_000
const REPORT_READ_MIN_MS = 2_000
const REPORT_READ_MAX_MS = 6_000
/** A report comes a little before the landing time its march gave (1.3 s in the Khan trace), so it counts from this long before. */
const REPORT_EARLY_MS = 15_000
/** The game's `ssd` warns of a shutdown this long ahead, as the client's warning says and players see. */
const MAINTENANCE_WARNING_MS = 60 * 60_000
/** A maintenance the connection outlives by this long did not happen, and its threats stop waiting for it. */
const MAINTENANCE_OVERRUN_MS = 10 * 60_000
/** The key of the stand-in attack a maintenance puts in a threat's attacks: march ids are never negative. */
const MAINTENANCE = -1
/** A destination tried later than this before the attack lands could not get the troops out in time. */
const LAST_TRY_MS = 2_000
/** Gates opened later than this before the attack lands may open after the battle, and the rubies buy nothing. */
const GATE_LAST_MS = 5_000
/** The game's Support screen has this many troop slots, so an army carries at most this many troop types. */
const SET_SIZE = 10
// lognormalDelay now and then adds a break of up to 6 times its maximum, which the gap must never include.
const humanGap = (min, max) => Math.min(lognormalDelay(min, max), max)
const SET_GAP_MIN_MS = 30_000
const SET_GAP_MAX_MS = 60_000
const RECALL_GAP_MIN_MS = 1_000
const RECALL_GAP_MAX_MS = 4_000
/**
 * After a refusal the next try waits this long, so no two commands go out back to back. The shortest lead of 20
 * seconds holds the two pauses a first army can need.
 */
const RETRY_GAP_MIN_MS = 1_500
const RETRY_GAP_MAX_MS = 3_000
/** The castle list is read this long after joining the castle whose gates may be bought, as a person looks before paying. */
const JOIN_GAP_MIN_MS = 1_500
const JOIN_GAP_MAX_MS = 3_000
/** A timer can fire this late, which must not cost the last try. */
const TIMER_SLACK_MS = 200
/** A later army that leaves a commander to other castles' first armies checks this often whether it may have one now. */
const LOOK_AGAIN_MS = 5_000
const MAX_SENDS = 3
const MAX_SENDS_LATER = 2
const REPLY_MS = 10_000
/** A `cds` the game has not answered for this long gets no answer any more. */
const LATE_REPLY_MS = 5 * 60_000
const MAIN_TYPES = [AreaType.mainCastle, AreaType.externalKingdom]
/** Why armies stayed home, as the log line that says so. An attack called off needs none, and a silent `cds` has its own. */
const LEFT_HOME = {
    tooLate: "stationSetsLeftHomeTooLate",
    noCommander: "stationSetsLeftHomeNoCommander",
    cap: "stationSetsLeftHomeCap",
    refused: "stationSetsLeftHomeRefused",
}
/** The gate length of each `stationGateFallback` choice. */
const GATES = [undefined, GATE_LENGTHS.sixHours, GATE_LENGTHS.twelveHours]
/** Why the gates of a castle under attack stay shut, as the log line that says so. */
const GATES_SHUT = {
    home: "stationGateTroopsHome",
    mayBeHome: "stationGateTroopsMayBeHome",
    queueUnknown: "stationGateQueueUnknown",
    noneAway: "stationGateNoneAway",
}
/** What the owner is told when the gates of a castle whose troops are away stay shut over their price, by why. */
const GATES_UNPAID = { overCap: "gates_over_cap", noRubies: "gates_no_rubies" }
/** A market cart's movement, which carries goods and no soldiers. */
const MARKET_TYPE = 4
const SOLDIER_ROLES = ["melee", "ranged"]
/** Every refusal of a `cds` that err.json names, and no answer, is logged in plain words with the destination, so the connection logs none. It still goes on the Problems list. */
const CDS_HANDLED = [...Object.values(err), "TIMED_OUT"]
/** The area types of a player's castle, which troops may be stationed in when an alliance member holds it. */
const PLAYER_CASTLE_TYPES = [AreaType.mainCastle, AreaType.outpost, AreaType.externalKingdom, AreaType.capital, AreaType.metropolis]
/** Why troops can't be stationed at a fixed destination, as the log line and the status that say so. */
const FIXED_BAD = {
    noCastle: ["stationFixedNoCastle", "statusStationFixedNoCastle"],
    own: ["stationFixedOwn", "statusStationFixedOwn"],
    notAlliance: ["stationFixedNotAlliance", "statusStationFixedNotAlliance"],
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
 * A castle under player attack, from the first sighting until it is over.
 * @typedef {Object} Threat
 * @property {Object} castle
 * @property {String} name the castle's name when the threat began; a march's map data can overwrite the castle's own
 * @property {Number} areaType the castle's area type when the threat began, for the same reason
 * @property {"threatened"|"evacuating"|"stationed"|"recalling"|"gated"|"unprotected"|"empty"|"restored"} phase
 * @property {Map<Number, import("./incoming.js").IncomingAttack>} attacks the attacks still on their way
 * @property {Number} evacuateAt
 * @property {Number} [recallAt]
 * @property {Number} landedCount
 * @property {Map<Number, Number>} reportHeardAt
 * @property {Number} reportsFrom
 * @property {Number} [clearedAt]
 * @property {Number} [landedAt]
 * @property {Boolean} [leftTroopsHome]
 * @property {Boolean} [calledOff]
 * @property {Boolean} locked its troops are moving out or about to, so no attack leaves
 * @property {Boolean} [hit] an attack landed while its armies were leaving, so the troops still home may have fought
 * @property {Boolean} [troopsCameHome] troops got home while its armies were leaving, so they may have to leave too
 * @property {Boolean} [wants] whether it wants a commander for its next army
 * @property {import("../protocols.js").ClassTypes.Lord} [commander] the one held for its next army
 * @property {import("../protocols.js").ClassTypes.Lord} [leaving] the one whose `cds` the game has not answered yet
 * @property {Army[]} armies the armies that left and are not home again
 * @property {Army[]} held the armies of an earlier evacuation not home again, still listed while the castle evacuates again
 * @property {Number} [tripMs] how long its armies march to the castle that took them
 * @property {() => void} [wake] ends a later army's wait for a commander
 * @property {Boolean} [stayAway] stationed for a maintenance: no gates are bought, and the troops stay away for their
 *   whole stay unless the player asked for them home once the game is back
 * @property {NodeJS.Timeout} [timer]
 */
/**
 * @typedef {Object} Army
 * @property {import("../protocols.js").ClassTypes.Lord} [commander]
 * @property {Number|null} movementId
 * @property {Number} tripMs how long its march home takes
 * @property {Number} homeBy when it is home at the latest if nobody calls it home: after its stay and the way back
 * @property {"sent"|"done"|"failed"} [recall] its recall: sent with no answer yet, accepted, or given up for this run
 */
/** @type {Map<String, Threat>} by kingdom and castle id */
const threats = new Map()
const keyOf = castle => `${castle.kingdomID}:${castle.id}`
/** @returns {Threat} */
const newThreat = (castle, phase = "threatened") => ({ castle, name: nameOf(castle), areaType: castle.areaInfo.type, phase, attacks: new Map(),
    evacuateAt: Infinity, locked: false, armies: [], held: [], landedCount: 0, reportHeardAt: new Map(), reportsFrom: Infinity })
function later(ms, run) {
    const timer = setTimeout(run, Math.max(0, ms))
    timer.unref?.()
    return timer
}

const PHASE_ORDER = ["evacuating", "threatened", "recalling", "stationed", "restored", "unprotected", "gated", "empty"]
let sentPlans
/** Each threatened castle's plan for the live map, in the worker's status report as `autoStation` (AutoStationStatus in @gge/contracts). */
function reportPlans() {
    const time = at => Number.isFinite(at) ? Math.round(at) : null
    const plans = { dryRun: dryRun(), threats: [...threats.values()].slice(0, 50).map(threat => ({
        kingdom: threat.castle.kingdomID, castleId: threat.castle.id, name: threat.name.slice(0, 64), x: threat.castle.areaInfo.x, y: threat.castle.areaInfo.y,
        phase: threat.phase, attacks: threat.attacks.size, landsAt: threat.attacks.size > 0 ? time(firstLanding(threat)) : null,
        leavesAt: time(threat.evacuateAt), recallAt: time(threat.recallAt), troopsLeftHome: Boolean(threat.leftTroopsHome),
    })) }
    const json = JSON.stringify(plans)
    if (json == sentPlans)
        return
    sentPlans = json
    status.autoStation = plans
    parentPort.postMessage([ActionType.StatusUser, status])
}
function report() {
    reportPlans()
    const [threat] = [...threats.values()].sort((a, b) => PHASE_ORDER.indexOf(a.phase) - PHASE_ORDER.indexOf(b.phase) || a.evacuateAt - b.evacuateAt)
    const castle = threat?.name
    if (!threat) {
        const none = mappedOut(__filename)
        const [bad] = fixedBad.values()
        return none ? reportStatus("waiting", none.reasonKey, none.params)
            : bad ? reportStatus("running", FIXED_BAD[bad.why][1], { at: bad.at, kingdom: bad.kingdom })
            : reportStatus("running", "statusStationWatching", { count: watched().length })
    }
    if (threat.phase == "threatened")
        return reportStatus("running", "statusStationThreat", { castle, at: new Date(threat.evacuateAt).toISOString() })
    if (threat.phase == "evacuating")
        return reportStatus("running", "statusStationEvacuating", { castle })
    if (["stationed", "restored", "recalling"].includes(threat.phase))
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
/** The commanders that are, or may be, away with troops no threat tracks any more, until a march home or the end of the station time. */
const untracked = new Set()
/** How many hours a threat's armies are stationed for: the maintenance setting while it stays away, else `stationHours`. */
const stayHours = threat => Number(setting(threat?.stayAway ? "stationMaintenanceHours" : "stationHours"))
const stayMs = threat => stayHours(threat) * 3600 * 1000
/** When an army that leaves now is home at the latest: after its whole stay and the way there and back. */
const homeByAfter = (tripMs, threat) => Date.now() + stayMs(threat) + 2 * tripMs
/**
 * The commander of troops whose return no tracked march will announce comes home when a station time from now is up,
 * and no sooner than `homeBy`, when its army is home at the latest.
 */
function freeWhenStationEnds(lordID, homeBy = -Infinity) {
    untracked.add(lordID)
    later(Math.max(stayMs(), homeBy - Date.now()), () => {
        untracked.delete(lordID)
        freeIfHome(lordID)
    })
}
movementEvents.on("return", movement => movement.targetOwner.ownerID == playerInfo.playerID && untracked.delete(movement.lord.lordID))

const setsOf = troops => Array.from({ length: Math.ceil(troops.length / SET_SIZE) }, (_, i) => troops.slice(i * SET_SIZE, (i + 1) * SET_SIZE))
const setsFor = castle => setsOf(troopsToMove(castle)).length

// The last army leaves stationLeadSeconds before the landing, so the first leaves one longest gap earlier for each further army.
const leadFor = castle => Number(setting("stationLeadSeconds")) * 1000 + Math.max(0, setsFor(castle) - 1) * SET_GAP_MAX_MS

const lastLanding = threat => Math.max(...[...threat.attacks.values()].map(attack => attack.arrivesAt))
const firstLanding = threat => Math.min(...[...threat.attacks.values()].map(attack => attack.arrivesAt))

/**
 * Sets when the troops of each threatened castle leave: by the castle's own lead, and one longest gap between army
 * starts before the next castle's, so no first army waits its turn past its time. Of castles due together the one
 * attacked first leaves first. A time only ever moves earlier. Returns the castles whose time moved.
 */
function schedule() {
    const due = threat => Math.min(...[...threat.attacks.values()].map(attack => attack.leaveAt ?? attack.arrivesAt - leadFor(threat.castle)))
    const latestFirst = [...threats.values()].filter(t => t.phase == "threatened" && t.attacks.size > 0).reverse().sort((a, b) => due(b) - due(a))
    const moved = []
    let next = Infinity
    for (const threat of latestFirst) {
        const sends = setsFor(threat.castle) > 0
        const at = Math.max(Math.min(due(threat), sends ? next - ARMY_GAP_MAX_MS : Infinity), Date.now() + MIN_REACTION_MS)
        if (at < threat.evacuateAt) {
            threat.evacuateAt = at
            moved.push(threat)
        }
        if (sends)
            next = threat.evacuateAt
    }
    return moved
}

const cap = () => Number(setting("stationMaxCommanders")) || Infinity
/**
 * The armies called home whose march home is not over. Their castle's threat can end first, and their commanders
 * count against the limit until the march does.
 * @type {Set<Army>}
 */
const comingHome = new Set()
/** Claims that wait for a commander to come home. None belongs to a castle: `give` decides who gets the one that comes. */
let waiting = []
/**
 * The commanders Auto Station holds, waits for or has away with troops, which `stationMaxCommanders` caps. One whose
 * `cds` got no sure answer counts as away.
 */
function taken() {
    const withThreats = [...threats.values()].flatMap(t => [t.commander, t.leaving, ...[...t.held, ...t.armies].map(army => army.commander)])
    const away = [...withThreats, ...[...comingHome].map(army => army.commander)]
    return waiting.length + new Set([...untracked, ...away.filter(Boolean).map(commander => commander.lordID)]).size
}
const firstNotOut = threat => threat.armies.length == 0
/** Who goes first, for a commander and for a turn to start an army: a castle's first army, then whoever leaves first. */
const byUrgency = (a, b) => firstNotOut(b) - firstNotOut(a) || a.evacuateAt - b.evacuateAt
/** When the commanders away with a castle's troops can be home at the earliest. */
const homeAt = threat => lastLanding(threat) + RECALL_DELAY_MS + (threat.tripMs ?? 0)

/**
 * Whether a castle may have a commander for its next army. Its first army always may. A later army leaves one free,
 * and one within the limit, for each castle that has not asked yet and whose troops leave before this castle's
 * commanders can be home, so no later army costs another castle its first.
 */
function mayAsk(threat) {
    if (firstNotOut(threat))
        return true
    const firsts = [...threats.values()]
        .filter(t => t.phase == "threatened" && !t.wants && t.evacuateAt < homeAt(threat) && setsFor(t.castle) > 0).length
    return firsts == 0 || (freeCommanderCount(setting("commanderWhiteList"), __filename) > firsts && taken() + firsts < cap())
}
/**
 * Whether a castle whose army leaves now may take a commander an attack holds. Its first army always may. A later army
 * leaves one with the attacks for each castle whose first army has none yet and leaves before this castle's commanders
 * can be home, as that army takes it when it leaves.
 */
function mayTakeHeld(threat) {
    if (firstNotOut(threat))
        return true
    const firsts = [...threats.values()]
        .filter(t => t.phase == "threatened" && !t.commander && t.evacuateAt < homeAt(threat) && setsFor(t.castle) > 0).length
    return heldCommanderCount(setting("commanderWhiteList"), __filename) > firsts
}
/**
 * How many commanders Fixed mode's Auto fallback for `threat` leaves to the other castles Auto Station watches: as
 * many as the biggest of them has armies, and at least one, plus one for each other castle under attack that has none
 * yet, as the biggest covers only one of them.
 */
function reserveForOthers(threat) {
    const biggest = Math.max(1, ...watched().filter(castle => keyOf(castle) != keyOf(threat.castle)).map(setsFor))
    const lacking = [...threats.values()].filter(t => t != threat && !t.commander && (t.wants || t.phase == "threatened" && setsFor(t.castle) > 0))
    return biggest + lacking.length
}
/**
 * Whether an army of Fixed mode's Auto fallback may have a commander: a castle's one Auto try once its rows all
 * refused, an army that follows it there, or an army of a kingdom with no usable row. After its own, the castle's or
 * one it would claim, `reserveForOthers` stay free. One an attack holds unsent does not count: the attack may send it
 * before another castle's troops leave. A claim takes a free commander before a held one, so the army's own comes out
 * of the free ones too. All of them count against the limit.
 */
function maySpareForFallback(threat) {
    const needed = (threat.commander ? 0 : 1) + reserveForOthers(threat)
    return taken() + needed <= cap() && freeCommanderCount(setting("commanderWhiteList"), __filename) >= needed
}
/** The castles that want a commander and have none, the most urgent first. */
const lacking = () => [...threats.values()].filter(t => t.wants && !t.commander && mayAsk(t)).sort(byUrgency)
/** Whether the limit, and not a shortage of commanders, leaves a castle without one. A dry run holds none and waits for none. */
const capped = () => dryRun() ? taken() >= cap() : lacking().length > waiting.length

function give(commander, threat = lacking()[0]) {
    if (!threat)
        return releaseClaim(commander.lordID)
    threat.commander = commander
    console.log("stationCommanderReserved", threat.name)
    threat.wake?.()
}

/**
 * Claims a commander: a free one, else for a castle that is `leaving` one an attack holds but has not sent, else the
 * first to come home. One claimed at once is the leaving castle's. One that comes home goes to the most urgent castle.
 */
function request(leaving) {
    const waiter = {}
    // Named before the claim: a later army may ask only while a commander is free, and the one claimed no longer is.
    const [mostUrgent] = lacking()
    let served = false
    waiter.cancel = claimFirst(setting("commanderWhiteList"), __filename, commander => {
        const cameHome = waiting.includes(waiter)
        waiting = waiting.filter(w => w != waiter)
        served = true
        give(commander, cameHome ? undefined : leaving ?? mostUrgent)
    }, { held: Boolean(leaving) })
    if (!served)
        waiting.push(waiter)
}

/**
 * Gets a commander for each castle that lacks one, within the limit: a free one, else the first to come home. Only a
 * castle whose army is `leaving` now takes one an attack holds but has not sent. Sooner, that commander stays with the
 * attack. A castle left without one takes the commander held for the least urgent army behind it, but one taken from
 * an attack only when its own army is the one leaving.
 */
function ask(leaving) {
    if (dryRun())
        return
    for (const threat of threats.values())
        // A march the player sent by hand ends the claim.
        if (threat.commander && !isClaimed(threat.commander.lordID))
            threat.commander = undefined
    if (leaving && !leaving.commander && mayAsk(leaving) && mayTakeHeld(leaving)) {
        // A claim that waits takes no commander an attack holds, so the leaving castle's is made again.
        const waiter = waiting.pop()
        waiter?.cancel()
        if (waiter || taken() < cap())
            request(leaving)
    }
    while (waiting.length < lacking().length && taken() < cap())
        request()
    for (const threat of lacking()) {
        const from = [...threats.values()]
            .filter(t => t.commander && byUrgency(threat, t) < 0 && (threat == leaving || !isSuspended(t.commander.lordID)))
            .sort(byUrgency).at(-1)
        if (!from)
            continue
        threat.commander = from.commander
        from.commander = undefined
        threat.wake?.()
    }
    while (waiting.length > lacking().length)
        waiting.pop().cancel()
}

function askFor(threat, leaving) {
    threat.wants = true
    ask(leaving ? threat : undefined)
}

function giveBack(threat) {
    threat.wants = false
    for (const commander of [threat.commander, threat.leaving])
        if (commander)
            releaseClaim(commander.lordID)
    threat.commander = threat.leaving = undefined
    ask()
}

const OUT = ["stationed", "restored", "recalling"]
/** What attacks may do from the castle of a threat, by where its troops are. */
function guardFor(threat) {
    const until = () => threat.attacks.size == 0 ? -Infinity : lastLanding(threat) + RETURN_MARGIN_MS
    if (threat.locked)
        return { kind: "moving" }
    if (OUT.includes(threat.phase))
        return { kind: "away", until, stays: () => staysHome(threat.castle) }
    if (threat.phase == "threatened")
        return { kind: "home", from: () => threat.evacuateAt - RETURN_MARGIN_MS, until }
}
function guard(threat) {
    const { castle } = threat
    if (threats.get(keyOf(castle)) == threat)
        guardCastle(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y, guardFor(threat))
}
function lock(threat) {
    threat.locked = true
    guard(threat)
}

function end(threat) {
    clearTimeout(threat.timer)
    threats.delete(keyOf(threat.castle))
    setGatesPaidFor(threat.castle, false)
    unlockCastle(threat.castle.kingdomID, threat.castle.areaInfo.x, threat.castle.areaInfo.y)
    giveBack(threat)
    rememberAway()
    report()
}

/** The armies not called home yet. */
const stillAway = threat => [...threat.held, ...threat.armies].filter(army => !army.recall)
/** Whether armies of an earlier evacuation are still away, so the castle stays stationed whatever comes of this one. */
const holding = threat => threat.held.some(army => !army.recall)
/**
 * Whether the troops away may come home now: every attack is over, or the next is far enough off for the march home,
 * `homeMs` there and leaving again.
 */
function mayComeHome(threat, homeMs = MIN_HOME_MS) {
    if (threat.attacks.size == 0)
        return true
    if (threat.stayAway)
        return false
    // One whose recall the game refused is still out, and may be asked again.
    const armies = [...threat.held, ...threat.armies].filter(army => !army.recall || army.recall == "sent")
    const trip = Math.max(0, ...armies.map(army => army.tripMs))
    const lead = Number(setting("stationLeadSeconds")) * 1000 + Math.max(0, armies.length - 1) * SET_GAP_MAX_MS + LOCK_LEAD_MS
    return armies.length > 0 && Date.now() + trip + GAME_FREES_AFTER_MS + homeMs <= firstLanding(threat) - lead
}
const reported = threat => threat.landedCount > 0 && threat.reportHeardAt.size >= threat.landedCount &&
    Math.max(...threat.reportHeardAt.values()) >= threat.landedAt - REPORT_EARLY_MS

/** Whether the battle report may call the troops home before RECALL_DELAY_MS, read each time so a change applies at once. */
const recallAfterReport = () => Boolean(setting("stationRecallAfterReport"))

function recallTime(threat) {
    if (!recallAfterReport() || !reported(threat) || threat.calledOff)
        return Math.max(Date.now(), (threat.clearedAt ?? Date.now()) + RECALL_DELAY_MS)
    return Math.min(threat.recallAt ?? Infinity, Date.now() + humanGap(REPORT_READ_MIN_MS, REPORT_READ_MAX_MS))
}

const memory = pluginMemory(__filename)
let keptAway = JSON.stringify(memory.get("away") ?? [])
let restoreDone = false
/**
 * Stations kept for the next restart that no threat tracks: those the restart could not look up, and those whose
 * recall was refused twice or got no answer. This run never calls them home, as a recall with no answer may have gone through.
 * @type {{ kingdom: Number, castle: Number, armies: Number[] }[]}
 */
let strays = []
function giveUpRecall(/** @type {Threat} */ threat, /** @type {Army} */ army) {
    army.recall = "failed"
    strays.push({ kingdom: threat.castle.kingdomID, castle: threat.castle.id, armies: [army.movementId] })
}
/** Writes the march ids of every station that may still stand, by castle, so a restart can call them home. */
function rememberAway() {
    if (!restoreDone)
        return
    const byCastle = new Map()
    const add = (kingdom, castle, armies, stayAway) => {
        const entry = byCastle.get(`${kingdom}:${castle}`) ?? { kingdom, castle, armies: [] }
        entry.armies = [...new Set([...entry.armies, ...armies.filter(id => id >= 0)])]
        if (stayAway)
            entry.stayAway = true
        byCastle.set(`${kingdom}:${castle}`, entry)
    }
    for (const threat of threats.values())
        add(threat.castle.kingdomID, threat.castle.id, [...threat.held, ...threat.armies].filter(army => army.recall != "done").map(army => army.movementId), threat.stayAway)
    strays.forEach(entry => add(entry.kingdom, entry.castle, entry.armies, entry.stayAway))
    const away = [...byCastle.values()].filter(entry => entry.armies.length > 0)
    const json = JSON.stringify(away)
    if (json != keptAway && memory.set("away", away.length > 0 ? away : null))
        keptAway = json
}

/** Schedules what comes next for a threat whose attacks changed. */
function plan(threat) {
    clearTimeout(threat.timer)
    threat.timer = undefined
    threat.wake?.()
    if (threat.phase == "restored" && !mayComeHome(threat)) {
        threat.phase = "threatened"
        threat.recallAt = undefined
    }
    if (threat.phase == "threatened" && threat.attacks.size == 0 && holding(threat))
        threat.phase = "stationed"
    if (threat.phase == "threatened") {
        if (threat.attacks.size == 0)
            return end(threat)
        for (const moved of schedule())
            if (moved != threat)
                plan(moved)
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
    } else if (["stationed", "restored"].includes(threat.phase) && threat.stayAway && !setting("stationMaintenanceRecall")) {
        threat.recallAt = undefined
        // The game sends the troops home when their stay is over, so the threat ends once they are all back.
        const homeAt = Math.max(...stillAway(threat).map(army => army.homeBy))
        if (threat.attacks.size == 0)
            threat.timer = Number.isFinite(homeAt) ? later(homeAt - Date.now(), () => end(threat)) : (end(threat), undefined)
    } else if (["stationed", "restored"].includes(threat.phase)) {
        threat.recallAt = mayComeHome(threat) ? recallTime(threat) : undefined
        if (threat.recallAt)
            threat.timer = later(threat.recallAt - Date.now(), () => {
                if (recallAfterReport() && threat.landedCount > 0 && !reported(threat))
                    console.log("stationRecallNoReport", threat.name)
                recall(threat).catch(e => {
                    console.error(e)
                    end(threat)
                })
            })
    } else if (!["evacuating", "recalling"].includes(threat.phase) && threat.attacks.size == 0)
        end(threat)
    guard(threat)
    rememberAway()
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
            threat.clearedAt = Date.now()
            threat.calledOff = true
            plan(threat)
        }
        return
    }
    if (threat?.attacks.has(attack.movementId))
        return

    if (!threat) {
        threat = newThreat(castle)
        threats.set(keyOf(castle), threat)
        notifyOwner("incoming_attack", { attacker: attack.attacker.name, castle: threat.name, arrival: new Date(attack.arrivesAt).toISOString() },
            `${keyOf(castle)}:${attack.movementId}`)
        noteNames()
        if (recallAfterReport() && sharesName(threat))
            console.warn("stationNameShared", threat.name)
    }
    threat.attacks.set(attack.movementId, attack)
    threat.reportsFrom = Math.min(threat.reportsFrom, attack.arrivesAt - REPORT_EARLY_MS)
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
            threat.landedCount += landed ? 1 : 0
            threat.clearedAt = Date.now()
            if (landed)
                threat.landedAt = threat.clearedAt
            threat.calledOff = !landed
            plan(threat)
        }
}
events.on("incoming:cancelled", attack => onGone(attack, false))
events.on("incoming:cleared", attack => onGone(attack, true))

/**
 * The game's `ssd` warns that the server shuts down for maintenance in an hour. With the option on, every watched
 * castle's troops leave `stationMaintenanceLeadMinutes` before the shutdown, as if an attack landed then, and stay
 * away for `stationMaintenanceHours`: troops on the march are safe through a shutdown, and players hunt armies the
 * moment the game is back.
 */
function onMaintenance() {
    if (!setting("stationOnMaintenance") || [...threats.values()].some(threat => threat.attacks.has(MAINTENANCE)))
        return
    const shutdownAt = Date.now() + MAINTENANCE_WARNING_MS
    const lead = Number(setting("stationMaintenanceLeadMinutes"))
    console.log("stationMaintenance", String(lead))
    for (const castle of watched()) {
        const threat = threats.get(keyOf(castle)) ?? newThreat(castle)
        threats.set(keyOf(castle), threat)
        threat.stayAway = true
        threat.attacks.set(MAINTENANCE, { movementId: MAINTENANCE, arrivesAt: shutdownAt, leaveAt: shutdownAt - lead * 60_000 })
        plan(threat)
    }
    later(MAINTENANCE_WARNING_MS + MAINTENANCE_OVERRUN_MS, () => {
        for (const threat of threats.values())
            if (threat.attacks.delete(MAINTENANCE)) {
                threat.clearedAt = Date.now()
                plan(threat)
            }
    })
}
xtHandler.on("ssd", (_, result) => result == 0 && onMaintenance())

/**
 * Each of our castles' kingdom, area type and name as the castle list gave them, by castle key; a march's map data can
 * overwrite the castle's own. A march that lists no name has overwritten the type too, so only a named entry counts.
 */
const castleNames = new Map()
function noteNames() {
    for (const castle of castles)
        if (castle.areaInfo?.extraData?.[7])
            castleNames.set(keyOf(castle), { kingdom: castle.kingdomID, areaType: castle.areaInfo.type, name: String(castle.areaInfo.extraData[7]) })
}
xtHandler.on("gcl", noteNames)
xtHandler.on("fjf", noteNames)
/** A report names a castle by kingdom, area type and name only, so it can't tell apart two such castles of ours. */
const sharesName = threat => [...castleNames].some(([key, other]) => key != keyOf(threat.castle) &&
    other.kingdom == threat.castle.kingdomID && other.areaType == threat.areaType && other.name == threat.name)

xtHandler.on("sne", obj => {
    noteNames()
    for (const message of Array.isArray(obj?.MSG) ? obj.MSG : []) {
        const header = battleReportHeader(message)
        if (header?.ownerID != playerInfo.playerID)
            continue
        const heardAt = Date.now() - header.ageSeconds * 1000
        for (const threat of threats.values()) {
            if (header.kingdomID != threat.castle.kingdomID || header.areaType != threat.areaType || header.areaName != threat.name || sharesName(threat) ||
                heardAt < threat.reportsFrom || threat.reportHeardAt.has(header.messageID))
                continue
            threat.reportHeardAt.set(header.messageID, heardAt)
            // Kept while the switch is off too, so switching it on while the troops are away uses the reports that came.
            if (!recallAfterReport())
                continue
            console.log("stationBattleReport", threat.name)
            if (["stationed", "restored"].includes(threat.phase))
                plan(threat)
        }
    }
})
events.once("load", () => {
    report()
    checkFixed().catch(console.error)
})
// The commander map, or the account's commanders, may now leave Auto Station none to send, or give it one again. The
// report switch may have changed too, so stationed troops get their recall time again.
events.on("configModified", () => {
    for (const threat of threats.values())
        if (["stationed", "restored"].includes(threat.phase) && threat.recallAt)
            plan(threat)
    report()
    checkFixed().catch(console.error)
})
xtHandler.on("gli", report)
// The rows were checked against the alliance known then, maybe none yet.
xtHandler.on("gal", () => checkFixed().catch(console.error))

const atHome = (castle, wodID) => castle.unitInventory?.find(unit => unit.unitInfo?.wodID == wodID)?.amount ?? 0
/** How many soldiers `units` hold, or undefined when one of them is a unit the items file doesn't know. */
const soldiersIn = units => units.some(unit => !unit.unitInfo && unit.amount > 0) ? undefined
    : units.reduce((total, unit) => SOLDIER_ROLES.includes(unit.unitInfo?.role) ? total + unit.amount : total, 0)

/** The troops that leave `castle`, as `cds` lists them: every soldier, or attack troops only, minus the reserve. */
function troopsToMove(castle) {
    const keep = new Map(setting("stationReserve")
        .filter(row => row.castle?.kingdom == castle.kingdomID && row.castle?.id == castle.id)
        .map(row => [row.troop, Number(row.stationKeep)]))
    const attackOnly = Number(setting("stationTroops")) == 1
    return (castle.unitInventory ?? [])
        .filter(unit => SOLDIER_ROLES.includes(unit.unitInfo?.role) && (!attackOnly || isAttackTroop(unit.unitInfo)))
        .map(unit => [unit.unitInfo.wodID, unit.amount - (keep.get(unit.unitInfo.wodID) ?? 0)])
        .filter(([, amount]) => amount > 0)
}

/** How many of each soldier in `castle` attacks must leave there: those Auto Station would not move. Undefined when it has none to spare. */
function staysHome(castle) {
    const spare = new Map(troopsToMove(castle))
    if (spare.size > 0)
        return new Map(castle.unitInventory.filter(unit => SOLDIER_ROLES.includes(unit.unitInfo?.role))
            .map(unit => [unit.unitInfo.wodID, unit.amount - (spare.get(unit.unitInfo.wodID) ?? 0)]))
}

const spotOf = place => `${place.x}:${place.y}`
const fixedKey = row => `${row.stationKingdom}:${row.stationX}:${row.stationY}`
const fixedPlace = row => ({ x: row.stationX, y: row.stationY, label: `${row.stationX}:${row.stationY}` })
/** What the last check found wrong at fixed destinations, by `fixedKey`: where, in which kingdom, and why as a key of FIXED_BAD. */
let fixedBad = new Map()
/** The rows, destination choice and alliance the last check was for. */
let checkedFor

/**
 * Why troops can't be stationed at a fixed destination, from one map read of the square around it, as the game may not
 * answer for a single empty tile: a key of FIXED_BAD. Undefined when they may go there, or the map or the alliance
 * isn't known yet.
 */
async function whyNotAt({ stationKingdom: kingdom, stationX: x, stationY: y }) {
    const reply = await ClientCommands.getAreaInfo(kingdom, Math.max(0, x - 3), Math.max(0, y - 3), x + 3, y + 3, false, true).catch(() => undefined)
    if (reply?.result !== 0)
        return
    const area = reply.areaInfo?.find(at => at.x == x && at.y == y)
    if (!area || !PLAYER_CASTLE_TYPES.includes(area.type))
        return "noCastle"
    const ownerID = Number(area.extraData[1])
    // The client offers no support to your own outpost while you hold another castle in its kingdom, as any source castle is.
    if (ownerID == playerInfo.playerID)
        return "own"
    const owner = reply.ownerInfo?.find(info => info.ownerID == ownerID)
    if (!owner || Number.isNaN(owner.allianceID) || !Number.isInteger(playerInfo.alliance?.id))
        return
    return owner.allianceID >= 0 && owner.allianceID == playerInfo.alliance?.id ? undefined : "notAlliance"
}

/**
 * Reads each fixed destination of a kingdom with a castle of ours once, when the rows, the destination choice or the
 * alliance changed since the last check, and says once for each where troops can't go and why. A newer change stops
 * an older check after its current read.
 */
async function checkFixed() {
    const fixed = Number(setting("stationDestination")) == 1
    const rows = fixed ? setting("stationFixedDestinations").filter(row => castles.some(castle => castle.kingdomID == row.stationKingdom)) : []
    const unique = [...new Map(rows.map(row => [fixedKey(row), row])).values()]
    const signature = JSON.stringify([unique.map(fixedKey), playerInfo.alliance?.id])
    if (signature == checkedFor)
        return
    checkedFor = signature
    const bad = new Map()
    for (const row of unique) {
        const why = await whyNotAt(row)
        if (checkedFor != signature)
            return
        if (why)
            bad.set(fixedKey(row), { at: fixedPlace(row).label, kingdom: row.stationKingdom, why })
    }
    fixedBad = bad
    for (const { at, why } of bad.values())
        console.warn(FIXED_BAD[why][0], at)
    report()
}

/** The fixed destinations in the kingdom of `castle` that passed their check or could not be checked, in order. */
const fixedFor = castle => setting("stationFixedDestinations")
    .filter(row => row.stationKingdom == castle.kingdomID && !fixedBad.has(fixedKey(row)))
    .map(fixedPlace)

/** The alliance castles the troops of `castle` may go to, nearest first: `{ x, y, label }`. `quiet` logs no missing alliance. */
async function autoFor(castle, quiet) {
    if (!(playerInfo.alliance?.id >= 0)) {
        if (!quiet)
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

/**
 * The armies waiting to start. Two army starts close together can get the connection closed, so one `cds` leaves at a
 * time, after the shared gap, and the most urgent army goes next whenever it joined.
 */
const turns = []
let starting = false
async function startInTurn() {
    starting = true
    while (turns.length) {
        const noStart = await armyGap()
        const turn = turns.sort((a, b) => byUrgency(a.threat, b.threat)).shift()
        await turn.send(noStart).then(turn.resolve, turn.reject)
    }
    starting = false
}
/** Runs `send` when the turn of this castle's army comes. `send` gets what tells the gap that no army started. */
const inTurn = (threat, send) => new Promise((resolve, reject) => {
    turns.push({ threat, send, resolve, reject })
    if (!starting)
        startInTurn()
})

/**
 * The `cds` commands the game has not answered, oldest first. A refusal names no army and the game answers in the
 * order it was asked, so a refusal is the oldest one's, and an army's own answer says no older one gets an answer.
 * A `cds` whose wait ran out stays in line for LATE_REPLY_MS, so a late refusal of it never goes to the next castle.
 * This listener is added before any wait for an answer, so it has named the `cds` a frame answers when the wait hears it.
 * @type {{ castleId: Number, x: Number, y: Number, sentAt: Number, answered?: Boolean, unsure?: Boolean, refusalHeard?: Boolean }[]}
 */
let unanswered = []
xtHandler.on("cds", (obj, result) => {
    const march = obj?.A?.M
    const at = Number(result) != 0 ? 0 : unanswered.findIndex(sent => march?.SA?.[3] == sent.castleId && march?.TA?.[1] == sent.x && march?.TA?.[2] == sent.y)
    const sent = unanswered[at]
    if (!sent)
        return
    sent.answered = true
    // With another `cds` unanswered a refusal may be that one's, the older one having gone through without an answer.
    sent.unsure = Number(result) != 0 && unanswered.length > 1
    unanswered = unanswered.slice(at + 1)
    // The refusal may be a later one's, and the game is answering, so a castle list read for that one is fresh.
    if (sent.unsure)
        unanswered.forEach(later => later.refusalHeard = true)
})

/** Asks the game for the castle list, which brings every castle's troops and gate figures up to date. Resolves whether it came. */
async function readCastleList() {
    const listed = waitForResult("dcl", REPLY_MS)
    await sendXT("dcl", JSON.stringify({ CD: 1 }))
    const [, result] = await listed.catch(() => [])
    return result === 0
}

/**
 * Where the troops of an army are whose `cds` got no sure answer, from a fresh castle list: "home" when the castle
 * has every one of them on top of what it had before, "left" when it has none of them, and undefined when the list
 * says neither or does not come.
 */
async function whereAre(castle, army, before) {
    if (!(await readCastleList()))
        return
    if (army.every(([wodID]) => atHome(castle, wodID) >= before.get(wodID)))
        return "home"
    if (army.every(([wodID, amount]) => atHome(castle, wodID) <= before.get(wodID) - amount))
        return "left"
}

/**
 * Sends one `cds` when its turn comes, with the commander `pick()` names then: `{ unsent }` when it names none. Else
 * `{ commander, sentAt }` with `movementId` and `tripMs` once stationed (a null id in a dry run, no id when the game
 * never said so), with `refused` when the troops stayed, `commanderBusy` when the game refused the commander and
 * `full` when the castle has no room, or with `unsure` when the troops may or may not have left. When a refusal may be
 * this castle's or another's, the castle list says which; after no answer at all, only a list without the troops does.
 * The commander is the castle's `leaving` one from the run that sends until the answer.
 */
async function station(/** @type {Threat} */ threat, destination, army, pick) {
    const { castle } = threat
    const requestWith = commander => JSON.stringify({
        SID: castle.id, TX: destination.x, TY: destination.y, LID: commander.lordID,
        WT: stayHours(threat), HBW: -1, BPC: 0, PTT: 0, SD: 0, A: army,
    })
    if (dryRun()) {
        const commander = pick()
        if (!commander)
            return { unsent: true }
        console.log("dryRunCds", requestWith(commander))
        return { commander, movementId: null, sentAt: Date.now() }
    }
    let joined = false
    // The game looks for TX, TY in the kingdom of the castle the player is in, not in the source castle's (INVALID_POSITION otherwise).
    const sent = await inTurn(threat, noStart => setCastle(castle, async () => {
        joined = true
        const commander = pick()
        if (!commander)
            return void noStart()
        threat.commander = undefined
        threat.wants = false
        threat.leaving = commander
        const mine = { castleId: castle.id, x: destination.x, y: destination.y, sentAt: Date.now() }
        unanswered = [...unanswered.filter(older => Date.now() - older.sentAt < LATE_REPLY_MS), mine]
        const before = new Map(army.map(([wodID]) => [wodID, atHome(castle, wodID)]))
        const reply = waitForResult("cds", REPLY_MS, () => mine.answered, CDS_HANDLED, true)
        await sendXT("cds", requestWith(commander))
        return { commander, mine, before, reply, noStart, sentAt: Date.now() }
    }).catch(e => {
        if (joined)
            throw e
        noStart()
        return { noJoin: true }
    }))
    if (sent?.noJoin) {
        console.warn("stationNoJoin", threat.name)
        return { noJoin: true }
    }
    if (!sent)
        return { unsent: true }
    const { commander, sentAt } = sent
    const [obj, result] = await sent.reply.catch(() => [])
    if (result === undefined)
        console.warn("stationTimedOut", destination.label)
    else if (result != 0)
        console.warn("stationRefused", destination.label, " ", err[result] ?? result)
    const answered = result !== undefined && !sent.mine.unsure
    const listed = answered ? undefined : await whereAre(castle, army, sent.before)
    // Unless a refusal came that may be this `cds`'s, a list asked for before it may come first and still show the troops home.
    const refusalHeard = result !== undefined || sent.mine.refusalHeard
    const troops = answered ? (result == 0 ? "left" : "home") : listed == "home" && !refusalHeard ? undefined : listed
    threat.leaving = undefined
    if (!troops)
        return { unsure: true, commander, sentAt }
    // The list settled it, so no later frame is this `cds`'s answer.
    unanswered = unanswered.filter(other => other != sent.mine)
    if (troops == "home") {
        sent.noStart()
        const commanderBusy = err[result] == "LORD_IS_USED"
        if (!commanderBusy)
            threat.commander = commander
        return { refused: true, commanderBusy, full: err[result] == "TOO_MUCH_UNITS", commander, sentAt }
    }
    // With no sure answer the game named no march, and the list just read already has the troops gone.
    if (!answered)
        return { commander, movementId: NaN, tripMs: 0, sentAt }
    for (const [wodID, amount] of army) {
        const unit = castle.unitInventory.find(u => u.unitInfo?.wodID == wodID)
        if (unit)
            unit.amount -= amount
    }
    return { commander, movementId: Number(obj.A?.M?.MID), tripMs: Number(obj.A?.M?.TT) * 1000 || 0, sentAt }
}

/** The soldiers on a march, or undefined when the game showed none of its army or it holds an unknown unit. A market cart carries none. */
const armyShown = march => march.canSeeArmy || march.station.length > 0
const soldiersOn = march => march.type == MARKET_TYPE ? 0
    : armyShown(march) ? soldiersIn([march.left, march.middle, march.right, march.courtyard, march.station].flat())
    : undefined
const isAt = (place, castle) => place?.x == castle.areaInfo.x && place?.y == castle.areaInfo.y

/**
 * When the soldiers on a march tied to `castle` can be in it at the earliest: a march into it, ours or an ally's
 * station, at its arrival, and a march of ours out of it at its end, since the bot doesn't guess how long the way back
 * takes. Undefined for a march not tied to the castle.
 */
function inCastleAt(march, castle) {
    if (march.kingdomID != castle.kingdomID)
        return
    const ours = march.owner?.ownerID == playerInfo.playerID
    if (isAt(march.targetAttack, castle) && (ours || march.type == STATION_TYPE))
        return march.arrivesAt
    if (ours && isAt(march.sourceAttack, castle))
        return march.endsAt
}

/** A march of ours into `castle` from another of our castles carries that castle's soldiers, not this one's. */
const fromOurOther = (march, castle) => isAt(march.targetAttack, castle) &&
    castles.some(other => other != castle && other.kingdomID == march.kingdomID && isAt(march.sourceAttack, other))

/** The production lists whose soldiers come out into the castle: the barracks recruits them, the hospital heals them. */
const BARRACKS = 0, HOSPITAL = 2
/**
 * When each list last changed: the bot or the game sent an `spl` for it, which names no castle. A join's copy of a list
 * from before that may miss an order, as stock.js reads it.
 */
const listChangedAt = new Map()
xtHandler.on("spl", reply => {
    for (const lid of reply?.LID === undefined ? [BARRACKS, HOSPITAL] : [Number(reply.LID)])
        listChangedAt.set(lid, Date.now())
})
/** A hospital slot's first field when it holds no batch: free or locked. */
const EMPTY_SLOTS = [-1, -2]

/** The plugin that asks the alliance to speed up each kind of work, and its option rows that name the castles it asks for. */
const HELP_ASKERS = { [HELP_RECRUIT]: ["recruitTools", "troopTargets"], [HELP_HEAL]: ["healTroops", "healCastles"] }
/**
 * Whether alliance help may finish `type` work in `castle` at any moment. The game doesn't say by how much one
 * helper's press cuts the time left, so any help counts as finishing it. Help may come while a request of ours for it
 * is open and short of helpers, or the plugin that asks for that help is on, asking for this castle and not only
 * logging its orders.
 */
function helpMayCome(castle, type) {
    if (!inAlliance())
        return false
    if (mayStillBeHelped(type, castle.id))
        return true
    const [plugin, rowsKey] = HELP_ASKERS[type]
    const options = botConfig.plugins[plugin]
    const rows = Array.isArray(options?.[rowsKey]) ? options[rowsKey] : []
    return Boolean(options?.state && options.askAllianceHelp && !options.dryRunOrders) &&
        rows.some(row => row?.castle?.kingdom == castle.kingdomID && row.castle.id == castle.id)
}

/**
 * When soldiers the barracks of `castle` finish or its hospital heals can be home at the earliest, from the castle's
 * last join or a later order's reply: the order in production, since a queued one starts after it, and each healing
 * batch, or now when alliance help may finish it. Infinity when nothing is being made or healed. NaN when a list the
 * castle may have is missing, changed since or in a shape the bot can't read.
 */
function producedAt(castle) {
    const fresh = lid => {
        const joined = castleQueue(castle.kingdomID, castle.id, lid)
        return joined && joined.at > (listChangedAt.get(lid) ?? -Infinity) ? joined : undefined
    }
    let first = Infinity
    if (castle.hasBarracks !== false) {
        const barracks = fresh(BARRACKS)
        const queue = barracks && parseQueue(barracks.spl)
        if (!queue || queue.unknown || queue.psIdle && queue.orders.size > 0)
            return NaN
        if (!queue.psIdle)
            first = helpMayCome(castle, HELP_RECRUIT) ? Date.now() : barracks.at + Number((barracks.spl.PS.P ?? barracks.spl.PS).RCT) * 1000
    }
    if (castle.hasHospital !== false) {
        const hospital = fresh(HOSPITAL)
        if (!Array.isArray(hospital?.spl.PIDL))
            return NaN
        for (const slot of hospital.spl.PIDL) {
            if (!Array.isArray(slot))
                return NaN
            if (!EMPTY_SLOTS.includes(Number(slot[0])))
                first = Math.min(first, helpMayCome(castle, HELP_HEAL) ? Date.now() : hospital.at + Number(slot[2]) * 1000)
        }
    }
    return first
}

/** A transfer's landing time, from whole seconds and a reply that took a moment, can be off by this much. */
const TRANSFER_SLACK_MS = 10_000
/** Whether Troop transfer may spend time skips on a kingdom transfer into `castle`'s kingdom, which then lands at once. */
function transferMayBeSkipped(castle) {
    const options = botConfig.plugins.troopTransfer
    const rules = ["troopRules", "toolRules"].flatMap(key => Array.isArray(options?.[key]) ? options[key] : [])
    return Boolean(options?.state && options.useTimeSkips && !options.dryRunTransfers) && rules.some(rule => rule?.toKingdom == castle.kingdomID)
}

/**
 * Whether the defenders of `castle` cannot be in it when the attack lands at `landing`: "away" when no soldier is home
 * or may be by then, and some of ours are away until after it. An ally's station on its way was never the castle's.
 * Soldiers may also come by kingdom transfer, out of the barracks or the hospital, or on a march the bot doesn't see.
 * Else why the gates stay shut, a key of GATES_SHUT. A unit the bot can't tell apart counts as a soldier, and a march
 * of the castle's whose soldiers it can't count may hide some on the road.
 */
function defendersAt(castle, landing) {
    if (soldiersIn([...castle.unitInventory ?? [], ...castle.strongHoldInventory ?? []]) !== 0)
        return "home"
    // `seen` is the castle's soldiers on the marches and the transfer the bot sees, to compare with the castle list's count.
    let away = 0, seen = 0
    for (const march of movements) {
        const at = inCastleAt(march, castle)
        if (at === undefined)
            continue
        const soldiers = soldiersOn(march)
        if (at < landing && soldiers !== 0)
            return "mayBeHome"
        if (march.owner?.ownerID != playerInfo.playerID || fromOurOther(march, castle))
            continue
        // A unit the bot can't tell apart may be a soldier. Soldiers on an army the game doesn't show are left to TU below.
        if (soldiers === undefined && armyShown(march))
            return "mayBeHome"
        seen += soldiers ?? 0
        if (at >= landing)
            away += soldiers ?? 0
    }
    const transfer = castle.troopTransfer
    if (transfer?.units.length) {
        const at = transfer.seenAt + transfer.remainingTime * 1000
        const soldiers = soldiersIn(transfer.units)
        // One that landed before the castle list was read is in its troops already.
        const listed = at < (castle.unitsSyncedAt ?? -Infinity) - TRANSFER_SLACK_MS
        const mayLandFirst = !(at >= landing) || transferMayBeSkipped(castle)
        if (soldiers === undefined || soldiers !== 0 && mayLandFirst && !listed)
            return "mayBeHome"
        seen += soldiers
    }
    // TU, the client's `unitInCourse`, counts the castle's units on the road and says nothing of when they come back.
    if ((soldiersIn(castle.travelingUnits ?? []) ?? Infinity) > seen)
        return "mayBeHome"
    if (away == 0)
        return "noneAway"
    const produced = producedAt(castle)
    if (Number.isNaN(produced))
        return "queueUnknown"
    return produced < landing ? "mayBeHome" : "away"
}

/**
 * The castles' gate decisions, one at a time: a refused `mos` names no castle, so only one may wait for an answer.
 * @type {Promise<unknown>}
 */
let gateTurn = Promise.resolve()
const oneGateAtATime = decide => gateTurn = gateTurn.then(decide, decide)

/**
 * Until when each castle's gates may be open after a `mos` the game accepted without saying for how long, by castle
 * key. They are not paid for again before then.
 */
const mayBeOpenUntil = new Map()

/**
 * Opens the gates of a threatened castle when the settings allow it and its defenders cannot be home before the attack
 * lands. Before paying the bot joins the castle, which shows its barracks and hospital lists, then reads the castle
 * list, which has the troops that came home meanwhile, the open-gate count the game charges by and whether the gates
 * are open already. Returns `{ outcome, rubies }` for the owner's notice when the gates opened, may have opened, or
 * stayed shut over their price, and undefined when they stay shut for any other reason.
 */
async function openGates(/** @type {Threat} */ threat) {
    const { castle, name } = threat
    const gate = threat.stayAway ? undefined : GATES[Number(setting("stationGateFallback"))]
    if (!gate)
        return
    if (castle.kingdomID == KingdomID.berimond)
        return void console.warn("stationGateBerimond")
    // Before the join a list the join shows again decides nothing.
    const stranded = joined => {
        if (threat.attacks.size == 0)
            return false
        if (Date.now() >= firstLanding(threat) - GATE_LAST_MS) {
            console.warn("stationGateTooLate", name)
            return false
        }
        const defenders = defendersAt(castle, firstLanding(threat))
        if (!joined && defenders == "queueUnknown")
            return true
        if (defenders != "away")
            console.log(GATES_SHUT[defenders], name)
        return defenders == "away"
    }
    if (dryRun())
        return stranded(true) ? pay(threat, gate) : undefined
    if (!stranded(false))
        return
    const askedAt = Date.now()
    let joined = false
    const paid = await setCastle(castle, async () => {
        // setCastle joins only a castle the player isn't in or was in long ago, and the lists must be this join's.
        if (!(castle.layoutAt >= askedAt) && await ClientCommands.joinCastle(castle.id, castle.kingdomID) != 0)
            return
        joined = true
        await new Promise(resolve => later(humanGap(JOIN_GAP_MIN_MS, JOIN_GAP_MAX_MS), resolve))
        const listedFrom = Date.now()
        if (!(await readCastleList() && castle.unitsSyncedAt >= listedFrom))
            return void console.warn("stationGateNoCastleList", name)
        if (!stranded(true))
            return
        const gates = await pay(threat, gate)
        // A plugin waiting for this castle gets in the moment this returns, so it must find the gates paid for already.
        if (["gates_opened", "gates_unsure"].includes(gates?.outcome) && !gates.loggedOnly)
            setGatesPaidFor(castle, true)
        return gates
    }).catch(error => {
        if (joined)
            throw error
    })
    if (!joined)
        console.warn("stationGateNoJoin", name)
    return paid
}

/** Pays for the gates of a castle whose defenders cannot be home, unless they are open already or cost too much. */
async function pay(/** @type {Threat} */ threat, gate) {
    const { castle, name } = threat
    if (castle.openGateUntil > firstLanding(threat))
        return void console.log("stationGateAlreadyOpen", name)
    if (mayBeOpenUntil.get(keyOf(castle)) > Date.now())
        return void console.warn("stationGateMayBeOpen", name)
    if (!(castle.openGateCount >= 0))
        return void console.warn("stationGateCountUnknown")
    const cost = openGateCost(gate, castle.openGateCount)
    if (cost > Number(setting("stationGateMaxRubies"))) {
        console.warn("stationGateOverCap", cost)
        return { outcome: GATES_UNPAID.overCap, rubies: cost }
    }
    if (!(playerInfo.rubies >= cost)) {
        console.warn("stationGateNoRubies", cost)
        return { outcome: GATES_UNPAID.noRubies, rubies: cost }
    }
    const request = { CID: castle.id, KID: castle.kingdomID, CD: gate.CD }
    if (dryRun()) {
        reportAction(__filename, "gatesBought", { castle: name, rubies: cost, dryRun: true })
        console.log("dryRunMos", JSON.stringify(request), " ", cost)
        return { outcome: "gates_opened", rubies: cost, loggedOnly: true }
    }
    const answer = () => waitForResult("mos", REPLY_MS, (obj, result) => result != 0 || obj.CID == castle.id)
    const reply = answer()
    await sendXT("mos", JSON.stringify(request))
    try {
        let [obj, result] = await reply
        const confirmation = confirmationOf("mos", request, cost, obj, result)
        if (confirmation) {
            await pause(800, 2000)
            const confirmed = answer()
            await sendXT("mos", JSON.stringify(confirmation))
            ;[obj, result] = await confirmed
        }
        if (result != 0) {
            console.warn("stationGateRefused", err[result] ?? result)
            return
        }
        const opened = Number(obj.RPT) > 0
        if (opened) {
            castle.openGateCount++
            castle.openGateUntil = Date.now() + Number(obj.RPT) * 1000
        }
        // The `gcu` sends the status report, whose snapshot must carry the new count and price.
        if (obj.gcu)
            xtHandler.emit("gcu", obj.gcu)
        if (!opened) {
            // The game took the order, and may have charged for it, without saying the gates are open.
            mayBeOpenUntil.set(keyOf(castle), Date.now() + gate.hours * 3600 * 1000)
            console.warn("stationGateUnsure", name, " ", JSON.stringify(obj.RPT ?? null))
            return { outcome: "gates_unsure", rubies: cost }
        }
        reportAction(__filename, "gatesBought", { castle: name, rubies: cost })
        console.log("stationGateOpened", cost)
        return { outcome: "gates_opened", rubies: cost }
    } catch {
        // The order may have gone through and been charged for, with the answer lost.
        mayBeOpenUntil.set(keyOf(castle), Date.now() + gate.hours * 3600 * 1000)
        console.warn("stationGateNoAnswer", name)
        return { outcome: "gates_unsure", rubies: cost }
    }
}

/**
 * The commander for an army that leaves now: the castle's own, else a free one, else one an attack holds but has not
 * sent, else the one held for a less urgent army. A dry run names the one it would take, within the limit, and takes none.
 */
function commanderNow(threat) {
    if (dryRun()) {
        const named = [...threats.values()].flatMap(t => [...t.held, ...t.armies].map(army => army.commander?.lordID))
        return capped() ? undefined : wouldClaim(setting("commanderWhiteList"), __filename, named)
    }
    askFor(threat, true)
    return threat.commander
}

/** As `commanderNow`, but waits for a commander to come home until `over()`. */
async function commanderBy(threat, deadline, over) {
    for (;;) {
        const commander = commanderNow(threat)
        if (commander || dryRun() || over())
            return commander
        await new Promise(resolve => {
            // An army that may not ask, or not take an attack's, is not told when it may, so it looks again.
            const timer = later(Math.min(deadline() - Date.now() + 1, mayAsk(threat) && mayTakeHeld(threat) ? Infinity : LOOK_AGAIN_MS), resolve)
            threat.wake = () => {
                clearTimeout(timer)
                resolve()
            }
        })
        threat.wake = undefined
    }
}

/** Waits out the gap between two armies of a castle. False when the next would leave after `deadline`. */
async function paced(lastSentAt, deadline) {
    const gap = humanGap(SET_GAP_MIN_MS, SET_GAP_MAX_MS)
    const wait = dryRun() ? 0 : Math.max(0, lastSentAt + gap - Date.now())
    if (Date.now() + wait > deadline)
        return false
    if (wait > 0)
        await new Promise(resolve => later(wait, resolve))
    return true
}

/** Waits the short pause after a refusal is known before the army is tried again, cut short at `deadline`: a late try is better than none. */
async function retryPaced(answeredAt, deadline) {
    const until = dryRun() ? 0 : Math.min(answeredAt + humanGap(RETRY_GAP_MIN_MS, RETRY_GAP_MAX_MS), deadline - TIMER_SLACK_MS)
    if (until > Date.now())
        await new Promise(resolve => later(until - Date.now(), resolve))
}

/**
 * Sends the sets one army at a time to `choices` in order. A destination that refused the first army, or was full
 * for a later one, is not asked again in this run. With `auto`, the first refusal of the first army starts the read of
 * the Auto choice in the background. When every try for the first army was refused, one more goes to the nearest Auto
 * castle not tried yet, if the read is in by then. With `allFallback`, `choices` are themselves Fixed mode's Auto
 * fallback. Each army bound for the fallback has a commander only while it leaves enough for the other castles
 * (`maySpareForFallback`), and waits for none to come home. Returns the castle that took the first, how many
 * destinations it knew, and why the run stopped early: "tooLate", "noCommander", "cap", "refused", "noAnswer" or
 * "calledOff".
 */
async function sendSets(/** @type {Threat} */ threat, sets, choices, auto, allFallback) {
    const { castle } = threat
    // An earlier attack seen while the armies go out brings the deadline forward.
    const deadline = () => firstLanding(threat) - LAST_TRY_MS
    const over = () => threat.hit ? "tooLate" : threat.attacks.size == 0 ? "calledOff" : Date.now() > deadline() ? "tooLate" : undefined
    const destinations = [...choices]
    let next = 0, destination, reason, lastSentAt = -Infinity, answeredAt = -Infinity
    /** The read of the Auto choice from its start until its one try is placed, and where that try stands in `destinations`. */
    let autoRead, autoAt
    const fallback = () => allFallback || next === autoAt
    const spare = () => !fallback() || maySpareForFallback(threat)
    // Named when the army's turn comes: a more urgent army may have taken the commander, or another castle those the fallback leaves, while this one waited.
    const pick = () => over() || !spare() ? undefined : commanderNow(threat)
    const placeAutoTry = async () => {
        const read = autoRead
        autoRead = undefined
        if (destination || !read)
            return false
        // No commander waits with the castle for the read: another castle under attack may need it meanwhile.
        giveBack(threat)
        const places = await new Promise(resolve => {
            const timer = later(deadline() - Date.now(), () => resolve([]))
            read.then(found => {
                clearTimeout(timer)
                resolve(found)
            })
        })
        const tried = destinations.slice(0, next).map(spotOf)
        const place = places.find(at => !tried.includes(spotOf(at)))
        if (!place || over())
            return false
        autoAt = next
        destinations.splice(next, Infinity, place)
        return true
    }
    const hasTry = async sends => !destination && next === autoAt
        || sends < (destination ? MAX_SENDS_LATER : MAX_SENDS) && next < destinations.length || placeAutoTry()
    nextSet: for (const [index, troops] of sets.entries()) {
        for (let sends = 0; await hasTry(sends);) {
            // A refused army started none, so the search for a castle to take the first army waits a short pause, not the gap between armies.
            const searching = !destination && sends > 0
            if (searching)
                await retryPaced(answeredAt, deadline())
            reason = !searching && !(await paced(lastSentAt, deadline())) ? "tooLate" : over()
            if (reason)
                break nextSet
            const autoTry = !destination && next === autoAt
            if (!spare()) {
                if (autoTry)
                    break
                reason = "noCommander"
                break nextSet
            }
            if (!(destination && !fallback() ? await commanderBy(threat, deadline, over) : commanderNow(threat))) {
                reason = threat.attacks.size == 0 ? over() : capped() ? "cap" : "noCommander"
                break nextSet
            }
            const sent = await station(threat, destinations[next], troops, pick)
            if (sent.unsent) {
                reason = over()
                if (reason)
                    break nextSet
                continue
            }
            if (sent.noJoin) {
                reason = "noJoin"
                break nextSet
            }
            sends++
            lastSentAt = sent.sentAt
            // The answer, or the castle list read after none, can come long after the `cds`.
            answeredAt = Date.now()
            if (sent.unsure) {
                reason = "noAnswer"
                freeWhenStationEnds(sent.commander.lordID)
                break nextSet
            }
            if (sent.commanderBusy) {
                commanderRefused(sent.commander.lordID)
                // The Auto try is one command whatever the answer, so a busy commander ends it.
                if (autoTry)
                    next++
                continue
            }
            if (sent.refused) {
                if (!destination && auto) {
                    autoRead = auto()
                    auto = undefined
                }
                // A later army goes where the first went, unless that castle is full.
                if (!destination || sent.full)
                    next++
                continue
            }
            const homeBy = homeByAfter(sent.tripMs, threat)
            if (!dryRun())
                commanderStationed(sent.commander.lordID, homeBy)
            threat.armies.push({ commander: sent.commander, movementId: sent.movementId, tripMs: sent.tripMs || 0, homeBy })
            rememberAway()
            threat.tripMs ??= sent.tripMs
            destination ??= destinations[next]
            if (index < sets.length - 1)
                askFor(threat)
            continue nextSet
        }
        reason = "refused"
        break
    }
    return { destination, reason, known: destinations.length }
}

/** Whether a march is that of an army Auto Station called home, whose commander counts against the limit until it ends. */
const recalledMarch = march => [...comingHome].some(army => army.movementId == march.id)

/**
 * Waits for a commander Auto Station may send whose march home ends early enough for the troops to leave before the
 * attack lands, such as the one that led them home. The game frees it a few seconds after the march ends. Under the
 * limit it waits for an army it called home instead, whose commander stops counting when that march ends. Undefined
 * when none is on its way, or the one that came went to a more urgent castle.
 */
async function commanderComingHome(/** @type {Threat} */ threat) {
    const deadline = () => firstLanding(threat) - LAST_TRY_MS
    const coming = () => movements.filter(march => march.owner?.ownerID == playerInfo.playerID && march.targetOwner?.ownerID == playerInfo.playerID &&
        march.endsAt + GAME_FREES_AFTER_MS < deadline() && !(march.advisor && !march.advisor.last) &&
        (capped() ? recalledMarch(march) : mayUseCommander(setting("commanderWhiteList"), __filename, march.lord?.lordID)))
    if (dryRun() || coming().length == 0)
        return
    console.log(capped() ? "stationWaitingForRoom" : "stationWaitingForCommander", threat.name)
    // The bot frees a commander 10 s after its march ends (MOVEMENT_DONE_AFTER_MS in protocols.js). The movement list
    // shows sooner whether the game has freed it.
    const look = later(Math.min(...coming().map(march => march.endsAt)) + GAME_FREES_AFTER_MS - Date.now(), () => syncMovements().catch(() => {}))
    try {
        return await commanderBy(threat, deadline, () => threat.hit || threat.attacks.size == 0 || Date.now() > deadline() || coming().length == 0)
    } finally {
        clearTimeout(look)
    }
}

/** Moves the troops of the threatened castle out: to an alliance castle, else behind open gates when allowed. */
async function evacuate(/** @type {Threat} */ threat) {
    const { castle, name } = threat
    threat.phase = "evacuating"
    report()
    lock(threat)
    console.log("stationEvacuating", name)

    const sets = setsOf(troopsToMove(castle))
    let run = {}
    if (sets.length == 0)
        console.log("stationNothingToMove", name)
    else {
        const commander = commanderNow(threat) ?? await commanderComingHome(threat)
        if (!commander && capped())
            console.warn(LEFT_HOME.cap, name, " ", sets.length)
        else if (!commander)
            console.warn("stationNoCommander", name)
        const fixed = Number(setting("stationDestination")) == 1
        const rows = commander && fixed ? fixedFor(castle) : []
        // A kingdom with no row that can take troops uses the Auto choice as Auto mode does, while it leaves enough commanders for other castles.
        const choices = !commander ? [] : rows.length ? rows : !fixed || maySpareForFallback(threat) ? await autoFor(castle, fixed) : []
        run = await sendSets(threat, sets, choices, rows.length ? () => autoFor(castle, true) : undefined, fixed && !rows.length)
        if (commander && run.known == 0)
            console.warn("stationNoDestination", name)
        else if (commander && !run.destination && run.reason == "refused")
            console.warn("stationAllRefused", name)
    }
    const { destination } = run
    const mayHaveLeft = run.reason == "noAnswer"
    const gates = destination || mayHaveLeft ? undefined : await oneGateAtATime(() => openGates(threat))
    const calledOff = threat.attacks.size == 0 && !threat.hit
    const left = destination && !calledOff ? sets.length - threat.armies.length : 0
    threat.leftTroopsHome = left > 0 || sets.length > 0 && !destination
    if (left > 0 && LEFT_HOME[run.reason])
        console.warn(LEFT_HOME[run.reason], name, " ", left)
    const outcome = destination ? left > 0 ? "partial" : "stationed"
        : gates ? gates.outcome
        : calledOff || sets.length == 0 ? undefined : "unprotected"
    const rubies = gates?.rubies

    if (destination) {
        reportAction(__filename, "stationed", { castle: name, destination: destination.label, dryRun: dryRun() })
        console.log("stationSent", name, " ", destination.label)
    }
    if (outcome && !dryRun())
        notifyOwner("station_result", { castle: name, outcome, destination: destination?.label ?? null, rubies: rubies ?? null, left: left || null },
            `${keyOf(castle)}:${threat.evacuateAt}`)
    threat.phase = holding(threat) ? "stationed"
        : { stationed: "stationed", partial: "stationed", gates_opened: "gated" }[outcome] ?? (outcome ? "unprotected" : "empty")
    giveBack(threat)
    // The move is over, so attacks may leave again with what is to spare. A maintenance keeps the castle shut: the
    // troops hide from whoever attacks once the game is back, and so must the rest.
    threat.locked = threat.phase == "stationed" && Boolean(threat.stayAway)
    guard(threat)
    const cameHomeMeanwhile = threat.troopsCameHome
    threat.troopsCameHome = false
    if (cameHomeMeanwhile && mayEvacuateAgain(threat))
        return evacuateAgain(threat)
    plan(threat)
}

function evacuateAgain(/** @type {Threat} */ threat) {
    threat.held = [...threat.held, ...threat.armies]
    threat.armies = []
    threat.hit = false
    threat.evacuateAt = Infinity
    threat.recallAt = undefined
    threat.landedCount = 0
    threat.reportHeardAt = new Map()
    threat.phase = "threatened"
    plan(threat)
}

/**
 * Whether troops back home can leave again before the attack lands. The castle list read 1 s after their march home
 * ends shows them home, and they need MIN_REACTION_MS to leave plus LAST_TRY_MS to spare. So an attack that lands up
 * to 8 s after they get home finds them home, with any number of commanders.
 */
const mayEvacuateAgain = threat => ["empty", "stationed"].includes(threat.phase) && !threat.leftTroopsHome && threat.attacks.size > 0 &&
    Date.now() + MIN_REACTION_MS < firstLanding(threat) - LAST_TRY_MS && setsFor(threat.castle) > 0

/** Troops got home to `castle`. A castle under attack moves them out too, while they can leave before the attack lands. */
function troopsHome(castle) {
    const threat = threats.get(keyOf(castle))
    if (threat?.phase == "threatened")
        plan(threat)
    else if (threat?.phase == "evacuating")
        threat.troopsCameHome = true
    else if (threat && mayEvacuateAgain(threat))
        evacuateAgain(threat)
}
movementEvents.on("return", movement => {
    if (movement.owner?.ownerID != playerInfo.playerID)
        return
    const threat = [...threats.values()].find(t => t.castle.kingdomID == movement.kingdomID && isAt(movement.targetAttack, t.castle))
    if (threat)
        troopsHome(threat.castle)
    const army = [...comingHome].find(army => army.movementId == movement.id)
    if (army)
        cameHome(army)
})

/**
 * An army called home is home once its march home ends, and its commander no longer counts against the limit. The
 * pool hands that commander out only once its march is over in the movement list, as the game holds it a few seconds
 * longer. A castle the limit left without a commander may claim one now.
 */
function cameHome(/** @type {Army} */ army) {
    comingHome.delete(army)
    for (const threat of threats.values()) {
        threat.held = threat.held.filter(other => other != army)
        threat.armies = threat.armies.filter(other => other != army)
    }
    rememberAway()
    ask()
}

async function callHome(movementId) {
    const reply = waitForResult("mcm", REPLY_MS)
    await sendXT("mcm", JSON.stringify({ MID: movementId }))
    return reply.catch(() => [{}, "TIMED_OUT"])
}

/**
 * Calls one army home. Its station stays in memory until the game accepts the recall, so a restart can still call
 * home an army whose recall was refused twice or got no answer. Once the march home ends the castle list shows the
 * troops, and a castle under attack again moves them out without waiting for the march's end to be announced.
 */
async function recallArmy(/** @type {Threat} */ threat, /** @type {Army} */ army) {
    const { name, castle } = threat
    const { commander, movementId } = army
    if (movementId === null) {
        army.recall = "done"
        cameHome(army)
        reportAction(__filename, "recalled", { castle: name, dryRun: true })
        return console.log("dryRunMcm", name)
    }
    if (!(movementId >= 0)) {
        console.warn("stationRecallUnknown", name)
        army.recall = "failed"
        return freeWhenStationEnds(commander?.lordID, army.homeBy)
    }
    army.recall = "sent"
    let answer = await callHome(movementId)
    const stationed = movements.some(m => m.id == movementId && m.type == STATION_TYPE)
    if (answer[1] != 0 && answer[1] != "TIMED_OUT" && stationed) {
        console.warn("stationRecallRefused", name, " ", err[answer[1]] ?? answer[1])
        if (mayComeHome(threat, MIN_HOME_MS / 2))
            await new Promise(resolve => later(humanGap(RETRY_GAP_MIN_MS, RETRY_GAP_MAX_MS), resolve))
        if (!mayComeHome(threat, MIN_HOME_MS / 2)) {
            army.recall = undefined
            return rememberAway()
        }
        answer = await callHome(movementId)
    }
    const [obj, result] = answer
    if (result != 0) {
        console.warn("stationRecallRefused", name, " ", err[result] ?? result)
        giveUpRecall(threat, army)
        rememberAway()
        return freeWhenStationEnds(commander?.lordID, army.homeBy)
    }
    army.recall = "done"
    comingHome.add(army)
    rememberAway()
    reportAction(__filename, "recalled", { castle: name })
    console.log("stationRecalled", name)
    const marchHome = () => movements.find(m => m.id == movementId && m.owner?.ownerID == playerInfo.playerID && m.targetOwner?.ownerID == playerInfo.playerID)
    // A reply that carries no march leaves the list without the march home, which the game's own list has.
    if (!obj.A?.M)
        await syncMovements().catch(() => false)
    const home = marchHome()
    // Nothing says when the army is home: its commander stays busy and counted until the march's end is announced.
    if (!home)
        return void later(army.homeBy - Date.now(), () => cameHome(army))
    // The reply for a station the bot no longer lists names no commander, so the march home gets it here. The commander
    // is then freed as on any march home: once the movement list no longer shows the march, else MOVEMENT_DONE_AFTER_MS
    // after it ends. The game frees it about 6 s after the march ends and refuses it as busy until then.
    if (commander && !(home.lord?.lordID >= 0))
        home.lord = commander
    if (commander)
        commanderStationed(commander.lordID, home.endsAt)
    later(home.endsAt - Date.now() + 1000, async () => {
        cameHome(army)
        if (await readCastleList())
            troopsHome(castle)
    })
}

/**
 * Calls the armies home one at a time, after the last attack or for a long gap before the next, which then starts a new
 * threat. An attack seen before the next army is called that leaves no such gap keeps it and the rest stationed until it
 * is over too, so no troops come home to a castle they must leave again at once. The troops already called home leave
 * again before that attack lands, the way any castle's troops do.
 */
async function recall(/** @type {Threat} */ threat) {
    threat.phase = "recalling"
    report()
    let called = 0
    // A called army's commander counts against the limit until its march home ends, even once the threat is over.
    for (const army of stillAway(threat)) {
        if (called > 0)
            await new Promise(resolve => later(humanGap(RECALL_GAP_MIN_MS, RECALL_GAP_MAX_MS), resolve))
        // Shorter than when the recall was planned, so that the recall's own pauses don't stop it halfway.
        if (!mayComeHome(threat, MIN_HOME_MS / 2)) {
            if (called > 0)
                return evacuateAgain(threat)
            threat.phase = "stationed"
            threat.recallAt = undefined
            return plan(threat)
        }
        called++
        await recallArmy(threat, army)
    }
    if (threat.attacks.size > 0 && stillAway(threat).length > 0)
        return evacuateAgain(threat)
    const seenMeanwhile = [...threat.attacks.values()]
    end(threat)
    seenMeanwhile.forEach(onAttack)
}

async function restore() {
    try {
        const kept = memory.get("away")
        if (!Array.isArray(kept) || kept.length == 0)
            return
        if (await syncMovements().catch(() => false))
            kept.forEach(takeBack)
        else
            // Without the movement list the bot can't tell which stations still stand, so the next restart looks again.
            strays = kept.filter(entry => Array.isArray(entry?.armies))
    } finally {
        restoreDone = true
        rememberAway()
    }
}
events.once("load", () => restore().catch(console.error))

function takeBack(entry) {
    const castle = castles.find(c => c.kingdomID == entry?.kingdom && c.id == entry.castle && c.areaInfo)
    const stations = (Array.isArray(entry?.armies) ? entry.armies : [])
        .map(id => movements.find(m => m.id == id && m.type == STATION_TYPE && m.owner?.ownerID == playerInfo.playerID))
        .filter(Boolean)
    if (!castle || stations.length == 0)
        return
    let threat = threats.get(keyOf(castle))
    if (!threat) {
        threat = newThreat(castle, "restored")
        threat.reportsFrom = threat.clearedAt = Date.now()
        threats.set(keyOf(castle), threat)
    }
    if (["gated", "unprotected", "empty"].includes(threat.phase))
        threat.phase = "stationed"
    if (entry.stayAway)
        threat.stayAway = true
    const known = new Set([...threat.held, ...threat.armies].map(army => army.movementId))
    for (const station of stations.filter(m => !known.has(m.id))) {
        // The later of the list's end of the stay and a whole stay from now, as the list may name no stay.
        const homeBy = Math.max(station.endsAt + station.totalTime, homeByAfter(station.totalTime, threat))
        if (station.lord?.lordID >= 0)
            commanderStationed(station.lord.lordID, homeBy)
        threat.held.push({ commander: station.lord, movementId: station.id, tripMs: station.totalTime, homeBy })
    }
    console.log("stationRestored", threat.name)
    plan(threat)
}
