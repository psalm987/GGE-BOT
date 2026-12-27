/**
 * Food manager: sends food to a main or kingdom castle that is about to run out, from the castle that can spare the
 * most. A castle of the same kingdom sends by market cart (`crm`). Another kingdom sends by kingdom transfer (`kgt`),
 * which the game takes one at a time into each kingdom, so this sends in castleSupply.js's turn and keeps the next
 * transfer for food while a castle runs low. The decisions live in foodPlan.js. Never rubies.
 */
if (require("node:worker_threads").isMainThread)
    return module.exports = {
        pluginOptions: [
            { type: "Number", key: "runningOutHours", min: 0.5, max: 48, step: 0.5, unit: "hours", default: 6 },
            { type: "Number", key: "donorKeeps", min: 0, max: 10_000_000, step: 10_000, default: 100_000 },
            { type: "Number", key: "donorHours", min: 0, max: 240, step: 1, unit: "hours", default: 24 },
            { type: "Number", key: "smallestSend", min: 1000, max: 1_000_000, step: 1000, default: 5000 },
            { type: "Checkbox", key: "fillReceiver", default: true },
            { type: "Checkbox", key: "foodUseSkips", default: true },
            { type: "SkipTypes", key: "skipTypes" },
            { type: "Checkbox", key: "foodDryRun", default: true },
            { type: "Label", key: "feedKingdoms" },
            { type: "Checkbox", key: "feedGreatEmpire", default: true },
            { type: "Checkbox", key: "feedBurningSands", default: true },
            { type: "Checkbox", key: "feedEverwinter", default: true },
            { type: "Checkbox", key: "feedFirePeaks", default: true },
        ],
    }

const err = require("../err.json")
const { events, botConfig } = require("../ggeBot.js")
const { castles, ClientCommands, KingdomID } = require("../protocols.js")
const { ask, chore } = require("../chores.js")
const { armyGap } = require("../armyGap.js")
const { boxMullerRandom, pause } = require("../pacing.js")
const { marketInfo, cartCapacity, learnCapacity } = require("../carts.js")
const { inTurn, keepForFood, arriving, LANDING } = require("../castleSupply.js")
const { secondsLeft, skipTransfer } = require("../transferSkips.js")
const { pluginMemory } = require("../pluginMemory.js")
const { castleName } = require("../towers.js")
const { larderOf, isHungry, pickDonor } = require("../foodPlan.js")

/** Read on every look, because the runner changes it in place when the player saves. */
const options = botConfig.plugins[require("node:path").basename(__filename, ".js")] ?? {}
const reportStatus = require("../pluginStatus.js").statusReporter(__filename)
const memory = pluginMemory(__filename)
reportStatus("waiting", "statusSendResourcesStarting")

const MINUTE = 60_000, HOUR = 60 * MINUTE
/** The kingdoms the plugin feeds and takes from, by the option that ticks them. Storm has a food sender of its own. */
const KINGDOMS = new Map([
    [KingdomID.greatEmpire, "feedGreatEmpire"], [KingdomID.burningSands, "feedBurningSands"],
    [KingdomID.everWinterGlacier, "feedEverwinter"], [KingdomID.firePeaks, "feedFirePeaks"],
])
const NO_ANSWER_MS = 10 * MINUTE
const calmLook = () => boxMullerRandom(20 * MINUTE, 30 * MINUTE)
const hungryLook = () => boxMullerRandom(10 * MINUTE, 15 * MINUTE)
/** The next transfer into a hungry castle's kingdom stays kept for food this long, past the next look. */
const KEEP_MS = 20 * MINUTE
/** A castle whose send the game refused is passed over this long. */
const REFUSED_MS = HOUR
/** Skips make a transfer land this long before the food runs out. */
const MARGIN_S = 5 * 60

