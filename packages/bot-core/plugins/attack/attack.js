if (require('node:worker_threads').isMainThread) {
    return module.exports = {
        force: true,
        pluginOptions: [
            {
                type: "Text",
                key: "attackDelaySeconds",
                default: "6",
                min: 3,
                max: 600
            },
            {
                type: "Text",
                key: "attackDelayRandomizationSeconds",
                default: "4",
                min: 1,
                max: 600
            },
            {
                type: "Text",
                key: "attackLimit",
                default: "4500",
                min: 1,
                max: 4500
            }
        ]
    }
}

const { getCallSites } = require("node:util")
const { runAs } = require("../../requestOwner.js")
const { resources, ClassTypes, movementEvents, lookTurn } = require('../../protocols')
const { botConfig, playerInfo, xtHandler, sendXT, waitForResult } = require('../../ggeBot')
const { isCastleLocked, isMoving, castleUnlocked, movesOf, refusesReturn, holdBack, releaseHeldBack } = require("../../castleLock.js")
const { marchDistance } = require("../../towers.js")
const { commitSend } = require("../../commanderSends.js")
const { createAttackRoom, LEARNS_FROM } = require("../../attackRoom.js")
const { pluginMemory } = require("../../pluginMemory.js")
const { loadItem } = require("../../paths.js")
const { reportAction } = require("../../pluginStatus.js")
const { missingFor } = require("../../army.js")
const { namesOf } = require("../../itemNames.js")
const { noteShortage, endShortage, shortageIsNews, sayPlanShort } = require("../../troopShortage.js")
const { castleName } = require("../../towers.js")
const stables = loadItem("horses")
/** The items file's units, for the defence tools a spy report names. */
const unitRows = loadItem("units")
const { planSpyWave, structureOf, wallOrGateLeft, leavesMore } = require("../../spyFill.js")

const getTotalAmountTools = (e, t, n) =>
    1 === e ? t < 11 ? 10 :
        t < 37 ? 20 :
            t < 50 ? 30 :
                t < 69 ? 40 : 50 : //TODO: WTF
        t < 37 ? 10 :
            t < 50 ? 20 :
                t < 69 ? 30 : 0 | Math.ceil(40 + n)

const getTotalAmountToolsFlank = (e, t) => getTotalAmountTools(0, e, 0 | t)
const getTotalAmountToolsFront = e => getTotalAmountTools(1, e, 0)

const getMaxAttackers = targetLevel =>
    targetLevel <= 69 ? Math.min(260, 5 * targetLevel + 8) : 320
const getAmountSoldiersFlank = (level, multiplier) => 
    Math.ceil(.2 * getMaxAttackers(level) * (1 + (0 | multiplier) / 100))
const getAmountSoldiersFront = (level, multiplier) => 
    Math.ceil((getMaxAttackers(level) - 2 * getAmountSoldiersFlank(level)) * (1 + (0 | multiplier) / 100))
const getMaxUnitsInReinforcementWave = (playerLevel, targetLevel, additionalUnits, additionalUnitsMultiplyer) =>
    Math.round((20 * Math.sqrt(Math.min(playerLevel, 70)) + 50 + 20 * targetLevel + (0 | additionalUnits)) * 
        (1 + (0 | additionalUnitsMultiplyer) / 100))

/**
 * The courtyard's room for a commander with `effects`: the flat bonus is added to the base and the % boost applies to
 * both, as Lazy Lord's attack.js does. Before, plugins added the flat bonus after the formula and left out the boost.
 */
const courtyardRoom = (targetLevel, effects = {}) => getMaxUnitsInReinforcementWave(playerInfo.level, targetLevel,
    effects.attackUnitAmountReinforcementBonus, effects.attackUnitAmountReinforcementBoost)

function getMaxWaveCount(e) {
    const waveUnlockLevelList = [0, 13, 26, 51]
    let n = 1
    for (let i = waveUnlockLevelList.length - 1; i >= 0; i--) {
        if (e < waveUnlockLevelList[i])
            continue
        n = i + 1
        break
    }
    return n
}

function assignUnit(unitSlot, units, maxUnits) {
    let unit = units.find(e => e.amount > 0)
    if (!unit)
        return 0

    const unitAmount = Math.floor(Math.max(Math.min(unit.amount, maxUnits), 0))

    unit.amount -= unitAmount

    if (unit.amount <= 0)
        units.shift()

    if (unitAmount > 0) {
        unitSlot[0] = unit.unitInfo.wodID
        unitSlot[1] = unitAmount
    }

    return unitAmount
}

const fitsSide = (unit, side) =>
    unit.unitInfo.slotTypes?.split(",").includes(side == "M" ? "1" : "2") ?? true

/**
 * Places event tools, such as glory or rage banners, in the free tool slots of
 * `waves`: the left flank, the right flank and then the front of each wave in
 * turn. A side takes tools up to its `maxTools` limit, counting the tools
 * already in it, and only tools whose `slotTypes` allow it (1 front, 2 flank).
 * Placed tools are taken out of `owned`.
 *
 * `order` "listed" follows `list` (wodIDs) when given, else the order of
 * `owned`. "highest" and "lowest" sort by `bonusField`.
 * @returns {Number} how many tools it placed
 */
function fillEventTools(waves, owned, { maxTools, maxPerAttack = Infinity, order = "listed", list, bonusField = "fameBonus" }) {
    const bonus = unit => Number(unit.unitInfo[bonusField])
    let tools = owned.filter(unit => bonus(unit) > 0)
    if (order == "listed" && list)
        tools = list.flatMap(wodID => tools.filter(unit => unit.unitInfo.wodID == wodID))
    else if (order == "highest")
        tools.sort((a, b) => bonus(b) - bonus(a))
    else if (order == "lowest")
        tools.sort((a, b) => bonus(a) - bonus(b))

    let placed = 0
    for (const wave of waves)
        for (const side of ["L", "R", "M"]) {
            const fitting = tools.filter(unit => fitsSide(unit, side))
            let room = (side == "M" ? maxTools.front : maxTools.flank) - wave[side].T.reduce((total, [, amount]) => total + amount, 0)
            for (const slot of wave[side].T) {
                if (slot[0] != -1)
                    continue
                const amount = assignUnit(slot, fitting, Math.min(room, maxPerAttack - placed))
                room -= amount
                placed += amount
            }
        }
    return placed
}

/** The castle's fastest horse paid in coins alone, by `boost` (troops' or spies' speed), or -1 when its stables have none. */
function coinHorse(castle, boost = "unitBoost") {
    let bestHorse = -1
    let maxSpeed = -Infinity
    for (const id of castle.unlockedHorses ?? []) {
        const horse = stables.find(a => id == a.wodID)
        if (horse && Number(horse.costFactorC1) > 0 && Number(horse.costFactorC2) == 0 && Number(horse[boost]) > maxSpeed) {
            maxSpeed = Number(horse[boost])
            bestHorse = id
        }
    }
    return bestHorse
}

