const { ORDERS, repairsIn, canPay } = (() => {
    // The catalog is also read without the game's data on disk, as when the docs are generated.
    try { return require("../repairs.js") } catch { return { ORDERS: ["Quickest first", "Defence first"] } }
})()

if (require("node:worker_threads").isMainThread)
    return module.exports = {
        pluginOptions: [
            { type: "Rows", key: "repairCastles", columns: [{ key: "castle", type: "castle" }], default: [] },
            { type: "Select", key: "repairOrder", selection: ORDERS, default: 0 },
            { type: "Number", key: "resourceFloor", min: 0, max: 2_147_483_647, step: 100, default: 0 },
            { type: "Checkbox", key: "dryRunOrders", default: false },
        ],
    }

const { events, botConfig } = require("../ggeBot.js")
const err = require("../err.json")
const { castles, setCastle, ClientCommands } = require("../protocols.js")
const { requests } = require("../castleBuilder.js")
const { ask, chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")
const { refusalMemory } = require("../refusals.js")
const { statusReporter } = require("../pluginStatus.js")

const options = botConfig.plugins[require("path").basename(__filename).slice(0, -3)] ?? {}
const reportStatus = statusReporter(__filename)
reportStatus("waiting", "statusRepairStarting")

const MINUTE = 60_000
const FREE_SLOT = -1
const LOOK_EVERY = 30 * MINUTE
const held = refusalMemory({ round: LOOK_EVERY })

const castleOf = ref => castles.find(castle => castle.kingdomID == ref.kingdom && castle.id == ref.id)
const targets = () => (Array.isArray(options.repairCastles) ? options.repairCastles : [])
    .map(row => row?.castle).filter(ref => Number.isInteger(ref?.kingdom) && Number.isInteger(ref?.id))

/** One look at a castle from inside it. Resolves to `{ started, left, blocker }`: repairs started, buildings still waiting for one, and what stopped the next. */
async function lookInside(castle, active) {
    if (await ClientCommands.joinCastle(castle.id, castle.kingdomID) != 0 || !castle.layout || !Array.isArray(castle.buildingSlots))
        return { started: 0, left: 0, blocker: "noData" }
    const key = `${castle.kingdomID}:${castle.id}`
    const stock = { wood: castle.wood, stone: castle.stone, food: castle.food }
    const floor = Number(options.resourceFloor) || 0
    const waiting = repairsIn(castle.layout, ORDERS[Number(options.repairOrder)])
    let free = castle.buildingSlots.filter(slot => slot === FREE_SLOT).length
    let started = 0, blocker
    while (waiting.length && active()) {
        if (free <= 0) {
            blocker = "slots"
            break
        }
        const at = waiting.findIndex(repair => canPay(repair, stock, floor))
        if (at == -1) {
            blocker = "resources"
            break
        }
        if (held.holding(key)) {
            blocker = "refused"
            break
        }
        const [repair] = waiting.splice(at, 1)
        if (options.dryRunOrders)
            console.log("dryRunRepair", repair.name, " ", castle.kingdomID, ":", castle.id)
        else {
            await pause(2000, 5000)
            if (!active())
                break
            const { result } = await ask(...requests.repair(repair.building))
            // The Build plugin and the player use the same slots, so what the castle shows is read again before its next step.
            castle.layoutAt = 0
            if (result !== 0) {
                waiting.push(repair)
                held.refused(key, "refused")
                blocker = "refused"
                console.warn("repairRefused", repair.name, " ", result === undefined ? "TIMED_OUT" : err[result] ?? result)
                break
            }
            held.accepted(key)
            console.log("repairStarted", repair.name)
        }
        for (const [resource, amount] of Object.entries(repair.cost))
            stock[resource] -= amount
        free--
        started++
    }
    return { started, left: waiting.length, blocker }
}

const BLOCKED = { slots: "statusRepairSlots", resources: "statusRepairResources", refused: "statusRepairRefused", noData: "statusRepairRefused" }

async function cycle(active) {
    const refs = targets()
    if (refs.length == 0) {
        reportStatus("waiting", "statusRepairNoCastles")
        return 60 * MINUTE
    }
    let started = 0, left = 0, blocker
    for (const castle of refs.map(castleOf).filter(Boolean)) {
        if (!active())
            return
        const look = await setCastle(castle, () => lookInside(castle, active))
        started += look.started
        left += look.left
        blocker ??= look.blocker
    }
    if (started > 0)
        reportStatus("running", "statusRepairStarted", { started, left })
    else if (blocker)
        reportStatus("waiting", BLOCKED[blocker], { left })
    else
        reportStatus("waiting", "statusRepairDone")
    return LOOK_EVERY + boxMullerRandom(MINUTE, 8 * MINUTE)
}

events.once("load", () => chore("repairBuildings", cycle, boxMullerRandom(3 * MINUTE, 9 * MINUTE)))
