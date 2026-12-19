/**
 * A shop as the Store shows it, a `StoreShop` of @gge/contracts, from the shop table and `shopView.js`. Pure: the worker
 * reads its own shops with it (`shops.js`), and the runner reads a stopped bot's shops from the lists another bot on
 * the same server saw.
 */
const { SHOPS, trusts, tabOf } = require("./shopTable.js")
const { shopView } = require("./shopView.js")

/** The most of each currency the game's window shows a player may hold: its soft cap, unless the game hides it. */
function capsOf(currencies, currencyCaps) {
    const names = new Map(currencies.map(row => [String(row.currencyID), String(row.Name)]))
    return new Map(currencyCaps.flatMap(row => {
        const name = names.get(String(row.currencyID))
        return name && Number(row.hideClientCapDisplay) != 1 && Number(row.softCap) > 0 ? [[name[0].toLowerCase() + name.slice(1), Number(row.softCap)]] : []
    }))
}

/** A tab of `shopView` as a `StoreTab`, with the account's `balance` and the currency's `cap` when known. */
function storeTab(shopId, { currency, items }, { balance, cap }) {
    const reason = trusts(tabOf(shopId, currency), "store") ? undefined : "unconfirmed"
    return {
        id: currency, items, canBuy: !reason,
        ...(balance !== undefined && { balance }),
        ...(cap !== undefined && { cap }),
        ...(reason && { reason }),
    }
}

const closed = id => ({ id, tabs: [], services: [], reason: "closed" })

/**
 * Shop `id` for an account whose bot is not running, from `listed`, its event's list as a bot on the account's server
 * last saw it: `{ entry, endsAt, seenAt }` (ms), or undefined when none did. `level` and `legendLevel` are the account's
 * when its last report has them, and `balances` its last balances. No tab can be bought from. Undefined for a shop no
 * event lists, the King's Market.
 */
function sharedShop(id, { listed, now, eventRows, packages, caps, level, legendLevel, balances }) {
    const shop = Object.hasOwn(SHOPS, id) ? SHOPS[id] : undefined
    if (!shop?.event)
        return undefined
    if (!listed)
        return closed(id)
    const shared = { seenAt: listed.seenAt }
    if (listed.endsAt <= now)
        return { ...closed(id), shared }
    const tabs = shopView(shop, { entry: listed.entry, eventRow: eventRows.get(shop.event), packages, level, legendLevel })
        .map(tab => ({ ...storeTab(id, tab, { balance: balances[tab.currency], cap: caps.get(tab.currency) }), canBuy: false }))
    return { id, tabs, services: [], endsAt: listed.endsAt, shared }
}

module.exports = { capsOf, storeTab, sharedShop }
