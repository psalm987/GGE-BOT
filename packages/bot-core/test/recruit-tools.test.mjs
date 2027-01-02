import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PluginCatalogEntry } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus } = require("../actions.json")
const en = require("../locales/en.json")
const captured = require("./fixtures/protocol/daily-20261121.json")
const capturedBarracks = require("./fixtures/protocol/barracks-castle-20261130.json")
const capturedLists = require("./fixtures/protocol/recruit-lists-20261204.json")
const { orderOf } = require("../orderable.js")

const MINUTE = 60_000

afterEach(() => vi.useRealTimers())

const HALBERD = 308, LADDER = 614, RAM = 611, FLAG = 660
const units = [
    { wodID: HALBERD, type: "Elitehalberd", name: "Barracks", role: "melee", buildingLevel: "1", recruitmentTime: "60", costC1: "180" },
    { wodID: 2000, type: "Elitehalberd", name: "Barracks", role: "melee", buildingLevel: "1", recruitmentTime: "60", costC1: "185" },
    { wodID: 700, type: "Eliteguard", name: "Barracks", role: "ranged", costC1: "300", costC2: "5" },
    { wodID: 701, type: "Rubyguard", name: "Barracks", role: "melee", costC2: "9" },
    { wodID: LADDER, type: "Ladder", name: "Workshop", typ: "Attack", costWood: "28", costStone: "12" },
    { wodID: RAM, type: "Ram", name: "Workshop", typ: "Attack", costWood: "56", costStone: "24" },
    { wodID: FLAG, type: "Flag", name: "Workshop", typ: "Attack", costC1: "125" },
    { wodID: 245, type: "SceatGate", name: "Workshop", typ: "Attack", costComponent1: "12", costComponent6: "8" },
    { wodID: 702, type: "Rubyram", name: "Workshop", typ: "Attack", costC2: "20" },
    { wodID: 900, type: "DragonArcher", name: "Barracks", role: "ranged", buildingLevel: "1", recruitmentTime: "60", costDragonGlassArrows: "2" },
    { wodID: 901, type: "EventGuard", name: "Eventunit", role: "melee", costC1: "50" },
]
const SCEAT = 245, DRAGON = 900

const currencies = [["CO1", "Component1"], ["CO6", "Component6"], ["DGA", "DragonGlassArrows"]].map(([JSONKey, Name]) => ({ JSONKey, Name }))

const SLOTS = 2

/** A castle as the game reports it. `queues` holds each production list's orders as `[wodID, amount]`, the first one in production. */
const castle = (id, { kingdom = 0, wood = 100_000, stone = 100_000, have = {}, queues = {}, buildings = [], slots = SLOTS, items, gca } = {}) =>
    ({ id, kingdom, wood, stone, have, buildings, slots, items, gca, queues: { 0: queues[0] ?? [], 1: queues[1] ?? [] } })

const buildingRow = (wodID, i) => [wodID, i + 1, ...Array(9).fill(0)]

/** What `spl` says for one list: the order in production as the capture shows it, two free slots and three that are locked. */
const splOf = (c, list) => {
    const [first, ...waiting] = c.queues[list]
    return {
        PS: first ? { WID: first[0], TUA: first[1], CBS: 0, RAH: false, PID: 1, RCT: 107, ICT: 107, SPID: 2 } : {},
        QS: Array.from({ length: 5 }, (_, i) => i < c.slots ? (waiting[i] ? { P: { WID: waiting[i][0], AMT: waiting[i][1] }, SI: { RUT: -1, VIP: 0 } } : { SI: { RUT: -1, VIP: 0 } }) : { SI: { RUT: 0, VIP: 0 } }),
        RM: 0, TCT: first ? 107 : 0, LID: list,
    }
}

/** The plugin against a game that answers dcl, jca, spl and bup from `world`. With `joinLists` a join also carries the barracks list (`spl0`), as the game sends it. */
function run({ options = {}, world = [castle(10)], coins = 10_000_000, balances, spl, refuse = () => 0, onBup, unitItems = units, buildingItems = [], constructionItems = [], items = {}, onAhr = () => "confirm", joinLists = false } = {}) {
    vi.useFakeTimers()
    const bot = fakeBot()
    bot.playerInfo.playerID = 7
    bot.botConfig.plugins.recruitTools = { state: true, coinFloor: 0, ...options }
    const logs = [], warns = [], reports = []
    const state = { coins, bupAt: [] }
    const reply = (cmd, body, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), 100)
    const find = params => world.find(c => c.id == (params.CID ?? params.AID))
    const inventory = c => Object.entries(c.have).map(([wodID, amount]) => [Number(wodID), amount])
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        if (cmd == "dcl")
            reply("dcl", { C: [...new Set(world.map(c => c.kingdom))].map(KID => ({ KID, AI: world.filter(c => c.kingdom == KID).map(c => ({ AID: c.id, W: c.wood, S: c.stone, AC: inventory(c) })) })) })
        if (cmd == "jca") {
            const c = find(p)
            world.forEach(w => { w.current = w === c })
            reply("jaa", { KID: c.kingdom, grc: { KID: c.kingdom, AID: c.id, W: c.wood, S: c.stone, AC: inventory(c) }, gca: c.gca ?? { BD: c.buildings.map(buildingRow), ...(c.items && { CI: Object.entries(c.items).map(([OID, CIDs]) => ({ OID: Number(OID), CIL: CIDs.map(CID => ({ CID, S: 0 })) })) }), scl: { OIDL: [] } }, gpa: {}, ...(joinLists && { spl0: splOf(c, 0) }) })
        }
        if (cmd == "spl") {
            const c = world.find(w => w.current)
            reply("spl", spl?.(c, p.LID) ?? splOf(c, p.LID))
        }
        if (cmd == "ahr") {
            const answer = onAhr(p)
            if (answer == "confirm")
                reply("ahh", { LID: 90, PID: 7, TID: p.T, P: 0, AC: 0, OP: { AID: world.find(w => w.current)?.id }, RT: 3600 })
            else
                reply("ahr", {}, answer)
        }
        if (cmd == "bup") {
            const c = find(p)
            state.bupAt.push(Date.now())
            if (refuse(p))
                return reply("bup", {}, refuse(p))
            const unit = unitItems.find(u => u.wodID == p.WID)
            state.coins -= Number(unit.costC1 ?? 0) * p.AMT
            c.queues[p.LID].push([p.WID, p.AMT])
            reply("bup", onBup?.(c, p) ?? { spl: splOf(c, p.LID), grc: {}, gcu: { C1: state.coins, C2: 5 } })
        }
    }
    const parentPort = { postMessage: message => message[0] == PluginStatus && reports.push(message[1]), on() {} }
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args))
    vi.spyOn(console, "warn").mockImplementation((...args) => warns.push(args[0]))
    loadModule("plugins/recruitTools.js", { bot, parentPort, items: { units: unitItems, buildings: buildingItems, constructionItems, currencies, ...items }, extra: { "./castleListRead.js": { watchCastleList() {} } } })
    bot.events.emit("load")
    bot.xtHandler.emit("gcu", { C1: coins, C2: 5 }, 0)
    if (balances)
        bot.xtHandler.emit("sce", Object.entries(balances), 0)
    const bups = () => bot.sent.filter(([cmd]) => cmd == "bup").map(([, p]) => p)
    return { bot, bups, bupAt: () => state.bupAt, status: () => reports.at(-1), logs, warns, world, state }
}