/** Out of feathers is warned at most this often, not on every attack (as Lazy Lord's attack.js chooseHorse). */
const OUT_OF_FEATHERS_WARN_MS = 10 * 60_000
let outOfFeathersWarnedAt = -Infinity

/** HBW and PTT for the cra. A feather with none left rides the coin horse instead of walking. */
function chooseHorse(castle, options) {
    if (options.useFeather) {
        if (resources.pegasusTicket > 0) {
            outOfFeathersWarnedAt = -Infinity
            return { HBW: -1, PTT: 1 }
        }
        const HBW = coinHorse(castle)
        if (Date.now() - outOfFeathersWarnedAt >= OUT_OF_FEATHERS_WARN_MS) {
            outOfFeathersWarnedAt = Date.now()
            console.warn(HBW == -1 ? "outOfFeathers" : "outOfFeathersCoinHorse")
        }
        return { HBW, PTT: 0 }
    }
    if (options.useCoin) {
        const HBW = coinHorse(castle)
        if (HBW == -1)
            console.debug("noStablesCoinHorse")
        return { HBW, PTT: 0 }
    }
    return { HBW: -1, PTT: 0 }
}

const SUPPORT_TOOL_SLOTS = 3
const COURTYARD_SLOTS = 8
/** The target level each slot of a wave side opens at, one entry per slot. */
const WAVE_SLOT_LEVELS = { flankTools: [0, 37], flankUnits: [0, 13], frontTools: [0, 11, 37], frontUnits: [0, 0, 13, 13, 26, 26] }

/**
 * Builds the `cra` for one attack with empty wave slots for the plugin to fill.
 * `supportTools` are up to 3 offence support tool wodIDs for `AST`, and
 * `courtyard` is up to 8 `[wodID, amount]` slots for the courtyard wave `RW`.
 */
function getAttackInfo(kid, castle, AI, commander, level, waves, options, additionalWaves, { supportTools = [], courtyard = [] } = {}) {
    const attackTarget = {
        SX: castle.areaInfo.x,
        SY: castle.areaInfo.y,
        TX: AI.x,
        TY: AI.y,
        KID: kid,
        LID: commander.lordID,
        WT: 0,
        HBW: -1,
        BPC: 0,
        ATT: 0,
        AV: 0,
        LP: 0,
        FC: 0,
        PTT: 0,
        SD: 0,
        ICA: 0,
        CD: 99,
        A: [],
        BKS: [],
        AST: Array.from({ length: SUPPORT_TOOL_SLOTS }, (_, i) => supportTools[i] ?? -1),
        RW: Array.from({ length: COURTYARD_SLOTS }, (_, i) => [...courtyard[i] ?? [-1, 0]]),
        ASCT: 0
    }

    if (isNaN(waves) || waves <= 0)
        waves = Infinity

    waves = Math.max(Math.min(waves, getMaxWaveCount(playerInfo.level) + (0 | additionalWaves)), 1)

    for (let i = 0; i < waves; i++) {
        const wave = {
            L: {
                T: [],
                U: []
            },
            R: {
                T: [],
                U: []
            },
            M: {
                T: [],
                U: []
            }
        }
        const setupWave = (wallLevelRequirement, row) =>
            wallLevelRequirement.every(e =>
                e <= level ? row.push([-1, 0]) : false)

        setupWave(WAVE_SLOT_LEVELS.flankTools, wave.L.T)
        setupWave(WAVE_SLOT_LEVELS.flankUnits, wave.L.U)
        setupWave(WAVE_SLOT_LEVELS.frontTools, wave.M.T)
        setupWave(WAVE_SLOT_LEVELS.frontUnits, wave.M.U)
        setupWave(WAVE_SLOT_LEVELS.flankTools, wave.R.T)
        setupWave(WAVE_SLOT_LEVELS.flankUnits, wave.R.U)
        attackTarget.A.push(wave)
    }
    Object.assign(attackTarget, chooseHorse(castle, options))
    return attackTarget
}

const metrics = require("../../metrics.js")
const { boxMullerRandom, sleep, pause } = require("../../pacing.js")
const { lognormalDelay } = require("../../timing.js")
const humanize = require("../../config.js").humanize ?? {}

const pluginOptions = botConfig.plugins[require("path").basename(__filename).slice(0, -3)] ?? {}
const attacks = []
let alreadyRunning = false
let attackCount = undefined
let attackThreshold = undefined

if([,""].includes(pluginOptions.attackLimit))
    pluginOptions.attackLimit = 4500

/** The game sends no more than this many attacks for an account in any 24 hours, so no setting may ask for more. */
const GAME_DAILY_ATTACKS = 4500
/**
 * The attacks the account may send today: the player's limit (or, with none, the game's ACTH), never above the game's hard
 * limit. ACTH's exact meaning is unconfirmed, so it does not undercut a limit the player set.
 */
const dailyLimit = () => Math.min(Number(pluginOptions.attackLimit || attackThreshold) || GAME_DAILY_ATTACKS, GAME_DAILY_ATTACKS)

/**
 * Today's count is the game's own (`gai`, sent at login) plus every attack the game accepted since, and starts again at
 * zero on a new UTC day. Where the game's own day ends is unconfirmed; the next `gai` corrects the count either way.
 */
const utcDay = time => new Date(time).toISOString().slice(0, 10)
let countDay = utcDay(Date.now())
function startNewDayIfDue(now = Date.now()) {
    const today = utcDay(now)
    if (today == countDay)
        return
    countDay = today
    if (attackCount !== undefined)
        attackCount = 0
}

const { statusReporter, logFor } = require("../../pluginStatus.js")
const reportStatus = statusReporter(__filename)
/** Attacks used today are reported in steps of this many, so the status isn't rewritten after every attack. */
const USAGE_STEP = 50
function reportUsage() {
    const limit = dailyLimit()
    if (attackCount >= limit)
        return reportStatus("waiting", "statusDailyLimitReached", { limit })
    reportStatus("running", "statusAttacksToday", { used: Math.floor(attackCount / USAGE_STEP) * USAGE_STEP, limit })
}

xtHandler.on("gai", obj => {
    startNewDayIfDue()
    if (!Number.isFinite(Number(obj.AC)))
        return
    attackCount = Number(obj.AC)
    attackThreshold = obj.ACTH
    if (!botConfig.externalEvent)
        reportUsage()
})
// Without this the count moved only at login, so the daily limit was overshot or never released (Lazy Lord's attack.js).
xtHandler.on("cra", (_, result) => {
    if (Number(result) != 0)
        return
    startNewDayIfDue()
    attackCount = (attackCount ?? 0) + 1
    if (!botConfig.externalEvent && attackCount % USAGE_STEP == 0)
        reportUsage()
})
let announced = false

