const fs = require("fs")
/** How the forts are queued, by the choice of the `fortOrder` Select. "level" is what the plugin always did. */
const FORT_ORDERS = ["level", "nearest"]
/** The decoration the `decoration` Select buys from Luna's trade boat, as its package and its price in aquamarine. */
const DECORATIONS = [undefined, { PID: 3116, cost: 75000 }, { PID: 3118, cost: 75000 }, { PID: 3117, cost: 100000 }]
/** The attack tools kept in stock on the Storm Islands, as [option key, wodID]. */
const STORM_TOOLS = [["stockLadders", 614], ["stockRams", 611], ["stockMantlets", 620]]
/** `decoration` replaced the checkbox `buyDecoration`, which bought the Whale Lagoon. */
const decorationOption = () => ({
    type: "Select", key: "decoration", selection: ["No decoration", "Crab Rock", "Tide Garden", "Whale Lagoon"], default: 0,
    legacy: { from: { buyDecoration: false }, cases: [[{ buyDecoration: true }, 3]], otherwise: 0 },
})
if (require('node:worker_threads').isMainThread) {
    const { armyOptions, unitOrderOption, supplyOption } = require("../../army.js")
    const { stockOptions, spendOptions } = require("../../stockOptions.js")
    module.exports = {
        targets: [{ kingdom: 4, areaType: require("../../areaTypes.js").AreaType.stormTower }],
        checks: require("../../commanderOptions.js").commanderChecks,
        pluginOptions: [
            { type: "Select", key: "fortOrder", selection: ["Highest level first", "Nearest first"], default: 0 },
            { type: "Number", key: "minHitsLeft", min: 1, max: 10, unit: "attacks", default: 1 },
            { type: "Label", key: "easyForts", md: 2 },
            { type: "Checkbox", key: "allowLvl60Easy", default: true },
            { type: "Checkbox", key: "allowLvl70Easy", default: true },
            { type: "Checkbox", key: "allowLvl80Easy", default: true },
            { type: "", md: 3 },

            { type: "Label", key: "hardForts", md: 2 },
            { type: "Checkbox", key: "allowLvl40Hard", default: false },
            { type: "Checkbox", key: "allowLvl50Hard", default: false },
            { type: "Checkbox", key: "allowLvl60Hard", default: false },
            { type: "Checkbox", key: "allowLvl70Hard", default: false },
            { type: "Checkbox", key: "allowLvl80Hard", default: false },

            ...armyOptions({ sides: { left: true, right: true }, waves: 3, tools: [], unitOrder: "unitOrder", supply: "supply" }),
            unitOrderOption(),
            supplyOption(),
            { type: "Checkbox", key: "hardArmy", default: false },
            { type: "Waves", key: "hardWaves", showWhen: { key: "hardArmy", in: [1] } },

            { type: "Label", key: "aquaShop" },
            { type: "Checkbox", key: "buyCoins", default: true },
            decorationOption(),
            { type: "Checkbox", key: "buySkips5h", default: false },
            { type: "Checkbox", key: "buySkips24h", default: false },
            { type: "Checkbox", key: "buyXP", default: false },
            { type: "Checkbox", key: "buyDummyPeasants", default: false },
            { type: "Number", key: "aquaKeep", min: 0, max: 100_000_000, step: 1000, default: 0 },

            { type: "Label", key: "toolStock" },
            ...stockOptions(STORM_TOOLS),
            ...spendOptions(),

            { type: "Label", key: "other" },
            {
                type: "Checkbox",
                key: "useFeather",
                default: false
            },
            { type: "Checkbox", key: "useCoin", default: false },
            // { type: "Checkbox", key: "meadReplace", default: false },
            { type: "Checkbox", key: "resourceSend", default: false },
        ]
    }
    try {
        fs.accessSync(require("../../paths.js").extraPlugin("upgradeStormCargo.js"))
        module.exports.pluginOptions.push({
            type: "Checkbox",
            key: "upgradeStormForts"
        })
    }
    catch (e) {
        console.debug(e)
    }
    return module.exports.pluginOptions.push(...require("../../commanderOptions.js").commanderOptions(), { type: "Checkbox", key: "dryRun", default: false })
}


