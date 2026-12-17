/**
 * Rift Raid (event 133): the alliance's raid boss behind one portal in the Great Empire (area type 43, owner -1202).
 * Every member attacks the portal, and the boss's health goes down for the whole alliance. This plugin tracks the boss
 * and the player's points, sends attacks at the portal one commander at a time, and reports the boss and the reward
 * ladder to the module page. The model is in rift.js and the game's side in docs/protocol/rift-raid.md. Ported from Lazy
 * Lord's be/plugins/attack/attackRift.js (MIT) without its wall check and recall, which are still to come.
 */
const EVENT = 133

if (require('node:worker_threads').isMainThread) {
    const { AreaType } = require("../../areaTypes.js")
    const { commanderOptions, commanderChecks } = require("../../commanderOptions.js")
    const { armyOptions, horseOption, unitOrderOption, supplyOption } = require("../../army.js")
    return module.exports = {
        eventOnly: EVENT,
        targets: [{ kingdom: 0, areaType: AreaType.riftPortal }],
        checks: commanderChecks,
        pluginOptions: [
            { type: "CastlePicker", key: "sourceCastle", kingdom: 0, default: null },
            ...commanderOptions(),
            horseOption(0),
            { type: "Checkbox", key: "riftOnlyLevelRewards", default: false },
            ...armyOptions({ sides: { left: true, front: true, right: true, courtyard: true }, waves: "all", tools: [], unitOrder: "unitOrder", supply: "supply" }),
            unitOrderOption(),
            supplyOption(),
            { type: "Checkbox", key: "dryRun", default: false, advanced: true },
        ],
    }
}

