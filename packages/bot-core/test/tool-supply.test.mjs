import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus } = require("../actions.json")
const en = require("../locales/en.json")

afterEach(() => vi.useRealTimers())

const MINUTE = 60_000
const RAM = 611, SCEAT = 245
const units = [
    { wodID: RAM, type: "Ram", name: "Workshop", typ: "Attack", costWood: "56", costStone: "24" },
    { wodID: SCEAT, type: "SceatGate", name: "Workshop", typ: "Attack", costComponent1: "12" },
]
const REFINED_WOOD = 1, SCREWS = 67
/** Rows of the game's craftingRecipes.json and rewards.json (items 790.09): 100 refined wood, and 100 screws. */
const craftingRecipes = [
    { craftingRecipeId: "1", recipeGroupID: "1", level: "1", type: "Short", queueTypeId: "1", costWood: "54400", rewardIDs: "40001" },
    { craftingRecipeId: "67", recipeGroupID: "3", level: "1", type: "Short", queueTypeId: "2", costRefinedLumber: "200", costCoal: "19800", costOil: "20400", rewardIDs: "40067" },
]
const rewards = [{ rewardID: "40001", comment1: "Short", addRefinedLumber: "100" }, { rewardID: "40067", comment1: "Short", addComponent1: "100" }]
const queue = queueTypeId => ({ queueTypeId: String(queueTypeId), permanentProductionSlots: "1", productionSlotUnlockCostC1: "5000000", permanentQueueSlots: "1", queueSlotUnlockCostC1: "500000" })
const buildings = [
    { wodID: "254", name: "Refinery", level: "1", kIDs: "0", areaSpecificEffects: "616&1" },
    { wodID: "255", name: "Toolsmith", level: "1", kIDs: "0", areaSpecificEffects: "616&67" },
]
const kingdoms = [{ kID: "0", resourceTravelTaxRate: "25" }, { kID: "1", resourceTravelTaxRate: "20" }, { kID: "2", resourceTravelTaxRate: "20" }]
const currencies = [["CO1", "Component1"], ["RL", "RefinedLumber"], ["RS", "RefinedStone"]].map(([JSONKey, Name]) => ({ JSONKey, Name }))

const MAIN = { kingdom: 0, id: 10, type: 1 }, OUTPOST = { kingdom: 0, id: 11, type: 4 }, SANDS = { kingdom: 1, id: 20, type: 12 }, ICE = { kingdom: 2, id: 30, type: 12 }
const place = (where, stock = {}) => ({ ...where, stock: { W: 0, S: 0, C: 0, O: 0, G: 0, I: 0, ...stock } })
const ram = (stock, where = MAIN) => ({ castle: { kingdom: where.kingdom, id: where.id }, tool: RAM, stock, batch: 80 })
const sceat = stock => ({ castle: { kingdom: 0, id: 10 }, tool: SCEAT, stock, batch: 80 })

/**
 * Recruit and tools with its own supply switched on, against a game whose castles hold `world`. The Refinery and
 * Toolsmith plugin is off unless `crafting` gives its options. A kingdom transfer is on its way for 2 hours and then
 * lands in the kingdom's main castle, less the game's share; carts land after 10 minutes, and ordered tools are made at once. Every castle has 1,000 carts of 100.
 */
