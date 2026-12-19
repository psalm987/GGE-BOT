/**
 * The shops of `shopTable.js`: what each tab sells now, its balance, and the purchase the Store, the Armourer and
 * the event-shop plugins share.
 */
const err = require("./err.json")
const { xtHandler, events, playerInfo } = require("./ggeBot.js")
const { resources, activeEvent, castles, AreaType, setCastle, shopTurn } = require("./protocols.js")
const { ask } = require("./chores.js")
const { pause } = require("./pacing.js")
const loadItem = require("./paths.js").loadItem
const overseersProtocol = require("./overseersProtocol.js")
const { SHOPS, SERVICES, trusts, tabOf } = require("./shopTable.js")
const { shopView, idList, costsOf } = require("./shopView.js")

const HOME_KINGDOM = 0
const DAY_SECONDS = 86_400

const packages = new Map(loadItem("packages").map(pack => [Number(pack.packageID), pack]))
const eventRows = new Map(loadItem("events").map(row => [Number(row.eventID), row]))
const currencyNames = new Map(loadItem("currencies").map(row => [String(row.currencyID), String(row.Name)]))
/** The most of each currency the game's window shows a player may hold: its soft cap, unless the game hides it. */
const caps = new Map(loadItem("currencyCaps").flatMap(row => {
    const name = currencyNames.get(String(row.currencyID))
    return name && Number(row.hideClientCapDisplay) != 1 && Number(row.softCap) > 0 ? [[name[0].toLowerCase() + name.slice(1), Number(row.softCap)]] : []
}))

const MAIN_TYPES = [AreaType.mainCastle, AreaType.externalKingdom, AreaType.beriCastle]
/** The kingdom's main castle: the home castle, or the castle of an outer kingdom. */
const mainCastle = kingdom => castles.find(castle => castle.kingdomID == kingdom && castle.areaInfo && MAIN_TYPES.includes(castle.areaInfo.type))

/**
 * Each shop event's entry when a list last brought it in, and when it closes (ms). The game sends the event list of
 * the place the player is in, and a place without the shop, such as the Berimond camp, leaves it out. So a list
 * without it does not close it: only its end time (`RS`, seconds left) does. Lazy Lord saw this for the Armourer
 * (medium). For the other shop events it is assumed.
 */
const lastListed = new Map()
events.on("eventStart", e => lastListed.set(Number(e?.EID), { entry: e, closesAt: Date.now() + Number(e?.RS) * 1000 }))
/** The event's `sei` entry while it is open, or undefined. */
const openEntry = id => activeEvent(id) ?? (Date.now() < lastListed.get(id)?.closesAt ? lastListed.get(id).entry : undefined)

/** The package ids a shop event lists in its `sei` entry, whether the game sends an array or a comma list. */
const listedPackageIDs = id => idList(openEntry(id)?.PIDS, ",")

/**
 * The `sbp` that buys `amount` packs of `pid` on `tab`, a tab of `tabOf`, for `kingdom`. It throws for a read-only
 * tab, so no caller can build a request no live purchase has shown.
 */
function orderOf(tab, pid, amount, kingdom) {
    if (tab.trust == "readOnly")
        throw new Error("eventShopsUnconfirmed")
    return { PID: pid, BT: tab.BT, TID: tab.TID, AMT: amount, KID: kingdom, AID: -1, PC2: -1, BA: 0, PWR: 0, _PO: -1 }
}

/**
 * Runs `task` in `castle` with the shop line held. `sbp` names no castle, so the bot first joins one, and its reply
 * names no purchase, so shop buys wait their turn in `shopTurn`.
 */
const visit = (castle, task) => setCastle(castle, () => shopTurn(task))
/** Opens the shop of the castle the bot is in, as the game's client does before it buys. */
const open = (castle, kingdom) => ask("gbc", { CID: castle.id, KID: kingdom })
/**
 * Sends `order` and resolves to the game's `{ reply, result }`, or `{}` when no reply came. A success whose `grc` is
 * another kingdom's castle, such as the late reply to a Storm shop buy that timed out, is not ours.
 */
const send = order => ask("sbp", order, undefined, (reply, result) => result != 0 || reply.grc?.KID === undefined || reply.grc.KID == order.KID)

const balanceOf = currency => Number.isFinite(resources[currency]) ? resources[currency] : undefined

/** The tabs of `shop`, a row of the shop table, as the game's window shows them to the player now. */
const viewOf = shop => shopView(shop, {
    entry: openEntry(shop.event), eventRow: eventRows.get(shop.event), packages, level: playerInfo.playerLevel, legendLevel: playerInfo.legendLevel,
})

function readTab(shopId, { currency, items }) {
    const reason = trusts(tabOf(shopId, currency), "store") ? undefined : "unconfirmed"
    const balance = balanceOf(currency)
    return {
        id: currency, items, canBuy: !reason,
        ...(balance !== undefined && { balance }),
        ...(caps.has(currency) && { cap: caps.get(currency) }),
        ...(reason && { reason }),
    }
}

let running = { list: [], at: 0 }
const noteRunning = boi => {
    if (Array.isArray(boi?.BO))
        running = { list: boi.BO, at: Date.now() }
}
xtHandler.on("boi", noteRunning)

/** overseersProtocol.js has no price read yet, so this is an empty Map until a capture shows where a price comes from. */
const readOffers = () => overseersProtocol.readOffers(ask)

