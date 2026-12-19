const { costsOf } = require("./shopView.js")
const { nameKeyFinder } = require("./gameItems.js")
const { gameTables, packageNameFinder, textKeyFinder, currencyRowFinder } = require("./packageRewards.js")

/** The game names coins and rubies by its old words for them. Every other currency has a `currency_name_` text. */
const CURRENCY_KEYS = { coins: "cash", rubies: "gold" }

/**
 * Finds the text key of a Store currency: `currency_name_` and the `assetName` of its `currencies` row, or its name,
 * as the client's `getNameTextId` does. A currency the table lacks falls back to its key.
 */
function currencyKeyFinder(tables, english) {
    const keyOf = textKeyFinder(english)
    const rowOf = currencyRowFinder(tables)
    return currency => {
        if (CURRENCY_KEYS[currency])
            return CURRENCY_KEYS[currency]
        const row = rowOf(currency)
        return keyOf(`currency_name_${row?.assetName || row?.Name || currency}`)
    }
}

/** The item tables `storeNameKeys` reads. */
const STORE_NAME_TABLES = ["packages", "units", "currencies", "buildings", "constructionItems", "equipments", "lootBoxes", "rewardBags", "relicBluePrints", "relicTypes"]

/**
 * `[{ kind, key, nameKey, params }]` for every currency a package is priced in and every priced package that
 * `english`, the game's English texts, has a name for. A shop's list comes from its live event, so any of them can be
 * on a tab. A currency's `key` is its `resources` key and a package's is its id. `params` are the text keys whose texts
 * fill `{0}`, `{1}`… of the name. `items` holds the tables of STORE_NAME_TABLES by name.
 */
function storeNameKeys(items, english) {
    const tables = gameTables(items)
    const currencyKeyOf = currencyKeyFinder(tables, english)
    const packageNameOf = packageNameFinder(tables, english, nameKeyFinder(english))
    const priced = (items.packages ?? []).map(pack => ({ pack, costs: costsOf(pack) })).filter(({ costs }) => costs.length > 0)
    const currencies = [...new Set(priced.flatMap(({ costs }) => costs.map(cost => cost.currency)))]
    return [
        ...currencies.map(currency => ({ kind: "currency", key: currency, nameKey: currencyKeyOf(currency), params: [] })),
        ...priced.map(({ pack }) => ({ kind: "package", key: String(pack.packageID), ...packageNameOf(pack) })),
    ].filter(row => row.nameKey !== undefined && row.nameKey in english)
}

module.exports = { storeNameKeys, STORE_NAME_TABLES }