/** The longest the attacks wait at a limit or after a refusal before they try again: the operator's rule of 2026-12-27. */
const MAX_RETRY_MS = 3 * 60_000
/** The hour's share of MAX_RETRY_MS is a limit too, so the hour is never used up early and no rest passes MAX_RETRY_MS. */
const limits = (tenMinutes, hour) => [
    { most: Math.floor(hour * MAX_RETRY_MS / (60 * 60_000)), windowMs: MAX_RETRY_MS },
    { most: tenMinutes, windowMs: 10 * 60_000 },
    { most: hour, windowMs: 60 * 60_000 },
]
/**
 * Every attack plugin of an account shares these limits on cra sent, refused ones included: at most `most` in any
 * `windowMs`. The one account the game banned (2026-12-19) had sent 80 in its busiest 10 minutes and 296 in its busiest
 * hour; no account that stayed under 44 and 193 was banned. The operator set 90 and 540 on 2026-12-26, more than the
 * banned account sent, on condition that refusals slow the attacks down (`slowDown`).
 */
const CRA_LIMITS = limits(90, 540)
/**
 * The limits for SLOW_MS after the game showed it minds the pace. The operator set 40 and 240 on 2026-12-27 for shorter
 * rests. No account that stayed under 44 in 10 minutes was banned, but 240 an hour is above the 193 known to be safe.
 */
const SLOW_CRA_LIMITS = limits(40, 240)
const SLOW_MS = 2 * 60 * 60_000
const LONGEST_WINDOW_MS = Math.max(...CRA_LIMITS.map(l => l.windowMs))
const memory = pluginMemory(__filename)
/** When each cra of the last LONGEST_WINDOW_MS was sent, oldest first. Kept across runs, or a restart would hand out the limits again. */
const recentCras = keptCras(memory.get("sentAt"))
function keptCras(sentAt, now = Date.now()) {
    return Array.isArray(sentAt) ? sentAt.filter(t => Number.isFinite(t) && t > now - LONGEST_WINDOW_MS && t <= now) : []
}
/** Until when SLOW_CRA_LIMITS hold. Kept across runs, or a restart would end them. */
let slowUntil = keptSlowUntil(memory.get("slowUntil"))
function keptSlowUntil(until, now = Date.now()) {
    return Number.isFinite(until) && until <= now + SLOW_MS ? until : 0
}
const craLimits = now => now < slowUntil ? SLOW_CRA_LIMITS : CRA_LIMITS
/** Holds the attacks to SLOW_CRA_LIMITS for SLOW_MS from now, for `reason`, the refusal that called for it. */
function slowDown(reason) {
    slowUntil = Date.now() + SLOW_MS
    memory.set("slowUntil", slowUntil)
    metrics.count("bot_attack_slowdowns_total", { reason })
}
/** This many cra refused within REFUSAL_WINDOW_MS, whatever the reason, slow the attacks down. */
const REFUSALS_TO_SLOW = 5
const REFUSAL_WINDOW_MS = 10 * 60_000
const refusals = []
function noteRefusal() {
    const now = Date.now()
    refusals.push(now)
    while (refusals[0] <= now - REFUSAL_WINDOW_MS)
        refusals.shift()
    if (refusals.length < REFUSALS_TO_SLOW)
        return
    refusals.length = 0
    slowDown("REPEATED")
}
/**
 * How long the next cra must wait so no window of the limits that hold now has more than its `most`. The attacks sent
 * before the last refusal that slowed the pace count only in the shortest window: the faster pace allowed them, and
 * counted against the slower hour they made the bot rest for half an hour.
 */
function craLimitWaitMs(now = Date.now()) {
    while (recentCras.length > 0 && recentCras[0] <= now - LONGEST_WINDOW_MS)
        recentCras.shift()
    const slowedAt = now < slowUntil ? slowUntil - SLOW_MS : 0
    return Math.max(0, ...craLimits(now).map(({ most, windowMs }) => {
        const from = windowMs == MAX_RETRY_MS ? now - windowMs : Math.max(now - windowMs, slowedAt)
        const inWindow = recentCras.filter(t => t > from)
        return inWindow.length < most ? 0 : inWindow[inWindow.length - most] + windowMs - now
    }))
}

/**
 * What the account's own limits leave: the attacks counted today against the daily limit (`used` is undefined until
 * the game has said), and whether the limits every attack plugin shares hold the next attack back.
 */
function accountLimits() {
    const now = Date.now()
    startNewDayIfDue(now)
    return {
        used: botConfig.externalEvent ? undefined : attackCount,
        limit: dailyLimit(),
        resting: craLimitWaitMs(now) > 0,
    }
}

/** How often a plugin stopped by the account's daily limit asks again. The limit rolls over 24 hours, so room returns gradually. */
const DAILY_LIMIT_RECHECK_MS = 5 * 60_000
/** For a plugin whose attack was refused with ATTACK_LIMIT_REACHED: reports the wait, then sleeps before it tries again. */
async function waitOutDailyLimit(reportStatus) {
    reportStatus("waiting", "statusTowersLimitAccount", { cap: dailyLimit(), minutes: DAILY_LIMIT_RECHECK_MS / 60_000 })
    await sleep(DAILY_LIMIT_RECHECK_MS)
    metrics.count("bot_attack_idle_seconds_total", { cause: "daily_cap" }, DAILY_LIMIT_RECHECK_MS / 1000)
}

const err = require("../../err.json")

/**
 * The same error again from one plugin makes that plugin wait this much longer before its next attack, the longest
 * from then on, and a success clears it. The other plugins go on meanwhile. Before, any 3 refusals from any plugin
 * paused every plugin (Lazy Lord's attack.js REPEATED_ERROR_WAITS_MS).
 */
const REPEATED_ERROR_WAITS_MS = [30, 60, 120, 180].map(seconds => seconds * 1000)
/** Thrown before anything is sent to the game, so they need neither a gap nor a wait. */
const LOCAL_ERRORS = new Set(["NO_MORE_TROOPS", "NOT_ENOUGH_TOOLS", "CASTLE_LOCKED", "LORD_TAKEN"])
/** Plugin -> its last error, how often it came in a row, and when the plugin may attack again. */
const pluginErrors = new Map()

function noteError(plugin, error) {
    const last = pluginErrors.get(plugin)
    const count = last?.error === error ? last.count + 1 : 0
    const wait = count > 0 ? REPEATED_ERROR_WAITS_MS[Math.min(count, REPEATED_ERROR_WAITS_MS.length) - 1] : 0
    pluginErrors.set(plugin, { error, count, until: Date.now() + wait })
    if (wait > 0)
        console.log("attackErrorRepeated", String(error), wait / 1000, " · ", require("node:path").basename(plugin, ".js"))
}

