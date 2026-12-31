if (require('node:worker_threads').isMainThread)
    return module.exports = {
        targets: [{ kingdom: 0, areaType: require("../../areaTypes.js").AreaType.khanCamp }],
        checks: require("../../commanderOptions.js").commanderChecks,
        pluginOptions: [
            {
                type: "Select",
                key: "eventDifficulty",
                selection: [
                    "Classic",
                    "Easy",
                    "Easy+",
                    "Intermediate",
                    "Intermediate+",
                    "Hard",
                    "Hard+",
                    "Expert",
                    "Expert+",
                    "Master",
                    "Master+",
                    "Archmaster"
                ],
                default: "4"
            },
            { type: "CastlePicker", key: "sourceCastle", kingdom: 0, default: null },
            ...require("../../commanderOptions.js").commanderOptions(),
            { type: "SkipTypes", key: "skipTypes", default: null },
            ...require("../../army.js").armyOptions({ sides: { left: true, front: true, right: true, courtyard: true }, waves: "all", tools: ["noChests", "lowValueChests", "eventWallToolsFirst"], whenNoTools: "eventTools", unitOrder: "unitOrder", supply: "supply" }),
            {
                type: "Checkbox",
                key: "eventWallToolsFirst",
                default: false,
                army: "autofill"
            },
            {
                type: "Checkbox",
                key: "lowValueChests",
                default: false,
                army: "autofill"
            },
            ...require("../../khan.js").khanWaveOptions(),
            {
                type: "Checkbox",
                key: "useFeather",
                default: false
            },
            {
                type: "Checkbox",
                key: "useCoin",
                default: true
            },
            { type: "Checkbox", key: "spyWaveOne", default: false },
            { type: "Checkbox", key: "spyWaveRanged", default: true },
            {
                type: "Checkbox",
                key: "noChests",
                army: "autofill",
                default: false
            },
            require("../../army.js").unitOrderOption(),
            require("../../army.js").supplyOption(require("../../army.js").SUPPLY_SWITCHES),
            {
                type: "Text",
                key: "scoreShutoff",
                default: ""
            },
            ...require("../../khan.js").khanChainOptions(),
            {
                type: "Checkbox",
                key: "dryRun",
                default: false
            }
        ]

    }