function run({ world, options = {}, crafting, balances = {}, level = 70, onKgt = () => 0, load = "plugins/recruitTools.js" }) {
    vi.useFakeTimers()
    const bot = fakeBot()
    bot.playerInfo.playerLevel = level
    bot.botConfig.plugins.recruitTools = { state: true, coinFloor: 0, supplyTools: true, feedKeep: 10_000, ...options }
    bot.botConfig.plugins.refineryToolsmith = crafting ?? { state: false, craftRows: [{ castle: { kingdom: 0, id: 10 }, craftProduct: 1 }] }
    const logs = [], reports = []
    const transfers = new Map()
    const workshops = [[1, 501], [2, 502]].map(([CQID, OID]) => ({ KID: 0, AID: 10, OID, S: 3, CQID, PS: { CRID: [-1, -1], RCT: [0, 0], RUT: [0] }, QS: { CRID: [-1, -1], RCT: [0, 0], RUT: [0] } }))
    const reply = (cmd, body, result = 0, ms = 100) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), ms)
    const find = id => world.find(c => c.id == id)
    const room = { MRW: 200_000, MRS: 200_000, MRC: 200_000, MRO: 200_000, MRG: 200_000, MRI: 200_000 }
    const add = (castle, [code, n]) => castle.stock[code] = Math.min(200_000, castle.stock[code] + n)
    const kingdomsOf = make => [...new Set(world.map(c => c.kingdom))].map(KID => ({ KID, AI: world.filter(c => c.kingdom == KID).map(make) }))
    const kpi = () => ({ RT: [...transfers].map(([KID, t]) => ({ KID, RS: Math.ceil((t.at - Date.now()) / 1000), G: t.G })) })
    let current
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p, Date.now()])
        if (cmd == "dcl")
            reply("dcl", { C: kingdomsOf(c => ({ AID: c.id, ...c.stock, gpa: room, AC: Object.entries(c.tools ?? {}).map(([id, n]) => [Number(id), n]) })) })
        if (cmd == "jca") {
            current = find(p.CID)
            reply("jaa", { KID: current.kingdom, grc: { KID: current.kingdom, AID: current.id, ...current.stock, AC: Object.entries(current.tools ?? {}).map(([id, n]) => [Number(id), n]) }, gca: { BD: [] }, gpa: room })
        }
        if (cmd == "spl")
            reply("spl", { PS: {}, QS: Array.from({ length: 5 }, () => ({ SI: { RUT: -1, VIP: 0 } })), TCT: 0, LID: p.LID })
        if (cmd == "bup") {
            const made = units.find(u => u.wodID == p.WID)
            find(p.AID).tools = { [p.WID]: (find(p.AID).tools?.[p.WID] ?? 0) + p.AMT }
            find(p.AID).stock.W -= p.AMT * Number(made.costWood ?? 0)
            find(p.AID).stock.S -= p.AMT * Number(made.costStone ?? 0)
            reply("bup", { spl: { PS: { WID: p.WID, TUA: p.AMT, RCT: 60 }, QS: Array.from({ length: 5 }, () => ({ SI: { RUT: 0, VIP: 0 } })), TCT: 6000, LID: 1 } })
        }
        if (cmd == "cmi")
            reply("cmi", { C: world.map(c => ({ CID: c.id, KID: c.kingdom, TC: 1000, AC: c.carts ?? 1000, ...c.stock, AE: [] })) })
        if (cmd == "crm") {
            const from = find(p.SID), to = world.find(c => c.x == p.TX && c.y == p.TY)
            from.stock[p.G[0][0]] -= p.G[0][1]
            setTimeout(() => add(to, p.G[0]), 10 * MINUTE)
            reply("crm", { A: { M: { D: 0, SA: [1, from.x, from.y, from.id], TT: 600 }, MM: { C: Math.ceil(p.G[0][1] / 100) } } })
        }
        if (cmd == "kgt") {
            const code = onKgt(p)
            if (code != 0)
                return reply("kgt", "", code)
            p.G.forEach(([k, n]) => find(p.SCID).stock[k] -= n)
            const G = p.G.map(([k, n]) => [k, Math.floor(n * (p.TKID == 0 ? 0.75 : 0.8))])
            transfers.set(p.TKID, { at: Date.now() + 120 * MINUTE, G })
            setTimeout(() => {
                transfers.delete(p.TKID)
                G.forEach(goods => add(world.find(c => c.kingdom == p.TKID && c.type != 4), goods))
                bot.xtHandler.emit("kpi", kpi(), 0)
            }, 120 * MINUTE)
            reply("kgt", { kpi: kpi() })
        }
        if (cmd == "rei")
            reply("rei", { BR: [] })
        if (cmd == "crin")
            reply("crin", { CAI: [{ CE: [], CBI: workshops }] })
        if (cmd == "crst") {
            const b = workshops.find(w => w.OID == p.OID)
            const list = [b.PS, b.QS].find(l => l.CRID[0] <= 0)
            if (!list)
                return reply("crst", {}, 63)
            list.CRID[0] = p.CRID
            reply("crst", structuredClone(b))
        }
    }
    world.forEach((c, i) => Object.assign(c, { x: 100 + i, y: 200 }))
    const parentPort = { postMessage: message => message[0] == PluginStatus && reports.push(message[1]), on() {} }
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args))
    vi.spyOn(console, "warn").mockImplementation((...args) => logs.push(args))
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const { mod } = loadModule(load, { bot, parentPort, items: { units, craftingRecipes, rewards, craftingQueues: [queue(1), queue(2)], buildings, kingdoms, currencies }, extra: { "./castleListRead.js": { watchCastleList() {} } } })
    bot.events.emit("load")
    bot.xtHandler.emit("gcl", { C: kingdomsOf(c => ({ AI: [c.type, c.x, c.y, c.id, 7, 0, 0, 0, 0, 0, "Castle"] })) }, 0)
    bot.xtHandler.emit("dcl", { C: kingdomsOf(c => ({ AID: c.id, ...c.stock, gpa: room, AC: Object.entries(c.tools ?? {}).map(([id, n]) => [Number(id), n]) })) }, 0)
    bot.xtHandler.emit("gcu", { C1: 1_000_000, C2: 0 }, 0)
    bot.xtHandler.emit("sce", Object.entries({ CO1: 0, RL: 0, RS: 0, ...balances }), 0)
    const sentOf = cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p)
    return { mod, world, logs, reports, kgts: () => sentOf("kgt"), carts: () => sentOf("crm"), crafts: () => sentOf("crst").map(p => p.CRID), bups: () => sentOf("bup"), rents: () => sentOf("crun") }
}
const FIRST_ROUND = 15 * MINUTE
const after = ms => vi.advanceTimersByTimeAsync(ms)

