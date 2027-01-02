if (require("node:worker_threads").isMainThread) {
    const { commanderOptions, commanderChecks } = require("../../commanderOptions.js")
    const { horseOption } = require("../../army.js")
    const { COLUMNS, CASTLE_TYPES } = require("../../playerAttackPlan.js")
    return module.exports = {
        breaksPeace: true,
        targets: [0, 1, 2, 3].flatMap(kingdom => CASTLE_TYPES.map(areaType => ({ kingdom, areaType }))),
        checks: commanderChecks,
        pluginOptions: [
            { type: "Checkbox", key: "playerLogOnly", default: true, card: "targets" },
            { type: "Rows", key: "profiles", columns: COLUMNS, default: [], card: "targets" },
            { type: "Number", key: "maxPerDay", min: 1, max: 200, unit: "attacks", default: 5 },
            ...commanderOptions(),
            horseOption(0),
            { type: "Waves", key: "waves" },
        ],
    }
}

const path = require("node:path")
const { events, botConfig, xtHandler, playerInfo } = require("../../ggeBot.js")
const { castles, ClientCommands } = require("../../protocols.js")
const { waitToAttack, waitOutDailyLimit, getAttackInfo, courtyardRoom, sendAttack, openAttackScreen, getAmountSoldiersFlank, getAmountSoldiersFront,
    getTotalAmountToolsFlank, getTotalAmountToolsFront } = require("./attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused, parseWhitelist } = require("../commander.js")
const { parseArmy, fillFromPlan, missingFor, choice, HORSES, knownPresets, ArmyProblem } = require("../../army.js")
const { readPresets } = require("../../gamePresets.js")
const { sayPlanShort } = require("../../troopShortage.js")
const { ask, chore } = require("../../chores.js")
const { boxMullerRandom, pause } = require("../../pacing.js")
const { statusReporter } = require("../../pluginStatus.js")
const { pluginMemory } = require("../../pluginMemory.js")
const plan = require("../../playerAttackPlan.js")

const NAME = path.basename(__filename, ".js")
/** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
function settings() {
    const options = botConfig.plugins[NAME] ?? {}
    return {
        options,
        logOnly: options.playerLogOnly !== false,
        maxPerDay: Math.max(1, Math.floor(Number(options.maxPerDay) || 5)),
        horse: choice(HORSES, options.horse, HORSES[0]),
    }
}

const reportStatus = statusReporter(__filename)
const memory = pluginMemory(__filename)

const MINUTE = 60_000
const HOLD_MS = 30 * MINUTE
/** A profile the castle has too few troops for waits this long, or until the castle's troops change. */
const SHORT_HOLD_MS = 120 * MINUTE
/** While a profile can't send, its target's map read is kept this long, so it costs about 24 reads a day, not 144. */
const LOOK_AGAIN_MS = 60 * MINUTE
const MAIN_CASTLE_AREA_TYPES = [1, 12, 15]

const REASON_KEYS = {
    noCastle: "playerAttackReasonNoCastle", targetUnreadable: "playerAttackReasonTargetUnreadable", targetWrong: "playerAttackReasonTargetWrong",
    targetProtected: "playerAttackReasonTargetProtected", ownProtected: "playerAttackReasonOwnProtected", noCommander: "playerAttackReasonNoCommander",
    commanderNotListed: "playerAttackReasonCommanderNotListed", generalNotOwned: "playerAttackReasonGeneralNotOwned",
    generalElsewhere: "playerAttackReasonGeneralElsewhere", presetMissing: "playerAttackReasonPresetMissing", planUnusable: "playerAttackReasonPlanUnusable",
    dailyLimit: "playerAttackReasonDailyLimit", logOnly: "playerAttackReasonLogOnly", unconfirmed: "playerAttackReasonUnconfirmed",
}
const WOULD_SEND = new Set(["logOnly", "unconfirmed"])

/** The commanders as `gli` last listed them: `{ ID, VIS, GID, L, ST }`, VIS being the commander's number minus one. */
let commanders = []
let roster
xtHandler.on("gli", reply => Array.isArray(reply?.C) && (commanders = reply.C))
xtHandler.on("gie", reply => Array.isArray(reply?.G) && (roster = new Set(reply.G.map(general => Number(general.GID)))))

const day = () => new Date().toISOString().slice(0, 10)
const sentToday = () => memory.get("day")?.date == day() ? memory.get("day").count : 0
const timesSent = key => Number(memory.get("sent")?.[key]) || 0
function noteSent(key, keys) {
    memory.set("day", { date: day(), count: sentToday() + 1 })
    const kept = Object.fromEntries(keys.map(known => [known, timesSent(known)]))
    memory.set("sent", { ...kept, [key]: timesSent(key) + 1 })
}

const heldUntil = new Map()
/** Profiles the castle could not field: by profile key, `{ until, troops }`, where `troops` is what the castle held then. */
const shortOfTroops = new Map()
/** The last map read of each profile's target, by profile key: `{ at, target }`. */
const looked = new Map()
const logged = new Map()
let rosterLogged = ""

const troopsOf = castle => (castle.unitInventory ?? []).map(unit => `${unit.unitInfo?.wodID}:${unit.amount}`).sort().join(",")

/** Whether the profile waits on troops the castle lacked, and its troops are still as they were. */
function stillShort(profile) {
    const short = shortOfTroops.get(profile.key)
    if (!short)
        return false
    const castle = sourceOf(profile)?.castle
    if (Date.now() < short.until && castle && troopsOf(castle) == short.troops)
        return true
    shortOfTroops.delete(profile.key)
    return false
}

const spot = profile => `${profile.x}:${profile.y}`

function sourceOf(profile) {
    const castle = castles.find(candidate => candidate.kingdomID == profile.source.kingdom &&
        (profile.source.id == -1 ? MAIN_CASTLE_AREA_TYPES.includes(Number(candidate.areaInfo?.type)) : candidate.id == profile.source.id))
    return castle && { kingdom: castle.kingdomID, castle }
}

async function readTarget(profile) {
    const reply = await ClientCommands.getAreaInfo(profile.kingdom, profile.x, profile.y, profile.x, profile.y, false, true).catch(() => undefined)
    if (!reply || reply.result != 0)
        return undefined
    const info = reply.areaInfo?.find(area => area.x == profile.x && area.y == profile.y)
    const ownerID = Number(info?.extraData?.[1])
    const owner = reply.ownerInfo?.find(candidate => candidate.ownerID == ownerID)
    return {
        info, ownerID, areaType: info ? Number(info.type) : undefined,
        isPlayer: Boolean(info && owner && !owner.isDummy && ownerID > 0),
        own: ownerID == playerInfo.playerID,
        level: owner?.level, name: owner?.name,
        peaceLeft: owner?.remainingPeaceTime, noobLeft: owner?.remainingNoobTime,
        ownProtected: Number(reply.userAttackProtection?.remainingNoobTime) > 0,
    }
}

/** Whether the profile could send now. Only then is its target read at every look. */
const canSend = (profile, logOnly) => !logOnly && plan.PLAYER_ATTACK_CONFIRMED && plan.CONFIRMED_SCREEN_TYPES.includes(profile.areaType)

async function lookAtTarget(profile, logOnly) {
    const last = looked.get(profile.key)
    if (last && !canSend(profile, logOnly) && Date.now() - last.at < LOOK_AGAIN_MS)
        return last.target
    const target = await readTarget(profile)
    looked.set(profile.key, { at: Date.now(), target })
    return target
}

/** The facts the checks need that cost no game read, read fresh. */
function counters(profile) {
    const { logOnly, maxPerDay } = settings()
    return { logOnly, confirmed: plan.PLAYER_ATTACK_CONFIRMED, sentToday: sentToday(), maxPerDay, timesSent: timesSent(profile.key) }
}

function modulePlan() {
    try {
        return parseArmy({ armyMode: "waves", waves: settings().options.waves })
    } catch (problem) {
        if (problem instanceof ArmyProblem)
            return null
        throw problem
    }
}

async function listedPresets() {
    if (!knownPresets())
        await readPresets()
    const presets = knownPresets()
    return presets && new Set(presets.keys())
}

async function factsFor(profile) {
    if (profile.general > 0 && !roster)
        await ask("gie", {})
    const fresh = counters(profile)
    const target = await lookAtTarget(profile, fresh.logOnly)
    const commander = profile.commander > 0 ? commanders.find(entry => Number(entry.VIS) == profile.commander - 1) : undefined
    const list = parseWhitelist(settings().options.commanderWhiteList)
    const holder = profile.general > 0 ? commanders.find(entry => Number(entry.GID) == profile.general) : undefined
    return {
        ...fresh,
        target, ownProtected: target?.ownProtected,
        source: sourceOf(profile),
        commander, commanderListed: !Array.isArray(list) || list.length == 0 || list.includes(profile.commander - 1),
        roster, generalHolder: holder?.ID,
        presets: profile.preset > 0 ? await listedPresets() : undefined,
        planUsable: profile.preset > 0 || modulePlan() !== null,
    }
}

/** Each General's number and level. A `gie` entry has no level: it is `L` of the commander that carries the General in `gli`. */
function logRoster() {
    if (!roster)
        return
    const parts = [...roster].sort((a, b) => a - b).flatMap((id, index) => {
        const level = commanders.find(entry => Number(entry.GID) == id)?.L
        return [index ? "; " : "", `${id} (`, ...level === undefined ? ["playerAttackGeneralLevelUnknown"] : ["playerAttackGeneralLevel", ` ${level}`], ")"]
    })
    const listed = parts.join("")
    if (listed == rosterLogged)
        return
    rosterLogged = listed
    console.log("playerAttackRoster", ...parts)
}

function logVerdict(profile, facts, reason) {
    if (logged.get(profile.key) == reason)
        return
    logged.set(profile.key, reason)
    if (WOULD_SEND.has(reason))
        console.log("playerAttackWould", spot(profile), ", ", `${facts.source.castle.name ?? facts.source.castle.id}`, ", ", `${profile.general || "-"}`, ", ", REASON_KEYS[reason])
    else
        console.log("playerAttackHeld", spot(profile), ", ", REASON_KEYS[reason])
}

/**
 * Fills the profile's army from an inventory with the same rules the send uses, and throws NO_MORE_TROOPS when it cannot be fielded.
 * It takes troops out of the inventory it is given, so a check beforehand passes a copy.
 */
function fieldArmy(profile, facts, army, lord, inventory) {
    const effects = lord.getEffects(profile.areaType)
    const level = facts.target.level
    const room = {
        flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
        flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level), courtyard: courtyardRoom(level, effects),
    }
    const attackInfo = getAttackInfo(profile.kingdom, facts.source.castle, facts.target.info, lord, level, profile.preset > 0 ? profile.waves : undefined,
        settings().horse, effects.additionalWaves)
    fillFromPlan(attackInfo, army.waves, inventory, room, { kingdom: profile.kingdom, areaType: profile.areaType })
    return attackInfo
}

