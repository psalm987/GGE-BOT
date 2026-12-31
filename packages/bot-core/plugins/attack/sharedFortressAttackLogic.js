/** How far around the source castle the map scan looks for fortresses, in tiles. 1300 reaches every tile of the map from any castle. */
const searchRadiusOption = { type: "Number", key: "searchRadius", min: 10, max: 1300, unit: "clicks", display: "slider", default: 1300 }

if (require('node:worker_threads').isMainThread)
    return module.exports = {
        hidden: true,
        searchRadiusOption,
    }

const pretty = require('pretty-time')
const { movements, castles, ClientCommands, AreaType, KingdomID } = require('../../protocols')
const { areasAround } = require('../../mapScan.js')
const { waitToAttack, waitForCastleTroops, waitForCastleUnlock, refuseLockedCastle, waitOutDailyLimit, getAttackInfo, assignUnit, getAmountSoldiersFlank, getAmountSoldiersFront, getTotalAmountToolsFlank, getTotalAmountToolsFront,
    courtyardRoom, sendAttack, openAttackScreen } = require("./attack")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("../commander")
const { parseAutofill, readArmy, fillFromPlan, orderUnits, eats, choice, HORSES } = require("../../army.js")
const { presetsListed } = require("../../gamePresets.js")
const { statusReporter } = require("../../pluginStatus.js")
const { runAs } = require("../../requestOwner.js")
const { pickSourceCastle, castleName } = require("../../towers.js")
const { askTracker } = require("../ggeTracker.js")
const { pluginMemory } = require("../../pluginMemory.js")
const err = require("../../err.json")

const bossDungeons = require("../../paths.js").loadItem("bossdungeons")

const minTroopCount = 100
const minTroopCountCY = 500
const type = AreaType.fortress
/** A fortress whose attack screen or attack was refused as not ready is left alone this long. */
const NOT_READY_HOLD_MS = 5 * 60_000
/** With every fortress under attack the plugin looks again after the first; it never sleeps longer than the second. */
const IDLE_RECHECK_MS = [60_000, 10 * 60_000]
/**
 * A fortress counts as open this long after the bot's clock says its cooldown ended. The game gives the cooldown in
 * whole seconds, and a hit sent before it ends is refused and holds the fortress NOT_READY_HOLD_MS.
 */
const OPEN_MARGIN_MS = 1000
/**
 * The plugin memory key of the fortresses the last map scan found, as `{ from, radius, spots, fullAt }`: the source
 * castle's "x:y", the scan's radius, each fortress's [x, y], and when a scan that walked every block within the radius
 * last found them. A start from the same castle with the same radius hits from it at once instead of scanning the map
 * again, which takes minutes.
 */
const SAVED_KEY = "fortresses"
/** The plugin memory key of the player's own cooldowns, as `[x, y, until]` for each fortress hit. The map doesn't show them, so a restart can't read them again. */
const COOLDOWNS_KEY = "cooldowns"
/**
 * How long a list stands before a scan walks every block within the radius again. A plain scan stops at the first ring
 * of blocks with no fortress past those it found, so it would miss fortresses beyond an empty band, and the kept list
 * would keep missing them.
 */
const FULL_SCAN_GAP_MS = 7 * 24 * 60 * 60_000
/** How often the runner is asked for the timetable again. It reads gge-tracker.com only once a day per kingdom. */
const TIMETABLE_ASK_GAP_MS = 30 * 60_000

/**
 * `fallbackLevel` is the level used when a fortress's map data has none. `filename` is the plugin's file, which its
 * status goes by.
 */