describe("wood and stone for a castle's tools", () => {
    test("loot in another kingdom is sent to the castle that makes the tools, with the quarter lost on the way, and the tools are then ordered", async () => {
        const { kgts, bups, world } = run({ world: [place(MAIN), place(SANDS, { W: 150_000, S: 150_000 })], options: { toolStockTargets: [ram(80)] } })
        await after(FIRST_ROUND)
        // 80 rams cost 4,480 wood and 1,920 stone.
        expect(kgts()).toEqual([{ SCID: 20, SKID: 1, TKID: 0, G: [["W", 5974], ["S", 2560]] }])
        expect(bups()).toEqual([])
        await after(150 * MINUTE)
        expect(bups()).toMatchObject([{ WID: RAM, AMT: 80, AID: 10 }])
        expect(world[1].stock.W).toBe(150_000 - 5974)
    })

    test("asks for no more than five full orders at once, and for the resource floor on top", async () => {
        const { kgts } = run({ world: [place(MAIN), place(SANDS, { W: 200_000, S: 200_000 })], options: { toolStockTargets: [ram(100_000)], resourceFloor: 3000 } })
        await after(FIRST_ROUND)
        expect(kgts()[0].G).toEqual([["W", Math.ceil((400 * 56 + 3000) / 0.75)], ["S", Math.ceil((400 * 24 + 3000) / 0.75)]])
    })

    test("a sending castle keeps its reserve", async () => {
        const { kgts } = run({ world: [place(MAIN), place(SANDS, { W: 12_000, S: 12_000 })], options: { toolStockTargets: [ram(400)] } })
        await after(FIRST_ROUND)
        expect(kgts()[0].G).toEqual([["W", 2000], ["S", 2000]])
    })

    test("a castle that needs a resource for its own tools never sends it away", async () => {
        const { kgts } = run({ world: [place(MAIN), place(SANDS, { W: 15_000, S: 200_000 }), place(ICE, { W: 40_000, S: 0 })], options: { feedKeep: 0, toolStockTargets: [ram(400), ram(400, SANDS)] } })
        await after(FIRST_ROUND)
        expect(kgts().filter(k => k.SKID == 1 && k.G.some(([code]) => code == "W"))).toEqual([])
    })

    test("only one transfer into a kingdom is on its way at a time", async () => {
        const { kgts } = run({ world: [place(MAIN), place(SANDS, { W: 12_000, S: 12_000 }), place(ICE, { W: 12_000, S: 12_000 })], options: { toolStockTargets: [ram(400)] } })
        await after(100 * MINUTE)
        expect(kgts()).toHaveLength(1)
        await after(60 * MINUTE)
        expect(kgts()).toHaveLength(2)
    })

    test("an outpost gets them from its kingdom's main castle by cart, and not again while the carts are on their way", async () => {
        const { kgts, carts, bups } = run({ world: [place(MAIN, { W: 100_000, S: 100_000 }), place(OUTPOST)], options: { toolStockTargets: [ram(80, OUTPOST)] } })
        await after(FIRST_ROUND)
        expect(carts()).toMatchObject([{ SID: 10, TX: 101, TY: 200, HBW: -1, G: [["W", 4480]] }, { SID: 10, TX: 101, TY: 200, HBW: -1, G: [["S", 1920]] }])
        expect(kgts()).toEqual([])
        await after(25 * MINUTE)
        expect(carts()).toHaveLength(2)
        expect(bups()).toMatchObject([{ WID: RAM, AMT: 80, AID: 11 }])
    })

    test("an outpost whose main castle has nothing either gets them from another kingdom through it", async () => {
        const { kgts, carts, bups } = run({ world: [place(MAIN), place(OUTPOST), place(SANDS, { W: 150_000, S: 150_000 })], options: { toolStockTargets: [ram(80, OUTPOST)] } })
        await after(FIRST_ROUND)
        // The main castle keeps its reserve of 10,000, so the transfer brings that too.
        expect(kgts()).toEqual([{ SCID: 20, SKID: 1, TKID: 0, G: [["W", Math.ceil(14_480 / 0.75)], ["S", Math.ceil(11_920 / 0.75)]] }])
        await after(180 * MINUTE)
        expect(carts().map(c => c.G[0])).toEqual([["W", 4480], ["S", 1920]])
        expect(bups()).toMatchObject([{ WID: RAM, AMT: 80, AID: 11 }])
    })

    test("goods the carts have brought are not sent again when the other plugin has its turn before this one looks again", async () => {
        const { mod, carts } = run({ world: [place(MAIN, { W: 100_000 }), place(OUTPOST)], load: "castleSupply.js" })
        mod.supply("recruitTools", new Map([[{ kingdomID: 0, id: 11 }, { wood: 4480 }]]), { keep: 10_000 })
        await after(MINUTE)
        expect(carts()).toHaveLength(1)
        mod.supply("refineryToolsmith", new Map())
        await after(12 * MINUTE)
        mod.supply("refineryToolsmith", new Map())
        await after(MINUTE)
        expect(carts()).toHaveLength(1)
    })

    test("sends nothing with the switch off, or when the castle has enough", async () => {
        const off = run({ world: [place(MAIN), place(SANDS, { W: 150_000, S: 150_000 })], options: { toolStockTargets: [ram(400)], supplyTools: false } })
        await after(60 * MINUTE)
        expect(off.kgts()).toEqual([])
        const enough = run({ world: [place(MAIN, { W: 150_000, S: 150_000 }), place(SANDS, { W: 150_000, S: 150_000 })], options: { toolStockTargets: [ram(400)] } })
        await after(FIRST_ROUND)
        expect(enough.kgts()).toEqual([])
    })

    test("a dry run logs the transfer and sends nothing", async () => {
        const { kgts, logs, crafts } = run({ world: [place(MAIN), place(SANDS, { W: 150_000, S: 150_000 })], options: { toolStockTargets: [ram(80), sceat(10)], dryRunOrders: true } })
        await after(60 * MINUTE)
        expect(kgts()).toEqual([])
        expect(crafts()).toEqual([])
        expect(logs.some(([key]) => key == "dryRunKgt")).toBe(true)
        expect(logs.find(([key]) => key == "supplyWouldCraft")?.[1]).toBe('{"screws":120}')
    })
})