/**
 * CANT_START_NEW_ARMIES is the game refusing the account any new army, so every plugin waits this long. Lazy Lord saw
 * it after attacks 1.5 s apart, and the game held the account about 30 minutes. A game that still refuses then gets one
 * attack per pause, at the slower limits.
 */
const NEW_ARMIES_PAUSE_MS = MAX_RETRY_MS
let pausedUntil = 0
/**
 * LORD_IS_USED is the game refusing a commander the bot had as home. The game's attack screen offers only free
 * commanders, so a player never gets it; the banned account had 100 in an hour, every other account none. This many
 * within BUSY_REFUSAL_WINDOW_MS pause every plugin for BUSY_REFUSAL_PAUSE_MS while the marches are read again.
 */
const BUSY_REFUSALS_TO_PAUSE = 3
const BUSY_REFUSAL_WINDOW_MS = 10 * 60_000
const BUSY_REFUSAL_PAUSE_MS = 10 * 60_000
const busyRefusals = []
function noteBusyRefusal() {
    const now = Date.now()
    busyRefusals.push(now)
    while (busyRefusals[0] <= now - BUSY_REFUSAL_WINDOW_MS)
        busyRefusals.shift()
    if (busyRefusals.length < BUSY_REFUSALS_TO_PAUSE)
        return
    busyRefusals.length = 0
    pausedUntil = Math.max(pausedUntil, now + BUSY_REFUSAL_PAUSE_MS)
    slowDown("LORD_IS_USED")
    metrics.count("bot_attack_pauses_total", { reason: "LORD_IS_USED" })
    console.warn("attacksPaused", BUSY_REFUSAL_PAUSE_MS / 60_000, "attacksPausedMinutes", "LORD_IS_USED")
}

/**
 * The attack delay runs from one cra to the next, whatever the attacks did in between: sendAttack waits for `nextCraAt`
 * just before it sends and sets it again right after, so the time an attack spends in its dialog or its target search
 * counts toward the gap instead of adding to it.
 */
let nextCraAt = 0
let lastCraAt = 0
/** One gap between two cra, drawn from the player's delay and its randomization. */
function sampleGapMs() {
    const baseDelay = parseFloat(pluginOptions.attackDelaySeconds)
    const variance = parseFloat(pluginOptions.attackDelayRandomizationSeconds)
    return (humanize.lognormal_delays ? lognormalDelay : boxMullerRandom)(baseDelay * 1000, (baseDelay + variance) * 1000)
}
async function waitForCraSlot(soonerMs = 0) {
    const waitLeft = () => Math.max(nextCraAt - soonerMs - Date.now(), craLimitWaitMs())
    for (let waitMs = waitLeft(); waitMs > 0; waitMs = waitLeft()) {
        const restMs = craLimitWaitMs()
        if (restMs >= REST_TO_TELL_MS)
            tellRest(restMs)
        await sleep(waitMs)
        if (restMs >= REST_TO_TELL_MS && !botConfig.externalEvent)
            reportUsage()
    }
}

/** A rest at the shared limits shorter than this looks like any gap between attacks. */
const REST_TO_TELL_MS = 60_000
/** Says how long the attacks rest: a silent rest of up to an hour looked like a bot that hangs, and players restarted it. */
function tellRest(restMs) {
    const minutes = Math.ceil(restMs / 60_000)
    console.log("attacksRest", minutes)
    reportStatus("waiting", "statusAttacksRest", { minutes })
    metrics.count("bot_attack_idle_seconds_total", { cause: "shared_limit" }, restMs / 1000)
}
function noteCra() {
    lastCraAt = Date.now()
    const gap = sampleGapMs()
    nextCraAt = lastCraAt + gap
    console.debug("attackDelayAttack", gap)
}

let turnRejected = false
xtHandler.on("cra", (_, result) => {
    if (Number(result) != 0)
        turnRejected = true
})

/** What a turn in the queue returns when its attack stepped out of the queue to wait (see `outsideQueue`). */
const STEPPED_OUT = Symbol("stepped out")
/** The same, when the turn has sent the game nothing the next attack must keep a gap to. */
const STEPPED_OUT_UNSENT = Symbol("stepped out unsent")

/**
 * Runs `callback(turn)` in the account's shared attack queue, one attack at a time with a gap between them. `plugin`
 * names the caller, whose repeated errors make it alone wait longer (see REPEATED_ERROR_WAITS_MS).
 *
 * `turn.outsideQueue(wait)` runs a slow wait, such as spies travelling, outside the queue: the other attacks go on
 * meanwhile, and this one carries on at the front of the queue once `wait` settles (Lazy Lord's attack.js
 * outsideQueue). The next attack's turn starts an attack delay later, or at once with `unsent`, for a turn that sent
 * nothing yet. The gap between two `cra` holds either way (`nextCraAt`).
 */
const waitToAttack = (callback, plugin = "attack") => new Promise(async (resolve, reject) => {
    startNewDayIfDue()
    if(!botConfig.externalEvent && attackCount >= dailyLimit()) {
        if(!announced) {
            announced = true
            console.log("maxAttacksReached")
        }
        metrics.count("bot_attacks_total", { result: "limit_reached", kingdom: "all" })
        return reject("ATTACK_LIMIT_REACHED")
    }
    announced = false

    const until = pluginErrors.get(plugin)?.until ?? 0
    if (until > Date.now()) {
        const waitMs = until - Date.now()
        await sleep(waitMs)
        metrics.count("bot_attack_idle_seconds_total", { cause: "repeated_error" }, waitMs / 1000)
    }

    const queuedAt = Date.now()
    let attack, steppedOut
    /** Settles with the attack's outcome, or STEPPED_OUT or STEPPED_OUT_UNSENT when it leaves the queue to wait first. */
    const turnOver = () => Promise.race([attack, new Promise(step => steppedOut = step)])
    const turn = {
        async outsideQueue(wait, { unsent = false } = {}) {
            steppedOut(unsent ? STEPPED_OUT_UNSENT : STEPPED_OUT)
            try {
                return await wait()
            } finally {
                await new Promise(carryOn => {
                    attacks.unshift({ plugin, run: () => (carryOn(), turnOver()) })
                    runAs(undefined, runQueue)
                })
            }
        },
    }
    attacks.push({
        plugin,
        run: () => {
            metrics.observe("bot_attack_queue_wait_seconds", {}, (Date.now() - queuedAt) / 1000)
            attack = runAs(plugin, () => Promise.resolve().then(() => callback(turn)))
            resolve(attack)
            return turnOver()
        },
    })
    runAs(undefined, runQueue)
})