/**
 * Sends the attack, or returns false once `allowed()` says the settings now hold it. It asks before each game command:
 * the attack can wait its turn in the queue, and Log only can be switched on meanwhile.
 */
async function attackOnce(profile, facts, army, commander, allowed) {
    if (!allowed())
        return false
    fieldArmy(profile, facts, army, commander, facts.source.castle.unitInventory.map(unit => ({ ...unit })))
    const entry = commanders.find(candidate => Number(candidate.ID) == commander.lordID) ?? { ID: commander.lordID, GID: commander.generalID }
    if (plan.needsAssign(entry, profile.general)) {
        const request = plan.assignRequest(entry, profile.general)
        const { reply, result } = await ask("gla", request)
        if (result !== 0 || Number(reply?.GID) !== profile.general)
            throw "GENERAL_NOT_ASSIGNED"
        if (Array.isArray(reply.gli?.C))
            commanders = reply.gli.C
        console.log("playerAttackAssigned", `${request.LID}`, ", ", `${request.GID}`)
        await pause(1500, 4000)
        if (!allowed())
            return false
    }
    const lord = await openAttackScreen(facts.source.castle, facts.target.info, profile.kingdom, commander)
    const attackInfo = fieldArmy(profile, facts, army, lord, facts.source.castle.unitInventory)
    if (!allowed())
        return false
    return sendAttack(attackInfo, profile.kingdom, profile.x, profile.y, { level: facts.target.level })
}