const unitRow = (troop, batch = 100, id = 10, kingdom = 0) => ({ castle: { kingdom, id }, troop, batch })
const maxRow = (troop, id = 10) => ({ castle: { kingdom: 0, id }, troop, maxBatch: true })
const toolRow = (tool, stock, batch = 80, id = 10, kingdom = 0) => ({ castle: { kingdom, id }, tool, stock, batch })
const settle = () => vi.advanceTimersByTimeAsync(12 * MINUTE)

describe("the catalog entry", () => {
    test("is accepted by the API and offers a list of troops, a list of tools, two floors and a dry run", () => {
        const { mod } = loadModule("plugins/recruitTools.js", { mainThread: true })
        const entry = { key: "recruitTools", force: Boolean(mod.force), hidden: Boolean(mod.hidden), options: mod.pluginOptions, checks: mod.checks }
        expect(PluginCatalogEntry.safeParse(entry).error).toBeUndefined()
        expect(mod.pluginOptions.map(o => o.key)).toEqual(["troopTargets", "toolStockTargets", "coinFloor", "resourceFloor", "supplyTools", "feedKeep", "dryRunOrders", "askAllianceHelp"])
    })

    test("has the picker grey out what the barracks and workshops can't make, and starts with no rows and a coin floor", () => {
        const { mod } = loadModule("plugins/recruitTools.js", { mainThread: true })
        const [troopTargets, toolStockTargets, coinFloor] = mod.pluginOptions
        expect(troopTargets.columns.find(c => c.type == "troop").source).toBe("make")
        expect(toolStockTargets.columns.find(c => c.type == "tool").source).toBe("make")
        expect([troopTargets.default, toolStockTargets.default]).toEqual([[], []])
        expect(coinFloor.default).toBeGreaterThan(0)
        expect(toolStockTargets.columns.find(c => c.key == "batch").max).toBe(80)
    })

    test.each(["recruitTools", "recruitTools.description", "troopTargets", "toolStockTargets", "batch", "recruitToolsRefused", "recruitToolsQueueUnknown", "dryRunBup", "gatesOpenNoSoldiers"])("en.json names %s", key => {
        expect(en[key]).toEqual(expect.any(String))
    })

    test("every status key it reports is in en.json", () => {
        for (const key of ["Starting", "NoTargets", "NotOrderable", "NoCastle", "NoAnswer", "QueueUnknown", "QueueFull", "CoinFloor", "NoResources", "Refused", "TooMany", "LevelLocked", "TargetsMet", "Ordered", "GatesOpen"])
            expect(en[`statusRecruitTools${key}`]).toEqual(expect.any(String))
    })
})

describe("the order, as the game was sent it", () => {
    const sentAs = (capturedOrder, castleId) => ({ ...capturedOrder, AID: castleId })

    test("a recruit order has the captured fields in the captured order", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 1, 1_000_001)] }, world: [castle(1_000_001, { slots: 0 })] })
        await settle()
        expect(bups().map(p => JSON.stringify(p))).toEqual([JSON.stringify(sentAs(captured.bup_1.payload, 1_000_001))])
    })

    test("a tool order has the captured fields in the captured order", async () => {
        const { bups } = run({ options: { toolStockTargets: [toolRow(LADDER, 1, 1, 1_000_001)] }, world: [castle(1_000_001)] })
        await settle()
        expect(bups().map(p => JSON.stringify(p))).toEqual([JSON.stringify(sentAs(captured.bup_2.payload, 1_000_001))])
    })

    test("recruits go to list 0 and tools to list 1, each read with its own spl", async () => {
        const { bot, bups } = run({ options: { troopTargets: [unitRow(HALBERD)], toolStockTargets: [toolRow(LADDER, 50)] }, world: [castle(10, { slots: 0 })] })
        await settle()
        expect(bot.sent.filter(([cmd]) => cmd == "spl").map(([, p]) => p)).toEqual([{ LID: 0 }, { LID: 1 }])
        expect(bups().map(p => [p.LID, p.WID])).toEqual([[0, HALBERD], [1, LADDER]])
    })

    test("an order holds at most the batch, and at most 80 tools", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 90)], toolStockTargets: [toolRow(LADDER, 500, 80)] }, world: [castle(10, { have: { [HALBERD]: 20 } })] })
        await settle()
        expect(bups().map(p => [p.WID, p.AMT])).toEqual([[HALBERD, 90], [HALBERD, 90], [HALBERD, 90], [LADDER, 80], [LADDER, 80], [LADDER, 80]])
    })

    test("orders whole units for a target or batch saved with a fraction, up to the whole target", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 109.5)], toolStockTargets: [toolRow(LADDER, 30, 19.5)] }, world: [castle(10, { slots: 1 })] })
        await settle()
        expect(bups().map(p => [p.WID, p.AMT])).toEqual([[HALBERD, 110], [HALBERD, 110], [LADDER, 20], [LADDER, 10]])
    })

    test("a tool stops at its stock: what is at home, in production and in a slot all count", async () => {
        const world = [castle(10, { have: { [LADDER]: 50 }, queues: { 1: [[LADDER, 30], [LADDER, 20]] } })]
        const { bups, status } = run({ options: { toolStockTargets: [toolRow(LADDER, 100)] }, world })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsTargetsMet" })
    })

    test("a run after the first counts the tools it queued and orders no more", async () => {
        const { bups } = run({ options: { toolStockTargets: [toolRow(LADDER, 80)] } })
        await vi.advanceTimersByTimeAsync(4 * 60 * MINUTE)
        expect(bups().map(p => p.AMT)).toEqual([80])
    })

    test.each([["without a stock", {}], ["saved with the stock it had before", { stock: 1 }]])("a troop row %s is recruited however many the castle holds", async (_name, old) => {
        const { bups } = run({ options: { troopTargets: [{ ...unitRow(HALBERD, 250), ...old }] }, world: [castle(10, { have: { [HALBERD]: 1_000_000 } })] })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([250, 250, 250])
    })
})

describe("a troop row on Max", () => {
    const BARRACKS = 900
    const buildingItems = [{ wodID: BARRACKS, name: "Barracks", group: "Building", level: "10", stackSize: "110" }]

    test.each([["with no batch", maxRow(HALBERD)], ["over the batch it was saved with", { ...unitRow(HALBERD, 5), maxBatch: true }]])("orders all a barracks slot takes, %s", async (_name, row) => {
        const { bups } = run({ options: { troopTargets: [row] }, world: [castle(10, { buildings: [BARRACKS], items: {} })], buildingItems })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([110, 110, 110])
    })

    test("unticked orders its batch", async () => {
        const { bups } = run({ options: { troopTargets: [{ ...unitRow(HALBERD, 5), maxBatch: false }] }, world: [castle(10, { buildings: [BARRACKS], items: {} })], buildingItems })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([5, 5, 5])
    })

    test("orders 80 in a castle whose barracks the bot can't see", async () => {
        const { bups } = run({ options: { troopTargets: [maxRow(HALBERD)] } })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([80, 80, 80])
    })

    test("orders what the coins above the floor pay for", async () => {
        const { bups } = run({ options: { troopTargets: [maxRow(HALBERD)], coinFloor: 900 }, coins: 1500 })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([3])
    })
})