const { spendSkip } = require("../skips.js")
const { oneSkipPerCamp } = require("../../campSkips.js")
const { campLandings } = require("../../campLandings.js")
const { movementEvents, movements, castles, AreaType, KingdomID, ClientCommands, ClassTypes } = require("../../protocols.js")
const { waitToAttack, waitOutDailyLimit, getAttackInfo, assignUnit, fillEventTools, getTotalAmountToolsFlank, getTotalAmountToolsFront, getAmountSoldiersFlank, getAmountSoldiersFront, courtyardRoom, sendAttack, openAttackScreen, waitForCastleTroops, waitForCastleUnlock, refuseLockedCastle, resyncUnits, spyTarget, spyWave, NO_SPY_REPORT_WAIT_MS } = require("./attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("../commander.js")
const { sendXT, xtHandler, events, playerInfo, botConfig } = require("../../ggeBot.js")
const { settleDifficulty } = require("../../eventDifficulty.js")
const { keepDefence } = require("../../khanDefence.js")
const { ask } = require("../../chores.js")
const { shareKhanRage } = require("../../khanRage.js")
const { isLocked } = require("../../castleLock.js")
const { pickSourceCastle, castleName } = require("../../towers.js")
const err = require("../../err.json")

const nomadCampsClassic = require("../../paths.js").loadItem("nomadCamps")

const { fillFromPlan, withoutFirstWave, parseAutofill, orderUnits, eats, supplyOption, SUPPLY_SWITCHES } = require("../../army.js")
const { usableArmy } = require("../../gamePresets.js")
const { readLegacy } = require("../../legacyOptions.js")
const { khanWaveOptions, parseKhan, waveKind, spyToolOrder, isTaunt, incomingTaunts, tauntHold, defenceGate, defendersIn, defenceResult, tauntLandings, DEFENCE_TOOLS } = require("../../khan.js")
const { holdingsOf, gained, loadRewardNames, rewardLine } = require("../../khanRewards.js")
const NAME = require("path").basename(__filename, ".js")
/** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
function settings() {
    const options = readLegacy([...khanWaveOptions(), supplyOption(SUPPLY_SWITCHES)], botConfig.plugins[NAME] ?? {})
    return { options, khan: parseKhan(options), autofill: parseAutofill(options) }
}
const reportStatus = require("../../pluginStatus.js").statusReporter(__filename)
reportStatus("waiting", "statusEventClosed")
const eventAutoScalingCamps = require("../../paths.js").loadItem("eventAutoScalingCamps")
const pretty = require('pretty-time')

const kingdomID = KingdomID.greatEmpire
const type = AreaType.khanCamp
const minTroopCount = 100
const eventID = 72
const troopBlackList = [277, 34, 35]

let campRageNeeded = NaN
let campLevel = NaN
/** Takes the rage a full bar needs, and the camp's level, from the camp the player fights. */
function learnCamp(camp) {
    const row = eventAutoScalingCamps.find(campInfo => campInfo.eventAutoScalingCampID == camp.extraData[6])
    campRageNeeded = row.playerRageCap
    campLevel = Number(row.camplevel)
}
/** The defence keeper, started with the first run of the event. */
let defence

let saidOutOfSkips = false
/** The castle this run attacks from. No skip is spent while Auto Station has it locked. */
let attacksFrom
/** Skips the camp's wait. With no skip left the camp is attacked when it is ready on its own, instead of the plugin stopping. */
const skipTarget = oneSkipPerCamp(async areaInfo => {
    while (areaInfo.extraData[2] > 0 && !isLocked(attacksFrom)) {
        const skip = spendSkip(areaInfo.extraData[2], settings().options.skipTypes)
        if (skip == undefined) {
            if (!saidOutOfSkips)
                console.warn("campOutOfSkips")
            saidOutOfSkips = true
            break
        }

        const { result } = await ClientCommands.skipTarget(type, areaInfo.x, areaInfo.y, kingdomID, skip)

        if (result != 0)
            break
        saidOutOfSkips = false
    }
})
const ownLandings = campLandings({ type, kingdomID, skipTarget })
/** With no attack to send now, the plugin looks again after this long at least and at most, in milliseconds. */
const IDLE_MS = [5_000, 60_000]
/** While no Khan camp is found the wait before the next look doubles from the first to the second, in milliseconds. */
const NO_CAMP_MS = [30_000, 10 * 60_000]
/** Short of coins, the plugin waits this long before it tries again. */
const COINS_WAIT_MS = 10 * 60_000
/** While hits are paused for incoming taunts, the count is looked at again after this long, in milliseconds. */
const TAUNT_RECHECK_MS = 20_000

movementEvents.on("outgoing", async (/** @type {import("../../protocols.js").ClassTypes.Movement} */ movement) => {
    if (movement.owner?.ownerID != playerInfo.playerID)
        return

    if (movement.targetAttack.type != type)
        return

    learnCamp(movement.targetAttack)
})

movementEvents.on("returning", (/** @type {import("../../protocols.js").ClassTypes.Movement} */ movement) => {
    if (movement.owner?.ownerID != playerInfo.playerID)
        return

    if (movement.sourceAttack.type != type)
        return

    learnCamp(movement.sourceAttack)
    skipTarget(movement.sourceAttack).catch(e => console.warn(e))
    ownLandings.cameHome(movement)
})

let nomadsPoints = 0
let quit = false
let defenceShort = false
let defenceLost = false
let rage = 0
/** Whether the game has reported the rage bar this run, the total rage it then gave, and what the last hit added to it. */
let rageSeen = false
let rageEarned = NaN
let lastGain
let lastGainAt
let eventOpen = false
/** The hold logged last, so a hold is announced when it starts or changes and never once per `rpr`. */
let announced

const HOLD_WARNINGS = {
    defenceShort: "khanTauntHeldDefenceShort", defenceLost: "khanTauntHeldDefenceLost",
    defendersShort: "khanTauntHeldDefendersShort", toolsShort: "khanTauntHeldToolsShort", defenceUnread: "khanTauntHeldDefenceUnread",
}
/** The status of each hold the defender gate sets, with the counts the status text shows. */
const GATE_STATUS = { defendersShort: "statusKhanTauntDefendersShort", toolsShort: "statusKhanTauntToolsShort", defenceUnread: "statusKhanTauntDefenceUnread" }
/** A held taunt checks the defence again after this long, and a check this recent still stands when the bar fills, in milliseconds. */
const GATE_RECHECK_MS = 5 * 60_000
const GATE_FRESH_MS = 60_000

/** The last look at the defence for `tauntMinDefenders`: `{ hold, at, ...counts }`, with no `hold` when the castle passed. */
let gate
let gateChecking = false
let gateTimer

function announce(hold, counts = {}) {
    if (hold == announced)
        return
    const before = announced
    announced = hold
    const { hold: _, at, ...numbers } = counts
    if (HOLD_WARNINGS[hold])
        console.warn(HOLD_WARNINGS[hold], ...Object.values(numbers))
    else if (!hold && HOLD_WARNINGS[before])
        console.info("khanTauntsResumed")
}

/** Reports the plugin as running, with the reason a taunt is held when the defender gate holds it. */
/** The running status when no taunt is held: the source castle the attacks fell back to, if they did. */
let runningFallback = []

function reportRunning() {
    const { hold, at, ...counts } = gate ?? {}
    if (hold)
        reportStatus("running", GATE_STATUS[hold], counts)
    else
        reportStatus("running", ...runningFallback)
}

/**
 * The defensive troops a `dfc` reply's storage (`gui.I`) holds, as Lazy Lord reads them (low confidence: our own capture's
 * `gui.I` listed tools only), or the castle's own count when the reply has none.
 */
function defendersFrom(reply, castle) {
    if (!Array.isArray(reply?.gui?.I) || !ClassTypes.UnitInventory)
        return defendersIn(castle.unitInventory)
    return defendersIn(new ClassTypes.UnitInventory(reply.gui).unitInventory)
}

/** Looks at the main castle's defence and holds the taunt while it has too few troops or tools. Runs again after a hold. */
async function checkGate() {
    if (gateChecking)
        return
    gateChecking = true
    let verdict
    try {
        const castle = castles.find(e => e.kingdomID == kingdomID && e.areaInfo.type == AreaType.mainCastle)
        const { reply, result } = await ask("dfc", { CX: castle.areaInfo.x, CY: castle.areaInfo.y, AID: castle.id, KID: -1 })
        verdict = result == 0
            ? defenceGate(reply, defendersFrom(reply, castle), settings().khan.tauntMinDefenders, incomingTaunts(movements, playerInfo.playerID, type))
            : { hold: "defenceUnread" }
    } catch (error) {
        console.warn(error)
        verdict = { hold: "defenceUnread" }
    } finally {
        gateChecking = false
    }
    gate = { ...verdict, at: Date.now() }
    clearTimeout(gateTimer)
    if (gate.hold) {
        gateTimer = setTimeout(checkGate, GATE_RECHECK_MS)
        gateTimer.unref?.()
    }
    reportRunning()
    tryTaunt()
}

const gated = () => settings().khan.tauntMinDefenders > 0
function currentHold() {
    const { options, khan } = settings()
    return tauntHold({ tabletsOnly: khan.tabletsOnly, dryRun: options.dryRun, quit, defenceLost, defenceShort, gate: gated() ? gate?.hold : undefined })
}

shareKhanRage(() => eventOpen || rageSeen
    ? { rage, needed: Number(campRageNeeded), campLevel, lastGain, lastGainAt, eventRunning: eventOpen, hold: currentHold() }
    : undefined)
events.once("unload", () => shareKhanRage())

/**
 * The game does not answer a taunt that works: it empties the rage bar (`rpr` below the cap) within a second, as our own
 * capture shows, and answers `lta` only with an error. No drop within this long means the taunt is not confirmed.
 */
const TAUNT_CONFIRM_MS = 15_000
/** Set from an `lta` until its outcome is known, so a second full bar meanwhile sends no second taunt. */
let tauntSent = false

/** Resolves true once the rage bar drops below `cap`, false on an `lta` error or after TAUNT_CONFIRM_MS. */
const tauntOutcome = cap => new Promise(resolve => {
    const done = taunted => {
        clearTimeout(timer)
        xtHandler.off("rpr", onRage)
        xtHandler.off("lta", onReply)
        resolve(taunted)
    }
    const onRage = (obj, result) => {
        if (Number(result) == 0 && obj?.EID == eventID && Number(obj.PCRP) < cap)
            done(true)
    }
    const onReply = (_, result) => {
        if (Number(result) != 0)
            done(false)
    }
    const timer = setTimeout(() => done(false), TAUNT_CONFIRM_MS)
    timer.unref?.()
    xtHandler.on("rpr", onRage)
    xtHandler.on("lta", onReply)
})

/** Spends the full rage bar on a taunt unless something holds it. Called with each `rpr` and whenever a hold clears. */
async function tryTaunt() {
    const hold = currentHold()
    announce(hold, gate)
    if (hold || tauntSent || !(rage >= campRageNeeded))
        return
    if (gated() && !(gate && Date.now() - gate.at <= GATE_FRESH_MS))
        return void checkGate()
    console.info("rageTrigger")
    tauntSent = true
    const taunted = tauntOutcome(Number(campRageNeeded))
    try {
        await sendXT("lta", JSON.stringify({ AV: 0, EID: eventID }))
        if (await taunted)
            console.info("khanTaunted")
        else
            console.warn("khanTauntNotConfirmed")
    } catch (error) {
        console.warn("khanTauntNotConfirmed")
        console.debug("lta", error)
    } finally {
        tauntSent = false
    }
}

xtHandler.on("rpr", ({ EID, PCRP, PTRP }) => {
    if (EID != eventID)
        return

    if (PTRP > rageEarned) {
        lastGain = PTRP - rageEarned
        lastGainAt = Date.now()
    }
    rageEarned = Number(PTRP)
    rageSeen = true
    rage = PCRP
    if (rage > campRageNeeded)
        console.warn("rageTooHigh")
    tryTaunt()
})

const landings = tauntLandings()
const seenTaunts = new Set()

movementEvents.on("outgoing", (/** @type {import("../../protocols.js").ClassTypes.Movement} */ march) => {
    if (!isTaunt(march, playerInfo.playerID, type) || seenTaunts.has(march.id))
        return
    seenTaunts.add(march.id)
    landings.expect(Date.now() + Math.max(0, march.totalTime - (march.deltaTime - Date.now())))
})

/** The player's mystery boxes, keys and construction items as the game last listed them, by the command that lists each. */
const holdings = {}
for (const command of ["gls", "gii"])
    xtHandler.on(command, (reply, result) => {
        if (Number(result) == 0)
            holdings[command] = holdingsOf(command, reply)
    })
/** How long after a battle report its reward pushes have all come in, in milliseconds. They came within 0.2 s. */
const REWARDS_SETTLE_MS = 3000
let rewardNames
/** Logs what a defended taunt paid: how far the holdings rose from the battle report to a moment after it. */
function logTauntRewards() {
    const before = { ...holdings }
    setTimeout(() => {
        const gains = Object.keys(holdings).flatMap(command => gained(before[command], holdings[command]))
        if (gains.length == 0)
            return
        rewardNames ??= loadRewardNames()
        console.info("khanTauntRewards", rewardLine(gains, rewardNames))
    }, REWARDS_SETTLE_MS).unref?.()
}

xtHandler.on("sne", ({ MSG }) => {
    for (const message of Array.isArray(MSG) ? MSG : []) {
        const result = defenceResult(message, playerInfo.playerID)
        if (!result || !landings.claim(Date.now()))
            continue
        if (result == "held") {
            console.info("khanDefenceHeld")
            logTauntRewards()
        }
        else {
            console.warn("khanDefenceLost")
            defenceLost = true
            tryTaunt()
        }
    }
})

xtHandler.on("pep", ({ EID, OP }) => {
    if (EID != eventID)
        return

    nomadsPoints = Number(OP[0])

    if (quit)
        return

    const shutoff = Number(settings().options.scoreShutoff)
    if (shutoff > 0 && nomadsPoints >= shutoff) {
        console.log("shuttingDownEvent", "scoreReached")
        reportStatus("stopped", "statusScoreReached", { score: nomadsPoints })
        quit = true
    }
})
events.on("eventStop", ({ EID }) => {
    if (EID != eventID)
        return

    eventOpen = false
    // A lost defence holds taunts through reconnects, which start the event again, and only until the event ends.
    defenceLost = false
    clearTimeout(gateTimer)
    gate = undefined
    if (quit)
        return

    console.log("shuttingDownEvent", "eventEnded")
    reportStatus("waiting", "statusEventClosed")
    quit = true
})
events.on("eventStart", async ({ EID, EDID }) => {
    if (EID != eventID)
        return

    eventOpen = true
    const { options, khan } = settings()
    const settled = await settleDifficulty(eventID, EDID, options.eventDifficulty)
    if (settled.refused) {
        console.warn("campDifficultyRefused", settled.refused)
        return reportStatus("waiting", "statusCampDifficultyRefused")
    }
    EDID = settled.EDID
    let classic = false

    if ([-1, 0].includes(EDID))
        classic = true

    // The Khan's attacks land on the main castle, so its defence is kept there wherever the hits leave from.
    const main = castles.find(e => e.kingdomID == kingdomID && e.areaInfo.type == AreaType.mainCastle)
    const source = pickSourceCastle(castles, kingdomID, options.sourceCastle, [AreaType.mainCastle])
    const castle = attacksFrom = source.castle
    runningFallback = source.fellBack ? ["statusCampCastleFallback", { castle: castleName(castle) }] : []
    if (source.fellBack)
        console.warn("campSourceCastleGone", castleName(castle))

    if (!await usableArmy(options, reportStatus))
        return

    quit = false
    reportRunning()
    if (khan.keepDefence) {
        defence ??= keepDefence({
            castle: main, kingdomID, isTaunt: march => isTaunt(march, playerInfo.playerID, type), dryRun: options.dryRun,
            onChecked: ({ missing }) => {
                defenceShort = missing > 0
                tryTaunt()
            },
        })
        defence.refill()
    }
    tryTaunt()

    const campInfoOf = areaInfo => classic ? nomadCampsClassic.find(obj => areaInfo.extraData[1] == obj.id) :
        eventAutoScalingCamps.find(obj => areaInfo.extraData[6] == obj.eventAutoScalingCampID)
    const levelOf = campInfo => Number(classic ? (80 + campInfo.countVictory) : campInfo.camplevel)

    /** The `cra` the wave plan makes for the camp, its troops and tools taken out of `inventory`. Throws "NO_MORE_TROOPS" when that holds too few. */
    function planAttack(waves, inventory, { areaInfo, level, lord, ride }) {
        const effects = lord.getEffects(type)
        const planned = getAttackInfo(kingdomID, castle, areaInfo, lord, level, undefined, ride, effects.additionalWaves)
        return fillFromPlan(planned, waves, inventory, {
            flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
            flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level),
            courtyard: courtyardRoom(level, effects),
        }, { kingdom: kingdomID, areaType: type })
    }

    const isAttackTroop = (info, supply) => info.fightType == 0 && !info.beefSupply && info.ragePointBonus == undefined && info.khanTabletBooster == undefined &&
        eats(supply, info) && !troopBlackList.includes(info.wodID) && ["melee", "ranged"].includes(info.role)

    /** Whether the last attack found too few troops. */
    let shortOfTroops = false
    /**
     * Throws "NO_MORE_TROOPS" while the castle still holds too few troops after an attack that found so, before a skip
     * is spent on the camp. A first wave filled from a spy report can't be counted before the spies go.
     */
    async function checkTroops(army, commander, areaInfo) {
        const { options, autofill } = settings()
        if (!shortOfTroops || options.dryRun || options.spyWaveOne)
            return
        await resyncUnits()
        if (army.mode == "waves")
            planAttack(army.waves, castle.unitInventory.map(unit => ({ ...unit })), { areaInfo, level: levelOf(campInfoOf(areaInfo)), lord: commander, ride: options })
        else if (castle.unitInventory.reduce((sum, unit) => sum + (isAttackTroop(unit.unitInfo, autofill.supply) ? unit.amount : 0), 0) < minTroopCount)
            throw "NO_MORE_TROOPS"
    }

    /** When the camp the plugin last saw is ready, for the wait when there is nothing to send. */
    let campReadyAt = 0
    /** The wait before the next look while no camp is found, or 0 while one is. */
    let noCampWait = 0
    while (!quit) {
        const taunts = incomingTaunts(movements, playerInfo.playerID, type)
        const { pauseAtTaunts } = settings().khan
        if (pauseAtTaunts > 0 && taunts >= pauseAtTaunts) {
            reportStatus("waiting", "statusKhanTauntsPaused", { taunts, limit: pauseAtTaunts })
            await new Promise(resolve => setTimeout(resolve, TAUNT_RECHECK_MS).unref())
            continue
        }
        const army = await usableArmy(settings().options, reportStatus)
        if (!army) {
            await new Promise(resolve => setTimeout(resolve, IDLE_MS[1]).unref())
            continue
        }
        reportRunning()
        const commander = await waitForCommanderAvailable(settings().options.commanderWhiteList, undefined, undefined, __filename)
        let noCamp = false
        try {
            const attackInfo = await waitToAttack(async turn => {
                refuseLockedCastle(castle)
                const { options, khan, autofill } = settings()
                // The camp moves after a win, so it is found again before each attack, as Lazy Lord's plugin does.
                const { areaInfo, result } = await ClientCommands.getNextMapObject(type, kingdomID)
                noCamp = err[result] == "NO_WORLDMAPOBJECT_FOUND"
                if (!areaInfo?.extraData)
                    return
                noCampWait = 0
                await checkTroops(army, commander, areaInfo)
                if (!options.dryRun)
                    await skipTarget(areaInfo)
                campReadyAt = (areaInfo.timeSinceRequest ?? Date.now()) + (Number(areaInfo.extraData[2]) || 0) * 1000
                if (areaInfo.extraData[2] > 0 && !options.dryRun)
                    return
                // Players see the spy report stay on the Khan from attack to attack, so one trip is enough.
                const { lord, report } = options.spyWaveOne
                    ? await spyTarget(turn, { castle, areaInfo, kingdomID, commander, horse: options, dryRun: options.dryRun, reuseReport: true })
                    : { lord: await openAttackScreen(castle, areaInfo, kingdomID, commander, { dryRun: options.dryRun }) }
                if (areaInfo.extraData[2] > 0 && !options.dryRun)
                    return

                const campInfo = campInfoOf(areaInfo)
                const level = levelOf(campInfo)
                const context = { level, extraData: areaInfo.extraData, campID: campInfo?.eventAutoScalingCampID ?? campInfo?.id, dryRun: options.dryRun, beforeSend: () => ownLandings.clear(areaInfo, turn) }
                const firstWave = report && spyWave(report, { inventory: castle.unitInventory, level, effects: lord.getEffects(type), ranged: options.spyWaveRanged !== false, order: spyToolOrder(army.mode == "waves" ? {} : options) })

                if (army.mode == "waves") {
                    const planned = planAttack(firstWave ? withoutFirstWave(army.waves) : army.waves, castle.unitInventory, { areaInfo, level, lord, ride: options })
                    firstWave?.place(planned)
                    return await sendAttack(planned, kingdomID, areaInfo.x, areaInfo.y, context)
                }

                const attackerMeleeTroops = []
                const attackerRangeTroops = []
                const attackerBannerKhanTools = []
                const attackerNomadTools = []
                const attackerWallNomadTools = []
                const attackerGateNomadTools = []
                const attackerShieldNomadTools = []
                const attackerWallTools = []
                const attackerShieldTools = []

                for (let i = 0; i < castle.unitInventory.length; i++) {
                    const unit = castle.unitInventory[i]
                    if (unit.amount <= 0)
                        continue

                    if (unit.unitInfo.ragePointBonus != undefined)
                        attackerBannerKhanTools.push(unit)
                    else if (unit.unitInfo.khanTabletBooster != undefined) {
                        if (unit.unitInfo.gateBonus)
                            attackerGateNomadTools.push(unit)
                        else if (unit.unitInfo.wallBonus)
                            attackerWallNomadTools.push(unit)
                        else if (unit.unitInfo.defRangeBonus)
                            attackerShieldNomadTools.push(unit)
                        else
                            attackerNomadTools.push(unit)
                    }
                    else if (
                        unit.unitInfo.toolCategory &&
                        unit.unitInfo.usageEventID == undefined &&
                        unit.unitInfo.allowedToAttack == undefined &&
                        unit.unitInfo.typ == 'Attack' &&
                        unit.unitInfo.amountPerWave == undefined
                    ) {
                        if (unit.unitInfo.wallBonus)
                            attackerWallTools.push(unit)
                        else if (unit.unitInfo.defRangeBonus)
                            attackerShieldTools.push(unit)
                    }
                    else if (unit.unitInfo.fightType == 0 && !unit.unitInfo.beefSupply) {
                        if (!eats(autofill.supply, unit.unitInfo))
                            continue
                        if (troopBlackList.includes(unit.unitInfo.wodID))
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

                attackerBannerKhanTools.sort((a, b) =>
                    Number(b.unitInfo.ragePointBonus + Number(b.unitInfo.khanTabletBooster ?? 0)) -
                    Number(a.unitInfo.ragePointBonus + Number(a.unitInfo.khanTabletBooster ?? 0)))

                attackerNomadTools.sort((a, b) =>
                    Number(b.unitInfo.khanTabletBooster ?? 0) - Number(a.unitInfo.khanTabletBooster ?? 0))
                attackerGateNomadTools.sort((a, b) =>
                    Number(b.unitInfo.khanTabletBooster ?? 0) - Number(a.unitInfo.khanTabletBooster ?? 0))
                attackerWallNomadTools.sort((a, b) =>
                    Number(b.unitInfo.khanTabletBooster ?? 0) - Number(a.unitInfo.khanTabletBooster ?? 0))
                attackerShieldNomadTools.sort((a, b) =>
                    Number(b.unitInfo.khanTabletBooster ?? 0) - Number(a.unitInfo.khanTabletBooster ?? 0))

                if (options.lowValueChests) {
                    attackerBannerKhanTools.reverse()
                    attackerNomadTools.reverse()
                    attackerGateNomadTools.reverse()
                    attackerWallNomadTools.reverse()
                    attackerShieldNomadTools.reverse()
                }

                attackerWallTools.sort((a, b) =>
                    Number(a.unitInfo.wallBonus) - Number(b.unitInfo.wallBonus))

                attackerShieldTools.sort((a, b) =>
                    Number(a.unitInfo.defRangeBonus) - Number(b.unitInfo.defRangeBonus))

                attackerWallNomadTools.push(...attackerWallTools)
                attackerShieldNomadTools.push(...attackerShieldTools)

                const commanderStats = lord.getEffects(type)
                const attackInfo = getAttackInfo(kingdomID, castle, areaInfo, lord, level, undefined, options, commanderStats.additionalWaves)
                const maxToolsFlank = getTotalAmountToolsFlank(level, 0)
                const maxToolsFront = getTotalAmountToolsFront(level)
                const maxTroopFront = getAmountSoldiersFront(level, commanderStats.attackUnitAmountFront)
                const maxTroopFlank = getAmountSoldiersFlank(level, commanderStats.attackUnitAmountFlank)
                const desiredToolCount = attackerNomadTools.length == 0 || (!attackerNomadTools[0]?.unitInfo?.khanTabletBooster && !attackerNomadTools[0]?.unitInfo?.ragePointBonus) ? 20 : 10

                attackInfo.A.forEach((wave, index) => {
                    let maxTools = maxToolsFlank
                    if (index == 0) {
                        wave.L.T.forEach((unitSlot, i) =>
                            maxTools -= assignUnit(unitSlot, i == 0 ?
                                attackerWallNomadTools : attackerShieldNomadTools, Math.min(maxTools, desiredToolCount)))

                        maxTools = maxToolsFlank
                        wave.R.T.forEach((unitSlot, i) =>
                            maxTools -= assignUnit(unitSlot, i == 0 ?
                                attackerWallNomadTools : attackerShieldNomadTools, Math.min(maxTools, desiredToolCount)))

                        maxTools = maxToolsFront
                        wave.M.T.forEach((unitSlot, i) =>
                            maxTools -= assignUnit(unitSlot, i == 0 ? attackerWallNomadTools :
                                i == 1 ? attackerGateNomadTools : attackerShieldNomadTools, Math.min(maxTools, desiredToolCount)))

                        let maxTroops = maxTroopFlank

                        wave.L.U.forEach(unitSlot =>
                            maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                attackerMeleeTroops : attackerRangeTroops, maxTroops))
                        maxTroops = maxTroopFlank
                        wave.R.U.forEach(unitSlot =>
                            maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                attackerMeleeTroops : attackerRangeTroops, maxTroops))
                        maxTroops = maxTroopFront
                        wave.M.U.forEach(unitSlot =>
                            maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                attackerMeleeTroops : attackerRangeTroops, maxTroops))
                        if (autofill.unitOrder == "castle") {
                            attackerMeleeTroops.sort((a, b) => Number(a.unitInfo.meleeAttack) - Number(b.unitInfo.meleeAttack))
                            attackerRangeTroops.sort((a, b) => Number(a.unitInfo.rangeAttack) - Number(b.unitInfo.rangeAttack))
                        }
                        return
                    }
                    const kind = options.noChests ? "troops" : waveKind(khan, index)
                    const room = { flank: maxToolsFlank, front: maxToolsFront }
                    if (kind == "booster" && khan.tabletChests.length > 0)
                        fillEventTools([wave], castle.unitInventory.filter(unit => unit.unitInfo.ragePointBonus == undefined), { maxTools: room, bonusField: "khanTabletBooster", list: khan.tabletChests })
                    else if (kind == "booster") {
                        const selectTool = i => {
                            let tools = attackerNomadTools
                            if (tools.length == 0 || (!tools[0]?.unitInfo?.khanTabletBooster && !tools[0]?.unitInfo?.ragePointBonus)) {
                                if (i == 0) {
                                    tools = attackerWallNomadTools
                                    if (tools.length == 0 || (!tools[0]?.unitInfo?.khanTabletBooster && !tools[0]?.unitInfo?.ragePointBonus))
                                        tools = attackerShieldNomadTools
                                }
                                else if (i == 1) {
                                    tools = attackerShieldNomadTools
                                    if (tools.length == 0 || (!tools[0]?.unitInfo?.khanTabletBooster && !tools[0]?.unitInfo?.ragePointBonus))
                                        tools = attackerWallNomadTools
                                }
                                if (i == 2) {
                                    tools = attackerGateNomadTools
                                    if (tools.length == 0 || (!tools[0]?.unitInfo?.khanTabletBooster && !tools[0]?.unitInfo?.ragePointBonus))
                                        tools = attackerWallNomadTools
                                    if (tools.length == 0 || (!tools[0]?.unitInfo?.khanTabletBooster && !tools[0]?.unitInfo?.ragePointBonus))
                                        tools = attackerShieldNomadTools
                                }
                                if (!tools[0]?.unitInfo?.khanTabletBooster && !tools[0]?.unitInfo?.ragePointBonus)
                                    tools = []
                            }
                            return tools
                        }

                        wave.L.T.forEach(unitSlot =>
                            maxTools -= assignUnit(unitSlot, selectTool(0), maxTools))
                        maxTools = maxToolsFlank
                        wave.R.T.forEach(unitSlot =>
                            maxTools -= assignUnit(unitSlot, selectTool(1), maxTools))
                        maxTools = maxToolsFront
                        wave.M.T.forEach(unitSlot =>
                            maxTools -= assignUnit(unitSlot, selectTool(2), maxTools))
                    }
                    else if (kind == "rage" && !options.eventWallToolsFirst)
                        fillEventTools([wave], attackerBannerKhanTools, { maxTools: room, bonusField: "ragePointBonus", list: khan.rageTools.length > 0 ? khan.rageTools : undefined })
                    let maxTroops = maxTroopFlank

                    wave.L.U.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerMeleeTroops.length <= 0 ?
                            attackerRangeTroops : attackerMeleeTroops, maxTroops))
                    maxTroops = maxTroopFlank
                    wave.R.U.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerMeleeTroops.length <= 0 ?
                            attackerRangeTroops : attackerMeleeTroops, maxTroops))
                    maxTroops = maxTroopFront
                    wave.M.U.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                            attackerMeleeTroops : attackerRangeTroops, maxTroops))
                })
                let maxTroops = courtyardRoom(level, commanderStats)
                attackInfo.RW.forEach((unitSlot, i) => {
                    let attacker = i & 1 ?
                        (attackerMeleeTroops.length > 0 ? attackerMeleeTroops : attackerRangeTroops) :
                        (attackerRangeTroops.length > 0 ? attackerRangeTroops : attackerMeleeTroops)

                    maxTroops -= assignUnit(unitSlot, attacker,
                        Math.floor(maxTroops / 2) - 1)
                })

                firstWave?.place(attackInfo)
                return await sendAttack(attackInfo, kingdomID, areaInfo.x, areaInfo.y, context)
            }, __filename)
            if (!attackInfo) {
                freeCommander(commander.lordID)
                if (noCamp) {
                    if (noCampWait == 0)
                        console.warn("khanNoCamp")
                    noCampWait = Math.min(noCampWait * 2 || NO_CAMP_MS[0], NO_CAMP_MS[1])
                    reportStatus("waiting", "statusKhanNoCamp", { minutes: Math.ceil(noCampWait / 60_000) })
                }
                const idle = Math.min(Math.max(campReadyAt - Date.now(), IDLE_MS[0]), IDLE_MS[1])
                await new Promise(resolve => setTimeout(resolve, noCamp ? noCampWait : idle).unref())
                continue
            }
            shortOfTroops = false
            if (attackInfo.dryRun) {
                freeCommander(commander.lordID)
                continue
            }
            console.info("hittingTargetAttack", 'C', attackInfo.AAM.UM.L.VIS + 1, ' ', attackInfo.AAM.M.TA[1], ':', attackInfo.AAM.M.TA[2], " ", pretty(Math.round(1000000000 * Math.abs(Math.max(0, attackInfo.AAM.M.TT - attackInfo.AAM.M.PT))), 's'), "tillImpactAttack")
        } catch (e) {
            e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
            // The status and the log already give the reason for these in plain words.
            if (!["ATTACK_LIMIT_REACHED", "NO_MORE_TROOPS", "NOT_ENOUGH_CURRENCY1"].includes(e))
                console.warn(e)
            switch (e) {
                case "NOT_ENOUGH_CURRENCY1":
                    reportStatus("waiting", "statusAttackNoCoins", { minutes: COINS_WAIT_MS / 60_000 })
                    await new Promise(resolve => setTimeout(resolve, COINS_WAIT_MS).unref())
                    break
                case "NO_MORE_TROOPS":
                    shortOfTroops = true
                    await waitForCastleTroops(castle, __filename, army.waves)
                    break
                case "CASTLE_LOCKED":
                    await waitForCastleUnlock(castle, __filename)
                    break
                case "LORD_IS_USED":
                case "ATTACK_SCREEN_REFUSED":
                case "WONT_REACH_IN_TIME":
                case "ATTACK_TOO_MANY_UNITS":
                case "COOLING_DOWN":
                case "TIMED_OUT":
                case "MISSING_UNITS":
                case "LORD_TAKEN":
                case "CANT_START_NEW_ARMIES":
                    break
                case "ATTACK_LIMIT_REACHED":
                    await waitOutDailyLimit(reportStatus)
                    break
                case "NO_SPY_REPORT":
                    reportStatus("waiting", "statusSpyNoReport", { minutes: NO_SPY_REPORT_WAIT_MS / 60_000 })
                    await new Promise(resolve => setTimeout(resolve, NO_SPY_REPORT_WAIT_MS).unref())
                    break
                case "NOT_ENOUGH_TOOLS":
                    reportStatus("error", "statusSpyToolsShort")
                    quit = true
                    break
                default:
                    console.error(e)
                    quit = true
            }
        }
    }
})


// The Khan's counter-attacks use up defence tools, so the main castle's stock is topped up from the armourer.
require("../../armourer.js").keepStocked("khanArmourer", DEFENCE_TOOLS, kingdomID, () => settings().options, ["khanDefenceToolsBought", "khanDefenceToolsCoins"])
