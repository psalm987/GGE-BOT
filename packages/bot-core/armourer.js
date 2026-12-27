/**
 * Buying tools from the armourer with coins: what the Armourer plugin and the Khan plugin's defence stock share.
 * A buy joins the castle, opens its armourer (`gbc`) and sends one `sbp` for a package the armourer lists right now,
 * as the game's client does. After Lazy Lord's armorerTools.js (MIT).
 */
const err = require("./err.json")
const { xtHandler } = require("./ggeBot.js")
const { resources } = require("./protocols.js")
const { events } = require("./ggeBot.js")
const { chore } = require("./chores.js")
const { keepOwner } = require("./requestOwner.js")
const { pause, boxMullerRandom } = require("./pacing.js")
const loadItem = require("./paths.js").loadItem
const { reportAction } = require("./pluginStatus.js")
const shops = require("./shops.js")
const { perClickOf } = require("./shopView.js")
const { mainCastle } = shops
const COINS_TAB = require("./shopTable.js").tabOf("armourer", "coins")

const ARMOURER_EVENT = COINS_TAB.event

const units = new Map(loadItem("units").map(unit => [Number(unit.wodID), unit]))
const packages = new Map(loadItem("packages").map(pack => [Number(pack.packageID), pack]))

/** The cheapest live coin package for each tool, as `{ pid, price, perPackage, maxPerClick }`. */
function liveOffers() {
    const offers = new Map()
    for (const pid of shops.listedPackageIDs(ARMOURER_EVENT)) {
        const pack = packages.get(pid)
        const tool = Number(pack?.unitID), price = Number(pack?.packagePriceC1)
        if (!pack || !units.has(tool) || !(price > 0))
            continue
        if (!offers.has(tool) || price < offers.get(tool).price)
            offers.set(tool, { pid, price, perPackage: Number(pack.unitAmount) || 1, maxPerClick: perClickOf(pack) })
    }
    return offers
}

/**
 * Buys `packagesToBuy` of `offer` into `castle`, one of the account's castles. Resolves to the game's result (0 when
 * the buy went through), after taking the new coin count from the reply: undefined when no reply came, or the error's
 * name when the castle could not be joined. With `dryRun` it logs the order and sends nothing.
 */
async function buy(offer, packagesToBuy, castle, dryRun) {
    const kingdom = castle.kingdomID
    const order = shops.orderOf(COINS_TAB, offer.pid, packagesToBuy, kingdom)
    if (dryRun) {
        console.log("dryRunSbp", JSON.stringify(order))
        return 0
    }
    let reply, result
    try {
        ({ reply, result } = await shops.visit(castle, async () => {
            await shops.open(castle, kingdom)
            return shops.send(order)
        }))
    } catch (error) {
        result = String(error?.message ?? error)
    }
    console.debug("armourerBuyReply", castle.id, result, reply?.grc?.AID)
    if (result === 0 && reply.gcu)
        xtHandler.emit("gcu", reply.gcu)
    if (result !== 0)
        console.warn("buyToolsRefused", JSON.stringify(order), " ", result === undefined ? "TIMED_OUT" : err[result] ?? result)
    return result
}

/**
 * Tops up tools that have run low in `castle`, or else in `kingdom`'s main castle, one batch each: a row is `{ tool, keep, have, batch? }`,
 * and a tool with `have` below `keep` gets its row's `batch` or else `batch` more, or as many as `maxPerClick` allows.
 * Nothing is bought that would take the coins under `coinFloor` or the run's spending over `spendCap`. Resolves to
 * `{ bought, spent }` in tools and coins.
 */
async function topUp(rows, { kingdom, castle = mainCastle(kingdom), batch = 0, coinFloor, spendCap, dryRun, active = () => true }) {
    const offers = liveOffers()
    let coins = resources.coins, spent = 0, bought = 0
    if (!Number.isFinite(coins) || !castle)
        return { bought, spent }
    for (const row of rows) {
        const offer = offers.get(row.tool)
        if (!offer || row.have >= row.keep)
            continue
        const count = Math.min(Math.ceil((row.batch ?? batch) / offer.perPackage), offer.maxPerClick,
            Math.floor((coins - coinFloor) / offer.price), Math.floor((spendCap - spent) / offer.price))
        if (!(count > 0) || !active())
            continue
        if (await buy(offer, count, castle, dryRun) !== 0)
            continue
        spent += count * offer.price
        coins -= count * offer.price
        bought += count * offer.perPackage
        await pause(1500, 4000)
    }
    return { bought, spent }
}

/** A tool that has run low is bought in batches of this many. */
const BATCH = 1000

/**
 * Keeps tools in stock in one kingdom for a plugin, checking about every 30 minutes from a few minutes after login.
 * `stocks` is `[[option key, wodID]]` and `currentOptions()` returns the plugin's options: a tool whose option is above
 * 0 is bought, one batch at a time, while the kingdom holds fewer than that. `armourerSpendCap` and `armourerCoinFloor`
 * bound each check, and `dryRun` logs the orders instead. Each check reads the options afresh, since they change while
 * the bot runs, so the check starts even with every stock at 0.
 */
function keepStocked(name, stocks, kingdom, currentOptions, logKeys) {
    const stock = require("./plugins/stock.js")
    events.once("load", keepOwner(() => chore(name, async active => {
        const options = currentOptions()
        const wanted = stocks.map(([key, tool]) => ({ tool, keep: Number(options[key]) || 0 })).filter(row => row.keep > 0)
        if (wanted.length > 0) {
            await stock.refreshHome()
            const rows = wanted.map(row => ({ ...row, have: stock.toolStock(row.tool, { kingdom }).total }))
            const dryRun = Boolean(options.dryRun)
            const { bought, spent } = await topUp(rows, {
                kingdom, batch: BATCH, dryRun, active,
                coinFloor: Number(options.armourerCoinFloor) || 0, spendCap: Number(options.armourerSpendCap) || 0,
            })
            if (bought > 0) {
                reportAction(__filename, "bought", { shop: "armourer", plugin: null, item: null, amount: bought, cost: spent, dryRun })
                console.info(logKeys[0], bought, " ", logKeys[1], spent)
            }
        }
        return boxMullerRandom(25 * 60_000, 35 * 60_000)
    }, boxMullerRandom(3 * 60_000, 8 * 60_000))))
}

module.exports = { ARMOURER_EVENT, units, mainCastle, liveOffers, buy, topUp, keepStocked }