const amountOption = (key, fallback) => Number.isFinite(Number(options[key] ?? undefined)) ? Number(options[key]) : fallback
const rulesNow = () => ({
    hungryHours: amountOption("runningOutHours", 6),
    keep: amountOption("donorKeeps", 100_000),
    donorHours: amountOption("donorHours", 24),
    smallest: Math.max(1000, amountOption("smallestSend", 5000)),
    fill: options.fillReceiver !== false,
})
/** On unless the player turned it off. */
const dryRun = () => options.foodDryRun !== false
const maySkip = () => options.foodUseSkips !== false

const keyOf = castle => `${castle.kingdomID}:${castle.id}`
const receives = castle => LANDING.has(castle.areaInfo?.type)

/** Food on carts, `{ to, amount, at }`: the castle list doesn't show it, so it is kept across restarts. */
const cartsOut = () => (memory.get("carts") ?? []).filter(cart => cart.at > Date.now())

/** The food in the kingdom transfer on its way to the castle, or undefined. The game lists what arrives, after the loss. */
function transferArrival(castle) {
    const seconds = secondsLeft(castle.resourceTransfer)
    const amount = seconds > 0 ? Number(castle.resourceTransfer.resources?.food) || 0 : 0
    return amount > 0 ? { amount, at: Date.now() + seconds * 1000 } : undefined
}
const larder = castle => larderOf(castle, [
    ...cartsOut().filter(cart => cart.to == keyOf(castle)),
    ...receives(castle) ? [transferArrival(castle)].filter(Boolean) : [],
])

const refusedUntil = new Map()
const refusedKey = (command, from) => `${command}:${keyOf(from)}`
/** The castles that may send by `command`: "crm" within the hungry castle's kingdom, "kgt" from the others. */
const donorsFor = (command, to) => castles
    .filter(c => KINGDOMS.has(c.kingdomID) && Number.isInteger(c.id) && c.areaInfo && (c.kingdomID == to.kingdomID) == (command == "crm"))
    .filter(c => (refusedUntil.get(refusedKey(command, c)) ?? 0) <= Date.now())
    .map(larder)

function refused(command, request, from, to, result) {
    refusedUntil.set(refusedKey(command, from), Date.now() + REFUSED_MS)
    console.warn(command == "crm" ? "sendResourcesRefused" : "foodManagerRefused", err[result] ?? result, " ", JSON.stringify(request))
    return { kind: "refused", to }
}

async function sendByCart(to, market) {
    const info = c => market?.get(c.id)
    const pick = pickDonor(larder(to), donorsFor("crm", to), rulesNow(), { limit: c => (Number(info(c)?.AC) || 0) * cartCapacity(c, info(c)) })
    if (!pick)
        return
    const { from, amount } = pick
    const request = { SID: from.id, TX: to.areaInfo.x, TY: to.areaInfo.y, G: [["F", amount]] }
    if (dryRun()) {
        console.log("dryRunCrm", JSON.stringify(request))
        return { kind: "dryRun", to, amount }
    }
    await armyGap()
    const { result, carts, seconds } = await ClientCommands.sendCarts(from, request.TX, request.TY, -1, request.G)
        .catch(error => ({ result: String(error?.message ?? error) }))
    if (result !== 0)
        return refused("crm", request, from, to, result)
    console.log("sendResourcesSent", JSON.stringify(request))
    if (carts > 0)
        learnCapacity(from, amount, carts)
    from.food -= amount
    info(from).AC = Number(info(from).AC) - (carts || Number(info(from).AC))
    memory.set("carts", [...cartsOut(), { to: keyOf(to), amount, at: Date.now() + (seconds || 1800) * 1000 }])
    return { kind: "sent", to, amount }
}

/** Skips the transfer on its way so it lands before the food runs out. */
const hurry = to => {
    const { food, burn } = larder(to)
    const runsOutIn = burn > 0 ? food / burn * 3600 : Infinity
    return skipTransfer(to, { landWithin: Math.max(0, runsOutIn - MARGIN_S), skipTypes: options.skipTypes })
}

