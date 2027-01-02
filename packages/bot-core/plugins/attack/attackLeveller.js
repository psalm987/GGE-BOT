/**
 * The Leveller: takes the robber baron towers the player lists, one after another, and attacks each until it reaches
 * the level asked for. A tower's level comes from how often it was beaten, so one attack is out at a time and the next
 * one waits for its result. The army is built as the Towers plugins build theirs.
 */
if (require("node:worker_threads").isMainThread) {
    const { AreaType } = require("../../areaTypes.js")
    const { commanderOptions, commanderChecks } = require("../../commanderOptions.js")
    const { horseOption } = require("../../army.js")
    const { DEFAULT_LEVEL } = require("../../levellerQueue.js")
    const { towerArmyOptions } = require("./sharedBarronAttackLogic.js")
    return module.exports = {
        targets: [0, 1, 2, 3].map(kingdom => ({ kingdom, areaType: AreaType.barron })),
        checks: commanderChecks,
        pluginOptions: [
            {
                type: "Rows", key: "levelTowers", ordered: true, default: [],
                columns: [{ key: "targetX", type: "number", min: 0, max: 1286 }, { key: "targetY", type: "number", min: 0, max: 1286 }],
            },
            { type: "Number", key: "targetLevel", min: 2, max: 81, default: DEFAULT_LEVEL },
            { type: "CastlePicker", key: "sourceCastle", default: null },
            ...commanderOptions(),
            horseOption(1),
            { type: "Checkbox", key: "useTimeSkips", default: false },
            { type: "SkipTypes", key: "skipTypes", default: null },
            { type: "Checkbox", key: "deleteReports", default: false },
            ...towerArmyOptions(2).map(({ legacy, ...def }) => def),
        ],
    }
}

const { createHash } = require("node:crypto")
const pretty = require("pretty-time")
const err = require("../../err.json")
const { castles, movements, ClientCommands, AreaType, KingdomID } = require("../../protocols.js")
const { botConfig, events } = require("../../ggeBot.js")
const { waitToAttack, sendAttack, openAttackScreen, waitForCastleTroops, waitForCastleUnlock, refuseLockedCastle, accountLimits } = require("./attack.js")
const { buildTowerAttack } = require("./sharedBarronAttackLogic.js")
const { waitForCommanderAvailable, freeCommander, freeCommanderCount, commanderRefused } = require("../commander.js")
const { spendSkip, skipRefused, haveEnoughSkips } = require("../skips.js")
const { towerAttackLine } = require("../../attackLog.js")
const { HORSES, choice } = require("../../army.js")
const { isLocked } = require("../../castleLock.js")
const { usableArmy } = require("../../gamePresets.js")
const { levellerKingdom, hasTowers, targetLevel, listedTowers } = require("../../levellerQueue.js")
const { sleep } = require("../../pacing.js")
const { pluginMemory } = require("../../pluginMemory.js")
const { statusReporter } = require("../../pluginStatus.js")
const { runAs } = require("../../requestOwner.js")
const { towerLevel, victoriesFor, pickSourceCastle, castleName, toolsIn, DAY } = require("../../towers.js")

const NAME = require("node:path").basename(__filename, ".js")
const reportStatus = statusReporter(__filename)
const memory = pluginMemory(__filename)

const SECOND = 1000, MINUTE = 60 * SECOND
/** With nothing to do the plugin looks again after this long at most, which is also how soon it sees new settings. */
const IDLE_MS = MINUTE
/** A tower's map data older than this is read again before the plugin acts on it. */
const LOOK_AGAIN_AFTER_MS = 2 * MINUTE
/** Coordinates with no tower are looked at again this often. */
const NO_TOWER_RECHECK_MS = 30 * MINUTE
/** The result of an attack is read this long after it lands, when the game has counted it. */
const LANDED_AFTER_MS = 3 * SECOND
/** An attack that looks lost is looked at once more after this long, in case the game counted it late. */
const LOSS_RECHECK_MS = 10 * SECOND
/** A tower is left alone this long after the game refused an attack or a skip on it. */
const REFUSED_HOLD_MS = 5 * MINUTE
const COINS_WAIT_MS = 10 * MINUTE
const TROOPS_RECHECK_MS = 10 * MINUTE
/** This many attacks on one tower lost in a row, and the plugin stops: the army is too weak for it. */
const LOSSES_TO_STOP = 3
/** This many refusals in 24 hours, and the plugin stops, to protect the account. */
const REFUSALS_TO_STOP = 10