/** Whether the profile is still saved and Ready: the player may pause or change it while its attack waits its turn. */
const stillReady = profile => plan.readProfiles(settings().options).profiles.some(saved => saved.key == profile.key && saved.ready)

/** Resolves to "sent", to the check that held the attack when its turn came, or to "held". */
async function send(profile, facts, keys) {
    const army = plan.armyFor(profile, modulePlan())
    const commander = await waitForCommanderAvailable(settings().options.commanderWhiteList,
        profile.commander > 0 ? lord => lord.lordPosition == profile.commander - 1 : undefined, undefined, __filename)
    let stoppedBy
    const allowed = () => !(stoppedBy = stillReady(profile) ? plan.verdict(profile, { ...facts, ...counters(profile) }) : "paused")
    try {
        const sent = await waitToAttack(() => attackOnce(profile, facts, army, commander, allowed), __filename)
        if (!sent) {
            freeCommander(commander.lordID)
            return stoppedBy ?? "held"
        }
        noteSent(profile.key, keys)
        console.log("playerAttackSent", spot(profile), ", ", `${profile.general || "-"}`)
        return "sent"
    } catch (error) {
        error == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
        console.warn("playerAttackRefused", spot(profile), ", ", String(error))
        if (error == "ATTACK_LIMIT_REACHED")
            await waitOutDailyLimit(reportStatus)
        if (error == "NO_MORE_TROOPS") {
            sayPlanShort(__filename, facts.source.castle, missingFor(army.waves))
            shortOfTroops.set(profile.key, { until: Date.now() + SHORT_HOLD_MS, troops: troopsOf(facts.source.castle) })
        }
        heldUntil.set(profile.key, Date.now() + HOLD_MS)
        return "held"
    }
}