const { movementEvents, ClientCommands, AreaType, KingdomID, movements, castles, shopTurn } = require("../../protocols.js")
const { ask } = require("../../chores.js")
const { mapGrid, scanGrid, wholeMapRects, pacedBlockRead } = require("../../mapScan.js")
const { waitToAttack, waitOutDailyLimit, getAttackInfo, assignUnit, getAmountSoldiersFlank, getAmountSoldiersFront, getTotalAmountToolsFlank, getTotalAmountToolsFront, courtyardRoom, sendAttack, openAttackScreen, waitForCastleTroops, waitForCastleUnlock, refuseLockedCastle } = require("./attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("../commander.js")
const { sendXT, waitForResult, botConfig, events, xtHandler, playerInfo } = require("../../ggeBot.js")
const { marchDistance } = require("../../towers.js")
const { fillFromPlan, parseAutofill, orderUnits, eats, choice } = require("../../army.js")
const { usableArmy } = require("../../gamePresets.js")
const { readLegacy } = require("../../legacyOptions.js")
const stormClosing = require("../../stormClosing.js")
const { askTracker } = require("../ggeTracker.js")

const err = require("../../err.json")
const pretty = require('pretty-time')

const minTroopCount = 100
/** A fort the game refused as not ready (a refused screen, COOLING_DOWN) is left alone this long. */
const NOT_READY_HOLD_MS = 5 * 60_000
/** The attacks a fort takes before it sinks. Its extraData[4] counts those it took (docs/protocol/gge-tracker.md, `attacks_left`). */
const FORT_HITS = 10
/** A fort with too few attacks left is looked at again after this: other players may have sunk it, and the next one starts afresh. */
const FEW_HITS_HOLD_MS = 10 * 60_000
/** With an army of their own for the hard forts, forts whose army can't be filled wait this long while the others are attacked. */
const SHORT_ARMY_HOLD_MS = 60_000
/** The longest the plugin sleeps before it goes through the forts again. */
const LONGEST_WAIT_MS = 60 * 60_000
/** Fort -> when a refusal's hold on it ends. */
const heldUntil = new Map()
/** With the gge-tracker timetable, the runner is asked again once no ticked fort comes free later than this from now... */
const TIMETABLE_NEAR_END_MS = 30 * 60_000
/** ...and not sooner than this after the last ask. The runner keeps its own limits on reading the site. */
const TIMETABLE_ASK_GAP_MS = 15 * 60_000

/** The isle id each level box ticks. With none ticked the plugin hits DEFAULT_LEVELS. */
const LEVEL_BOXES = { allowLvl40Hard: 10, allowLvl50Hard: 11, allowLvl60Hard: 12, allowLvl70Hard: 13, allowLvl80Hard: 14, allowLvl60Easy: 7, allowLvl70Easy: 8, allowLvl80Easy: 9 }
const DEFAULT_LEVELS = [7, 8, 9, 13, 14]
const isHard = areaInfo => areaInfo.extraData[2] >= 10
const hitsLeft = areaInfo => FORT_HITS - areaInfo.extraData[4]
const NAME = require("path").basename(__filename, ".js")
/** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
function settings() {
    const options = readLegacy([decorationOption()], botConfig.plugins[NAME] ?? {})
    const ticked = Object.entries(LEVEL_BOXES).filter(([key]) => options[key]).map(([, level]) => level)
    return {
        options,
        autofill: parseAutofill(options),
        fortOrder: choice(FORT_ORDERS, options.fortOrder, "level"),
        decoration: choice(DECORATIONS, options.decoration, undefined),
        allowedLevels: ticked.length > 0 ? ticked : DEFAULT_LEVELS,
        minHitsLeft: Number(options.minHitsLeft) || 1,
    }
}
const reportStatus = require("../../pluginStatus.js").statusReporter(__filename)

/** The army for easy and for hard forts, the same one unless the player gave the hard forts waves of their own. Undefined once the status says why one can't be sent. */
async function usableArmies(options) {
    const easy = await usableArmy(options, reportStatus)
    if (!easy || !options.hardArmy)
        return easy && { easy, hard: easy }
    const hard = await usableArmy({ ...options, armyMode: "waves", waves: options.hardWaves }, reportStatus)
    return hard && { easy, hard }
}

// The extra plugins are required once, with the settings the bot started with.
const atStart = settings().options
if (atStart.upgradeStormForts) {
    try {
        require(require("../../paths.js").extraPlugin("upgradeStormCargo.js"))
    }
    catch (e) {
        console.warn(e)
    }
}
// if (atStart.meadReplace) {
//     try {
//         require("../meadReplaceStorm.js")
//     }
//     catch (e) {
//         console.warn(e)
//     }
// }
if (atStart.resourceSend) {
    try {
        require("../resourceSendStorm.js")
    }
    catch (e) {
        console.warn(e)
    }
}

const { pause } = require("../../pacing.js")
const kingdomID = KingdomID.stormIslands
const stormWatch = stormClosing.stormWatch(stormClosing.STORM_EVENT_ID, { xtHandler, activeEvent: require("../../protocols.js").activeEvent })
/** Set once every fort that is ready would be hit after the Storm event has ended. No attack is sent after that. */
let closing = false
const type = AreaType.stormTower

require("../../armourer.js").keepStocked("stormArmourer", STORM_TOOLS, kingdomID, () => settings().options, ["stormToolsBought", "stormToolsCoins"])

events.once("load", async () => {
    const castle = castles.find(e => e.kingdomID == kingdomID && e.areaInfo.type == AreaType.externalKingdom)
    /** Each package bought this session, by PID. `stock` is how many of a package the shop sells, and the plugin never asks for more. */
    const bought = new Map()
    let buying = false
    async function onResourceUpdate() {
        if (buying)
            return
        const nearlyFull = castle.getProductionData.maxAmountAqua <=
            Math.min(castle.getProductionData.maxAmountAqua, castle.aqua + 100000)
        if (!nearlyFull)
            return
        buying = true
        let boughtNow = 0
        try {
            const { options, decoration } = settings()
            const purchases = [
                { on: options.buyCoins, PID: 2798, cost: 75000, log: "broughtCoins" },
                { on: Boolean(decoration), ...decoration, log: "broughtDeco" },
                { on: options.buySkips5h, PID: 3122, cost: 40000, stock: 10, log: "boughtAquaSkips" },
                { on: options.buySkips24h, PID: 3123, cost: 40000, stock: 30, log: "boughtAquaSkips" },
                { on: options.buyXP, PID: 3114, cost: 10000, log: "broughtXP" },
                { on: options.buyDummyPeasants, PID: 248, cost: 1570, log: "boughtDummyPeasants" },
            ].filter(purchase => purchase.on)
            let aqua = Math.max(0, castle.aqua - Math.max(0, Number(options.aquaKeep) || 0))
            for (const { PID, cost, log, stock = Infinity } of purchases) {
                const count = Math.min(Math.floor(aqua / cost), stock - (bought.get(PID) ?? 0))
                aqua -= count * cost
                bought.set(PID, (bought.get(PID) ?? 0) + count)
                for (let i = 0; i < count; i++) {
                    if (boughtNow > 0)
                        await pause(2000, 6000)
                    const order = { PID, BT: 3, TID: -1, AMT: 1, KID: 4, AID: -1, PC2: -1, BA: 0, PWR: 0, _PO: -1 }
                    if (options.dryRun)
                        console.log("dryRunSbp", JSON.stringify(order))
                    else
                        await shopTurn(() => ask("sbp", order))
                    castle.aqua -= cost
                    boughtNow++
                    console.info(log)
                }
            }
        } finally {
            buying = false
        }
        if (boughtNow)
            castle.emit("resourceUpdate")
    }
    await onResourceUpdate()
    castle.on("resourceUpdate", onResourceUpdate)

    if (!await usableArmies(settings().options))
        return

    let areas = []
    /** Until when the easy and the hard forts wait for troops, while each has an army of its own. */
    const shortUntil = { easy: 0, hard: 0 }
    /** The sides whose shortage is in the log, until an army leaves for one again. */
    const shortSaid = new Set()
    const sideOf = areaInfo => isHard(areaInfo) ? "hard" : "easy"

    const sendHit = async () => {
        if (closing)
            return false
        const armies = await usableArmies(settings().options)
        if (!armies) {
            await new Promise(resolve => setTimeout(resolve, 60_000).unref())
            return true
        }
        const commander = await waitForCommanderAvailable(settings().options.commanderWhiteList, undefined,
            (a, b) => b.getEffects(type).lootBonus - a.getEffects(type).lootBonus, __filename)
        let target, army
        try {
            const attackInfo = await waitToAttack(async () => {
                refuseLockedCastle(castle)
                const { options, autofill, allowedLevels, minHitsLeft } = settings()
                let index = -1
                let tooLate = 0
                const timeSinceEpoch = Date.now()
                for (let i = 0; i < areas.length; i++) {
                    const areaInfo = areas[i]

                    if (movements.find(movement =>
                        movement.kingdomID == kingdomID &&
                        movement.targetAttack.x == areaInfo.x && movement.targetAttack.y == areaInfo.y))
                        continue

                    if ((areaInfo.timeSinceRequest + areaInfo.extraData[3] * 1000) - timeSinceEpoch > 0)
                        continue
                    if ((heldUntil.get(`${areaInfo.x}:${areaInfo.y}`) ?? 0) > timeSinceEpoch || shortUntil[sideOf(areaInfo)] > timeSinceEpoch)
                        continue

                    const look = await ClientCommands.preSpyInfo(areaInfo.x, areaInfo.y, kingdomID, false)
                    if (look?.areaInfo?.extraData && look.areaInfo !== areaInfo)
                        Object.assign(areaInfo, { extraData: look.areaInfo.extraData, timeSinceRequest: look.areaInfo.timeSinceRequest })
                    else if (look?.result) {
                        heldUntil.set(`${areaInfo.x}:${areaInfo.y}`, timeSinceEpoch + NOT_READY_HOLD_MS)
                        continue
                    }

                    if (!allowedLevels.includes(areaInfo.extraData[2]))
                        continue

                    if (areaInfo.extraData[3] > 0)
                        continue
                    
                    // Not shown on the map yet, as a timetable fort can be: looked at again after the hold, not on every pass.
                    if (areaInfo.extraData[5] != 0) {
                        heldUntil.set(`${areaInfo.x}:${areaInfo.y}`, timeSinceEpoch + NOT_READY_HOLD_MS)
                        continue
                    }

                    if (hitsLeft(areaInfo) < minHitsLeft) {
                        heldUntil.set(`${areaInfo.x}:${areaInfo.y}`, timeSinceEpoch + FEW_HITS_HOLD_MS)
                        console.info("stormFortFewHits", `${areaInfo.x}:${areaInfo.y}`, " - ", hitsLeft(areaInfo))
                        // Many forts can be low at once, and each look is a request to the game.
                        await pause(300, 900)
                        continue
                    }

                    if (!stormWatch.lands(marchDistance(castle.areaInfo, areaInfo))) {
                        tooLate++
                        continue
                    }

                    index = i
                    break
                }
                if (index == -1) {
                    if (tooLate > 0) {
                        closing = true
                        console.warn("stormClosingStopped")
                        reportStatus("stopped", "statusStormClosing")
                    }
                    return
                }

                const areaInfo = target = areas[index]
                army = armies[sideOf(areaInfo)]
                const lord = await openAttackScreen(castle, areaInfo, kingdomID, commander, { dryRun: options.dryRun })
                if (areaInfo.extraData[3] > 0 && !options.dryRun)
                    return

                const level = {
                    7: 60,
                    8: 70,
                    9: 80,
                    10: 40,
                    11: 50,
                    12: 60,
                    13: 70,
                    14: 80,
                }[areaInfo.extraData[2]]

                if (army.mode == "waves") {
                    const effects = lord.getEffects(type)
                    const planned = getAttackInfo(kingdomID, castle, areaInfo, lord, level, undefined, options, effects.additionalWaves)
                    planned.LP = 3
                    fillFromPlan(planned, army.waves, castle.unitInventory, {
                        flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
                        flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level),
                        courtyard: courtyardRoom(level, effects),
                    }, { kingdom: kingdomID, areaType: type })
                    return await sendAttack(planned, kingdomID, areaInfo.x, areaInfo.y, { dryRun: options.dryRun })
                }

                const attackerMeleeTroops = []
                const attackerRangeTroops = []
                const attackerWallTools = []

                for (let i = 0; i < castle.unitInventory.length; i++) {
                    const unit = castle.unitInventory[i]
                    if (unit.amount <= 0)
                        continue

                    if (
                        unit.unitInfo.toolCategory &&
                        unit.unitInfo.usageEventID == undefined &&
                        unit.unitInfo.allowedToAttack == undefined &&
                        unit.unitInfo.typ == 'Attack' &&
                        unit.unitInfo.amountPerWave == undefined
                    ) {
                        if (unit.unitInfo.wallBonus)
                            attackerWallTools.push(unit)
                    }
                    else if (unit.unitInfo.fightType == 0 && !unit.unitInfo.beefSupply) {
                        if (!eats(autofill.supply, unit.unitInfo))
                            continue
                        if (unit.unitInfo.role == "melee")
                            attackerMeleeTroops.push(unit)
                        else if (unit.unitInfo.role == "ranged")
                            attackerRangeTroops.push(unit)
                    }
                }

                let allTroopCount = 0

                attackerRangeTroops.forEach(e => allTroopCount += e.amount)
                attackerMeleeTroops.forEach(e => allTroopCount += e.amount)

                if (allTroopCount < minTroopCount)
                    throw "NO_MORE_TROOPS"

                orderUnits(attackerMeleeTroops, autofill.unitOrder)
                orderUnits(attackerRangeTroops, autofill.unitOrder)

                const commanderStats = lord.getEffects(type)
                const attackInfo = getAttackInfo(kingdomID, castle, areaInfo, lord, level, 3, options, commanderStats.additionalWaves)
                const maxTroopFlank = getAmountSoldiersFlank(level, commanderStats.attackUnitAmountFlank)
                const maxToolsFlank = 10

                attackInfo.LP = 3
                attackInfo.A.forEach((wave, index) => {
                    let maxTroops = maxTroopFlank
                    let maxTools = maxToolsFlank
                    if (index == 0) {
                        wave.L.T.forEach(unitSlot =>
                            maxTools -= assignUnit(unitSlot,
                                attackerWallTools, maxTools))
                    }

                    wave.L.U.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerMeleeTroops.length <= 0 ?
                            attackerRangeTroops : attackerMeleeTroops, maxTroops))
                    maxTroops = maxTroopFlank
                    wave.R.U.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerMeleeTroops.length <= 0 ?
                            attackerRangeTroops : attackerMeleeTroops, maxTroops))
                })

                return await sendAttack(attackInfo, kingdomID, areaInfo.x, areaInfo.y, { dryRun: options.dryRun })
            }, __filename)

            if (!attackInfo || attackInfo.dryRun) {
                freeCommander(commander.lordID)
                return false
            }

            reportStatus("running")
            shortSaid.delete(sideOf(target))
            stormWatch.learn(attackInfo.AAM.M.TT - attackInfo.AAM.M.PT, marchDistance(castle.areaInfo, { x: attackInfo.AAM.M.TA[1], y: attackInfo.AAM.M.TA[2] }))
            console.info("hittingTargetAttack", 'C', attackInfo.AAM.UM.L.VIS + 1, ' ', attackInfo.AAM.M.TA[1], ':', attackInfo.AAM.M.TA[2], " ", pretty(Math.round(1000000000 * Math.abs(Math.max(0, attackInfo.AAM.M.TT - attackInfo.AAM.M.PT))), 's'), "tillImpactAttack")
            return true
        } catch (e) {
            e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
            if (target && (e == "ATTACK_SCREEN_REFUSED" || e == "COOLING_DOWN"))
                heldUntil.set(`${target.x}:${target.y}`, Date.now() + NOT_READY_HOLD_MS)
            switch (e) {
                case "NO_MORE_TROOPS": {
                    const side = sideOf(target), other = side == "hard" ? "easy" : "hard"
                    if (armies.easy == armies.hard || shortUntil[other] > Date.now()) {
                        shortUntil.easy = shortUntil.hard = 0
                        await waitForCastleTroops(castle, __filename, army.waves)
                    }
                    else {
                        shortUntil[side] = Date.now() + SHORT_ARMY_HOLD_MS
                        if (!shortSaid.has(side))
                            console.info("stormSideShort", side == "hard" ? "hardForts" : "easyForts")
                        shortSaid.add(side)
                    }
                    return true
                }
                case "CASTLE_LOCKED":
                    await waitForCastleUnlock(castle, __filename)
                    return true
                case "LORD_IS_USED":
                case "ATTACK_SCREEN_REFUSED":
                case "COOLING_DOWN":
                case "TIMED_OUT":
                case "MISSING_UNITS":
                case "LORD_TAKEN":
                case "CANT_START_NEW_ARMIES":
                    return true
                case "ATTACK_LIMIT_REACHED":
                    await waitOutDailyLimit(reportStatus)
                    return true
                default:
                    throw e
            }
        }
    }
    const byDistance = (a, b) =>
        (Math.pow(castle.areaInfo.x - a.x, 2) + Math.pow(castle.areaInfo.y - a.y, 2)) -
        (Math.pow(castle.areaInfo.x - b.x, 2) + Math.pow(castle.areaInfo.y - b.y, 2))
    /** Puts the forts in the order they are tried: nearest first, or by level and then the most hits left, the nearest first among equals. */
    const queueForts = () => settings().fortOrder == "nearest" ? areas.sort(byDistance) : areas.sort(byLevelThenHitsLeft)
    const byLevelThenHitsLeft = (a, b) => {
        if ((a.extraData[2] % 10) > (b.extraData[2] % 10))
            return -1
        if ((a.extraData[2] % 10) < (b.extraData[2] % 10))
            return 1
        // [4] counts the hits taken, so the fort with the most left goes first.
        if (a.extraData[4] < b.extraData[4])
            return -1
        if (a.extraData[4] > b.extraData[4])
            return 1

        return 0
    }

    const keyOf = areaInfo => `${areaInfo.x}:${areaInfo.y}`
    const underAttack = areaInfo => movements.some(movement =>
        movement.kingdomID == kingdomID && movement.targetAttack.x == areaInfo.x && movement.targetAttack.y == areaInfo.y)
    const readyAt = areaInfo => Math.max(areaInfo.timeSinceRequest + areaInfo.extraData[3] * 1000, heldUntil.get(keyOf(areaInfo)) ?? 0, shortUntil[sideOf(areaInfo)])

    async function scanMap() {
        areas = []
        if (mapGrid) {
            areas.push(...(await scanGrid(ClientCommands.getAreaInfo, kingdomID, castle.areaInfo, ai => ai.type == type)).sort(byDistance))
            queueForts()
            while (await sendHit());
        }
        if (areas.length == 0) {
            for (const rect of wholeMapRects(castle.areaInfo.x, castle.areaInfo.y)) {
                areas.push(...(await pacedBlockRead(ClientCommands.getAreaInfo, kingdomID, rect))
                    .areaInfo.filter(ai => ai.type == type).sort(byDistance))

                if (areas.every(ai => ![7, 8, 9].includes(ai.extraData[2]))) //Find and hit a good one before continuing scanning
                    continue

                queueForts()
                while (await sendHit());
            }
        }
    }

    /**
     * Fills the list from the gge-tracker timetable, when the player opted in and the runner has it: every fort of a ticked
     * level, also the ones not shown yet, in the shape the game's map data has. A fort the bot has newer game data on keeps
     * it, and a fort an army is on the way to stays. False when there is no timetable.
     */
    let usingTimetable = false
    let askedAt = 0
    async function useTimetable() {
        askedAt = Date.now()
        const timetable = await askTracker({ kind: "stormForts" })
        if (!timetable.ok) {
            if (timetable.error != "off")
                console.info("stormTimetableUnavailable", timetable.error)
            return false
        }
        const known = new Map(areas.map(areaInfo => [keyOf(areaInfo), areaInfo]))
        const now = Date.now()
        const { allowedLevels } = settings()
        const listed = timetable.forts.filter(fort => allowedLevels.includes(fort.isleID)).map(fort => {
            const old = known.get(keyOf(fort))
            return old && old.timeSinceRequest > fort.updatedAt ? old : {
                type, x: fort.x, y: fort.y,
                extraData: [0, 0, fort.isleID, Math.max(0, (fort.availableAt - now) / 1000), fort.victories, fort.visible ? 0 : 1],
                timeSinceRequest: now,
            }
        })
        const listedKeys = new Set(listed.map(keyOf))
        areas = listed.concat(areas.filter(areaInfo => !listedKeys.has(keyOf(areaInfo)) && underAttack(areaInfo)))
        queueForts()
        if (!usingTimetable)
            console.info("stormTimetableUsed", listed.length)
        usingTimetable = true
        return true
    }
    /** No fort of a ticked level that nobody of ours is attacking comes free later than TIMETABLE_NEAR_END_MS from now. */
    const timetableNearEnd = () => !areas.some(areaInfo =>
        settings().allowedLevels.includes(areaInfo.extraData[2]) && !underAttack(areaInfo) && readyAt(areaInfo) > Date.now() + TIMETABLE_NEAR_END_MS)

    if (await useTimetable())
        while (await sendHit());
    else
        await scanMap()

    while (!closing) {
        if (usingTimetable && timetableNearEnd() && Date.now() - askedAt >= TIMETABLE_ASK_GAP_MS && !await useTimetable()) {
            usingTimetable = false
            await scanMap()
        }
        let minimumTimeTillHit = Infinity
        const { allowedLevels } = settings()

        for (let i = 0; i < areas.length; i++) {
            const areaInfo = areas[i]

            if (!allowedLevels.includes(areaInfo.extraData[2]))
                if (((areaInfo.timeSinceRequest + areaInfo.extraData[3] * 1000) - Date.now()) <= 0)
                    continue

            if (underAttack(areaInfo))
                continue

            minimumTimeTillHit = Math.min(minimumTimeTillHit, readyAt(areaInfo))
        }

        // With every fort out of the running there is no next one to wait for, and a timer can't take Infinity.
        const time = Math.min(Math.max(0, minimumTimeTillHit - Date.now()), LONGEST_WAIT_MS)
        console.info("waitingForNextPossibleHit", Math.round(time / 1000), "waitingForNextPossibleHit2")
        await new Promise(r => setTimeout(r, time).unref())

        while (await sendHit());
    }
})