/** Read at every use: SetPluginOptions changes the settings while the bot runs. */
const settings = () => botConfig.plugins[NAME] ?? {}
const settingsMark = () => createHash("sha1").update(JSON.stringify(settings())).digest("hex")

/**
 * Why the plugin stopped itself, kept across runs so that a reconnect doesn't start it again: a status reason, its
 * values, the time, and the mark of the settings it stopped with. New settings or a day end the stop.
 */
function stopInForce() {
    const stop = memory.get("stop")
    if (!stop)
        return undefined
    if (stop.settings == settingsMark() && Date.now() < stop.at + DAY)
        return stop
    memory.set("stop", null)
    memory.set("refusals", null)
    memory.set("losses", null)
    return undefined
}
const stopWith = (reasonKey, params) => memory.set("stop", { reasonKey, params, at: Date.now(), settings: settingsMark() })

/** Counts an attack the game refused, and stops the plugin at REFUSALS_TO_STOP in 24 hours. */
function noteRefusal() {
    const refusals = [...(memory.get("refusals") ?? []).filter(at => at > Date.now() - DAY), Date.now()]
    memory.set("refusals", refusals)
    if (refusals.length >= REFUSALS_TO_STOP)
        stopWith("statusLevellerRefused", { refusals: refusals.length })
}

/** Tower -> what the last look at it said: its map entry, none when there is no tower, and when the look was. */
const looks = new Map()
/** Tower -> until when it is left alone after a refusal. */
const heldUntil = new Map()
/** Towers the log has said are finished, or are not there. */
const told = new Set()
const keyOf = (kingdomID, { x, y }) => `${kingdomID}:${x}:${y}`

/**
 * The tower's map entry, read from the game when the last look is older than `maxAge`. Undefined when there is no tower.
 * Throws the game's error when it refused the look, which says nothing about the tower.
 */
async function lookAt(kingdomID, tower, maxAge = LOOK_AGAIN_AFTER_MS) {
    const key = keyOf(kingdomID, tower)
    const known = looks.get(key)
    if (known && Date.now() - known.at <= (known.areaInfo ? maxAge : NO_TOWER_RECHECK_MS))
        return known.areaInfo
    const { areaInfo, result } = await ClientCommands.preSpyInfo(tower.x, tower.y, kingdomID, false)
    if (result != 0 && err[result] != "INVALID_POSITION")
        throw err[result] ?? result
    const found = areaInfo?.type == AreaType.barron && areaInfo.extraData ? areaInfo : undefined
    looks.set(key, { areaInfo: found, at: Date.now() })
    return found
}

const victoriesOf = areaInfo => Number(areaInfo.extraData[1]) || 0
const readyAt = (kingdomID, areaInfo) =>
    Math.max(areaInfo.timeSinceRequest + (Number(areaInfo.extraData[2]) || 0) * SECOND, heldUntil.get(keyOf(kingdomID, areaInfo)) ?? 0)
const hold = (kingdomID, tower) => heldUntil.set(keyOf(kingdomID, tower), Date.now() + REFUSED_HOLD_MS)
const inFlight = (kingdomID, { x, y }) => movements.some(movement =>
    movement.kingdomID == kingdomID && movement.targetAttack.x == x && movement.targetAttack.y == y)

/** Reads how the attack that landed ended: a won one raised the tower's victories. */
async function judge({ kingdomID, x, y, victories }) {
    let areaInfo = await lookAt(kingdomID, { x, y }, 0)
    if (areaInfo && victoriesOf(areaInfo) <= victories) {
        await sleep(LOSS_RECHECK_MS)
        areaInfo = await lookAt(kingdomID, { x, y }, 0)
    }
    memory.set("attack", null)
    if (!areaInfo)
        return
    if (victoriesOf(areaInfo) > victories)
        return void memory.set("losses", null)
    const key = keyOf(kingdomID, { x, y })
    const before = memory.get("losses")
    // Losses with other settings, such as a weaker army, don't count against these.
    const mark = settingsMark()
    const count = (before?.key == key && before.settings == mark ? before.count : 0) + 1
    memory.set("losses", { key, count, settings: mark })
    console.warn("levellerLost", x, ":", y)
    if (count >= LOSSES_TO_STOP)
        stopWith("statusLevellerBeaten", { x, y, level: towerLevel(victoriesOf(areaInfo), kingdomID), losses: count })
}