async function cycle(active) {
    const { profiles } = plan.readProfiles(settings().options)
    const keys = profiles.map(profile => profile.key)
    for (const key of looked.keys())
        if (!keys.includes(key))
            looked.delete(key)
    const ready = profiles.filter(profile => profile.ready)
    if (ready.length == 0) {
        reportStatus("waiting", "statusPlayerAttackIdle")
        return boxMullerRandom(8 * MINUTE, 12 * MINUTE)
    }
    logRoster()
    const counts = { held: 0, logOnly: 0, unconfirmed: 0, sent: 0 }
    for (const profile of ready) {
        if (!active())
            return undefined
        if (shortOfTroops.has(profile.key) && !stillShort(profile))
            heldUntil.delete(profile.key)
        if (stillShort(profile) || (heldUntil.get(profile.key) ?? 0) > Date.now()) {
            counts.held++
            continue
        }
        const early = plan.holdBeforeLook(profile, counters(profile))
        if (early == "done")
            continue
        if (early) {
            logVerdict(profile, undefined, early)
            counts.held++
            continue
        }
        const facts = await factsFor(profile)
        const reason = plan.verdict(profile, facts) ?? (counts.sent == 0 ? await send(profile, facts, keys) : "held")
        if (reason in REASON_KEYS)
            logVerdict(profile, facts, reason)
        counts[reason in counts ? reason : "held"]++
        await pause(2000, 6000)
    }
    if (counts.sent > 0)
        reportStatus("running", "statusPlayerAttackSent", { count: sentToday() })
    else if (counts.logOnly > 0)
        reportStatus("waiting", "statusPlayerAttackLogOnly")
    else if (counts.unconfirmed > 0)
        reportStatus("waiting", "statusPlayerAttackUnconfirmed")
    else if (counts.held > 0)
        reportStatus("waiting", "statusPlayerAttackHeld", { count: counts.held })
    else
        reportStatus("waiting", "statusPlayerAttackIdle")
    return boxMullerRandom(8 * MINUTE, 12 * MINUTE)
}

reportStatus("waiting", "statusPlayerAttackIdle")
events.once("load", () => {
    const wake = chore("attackCastleLords", cycle, boxMullerRandom(60_000, 120_000))
    const onSave = () => wake(boxMullerRandom(5_000, 15_000))
    events.on("configModified", onSave)
    events.once("unload", () => events.off("configModified", onSave))
})
