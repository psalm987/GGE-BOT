const optionDefs = [
    {
        type: "Rows",
        key: "targets",
        columns: [
            { key: "castle", type: "castle", legacyKingdom: "kingdom" },
            { key: "tool", type: "tool", source: "buy" },
            { key: "stock", type: "number", min: 0, max: 2_000_000_000, default: 0 },
        ],
        default: []
    },
    {
        type: "Number",
        key: "margin",
        min: 0,
        max: 1_000_000,
        step: 100,
        default: 4000, advanced: true
    },
    {
        type: "Number",
        key: "coinFloor",
        min: 0,
        max: 2_147_483_647,
        step: 1000,
        unit: "coins",
        default: 0, advanced: true
    },
    {
        type: "Number",
        key: "spendCap",
        min: 1000,
        max: 2_147_483_647,
        step: 1000,
        unit: "coins",
        default: 500_000, advanced: true
    },
    {
        type: "Checkbox",
        key: "burnOverflow",
        default: false, advanced: true
    },
    {
        type: "Number",
        key: "overflowThreshold",
        min: 1_000_000,
        max: 2_147_483_647,
        step: 1_000_000,
        unit: "coins",
        default: 2_000_000_000, advanced: true
    },
    {
        type: "Checkbox",
        key: "dryRunOrders",
        default: false, advanced: true
    }

]

if (require('node:worker_threads').isMainThread)
    return module.exports = { pluginOptions: optionDefs }