describe("two troops in one castle", () => {
    const OTHER = 2000
    const both = [unitRow(HALBERD, 50), unitRow(OTHER, 50)]

    test("take turns in the free slots", async () => {
        const { bups } = run({ options: { troopTargets: both }, world: [castle(10, { slots: 3 })] })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([HALBERD, OTHER, HALBERD, OTHER])
    })

    test("the one with fewer batches in the barracks gets the free slot", async () => {
        const { bups } = run({ options: { troopTargets: both }, world: [castle(10, { slots: 2, queues: { 0: [[HALBERD, 50], [HALBERD, 50]] } })] })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([OTHER])
    })

    test("take turns from check to check when one slot frees at a time", async () => {
        const world = [castle(10, { slots: 0 })]
        const { bups } = run({ options: { troopTargets: both }, world })
        for (let done = 0; done < 4; done++) {
            await vi.advanceTimersByTimeAsync(40 * MINUTE)
            world[0].queues[0].length = 0
        }
        const made = bups().map(p => p.WID)
        expect(made.length).toBeGreaterThanOrEqual(4)
        expect(made.slice(0, 4)).toEqual([HALBERD, OTHER, HALBERD, OTHER])
    })

    test("one that can't be paid for leaves the slots to the other", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(DRAGON, 50), unitRow(HALBERD, 50)] } })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([HALBERD, HALBERD, HALBERD])
    })
})

describe("settings saved while the bot runs", () => {
    const slow = (c, list) => ({ ...splOf(c, list), TCT: 6 * 3600 })

    test("are picked up within a minute, not when the order in production is done", async () => {
        const { bot, bups, world } = run({ options: { troopTargets: [unitRow(HALBERD, 50)] }, world: [castle(10, { slots: 0 })], spl: slow })
        await settle()
        world[0].queues[0].length = 0
        bot.botConfig.plugins.recruitTools.troopTargets = [unitRow(2000, 70)]
        bot.events.emit("configModified")
        await vi.advanceTimersByTimeAsync(MINUTE)
        expect(bups().map(p => [p.WID, p.AMT])).toEqual([[HALBERD, 50], [2000, 70]])
    })

    test("of another plugin bring no check forward", async () => {
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD, 50)] }, world: [castle(10, { slots: 0 })], spl: slow })
        await settle()
        const reads = () => bot.sent.filter(([cmd]) => cmd == "spl").length
        const before = reads()
        bot.events.emit("configModified")
        await vi.advanceTimersByTimeAsync(MINUTE)
        expect(reads()).toBe(before)
    })
})

describe("room in the queue", () => {
    test("skips a list whose order in production is busy and whose slots show nothing free", async () => {
        const spl = () => ({ PS: { WID: HALBERD, TUA: 5, RCT: 100, ICT: 100 }, QS: Array.from({ length: 5 }, () => ({ SI: { RUT: 0, VIP: 0 } })), RM: 0, TCT: 100, LID: 0 })
        const { bups, status } = run({ options: { troopTargets: [unitRow(HALBERD)] }, spl })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsQueueFull" })
    })

    test("orders into the order in production's place when it is empty, then into each free slot, and no further", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 10)] } })
        await settle()
        expect(bups()).toHaveLength(1 + SLOTS)
    })

    test("with something in production, orders only into the free slots", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 10)] }, world: [castle(10, { queues: { 0: [[HALBERD, 7]] } })] })
        await settle()
        expect(bups()).toHaveLength(SLOTS)
    })

    test("a filled slot of a shape nobody captured is not room, and nothing is ordered into that list", async () => {
        const spl = () => ({ PS: { WID: HALBERD, TUA: 5 }, QS: [{ SI: { RUT: -1, VIP: 0 }, Z: { Q: 1 } }, { SI: { RUT: -1, VIP: 0 } }, { SI: { RUT: 0, VIP: 0 } }], RM: 0, TCT: 100, LID: 0 })
        const { bups, status, warns } = run({ options: { troopTargets: [unitRow(HALBERD)] }, spl })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsQueueUnknown", params: { item: "Elitehalberd" } })
        expect(warns).toContain("recruitToolsQueueUnknown")
    })

    test("a reply that doesn't show the order taken ends the run for that list, so a wrong guess costs one order", async () => {
        const { bups, status } = run({ options: { troopTargets: [unitRow(HALBERD, 10)] }, onBup: () => ({ spl: { PS: {}, QS: [{ SI: { RUT: -1 } }, { SI: { RUT: -1 } }] } }) })
        await settle()
        expect(bups()).toHaveLength(1)
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsQueueUnknown" })
    })

    test("never unlocks a slot, which costs rubies", async () => {
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD, 10)], toolStockTargets: [toolRow(LADDER, 10_000, 10)] } })
        await settle()
        expect(bot.sent.map(([cmd]) => cmd)).not.toContain("ups")
    })

    test("checks the queue again when the order in production is done, not before", async () => {
        const world = [castle(10, { queues: { 0: [[HALBERD, 1]] } })]
        const slow = (c, list) => ({ ...splOf(c, list), TCT: 3600 })
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD)] }, world, spl: slow })
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        const reads = () => bot.sent.filter(([cmd]) => cmd == "spl").length
        expect(reads()).toBe(1)
        world[0].queues[0].length = 0
        // The first look comes up to 8 minutes after the start, and the next up to 3 minutes after the hour.
        await vi.advanceTimersByTimeAsync(53 * MINUTE)
        expect(reads()).toBe(2)
    })
})

describe("what it never orders", () => {
    test.each([
        ["a troop that costs rubies as well", unitRow(700)],
        ["a troop that costs only rubies", unitRow(701)],
    ])("%s", async (_name, row) => {
        const { bups, status } = run({ options: { troopTargets: [row] } })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNotOrderable" })
    })

    test.each([
        ["a tool that costs rubies", toolRow(702, 100)],
        ["a troop put in the tool list", toolRow(HALBERD, 100)],
    ])("%s", async (_name, row) => {
        const { bups, status } = run({ options: { toolStockTargets: [row] } })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNotOrderable" })
    })

    test("a troop the barracks don't make, though it costs coins", async () => {
        const { bups, status } = run({ options: { troopTargets: [unitRow(901)] } })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNotOrderable" })
    })

    test("no order of any row spends rubies, whatever items the rows name", async () => {
        const every = { troopTargets: units.map(u => unitRow(u.wodID)), toolStockTargets: units.map(u => toolRow(u.wodID, 1)) }
        const { bups } = run({ options: every, world: [castle(10, { slots: 5 })], balances: { CO1: 100_000, CO6: 100_000, DGA: 100_000 } })
        await settle()
        const ordered = new Set(bups().map(p => p.WID))
        expect([...ordered].sort()).toEqual([SCEAT, HALBERD, LADDER, RAM, FLAG, DRAGON, 2000].sort())
        expect(units.filter(u => ordered.has(u.wodID) && Number(u.costC2) > 0)).toEqual([])
    })

    test("a tool put in the troop list", async () => {
        const { bups, status } = run({ options: { troopTargets: [unitRow(LADDER)] } })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNotOrderable" })
    })

    test("a row of a castle the account doesn't have", async () => {
        const { bups, status } = run({ options: { troopTargets: [unitRow(HALBERD, 100, 99)] } })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNoCastle" })
    })

    test("the orderable rows still run beside one that isn't", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(700), unitRow(HALBERD)] }, world: [castle(10, { slots: 0 })] })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([HALBERD])
    })
})

