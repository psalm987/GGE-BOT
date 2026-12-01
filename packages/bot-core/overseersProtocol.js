/**
 * What the Overseers module reads from the King's Market and what it sends to hire a service. Every shape here is one the
 * live trace has confirmed, and the trace has confirmed none yet (docs/protocol/kings-market.md, "What the module sends").
 * The client read gives the request classes, but not which `T` names which overseer, what the marauder, drill instructor
 * and tax collector requests hold, what a running service looks like in `boi`, where a price is read from, or whether a
 * renew is the same request. So each function answers "unknown", and the module then skips a service for want of its
 * state or offer, or writes the purchase down as unconfirmed. A shape goes in here only from a trace, with its capture line.
 *
 * `readState(ask)` resolves to a Map of service id to `{ active, secondsLeft }`, or undefined when the game's answer
 * can't be read. `readOffers(ask)` resolves to a Map of service id to `{ price, seconds, discount }` as the market shows it
 * now. `hire(service, offer)` returns the request `{ cmd, params }` that buys or renews `service` at that offer, or
 * undefined while its shape is not confirmed.
 */
module.exports = {
    async readState() {
        return undefined
    },
    async readOffers() {
        return new Map()
    },
    hire() {
        return undefined
    },
}