async function runQueue() {
    if (alreadyRunning)
        return
    alreadyRunning = true
    while (attacks.length > 0) {
        if (Date.now() < pausedUntil) {
            const pausedMs = pausedUntil - Date.now()
            await sleep(pausedMs)
            metrics.count("bot_attack_idle_seconds_total", { cause: "refusal_pause" }, pausedMs / 1000)
            await resyncUnits()
            continue
        }
        const job = attacks.shift()
        turnRejected = false
        let ret, error
        try {
            ret = await job.run()
        } catch (e) {
            error = e ?? "UNKNOWN"
        } finally {
            releaseHeldBack()
        }
        if (ret === STEPPED_OUT) {
            await sleep(sampleGapMs())
            continue
        }
        if (ret === STEPPED_OUT_UNSENT)
            continue
        if (error === undefined && ret) {
            pluginErrors.delete(job.plugin)
            endShortage(job.plugin)
        }
        if (LOCAL_ERRORS.has(error) || (error === undefined && !ret && !turnRejected))
            continue
        if (error !== undefined)
            noteError(job.plugin, error)
        if (error == "LORD_IS_USED")
            noteBusyRefusal()
        if (error == "CANT_START_NEW_ARMIES") {
            pausedUntil = Date.now() + NEW_ARMIES_PAUSE_MS
            slowDown(error)
            metrics.count("bot_attack_pauses_total", { reason: error })
            console.warn("attacksPaused", NEW_ARMIES_PAUSE_MS / 60_000, "attacksPausedMinutes", error)
        }

        if (turnRejected || error !== undefined)
            nextCraAt = Math.max(nextCraAt, lastCraAt + 2 * sampleGapMs())
    }
    alreadyRunning = false
}

/** Out of troops: waits until `isOurReturn` picks a march coming home, or this long at most, so troops recruited meanwhile are used too. */
const TROOPS_RECHECK_MS = MAX_RETRY_MS
/**
 * Resolves when a march `isOurReturn` accepts comes home, or after `timeout`. Before, a plugin out of troops waited for
 * a return with no timeout, and with no army out it waited for ever (Lazy Lord's attack.js waitForTroops).
 */
function waitForTroops(isOurReturn, timeout = TROOPS_RECHECK_MS) {
    return new Promise(resolve => {
        const onReturn = movement => {
            if (isOurReturn(movement))
                done()
        }
        const done = () => {
            clearTimeout(timer)
            movementEvents.off("return", onReturn)
            resolve()
        }
        const timer = setTimeout(done, timeout)
        timer.unref?.()
        movementEvents.on("return", onReturn)
    })
}

/**
 * The plugin in `filename` found too few troops in `castle`: waits for an army of that castle to come home, or `timeout`.
 * The log and the plugin's status say so, and what `plan`, the wave plan sent, lacked.
 * A shortage that lasts is told to the owner.
 */
function waitForCastleTroops(castle, filename, plan, timeout) {
    const missing = missingFor(plan)
    noteShortage(filename, castle, missing)
    sayPlanShort(filename, castle, missing)
    if (missing.length > 0)
        statusReporter(filename)("waiting", "statusCampPlanShort", { castle: castleName(castle), items: namesOf(missing).join(", ") })
    else {
        if (shortageIsNews(filename, castle))
            logFor(filename, "campShortOfTroops")
        statusReporter(filename)("waiting", "statusTowersNoTroops", { castle: castleName(castle) })
    }
    return waitForTroops(movement => movement.kingdomID == castle.kingdomID && movement.targetAttack.extraData[0] == castle.id, timeout)
}

/**
 * The plugin in `filename` was refused with CASTLE_LOCKED: waits until Auto Station unlocks `castle`, or `timeout`, so
 * that an event plugin still notices the end of its event. Call it with the commander freed: Auto Station may need it.
 */
async function waitForCastleUnlock(castle, filename, timeout = TROOPS_RECHECK_MS) {
    statusReporter(filename)("waiting", "statusStationHoldsAttacks", { castle: castleName(castle) })
    let timer
    const timedOut = new Promise(resolve => {
        timer = setTimeout(resolve, timeout)
        timer.unref?.()
    })
    await Promise.race([castleUnlocked(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y), timedOut])
    clearTimeout(timer)
}

/** Fetches the castle list so local unit counts match the server's again. */
async function resyncUnits() {
    const snapshot = waitForResult("dcl", 1000 * 10)
    await sendXT("dcl", JSON.stringify({ CD: 1 }))
    await snapshot.catch(() => {})
}

/** The script that called sendAttack, which logs the attack once it is sent: the feed links the attack to that line. */
const callerFile = () => getCallSites(4).map(site => site.scriptName).find(file => file && file != __filename) ?? __filename

const slotTotal = slots => (slots ?? []).reduce((n, slot) => n + (Number(slot?.[1]) || 0), 0)
const attackShape = attackInfo => ({
    waves: (attackInfo.A ?? []).map(wave => Object.fromEntries(["L", "M", "R"].map(side =>
        [side, { units: slotTotal(wave[side]?.U), tools: slotTotal(wave[side]?.T) }]))),
    courtyard: slotTotal(attackInfo.RW),
})

/**
 * What the client sends while a player sets an attack up, after the attack screen (openAttackScreen): `gas` as the
 * army screen loads, and `gdi` when the travel dialog opens. Nothing here waits for a reply; gamePresets.js keeps the
 * presets `gas` lists.
 */
async function openAttackDialog() {
    await pause(300, 900)
    await sendXT("gas", JSON.stringify({}))
    await pause(1000, 2500)
    await sendXT("gdi", JSON.stringify({ PID: playerInfo.playerID }))
    await pause(500, 1500)
}

/**
 * The request the client sends when the player opens the attack screen on a target of `areaType`. Fortresses have
 * their own, and a storm resource island's names no source castle, so it has none (Lazy Lord's attack.js
 * attackScreenCommand; medium confidence, their code only). A player's main castle (type 1) sends `aci`, as the client
 * does (live trace of 29 Nov 2026, docs/protocol/pvp.md). An outpost or kingdom castle is unconfirmed and keeps `adi`.
 */
const screenCommand = areaType => areaType == 11 ? "abi" : areaType == 17 || areaType == 1 ? "aci" : areaType == 24 ? undefined : "adi"

/**
 * Throws "CASTLE_LOCKED" for a castle Auto Station has locked. Asked before anything is sent: a plugin that opened the
 * attack screen first and was refused at the send tried again at once, 2 to 3 screens a second (30 Dec 2026).
 */
function refuseLocked(kingdomID, x, y) {
    if (isCastleLocked(kingdomID, x, y))
        throwLocked(kingdomID)
}
function throwLocked(kingdomID) {
    metrics.count("bot_attacks_total", { result: "castle_locked", kingdom: String(kingdomID) })
    throw "CASTLE_LOCKED"
}