describe("the floors", () => {
    test("coins are kept above the coin floor: 1500 coins over a floor of 900 pay for 3 troops of 180", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 100)], coinFloor: 900 }, coins: 1500 })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([3])
    })

    test("with nothing above the floor nothing is ordered and the status names the floor", async () => {
        const { bups, status } = run({ options: { troopTargets: [unitRow(HALBERD)], coinFloor: 1000 }, coins: 1000 })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsCoinFloor", params: { item: "Elitehalberd" } })
    })

    test("coins the first order spent, from the game's reply, count against the next", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 4)], coinFloor: 0 }, coins: 1000 })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([4, 1])
    })

    test("a tool paid with resources keeps the resource floor of the castle: 1000 of each over 400 pays for 21 ladders", async () => {
        const { bups } = run({ options: { toolStockTargets: [toolRow(LADDER, 80)], resourceFloor: 400 }, world: [castle(10, { wood: 1000, stone: 1000 })] })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([21])
    })

    test("a resource short castle orders nothing and the status says resources", async () => {
        const { bups, status } = run({ options: { toolStockTargets: [toolRow(LADDER, 80)] }, world: [castle(10, { wood: 10, stone: 10 })] })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNoResources" })
    })

    test("a coin tool takes its price from the coins, not the castle", async () => {
        const { bups } = run({ options: { toolStockTargets: [toolRow(FLAG, 10, 10)], coinFloor: 0 }, world: [castle(10, { wood: 0, stone: 0 })] })
        await settle()
        expect(bups().map(p => [p.WID, p.AMT])).toEqual([[FLAG, 10]])
    })

    test("a Sceat tool is paid with the account's components: 120 screws at 12 a tool pay for 10", async () => {
        const { bups } = run({ options: { toolStockTargets: [toolRow(SCEAT, 80)] }, balances: { CO1: 120, CO6: 1000 } })
        await settle()
        expect(bups().map(p => [p.LID, p.WID, p.AMT])).toEqual([[1, SCEAT, 10]])
    })

    test("a dragon troop is paid with the account's dragon glass arrows: 50 at 2 a troop pay for 25", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(DRAGON)] }, balances: { DGA: 50 } })
        await settle()
        expect(bups().map(p => [p.LID, p.WID, p.AMT])).toEqual([[0, DRAGON, 25]])
    })

    test("a balance the game hasn't sent orders nothing, and the status says resources", async () => {
        const { bups, status } = run({ options: { troopTargets: [unitRow(DRAGON)] } })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNoResources" })
    })

    test("one castle's spending doesn't take another's resources", async () => {
        const world = [castle(10, { wood: 2000, stone: 2000 }), castle(11, { wood: 2000, stone: 2000 })]
        const { bups } = run({ options: { toolStockTargets: [toolRow(LADDER, 40, 40, 10), toolRow(LADDER, 40, 40, 11)] }, world })
        await settle()
        expect(bups().map(p => [p.AID, p.AMT])).toEqual([[10, 40], [11, 40]])
    })
})

describe("one castle at a time", () => {
    test("each castle's orders go to it, after the bot has moved there", async () => {
        const world = [castle(10, { slots: 0 }), castle(11, { kingdom: 1, slots: 1 })]
        const { bot, bups } = run({ options: { troopTargets: [unitRow(HALBERD, 50, 10), unitRow(HALBERD, 50, 11, 1)] }, world })
        await settle()
        expect(bups().map(p => [p.SID, p.AID, p.AMT])).toEqual([[0, 10, 50], [1, 11, 50], [1, 11, 50]])
        const log = bot.sent.map(([cmd, p]) => cmd == "jca" ? `jca ${p.CID}` : cmd == "bup" ? `bup ${p.AID}` : undefined).filter(Boolean)
        expect(log.filter(entry => entry == "jca 11").length).toBeGreaterThan(0)
        expect(log.indexOf("jca 11")).toBeLessThan(log.indexOf("bup 11"))
    })

    test("two castles that both need a recruit are served in turn", async () => {
        const world = [castle(10, { slots: 0 }), castle(11, { slots: 0 })]
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 50, 10), unitRow(HALBERD, 50, 11)] }, world })
        await settle()
        expect(bups().map(p => p.AID)).toEqual([10, 11])
    })

    test("a castle whose queue can't be read doesn't stop the others", async () => {
        const world = [castle(10, { slots: 0 }), castle(11, { slots: 0 })]
        const spl = (c, list) => c.id == 10 ? { LID: list } : splOf(c, list)
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 50, 10), unitRow(HALBERD, 50, 11)] }, world, spl })
        await settle()
        expect(bups().map(p => p.AID)).toEqual([11])
    })
})

describe("refusals and the dry run", () => {
    test("a refusal is logged and the status says refused, and the next list still runs", async () => {
        const { bups, status, warns } = run({
            options: { troopTargets: [unitRow(HALBERD)], toolStockTargets: [toolRow(LADDER, 10)] },
            refuse: p => p.LID == 0 ? 1 : 0,
        })
        await settle()
        expect(bups().map(p => p.LID)).toEqual([0, 1])
        expect(warns).toContain("recruitToolsRefused")
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsOrdered" })
    })

    test("a refusal for coins reads as short of resources", async () => {
        const { status } = run({ options: { troopTargets: [unitRow(HALBERD)] }, refuse: () => 10 })
        await settle()
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNoResources" })
    })

    test("a dry run logs each order and sends none, and counts them against the room", async () => {
        const { bups, logs } = run({ options: { troopTargets: [unitRow(HALBERD, 10)], dryRunOrders: true } })
        await settle()
        expect(bups()).toEqual([])
        expect(logs.filter(([key]) => key == "dryRunBup")).toHaveLength(1 + SLOTS)
    })

    test("a dry run stays above the floor over its own orders", async () => {
        const { logs } = run({ options: { troopTargets: [unitRow(HALBERD, 5)], dryRunOrders: true, coinFloor: 900 }, coins: 1500 })
        await settle()
        expect(logs.filter(([key]) => key == "dryRunBup").map(([, order]) => JSON.parse(order).AMT)).toEqual([3])
    })
})

