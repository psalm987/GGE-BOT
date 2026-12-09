const { SHOPS, fixedCatalog } = require("./shopTable.js")
const { nameKeyFinder } = require("./gameItems.js")

const tabs = Object.values(SHOPS).flatMap(shop => shop.tabs)

/** The game names coins and rubies by its old words for them. Every other currency has a `currency_name_` text. */
const CURRENCY_KEYS = { coins: "cash", rubies: "gold" }

/** Finds the `currency_name_` key of a currency, whose case the game doesn't keep: `GoldToken` is `currency_name_goldToken`. */
function currencyKeyFinder(english) {
    const byLowerCase = new Map(Object.keys(english).filter(key => key.startsWith("currency_name_")).map(key => [key.toLowerCase(), key]))
    return currency => CURRENCY_KEYS[currency] ?? byLowerCase.get(`currency_name_${currency}`.toLowerCase())
}

/**
 * The ids of every package some tab can list. A `sei` tab's list is only known while its event runs, so it counts
 * every package priced in the tab's currency.
 */
function listablePackages(packages, eventRows) {
    const ids = new Set()
    for (const tab of tabs) {
        const priced = pack => Number(pack[tab.priceField]) > 0
        const fixed = fixedCatalog(tab, eventRows)
        for (const pack of packages)
            if (priced(pack) && (tab.catalog == "sei" || fixed?.includes(Number(pack.packageID))))
                ids.add(Number(pack.packageID))
    }
    return ids
}

function packageNameKey(pack, unitsById, nameKeyOf, currencyKeyOf) {
    const unit = unitsById.get(Number(pack.unitID))
    if (unit?.type)
        return nameKeyOf(unit.type)
    const gives = Object.keys(pack).filter(key => key.startsWith("add"))
    if (gives.length == 1)
        return currencyKeyOf(gives[0].slice("add".length))
}

/**
 * `[{ kind, key, nameKey }]` for the Store's currencies and listable packages that `english`, the game's English
 * texts, has a name for. A currency's `key` is its `resources` key and a package's is its id. `items` holds the
 * game's `packages`, `events` and `units`.
 */
function storeNameKeys({ packages, events, units }, english) {
    const nameKeyOf = nameKeyFinder(english)
    const currencyKeyOf = currencyKeyFinder(english)
    const unitsById = new Map(units.map(unit => [Number(unit.wodID), unit]))
    const listable = listablePackages(packages, new Map(events.map(row => [Number(row.eventID), row])))
    const currencies = [...new Set(tabs.map(tab => tab.currency).filter(Boolean))]
    return [
        ...currencies.map(currency => ({ kind: "currency", key: currency, nameKey: currencyKeyOf(currency) })),
        ...packages.filter(pack => listable.has(Number(pack.packageID)))
            .map(pack => ({ kind: "package", key: String(pack.packageID), nameKey: packageNameKey(pack, unitsById, nameKeyOf, currencyKeyOf) })),
    ].filter(row => row.nameKey !== undefined && row.nameKey in english)
}

module.exports = { listablePackages, storeNameKeys }