/**
 * The first listed tower below `target`, with how many of the list are `done`. A finished tower is not looked at
 * again. `tower` is undefined when none is left.
 */
async function nextTower(kingdomID, towers, target) {
    let done = 0
    for (const tower of towers) {
        const key = keyOf(kingdomID, tower)
        const known = looks.get(key)?.areaInfo
        const finished = areaInfo => areaInfo && towerLevel(victoriesOf(areaInfo), kingdomID) >= target
        const areaInfo = finished(known) ? known : await lookAt(kingdomID, tower)
        if (areaInfo && !finished(areaInfo))
            return { tower: areaInfo, done }
        const news = `${key}:${areaInfo ? target : "none"}`
        if (!told.has(news)) {
            told.add(news)
            areaInfo ? console.info("levellerTowerDone", tower.x, ":", tower.y) : console.warn("levellerNoTower", tower.x, ":", tower.y)
        }
        if (areaInfo)
            done++
    }
    return { done }
}

/** Spends time skips until the tower can be attacked. False leaves the rest of the wait to run down. */
async function skipWait(kingdomID, castle, tower) {
    const { skipTypes } = settings()
    let left = Math.ceil((readyAt(kingdomID, tower) - Date.now()) / SECOND)
    if (!haveEnoughSkips(left, skipTypes))
        return false
    while (left > 0) {
        const skip = isLocked(castle) ? undefined : spendSkip(left, skipTypes)
        if (skip == undefined)
            return false
        const { areaInfo, result } = await ClientCommands.skipTarget(AreaType.barron, tower.x, tower.y, kingdomID, skip)
        if (result != 0 && skipRefused(skip, result))
            continue
        const after = areaInfo ? Math.ceil((readyAt(kingdomID, areaInfo) - Date.now()) / SECOND) : left
        if (result != 0 || after >= left) {
            hold(kingdomID, tower)
            return false
        }
        looks.set(keyOf(kingdomID, tower), { areaInfo, at: Date.now() })
        left = after
    }
    return true
}

/** Sends one attack at the tower. Returns how long to wait before the next step, in milliseconds. */
async function attack({ kingdomID, castle, tower, target, army, progress }) {
    const commander = await waitForCommanderAvailable(settings().commanderWhiteList, undefined, undefined, __filename)
    const { x, y } = tower
    const mark = settingsMark()
    try {
        const sent = await waitToAttack(async () => {
            refuseLockedCastle(castle)
            const areaInfo = await lookAt(kingdomID, tower)
            // The wait for a commander and for the attack's turn can be long: the tower or the settings may have changed.
            if (!areaInfo || mark != settingsMark() || towerLevel(victoriesOf(areaInfo), kingdomID) >= target ||
                inFlight(kingdomID, tower) || readyAt(kingdomID, areaInfo) > Date.now())
                return undefined
            const options = settings()
            const level = towerLevel(victoriesOf(areaInfo), kingdomID)
            const lord = await openAttackScreen(castle, areaInfo, kingdomID, commander)
            const attackInfo = buildTowerAttack({ kingdomID, castle, areaInfo, lord, level, army, options, horse: choice(HORSES, options.horse, HORSES[1]) })
            const reply = await sendAttack(attackInfo, kingdomID, x, y, { level, extraData: areaInfo.extraData, deleteReports: options.deleteReports })
            memory.set("attack", { kingdomID, x, y, victories: victoriesOf(areaInfo), landsAt: Date.now() + Number(reply.AAM.M.TT) * SECOND + LANDED_AFTER_MS })
            return { ...reply, tools: toolsIn(attackInfo) }
        }, __filename)
        if (!sent) {
            freeCommander(commander.lordID)
            return SECOND
        }
        reportStatus("running", "statusLevellerLevelling", progress)
        const { M, UM } = sent.AAM
        console.info(...towerAttackLine(KingdomID[kingdomID], UM.L.VIS + 1, x, y, pretty(Math.round(1e9 * Math.max(0, M.TT - M.PT)), "s"), sent.tools))
        return 0
    } catch (e) {
        e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
        switch (e) {
            case "NOT_ENOUGH_CURRENCY1":
                reportStatus("waiting", "statusAttackNoCoins", { minutes: COINS_WAIT_MS / MINUTE })
                return COINS_WAIT_MS
            case "NO_MORE_TROOPS":
                await waitForCastleTroops(castle, __filename, army.waves, TROOPS_RECHECK_MS)
                return 0
            case "CASTLE_LOCKED":
                await waitForCastleUnlock(castle, __filename)
                return 0
            case "ATTACK_LIMIT_REACHED":
                return IDLE_MS
            case "LORD_TAKEN":
            case "LORD_IS_USED":
                return SECOND
            case "TIMED_OUT":
                // The attack may be on its way: once the hold ends, the march or the tower itself shows it.
                hold(kingdomID, tower)
                looks.delete(keyOf(kingdomID, tower))
                return SECOND
            default:
                console.warn(e)
                hold(kingdomID, tower)
                looks.delete(keyOf(kingdomID, tower))
                noteRefusal()
                return SECOND
        }
    }
}