/** The seconds per tile of the last marches sent in each kingdom. Horses and commanders differ, so a trip is a range. */
const paces = new Map()
const PACES_KEPT = 20
function learnPace(kingdomID, from, to, seconds) {
    const pace = seconds / marchDistance(from, to)
    if (pace > 0 && Number.isFinite(pace))
        paces.set(Number(kingdomID), [...paces.get(Number(kingdomID)) ?? [], pace].slice(-PACES_KEPT))
}
/** Throws "CASTLE_LOCKED" for an attack that would come home while the castle's troops are out and an enemy lands. */
function refuseBadReturn(kingdomID, from, to) {
    const known = paces.get(Number(kingdomID))
    const roundTrip = pace => Date.now() + 2 * pace * marchDistance(from, to) * 1000
    const trip = known && { soonest: roundTrip(Math.min(...known)), latest: roundTrip(Math.max(...known)) }
    if (refusesReturn(kingdomID, from.x, from.y, trip))
        throwLocked(kingdomID)
}

/**
 * The first step of an attack's turn, before it looks at a target or spends a skip or a dethrone on it. With `target`
 * it also refuses one whose army would come home at a bad time.
 */
function refuseLockedCastle(castle, target) {
    refuseLocked(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y)
    if (target)
        refuseBadReturn(castle.kingdomID, castle.areaInfo, target)
}

/** How often the source castle's troops had moved out when each commander's attack was planned. */
const plannedAt = new Map()
/** Before planning: the plan counts from the troops at home now, without those Auto Station keeps there. */
function startPlan(castle, commander) {
    if (!castle?.areaInfo)
        return
    plannedAt.set(Number(commander?.lordID), movesOf(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y))
    holdBack(castle)
}
/** Asked at the send, when the planned troops are already off the unit count, so what is left there says nothing. */
function refuseStalePlan(kingdomID, { SX, SY, LID }, x, y) {
    if (isMoving(kingdomID, SX, SY) || (plannedAt.get(Number(LID)) ?? movesOf(kingdomID, SX, SY)) != movesOf(kingdomID, SX, SY))
        throwLocked(kingdomID)
    refuseBadReturn(kingdomID, { x: SX, y: SY }, { x, y })
}

/**
 * Opens the attack screen from `castle` on `areaInfo`, as the client does before every attack, and reads what the
 * server says there: the castle's troops and tools (`gui.I`), the target as it is now (`gaa.AI`), and each commander's
 * bonuses for this castle and target (`gli.C` plus `AE`). The castle's unit count and the target's extraData are
 * replaced in place. Our own count lags after an attack leaves, and an army built on it is refused with MISSING_UNITS.
 *
 * Returns the commander as the server sees it, or `commander` when the reply has no data for it. Throws
 * "ATTACK_SCREEN_REFUSED" when the game refuses the screen, which means the target is not ready, and "TIMED_OUT" when
 * it does not answer. Throws "CASTLE_LOCKED", sending nothing, as sendAttack does. A dry run opens no screen.
 */
async function openAttackScreen(castle, areaInfo, kingdomID, commander, { dryRun } = {}) {
    if (castle?.areaInfo)
        refuseLockedCastle(castle, areaInfo)
    const screen = dryRun ? undefined : await readAttackScreen(castle, areaInfo, kingdomID)
    startPlan(castle, commander)
    return screen ? commanderOnScreen(screen, commander) : commander
}

/** The attack screen's reply, with the castle's units and the target's extraData updated from it, or undefined where there is no screen. */
async function readAttackScreen(castle, areaInfo, kingdomID) {
    const command = screenCommand(Number(areaInfo?.type))
    if (!command || !castle?.areaInfo)
        return undefined
    // Spies may have travelled for minutes since the turn began.
    refuseLocked(kingdomID, castle.areaInfo.x, castle.areaInfo.y)
    await sendXT(command, JSON.stringify({ SX: castle.areaInfo.x, SY: castle.areaInfo.y, TX: areaInfo.x, TY: areaInfo.y, KID: kingdomID }))
    const [screen, result] = await waitForResult(command, 1000 * 10, (obj, result) =>
        result != 0 || (obj.gaa?.AI?.[1] == areaInfo.x && obj.gaa?.AI?.[2] == areaInfo.y), Object.values(err))
    if (result != 0) {
        const reason = err[result] ?? String(result)
        metrics.count("bot_attack_screen_refusals_total", { reason })
        // COOLING_DOWN is another player's hit landing between the look and the screen, which a person can lose too.
        ;(reason == "COOLING_DOWN" ? console.debug : console.warn)("attackScreenRefused", reason, `${areaInfo.x}:${areaInfo.y}`)
        throw "ATTACK_SCREEN_REFUSED"
    }
    if (Array.isArray(screen.gui?.I) && Number(screen.SCID) == Number(castle.id))
        Object.assign(castle, new ClassTypes.UnitInventory(screen.gui))
    if (Array.isArray(screen.gaa?.AI) && screen.gaa.AI.length > 3)
        Object.assign(areaInfo, { extraData: screen.gaa.AI.slice(3), timeSinceRequest: Date.now() })
    return screen
}

function commanderOnScreen(screen, commander) {
    const raw = screen.gli?.C?.find?.(lord => Number(lord.ID) == Number(commander.lordID))
    if (!raw)
        return commander
    try {
        return new ClassTypes.Lord(Array.isArray(screen.AE) ? { ...raw, AE: screen.AE } : raw)
    } catch (e) {
        console.debug("attackScreenCommanderUnread", e)
        return commander
    }
}

/** Spies on a try: all the castle has, at 100 % accuracy, as the game's spy screen sends them (from Lazy Lord's source). */
const SPY_ACCURACY = 100
/** Spy trips without a report before the attack gives up for now with NO_SPY_REPORT. */
const SPY_TRIES = 10
/** The longest the bot waits for spies to land, whatever their trip says. */
const MAX_SPY_TRIP_MS = 15 * 60_000
/** How long a plugin waits after NO_SPY_REPORT before it tries the target again. */
const NO_SPY_REPORT_WAIT_MS = 10 * 60_000

/** `csm`'s horse: a feather only when the plugin rides one and one is left, else the coin horse spies run fastest on when it rides any. */
function spyHorse(castle, horse) {
    if (horse.useFeather && resources.pegasusTicket > 0)
        return { HBW: -1, PTT: 1 }
    return { HBW: horse.useFeather || horse.useCoin ? coinHorse(castle, "spyBoost") : -1, PTT: 0 }
}

