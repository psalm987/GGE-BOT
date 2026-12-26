if (require("node:worker_threads").isMainThread)
    return module.exports = { hidden: true }

const pretty = require('pretty-time')
const { spendSkip } = require("../skips.js")
const { oneSkipPerCamp } = require("../../campSkips.js")
const { movementEvents, movements, AreaType, castles, ClientCommands, resources } = require("../../protocols.js")
const { waitToAttack, getAttackInfo, assignUnit, getTotalAmountToolsFlank, getTotalAmountToolsFront, getAmountSoldiersFlank, getAmountSoldiersFront, courtyardRoom, sendAttack, openAttackScreen, waitForCastleTroops, resyncUnits, waitOutDailyLimit, spyTarget, spyWave, NO_SPY_REPORT_WAIT_MS } = require("./attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused, commanderStationed } = require("../commander.js")
const { ADVISORS, advisorFields, eventAdvisor, advisorRuns } = require("../../advisor.js")
const { areasAround, gridBoxes, MAX_RADIUS } = require("../../mapScan.js")
const { fillFromPlan, withoutFirstWave, parseAutofill, orderUnits, eats, choice, HORSES } = require("../../army.js")
const { shortageIsNews } = require("../../troopShortage.js")
const { readLegacy } = require("../../legacyOptions.js")
const { parseTarget, campQueue, NOT_READY_HOLD_MS, hitsBeforeCooldown, areaAt, readCamp, sortTargets, eventCampOptions, EVENT_PROFILES, CAMP_HORSES, CAMP_TOOL_SETS, KEEP_DIFFICULTY } = require("../../eventCamps.js")
const { pickSourceCastle, castleName, marchDistance, horseByDistance } = require("../../towers.js")
const { campAttackLine } = require("../../attackLog.js")
const { xtHandler, events, playerInfo, botConfig } = require("../../ggeBot.js")
const { usableArmy } = require("../../gamePresets.js")
const { settleDifficulty } = require("../../eventDifficulty.js")
const { statusReporter } = require("../../pluginStatus.js")
const { runAs, keepOwner } = require("../../requestOwner.js")
const { sleep } = require("../../pacing.js")

const eventAutoScalingCamps = require("../../paths.js").loadItem("eventAutoScalingCamps")

const minTroopCount = 100
/** A count of attacks in a status is rounded down to this step once it passes it, so the status isn't rewritten after every attack. */
const STATUS_STEP = 10

/** Short of coins, the plugin waits this long before it tries again. */
const COINS_WAIT_MS = 10 * 60_000

/** With no camp to attack now, the plugin looks again after this long at least and at most, in milliseconds. */
const IDLE_MS = [5_000, 60_000]

const RIDES = { none: HORSES[0], coin: HORSES[1], feather: HORSES[2] }

/**
 * An attack ready while one of the plugin's own marches lands on its camp within this long waits for that landing: the
 * game would refuse a cra that comes between the landing and the skip of the wait it starts.
 */
const LANDING_WINDOW_MS = 2000
/** After a landing the plugin waits this long at most for the march home, which brings the camp's new wait. */
const HOME_WAIT_MS = 5000

/**
 * Attacks the camps of one event while it runs. `profile` is the event's entry in eventCamps.js' EVENT_PROFILES and
 * `filename` the plugin's file, which its settings and status go by.
 */
function eventCampAttacks(profile, filename) {
    const name = require("node:path").basename(filename, ".js")
    /** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
    function settings() {
        const options = readLegacy(eventCampOptions(profile), botConfig.plugins[name] ?? {})
        // With left, middle and right all off the plugin fills every side, as it did before the sides could be chosen.
        const everySide = !(options.attackLeft || options.attackMiddle || options.attackRight)
        return {
            options,
            toolSet: choice(CAMP_TOOL_SETS, options.tools, "all"),
            horseChoice: choice(CAMP_HORSES, options.horse, "distance"),
            horseDistance: Number(options.horseDistance) || 15,
            scoreShutoff: Number(options.scoreShutoff) > 0 ? Number(options.scoreShutoff) : Infinity,
            runLimit: Math.max(0, Number(options.attacksPerRun) || 0),
            searchRadius: Math.min(Number(options.searchRadius) || profile.searchRadius || 50, MAX_RADIUS),
            troopFloor: Math.max(minTroopCount, Number(options.minTroops) || 0),
            sides: {
                left: everySide || Boolean(options.attackLeft), front: everySide || Boolean(options.attackMiddle),
                right: everySide || Boolean(options.attackRight), courtyard: everySide || Boolean(options.attackCourtyard),
            },
            autofill: parseAutofill(options),
        }
    }
    const { eventID, kingdom: kingdomID, booster } = profile
    const type = AreaType[profile.areaType]
    const classicCamps = require("../../paths.js").loadItem(profile.classicCamps)
    const rows = { classicRows: classicCamps, scalingRows: eventAutoScalingCamps }
    const said = { attacking: "statusCampsAttacking", cooling: "statusCampsCooling", noneFound: "statusCampsNoneFound", unreadable: "statusCampsUnreadable", ...profile.statuses }
    let points = 0
    const reportStatus = statusReporter(filename)
    reportStatus("waiting", "statusEventClosed")
    const target = parseTarget(settings().options)
    const queue = campQueue(target)

    let saidOutOfSkips = false
    /** Camp -> the skips spent on it since its last attack's log line, when a march turned home as well as before a send. */
    const unlogged = new Map()
    const keyOf = area => `${area.x}:${area.y}`
    /**
     * Skips a camp's wait while the budget allows, and returns the skips it spent. With no skip left the queue falls
     * back to camps that are ready on their own, and a refused skip holds the camp; before, both stopped the plugin or
     * sent the attack to a camp still cooling down.
     */
    const skipTarget = oneSkipPerCamp(async areaInfo => {
        const spent = []
        while (areaInfo.extraData[2] > 0 && queue.maySkip()) {
            const skip = spendSkip(areaInfo.extraData[2], settings().options.skipTypes)
            if (skip == undefined) {
                queue.outOfSkips()
                if (!saidOutOfSkips)
                    console.warn("campOutOfSkips")
                saidOutOfSkips = true
                break
            }

            const { result } = await ClientCommands.skipTarget(type, areaInfo.x, areaInfo.y, kingdomID, skip)

            if (result != 0) {
                queue.hold(areaInfo, NOT_READY_HOLD_MS)
                break
            }
            saidOutOfSkips = false
            queue.skipped()
            spent.push(skip)
            unlogged.set(keyOf(areaInfo), [...unlogged.get(keyOf(areaInfo)) ?? [], skip])
        }
        return spent
    })
    movementEvents.on("returning", keepOwner((/** @type {import("../../protocols.js").ClassTypes.Movement} */ movement) => {
        if (movement.targetOwner.ownerID != playerInfo.playerID)
            return

        if (movement.sourceAttack.type != type)
            return

        queue.update(movement.sourceAttack)
        // The advisor spends skips of its own on the camp it repeats.
        if (!settings().options.dryRun && !runs?.on(movement.sourceAttack))
            skipTarget(movement.sourceAttack).catch(e => console.warn(e))
        const key = keyOf(movement.sourceAttack)
        homeAt.set(key, Date.now())
        for (const done of homeWaiters.get(key) ?? [])
            done()
    }))

    const ownMarch = movement => movement.owner?.ownerID == playerInfo.playerID && movement.targetOwner?.ownerID != playerInfo.playerID
        && movement.kingdomID == kingdomID && movement.targetAttack?.type == type
    /**
     * Camp -> when the last of the plugin's marches on it landed, and when the last march home from it came. "ended"
     * comes up to 10 s after the landing, by when a train's next hit may have landed and turned home.
     */
    const landedAt = new Map(), homeAt = new Map()
    /** Camp -> the waits for its next march home. */
    const homeWaiters = new Map()
    movementEvents.on("ended", movement => {
        if (ownMarch(movement))
            landedAt.set(keyOf(movement.targetAttack), Math.min(Date.now(), movement.arrivesAt))
    })

    /**
     * Until when an attack on `camp` should wait for one of the plugin's landings on it: one due within
     * LANDING_WINDOW_MS, or one that ended with no march home seen since, each given HOME_WAIT_MS for its march home.
     * 0 when none is pending. A march home seen at most LANDING_WINDOW_MS before a march's arrival counts as its own.
     */
    function landingPendingUntil(camp, now = Date.now()) {
        const key = keyOf(camp), home = homeAt.get(key) ?? -Infinity
        const landings = movements.filter(march => ownMarch(march) && keyOf(march.targetAttack) == key)
            .map(march => march.arrivesAt).filter(at => at <= now + LANDING_WINDOW_MS && at - LANDING_WINDOW_MS > home)
        if ((landedAt.get(key) ?? -Infinity) > home)
            landings.push(landedAt.get(key))
        return landings.length ? Math.max(...landings) + HOME_WAIT_MS : 0
    }

    /** Resolves at the next march home from the camp `key`, or at `until`. */
    const homeOr = (key, until) => new Promise(resolve => {
        const done = () => {
            clearTimeout(timer)
            homeWaiters.get(key)?.delete(done)
            resolve()
        }
        const timer = setTimeout(done, until - Date.now())
        homeWaiters.set(key, (homeWaiters.get(key) ?? new Set()).add(done))
    })

    /**
     * Whether an attack on `camp` may leave now. With one of the plugin's landings on it pending, or the skip of the
     * last one's wait still under way, it waits, outside the attack queue so other plugins' attacks go on, for the march
     * home and the skip of the wait it brings, and may leave only if the camp is ready then.
     */
    async function clearOfOwnLandings(camp, turn) {
        if (landingPendingUntil(camp) <= Date.now() && !(camp.extraData[2] > 0))
            return true
        await turn.outsideQueue(async () => {
            for (let until; (until = landingPendingUntil(camp)) > Date.now();)
                await homeOr(keyOf(camp), until)
            await skipTarget(camp)
        }, { unsent: true })
        return !(camp.extraData[2] > 0)
    }

    const advisor = profile.advisor && eventAdvisor(ADVISORS[profile.advisor], eventID, { activated: "campAdvisorActivated", refused: "campAdvisorRefused", inactive: "campAdvisorInactive" })
    const runs = profile.advisor && advisorRuns(ADVISORS[profile.advisor], type, {
        keepBusy: commanderStationed,
        onRepeat(area, { number, count }) {
            if (!running)
                return
            sentThisRun++
            if (!quit && !stopAtRunLimit())
                reportAdvisor(area, number, count)
        },
    })
    const reportAdvisor = (area, number, count) => reportStatus("running", "statusCampAdvisor", { x: area.x, y: area.y, number, count, attacks: sentThisRun })
    /** Stops the plugin once it sent the attacks per run the player set. */
    function stopAtRunLimit() {
        const { runLimit } = settings()
        if (!(runLimit > 0) || sentThisRun < runLimit)
            return false
        console.log("shuttingDownEvent", "campRunLimitReached")
        reportStatus("stopped", "statusCampRunLimit", { limit: runLimit })
        return quit = true
    }

    let quit = false
    /** Whether the event runs, and which start of it the latest is, so a scan that waits stops when the event ends or starts again. */
    let running = false, starts = 0
    /** The attacks sent since the event, or the bot, last started. */
    let sentThisRun = 0

    xtHandler.on("pep", obj => {
        if (obj.EID != eventID)
            return

        points = Number(obj.OP[0])
        if (quit)
            return

        if (points >= settings().scoreShutoff) {
            console.log("shuttingDownEvent", "scoreReached")
            reportStatus("stopped", "statusScoreReached", { score: points })
            quit = true
        }
    })

    events.on("eventStop", eventInfo => {
        if (eventInfo.EID != eventID)
            return

        running = false
        runs?.clear()
        if (quit)
            return

        console.log("shuttingDownEvent", "eventEnded")
        reportStatus("waiting", "statusEventClosed")
        quit = true
    })
    events.on("eventStart", keepOwner(async eventInfo => {
        if (eventInfo.EID != eventID)
            return
        running = true
        advisor?.reset()
        const endsAt = Number(eventInfo.RS) > 0 ? Date.now() + Number(eventInfo.RS) * 1000 : Infinity
        const start = ++starts
        const live = () => running && start == starts
        const { options } = settings()
        Object.assign(target, parseTarget(options))
        const unready = target.mode != "single" && profile.unready?.(options)
        if (unready) {
            console.warn("campsNoneWanted")
            return reportStatus("error", unready)
        }

        if (eventInfo.EDID == -1 && Number(options.eventDifficulty) == KEEP_DIFFICULTY) {
            console.warn("campDifficultyNotSet")
            return reportStatus("waiting", "statusCampDifficultyNotSet")
        }
        const settled = await settleDifficulty(eventID, eventInfo.EDID, options.eventDifficulty)
        if (settled.refused) {
            console.warn("campDifficultyRefused", settled.refused)
            return reportStatus("waiting", "statusCampDifficultyRefused")
        }
        eventInfo.EDID = settled.EDID
        let classic = false
        if ([-1, 0].includes(eventInfo.EDID))
            classic = true
        queue.room = classic ? () => 1 : area => hitsBeforeCooldown(eventAutoScalingCamps, area.extraData[5])

        const source = pickSourceCastle(castles, kingdomID, options.sourceCastle, [AreaType.mainCastle])
        const castle = source.castle
        const from = castleName(castle)
        if (source.fellBack)
            console.warn("campSourceCastleGone", from)
        let saidNoBoosters = false
        /** Whether the last attack wanted a feather and rode the coin horse because the player has none. */
        let outOfFeathers = false
        /** What `getAttackInfo` reads the horse from, for one camp, and the name the log gives it. */
        function horseFor(areaInfo, { horseChoice, horseDistance }) {
            if (horseChoice != "distance")
                return { ride: RIDES[horseChoice], name: horseChoice }
            const picked = horseByDistance(marchDistance(castle.areaInfo, areaInfo), horseDistance, resources.pegasusTicket)
            if (picked.fellBack && !outOfFeathers)
                console.warn("campNoFeathers")
            outOfFeathers = picked.fellBack
            return { ride: RIDES[picked.horse], name: picked.horse }
        }
        const shown = () => {
            const { runLimit } = settings()
            return runLimit > 0 ? `${sentThisRun}/${runLimit}` : String(sentThisRun < STATUS_STEP ? sentThisRun : Math.floor(sentThisRun / STATUS_STEP) * STATUS_STEP)
        }
        const reportAttacking = () => target.mode == "single"
            ? reportStatus("running", "statusCampAttackingOne", { ...target.at, castle: from, attacks: shown() })
            : reportStatus("running", said.attacking, { found: queue.areas.length, castle: from, attacks: shown() })

        if (!await usableArmy(options, reportStatus))
            return
        queue.areas.length = 0
        let found
        if (target.mode == "single") {
            if (!target.at) {
                console.error("campTargetNotSet")
                return reportStatus("error", "statusCampTargetNotSet")
            }
            const camp = await areaAt(ClientCommands.getAreaInfo, gridBoxes, kingdomID, target.at)
            if (camp?.type != type) {
                const otherEvent = Object.values(EVENT_PROFILES).some(other => AreaType[other.areaType] == camp?.type)
                console.error(otherEvent ? "campTargetOtherEvent" : "campTargetNotFound", `${target.at.x}:${target.at.y}`)
                return reportStatus("error", otherEvent ? "statusCampTargetOtherEvent" : "statusCampTargetNotFound", target.at)
            }
            found = sortTargets(profile, [camp], classic, rows)
        }
        else {
            /** The camps around the castle, the lowest camp id first and the nearer camp first among equals. */
            const scan = async () => {
                const areas = (await areasAround(ClientCommands.getAreaInfo, kingdomID, castle.areaInfo, ai => ai.type == type, { radius: settings().searchRadius }))
                    .sort((a, b) =>
                        (Math.pow(castle.areaInfo.x - a.x, 2) + Math.pow(castle.areaInfo.y - a.y, 2)) -
                        (Math.pow(castle.areaInfo.x - b.x, 2) + Math.pow(castle.areaInfo.y - b.y, 2)))
                    .sort((a, b) => a.extraData[5] - b.extraData[5])
                return sortTargets(profile, areas, classic, rows, read => profile.wants?.(read, options) ?? true)
            }
            found = await scan()
            while (profile.rescanMs && found.kept.length == 0 && found.unreadable.length == 0) {
                reportStatus("waiting", said.noneFound, { castle: from, minutes: profile.rescanMs / 60_000 })
                await sleep(profile.rescanMs)
                if (!live())
                    return
                found = await scan()
            }
        }
        if (found.unreadable.length > 0)
            console.warn("campsUnreadable", found.unreadable.map(({ area, problem }) => `${area.x}:${area.y} ${problem} ${JSON.stringify(area.extraData)}`).join(", "))
        if (found.kept.length == 0 && found.unreadable.length > 0)
            return reportStatus("error", said.unreadable, { count: found.unreadable.length })
        if (found.kept.length == 0) {
            if (target.mode == "single") {
                console.error("campTargetNotFound", `${target.at.x}:${target.at.y}`)
                return reportStatus("error", "statusCampTargetNotFound", target.at)
            }
            console.error("campsNoneFound")
            return reportStatus("stopped", said.noneFound, { castle: from })
        }
        queue.areas.push(...found.kept)

        quit = false
        sentThisRun = 0
        if (source.fellBack)
            reportStatus("waiting", "statusCampCastleFallback", { castle: from })
        else
            reportAttacking()

        /**
         * How many attacks the next `cra` starts: 1 for a plain attack, more for an advisor run, cut to what is left of
         * the attacks per run, and 0 while the runs under way send all of that.
         */
        async function runLength(options) {
            if (!runs)
                return 1
            const { runLimit } = settings()
            const left = runLimit > 0 ? runLimit - sentThisRun - runs.left() : Infinity
            if (left <= 0)
                return 0
            if (!options.campAdvisor || left < 2 || !await advisor.ready({ mayActivate: options.campAdvisorActivate, leftMs: endsAt - Date.now(), dryRun: options.dryRun }))
                return 1
            return Math.min(left, Math.max(2, Math.floor(Number(options.campAdvisorAttacks)) || 25))
        }

        /** Whether the last attack found too few troops. */
        let shortOfTroops = false

        /** The `cra` the wave plan makes for a camp, its troops and tools taken out of `inventory`. Throws "NO_MORE_TROOPS" when that holds too few. */
        function planAttack(waves, inventory, { areaInfo, level, lord, ride }) {
            const effects = lord.getEffects(areaInfo.type)
            const planned = getAttackInfo(kingdomID, castle, areaInfo, lord, level, undefined, ride, effects.additionalWaves)
            return fillFromPlan(planned, waves, inventory, {
                flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
                flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level),
                courtyard: courtyardRoom(level, effects),
            }, { kingdom: kingdomID, areaType: areaInfo.type })
        }

        const isAttackTroop = (info, supply) => info.wodID != 277 && !profile.isEventTool(info) && !info.toolCategory && profile.isTroop(info) &&
            eats(supply, info) && ["melee", "ranged"].includes(info.role)

        /**
         * Throws "NO_MORE_TROOPS" while the castle still holds too few troops after an attack that found so, before a
         * skip is spent on the camp. The castle's counts are read again first: the game takes the troops of an advisor's
         * repeats without telling. A first wave filled from a spy report can't be counted before the spies go.
         */
        async function checkTroops(army, commander, areaInfo, level) {
            const { options, autofill, troopFloor } = settings()
            if (!shortOfTroops || options.dryRun || options.spyWaveOne)
                return
            await resyncUnits()
            if (army.mode == "waves")
                planAttack(army.waves, castle.unitInventory.map(unit => ({ ...unit })), { areaInfo, level, lord: commander, ride: RIDES.none })
            else if (castle.unitInventory.reduce((sum, unit) => sum + (isAttackTroop(unit.unitInfo, autofill.supply) ? unit.amount : 0), 0) < troopFloor)
                throw "NO_MORE_TROOPS"
        }

        /**
         * The next camp to attack and what its map entry reads, with its wait skipped where the plugin skips, or
         * undefined. When the skips run out on the first camp it tries once more, now among camps ready on their own.
         */
        async function readyCamp(sending, options, army, commander) {
            sending.run = await runLength(options)
            if (sending.run === 0)
                return
            // A run shares its camp with other runs, up to the player's number of commanders, but not with plain attacks.
            const runsPerCamp = sending.run > 1 ? Math.max(1, Math.floor(Number(options.campAdvisorCommanders)) || 2) : 1
            queue.busy = area => runs?.on(area) >= runsPerCamp ||
                (sending.run > 1 && movements.some(march => ownMarch(march) && !march.advisor && keyOf(march.targetAttack) == keyOf(area)))
            for (let tries = 0; tries < 2; tries++) {
                const areaInfo = queue.pick(movements.filter(march => march.kingdomID == kingdomID))
                if (!areaInfo)
                    return
                const read = readCamp(profile, areaInfo.extraData, classic, rows)
                if (read.problem || (target.mode != "single" && profile.wants && !profile.wants(read, options))) {
                    if (read.problem)
                        console.warn("campsUnreadable", `${areaInfo.x}:${areaInfo.y} ${read.problem} ${JSON.stringify(areaInfo.extraData)}`)
                    queue.areas.splice(queue.areas.indexOf(areaInfo), 1)
                    return
                }
                sending.camp = areaInfo
                sending.joinsRun = runs?.on(areaInfo) > 0
                await checkTroops(army, commander, areaInfo, read.level)
                if (!options.dryRun)
                    await skipTarget(areaInfo)
                if (areaInfo.extraData[2] <= 0 || (options.dryRun && queue.maySkip()))
                    return { areaInfo, read }
            }
        }

        while (!quit) {
            const army = await usableArmy(settings().options, reportStatus)
            if (!army) {
                await new Promise(resolve => setTimeout(resolve, IDLE_MS[1]).unref())
                continue
            }
            const commander = await waitForCommanderAvailable(settings().options.commanderWhiteList, undefined, undefined, filename)
            /** What the log line says of the attack being built: the skips spent on the camp and the horse. */
            const sending = { skips: [], horse: "none", camp: undefined, joinsRun: false }
            /** The settings the attack is built with, read when its turn comes. */
            let now
            try {
                const attackInfo = await waitToAttack(async turn => {
                    now = settings()
                    const { options, toolSet, troopFloor, sides, autofill } = now
                    const { areaInfo, read } = await readyCamp(sending, options, army, commander) ?? {}
                    if (!areaInfo)
                        return
                    const horse = horseFor(areaInfo, now)
                    sending.horse = horse.name

                    const { level } = read
                    const context = {
                        level, extraData: areaInfo.extraData, campID: read.campID, dryRun: options.dryRun, deleteReports: options.deleteReports,
                        beforeSend: () => clearOfOwnLandings(areaInfo, turn),
                    }
                    const advise = attackInfo => sending.run > 1 && Object.assign(attackInfo, advisorFields(ADVISORS[profile.advisor].type, sending.run))
                    let lord = await openAttackScreen(castle, areaInfo, kingdomID, commander, { dryRun: options.dryRun })
                    if (areaInfo.extraData[2] > 0 && !options.dryRun)
                        return
                    let report
                    if (options.spyWaveOne) {
                        ({ lord, report } = await spyTarget(turn, { castle, areaInfo, kingdomID, commander, horse: horse.ride, dryRun: options.dryRun }))
                        if (areaInfo.extraData[2] > 0 && !options.dryRun)
                            return
                    }
                    const firstWave = report && spyWave(report, { inventory: castle.unitInventory, level, effects: lord.getEffects(areaInfo.type), ranged: options.spyWaveRanged !== false })

                    if (army.mode == "waves") {
                        const planned = planAttack(firstWave ? withoutFirstWave(army.waves) : army.waves, castle.unitInventory, { areaInfo, level, lord, ride: horse.ride })
                        firstWave?.place(planned)
                        advise(planned)
                        return await sendAttack(planned, kingdomID, areaInfo.x, areaInfo.y, context)
                    }

                    const attackerMeleeTroops = []
                    const attackerRangeTroops = []
                    const attackerEventTools = []
                    const attackerWallEventTools = []
                    const attackerGateEventTools = []
                    const attackerShieldEventTools = []
                    const attackerWallTools = []
                    const attackerShieldTools = []

                    for (let i = 0; i < castle.unitInventory.length; i++) {
                        const unit = castle.unitInventory[i]
                        if (unit.amount <= 0)
                            continue

                        if (unit.unitInfo.wodID == 277)
                            continue

                        else if (profile.isEventTool(unit.unitInfo)) {
                            if (unit.unitInfo.gateBonus)
                                attackerGateEventTools.push(unit)
                            else if (unit.unitInfo.wallBonus)
                                attackerWallEventTools.push(unit)
                            else if (unit.unitInfo.defRangeBonus)
                                attackerShieldEventTools.push(unit)
                            else
                                attackerEventTools.push(unit)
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
                        else if (profile.isTroop(unit.unitInfo)) {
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

                    if (allTroopCount < troopFloor)
                        throw "NO_MORE_TROOPS"
                    if (toolSet == "all" && booster && !saidNoBoosters && ![attackerEventTools, attackerWallEventTools, attackerGateEventTools, attackerShieldEventTools].some(tools => tools.length)) {
                        saidNoBoosters = true
                        console.warn("campNoEventBoosters")
                    }

                    orderUnits(attackerMeleeTroops, autofill.unitOrder)
                    orderUnits(attackerRangeTroops, autofill.unitOrder)

                    attackerEventTools.sort((a, b) =>
                        Number(b.unitInfo[booster]) - Number(a.unitInfo[booster]))
                    attackerGateEventTools.sort((a, b) =>
                        Number(b.unitInfo[booster]) - Number(a.unitInfo[booster]))
                    attackerWallEventTools.sort((a, b) =>
                        Number(b.unitInfo[booster]) - Number(a.unitInfo[booster]))
                    attackerShieldEventTools.sort((a, b) =>
                        Number(b.unitInfo[booster]) - Number(a.unitInfo[booster]))

                    if (options.lowValueChests) {
                        attackerEventTools.reverse()
                        attackerGateEventTools.reverse()
                        attackerWallEventTools.reverse()
                        attackerShieldEventTools.reverse()
                    }

                    attackerWallTools.sort((a, b) =>
                        Number(a.unitInfo.wallBonus) - Number(b.unitInfo.wallBonus))

                    attackerShieldTools.sort((a, b) =>
                        Number(a.unitInfo.defRangeBonus) - Number(b.unitInfo.defRangeBonus))

                    attackerWallEventTools.push(...attackerWallTools)
                    attackerShieldEventTools.push(...attackerShieldTools)

                    const maxToolsFlank = getTotalAmountToolsFlank(level, 0)
                    const maxToolsFront = getTotalAmountToolsFront(level)
                    const commanderStats = lord.getEffects(areaInfo.type)
                    const attackInfo = getAttackInfo(kingdomID, castle, areaInfo, lord, level, Number(options.attackWaves), horse.ride, commanderStats.additionalWaves)
                    const maxTroopFront = getAmountSoldiersFront(level, commanderStats.attackUnitAmountFront)
                    const maxTroopFlank = getAmountSoldiersFlank(level, commanderStats.attackUnitAmountFlank)
                    const desiredToolCount = attackerEventTools.length == 0 ? profile.plainToolCount : 10

                    const [flankShare, frontShare] = profile.splitToolRoom ? [2, 3] : [1, 1]

                    attackInfo.A.forEach((wave, index) => {
                        let maxTools = maxToolsFlank
                        if (index == 0) {
                            if (toolSet != "none") {
                                if (sides.left)
                                    wave.L.T.forEach((unitSlot, i) =>
                                        maxTools -= assignUnit(unitSlot, i == 0 ?
                                            attackerWallEventTools : attackerShieldEventTools, Math.min(maxTools / flankShare, desiredToolCount)))

                                maxTools = maxToolsFlank
                                if (sides.right)
                                    wave.R.T.forEach((unitSlot, i) =>
                                        maxTools -= assignUnit(unitSlot, i == 0 ?
                                            attackerWallEventTools : attackerShieldEventTools, Math.min(maxTools / flankShare, desiredToolCount)))

                                maxTools = maxToolsFront
                                if (sides.front)
                                    wave.M.T.forEach((unitSlot, i) =>
                                        maxTools -= assignUnit(unitSlot, i == 0 ? attackerWallEventTools :
                                            i == 1 ? attackerGateEventTools : attackerShieldEventTools, Math.min(maxTools / frontShare, desiredToolCount)))
                            }

                            let maxTroops = maxTroopFlank

                            if (sides.left)
                                wave.L.U.forEach(unitSlot =>
                                    maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                        attackerMeleeTroops : attackerRangeTroops, maxTroops))
                            maxTroops = maxTroopFlank
                            if (sides.right)
                                wave.R.U.forEach(unitSlot =>
                                    maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                        attackerMeleeTroops : attackerRangeTroops, maxTroops))
                            maxTroops = maxTroopFront
                            if (sides.front)
                                wave.M.U.forEach(unitSlot =>
                                    maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                        attackerMeleeTroops : attackerRangeTroops, maxTroops))
                            if (autofill.unitOrder == "castle") {
                                attackerMeleeTroops.sort((a, b) => Number(a.unitInfo.meleeAttack) - Number(b.unitInfo.meleeAttack))
                                attackerRangeTroops.sort((a, b) => Number(a.unitInfo.rangeAttack) - Number(b.unitInfo.rangeAttack))
                            }
                            return
                        }
                        else if (toolSet == "all") {
                            const selectTool = i => {
                                let tools = options.eventWallToolsFirst ? [] : attackerEventTools
                                if (tools.length == 0 || !tools[0]?.unitInfo[booster]) {
                                    if (i == 0) {
                                        tools = attackerWallEventTools
                                        if (tools.length == 0 || !tools[0]?.unitInfo[booster])
                                            tools = attackerShieldEventTools
                                    }
                                    else if (i == 1) {
                                        tools = attackerShieldEventTools
                                        if (tools.length == 0 || !tools[0]?.unitInfo[booster])
                                            tools = attackerWallEventTools
                                    }
                                    if (i == 2) {
                                        tools = attackerGateEventTools
                                        if (tools.length == 0 || !tools[0]?.unitInfo[booster])
                                            tools = attackerWallEventTools
                                        if (tools.length == 0 || !tools[0]?.unitInfo[booster])
                                            tools = attackerShieldEventTools
                                    }
                                    if (!tools[0]?.unitInfo[booster])
                                        tools = []
                                }

                                return tools
                            }

                            if (sides.left)
                                wave.L.T.forEach(unitSlot =>
                                    maxTools -= assignUnit(unitSlot, selectTool(0), maxTools))
                            maxTools = maxToolsFlank
                            if (sides.right)
                                wave.R.T.forEach(unitSlot =>
                                    maxTools -= assignUnit(unitSlot, selectTool(1), maxTools))
                            maxTools = maxToolsFront
                            if (sides.front)
                                wave.M.T.forEach(unitSlot =>
                                    maxTools -= assignUnit(unitSlot, selectTool(2), maxTools))
                        }

                        let maxTroops = maxTroopFlank

                        if (sides.left)
                            wave.L.U.forEach(unitSlot =>
                                maxTroops -= assignUnit(unitSlot, attackerMeleeTroops.length <= 0 ?
                                    attackerRangeTroops : attackerMeleeTroops, maxTroops))
                        maxTroops = maxTroopFlank
                        if (sides.right)
                            wave.R.U.forEach(unitSlot =>
                                maxTroops -= assignUnit(unitSlot, attackerMeleeTroops.length <= 0 ?
                                    attackerRangeTroops : attackerMeleeTroops, maxTroops))
                        maxTroops = maxTroopFront
                        if (sides.front)
                            wave.M.U.forEach(unitSlot =>
                                maxTroops -= assignUnit(unitSlot, attackerRangeTroops.length <= 0 ?
                                    attackerMeleeTroops : attackerRangeTroops, maxTroops))
                    })
                    let maxTroops = courtyardRoom(level, commanderStats)
                    if (sides.courtyard) attackInfo.RW.forEach((unitSlot, i) => {
                        let attacker = i & 1 ?
                            (attackerMeleeTroops.length > 0 ? attackerMeleeTroops : attackerRangeTroops) :
                            (attackerRangeTroops.length > 0 ? attackerRangeTroops : attackerMeleeTroops)

                        maxTroops -= assignUnit(unitSlot, attacker,
                            Math.floor(maxTroops / 2) - 1)
                    })

                    firstWave?.place(attackInfo)
                    advise(attackInfo)
                    return await sendAttack(attackInfo, kingdomID, areaInfo.x, areaInfo.y, context)
                }, filename)
                if (!attackInfo) {
                    freeCommander(commander.lordID)
                    const wait = Math.min(Math.max(queue.nextPickAt() - Date.now(), IDLE_MS[0]), IDLE_MS[1])
                    // While the advisor attacks, its own status stays.
                    if (!runs?.size()) reportStatus("waiting", said.cooling, { minutes: Math.max(1, Math.ceil((queue.nextReadyAt() - Date.now()) / 60_000)) })
                    await new Promise(resolve => setTimeout(resolve, wait).unref())
                    continue
                }
                sentThisRun++
                shortOfTroops = false
                if (attackInfo.dryRun)
                    freeCommander(commander.lordID)
                else {
                    const { TT, PT } = attackInfo.AAM.M, count = Number(attackInfo.AAM.UM.AAC) || 0
                    if (count > 1)
                        runs?.started(sending.camp, commander.lordID, count, Date.now() + (2 * TT - PT) * 1000)
                    if (!quit)
                        count > 1 ? reportAdvisor(sending.camp, 1, count) : reportAttacking()
                    sending.skips = unlogged.get(keyOf(sending.camp)) ?? []
                    unlogged.delete(keyOf(sending.camp))
                    console.info(...campAttackLine(profile.logName, attackInfo.AAM.UM.L.VIS + 1, attackInfo.AAM.M.TA[1], attackInfo.AAM.M.TA[2],
                        pretty(Math.round(1000000000 * Math.abs(Math.max(0, attackInfo.AAM.M.TT - attackInfo.AAM.M.PT))), 's'), sending))
                }
                if (!quit)
                    stopAtRunLimit()
            } catch (e) {
                e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
                if (e != "NO_MORE_TROOPS" || shortageIsNews(filename, castle))
                    console.warn(e)
                if (sending.camp && ["ATTACK_SCREEN_REFUSED", "COOLING_DOWN"].includes(e))
                    queue.refused(sending.camp)
                else if (sending.camp && e == "WONT_REACH_IN_TIME")
                    queue.hold(sending.camp, NOT_READY_HOLD_MS)
                switch (e) {
                    case "NOT_ENOUGH_CURRENCY1":
                        await sleep(COINS_WAIT_MS)
                        break
                    case "ATTACK_LIMIT_REACHED":
                        await waitOutDailyLimit(reportStatus)
                        break
                    case "NO_SPY_REPORT":
                        reportStatus("waiting", "statusSpyNoReport", { minutes: NO_SPY_REPORT_WAIT_MS / 60_000 })
                        await sleep(NO_SPY_REPORT_WAIT_MS)
                        break
                    case "NOT_ENOUGH_TOOLS":
                        reportStatus("error", "statusSpyToolsShort")
                        quit = true
                        break
                    case "NO_MORE_TROOPS":
                        shortOfTroops = true
                        reportStatus("waiting", army.mode == "waves" ? "statusCampPlanShort" : "statusCampNoTroops", { castle: from, floor: now.troopFloor })
                        await waitForCastleTroops(castle, filename, army.waves)
                        break
                    case "LORD_IS_USED":
                    case "ATTACK_SCREEN_REFUSED":
                    case "COOLING_DOWN":
                    case "WONT_REACH_IN_TIME":
                    case "TIMED_OUT":
                    case "MISSING_UNITS":
                    case "CASTLE_LOCKED":
                    case "LORD_TAKEN":
                    case "CANT_START_NEW_ARMIES":
                        break
                    default:
                        // Whether the game takes a second run on a camp is not known, so its refusal must not stop the first.
                        if (sending.joinsRun) {
                            queue.hold(sending.camp, NOT_READY_HOLD_MS)
                            break
                        }
                        console.error(e)
                        quit = true
                }
            }
        }
    }))
}

module.exports = (profile, filename) => runAs(filename, () => eventCampAttacks(profile, filename))