const { events, botConfig } = require("../ggeBot.js")
const { resources, castles } = require("../protocols.js")
const { readLegacy, MAIN_CASTLE } = require("../legacyOptions.js")
const { chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")
const { units, mainCastle, liveOffers, buy } = require("../armourer.js")
const stock = require("./stock.js")

const NAME = require("path").basename(__filename, ".js")
/** Read at every check: SetPluginOptions changes the settings while the bot runs, with no restart. */
const settings = () => readLegacy(optionDefs, botConfig.plugins[NAME] ?? {})
const reportStatus = require("../pluginStatus.js").statusReporter(__filename)
reportStatus("waiting", "statusBuyToolsStarting")

const NOT_ENOUGH_COINS = 10
/** STORAGE_CAPACITY_REACHED and TOO_MANY_TOOLS. */
const STORAGE_FULL = [154, 240]
/**
 * A buy joins the row's castle first, as the client does, but no live test has shown the tools land there rather than
 * in the kingdom's main castle (docs/protocol/tools.md). So for a castle that is not the main one, the count the row
 * had when the bot last bought for it, so a row whose purchases never show up stops buying.
 */
const sentAt = new Map()
/** The most purchases one run sends, the overflow burn's included, so a refusal the bot can't read ends it. */
const MAX_ORDERS_PER_RUN = 20

const option = (options, key, fallback) => Number.isFinite(Number(options[key])) && options[key] !== "" && options[key] !== null ? Number(options[key]) : fallback

/** The account's castle a row names, with its kingdom and whether it is that kingdom's main castle. A row of the main castle marker finds it by area type. */
function castleOf(ref) {
    const castle = ref.id == MAIN_CASTLE ? mainCastle(ref.kingdom) : castles.find(c => c.kingdomID == ref.kingdom && c.id == ref.id && c.areaInfo)
    return castle && { id: castle.id, kingdom: castle.kingdomID, main: castle == mainCastle(castle.kingdomID), area: castle }
}

/** The rows with a castle, a known tool and a stock above 0. A row with no stock, or a stock of 0, never buys. */
const targetRows = options => (Array.isArray(options.targets) ? options.targets : [])
    .map(row => ({ ref: row.castle, tool: Number(row.tool), stock: Number(row.stock) }))
    .filter(row => units.has(row.tool) && row.stock > 0 && Number.isInteger(row.ref?.kingdom) && Number.isInteger(row.ref?.id))

/** Outcomes of one target, best first. */
const OUTCOMES = ["bought", "met", "refused", "storageFull", "capReached", "coinFloor", "noOffer", "noCastle", "notArrived"]
const BLOCKERS = ["noCastle", "notArrived", "noOffer", "coinFloor", "capReached", "storageFull", "refused"]
const STATUS_KEY = { noCastle: "statusBuyToolsNoCastle", notArrived: "statusBuyToolsNotArrived", noOffer: "statusBuyToolsNoOffer", coinFloor: "statusBuyToolsCoinFloor", capReached: "statusBuyToolsCapReached", storageFull: "statusBuyToolsStorageFull", refused: "statusBuyToolsRefused" }

/** Spends the coins above the threshold on the targeted tools, in row order, until the next package doesn't fit. */
async function burnOverflow(rows, offers, coins, dryRun, active, threshold, orders) {
    let spent = 0
    for (const row of rows) {
        const offer = offers.get(row.tool)
        while (offer && orders < MAX_ORDERS_PER_RUN && active()) {
            const excess = coins - spent - threshold
            const count = Math.min(Math.floor(excess / offer.price), offer.maxPerClick)
            if (!(count > 0))
                break
            const result = await buy(offer, count, row.castle.area, dryRun)
            orders++
            if (result !== 0)
                break
            spent += count * offer.price
            await pause(1500, 4000)
        }
    }
    if (spent > 0)
        console.log("coinsBurned", spent)
    return spent
}

async function cycle(active) {
    const options = settings()
    const rows = targetRows(options).map(row => ({ ...row, castle: castleOf(row.ref) }))
    if (rows.length == 0) {
        reportStatus("waiting", "statusBuyToolsNoTargets")
        return 60 * 60_000
    }
    if (!Number.isFinite(resources.coins)) {
        reportStatus("waiting", "statusBuyToolsNoAnswer")
        return 10 * 60_000
    }
    const dryRun = Boolean(options.dryRunOrders)
    const margin = option(options, "margin", 4000), coinFloor = option(options, "coinFloor", 0), spendCap = option(options, "spendCap", 500_000)
    const threshold = option(options, "overflowThreshold", 2_000_000_000)

    await stock.refreshHome()
    const offers = liveOffers()
    let coins = resources.coins
    let spent = 0
    let bought = 0
    let orders = 0
    const outcomes = rows.map(() => new Set())
    const dryBought = new Map()

    for (const [i, row] of rows.entries()) {
        if (!row.castle) {
            outcomes[i].add("noCastle")
            continue
        }
        const offer = offers.get(row.tool)
        if (!offer) {
            outcomes[i].add("noOffer")
            continue
        }
        const key = `${row.castle.kingdom}:${row.castle.id}:${row.tool}`
        const have = stock.toolStock(row.tool, { castle: row.castle }).total
        if (!row.castle.main && sentAt.has(key) && have <= sentAt.get(key)) {
            console.warn("buyToolsNotArrived", key)
            outcomes[i].add("notArrived")
            continue
        }
        const deficit = row.stock - have - (dryBought.get(key) ?? 0)
        if (deficit <= 0) {
            outcomes[i].add("met")
            continue
        }
        let wanted = Math.ceil((deficit + margin) / offer.perPackage)
        while (wanted > 0) {
            if (orders >= MAX_ORDERS_PER_RUN) {
                outcomes[i].add("capReached")
                break
            }
            const byFloor = Math.floor((coins - coinFloor) / offer.price)
            const byCap = Math.floor((spendCap - spent) / offer.price)
            const count = Math.min(wanted, offer.maxPerClick, byFloor, byCap)
            if (!(count > 0)) {
                outcomes[i].add(byFloor <= byCap ? "coinFloor" : "capReached")
                break
            }
            if (!active())
                return
            const result = await buy(offer, count, row.castle.area, dryRun)
            orders++
            if (result !== 0) {
                outcomes[i].add(STORAGE_FULL.includes(result) ? "storageFull" : result == NOT_ENOUGH_COINS ? "coinFloor" : "refused")
                break
            }
            const cost = count * offer.price
            spent += cost
            coins = dryRun ? coins - cost : Number.isFinite(resources.coins) ? resources.coins : coins - cost
            bought += count * offer.perPackage
            wanted -= count
            if (!dryRun)
                sentAt.set(key, have)
            dryBought.set(key, (dryBought.get(key) ?? 0) + count * offer.perPackage)
            outcomes[i].add("bought")
            await pause(1500, 4000)
        }
    }

    let burned = 0
    if (options.burnOverflow && coins > threshold)
        burned = await burnOverflow(rows, offers, coins, dryRun, active, threshold, orders)

    const finals = outcomes.map(set => OUTCOMES.find(outcome => set.has(outcome)) ?? "noOffer")
    if (bought > 0 || burned > 0)
        reportStatus("running", "statusBuyToolsBought", { tools: bought, coins: spent + burned })
    else if (finals.every(outcome => outcome == "met"))
        reportStatus("waiting", "statusBuyToolsTargetsMet")
    else {
        const blocker = BLOCKERS.find(b => finals.includes(b))
        reportStatus("waiting", STATUS_KEY[blocker], { tool: String(units.get(rows[finals.indexOf(blocker)].tool).type) })
    }
    return boxMullerRandom(55 * 60_000, 70 * 60_000)
}

events.once("load", () => chore("buyTools", cycle, boxMullerRandom(4 * 60_000, 10 * 60_000)))