async function fortressHit(kingdomID, fallbackLevel, options, filename) {
    const horse = choice(HORSES, options.horse, HORSES[2])
    const autofill = parseAutofill(options, { unitOrder: "fastest" })
    const report = statusReporter(filename)
    const army = readArmy(options, report)
    if (!army || !await presetsListed(army, report))
        return

    // After this player's own hit a fortress stays closed to them this long (about 5 days), while the map shows
    // everyone only the global cooldown (1 day), so a hit sent on the map's word is refused again and again
    // (Lazy Lord's sharedFortressAttackLogic.js; medium confidence).
    const playerCooldownMs = (Number(bossDungeons.find(b => Number(b.kID) == kingdomID)?.playerCooldownDelay) || 0) * 1000
    // The game client reads a fortress's level from its map data (Lazy Lord; medium confidence).
    const levelOf = areaInfo => Number(areaInfo.extraData[1]) > 0 ? Number(areaInfo.extraData[1]) : fallbackLevel

    let areas = []
    const keyOf = areaInfo => `${areaInfo.x}:${areaInfo.y}`
    const memory = pluginMemory(filename)
    const stubAt = (x, y) => ({ type, x, y, extraData: [0, 0, 0], timeSinceRequest: 0 })
    /** Fortress -> when this player may hit it again: after their own cooldown, or a refusal's hold. */
    const heldUntil = new Map()
    const runningCooldowns = () => (memory.get(COOLDOWNS_KEY) ?? []).filter(([, , until]) => until > Date.now())
    for (const [x, y, until] of runningCooldowns())
        heldUntil.set(keyOf({ x, y }), until)
    /** The latest of the game's cooldown as last seen, a hold, and the timetable's time (`availableAt`), which is only a hint. */
    const readyAt = areaInfo => Math.max(areaInfo.timeSinceRequest + areaInfo.extraData[2] * 1000, heldUntil.get(keyOf(areaInfo)) ?? 0, areaInfo.availableAt ?? 0)
    const underAttack = areaInfo => movements.some(movement =>
        movement.kingdomID == kingdomID && movement.targetAttack.x == areaInfo.x && movement.targetAttack.y == areaInfo.y)

    const source = pickSourceCastle(castles, kingdomID, options.sourceCastle, [AreaType.externalKingdom])
    const castle = source.castle
    if (source.fellBack) {
        const from = castleName(castle)
        console.warn("towersSourceCastleGone", from)
        report("running", "statusTowersCastleFallback", { castle: from })
    }

    /** The first fortress that is ready by the bot's data and still ready at a fresh look, or undefined. */
    async function nextTarget() {
        for (const areaInfo of [...areas]) {
            if (underAttack(areaInfo) || readyAt(areaInfo) - Date.now() > -OPEN_MARGIN_MS)
                continue
            const look = await ClientCommands.preSpyInfo(areaInfo.x, areaInfo.y, kingdomID, false)
            if (err[look?.result] == "INVALID_POSITION" || (look?.areaInfo && look.areaInfo.type != type)) {
                forget(areaInfo)
                continue
            }
            if (look?.areaInfo?.extraData)
                Object.assign(areaInfo, { extraData: look.areaInfo.extraData, timeSinceRequest: look.areaInfo.timeSinceRequest })
            if (areaInfo.extraData[2] > 0)
                continue
            return areaInfo
        }
    }

    const sendHit = async () => {
        const commander = await waitForCommanderAvailable(options.commanderWhiteList,
            undefined,
            (a, b) => b.getEffects(type).speedBonus - a.getEffects(type).speedBonus, filename)

        let target
        try {
            const attackInfo = await waitToAttack(async () => {
                refuseLockedCastle(castle)
                target = await nextTarget()
                if (!target)
                    return
                const lord = await openAttackScreen(castle, target, kingdomID, commander)
                const effects = lord.getEffects(type)
                const hasShieldMadiens = effects.AttackSupportUnits
                const level = levelOf(target)
                const attackInfo = getAttackInfo(kingdomID, castle, target, lord, level, undefined, horse, effects.additionalWaves)
                const flankUnits = getAmountSoldiersFlank(level, effects.attackUnitAmountFlank)
                const courtyard = hasShieldMadiens ? 0 : courtyardRoom(level, effects)

                if (army.mode == "waves") {
                    fillFromPlan(attackInfo, army.waves, castle.unitInventory, {
                        flankUnits, frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
                        flankTools: getTotalAmountToolsFlank(level, 0), frontTools: getTotalAmountToolsFront(level),
                        courtyard,
                    }, { kingdom: kingdomID, areaType: type })
                    return await sendAttack(attackInfo, kingdomID, target.x, target.y, { deleteReports: options.deleteReports })
                }

                const attackerTroops = castle.unitInventory.filter(unit => unit.amount > 0 &&
                    unit.unitInfo.fightType == 0 &&
                    unit.unitInfo.beefSupply == undefined &&
                    unit.unitInfo.role &&
                    eats(autofill.supply, unit.unitInfo) &&
                    !(kingdomID == KingdomID.firePeaks && unit.unitInfo.wodID == 277 && !hasShieldMadiens))

                orderUnits(attackerTroops, autofill.unitOrder)

                const allTroopCount = attackerTroops.reduce((total, unit) => total + unit.amount, 0)
                if (allTroopCount < minTroopCount + (hasShieldMadiens ? 0 : minTroopCountCY))
                    throw "NO_MORE_TROOPS"

                attackInfo.A.forEach((wave, i) => {
                    if (i > 2 && kingdomID != KingdomID.firePeaks)
                        return
                    if (i > 4 && kingdomID == KingdomID.firePeaks)
                        return

                    let maxTroops = flankUnits
                    wave.L.U.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerTroops, maxTroops))
                })

                if (!hasShieldMadiens) {
                    let maxTroops = courtyard
                    attackInfo.RW.forEach(unitSlot =>
                        maxTroops -= assignUnit(unitSlot, attackerTroops, maxTroops))
                }

                return await sendAttack(attackInfo, kingdomID, target.x, target.y, { deleteReports: options.deleteReports })
            }, filename)

            if (!attackInfo) {
                freeCommander(commander.lordID)
                return false
            }

            const march = attackInfo.AAM.M
            if (playerCooldownMs > 0) {
                const until = Date.now() + Math.max(0, Number(march.TT) - Number(march.PT) || 0) * 1000 + playerCooldownMs
                heldUntil.set(keyOf(target), until)
                memory.set(COOLDOWNS_KEY, [...runningCooldowns().filter(([x, y]) => x != target.x || y != target.y), [target.x, target.y, until]])
            }
            report("running")
            console.info("hittingTargetAttack", KingdomID[kingdomID], ' ', 'C', attackInfo.AAM.UM.L.VIS + 1, ' ', march.TA[1], ':', march.TA[2], " ", pretty(Math.round(1000000000 * Math.abs(Math.max(0, march.TT - march.PT))), 's'), "tillImpactAttack")
            return true
        } catch (e) {
            e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
            if (target && (e == "COOLING_DOWN" || e == "ATTACK_SCREEN_REFUSED"))
                heldUntil.set(keyOf(target), Date.now() + NOT_READY_HOLD_MS)
            switch (e) {
                case "NO_MORE_TROOPS":
                    await waitForCastleTroops(castle, filename, army.waves)
                    return true
                case "CASTLE_LOCKED":
                    await waitForCastleUnlock(castle, filename)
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
                    await waitOutDailyLimit(report)
                    return true
                default:
                    throw e
            }
        }
    }

    const byDistance = (a, b) =>
        (Math.pow(castle.areaInfo.x - a.x, 2) + Math.pow(castle.areaInfo.y - a.y, 2)) -
        (Math.pow(castle.areaInfo.x - b.x, 2) + Math.pow(castle.areaInfo.y - b.y, 2))

    /**
     * Where the fortresses come from: the gge-tracker.com timetable when the player opted in and the runner has it, else
     * the map around the castle. A fortress already known keeps the game's data on it and takes the timetable's time.
     */
    let listFrom
    /** When a full scan last found the list in use, or undefined; and whether any scan is reading the map now. */
    let fullAt
    let scanning = false
    let askedAt = 0
    /** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
    const searchRadius = () => Math.min(Number(options.searchRadius) || searchRadiusOption.default, searchRadiusOption.max)
    let scannedRadius
    async function findFortresses() {
        askedAt = Date.now()
        const timetable = await askTracker({ kind: "fortresses", kingdom: kingdomID })
        if (timetable.ok) {
            const known = new Map(areas.map(areaInfo => [keyOf(areaInfo), areaInfo]))
            const listed = timetable.fortresses.map(fortress => Object.assign(
                known.get(keyOf(fortress)) ?? stubAt(fortress.x, fortress.y),
                { availableAt: fortress.availableAt }))
            const listedKeys = new Set(listed.map(keyOf))
            areas = listed.concat(areas.filter(areaInfo => !listedKeys.has(keyOf(areaInfo)) && underAttack(areaInfo)))
            if (listFrom != "timetable")
                console.info("fortressTimetableUsed", KingdomID[kingdomID], ' ', listed.length)
            listFrom = "timetable"
        } else if (!scanning && (listFrom != "map" || scannedRadius != searchRadius())) {
            if (timetable.error != "off" && listFrom != "map")
                console.info("fortressTimetableUnavailable", KingdomID[kingdomID], ' ', timetable.error)
            scannedRadius = searchRadius()
            listFrom = "map"
            const saved = memory.get(SAVED_KEY)
            if (saved?.from == keyOf(castle.areaInfo) && saved.radius == scannedRadius && Array.isArray(saved.spots) && saved.spots.length > 0) {
                const known = new Map(areas.map(areaInfo => [keyOf(areaInfo), areaInfo]))
                areas = saved.spots.map(([x, y]) => known.get(`${x}:${y}`) ?? stubAt(x, y))
                fullAt = saved.fullAt
                console.info("fortressListSaved", KingdomID[kingdomID], ' ', areas.length)
            } else
                await scanMap({ full: false })
        }
        if (listFrom == "map" && !scanning && !(Date.now() - (fullAt ?? 0) < FULL_SCAN_GAP_MS))
            scanMap({ full: true })
        areas.sort(byDistance)
    }

    /**
     * Scans the map within the search radius and resolves once it finds the first fortress, or when it ends: the rest
     * join the list as the scan reads them, so hits start long before a whole-map scan is done. A plain scan starts a
     * new list and stops at the first empty ring of blocks past what it found; a `full` one walks every block within the
     * radius and adds to the list in use, which keeps being hit meanwhile. A scan that found any is kept for the next
     * start, and one that failed is tried again at the next refresh.
     */
    function scanMap({ full }) {
        const radius = scannedRadius, from = keyOf(castle.areaInfo)
        if (!full)
            areas = []
        scanning = true
        let firstFound
        const found = new Promise(resolve => { firstFound = resolve })
        const join = more => {
            const have = new Set(areas.map(keyOf))
            areas.push(...more.filter(areaInfo => !have.has(keyOf(areaInfo))))
            areas.sort(byDistance)
            firstFound()
        }
        areasAround(ClientCommands.getAreaInfo, kingdomID, castle.areaInfo, e => e.type == type, { radius, onFound: join, stopAtEmptyRing: !full })
            .then(all => {
                join(all)
                if (full)
                    fullAt = Date.now()
                if (all.length > 0)
                    memory.set(SAVED_KEY, { from, radius, spots: all.map(areaInfo => [areaInfo.x, areaInfo.y]), ...full && { fullAt } })
            })
            .catch(error => {
                console.warn(error)
                if (!full)
                    scannedRadius = undefined
            })
            .finally(() => {
                scanning = false
                firstFound()
            })
        return found
    }

    /** Drops a fortress a fresh look no longer finds, and the kept list with it, so the next look at the map scans it again. */
    function forget(areaInfo) {
        areas = areas.filter(other => other !== areaInfo)
        memory.set(SAVED_KEY, null)
        fullAt = undefined
        if (listFrom == "map")
            scannedRadius = undefined
        console.warn("fortressGone", KingdomID[kingdomID], ' ', keyOf(areaInfo))
    }

    /**
     * Says why no attack leaves: no fortress in range, or every one cooling down and when the first opens. A wait under
     * a minute, or one for fortresses all under attack, says nothing new.
     */
    function reportWait(nextAt) {
        const fromMap = listFrom == "map"
        if (areas.length == 0)
            return report("waiting", fromMap ? "statusFortressesNoneFound" : "statusFortressesNoneListed", fromMap ? { radius: scannedRadius } : {})
        const left = nextAt - Date.now()
        if (nextAt == Infinity || left < 60_000)
            return
        const minutes = Math.ceil(left / 60_000)
        report("waiting", fromMap ? "statusFortressesCooling" : "statusFortressesCoolingTimetable",
            { ...fromMap && { radius: scannedRadius }, hours: Math.floor(minutes / 60), minutes: minutes % 60 })
    }

    await findFortresses()
    while (await sendHit());

    while (true) {
        if (Date.now() - askedAt >= TIMETABLE_ASK_GAP_MS)
            await findFortresses()
        let minimumTimeTillHit = Infinity
        for (const areaInfo of areas)
            if (!underAttack(areaInfo))
                minimumTimeTillHit = Math.min(minimumTimeTillHit, readyAt(areaInfo))
        const time = minimumTimeTillHit == Infinity ? IDLE_RECHECK_MS[0] : Math.min(Math.max(0, minimumTimeTillHit - Date.now()) + OPEN_MARGIN_MS, IDLE_RECHECK_MS[1])
        reportWait(minimumTimeTillHit)
        console.info("waitingForNextPossibleHit", Math.round(time / 1000), "waitingForNextPossibleHit2")
        await new Promise(r => setTimeout(r, time).unref())

        while (await sendHit());
    }
}

module.exports = (kingdomID, fallbackLevel, options, filename) => runAs(filename, () => fortressHit(kingdomID, fallbackLevel, options, filename))
