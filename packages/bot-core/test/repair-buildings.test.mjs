import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus } = require("../actions.json")
const captured = require("./fixtures/protocol/free-rewards-20270102.json")

const MINUTE = 60_000, CASTLE = 10
const TOWER = 454, FARM = 20, DECO = 30
const buildings = [
    { wodID: TOWER, name: "Guard", costWood: "14605", costStone: "26587", buildDuration: "110000" },
    { wodID: FARM, name: "Farm", costWood: "1000", costStone: "501", buildDuration: "4000" },
    { wodID: DECO, name: "Deco", buildDuration: "0" },
]
const row = (wodID, oid, { hp = 0, state = 4 } = {}) => [wodID, oid, 0, 0, 0, 0, state, hp, -1, 100, 0, 0, 0, 0, -1, -1, -1]

afterEach(() => vi.useRealTimers())

function run({ options = {}, BD = [row(FARM, 5)], T = [row(TOWER, 190)], slots = [-1, -2, -1, -2], stock = { W: 50_000, S: 50_000, F: 0 }, refuse = 0 } = {}) {
    vi.useFakeTimers()
    const bot = fakeBot()
    bot.botConfig.plugins.repairBuildings = { state: true, repairCastles: [{ castle: { kingdom: 0, id: CASTLE } }], ...options }
    const logs = [], reports = []
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        const reply = (key, body, result = 0) => setTimeout(() => bot.xtHandler.emit(key, body, result), 100)
        if (cmd == "jca")
            reply("jaa", structuredClone({ KID: 0, grc: { KID: 0, AID: CASTLE, ...stock }, gca: { BD, T, D: [], G: [], scl: { OIDL: slots } }, gpa: {} }))
        if (cmd == "rbu") {
            if (refuse)
                return reply("rbu", {}, refuse)
            const target = [...BD, ...T].find(b => b[1] == p.OID)
            target[6] = 10
            slots[slots.indexOf(-1)] = p.OID
            reply("rbu", { O: target, scl: { OIDL: slots } })
        }
    }
    for (const level of ["log", "warn"])
        vi.spyOn(console, level).mockImplementation((...args) => logs.push(args))
    const parentPort = { postMessage: ([type, report]) => type == PluginStatus && reports.push(report), on() {} }
    loadModule("plugins/repairBuildings.js", { bot, parentPort, items: { buildings } })
    bot.events.emit("load")
    bot.xtHandler.emit("gcl", { C: [{ KID: 0, AI: [{ AI: [1, 100, 100, CASTLE, 0, 0, 0, 0, 0, 0, "Keep"] }] }] }, 0)
    return { logs, repairs: () => bot.sent.filter(([cmd]) => cmd == "rbu").map(([, p]) => p), last: () => reports.at(-1), wait: ms => vi.advanceTimersByTimeAsync(ms) }
}

describe("what can be repaired", () => {
    const { mod } = loadModule("repairs.js", { mainThread: true, items: { buildings } })
    const { mod: { parseCastleLayout } } = loadModule("castleLayout.js", { mainThread: true, items: { buildings, expansions: [] } })
    const repairs = (gca, order) => mod.repairsIn(parseCastleLayout(gca), order)

    test("a building at 0 hit points costs and takes half of what it took to build, and a whole one needs nothing", () => {
        expect(repairs({ T: [row(TOWER, 190)], BD: [row(DECO, 1, { hp: 100 })] })).toEqual([
            expect.objectContaining({ name: "Guard", seconds: 55_000, cost: { wood: 7303, stone: 13_294, food: 0 } }),
        ])
    })

    test("half the damage costs a quarter", () => {
        expect(repairs({ BD: [row(FARM, 5, { hp: 50 })] })[0]).toMatchObject({ seconds: 1000, cost: { wood: 250, stone: 126 } })
    })

    test("the tower of the live repair could be repaired before it, and not once its repair runs", () => {
        expect(repairs({ T: [captured.repair.before] }).map(r => r.building.objectID)).toEqual([captured.repair.send.OID])
        expect(repairs({ T: [captured.repair.reply.O] })).toEqual([])
    })

    test("the quickest goes first, or the defence when the player says so", () => {
        const gca = { T: [row(TOWER, 190)], BD: [row(FARM, 5)] }
        expect(repairs(gca).map(r => r.name)).toEqual(["Farm", "Guard"])
        expect(repairs(gca, "Defence first").map(r => r.name)).toEqual(["Guard", "Farm"])
    })
})

describe("the plugin", () => {
    test("repairs into each free slot with the captured request, never for rubies", async () => {
        const { repairs, last, wait } = run()
        await wait(12 * MINUTE)
        expect(repairs()).toEqual([{ OID: 5, PO: -1, PWR: 0 }, captured.repair.send])
        expect(last()).toMatchObject({ state: "running", reasonKey: "statusRepairStarted", params: { started: 2, left: 0 } })
    })

    test("with no castle picked nothing is sent", async () => {
        const { repairs, last, wait } = run({ options: { repairCastles: [] } })
        await wait(60 * MINUTE)
        expect(repairs()).toEqual([])
        expect(last().reasonKey).toBe("statusRepairNoCastles")
    })

    test.each([
        ["a full build queue", { slots: [77, -2, -2, -2] }, "statusRepairSlots"],
        ["too little wood", { stock: { W: 10, S: 50_000, F: 0 } }, "statusRepairResources"],
        ["the player's floor", { options: { resourceFloor: 49_900 } }, "statusRepairResources"],
    ])("%s stops it and says so", async (_what, setup, reasonKey) => {
        const { repairs, last, wait } = run(setup)
        await wait(12 * MINUTE)
        expect(repairs()).toEqual([])
        expect(last()).toMatchObject({ reasonKey, params: { left: 2 } })
    })

    test("a repair the castle can pay for goes before a dearer one it can't", async () => {
        const { repairs, wait } = run({ options: { repairOrder: 1 }, stock: { W: 2000, S: 2000, F: 0 } })
        await wait(12 * MINUTE)
        expect(repairs().map(p => p.OID)).toEqual([5])
    })

    test("a refusal stops the castle's repairs for the round", async () => {
        const { repairs, last, wait } = run({ refuse: 1 })
        await wait(12 * MINUTE)
        expect(repairs()).toHaveLength(1)
        expect(last().reasonKey).toBe("statusRepairRefused")
    })

    test("log only writes the repairs and sends none", async () => {
        const { repairs, logs, wait } = run({ options: { dryRunOrders: true } })
        await wait(12 * MINUTE)
        expect(repairs()).toEqual([])
        expect(logs.filter(([key]) => key == "dryRunRepair")).toHaveLength(2)
    })
})
