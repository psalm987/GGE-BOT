/**
 * The shops of the Store, one row per shop event, and the King's Market services. The facts and their capture dates
 * are in docs/protocol/kings-market.md.
 *
 * A shop's tabs are not listed here: `shopView.js` reads them from the game, one per currency, named by its key in the
 * worker's `resources`.
 * - `event` is the shop's `sei` event. `BT` and `TID` go into `sbp`.
 * - `firstTabs` are the currencies the window puts first, in that order.
 * - `trust` maps a currency to how far a purchase on its tab is trusted, a step of TRUST. A currency it leaves out
 *   is `readOnly`, and its tab is never bought from. A `store` tab is one a live purchase showed, and the Store buys
 *   from it. An `automation` tab is one a plugin may also buy from on its own.
 * - `automation` names the event-shop plugin that buys from the shop, and the currency of the tab it buys on.
 */
const TRUST = ["readOnly", "store", "automation"]
/** Whether `row`, a tab of `tabOf` or a service, may be bought from by `buyer`: "store" or "automation". */
const trusts = (row, buyer) => TRUST.indexOf(row.trust) >= TRUST.indexOf(buyer)

const SHOPS = {
    armourer: { label: "Armourer", event: 27, BT: 0, TID: 27, firstTabs: ["coins"], trust: { coins: "automation" } },
    blacksmith: {
        label: "Master Blacksmith", event: 116, BT: 0, TID: 116, firstTabs: ["sceatToken", "goldToken", "silverToken"], trust: { goldToken: "store" },
        automation: { plugin: "eventShopBlacksmith", tab: "sceatToken" },
    },
    nomadKhan: { label: "Nomad and Khan shop", event: 94, BT: 0, TID: 94, trust: { khanTablet: "automation", khanMedal: "store" }, automation: { plugin: "eventShopNomadKhan", tab: "khanTablet" } },
    samurai: { label: "Samurai shop", event: 80, BT: 0, TID: 80, trust: {}, automation: { plugin: "eventShopSamurai", tab: "samuraiToken" } },
    kingsMarket: { label: "King's Market" },
}

/** The tab of shop `shopId` paid in `currency`, with what a purchase on it sends and its trust, or undefined. */
function tabOf(shopId, currency) {
    const shop = Object.hasOwn(SHOPS, shopId) ? SHOPS[shopId] : undefined
    if (!shop?.event)
        return undefined
    return { shop: shopId, currency, event: shop.event, BT: shop.BT, TID: shop.TID, trust: Object.hasOwn(shop.trust, currency) ? shop.trust[currency] : "readOnly" }
}

/**
 * A service is hired or extended with `cmd` and `params`. `running` is its `ID` in the `BO` list of `boi`. `trust` is
 * as on a tab. Live hires showed the food overseer, the marauder, the tax collector and the drill instructor. The
 * other overseers send the food overseer's request with their own `T`, as the client does.
 */
const overseer = id => ({ cmd: "ovs", params: { T: id, PO: -1 }, running: id, trust: "store" })
const specialist = (cmd, id) => ({ cmd, params: { PO: -1 }, running: id, trust: "store" })

const SERVICES = {
    marauder: specialist("bms", 6),
    food: overseer(2),
    stone: overseer(1),
    wood: overseer(0),
    mead: overseer(4),
    beef: overseer(5),
    honey: overseer(3),
    taxCollector: specialist("btx", 8),
    drillInstructor: specialist("bis", 10),
}

module.exports = { TRUST, trusts, SHOPS, SERVICES, tabOf }
