/**
 * The shops of the Store, one row per tab, and the King's Market services. The facts and their capture dates are
 * in docs/protocol/kings-market.md.
 *
 * A tab is one shop event paid in one currency:
 * - `event` is its `sei` event. A tab with `alwaysOpen` never waits for it.
 * - `BT` and `TID` go into `sbp`. On a `readOnly` row they are the likely values, or undefined.
 * - `priceField` is the `packages` field that holds its price and `currency` the `resources` key of its balance.
 * - `catalog` says where its package list comes from: the event's `sei` entry (`PIDS`), the `events` row's
 *   `packageIDs`, or `seen`, the packages a live capture showed on a tab the game gives no list for. Without one the
 *   list can't be read.
 * - `cap` is the most of the currency a player can hold, as the window shows it.
 * - `trust` is how far the row's request is trusted, a step of TRUST. A `readOnly` row is never bought from. A
 *   `store` row is one a live purchase showed, and the Store buys from it. An `automation` row is one a plugin may
 *   also buy from on its own.
 */
const TRUST = ["readOnly", "store", "automation"]
/** Whether `row`, a tab or a service, may be bought from by `buyer`: "store" or "automation". */
const trusts = (row, buyer) => TRUST.indexOf(row.trust) >= TRUST.indexOf(buyer)

const tab = (id, row) => ({
    id, event: undefined, alwaysOpen: false, BT: undefined, TID: undefined, priceField: undefined, currency: undefined, catalog: undefined, seen: undefined,
    cap: undefined, trust: "readOnly", ...row,
})

const SHOPS = {
    armourer: {
        label: "Armourer",
        tabs: [
            tab("coins", { event: 27, BT: 0, TID: 27, priceField: "packagePriceC1", currency: "coins", catalog: "sei", trust: "automation" }),
            tab("rubies", { event: 27, BT: 0, TID: 27, priceField: "packagePriceC2", currency: "rubies", catalog: "sei" }),
        ],
    },
    blacksmith: {
        label: "Master Blacksmith",
        automation: { plugin: "eventShopBlacksmith", tab: "blacksmithTokens" },
        tabs: [
            tab("blacksmithTokens", { event: 92, BT: 0, TID: 92, cap: 99_999 }),
            tab("gold", { alwaysOpen: true, BT: 0, TID: 116, priceField: "costGoldToken", currency: "goldToken", catalog: "seen", seen: [3021], trust: "store" }),
            tab("silver", { alwaysOpen: true, BT: 0, TID: 116, priceField: "costSilverToken", currency: "silverToken" }),
            tab("ducats", { priceField: "costImperialDucat", currency: "imperialDucat", cap: 2000 }),
            tab("rubies", { priceField: "packagePriceC2", currency: "rubies" }),
            tab("fireWyrm", { event: 138, BT: 0, TID: 138, priceField: "costRiftCoin", currency: "riftCoin", catalog: "sei" }),
        ],
    },
    nomadKhan: {
        label: "Nomad and Khan shop",
        automation: { plugin: "eventShopNomadKhan", tab: "main" },
        tabs: [tab("main", { event: 94 })],
    },
    samurai: {
        label: "Samurai shop",
        automation: { plugin: "eventShopSamurai", tab: "main" },
        tabs: [tab("main", { event: 80, priceField: "costSamuraiToken", currency: "samuraiToken", catalog: "eventRow" })],
    },
    kingsMarket: { label: "King's Market", tabs: [] },
}

const idList = (listed, separator) => (Array.isArray(listed) ? listed : String(listed ?? "").split(separator)).map(Number).filter(Number.isInteger)

/**
 * The package ids `tab` lists whatever the game says now: the `events` row's for an `eventRow` tab and the captured
 * ones for a `seen` tab. Undefined for a `sei` tab, whose list only a live event entry gives, and for a tab with no
 * list. `eventRows` maps an event id to its row of the game's `events`.
 */
function fixedCatalog(tab, eventRows) {
    if (tab.catalog == "eventRow")
        return idList(eventRows.get(tab.event)?.packageIDs, "+")
    if (tab.catalog == "seen")
        return tab.seen
}

/**
 * A service is hired or extended with `cmd` and `params`. `running` is its `ID` in the `BO` list of `boi`. Both are
 * undefined until a live hire shows them. `trust` is as on a tab.
 */
const service = (cmd, row) => ({ cmd, params: undefined, running: undefined, trust: "readOnly", ...row })

const SERVICES = {
    marauder: service("bms"),
    food: service("ovs", { params: { T: 2, PO: -1 }, running: 2, trust: "store" }),
    stone: service("ovs"),
    wood: service("ovs"),
    mead: service("ovs"),
    beef: service("ovs"),
    honey: service("ovs"),
    taxCollector: service("btx"),
    drillInstructor: service("bis"),
}

module.exports = { TRUST, trusts, SHOPS, SERVICES, idList, fixedCatalog }
