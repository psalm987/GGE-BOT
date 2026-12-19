const { costsOf } = require("./shopView.js")
const { nameKeyFinder } = require("./gameItems.js")

/** The game names coins and rubies by its old words for them. Every other currency has a `currency_name_` text. */
const CURRENCY_KEYS = { coins: "cash", rubies: "gold" }

/** Finds the `currency_name_` key of a currency, whose case the game doesn't keep: `GoldToken` is `currency_name_goldToken`. */
function currencyKeyFinder(english) {
    const byLowerCase = new Map(Object.keys(english).filter(key => key.startsWith("currency_name_")).map(key => [key.toLowerCase(), key]))
    return currency => CURRENCY_KEYS[currency] ?? byLowerCase.get(`currency_name_${currency}`.toLowerCase())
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
 * `[{ kind, key, nameKey }]` for every currency a package is priced in and every priced package that `english`, the
 * game's English texts, has a name for. A shop's list comes from its live event, so any of them can be on a tab. A
 * currency's `key` is its `resources` key and a package's is its id. `items` holds the game's `packages` and `units`.
 */
function storeNameKeys({ packages, units }, english) {
    const nameKeyOf = nameKeyFinder(english)
    const currencyKeyOf = currencyKeyFinder(english)
    const unitsById = new Map(units.map(unit => [Number(unit.wodID), unit]))
    const priced = packages.map(pack => ({ pack, costs: costsOf(pack) })).filter(({ costs }) => costs.length > 0)
    const currencies = [...new Set(priced.flatMap(({ costs }) => costs.map(cost => cost.currency)))]
    return [
        ...currencies.map(currency => ({ kind: "currency", key: currency, nameKey: currencyKeyOf(currency) })),
        ...priced.map(({ pack }) => ({ kind: "package", key: String(pack.packageID), nameKey: packageNameKey(pack, unitsById, nameKeyOf, currencyKeyOf) })),
    ].filter(row => row.nameKey !== undefined && row.nameKey in english)
}

module.exports = { storeNameKeys }
