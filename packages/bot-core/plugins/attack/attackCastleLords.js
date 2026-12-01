if (require("node:worker_threads").isMainThread) {
    const { commanderOptions, commanderChecks } = require("../../commanderOptions.js")
    const { horseOption } = require("../../army.js")
    const { COLUMNS, CASTLE_TYPES } = require("../../playerAttackPlan.js")
    return module.exports = {
        breaksPeace: true,
        targets: [0, 1, 2, 3].flatMap(kingdom => CASTLE_TYPES.map(areaType => ({ kingdom, areaType }))),
        checks: commanderChecks,
        pluginOptions: [
            { type: "Checkbox", key: "playerLogOnly", default: true },
            { type: "Rows", key: "profiles", columns: COLUMNS, default: [] },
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
const { parseArmy, fillFromPlan, choice, HORSES, knownPresets, ArmyProblem } = require("../../army.js")
const { readPresets } = require("../../gamePresets.js")
const { ask, chore } = require("../../chores.js")
const { boxMullerRandom, pause } = require("../../pacing.js")
const { statusReporter } = require("../../pluginStatus.js")
const { pluginMemory } = require("../../pluginMemory.js")
const plan = require("../../playerAttackPlan.js")

const options = botConfig.plugins[path.basename(__filename, ".js")] ?? {}
const logOnly = options.playerLogOnly !== false
const maxPerDay = Math.max(1, Math.floor(Number(options.maxPerDay) || 5))
const horse = choice(HORSES, options.horse, HORSES[0])

const reportStatus = statusReporter(__filename)
const memory = pluginMemory(__filename)

const MINUTE = 60_000
const HOLD_MS = 30 * MINUTE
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
const logged = new Map()
let rosterLogged = ""

const spot = profile => `${profile.x}:${profile.y}`

function sourceOf(profile) {
    const castle = castles.find(candidate => candidate.kingdomID == profile.source.kingdom &&
        (profile.source.id == -1 ? MAIN_CASTLE_AREA_TYPES.includes(Number(candidate.areaInfo?.type)) : candidate.id == profile.source.id))
    return castle && { kingdom: castle.kingdomID, castle }
}

async function lookAtTarget(profile) {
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

function modulePlan() {
    try {
        return parseArmy({ armyMode: "waves", waves: options.waves })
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
    const target = await lookAtTarget(profile)
    const commander = profile.commander > 0 ? commanders.find(entry => Number(entry.VIS) == profile.commander - 1) : undefined
    const list = parseWhitelist(options.commanderWhiteList)
    const holder = profile.general > 0 ? commanders.find(entry => Number(entry.GID) == profile.general) : undefined
    return {
        logOnly, confirmed: plan.PLAYER_ATTACK_CONFIRMED,
        target, ownProtected: target?.ownProtected,
        source: sourceOf(profile),
        commander, commanderListed: !Array.isArray(list) || list.length == 0 || list.includes(profile.commander - 1),
        roster, generalHolder: holder?.ID,
        presets: profile.preset > 0 ? await listedPresets() : undefined,
        planUsable: profile.preset > 0 || modulePlan() !== null,
        sentToday: sentToday(), maxPerDay, timesSent: timesSent(profile.key),
    }
}

function logRoster() {
    if (!roster)
        return
    const listed = [...roster].sort((a, b) => a - b).map(id => `${id} (${commanders.find(entry => Number(entry.GID) == id)?.L ?? "?"})`).join(", ")
    if (listed == rosterLogged)
        return
    rosterLogged = listed
    console.log("playerAttackRoster", listed)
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

async function attackOnce(profile, facts, army, commander) {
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
    }
    const lord = await openAttackScreen(facts.source.castle, facts.target.info, profile.kingdom, commander)
    const effects = lord.getEffects(profile.areaType)
    const level = facts.target.level
    const room = {
        flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
        flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level), courtyard: courtyardRoom(level, effects),
    }
    const attackInfo = getAttackInfo(profile.kingdom, facts.source.castle, facts.target.info, lord, level, profile.preset > 0 ? profile.waves : undefined, horse, effects.additionalWaves)
    fillFromPlan(attackInfo, army.waves, facts.source.castle.unitInventory, room, { kingdom: profile.kingdom, areaType: profile.areaType })
    return sendAttack(attackInfo, profile.kingdom, profile.x, profile.y, { level })
}

async function send(profile, facts, keys) {
    const army = plan.armyFor(profile, modulePlan())
    const commander = await waitForCommanderAvailable(options.commanderWhiteList,
        profile.commander > 0 ? lord => lord.lordPosition == profile.commander - 1 : undefined, undefined, __filename)
    try {
        const sent = await waitToAttack(() => attackOnce(profile, facts, army, commander), __filename)
        if (!sent) {
            freeCommander(commander.lordID)
            return false
        }
        noteSent(profile.key, keys)
        console.log("playerAttackSent", spot(profile), ", ", `${profile.general || "-"}`)
        return true
    } catch (error) {
        error == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
        console.warn("playerAttackRefused", spot(profile), ", ", String(error))
        if (error == "ATTACK_LIMIT_REACHED")
            await waitOutDailyLimit(reportStatus)
        heldUntil.set(profile.key, Date.now() + HOLD_MS)
        return false
    }
}

async function cycle(active) {
    const { profiles } = plan.readProfiles(options)
    const keys = profiles.map(profile => profile.key)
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
        if ((heldUntil.get(profile.key) ?? 0) > Date.now()) {
            counts.held++
            continue
        }
        const facts = await factsFor(profile)
        const reason = plan.verdict(profile, facts)
        if (reason == "done")
            continue
        if (reason) {
            logVerdict(profile, facts, reason)
            counts[reason in counts ? reason : "held"]++
        } else if (counts.sent == 0 && await send(profile, facts, keys))
            counts.sent++
        else
            counts.held++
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
events.once("load", () => chore("attackCastleLords", cycle, boxMullerRandom(60_000, 120_000)))