describe("components for a castle's tools", () => {
    test("the Toolsmith makes the screws the tools lack, no more than they need, with its own plugin off and none of its rows made", async () => {
        const { crafts, rents, reports } = run({ world: [place(MAIN, { W: 200_000, C: 200_000, O: 200_000 })], balances: { RL: 5000 }, options: { toolStockTargets: [sceat(10)] } })
        await after(FIRST_ROUND)
        // 10 tools need 120 screws, and a craft makes 100.
        expect(crafts()).toEqual([SCREWS, SCREWS])
        await after(60 * MINUTE)
        expect(crafts()).toEqual([SCREWS, SCREWS])
        expect(rents()).toEqual([])
        expect(reports.some(r => r.plugin == "refineryToolsmith")).toBe(false)
    })

    test("refined wood is made first when the account has none", async () => {
        const { crafts } = run({ world: [place(MAIN, { W: 200_000, C: 200_000, O: 200_000 })], options: { toolStockTargets: [sceat(10)] } })
        await after(FIRST_ROUND)
        expect(crafts()).toEqual([REFINED_WOOD, REFINED_WOOD])
    })

    test("coal and oil for the screws come from another kingdom, from level 70 as in the game", async () => {
        const world = () => [place(MAIN), place(SANDS, { C: 150_000, O: 150_000 })]
        const { kgts } = run({ world: world(), balances: { RL: 5000 }, options: { toolStockTargets: [sceat(5)] } })
        await after(FIRST_ROUND)
        expect(kgts()).toEqual([{ SCID: 20, SKID: 1, TKID: 0, G: [["C", 52_800], ["O", 54_400]] }])
        const low = run({ world: world(), balances: { RL: 5000 }, level: 69, options: { toolStockTargets: [sceat(5)] } })
        await after(FIRST_ROUND)
        expect(low.kgts()).toEqual([])
    })

    test("nothing is crafted once the tools' components are there", async () => {
        const { crafts } = run({ world: [place(MAIN, { W: 200_000, C: 200_000, O: 200_000 })], balances: { RL: 5000, CO1: 10_000 }, options: { toolStockTargets: [sceat(10)] } })
        await after(60 * MINUTE)
        expect(crafts()).toEqual([])
    })
})

test("every key it logs is in en.json", () => {
    for (const key of ["supplyTools", "feedKeep", "recruitTools.supplyTools.help", "sendResourcesSent", "sendResourcesRefused", "supplyWouldCraft", "dryRunCrm", "dryRunKgt"])
        expect(en[key], key).toEqual(expect.any(String))
})