const minutesTo = time => Math.max(1, Math.ceil((time - Date.now()) / MINUTE))

/** One step of the work. Returns how long to wait before the next one, in milliseconds. */
async function step() {
    const out = memory.get("attack")
    if (out && Date.now() < out.landsAt)
        return out.landsAt - Date.now()
    if (out)
        await judge(out)

    const stop = stopInForce()
    if (stop) {
        reportStatus("stopped", stop.reasonKey, stop.params)
        return IDLE_MS
    }
    const options = settings()
    const towers = listedTowers(options)
    if (towers.length == 0) {
        reportStatus("stopped", "statusLevellerNoTowers")
        return IDLE_MS
    }
    const kingdomID = levellerKingdom(options)
    if (!hasTowers(kingdomID)) {
        reportStatus("stopped", "statusLevellerKingdom")
        return IDLE_MS
    }
    const { castle, fellBack } = pickSourceCastle(castles, kingdomID, options.sourceCastle, [AreaType.externalKingdom, AreaType.mainCastle])
    if (!castle) {
        reportStatus("stopped", "statusTowersNoCastle")
        return IDLE_MS
    }
    if (fellBack && !told.has(options.sourceCastle.id)) {
        told.add(options.sourceCastle.id)
        console.warn("towersSourceCastleGone", castleName(castle))
    }
    const target = targetLevel(options, kingdomID)
    const { tower, done } = await nextTower(kingdomID, towers, target)
    if (!tower) {
        reportStatus("stopped", "statusLevellerDone", { done, total: towers.length, target })
        return IDLE_MS
    }
    const { x, y } = tower
    const progress = {
        x, y, target, done, total: towers.length, level: towerLevel(victoriesOf(tower), kingdomID), wins: victoriesFor(target, kingdomID) - victoriesOf(tower),
    }
    if (inFlight(kingdomID, tower)) {
        reportStatus("running", "statusLevellerLevelling", progress)
        return 10 * SECOND
    }
    const { used, limit, resting } = accountLimits()
    if (resting || used >= limit) {
        reportStatus("waiting", resting ? "statusTowersLimitShared" : "statusTowersLimitAccount", resting ? { minutes: 1 } : { cap: limit, minutes: IDLE_MS / MINUTE })
        return IDLE_MS
    }
    const army = await usableArmy(options, reportStatus)
    if (!army)
        return IDLE_MS
    const ready = readyAt(kingdomID, tower)
    if (ready > Date.now()) {
        const held = heldUntil.get(keyOf(kingdomID, tower)) > Date.now()
        // A skip spent while every commander is out buys nothing: the wait runs down by itself meanwhile.
        if (options.useTimeSkips && !held && freeCommanderCount(options.commanderWhiteList, __filename) > 0 && await skipWait(kingdomID, castle, tower))
            return 0
        reportStatus("waiting", "statusLevellerCooling", { ...progress, minutes: minutesTo(ready) })
        return Math.min(ready - Date.now(), IDLE_MS)
    }
    return attack({ kingdomID, castle, tower, target, army, progress })
}

async function run() {
    while (true) {
        let wait
        try {
            wait = await step()
        } catch (e) {
            // A look at the map the game left unanswered.
            console.warn(e)
            wait = IDLE_MS
        }
        if (wait > 0)
            await sleep(wait)
    }
}

events.on("load", () => runAs(__filename, run))