/** Sends every spy the castle has to the target (`ssi` for the count, then `csm`). Returns the trip in ms, or throws NO_SPY_REPORT. */
async function sendSpies(castle, areaInfo, kingdomID, horse) {
    const where = `${areaInfo.x}:${areaInfo.y}`
    const [look, looked] = await lookTurn(async () => {
        await sendXT("ssi", JSON.stringify({ TX: areaInfo.x, TY: areaInfo.y, KID: kingdomID }))
        return await waitForResult("ssi", 1000 * 10, (obj, result) => result != 0 || (obj.TX == areaInfo.x && obj.TY == areaInfo.y), Object.values(err))
            .catch(timedOut => [{}, timedOut])
    })
    if (looked != 0) {
        console.warn("spyWaveRefused", where, " ", err[looked] ?? String(looked))
        throw "NO_SPY_REPORT"
    }
    const spies = Number(look.AS)
    if (!(spies > 0)) {
        console.warn("spyWaveNoSpies", where)
        throw "NO_SPY_REPORT"
    }
    await sendXT("csm", JSON.stringify({ SID: castle.id, TX: areaInfo.x, TY: areaInfo.y, SC: spies, ST: 0, SE: SPY_ACCURACY, ...spyHorse(castle, horse), KID: kingdomID, SD: 0 }))
    const trip = movement => movement?.TA?.[1] == areaInfo.x && movement?.TA?.[2] == areaInfo.y
    const [reply, result] = await waitForResult("csm", 1000 * 10, (obj, result) => result != 0 || trip(obj.A?.M ?? obj.AAM?.M ?? obj.M), Object.values(err))
    if (result != 0) {
        const reason = err[result] ?? String(result)
        if (reason == "NOT_ENOUGH_CURRENCY1")
            throw reason
        if (reason == "NOT_ENOUGH_SPIES")
            console.warn("spyWaveNoSpies", where)
        else
            console.warn("spyWaveRefused", where, " ", reason)
        throw "NO_SPY_REPORT"
    }
    const movement = reply.A?.M ?? reply.AAM?.M ?? reply.M
    return Math.max(0, (Number(movement?.TT) || 60) - (Number(movement?.PT) || 0)) * 1000
}

const hasSpyReport = spy => Array.isArray(spy) && spy.slice(0, 3).some(side => side?.length > 0)

/**
 * Spies `areaInfo` from `castle` for an attack whose wave 1 is filled from the report, as Lazy Lord's attack.js does:
 * every spy goes, the queue goes on while they travel (`turn.outsideQueue`), and once they land the attack screen is
 * opened again to read the report (`S`) and the target's bonuses (`B.AIE`). Spies go again while the screen shows no
 * report. `horse` is the plugin's `{ useFeather, useCoin }`. With `reuseReport` the screen is opened first, and a report
 * it already shows is used with no spies sent.
 *
 * Returns `{ lord, report }`: the commander as the reopened screen gives it, and what `spyWave` plans from. Throws
 * NO_SPY_REPORT with no spies or after SPY_TRIES trips without a report, NOT_ENOUGH_CURRENCY1 when the horse can't be
 * paid, and what the attack screen throws. A dry run sends nothing and plans against the target's map entry alone.
 */
async function spyTarget(turn, { castle, areaInfo, kingdomID, commander, horse, dryRun, reuseReport }) {
    const target = { kingdom: kingdomID, areaType: Number(areaInfo.type) }
    const reportOf = (spy, targetEffects) => ({ spy, targetEffects, structure: structureOf(areaInfo.type, areaInfo.extraData), target })
    if (dryRun) {
        console.log("dryRunSpy", JSON.stringify({ SID: castle.id, TX: areaInfo.x, TY: areaInfo.y, SE: SPY_ACCURACY, ...spyHorse(castle, horse), KID: kingdomID }))
        return { lord: commander, report: reportOf([], []) }
    }
    const readReport = async () => {
        const screen = await readAttackScreen(castle, areaInfo, kingdomID)
        startPlan(castle, commander)
        return hasSpyReport(screen?.S)
            ? { lord: commanderOnScreen(screen, commander), report: reportOf(screen.S, screen.B?.AIE ?? []) }
            : undefined
    }
    const standing = reuseReport && await readReport()
    if (standing)
        return standing
    for (let tries = 1; tries <= SPY_TRIES; tries++) {
        refuseLocked(kingdomID, castle.areaInfo.x, castle.areaInfo.y)
        const trip = await sendSpies(castle, areaInfo, kingdomID, horse)
        await turn.outsideQueue(() => sleep(Math.min(MAX_SPY_TRIP_MS, trip + 5000 + Math.random() * 5000)))
        const spied = await readReport()
        if (spied)
            return spied
        console.debug("spyWaveRetry", `${areaInfo.x}:${areaInfo.y}`)
    }
    console.warn("spyWaveGaveUp", `${areaInfo.x}:${areaInfo.y}`)
    throw "NO_SPY_REPORT"
}

/** How many tool and troop slots each side of a wave has at a target's level, as `getAttackInfo` opens them. */
const slotsAt = (levels, level) => levels.filter(needed => needed <= level).length

/**
 * Plans wave 1 from a spy `report` (spyTarget) and takes its troops and tools out of `inventory` at once, so they go
 * to wave 1 before the plugin builds its other waves. `level` is the target's and `effects` the commander's bonuses
 * against it. Call `place(attackInfo)` once the plugin has built the attack: the plugin's own wave 1 goes back to
 * `inventory` and the plan takes its place. `moat` and `lastResort` go to
 * planSpyWave. `order` is the plugin's own order for the tools (planSpyWave). It gives way
 * to the game's order where it would leave more of any defence standing.
 *
 * Throws NOT_ENOUGH_TOOLS, taking nothing, when the castle's tools leave a wall or gate standing, and NO_MORE_TROOPS
 * with no ranged troop.
 */
function spyWave(report, { inventory, level, effects = {}, ranged = true, moat, lastResort, order }) {
    const planWith = order => planSpyWave({
        ...report, effects, inventory, ranged, moat, lastResort, order,
        room: {
            flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
            flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level),
        },
        slots: { flankTools: slotsAt(WAVE_SLOT_LEVELS.flankTools, level), frontTools: slotsAt(WAVE_SLOT_LEVELS.frontTools, level) },
        unitInfo: id => unitRows.find(row => row.wodID == id),
    })
    const strongest = planWith()
    const ordered = order && planWith(order)
    const wave = ordered && !leavesMore(ordered, strongest) ? ordered : strongest
    const sides = Object.entries(wave)
    if (wallOrGateLeft(wave)) {
        console.warn("spyWaveToolsShort", JSON.stringify(Object.fromEntries(sides.map(([side, { uncancelled }]) => [side, uncancelled]))))
        throw "NOT_ENOUGH_TOOLS"
    }
    if (sides.every(([, { troop }]) => !troop))
        throw "NO_MORE_TROOPS"
    const picks = side => [...side.tools, ...side.troop ? [side.troop] : []]
    for (const [, side] of sides)
        for (const { unit, amount } of picks(side))
            unit.amount -= amount
    console.debug("spyWavePlanned", JSON.stringify(Object.fromEntries(sides.map(([key, side]) => [key, picks(side).map(({ unit, amount }) => [unit.unitInfo.wodID, amount])]))))
    return {
        place(attackInfo) {
            const first = attackInfo.A[0]
            for (const [key, side] of sides) {
                for (const slot of [...first[key].T, ...first[key].U]) {
                    const unit = slot[0] != -1 && inventory.find(owned => owned.unitInfo.wodID == slot[0])
                    if (unit)
                        unit.amount += slot[1]
                    slot[0] = -1
                    slot[1] = 0
                }
                side.tools.forEach(({ unit, amount }, i) => first[key].T[i] = [unit.unitInfo.wodID, amount])
                if (side.troop)
                    first[key].U[0] = [side.troop.unit.unitInfo.wodID, side.troop.amount]
            }
        },
    }
}