describe("versions of one item", () => {
    const sceat = (wodID, level, extra) => ({ wodID, type: "SceatSuppDefWallAmount", name: "Dworkshop", typ: "Defence", level: String(level), costComponent6: "120", costComponent8: "180", ...extra })
    const warwagon = (wodID, level, extra) => ({ wodID, type: "SceatSuppAttWaves", name: "Workshop", typ: "Attack", slotTypes: "9,10", level: String(level), costComponent7: "230", costComponent8: "140", ...extra })
    const halberd = (wodID, extra) => ({ wodID, type: "Elitehalberd", name: "Barracks", role: "melee", level: "3", buildingLevel: "1", recruitmentTime: "60", costC1: "198", ...extra })
    const versioned = [
        ...units,
        sceat(449, 9, { upgradeWodID: "450" }), sceat(450, 10, { downgradeWodID: "449", upgradeWodID: "694" }), sceat(694, 10, { downgradeWodID: "450", upgradeWodID: "695" }), sceat(695, 10, { downgradeWodID: "694" }),
        warwagon(402, 2, { upgradeWodID: "403" }), warwagon(403, 3, { downgradeWodID: "402", upgradeWodID: "709" }), warwagon(709, 3, { downgradeWodID: "403" }),
        halberd(2002, { upgradeWodID: "2003" }), halberd(99002, { downgradeWodID: 2002 }),
    ]
    const HOARDING_V2 = 4566, HOARDING_V3 = 4567
    const decorations = [
        { wodID: HOARDING_V2, name: "Deco", buildingGroundType: "DECO", areaSpecificEffects: "415&175,46&694" },
        { wodID: HOARDING_V3, name: "Deco", buildingGroundType: "DECO", areaSpecificEffects: "415&200,46&694#695" },
    ]
    const items = {
        sceatSkills: [{ skillID: 332, effects: "46&403,84&402,84&401" }, { skillID: 352, effects: "46&450,84&449,84&441" }, { skillID: 900, effects: "46&709" }],
        researches: [{ researchID: 77, effects: "46&99002" }],
        currencies: [...currencies, { JSONKey: "CO7", Name: "Component7" }, { JSONKey: "CO8", Name: "Component8" }],
    }
    const balances = { CO6: 100_000, CO7: 100_000, CO8: 100_000 }
    /** At login the game's `gbd` lists the account's research and Sceat skills, here none. */
    const versionRun = options => {
        const started = run({ unitItems: versioned, buildingItems: decorations, items, balances, ...options })
        started.bot.xtHandler.emit("rei", { BR: [] }, 0)
        started.bot.xtHandler.emit("skl", { SIDS: [] }, 0)
        return started
    }
    const ordered = bups => bups().map(p => [p.AID, p.WID])

    test("each castle orders the highest version of Wooden hoarding level 10 that a decoration standing in it unlocks, and the first version without one", async () => {
        const world = [castle(10, { buildings: [HOARDING_V3] }), castle(11, { buildings: [HOARDING_V2] }), castle(12)]
        const { bot, bups } = versionRun({ options: { toolStockTargets: [toolRow(695, 10, 10, 10), toolRow(695, 10, 10, 11), toolRow(695, 10, 10, 12)] }, world })
        bot.xtHandler.emit("skl", { SID: [], SIDS: [352] }, 0)
        await settle()
        expect(ordered(bups)).toEqual([[10, 695], [11, 694], [12, 450]])
    })

    test("a castle without the decoration orders 450 for a row saved on 450, and the decoration's castle orders 695 for it", async () => {
        const world = [castle(10), castle(11, { buildings: [HOARDING_V3] })]
        const { bups } = versionRun({ options: { toolStockTargets: [toolRow(450, 10, 10, 10), toolRow(450, 10, 10, 11)] }, world })
        await settle()
        expect(ordered(bups)).toEqual([[10, 450], [11, 695]])
    })

    test("orders Warwagon level 3 as 403, which a Sceat skill unlocks, since nothing the bot sees unlocks 709", async () => {
        const { bot, bups } = versionRun({ options: { toolStockTargets: [toolRow(709, 10, 10)] } })
        bot.xtHandler.emit("skl", { SID: [], SIDS: [332] }, 0)
        await settle()
        expect(ordered(bups)).toEqual([[10, 403]])
    })

    test("orders 709 once the game lists a Sceat skill of the account that unlocks it", async () => {
        const { bot, bups } = versionRun({ options: { toolStockTargets: [toolRow(709, 10, 10)] } })
        bot.xtHandler.emit("skl", { SID: [], SIDS: [332, 900] }, 0)
        await settle()
        expect(ordered(bups)).toEqual([[10, 709]])
    })

    test("a troop version group with no unlock data orders the earliest version, and research the account bought unlocks the later one", async () => {
        const plain = versionRun({ options: { troopTargets: [unitRow(99002, 10)] }, world: [castle(10, { slots: 0 })] })
        await settle()
        expect(ordered(plain.bups)).toEqual([[10, 2002]])
        vi.useRealTimers()
        const researched = versionRun({ options: { troopTargets: [unitRow(99002, 10)] }, world: [castle(10, { slots: 0 })] })
        researched.bot.xtHandler.emit("rei", { BR: [1, 77] }, 0)
        await settle()
        expect(ordered(researched.bups)).toEqual([[10, 99002]])
    })
})

describe("why a castle can't make a unit", () => {
    const BARRACKS_L3 = 162, BARRACKS_L6 = 2162, WORKSHOP_L1 = 165
    const buildingItems = [
        { wodID: BARRACKS_L3, name: "Barracks", level: "3" },
        { wodID: BARRACKS_L6, name: "Barracks", level: "6" },
        { wodID: WORKSHOP_L1, name: "Workshop", level: "1" },
        { wodID: 777, name: "Deco", level: "0" },
    ]
    const unitItems = [{ ...units[0], buildingLevel: "6" }, ...units.slice(1)]
    const setup = (buildings, row = unitRow(HALBERD)) => run({ options: { troopTargets: [row] }, world: [castle(10, { buildings })], unitItems, buildingItems })

    test("no barracks: orders nothing, says so, and leaves the plan alone", async () => {
        const { bups, status, warns } = setup([WORKSHOP_L1, 777])
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsNoBuilding", params: { item: "Elitehalberd", building: "barracks" } })
        expect(warns).toContain("recruitCantMake")
    })

    test("a barracks below the level the unit needs names the level", async () => {
        const { bups, status } = setup([BARRACKS_L3])
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsBuildingLevel", params: { item: "Elitehalberd", building: "barracks", level: "6" } })
    })

    test("a tool of a workshop the castle lacks says so by the workshop's plain name", async () => {
        const { bups, status } = run({ options: { toolStockTargets: [toolRow(LADDER, 100)] }, world: [castle(10, { buildings: [BARRACKS_L6] })], unitItems, buildingItems })
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsNoBuilding", params: { item: "Ladder", building: "siege workshop" } })
    })

    test("a barracks of the right level orders as before", async () => {
        const { bups } = setup([BARRACKS_L6])
        await settle()
        expect(bups().length).toBeGreaterThan(0)
    })

    test("a castle whose buildings are not known gets no verdict and still orders", async () => {
        const { bups } = setup([])
        await settle()
        expect(bups().length).toBeGreaterThan(0)
    })

    test("a row that can't be made does not stop the others in the same castle", async () => {
        const world = [castle(10, { buildings: [BARRACKS_L3, WORKSHOP_L1] })]
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD)], toolStockTargets: [toolRow(LADDER, 10)] }, world, unitItems, buildingItems })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([LADDER])
    })

    test("it never edits the saved plan", async () => {
        const { bot } = setup([WORKSHOP_L1])
        const before = JSON.stringify(bot.botConfig.plugins.recruitTools)
        await settle()
        expect(JSON.stringify(bot.botConfig.plugins.recruitTools)).toBe(before)
    })

    test.each(["NoBuilding", "BuildingLevel"])("en.json names statusRecruitTools%s", key => {
        expect(en[`statusRecruitTools${key}`]).toEqual(expect.any(String))
    })
})