async function sendByTransfer(to) {
    const pick = pickDonor(larder(to), donorsFor("kgt", to), rulesNow(), { share: arriving(to.kingdomID) })
    if (!pick)
        return
    const { from, amount } = pick
    const request = { SCID: from.id, SKID: from.kingdomID, TKID: to.kingdomID, G: [["F", amount]] }
    if (dryRun()) {
        console.log("dryRunKgt", JSON.stringify(request))
        return { kind: "dryRun", to, amount }
    }
    if (secondsLeft(to.resourceTransfer) > 0) {
        keepForFood(to.kingdomID, KEEP_MS)
        return { kind: "slotTaken", to }
    }
    const result = await ClientCommands.kingdomUnitTransfer(request.SCID, request.SKID, request.TKID, request.G)
        .catch(error => String(error?.message ?? error))
    if (result !== 0)
        return refused("kgt", request, from, to, result)
    console.log("foodManagerSent", JSON.stringify(request))
    from.food -= amount
    if (maySkip())
        await hurry(to)
    return { kind: "sent", to, amount }
}

/** One hungry castle's turn: hurries food already on its way, then sends by cart, then by transfer while it is still hungry. */
async function feed(to, market) {
    if (transferArrival(to) && maySkip() && !dryRun()) {
        await hurry(to)
        // Landed food shows only in the next castle list, so sending more now would send it twice.
        if (!transferArrival(to))
            return { kind: "onTheWay", to }
    }
    const byCart = await sendByCart(to, market)
    if (byCart?.kind == "dryRun" || !isHungry(larder(to), rulesNow()))
        return byCart ?? { kind: "onTheWay", to }
    if (byCart)
        await pause(2000, 4000)
    const byTransfer = await sendByTransfer(to)
    if (byCart?.kind == "sent")
        return byCart
    const coming = transferArrival(to) || cartsOut().some(cart => cart.to == keyOf(to))
    return byTransfer ?? byCart ?? { kind: coming ? "onTheWay" : "noDonor", to }
}

/** What the status says when castles differ, first first. */
const STATUS = {
    sent: ["running", "statusFoodManagerSent"],
    dryRun: ["running", "statusSendResourcesDryRun"],
    refused: ["waiting", "statusFoodManagerRefused"],
    noDonor: ["waiting", "statusFoodManagerNoDonor"],
    slotTaken: ["waiting", "statusFoodManagerSlotTaken"],
    onTheWay: ["waiting", "statusFoodManagerOnTheWay"],
}
function report(outcomes) {
    const kind = Object.keys(STATUS).find(k => outcomes.some(o => o.kind == k))
    if (!kind)
        return reportStatus("waiting", "statusFoodManagerFed")
    const { to, amount } = outcomes.find(o => o.kind == kind)
    reportStatus(...STATUS[kind], { target: castleName(to), ...amount !== undefined && { amount } })
}

async function look(active) {
    const fed = castles.filter(c => receives(c) && Number.isInteger(c.id) && options[KINGDOMS.get(c.kingdomID)] !== false && KINGDOMS.has(c.kingdomID))
    if (fed.length == 0) {
        reportStatus("waiting", "statusFoodManagerNoKingdom")
        return calmLook()
    }
    // The castles' food doesn't drop locally as troops eat, so nothing is decided on old figures.
    const { result } = await ask("dcl", { CD: 1 })
    if (result !== 0) {
        reportStatus("waiting", "statusFoodManagerNoAnswer")
        return NO_ANSWER_MS
    }
    const outcomes = await inTurn(async () => {
        const hungry = fed.map(larder).filter(l => isHungry(l, rulesNow())).sort((a, b) => a.hoursLeft - b.hoursLeft)
        const market = hungry.length ? await marketInfo() : undefined
        const done = []
        for (const { castle } of hungry) {
            if (!active())
                break
            done.push(await feed(castle, market))
        }
        return done
    })
    report(outcomes)
    return outcomes.length ? hungryLook() : calmLook()
}

events.once("load", () => {
    const wake = chore("foodManager", look, boxMullerRandom(3 * MINUTE, 5 * MINUTE))
    events.on("configModified", () => wake(boxMullerRandom(5000, 10_000)))
})
