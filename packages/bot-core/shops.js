/**
 * The shops of `shopTable.js`: what each tab sells now, its balance, and the purchase the Store, the Armourer and
 * the event-shop plugins share.
 */
const err = require("./err.json")
const { xtHandler, events } = require("./ggeBot.js")
const { resources, activeEvent, castles, AreaType, setCastle, shopTurn } = require("./protocols.js")
const { ask } = require("./chores.js")
const { pause } = require("./pacing.js")
const loadItem = require("./paths.js").loadItem
const overseersProtocol = require("./overseersProtocol.js")
const { SHOPS, SERVICES, trusts } = require("./shopTable.js")

const HOME_KINGDOM = 0
const DAY_SECONDS = 86_400

const packages = new Map(loadItem("packages").map(pack => [Number(pack.packageID), pack]))
const eventRows = new Map(loadItem("events").map(row => [Number(row.eventID), row]))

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

const idList = (listed, separator) => (Array.isArray(listed) ? listed : String(listed ?? "").split(separator)).map(Number).filter(Number.isInteger)
/** The package ids a shop event lists in its `sei` entry, whether the game sends an array or a comma list. */
const listedPackageIDs = id => idList(openEntry(id)?.PIDS, ",")

/**
 * The `sbp` that buys `amount` packs of `pid` on `tab`, a row of the shop table, for `kingdom`. It throws for a
 * read-only row, so no caller can build a request no live purchase has shown.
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
const isOpen = tab => tab.alwaysOpen || Boolean(tab.event && openEntry(tab.event))

function catalog(tab) {
    if (tab.catalog == "sei")
        return listedPackageIDs(tab.event)
    if (tab.catalog == "eventRow")
        return idList(eventRows.get(tab.event)?.packageIDs, "+")
    if (tab.catalog == "seen")
        return tab.seen
}

/** What one pack holds: its units, or what its one `add…` field gives, or 1. */
function packSize(pack) {
    const adds = Object.keys(pack).filter(key => key.startsWith("add"))
    return Number(pack.unitAmount) || (adds.length == 1 && Number(pack[adds[0]])) || 1
}

function itemOf(tab, pid) {
    const pack = packages.get(pid)
    const price = Number(pack?.[tab.priceField])
    if (!(price > 0))
        return undefined
    return {
        pid, amount: packSize(pack), price, maxPerClick: Number(pack.maxBuyPerClick) > 0 ? Number(pack.maxBuyPerClick) : null,
        ...(Number(pack.stock) > 0 && { stock: Number(pack.stock) }),
    }
}

function readTab(tab) {
    const closesAt = tab.event && openEntry(tab.event) ? lastListed.get(tab.event)?.closesAt : undefined
    const items = (isOpen(tab) && catalog(tab) || []).map(pid => itemOf(tab, pid)).filter(Boolean)
    const reason = !trusts(tab, "store") ? "unconfirmed" : !isOpen(tab) ? "closed" : undefined
    const balance = balanceOf(tab.currency)
    return {
        id: tab.id, currency: tab.currency ?? null, items, canBuy: !reason,
        listing: !tab.catalog ? "unknown" : tab.catalog == "seen" ? "partial" : "complete",
        ...(balance !== undefined && { balance }),
        ...(tab.cap !== undefined && { cap: tab.cap }),
        ...(Number.isFinite(closesAt) && { endsAt: closesAt }),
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
 * The shop `id` as it is now, a `StoreShop` of @gge/contracts, or undefined for an id the table doesn't have. The
 * tabs send nothing: prices come from the game's `packages`, the lists from `sei` and balances from `sce` and `gcu`.
 */
async function readShop(id) {
    const shop = SHOPS[id]
    if (!shop)
        return undefined
    const offers = id == "kingsMarket" ? await readOffers() : undefined
    return {
        id, tabs: shop.tabs.map(readTab),
        services: id == "kingsMarket" ? Object.keys(SERVICES).map(service => readService(service, offers?.get(service))) : [],
    }
}

function refusal(tab, pid, quantity, expectedPrice) {
    if (!trusts(tab, "store"))
        return "unconfirmed"
    if (!isOpen(tab))
        return "closed"
    const item = catalog(tab)?.includes(pid) ? itemOf(tab, pid) : undefined
    if (!item)
        return "notSold"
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
 * Buys `quantity` packs of package `pid` on tab `tabId` of shop `shopId` for the Store, at `expectedPrice` a pack.
 * Resolves to a `StoreBuyResult` of @gge/contracts. The price, the stock and the balance are read again before
 * anything is sent, and once more after the shop opened, so a refusal found first sends nothing.
 */
async function buy(shopId, tabId, pid, quantity, expectedPrice) {
    const tab = SHOPS[shopId]?.tabs.find(row => row.id == tabId)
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