describe("a troop a title unlocks", () => {
    const MARKSMAN_L10 = 216, MARKSMAN_L11 = 507, MACE_L10 = 227, MACE_L11 = 489, BARRACKS = 2162
    const troop = (wodID, type, level, extra) => ({ wodID, type, name: "Barracks", role: "ranged", level, buildingLevel: "1", recruitmentTime: "60", costC1: "198", ...extra })
    const unitItems = [...units,
        troop(MARKSMAN_L10, "ScaleShardMarksman", "10"), troop(MARKSMAN_L11, "ScaleShardMarksman", "11", { researchLocked: "1" }),
        troop(MACE_L10, "MeadMace", "10"), troop(MACE_L11, "MeadMace", "11", { researchLocked: "1" })]
    const buildingItems = [{ wodID: BARRACKS, name: "Barracks", level: "6" }]
    /** Each chain's last points title and then its top X titles, as the game's titles.json chains them. */
    const titles = [
        { titleID: "123", previousTitleID: "122", type: "FACTION", threshold: "350000", effects: "375&15" },
        { titleID: "116", previousTitleID: "123", type: "FACTION", topX: "20", effects: "46&508" },
        { titleID: "126", previousTitleID: "116", type: "FACTION", topX: "10", effects: "46&507" },
        { titleID: "29", previousTitleID: "28", type: "FAME", threshold: "5000000", effects: "375&15" },
        { titleID: "30", previousTitleID: "29", type: "FAME", topX: "100", effects: "46&489" },
    ]
    /** The plugin after the game listed the account's research and Sceat skills, and the player's `berimond` and `glory` standing when given. */
    function started(row, { berimond, glory } = {}) {
        const run_ = run({ options: { troopTargets: [unitRow(row)] }, world: [castle(10, { slots: 0, buildings: [BARRACKS] })], unitItems, buildingItems, items: { titles } })
        const emit = (cmd, body) => run_.bot.xtHandler.emit(cmd, body, 0)
        emit("rei", { BR: [] })
        emit("skl", { SIDS: [] })
        if (berimond)
            emit("ufp", { CFP: berimond.points ?? 400_000, HFP: 400_000, NHT: -1 })
        if (glory)
            emit("ufa", { CF: glory.points ?? 6_000_000, HF: 6_000_000 })
        if (berimond || glory)
            emit("uar", { ...(berimond && { BTM: { CTXT: berimond.rank, NTFP: [] } }), ...(glory && { FTM: { CTXT: glory.rank, NTFP: [] } }), PFX: "", SFX: "" })
        return run_
    }
    const made = ({ bups }) => bups().map(p => p.WID)

    test.each([
        ["a Berimond title, within its top 10", MARKSMAN_L11, { berimond: { rank: 7 } }],
        ["a glory title, within its top 100", MACE_L11, { glory: { rank: 64 } }],
    ])("is ordered for a player who holds %s", async (_name, row, standing) => {
        const started_ = started(row, standing)
        await settle()
        expect(made(started_)).toEqual([row])
    })

    test.each([
        ["ranked below the Berimond title", MARKSMAN_L11, MARKSMAN_L10, { berimond: { rank: 15 } }],
        ["unranked in Berimond", MARKSMAN_L11, MARKSMAN_L10, { berimond: { rank: -1 } }],
        ["in the Berimond top 10 but short of the points titles before it", MARKSMAN_L11, MARKSMAN_L10, { berimond: { rank: 7, points: 349_999 } }],
        ["ranked below the glory title", MACE_L11, MACE_L10, { glory: { rank: 101 } }],
        ["with every Berimond title but not the glory one", MACE_L11, MACE_L10, { berimond: { rank: 1 }, glory: { rank: -1 } }],
    ])("is recruited at level 10 for a player %s, and the log says so once", async (_name, row, lower, standing) => {
        const started_ = started(row, standing)
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(made(started_)).toEqual([lower])
        expect(started_.logs.filter(([key]) => key == "recruitLowerLevel")).toHaveLength(1)
        expect(started_.warns).not.toContain("recruitCantMake")
    })

    test("is recruited at level 11 again once the title is back", async () => {
        const started_ = started(MACE_L11, { glory: { rank: 101 } })
        await settle()
        started_.bot.xtHandler.emit("uar", { FTM: { CTXT: 99, NTFP: [] } }, 0)
        started_.world[0].queues[0].length = 0
        await vi.advanceTimersByTimeAsync(30 * MINUTE)
        expect(made(started_)).toEqual([MACE_L10, MACE_L11])
    })

    test("with no lower level the castle can make is left out, and the status says what it needs", async () => {
        vi.useRealTimers()
        const alone = run({ options: { troopTargets: [unitRow(MACE_L11)] }, world: [castle(10, { buildings: [BARRACKS] })], unitItems: unitItems.filter(u => u.wodID != MACE_L10), buildingItems, items: { titles } })
        for (const [cmd, body] of [["rei", { BR: [] }], ["skl", { SIDS: [] }], ["ufa", { CF: 1 }], ["uar", { FTM: { CTXT: -1 } }]])
            alone.bot.xtHandler.emit(cmd, body, 0)
        await settle()
        expect(made(alone)).toEqual([])
        expect(alone.status()).toMatchObject({ reasonKey: "statusRecruitToolsResearchLocked" })
    })

    test.each([["nothing", undefined], ["only Berimond", { berimond: { rank: 1 } }]])("waits for the glory standing when the game has sent %s", async (_name, standing) => {
        const started_ = started(MACE_L11, standing)
        await settle()
        expect(made(started_)).toEqual([])
        expect(started_.status()).toMatchObject({ reasonKey: "statusRecruitToolsResearchUnknown" })
    })
})

describe("the castles of the 2026-12-04 capture, whose recruit lists the game showed", () => {
    const { research, skills, castles: capturedCastles, listed, appOnly, items: { units: unitItems, buildings: buildingItems, researches, sceatSkills } } = capturedLists
    const world = (added = {}) => capturedCastles.map(({ kingdom, buildings }) => castle(10 + kingdom, { kingdom, slots: 0, buildings: [...buildings, ...added[kingdom] ?? []] }))
    const idOf = kingdom => 10 + kingdom
    const unitOf = wodID => unitItems.find(u => u.wodID == wodID)
    /** The plugin in the captured castles, after the game's `gbd` listed the account's research and Sceat skills, unless `loggedIn` is false. */
    function replay(rows, { loggedIn = true, tools = [], added } = {}) {
        const started = run({ options: { troopTargets: rows, toolStockTargets: tools }, world: world(added), unitItems, buildingItems, items: { researches, sceatSkills } })
        if (loggedIn) {
            started.bot.xtHandler.emit("rei", { BR: research }, 0)
            started.bot.xtHandler.emit("skl", { SIDS: skills }, 0)
        }
        return started
    }
    const rowsOf = (kingdom, wodIDs) => wodIDs.map(wodID => unitRow(wodID, 1, idOf(kingdom), kingdom))
    const levelSix = capturedCastles.filter(c => appOnly[c.kingdom].length).map(c => c.kingdom)

    test("none of the 61 troops the lists left out is ordered in any castle with a level 6 barracks", async () => {
        expect(levelSix.map(kingdom => appOnly[kingdom].length)).toEqual([61, 61, 61])
        const { bups } = replay(levelSix.flatMap(kingdom => rowsOf(kingdom, appOnly[kingdom])))
        await settle()
        expect(bups()).toEqual([])
    })

    const listedTroops = Object.entries(listed).flatMap(([kingdom, lists]) => lists.Barracks.map(wodID => [Number(kingdom), wodID]))
    test.each(listedTroops)("in kingdom %i, troop %i that the list showed is still ordered, beside the 61 rows before it", async (kingdom, wodID) => {
        const { bups } = replay([...rowsOf(kingdom, appOnly[kingdom]), ...rowsOf(kingdom, [wodID])])
        await settle()
        expect(bups().map(p => [p.SID, p.AID, p.WID])).toEqual([[kingdom, idOf(kingdom), wodID]])
    })

    const listedTools = Object.entries(listed).flatMap(([kingdom, lists]) => [...lists.Workshop, ...lists.Dworkshop].filter(wodID => !orderOf(unitOf(wodID)).blocked).map(wodID => [Number(kingdom), wodID]))
    test.each(listedTools)("in kingdom %i, tool %i that the workshop showed is still ordered, beside the 61 troop rows", async (kingdom, wodID) => {
        const { bups } = replay(rowsOf(kingdom, appOnly[kingdom]), { tools: [toolRow(wodID, 1, 1, idOf(kingdom), kingdom)] })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([wodID])
    })

    test.each([
        [601, "statusRecruitToolsResearchReplaced", {}],
        [2000, "statusRecruitToolsResearchLocked", {}],
        [604, "statusRecruitToolsNotOffered", { building: "barracks", level: "6" }],
        [75, "statusRecruitToolsNotOffered", { building: "barracks", level: "6" }],
        [664, "statusRecruitToolsPalaceLocked", {}],
        [472, "statusRecruitToolsNotOrderable", {}],
    ])("a row of %i in kingdom 0 says why it is skipped: %s", async (wodID, reasonKey, params) => {
        const { bups, status, warns } = replay(rowsOf(0, [wodID]))
        await settle()
        expect(bups()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey, params: { item: unitOf(wodID).type, ...params } })
        expect(en[reasonKey]).toEqual(expect.any(String))
        if (reasonKey != "statusRecruitToolsNotOrderable")
            expect(warns).toContain("recruitCantMake")
    })

    test("with the Great Empire palace in a castle of kingdom 0, kingdom 0 orders the Kingsguard and kingdom 1 still does not", async () => {
        const PALACE = buildingItems.find(b => b.name == "Palace").wodID
        const { bups } = replay([...rowsOf(0, [664]), ...rowsOf(1, [664])], { added: { 0: [PALACE] } })
        await settle()
        expect(bups().map(p => [p.SID, p.WID])).toEqual([[0, 664]])
    })

    test("before the game lists the account's research, a troop research decides waits, and is ordered once it does", async () => {
        const started = replay(rowsOf(0, [628]), { loggedIn: false })
        await settle()
        expect(started.bups()).toEqual([])
        expect(started.status()).toMatchObject({ reasonKey: "statusRecruitToolsResearchUnknown", params: { item: "Elitespeerman" } })
        started.bot.xtHandler.emit("rei", { BR: research }, 0)
        started.bot.xtHandler.emit("skl", { SIDS: skills }, 0)
        await vi.advanceTimersByTimeAsync(30 * MINUTE)
        expect(started.bups().map(p => p.WID)).toEqual([628])
    })

    test("a troop no research decides is ordered before the game lists the research", async () => {
        const { bups } = replay(rowsOf(0, [606]), { loggedIn: false })
        await settle()
        expect(bups().map(p => p.WID)).toEqual([606])
    })
})

