/**
 * What the Overseers module and the Store read from the King's Market and what they send to hire a service. The facts,
 * and how each is known, are in docs/protocol/kings-market.md.
 *
 * - `boi` lists the running services in `BO`: `ID` the service, `RT` the seconds left, `PC` the purchases in a row.
 *   A service it leaves out is not running.
 * - The game sends no price. The client works it out from a fixed price, the sale of event 75 (`DIS` percent on the
 *   service `BID`) and 10 points more for renewing a service that still runs.
 * - A private offer, a VIP account or a sale on all rubies can make the client's price lower. The bot reads none of
 *   those, so its price is the most the game takes.
 * - `ovs {T, PO}` hires a production overseer. A live purchase showed it for the food overseer, and the client sends
 *   the same for the other five. The marauder, the tax collector and the drill instructor have requests of their own,
 *   `{PO}` alone, each shown by a live hire.
 *
 * `readState(ask)` resolves to a Map of service id to `{ active, secondsLeft }`, or undefined when the game's answer
 * can't be read. `readOffers()` resolves to a Map of service id to `{ price, seconds, discount }`.
 */
const { xtHandler } = require("./ggeBot.js")

const WEEK = 7 * 86_400
const SALE_EVENT = 75
const RENEWAL_DISCOUNT = 10
/** A sale this close to its end counts as over, so a hire never lands just after it at the full price. */
const SALE_MARGIN_MS = 2 * 60_000
/** Each service's id in the client's BoosterConst, which `BO`, `BID` and `ovs` share, its full price in rubies, and its own hire command if it has one. */
const SERVICES = {
    wood: { id: 0, price: 625 },
    stone: { id: 1, price: 625 },
    food: { id: 2, price: 625 },
    honey: { id: 3, price: 625 },
    mead: { id: 4, price: 625 },
    beef: { id: 5, price: 4900 },
    marauder: { id: 6, price: 990, cmd: "bms" },
    taxCollector: { id: 8, price: 750, cmd: "btx" },
    drillInstructor: { id: 10, price: 990, cmd: "bis" },
}

let seen
xtHandler.on("boi", (boi, result = 0) => {
    if (Number(result) == 0 && Array.isArray(boi?.BO))
        seen = { running: new Map(boi.BO.map(entry => [Number(entry.ID), entry])), at: Date.now() }
})

/** The sale the last event list held, and when it ends. */
let sale
xtHandler.on("sei", (list, result) => {
    if (Number(result) != 0 || !Array.isArray(list?.E))
        return
    const entry = list.E.find(event => Number(event.EID) == SALE_EVENT)
    sale = entry && { entry, endsAt: Date.now() + Number(entry.RS) * 1000 }
})

const secondsLeft = entry => Math.max(0, Math.round(Number(entry?.RT) - (Date.now() - seen.at) / 1000))

function stateOf({ id }) {
    const entry = seen.running.get(id)
    if (!entry)
        return { active: false, secondsLeft: 0 }
    const left = secondsLeft(entry)
    // A running service whose time can't be read stays unknown, so it is never bought.
    return Number.isFinite(left) ? { active: left > 0, secondsLeft: left } : { active: true, secondsLeft: null }
}

function discountOf(service) {
    const { BID, DIS } = sale?.endsAt - Date.now() > SALE_MARGIN_MS ? sale.entry : {}
    const onSale = Array.isArray(BID) && BID.map(Number).includes(service.id)
    const renewed = stateOf(service).active && Number(seen.running.get(service.id)?.PC) >= 1
    return (onSale ? Number(DIS) || 0 : 0) + (renewed ? RENEWAL_DISCOUNT : 0)
}

module.exports = {
    async readState(ask) {
        const { result } = await ask("boi", {})
        if (result !== 0 || !seen)
            return undefined
        return new Map(Object.entries(SERVICES).map(([name, service]) => [name, stateOf(service)]))
    },
    async readOffers() {
        if (!seen)
            return new Map()
        return new Map(Object.entries(SERVICES).map(([name, service]) => {
            const discount = discountOf(service)
            return [name, { price: Math.ceil(service.price * (1 - 0.01 * discount)), seconds: WEEK, discount: discount || null }]
        }))
    },
    hire({ id }) {
        const service = SERVICES[id]
        if (!service)
            return undefined
        return service.cmd ? { cmd: service.cmd, params: { PO: -1 } } : { cmd: "ovs", params: { T: service.id, PO: -1 } }
    },
}
