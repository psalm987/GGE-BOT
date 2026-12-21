/**
 * What a shop window shows, read the way the game's client builds it. Pure: the caller hands in the shop's `sei`
 * entry, its `events` row, the game's `packages` and the player's levels. The client facts and their bundle
 * offsets are in docs/protocol/kings-market.md.
 *
 * A currency is named by its key in the worker's `resources`: `coins`, `rubies`, or the name after `cost` with its
 * first letter in lower case.
 */
const MAX_TABS = 12
const CASTLE_AREA = 1
const LEVEL_CAP = 99

const FIXED_FIELDS = { packagePriceC1: "coins", packagePriceC2: "rubies" }
const FIXED_CURRENCIES = { coins: "packagePriceC1", rubies: "packagePriceC2" }

/** The currency a `packages` field prices a package in, or undefined for a field that is no price the shops take. */
function currencyOfField(field) {
    if (field in FIXED_FIELDS)
        return FIXED_FIELDS[field]
    const name = /^cost(.+)$/.exec(field)?.[1]
    return name && name[0].toLowerCase() + name.slice(1)
}

/** The `packages` field that holds a price in `currency`. */
const priceFieldOf = currency => FIXED_CURRENCIES[currency] ?? `cost${currency[0].toUpperCase()}${currency.slice(1)}`

/** A package's prices as `[{ currency, price }]`, in the order the client lists them: coins and rubies, then the rest. */
function costsOf(pack) {
    const fields = [...Object.keys(FIXED_FIELDS), ...Object.keys(pack).filter(key => key.startsWith("cost"))]
    return fields.flatMap(field => {
        const price = Number(pack[field])
        const currency = currencyOfField(field)
        return currency && price > 0 ? [{ currency, price }] : []
    })
}

const idList = (listed, separator) => (Array.isArray(listed) ? listed : String(listed ?? "").split(separator)).map(Number).filter(id => Number.isInteger(id) && id > 0)

const bound = (value, fallback) => value === undefined || value === "" ? fallback : Number(value)
/** A level the bot hasn't read yet passes every bound. */
const within = (level, min, max) => !Number.isFinite(level) || (level >= min && level <= max)

/**
 * Whether the client shows `pack` in a castle to a player of `level` and `legendLevel`. The client also hides a
 * package by the rubies the player ever spent (`c2LifetimeSpentMin`, `c2LifetimeSpentMax`) and a `fillAllStorages`
 * package to a player with one kingdom. The bot reads neither figure, and each concerns one package of the game.
 */
function isVisible(pack, level, legendLevel) {
    const excluded = String(pack.excludedAreaTypes ?? "").split(",").map(Number)
    return !excluded.includes(CASTLE_AREA) && Number(pack.hideInShop) != 1
        && within(level, bound(pack.minLevel, 0), bound(pack.maxLevel, LEVEL_CAP))
        && within(legendLevel, bound(pack.minLegendLevel, 0), bound(pack.maxLegendLevel, Infinity))
}

/** What one pack holds: its units, or what its one `add…` field gives, or 1. */
function packSize(pack) {
    const adds = Object.keys(pack).filter(key => key.startsWith("add"))
    return Number(pack.unitAmount) || (adds.length == 1 && Number(pack[adds[0]])) || 1
}

/** The game client's PackageConst.MAX_BUY_PER_CLICK: a purchase of more packs than this comes back INVALID_AMOUNT. */
const MAX_BUY_PER_CLICK = 1000

/** The most packs of `pack` one purchase may hold: its own `maxBuyPerClick`, or else the game's default. */
const perClickOf = pack => Number(pack.maxBuyPerClick) > 0 ? Number(pack.maxBuyPerClick) : MAX_BUY_PER_CLICK

const itemOf = (pack, price) => ({
    pid: Number(pack.packageID), amount: packSize(pack), price, maxPerClick: perClickOf(pack),
    ...(Number(pack.stock) > 0 && { stock: Number(pack.stock) }),
    ...(Number(pack.unitID) > 0 && { unit: Number(pack.unitID) }),
})

/**
 * The tabs of `shop`, a row of the shop table, as `[{ currency, items }]` in the order the window shows them, or none
 * while its event is not open (`entry` undefined). The packages are the event row's `packageIDs` and then the
 * entry's `PIDS`, each once, that the player may see, in `sortOrder`. Each package's first price makes a tab, in
 * order of first sight, with `shop.firstTabs` moved to the front. A tab lists every package it can be paid on.
 */
function shopView(shop, { entry, eventRow, packages, level, legendLevel }) {
    if (!entry)
        return []
    const ids = [...new Set([...idList(eventRow?.packageIDs, "+"), ...idList(entry.PIDS, ",")])]
    const shown = ids.map(id => packages.get(id)).filter(pack => pack && isVisible(pack, level, legendLevel))
        .map(pack => ({ pack, costs: costsOf(pack) }))
        .sort((a, b) => Number(a.pack.sortOrder ?? 0) - Number(b.pack.sortOrder ?? 0))
    const first = shop.firstTabs ?? []
    const rank = currency => first.includes(currency) ? first.indexOf(currency) : first.length
    const currencies = [...new Set(shown.flatMap(({ costs }) => costs.slice(0, 1).map(cost => cost.currency)))]
        .sort((a, b) => rank(a) - rank(b)).slice(0, MAX_TABS)
    return currencies.map(currency => ({
        currency,
        items: shown.flatMap(({ pack, costs }) => costs.filter(cost => cost.currency == currency).map(cost => itemOf(pack, cost.price))),
    }))
}

module.exports = { shopView, currencyOfField, priceFieldOf, costsOf, idList, perClickOf }