test("with no rows it says so and asks nothing of the game", async () => {
    const { bot, status } = run()
    await settle()
    expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsNoTargets" })
    expect(bot.sent).toEqual([])
})

describe("what the game's refusals mean", () => {
    test.each([
        [10, "statusRecruitToolsNoResources"],
        [55, "statusRecruitToolsNoResources"],
        [11, "statusRecruitToolsRefused"],
        [63, "statusRecruitToolsQueueFull"],
    ])("code %i reads as %s", async (code, reasonKey) => {
        const { status } = run({ options: { troopTargets: [unitRow(HALBERD)] }, refuse: () => code })
        await settle()
        expect(status()).toMatchObject({ reasonKey })
    })

    test("too many at once halves the order at the next round, until the game takes it", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 100)] }, refuse: p => p.AMT > 30 ? 88 : 0 })
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(bups().slice(0, 4).map(p => p.AMT)).toEqual([100, 50, 25, 25])
    })

    test("too many tools at once halves the tool order the same way", async () => {
        const { bups } = run({ options: { toolStockTargets: [toolRow(LADDER, 10_000, 80)] }, refuse: p => p.AMT > 30 ? 240 : 0 })
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(bups().slice(0, 3).map(p => p.AMT)).toEqual([80, 40, 20])
    })

    test("soldiers are never ordered past what one barracks slot takes at its level", async () => {
        const buildingItems = [{ wodID: 900, name: "Barracks", group: "Building", level: "10", stackSize: "110" }]
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, 500)] }, world: [castle(10, { buildings: [900], items: {} })], buildingItems })
        await settle()
        expect(bups().map(p => p.AMT)).toEqual([110, 110, 110])
    })

    describe("the barracks slot, counting build items", () => {
        const BARRACKS = 901, SECOND_BARRACKS = 902, FARM = 903, CAPTURED_BARRACKS = 1741
        const groups = "1,2,2001"
        const buildingItems = [
            { wodID: BARRACKS, name: "Barracks", group: "Building", level: "10", stackSize: "150", constructionItemGroupIDs: groups },
            { wodID: SECOND_BARRACKS, name: "Barracks", group: "Building", level: "10", stackSize: "150", constructionItemGroupIDs: groups },
            { wodID: FARM, name: "Farm", group: "Building", level: "10", constructionItemGroupIDs: "5" },
            { wodID: CAPTURED_BARRACKS, name: "Barracks", group: "Building", level: "6", stackSize: "90", constructionItemGroupIDs: groups },
        ]
        const barracksStack = (constructionItemID, stackSize) => ({ constructionItemID: String(constructionItemID), name: "barracksStacks", constructionItemGroupID: "2", stackSize: String(stackSize) })
        const constructionItems = [
            barracksStack(11, 16), barracksStack(12, 32), barracksStack(13, 48), barracksStack(14, 80),
            { constructionItemID: "30160", name: "elvenFarm", constructionItemGroupID: "3016", stackSize: "40" },
        ]
        const LEGENDARY = 14, ELVEN = 30160
        const ordered = async (world, batch = 500, extra = {}) => {
            const { bups } = run({ options: { troopTargets: [unitRow(HALBERD, batch)] }, world, buildingItems, constructionItems, ...extra })
            await vi.advanceTimersByTimeAsync(6 * 60 * MINUTE)
            return bups().map(p => p.AMT)
        }

        test("a barracks with no build item fitted takes its own stackSize", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS], items: {} })])).slice(0, 3)).toEqual([150, 150, 150])
        })

        test("a legendary troop build item fitted in the barracks adds its 80", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS], items: { 1: [LEGENDARY] } })])).slice(0, 3)).toEqual([230, 230, 230])
        })

        test("every build item fitted in the barracks adds up", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS], items: { 1: [11, 12] } })])).slice(0, 3)).toEqual([198, 198, 198])
        })

        test("an item fitted in another building adds nothing", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS, FARM], items: { 2: [LEGENDARY] } })])).slice(0, 3)).toEqual([150, 150, 150])
        })

        test("an item whose group the barracks does not accept adds nothing", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS], items: { 1: [ELVEN] } })])).slice(0, 3)).toEqual([150, 150, 150])
        })

        test("with two barracks the better slot counts", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS, SECOND_BARRACKS], items: { 2: [LEGENDARY] } })])).slice(0, 3)).toEqual([230, 230, 230])
        })

        test("an order never exceeds the player's own batch", async () => {
            expect((await ordered([castle(10, { buildings: [BARRACKS], items: { 1: [LEGENDARY] } })], 200)).slice(0, 3)).toEqual([200, 200, 200])
        })

        test("a join that carries no build items holds a batch of 500 to the building's own stackSize from the first order", async () => {
            const refuse = p => p.AMT > 150 ? 88 : 0
            const amounts = await ordered([castle(10, { buildings: [BARRACKS] })], 500, { refuse })
            expect(amounts.slice(0, 3)).toEqual([150, 150, 150])
        })

        test("a join that carries no build items orders at most the building's own stackSize, and is never refused for it", async () => {
            const refuse = p => p.AMT > 150 ? 88 : 0
            const amounts = await ordered([castle(10, { buildings: [BARRACKS] })], 230, { refuse })
            expect(amounts.slice(0, 3)).toEqual([150, 150, 150])
        })

        test("the captured join reads the barracks at 90 with no build item", async () => {
            const world = [castle(10, { buildings: [CAPTURED_BARRACKS], gca: { BD: capturedBarracks.BD, CI: capturedBarracks.CI, scl: { OIDL: [] } } })]
            expect((await ordered(world, 500)).slice(0, 3)).toEqual([90, 90, 90])
        })

        test("the captured join with a legendary item added under the barracks' object id reads 170", async () => {
            const CI = [...capturedBarracks.CI, { OID: 13, CIL: [{ CID: LEGENDARY, S: 0 }] }]
            const world = [castle(10, { buildings: [CAPTURED_BARRACKS], gca: { BD: capturedBarracks.BD, CI, scl: { OIDL: [] } } })]
            expect((await ordered(world, 500)).slice(0, 3)).toEqual([170, 170, 170])
        })
    })

    test("a unit the account can't make yet is asked for once, then left out with the reason shown", async () => {
        const { bups, status, warns } = run({ options: { troopTargets: [unitRow(HALBERD)] }, refuse: () => 87 })
        await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE)
        expect(bups()).toHaveLength(1)
        expect(status()).toMatchObject({ reasonKey: "statusRecruitToolsLevelLocked", params: { item: "Elitehalberd" } })
        expect(warns.filter(key => key == "recruitToolsLevelLocked")).toHaveLength(1)
    })

    test("a row the game keeps refusing is asked 1, 2, then 4 rounds apart, and at least once an hour", async () => {
        const { bupAt } = run({ options: { troopTargets: [unitRow(HALBERD)] }, refuse: () => 1 })
        await vi.advanceTimersByTimeAsync(6 * 60 * MINUTE)
        const gaps = bupAt().slice(1).map((at, i) => at - bupAt()[i])
        expect(gaps[0]).toBeGreaterThanOrEqual(15 * MINUTE)
        expect(gaps[1]).toBeGreaterThanOrEqual(30 * MINUTE)
        expect(gaps[2]).toBeGreaterThanOrEqual(60 * MINUTE)
        expect(Math.max(...gaps)).toBeLessThanOrEqual(80 * MINUTE)
    })

    test("a refused row doesn't hold up another row of the same castle", async () => {
        const { bups } = run({
            options: { troopTargets: [unitRow(HALBERD, 100), unitRow(2000, 1)] },
            refuse: p => p.WID == HALBERD ? 1 : 0,
        })
        await vi.advanceTimersByTimeAsync(2 * 60 * MINUTE)
        expect(bups().filter(p => p.WID == 2000).length).toBeGreaterThan(bups().filter(p => p.WID == HALBERD).length)
    })
})

