/**
 * Which damaged buildings of a castle can be repaired, and what each repair costs, as the game's client works it out
 * (ABasicBuildingVO, ConstructionConst). Pure. The facts are in docs/protocol/castle-layout.md.
 */
const { loadItem } = require("./paths.js")

const MAX_HIT_POINTS = 100
/** A repair of a building at 0 hit points costs and takes half of what building it does. */
const REPAIR_SHARE = 0.5
/** The client offers a repair only on a building that stands idle, `buildCompleted` in its IsoBuildingStateEnum. */
const BUILT = 4
const ORDERS = ["Quickest first", "Defence first"]

const byWod = new Map(loadItem("buildings").map(row => [Number(row.wodID), row]))

/**
 * @param {import("./castleLayout.js").CastleLayout} layout
 * @param {string} order One of ORDERS
 * @returns {{ building: import("./castleLayout.js").Building, name: string, seconds: number, cost: { wood: number, stone: number, food: number } }[]}
 */
function repairsIn(layout, order = ORDERS[0]) {
    const defences = [...layout.defences, ...layout.gates, ...layout.towers]
    const repair = defence => building => {
        const row = byWod.get(building.wodID)
        const damage = (MAX_HIT_POINTS - building.hitPoints) / MAX_HIT_POINTS
        if (!row || !(damage > 0) || building.state != BUILT)
            return []
        const part = full => Math.ceil((Number(full) || 0) * damage * REPAIR_SHARE)
        return [{
            building, defence, name: String(row.name), seconds: Math.floor((Number(row.buildDuration) || 0) * REPAIR_SHARE * damage),
            cost: { wood: part(row.costWood), stone: part(row.costStone), food: part(row.costFood) },
        }]
    }
    return [...defences.flatMap(repair(true)), ...layout.buildings.flatMap(repair(false))]
        .sort((a, b) => (order == ORDERS[1] ? b.defence - a.defence : 0) || a.seconds - b.seconds)
}

/** Whether `stock` pays for the repair and keeps `floor` of each resource it costs. */
const canPay = ({ cost }, stock, floor) => Object.entries(cost).every(([resource, amount]) => amount == 0 || stock[resource] - amount >= floor)

module.exports = { ORDERS, repairsIn, canPay }
