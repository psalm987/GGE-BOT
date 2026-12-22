/** Market carts, for every plugin that sends some: what each castle's market holds and what a cart carries (docs/protocol/carts.md). */
const { ask } = require("./chores.js")

/** One cart carries 100 plus the capacity boost, effect 90, in %. Bonuses cmi doesn't list can add more, so each send teaches the real load. */
const BASE_CART_CAPACITY = 100
const CART_CAPACITY_EFFECT = 90

/** Cart capacity by castle id, learned from sends. */
const learned = new Map()

/** What one of the castle's carts carries, by its cmi line `info` and by the loads already sent. */
function cartCapacity(castle, info) {
    const boost = Number(info?.AE?.find(effect => Number(effect?.[0]) == CART_CAPACITY_EFFECT)?.[1]?.[0]) || 0
    return Math.max(learned.get(castle.id) ?? 0, Math.floor(BASE_CART_CAPACITY * (1 + boost / 100)))
}

/** Counts a load of `amount` that took `carts` carts. */
const learnCapacity = (castle, amount, carts) => learned.set(castle.id, Math.max(learned.get(castle.id) ?? 0, Math.ceil(amount / carts)))

/** Every castle's carts and goods (cmi), by castle id, or undefined when the game didn't answer. */
async function marketInfo() {
    const { reply, result } = await ask("cmi", { S: 1, KID: -1 })
    if (result !== 0 || !Array.isArray(reply?.C))
        return undefined
    return new Map(reply.C.map(c => [Number(c.CID), c]))
}

module.exports = { cartCapacity, learnCapacity, marketInfo }