const path = require("node:path")
const { parentPort } = require("node:worker_threads")
const pretty = require("pretty-time")
const err = require("../../err.json")
const ActionType = require("../../actions.json")
const { castles, movements, movementEvents, ClientCommands, AreaType, KingdomID } = require("../../protocols.js")
const { waitToAttack, waitOutDailyLimit, waitForTroops, getAttackInfo, assignUnit, getAmountSoldiersFlank, getAmountSoldiersFront,
    getTotalAmountToolsFlank, getTotalAmountToolsFront, courtyardRoom, sendAttack, openAttackScreen } = require("./attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("../commander.js")
const { botConfig, events, playerInfo, status, xtHandler } = require("../../ggeBot.js")
const { parseAutofill, fillFromPlan, orderUnits, eats, choice, HORSES } = require("../../army.js")
const { usableArmy } = require("../../gamePresets.js")
const { statusReporter } = require("../../pluginStatus.js")
const { pickSourceCastle, castleName } = require("../../towers.js")
const { loadItem } = require("../../paths.js")
const rift = require("../../rift.js")

const NAME = path.basename(__filename, ".js")
const reportStatus = statusReporter(__filename)
reportStatus("waiting", "statusEventClosed")

const kingdomID = KingdomID.greatEmpire
const type = AreaType.riftPortal
const PORTAL_OWNER_ID = -1202
/** The level of the portal's defender, which the attack screen's troop and tool limits go by (RAID_BOSS_DEFENDER_LEVEL in the game client). */
const DEFENDER_LEVEL = 120
const MIN_TROOPS = 100

/** With no boss up the plugin looks again after this long at the latest, and the same while a covered level waits for the next. */
const IDLE_MS = 2 * 60_000
const NO_PORTAL_WAIT_MS = 10 * 60_000
const COINS_WAIT_MS = 10 * 60_000
const DRY_RUN_WAIT_MS = 60_000
/** Own attacks land at least this far from any other attack heading at the portal, which keeps hits off the walls a boss stage brings back. */
const LANDING_GAP_MS = 4_000
/** The longest a send waits for a clear landing before it takes a commander, and with one in hand. */
const CLEAR_LANDING_WAIT_MS = 60_000
const CLEAR_LANDING_HOLD_MS = 8_000
/** A refusal that says the portal is gone: the next send looks for it again. */
const PORTAL_GONE = new Set(["ATTACK_SCREEN_REFUSED", "TARGETAREA_DOES_NOT_EXSIST", "NO_TARGET"])
const PORTAL_GONE_WAIT_MS = 30_000

/** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
function settings() {
    const options = botConfig.plugins[NAME] ?? {}
    return { options, autofill: parseAutofill(options), horse: choice(HORSES, options.horse, HORSES[0]) }
}

const tables = { raidBossLevels: loadItem("raidBossLevels"), rewards: loadItem("rewards") }
const bossEffects = rift.bossEffectsOf(loadItem("effects"))
const unitByWod = new Map(loadItem("units").map(unit => [Number(unit.wodID), unit]))
/** Whether the game's client would grey this tool out against the boss that is up. */
const blockedByBoss = wodID => !rift.usableAgainstBoss(unitByWod.get(Number(wodID)), boss.id, bossEffects)

let boss = rift.NO_BOSS
let ladder = []
/** The player's points on the boss's current level, which the event's data (`BLPP`) and `pep` carry. */
let levelPoints = 0
/** The points the last landing brought, to count the attacks still on their way. */
let lastGain = 0
/** The portal's map object, found once for a boss. */
let portal

/** Waits that end early when `wake` is called. A wait removes itself when it ends either way. */
const napping = new Set()
function nap(ms) {
    return new Promise(resolve => {
        const done = () => {
            clearTimeout(timer)
            napping.delete(done)
            resolve()
        }
        const timer = setTimeout(done, ms)
        timer.unref?.()
        napping.add(done)
    })
}
const wake = () => [...napping].forEach(done => done())
const waitForBoss = ms => boss.active ? Promise.resolve() : nap(ms)

let sentCard
function reportCard() {
    const card = rift.riftStatus({ boss, levels: ladder, points: levelPoints, onlyLevelRewards: Boolean(settings().options.riftOnlyLevelRewards) })
    const text = JSON.stringify(card)
    if (text == sentCard)
        return
    sentCard = text
    status.rift = card
    parentPort.postMessage([ActionType.StatusUser, status])
}

function takeBoss(bse) {
    const read = rift.readBoss(boss, bse)
    if (read.boss.id != boss.id) {
        ladder = rift.bossLevels(tables, read.boss.id)
        portal = undefined
    }
    if (read.up) {
        portal = undefined
        console.log("riftBossUp", rift.BOSS_NAME_KEYS[read.boss.id] ?? read.boss.id)
    }
    const levelChanged = read.boss.levelId != boss.levelId
    boss = read.boss
    if (read.up || read.down || levelChanged)
        wake()
    reportCard()
}

function takePoints(value) {
    const points = Number(value)
    if (!Number.isFinite(points))
        return
    if (points > levelPoints)
        lastGain = points - levelPoints
    levelPoints = points
    reportCard()
}

const levelNeeded = () => ladder.find(row => row.levelId == boss.levelId)?.minPoints ?? NaN
const isOwnPortalAttack = movement => movement.owner?.ownerID == playerInfo.playerID && movement.targetAttack?.type == type &&
    movement.targetOwner?.ownerID != playerInfo.playerID
/** How long a covered level waits before it counts again: until the first of the player's own attacks lands, whose points may fall short, or IDLE_MS. */
const untilNextLanding = () => Math.max(1000, Math.min(IDLE_MS, ...movements.filter(isOwnPortalAttack).map(movement => movement.arrivesAt - Date.now() + 1000)))
const levelRewardsCovered = () => rift.levelRewardsCovered({
    points: levelPoints, needed: levelNeeded(), onTheWay: movements.filter(isOwnPortalAttack).length, lastGain,
})

/** Every attack heading at the portal, anyone's: the game sends the alliance's attacks on it. */
const portalAttacks = () => movements.filter(movement => movement.targetAttack?.type == type &&
    movement.targetOwner?.ownerID != movement.owner?.ownerID && Number.isFinite(movement.arrivesAt) && movement.arrivesAt > Date.now())

/** Commander -> how long its army travels to the portal, from its last attack on it. The distance is always the same, so commanders differ by speed only. */
const travelByLord = new Map()
const shortestTravel = () => Math.min(...travelByLord.values())
function noteTravel(movement) {
    if (isOwnPortalAttack(movement) && Number.isFinite(movement.lord?.lordID) && movement.totalTime > 0)
        travelByLord.set(movement.lord.lordID, movement.totalTime)
}
movementEvents.on("outgoing", noteTravel)

let stopped = true
/** Waits, for at most `maxMs`, until an army travelling `travelMs` would land `LANDING_GAP_MS` clear of every attack heading in. */
async function waitForClearLanding(travelMs, maxMs) {
    if (!Number.isFinite(travelMs))
        return
    const until = Date.now() + maxMs
    const delay = () => rift.landingDelay(portalAttacks().map(movement => movement.arrivesAt), Date.now(), travelMs, LANDING_GAP_MS)
    while (!stopped && delay() > 0 && Date.now() < until)
        await nap(Math.min(delay(), until - Date.now()))
}

async function findPortal() {
    if (portal)
        return portal
    const { areaInfo, result } = await ClientCommands.getNextMapObject(type, kingdomID, PORTAL_OWNER_ID)
    if (result != 0 || !areaInfo || areaInfo.type != type) {
        console.debug("[rift] portal not found", err[result] ?? result)
        return undefined
    }
    return portal = areaInfo
}

/** Soldiers on every side and in the courtyard, the castle's order or the picked one, and no tools. */
function fillAutofill(attackInfo, inventory, autofill, room) {
    const troops = inventory.filter(unit => unit.amount > 0 && unit.unitInfo.fightType == 0 && unit.unitInfo.beefSupply == undefined &&
        unit.unitInfo.role && eats(autofill.supply, unit.unitInfo))
    orderUnits(troops, autofill.unitOrder)
    if (troops.reduce((total, unit) => total + unit.amount, 0) < MIN_TROOPS)
        throw "NO_MORE_TROOPS"
    const fill = (slots, space) => slots.forEach(slot => space -= assignUnit(slot, troops, space))
    for (const wave of attackInfo.A) {
        fill(wave.L.U, room.flankUnits)
        fill(wave.M.U, room.frontUnits)
        fill(wave.R.U, room.flankUnits)
    }
    fill(attackInfo.RW, room.courtyard)
    const empty = wave => [wave.L, wave.M, wave.R].every(side => side.U.every(([, amount]) => !amount) && side.T.every(([, amount]) => !amount))
    while (attackInfo.A.length > 1 && empty(attackInfo.A.at(-1)))
        attackInfo.A.pop()
}

events.on("eventStop", eventInfo => {
    if (eventInfo.EID != EVENT)
        return
    console.log("shuttingDownEvent", "eventEnded")
    reportStatus("waiting", "statusEventClosed")
    stopped = true
    boss = rift.NO_BOSS
    ladder = []
    levelPoints = 0
    lastGain = 0
    portal = undefined
    reportCard()
    wake()
})

events.on("configModified", reportCard)
xtHandler.on("bbs", (obj, result) => result == 0 && takeBoss(obj))
xtHandler.on("pep", (obj, result) => result == 0 && obj?.EID == EVENT && takePoints(obj.BLPP))

/** The loop that sends the attacks: at most one runs, whatever the event does meanwhile. */
let running

events.on("eventStart", eventInfo => {
    if (eventInfo.EID != EVENT)
        return
    movements.forEach(noteTravel)
    takeBoss(eventInfo.BSE)
    takePoints(eventInfo.BLPP)
    stopped = false
    reportStatus("running")
    running ??= attackLoop().catch(e => console.error(e)).finally(() => running = undefined)
})

async function attackLoop() {
    let saidNoBoss = false
    let saidCoveredLevel
    let portalMissing = false
    let warnedFallback = false
    let waitMs = 0

    while (!stopped) {
        const { options, autofill, horse } = settings()
        const army = await usableArmy(options, reportStatus)
        if (!army) {
            await nap(IDLE_MS)
            continue
        }
        if (!boss.active) {
            if (!saidNoBoss)
                console.log("riftNoBoss")
            saidNoBoss = true
            reportStatus("waiting", "statusRiftNoBoss")
            await waitForBoss(IDLE_MS)
            continue
        }
        saidNoBoss = false
        if (options.riftOnlyLevelRewards && levelRewardsCovered()) {
            if (saidCoveredLevel != boss.levelId)
                console.log("riftLevelRewardsReached", `${levelPoints}/${levelNeeded()}`)
            saidCoveredLevel = boss.levelId
            reportStatus("waiting", "statusRiftLevelRewards", { points: levelPoints, needed: levelNeeded() })
            await nap(untilNextLanding())
            continue
        }

        const source = pickSourceCastle(castles, kingdomID, options.sourceCastle, [AreaType.mainCastle])
        const castle = source.castle
        if (!castle) {
            await nap(IDLE_MS)
            continue
        }
        if (source.fellBack && !warnedFallback)
            console.warn("towersSourceCastleGone", castleName(castle))
        warnedFallback = source.fellBack

        await waitForClearLanding(shortestTravel(), CLEAR_LANDING_WAIT_MS)
        if (stopped)
            break
        const commander = await waitForCommanderAvailable(options.commanderWhiteList, undefined,
            (a, b) => b.getEffects(type).speedBonus - a.getEffects(type).speedBonus, __filename)
        waitMs = 0
        try {
            const attackInfo = await waitToAttack(async () => {
                if (stopped || !boss.active || (options.riftOnlyLevelRewards && levelRewardsCovered()))
                    return
                const areaInfo = await findPortal()
                if (!areaInfo) {
                    if (!portalMissing)
                        console.warn("riftPortalNotFound")
                    portalMissing = true
                    waitMs = NO_PORTAL_WAIT_MS
                    reportStatus("waiting", "statusRiftPortalNotFound", { minutes: NO_PORTAL_WAIT_MS / 60_000 })
                    return
                }
                portalMissing = false
                const lord = await openAttackScreen(castle, areaInfo, kingdomID, commander, { dryRun: options.dryRun })
                const effects = lord.getEffects(type)
                const attackInfo = getAttackInfo(kingdomID, castle, areaInfo, lord, DEFENDER_LEVEL, undefined, horse, effects.additionalWaves)
                const room = {
                    flankUnits: getAmountSoldiersFlank(DEFENDER_LEVEL, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(DEFENDER_LEVEL, effects.attackUnitAmountFront),
                    flankTools: getTotalAmountToolsFlank(DEFENDER_LEVEL, 0), frontTools: getTotalAmountToolsFront(DEFENDER_LEVEL),
                    courtyard: courtyardRoom(DEFENDER_LEVEL, effects),
                }
                const inventory = castle.unitInventory.filter(unit => rift.usableAgainstBoss(unit.unitInfo, boss.id, bossEffects))
                if (army.mode == "waves")
                    fillFromPlan(attackInfo, rift.withoutBlockedTools(army.waves, blockedByBoss), inventory, room, { kingdom: kingdomID, areaType: type })
                else
                    fillAutofill(attackInfo, inventory, autofill, room)
                await waitForClearLanding(travelByLord.get(commander.lordID), CLEAR_LANDING_HOLD_MS)
                if (stopped || !boss.active)
                    return
                return await sendAttack(attackInfo, kingdomID, areaInfo.x, areaInfo.y, { dryRun: options.dryRun })
            }, __filename)
            if (!attackInfo) {
                freeCommander(commander.lordID)
                if (waitMs > 0)
                    await nap(waitMs)
                continue
            }
            if (attackInfo.dryRun) {
                freeCommander(commander.lordID)
                await nap(DRY_RUN_WAIT_MS)
                continue
            }
            reportStatus("running")
            console.info("hittingTargetAttack", 'C', attackInfo.AAM.UM.L.VIS + 1, ' ', attackInfo.AAM.M.TA[1], ':', attackInfo.AAM.M.TA[2], " ", pretty(Math.round(1000000000 * Math.abs(Math.max(0, attackInfo.AAM.M.TT - attackInfo.AAM.M.PT))), 's'), "tillImpactAttack")
        } catch (e) {
            e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
            if (PORTAL_GONE.has(e))
                portal = undefined
            if (!boss.active)
                continue
            if (PORTAL_GONE.has(e))
                await nap(PORTAL_GONE_WAIT_MS)
            switch (e) {
                case "NOT_ENOUGH_CURRENCY1":
                    await nap(COINS_WAIT_MS)
                    break
                case "NO_MORE_TROOPS":
                    await waitForTroops(movement => movement.kingdomID == kingdomID && movement.targetAttack.extraData[0] == castle.id)
                    break
                case "ATTACK_LIMIT_REACHED":
                    await waitOutDailyLimit(reportStatus)
                    break
                case "WONT_REACH_IN_TIME":
                    console.log("shuttingDownEvent", "eventEnded")
                    stopped = true
                    break
                case "LORD_IS_USED":
                case "ATTACK_SCREEN_REFUSED":
                case "TARGETAREA_DOES_NOT_EXSIST":
                case "NO_TARGET":
                case "COOLING_DOWN":
                case "TIMED_OUT":
                case "MISSING_UNITS":
                case "CASTLE_LOCKED":
                case "LORD_TAKEN":
                case "CANT_START_NEW_ARMIES":
                    break
                default:
                    console.error(e)
                    reportStatus("error", "statusRiftRefused", { reason: String(e) })
                    stopped = true
            }
        }
    }
}

module.exports = { waiting: () => napping.size }
