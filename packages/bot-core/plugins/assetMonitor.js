/**
 * It ships in Log only. The attack and occupation commands for these areas are not confirmed by a trace yet
 * (docs/protocol/assets.md), so assetMonitorPlan.CLEAR_COMMAND is undefined and nothing is ever sent for real: the log
 * says what would be cleared and with which army. A capture is read from the owner of the area's tile, one read per
 * asset per check. How the game itself shows an occupation is still open, so a `css` push only brings the next check forward.
 */
const plan = require("../assetMonitorPlan.js")

if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: plan.optionDefs(), checks: require("../commanderOptions.js").commanderChecks, breaksPeace: true }

const path = require("node:path")
const { castles, AreaType, ClientCommands } = require("../protocols.js")
const { events, botConfig, xtHandler, playerInfo } = require("../ggeBot.js")
const { waitToAttack, getAttackInfo, assignUnit, getAmountSoldiersFlank, getAmountSoldiersFront, getTotalAmountToolsFlank, getTotalAmountToolsFront,
    courtyardRoom, sendAttack, openAttackScreen, accountLimits } = require("./attack/attack.js")
const { accountProtected } = require("./attack/sharedGloryLogic.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("./commander.js")
const { readArmy, fillFromPlan, parseAutofill, orderUnits, eats, choice, HORSES } = require("../army.js")
const { presetsListed } = require("../gamePresets.js")
const { chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")
const { statusReporter } = require("../pluginStatus.js")
const { pluginMemory } = require("../pluginMemory.js")
const { pickSourceCastle, castleName } = require("../towers.js")

const name = path.basename(__filename, ".js")
const MINUTE = 60_000
const SLOT_LEVEL = 70
const MIN_TROOPS = 100
const MAIN_CASTLES = [AreaType.mainCastle, AreaType.externalKingdom]
const PHASE_ORDER = { captured: 0, gaveUp: 1, cleared: 2 }

const optionsNow = () => botConfig.plugins[name] ?? {}
const reportStatus = statusReporter(__filename)
const memory = pluginMemory(__filename)

let ledger = memory.get("assets") ?? {}
const tiles = new Map()

const label = entry => `${entry.kind} ${entry.x}:${entry.y}`
const remember = () => memory.set("assets", ledger)
const update = entry => { ledger[entry.key] = entry }

async function readOwner(entry) {
    try {
        const reply = await ClientCommands.getAreaInfo(entry.kingdom, entry.x, entry.y, entry.x, entry.y, false)
        const tile = reply.result == 0 ? reply.areaInfo?.find(area => area.x == entry.x && area.y == entry.y) : undefined
        if (tile)
            tiles.set(entry.key, tile)
        return plan.ownerOf(tile, reply.ownerInfo, playerInfo.playerID)
    } catch (error) {
        console.debug("[assetMonitor] read failed", entry.key, error)
        return { who: "unknown" }
    }
}

function sourceFor(entry, settings) {
    const own = castles.filter(castle => castle.id != entry.id)
    return pickSourceCastle(own, entry.kingdom, settings.source?.kingdom == entry.kingdom ? settings.source : undefined, MAIN_CASTLES).castle
}

const capLeft = () => {
    const { used, limit } = accountLimits()
    return used === undefined || used < limit
}

async function gate(entry) {
    const settings = plan.readSettings(optionsNow())
    const protectedNow = settings.protect ? await accountProtected(entry.kingdom) : false
    const source = sourceFor(entry, settings)
    return { settings, source, verdict: plan.decide(entry, { settings, protectedNow, capLeft: capLeft(), source, command: plan.CLEAR_COMMAND }) }
}

function autofillWaves(attackInfo, inventory, room, autofill) {
    const troops = inventory.filter(unit => unit.amount > 0 && unit.unitInfo.fightType == 0 && unit.unitInfo.role && eats(autofill.supply, unit.unitInfo))
    orderUnits(troops, autofill.unitOrder)
    if (troops.reduce((total, unit) => total + unit.amount, 0) < MIN_TROOPS)
        throw "NO_MORE_TROOPS"
    for (const wave of attackInfo.A)
        for (const side of ["L", "M", "R"]) {
            let space = side == "M" ? room.frontUnits : room.flankUnits
            wave[side].U.forEach(slot => space -= assignUnit(slot, troops, space))
        }
    let space = room.courtyard
    attackInfo.RW.forEach(slot => space -= assignUnit(slot, troops, space))
}

/**
 * One clearing attack inside the account's attack queue. The plan is asked again here, because protection, Log only
 * or the cap may have changed while the attack waited for a commander or its turn.
 */
async function attackOnce(entry, army, commander, options) {
    const { source, verdict } = await gate(entry)
    if (verdict.act != "send")
        throw { held: verdict.reason }
    const area = tiles.get(entry.key) ?? { type: plan.AREA_OF_KIND[entry.kind], x: entry.x, y: entry.y, extraData: [] }
    const lord = await openAttackScreen(source, area, entry.kingdom, commander)
    const effects = lord.getEffects(area.type)
    const attackInfo = getAttackInfo(entry.kingdom, source, area, lord, SLOT_LEVEL, undefined, choice(HORSES, options.horse, HORSES[0]), effects.additionalWaves)
    Object.assign(attackInfo, plan.CLEAR_COMMAND.fields)
    const room = {
        flankUnits: getAmountSoldiersFlank(SLOT_LEVEL, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(SLOT_LEVEL, effects.attackUnitAmountFront),
        flankTools: getTotalAmountToolsFlank(SLOT_LEVEL, 0), frontTools: getTotalAmountToolsFront(SLOT_LEVEL), courtyard: courtyardRoom(SLOT_LEVEL, effects),
    }
    if (army.mode == "waves")
        fillFromPlan(attackInfo, army.waves, source.unitInventory, room, { kingdom: entry.kingdom, areaType: area.type })
    else
        autofillWaves(attackInfo, source.unitInventory, room, parseAutofill(options))
    await pause(500, 1200)
    return sendAttack(attackInfo, entry.kingdom, entry.x, entry.y, { level: SLOT_LEVEL })
}

const HELD_STATUS = {
    protected: ["waiting", "statusAssetHeldProtected"],
    noSource: ["waiting", "statusAssetHeldNoSource"],
    cap: ["waiting", "statusAssetHeldCap"],
    logOnly: ["waiting", "statusAssetLogOnly"],
    unconfirmed: ["waiting", "statusAssetUnconfirmed"],
}

function sayHeld(entry, reason, source, army) {
    if (entry.said == reason)
        return
    update({ ...entry, said: reason })
    const from = source ? castleName(source) : undefined
    const about = JSON.stringify({ asset: label(entry), from, army: army && plan.armyLabel(army) })
    if (reason == "protected")
        console.warn("assetProtectedHold", JSON.stringify({ asset: label(entry), by: entry.by?.name ?? entry.by?.id }))
    else if (reason == "noSource")
        console.warn("assetNoSource", label(entry))
    else if (reason == "cap")
        console.warn("assetCap", label(entry))
    else if (reason == "logOnly")
        console.log("assetWouldClear", about)
    else if (reason == "unconfirmed")
        console.warn("assetUnconfirmed", about)
}

function armyOf(options) {
    const reports = []
    const record = (...report) => reports.push(report)
    const army = readArmy(options, record)
    return { army, record, reports }
}

async function handleCaptured(entry) {
    const options = optionsNow()
    const { army, record, reports } = armyOf(options)
    if (!army)
        return reports[0]
    const { source, verdict } = await gate(entry)
    const asset = label(entry)
    if (verdict.act == "hold") {
        sayHeld(ledger[entry.key], verdict.reason, source, army)
        return [...HELD_STATUS[verdict.reason], { asset }]
    }
    if (!await presetsListed(army, record))
        return reports[0]
    const commander = await waitForCommanderAvailable(options.commanderWhiteList, undefined, undefined, __filename)
    let outcome
    try {
        const reply = await waitToAttack(() => attackOnce(entry, army, commander, options), __filename)
        outcome = { sent: Boolean(reply) }
    } catch (error) {
        error == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
        if (error?.held) {
            sayHeld(ledger[entry.key], error.held, source, army)
            return [...HELD_STATUS[error.held], { asset }]
        }
        outcome = { error: typeof error == "string" ? error : "UNKNOWN" }
        if (outcome.error == "UNKNOWN")
            console.error(error)
    }
    const next = plan.afterAttack(ledger[entry.key], outcome)
    update(next)
    if (outcome.sent) {
        console.log("assetCleared", JSON.stringify({ asset, from: castleName(source), army: plan.armyLabel(army) }))
        return ["running", "statusAssetCleared", { asset }]
    }
    console.warn("assetRefused", JSON.stringify({ asset, error: outcome.error, tries: next.tries }))
    if (next.phase == "gaveUp") {
        console.error("assetGaveUp", asset)
        return ["error", "statusAssetGaveUp", { asset, tries: plan.MAX_TRIES }]
    }
    if (outcome.error == "NO_MORE_TROOPS")
        return ["waiting", "statusAssetWaitingTroops", { asset }]
    if (["PLAYER_HAS_PEACE", "TARGET_HAS_PEACE"].includes(outcome.error))
        return ["waiting", "statusAssetWaitingPeace", { asset }]
    return ["waiting", "statusAssetWaitingRetry", { asset }]
}

async function cycle() {
    const settings = plan.readSettings(optionsNow())
    const wait = () => boxMullerRandom(0.9 * settings.minutes * MINUTE, 1.1 * settings.minutes * MINUTE)
    ledger = plan.mergeLedger(ledger, plan.assetsOf(castles, settings.kinds))
    const list = plan.watched(ledger, settings)
    if (list.length == 0) {
        reportStatus("waiting", "statusAssetNone")
        return wait()
    }
    for (const asset of list) {
        const before = ledger[asset.key]
        const next = plan.observe(before, await readOwner(before), Date.now())
        if (before.phase == "ours" && next.phase == "captured")
            console.warn("assetCaptured", JSON.stringify({ asset: label(next), by: next.by?.name ?? next.by?.id }))
        if (before.phase != "ours" && next.phase == "ours")
            console.log("assetRegained", label(next))
        update(next)
    }
    remember()
    const open = plan.watched(ledger, settings).filter(entry => entry.phase != "ours").sort((a, b) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase])
    const headlines = []
    for (const entry of open) {
        if (entry.phase == "captured")
            headlines.push(await handleCaptured(entry))
        else if (entry.phase == "gaveUp")
            headlines.push(["error", "statusAssetGaveUp", { asset: label(entry), tries: plan.MAX_TRIES }])
        else
            headlines.push(["running", "statusAssetCleared", { asset: label(entry) }])
    }
    remember()
    reportStatus(...headlines[0] ?? ["running", "statusAssetWatching", { assets: list.length }])
    return wait()
}

reportStatus("waiting", "statusAssetStarting")
events.once("load", () => {
    const wake = chore(name, cycle, boxMullerRandom(20_000, 40_000))
    events.on("configModified", () => wake(boxMullerRandom(2_000, 6_000)))
    xtHandler.on("css", () => wake(boxMullerRandom(3_000, 8_000)))
})