const attackRoom = createAttackRoom({ limits: memory.get("room"), save: limits => memory.set("room", limits) })

/** Watches `sne` for the plugin's reports, started by the plugin's first attack that asks for deletion. */
let reportCleanup

/**
 * Sends one attack and waits for its reply. After a rejection or a timeout it
 * waits for a fresh castle list before returning, so the next attack in the
 * queue never builds on unit counts the server has already contradicted.
 * Throws the server's error name, as plugins expect.
 *
 * With `context.dryRun` it logs the `cra` instead, sends nothing and returns
 * `{ dryRun: true }`. No march will free the commander, so the caller must.
 *
 * Throws "CASTLE_LOCKED", sending nothing, while Auto Station is moving the
 * source castle's troops out (castleLock.js).
 *
 * Throws "LORD_TAKEN", sending nothing, when Auto Station took the attack's
 * commander for a castle under attack. The caller frees it as after any error
 * and asks for another.
 *
 * An attack refused as too many goes again smaller in the same turn, and the size the game takes is kept for the next
 * ones like it (attackRoom.js). Only when no smaller size is taken does the refusal reach the plugin.
 *
 * With `context.deleteReports` the plugin's own report of this attack is deleted when it comes in won (reportCleanup.js).
 *
 * `context.beforeSend()` runs once the attack gap is over, just before the commander is committed and the `cra` goes
 * out. It may wait outside the queue (`turn.outsideQueue`); the `cra` then waits for the gap again. When it resolves to
 * false nothing is sent and sendAttack resolves to undefined, as for no attack this turn.
 */
async function sendAttack(attackInfo, kingdomID, x, y, { dryRun, deleteReports, beforeSend, soonerMs, ...context } = {}) {
    const caller = callerFile()
    const kingdom = String(kingdomID)
    refuseStalePlan(kingdomID, attackInfo, x, y)
    const target = { kingdom, level: context.level }
    attackRoom.fit(attackInfo, target)
    if (dryRun) {
        await waitForCraSlot()
        console.log("dryRunAttack", JSON.stringify(attackInfo))
        noteCra()
        return { dryRun: true }
    }
    if (humanize.attack_dialog)
        await openAttackDialog()
    let obj
    for (let tries = 0; ; tries++) {
        await waitForCraSlot(soonerMs)
        if (beforeSend && !await beforeSend())
            return undefined
        // beforeSend may have waited outside the queue while other attacks took the gap.
        await waitForCraSlot(soonerMs)
        // Auto Station may have locked the castle while the attack waited for its gap, up to an hour at the shared limits.
        refuseStalePlan(kingdomID, attackInfo, x, y)
        if (!commitSend(attackInfo.LID)) {
            metrics.count("bot_attacks_total", { result: "lord_taken", kingdom })
            throw "LORD_TAKEN"
        }
        await sendXT("cra", JSON.stringify(attackInfo))
        recentCras.push(Date.now())
        memory.set("sentAt", recentCras)
        noteCra()
        let result
        try {
            // The game pushes a `cra` reply for each attack an advisor repeats, also one on this target, so the commander counts.
            [obj, result] = await waitForResult("cra", 1000 * 10, (obj, result) =>
                result != 0 || (obj.AAM.M.KID == kingdomID && obj.AAM.M.TA[1] == x && obj.AAM.M.TA[2] == y &&
                    (obj.AAM.UM?.L?.ID ?? attackInfo.LID) == attackInfo.LID))
        } catch (e) {
            metrics.count("bot_attacks_total", { result: "timed_out", kingdom })
            await resyncUnits()
            throw e
        }
        if (result == 0)
            break
        const error = err[result]
        metrics.count("bot_attacks_total", { result: "refused", kingdom })
        metrics.count("bot_attack_refusals_total", { reason: error ?? "UNKNOWN" })
        if (error == "LORD_IS_USED")
            console.warn("attackCommanderBusy", attackInfo.LID, " ", kingdom, " ", `${x}:${y}`, " ", require("node:path").basename(caller, ".js"))
        // An army too big for the target says nothing about the pace.
        if (!Object.hasOwn(LEARNS_FROM, error))
            noteRefusal()
        if (Object.hasOwn(LEARNS_FROM, error))
            console.error("attackRejectedDetails", JSON.stringify({
                error, kingdomID, x, y, lordID: attackInfo.LID, ...context, ...attackShape(attackInfo),
            }))
        await resyncUnits()
        if (!attackRoom.refused(error, attackInfo, target, tries))
            throw error
        console.warn("attackSmaller", `${x}:${y}`)
    }
    metrics.count("bot_attacks_total", { result: "sent", kingdom })
    // The attack is on its way: a throw from here on would have the caller free a commander that is marching.
    try {
        const { waves, courtyard } = attackShape(attackInfo)
        const sides = waves.flatMap(wave => Object.values(wave))
        reportAction(caller, "attackSent", {
            kingdom: Number(kingdomID), x: Number(x), y: Number(y),
            troops: courtyard + sides.reduce((n, side) => n + side.units, 0), tools: sides.reduce((n, side) => n + side.tools, 0),
        })
    } catch (e) {
        console.error(e)
    }
    const oneWaySeconds = Number(obj.AAM?.M?.TT)
    learnPace(kingdomID, { x: attackInfo.SX, y: attackInfo.SY }, { x, y }, oneWaySeconds)
    if (oneWaySeconds > 0)
        metrics.observe("bot_attack_round_trip_seconds", { kingdom }, 2 * oneWaySeconds)
    if (deleteReports) {
        reportCleanup ??= require("../../reportCleanup.js").createReportCleanup({ xtHandler, sendXT })
        reportCleanup.track(obj.AAM.M)
    }
    return obj
}

module.exports = {
    getAttackInfo,
    sendAttack,
    openAttackScreen,
    refuseLockedCastle,
    assignUnit,
    fillEventTools,
    waitToAttack,
    spyTarget,
    spyWave,
    NO_SPY_REPORT_WAIT_MS,
    waitForTroops,
    waitForCastleTroops,
    waitForCastleUnlock,
    resyncUnits,
    waitOutDailyLimit,
    getTotalAmountToolsFlank,
    getTotalAmountToolsFront,
    getAmountSoldiersFlank,
    getAmountSoldiersFront,
    getMaxUnitsInReinforcementWave,
    courtyardRoom,
    accountLimits,
    boxMullerRandom
}
