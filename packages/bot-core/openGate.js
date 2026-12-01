/** Opening a castle's gates with `mos`: the lengths the game offers and what an opening costs. See docs/protocol/stationing.md. */

/** `mos` CD and the base of its cost formula, by length. */
const GATE_LENGTHS = { sixHours: { CD: 0, base: 450, hours: 6 }, twelveHours: { CD: 1, base: 700, hours: 12 } }

/** The ruby cost of opening the gates before discounts, from the castle's open-gate count (`getOpenGateCosts`). */
function openGateCost(gate, openGateCount) {
    const n = Math.min(9, openGateCount + 1)
    return 10 * Math.round(gate.base * n ** (1.1 + n / 10) / 10)
}

/**
 * The castles whose gates Auto Station paid to open for an attack still on its way, by `kingdom:id`. They were paid
 * for because no soldier could be in the castle when it lands, so Recruit and Heal put none there meanwhile.
 */
const paidFor = new Set()
const keyOf = castle => `${castle.kingdomID}:${castle.id}`
const gatesPaidFor = castle => paidFor.has(keyOf(castle))
const setGatesPaidFor = (castle, paid) => paid ? paidFor.add(keyOf(castle)) : paidFor.delete(keyOf(castle))

module.exports = { GATE_LENGTHS, openGateCost, gatesPaidFor, setGatesPaidFor }