describe("alliance help", () => {
    const inAlliance = bot => { bot.playerInfo.alliance = { id: 5 } }
    const ahrs = bot => bot.sent.filter(([cmd]) => cmd == "ahr").map(([, p]) => p)

    test("asks for help with the barracks after ordering a batch of soldiers, from inside the castle", async () => {
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true } })
        inAlliance(bot)
        await settle()
        expect(ahrs(bot)).toEqual([{ ID: 0, T: 6 }])
        const sent = bot.sent.map(([cmd]) => cmd)
        expect(sent.lastIndexOf("bup")).toBeLessThan(sent.indexOf("ahr"))
    })

    test("asks nothing when the option is off", async () => {
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD)] } })
        inAlliance(bot)
        await settle()
        expect(ahrs(bot)).toEqual([])
    })

    test.each([
        ["fewer than 5 soldiers", { TUA: 4 }],
        ["a batch that had help", { RAH: true }],
        ["a batch with a minute or less to go", { RCT: 60 }],
    ])("never asks for %s", async (_name, fields) => {
        const onBup = (c, p) => ({ spl: { ...splOf(c, p.LID), PS: { ...splOf(c, p.LID).PS, ...fields } } })
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true }, onBup })
        inAlliance(bot)
        await settle()
        expect(ahrs(bot)).toEqual([])
    })

    test("asks for a waiting batch with no help when the batch in production had help", async () => {
        const onBup = (c, p) => ({ spl: { ...splOf(c, p.LID), PS: { ...splOf(c, p.LID).PS, RAH: true }, QS: [{ P: { WID: HALBERD, TUA: 50, PID: 2, RAH: false } }] } })
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true }, onBup })
        inAlliance(bot)
        await settle()
        expect(ahrs(bot)).toEqual([{ ID: 0, T: 6 }])
    })

    test("never asks again while its request is open, though every look shows the batch", async () => {
        const { bot } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true } })
        inAlliance(bot)
        await vi.advanceTimersByTimeAsync(50 * MINUTE)
        expect(bot.sent.filter(([cmd]) => cmd == "jca").length).toBeGreaterThan(2)
        expect(ahrs(bot)).toHaveLength(1)
    })

    test("after a refusal, the castle waits an hour before asking again", async () => {
        const { bot, warns } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true }, onAhr: () => 114, joinLists: true })
        inAlliance(bot)
        await vi.advanceTimersByTimeAsync(50 * MINUTE)
        expect(ahrs(bot)).toHaveLength(1)
        expect(warns).toContain("allianceHelpRefused")
        await vi.advanceTimersByTimeAsync(30 * MINUTE)
        expect(ahrs(bot)).toHaveLength(2)
    })

    test("a batch the castle's join shows is asked for too, and a dry run only logs the ask", async () => {
        const world = [castle(10, { queues: { 0: [[HALBERD, 50]] } })]
        const { bot, logs } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true, dryRunOrders: true }, world, joinLists: true })
        inAlliance(bot)
        await settle()
        expect(ahrs(bot)).toEqual([])
        expect(logs.find(line => line[0] == "dryRunAhr")).toEqual(["dryRunAhr", JSON.stringify({ ID: 0, T: 6 })])
    })
})

describe("a castle whose gates Auto Station paid to open", () => {
    const gatesPaid = paid => require("../openGate.js").setGatesPaidFor({ kingdomID: 0, id: 10 }, paid)

    test("gets no soldiers and no help while that attack is on its way, says so, and gets them once it is over", async () => {
        const world = [castle(10, { queues: { 0: [[HALBERD, 50]] } })]
        const { bot, bups, status, logs } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true }, world, joinLists: true })
        bot.playerInfo.alliance = { id: 5 }
        gatesPaid(true)
        await settle()
        expect(bups()).toEqual([])
        expect(bot.sent.filter(([cmd]) => cmd == "ahr")).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsGatesOpen" })
        expect(logs).toContainEqual(["gatesOpenNoSoldiers", 0, 10])
        gatesPaid(false)
        await vi.advanceTimersByTimeAsync(30 * MINUTE)
        expect(bups().map(p => p.WID)).toContain(HALBERD)
    })

    test("gets no soldiers and no help when the gates are paid for while it waits to get into the castle", async () => {
        const world = [castle(10, { queues: { 0: [[HALBERD, 50]] } })]
        const { bot, bups, status } = run({ options: { troopTargets: [unitRow(HALBERD)], askAllianceHelp: true }, world, joinLists: true })
        bot.playerInfo.alliance = { id: 5 }
        bot.xtHandler.once("jaa", () => gatesPaid(true))
        await settle()
        gatesPaid(false)
        expect(bups()).toEqual([])
        expect(bot.sent.filter(([cmd]) => cmd == "ahr")).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusRecruitToolsGatesOpen" })
    })

    test("still gets its tools, which defend nothing", async () => {
        const { bups } = run({ options: { troopTargets: [unitRow(HALBERD)], toolStockTargets: [toolRow(LADDER, 100)] } })
        gatesPaid(true)
        await settle()
        expect(bups().map(p => p.WID)).toContain(LADDER)
        expect(bups().map(p => p.WID)).not.toContain(HALBERD)
    })
})