function readService(id, offer) {
    const row = SERVICES[id]
    const entry = row.running === undefined ? undefined : running.list.find(e => e.ID == row.running)
    const left = Math.round(Number(entry?.RT) - (Date.now() - running.at) / 1000)
    const reason = !trusts(row, "store") ? "unconfirmed" : !offer ? "priceUnknown" : undefined
    return {
        service: id, canBuy: !reason,
        ...(offer && { price: offer.price }),
        ...(offer?.seconds > 0 && { durationDays: offer.seconds / DAY_SECONDS }),
        ...(left > 0 && { runningSeconds: left }),
        ...(reason && { reason }),
    }
}

/**
 * The shop `id` as it is now, a `StoreShop` of @gge/contracts, or undefined for an id the table doesn't have. A read
 * sends nothing: prices come from the game's `packages`, the lists from `sei` and the `events` row, and balances
 * from `sce` and `gcu`.
 */
async function readShop(id) {
    const shop = Object.hasOwn(SHOPS, id) ? SHOPS[id] : undefined
    if (!shop)
        return undefined
    if (id == "kingsMarket") {
        const offers = await readOffers()
        return { id, tabs: [], services: Object.keys(SERVICES).map(service => readService(service, offers?.get(service))) }
    }
    if (!openEntry(shop.event))
        return { id, tabs: [], services: [], reason: "closed" }
    const closesAt = lastListed.get(shop.event)?.closesAt
    return { id, tabs: viewOf(shop).map(tab => readTab(id, tab)), services: [], ...(Number.isFinite(closesAt) && { endsAt: closesAt }) }
}

function refusal(tab, pid, quantity, expectedPrice) {
    if (!trusts(tab, "store"))
        return "unconfirmed"
    const shop = SHOPS[tab.shop]
    if (!openEntry(shop.event))
        return "closed"
    const item = viewOf(shop).find(row => row.currency == tab.currency)?.items.find(row => row.pid == pid)
    if (!item)
        return "notSold"
    // sbp names no currency, so a package with prices in two currencies is bought only on the tab of its first one,
    // where the game's window shows it. Which price the game takes on another tab no capture has shown.
    if (costsOf(packages.get(pid))[0]?.currency != tab.currency)
        return "unconfirmed"
    if (!Number.isInteger(quantity) || quantity < 1)
        return "badQuantity"
    if (item.price !== expectedPrice)
        return "priceMoved"
    if (item.maxPerClick && quantity > item.maxPerClick)
        return "overPerClick"
    if (quantity > item.stock)
        return "stockShort"
    const balance = balanceOf(tab.currency)
    if (balance === undefined)
        return "balanceUnknown"
    if (balance < item.price * quantity)
        return "balanceShort"
}

const refused = (reason, code) => ({ ok: false, reason, ...(code !== undefined && { code: String(code) }) })
const answerRefusal = ({ result }) => result === undefined ? refused("noReply") : result !== 0 ? refused("refused", err[result] ?? result) : undefined
const bought = currency => ({ ok: true, ...(balanceOf(currency) !== undefined && { balanceAfter: balanceOf(currency) }) })

/**
 * Buys `quantity` packs of package `pid` on the tab of shop `shopId` paid in `currency`, for the Store, at
 * `expectedPrice` a pack. Resolves to a `StoreBuyResult` of @gge/contracts. The price, the stock and the balance are
 * read again before anything is sent, and once more after the shop opened, so a refusal found first sends nothing.
 */
async function buy(shopId, currency, pid, quantity, expectedPrice) {
    const tab = tabOf(shopId, currency)
    if (!tab)
        return refused("unknown")
    const blocked = () => refusal(tab, pid, quantity, expectedPrice)
    const early = blocked()
    if (early)
        return refused(early)
    const castle = mainCastle(HOME_KINGDOM)
    if (!castle)
        return refused("noCastle")
    const order = orderOf(tab, pid, quantity, HOME_KINGDOM)
    let answer
    try {
        answer = await visit(castle, async () => {
            await open(castle, HOME_KINGDOM)
            await pause(1500, 4000)
            const late = blocked()
            return late ? { blocked: late } : send(order)
        })
    } catch (error) {
        return refused("failed", error?.message ?? error)
    }
    if (answer.blocked)
        return refused(answer.blocked)
    console.debug("storeBuyReply", JSON.stringify(order), answer.result)
    if (answer.result === 0 && answer.reply.gcu)
        xtHandler.emit("gcu", answer.reply.gcu)
    return answerRefusal(answer) ?? bought(tab.currency)
}

/**
 * Hires or extends King's Market service `id` for the Store, at `expectedPrice` rubies. Resolves to a
 * `StoreBuyResult`. The offer is read again first, and a service with no offer is refused: that is every service
 * today.
 */
async function hire(id, expectedPrice) {
    const row = SERVICES[id]
    if (!row)
        return refused("unknown")
    if (!trusts(row, "store"))
        return refused("unconfirmed")
    const offer = (await readOffers())?.get(id)
    if (!offer)
        return refused("priceUnknown")
    if (offer.price !== expectedPrice)
        return refused("priceMoved")
    const rubies = balanceOf("rubies")
    if (rubies === undefined)
        return refused("balanceUnknown")
    if (rubies < offer.price)
        return refused("balanceShort")
    await pause(1500, 4000)
    let answer
    try {
        answer = await ask(row.cmd, row.params)
    } catch (error) {
        return refused("failed", error?.message ?? error)
    }
    console.debug("storeHireReply", id, answer.result)
    const refusedByGame = answerRefusal(answer)
    if (refusedByGame)
        return refusedByGame
    noteRunning(answer.reply.boi)
    // The new ruby count comes in `sce` after the reply.
    await pause(1500, 4000)
    return bought("rubies")
}

module.exports = { mainCastle, openEntry, listedPackageIDs, orderOf, visit, open, send, readShop, buy, hire }
