import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus, PluginMemory } = require("../actions.json")
const { larderOf, pickDonor, spare } = require("../foodPlan.js")
const en = require("../locales/en.json")

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const MINUTE = 60_000, HOUR = 60 * MINUTE
const MAIN = { kingdom: 0, id: 10, type: 1 }, OUTPOST = { kingdom: 0, id: 11, type: 4 }
const SANDS = { kingdom: 1, id: 20, type: 12 }, ICE = { kingdom: 2, id: 30, type: 12 }, STORM = { kingdom: 4, id: 40, type: 12 }
/** A castle that eats `burn` food an hour, or grows some when it is negative. */
const place = (where, food, burn = 0, more = {}) => ({ ...where, food, burn, max: 200_000, wood: 0, carts: 1000, ...more })
const kingdoms = [{ kID: "0", resourceTravelTaxRate: "25" }, { kID: "1", resourceTravelTaxRate: "20" }, { kID: "2", resourceTravelTaxRate: "20" }]

/**
 * The plugin against a game whose castles eat as time passes. Carts land after `cartMs`, and a kingdom transfer after
 * 2 hours, or once skips have taken the time left. Its `RT` lists what arrives, after the loss, as captured on 2026-12-20.
 */
function run({ world, options = {}, onKgt = () => 0, onCrm = () => 0, dclAnswers = true, cartMs = 30 * MINUTE, skips = {}, pluginMemory }) {
    vi.useFakeTimers()
    const bot = fakeBot()
    bot.botConfig.pluginMemory = pluginMemory
    bot.botConfig.plugins.foodManager = { state: true, foodDryRun: false, ...options }
    bot.botConfig.plugins.skips = { "1Minute": true, "5Minute": true, "10Minute": true, "30Minute": true, "1Hour": true, "5Hour": true, "24Hour": true }
    const logs = [], reports = [], memory = {}, transfers = new Map()
    let ateAt = Date.now()
    const eat = () => {
        const hours = (Date.now() - ateAt) / HOUR
        ateAt = Date.now()
        for (const c of world)
            c.food = Math.min(c.max, Math.max(0, c.food - c.burn * hours))
    }
    const find = id => world.find(c => c.id == id)
    const add = (castle, n) => { eat(); castle.food = Math.min(castle.max, castle.food + n) }
    const reply = (cmd, body, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), 100)
    const production = c => ({ DF: 0, DFC: c.burn * 10, FCR: 100, MRF: c.max, MRW: 200_000 })
    const byKingdom = make => [...new Set(world.map(c => c.kingdom))].map(KID => ({ KID, AI: world.filter(c => c.kingdom == KID).map(make) }))
    const dcl = () => { eat(); return { C: byKingdom(c => ({ AID: c.id, F: c.food, W: c.wood, S: 0, gpa: production(c), AC: [] })) } }
    const kpi = () => ({ RT: [...transfers].map(([KID, t]) => ({ KID, RS: Math.ceil((t.at - Date.now()) / 1000), G: t.G })) })
    const land = KID => {
        const t = transfers.get(KID)
        clearTimeout(t.timer)
        transfers.delete(KID)
        t.G.filter(([code]) => code == "F").forEach(([, n]) => add(world.find(c => c.kingdom == KID && c.type != 4), n))
        bot.xtHandler.emit("kpi", kpi(), 0)
    }
    const depart = (KID, G, ms = 2 * HOUR) => transfers.set(KID, { at: Date.now() + ms, G, timer: setTimeout(() => land(KID), ms) })
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p, Date.now()])
        if (cmd == "dcl" && dclAnswers)
            reply("dcl", dcl())
        if (cmd == "jca") {
            const c = find(p.CID)
            reply("jaa", { KID: c.kingdom, grc: { KID: c.kingdom, AID: c.id, F: c.food, AC: [] }, gca: { BD: [] }, gpa: production(c) })
        }
        if (cmd == "cmi")
            reply("cmi", { C: world.map(c => ({ CID: c.id, KID: c.kingdom, TC: c.carts, AC: c.carts, F: c.food, AE: [] })) })
        if (cmd == "crm") {
            const code = onCrm(p)
            if (code != 0)
                return reply("crm", {}, code)
            const from = find(p.SID), to = world.find(c => c.x == p.TX && c.y == p.TY), n = p.G[0][1]
            add(from, -n)
            setTimeout(() => add(to, n), cartMs)
            reply("crm", { A: { M: { D: 0, SA: [1, from.x, from.y, from.id], TT: cartMs / 1000 }, MM: { C: Math.ceil(n / 100) } } })
        }
        if (cmd == "kgt") {
            const code = transfers.has(p.TKID) ? 99 : onKgt(p)
            if (code != 0)
                return reply("kgt", "", code)
            p.G.filter(([k]) => k == "F").forEach(([, n]) => add(find(p.SCID), -n))
            depart(p.TKID, p.G.map(([k, n]) => [k, Math.floor(n * (p.TKID == 0 ? 0.75 : 0.8))]))
            reply("kgt", { kpi: kpi() })
        }
        if (cmd == "msk") {
            const KID = Number(p.KID), t = transfers.get(KID)
            const left = t.at - Date.now() - { MS4: 30, MS5: 60 }[p.MST] * MINUTE
            clearTimeout(t.timer)
            if (left <= 0)
                land(KID)
            else
                Object.assign(t, { at: Date.now() + left, timer: setTimeout(() => land(KID), left) })
            reply("msk", { kpi: kpi() })
        }
    }
    world.forEach((c, i) => Object.assign(c, { x: 100 + i, y: 200 }))
    const parentPort = {
        postMessage: ([action, body]) => {
            if (action == PluginStatus)
                reports.push(body)
            if (action == PluginMemory)
                memory[body.key] = body.value
        },
        on() {},
    }
    vi.spyOn(console, "log").mockImplementation((...args) => void logs.push(args))
    vi.spyOn(console, "warn").mockImplementation((...args) => void logs.push(args))
    vi.spyOn(console, "debug").mockImplementation(() => {})
    loadModule("plugins/foodManager.js", { bot, parentPort, items: { kingdoms }, extra: { "./castleListRead.js": { watchCastleList() {} } } })
    Object.assign(require("../protocols.js").resources, { "30MinSkip": 0, "60MinSkip": 0, ...skips })
    bot.events.emit("load")
    bot.xtHandler.emit("gcl", { C: byKingdom(c => ({ AI: [c.type, c.x, c.y, c.id, 7, 0, 0, 0, 0, 0, `Castle${c.id}`] })) }, 0)
    bot.xtHandler.emit("dcl", dcl(), 0)
    const sentOf = cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p)
    return {
        bot, world, logs, reports, memory, depart: (...args) => { depart(...args); bot.xtHandler.emit("kpi", kpi(), 0) },
        kgts: () => sentOf("kgt"), carts: () => sentOf("crm"), msks: () => sentOf("msk"), status: () => reports.at(-1),
    }
}
const after = ms => vi.advanceTimersByTimeAsync(ms)
const FIRST_LOOK = 6 * MINUTE
const rules = { hungryHours: 6, keep: 100_000, donorHours: 24, smallest: 5000, fill: true }
const larder = (food, burn, arrivals, now = 0) => larderOf({ food, kingdomID: 0, getProductionData: { FoodConsumptionRate: burn, foodConsumptionReductionPercentage: 1, deltaFood: 0, maxAmountFood: 200_000 } }, arrivals, now)

describe("the rules", () => {
    test("food that lands after the castle has run out doesn't count toward the hours left, and food that lands in time does", () => {
        expect(larder(2000, 1000, [{ amount: 8000, at: 1 * HOUR }]).hoursLeft).toBe(10)
        expect(larder(2000, 1000, [{ amount: 8000, at: 3 * HOUR }]).hoursLeft).toBe(2)
        expect(larder(2000, 1000, [{ amount: 8000, at: 3 * HOUR }]).room).toBe(190_000)
    })
    test("a castle that grows more than it eats never runs out", () => {
        expect(larder(0, -500).hoursLeft).toBe(Infinity)
    })
    test.each([
        ["the fixed amount", 150_000, 1000, 50_000],
        ["its own 24 hours when that is more", 150_000, 6000, 6000],
        ["everything when it holds less than it keeps", 90_000, 0, 0],
    ])("a donor keeps %s", (_name, food, burn, expected) => {
        expect(spare(larder(food, burn), rules)).toBe(expected)
    })
    test("a donor never keeps fewer hours than the hours a castle is sent food below", () => {
        expect(spare(larder(100_000, 1000), { ...rules, keep: 0, donorHours: 0, hungryHours: 48 })).toBe(52_000)
    })
    test("of two that can send as much, the one that doesn't lose food sends", () => {
        const [eats, grows] = [larder(200_000, 2000), larder(180_000, -10)]
        const hungry = larder(1000, 1000)
        expect(pickDonor(hungry, [eats, grows], rules, { limit: () => 20_000 })).toEqual({ from: grows.castle, amount: 20_000 })
    })
})

describe("Food manager", () => {
    test("a starving kingdom castle gets food from the castle with plenty, and the send covers what is lost on the way", async () => {
        const { kgts, carts, status, world } = run({ world: [place(MAIN, 190_000, -100), place(SANDS, 3000, 1000, { max: 50_000 })] })
        await after(FIRST_LOOK)
        expect(carts()).toEqual([])
        expect(kgts()).toHaveLength(1)
        expect(kgts()[0]).toMatchObject({ SCID: 10, SKID: 0, TKID: 1 })
        const [[code, amount]] = kgts()[0].G
        expect(code).toBe("F")
        expect(amount * 0.8).toBeGreaterThan(46_900)
        expect(amount * 0.8).toBeLessThan(47_300)
        expect(status()).toMatchObject({ state: "running", reasonKey: "statusFoodManagerSent", params: { amount } })
        await after(2 * HOUR)
        expect(world[1].food).toBeGreaterThan(40_000)
        expect(kgts()).toHaveLength(1)
    })

    test("castles that last long enough are left alone", async () => {
        const { kgts, carts, status } = run({ world: [place(MAIN, 190_000), place(SANDS, 100_000, 1000)] })
        await after(HOUR)
        expect([...kgts(), ...carts()]).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerFed" })
    })

    test("an outpost sends to its main castle by cart, once, and no transfer goes when that is enough", async () => {
        const { kgts, carts, memory } = run({ world: [place(MAIN, 4000, 1000), place(OUTPOST, 190_000), place(SANDS, 190_000)] })
        await after(FIRST_LOOK)
        expect(carts()).toEqual([expect.objectContaining({ SID: 11, TX: 100, TY: 200, G: [["F", 90_000]] })])
        expect(memory.carts).toEqual([expect.objectContaining({ to: "0:10", amount: 90_000 })])
        await after(2 * HOUR)
        expect(carts()).toHaveLength(1)
        expect(kgts()).toEqual([])
    })

    test("carts still on their way after a restart aren't sent again", async () => {
        vi.useFakeTimers()
        const { carts, kgts, status } = run({
            world: [place(MAIN, 4000, 1000), place(OUTPOST, 190_000)],
            pluginMemory: { foodManager: { carts: [{ to: "0:10", amount: 90_000, at: Date.now() + HOUR }] } },
        })
        await after(FIRST_LOOK)
        expect([...carts(), ...kgts()]).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerFed" })
    })

    test("an outpost never receives food, and Storm neither gives nor receives", async () => {
        const { kgts, carts, status } = run({ world: [place(MAIN, 50_000), place(OUTPOST, 100, 1000), place(STORM, 190_000), place({ ...STORM, id: 41 }, 10, 1000)] })
        await after(HOUR)
        expect([...kgts(), ...carts()]).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerFed" })
    })

    test("no castle can spare enough: nothing is sent and the status names the hungry castle", async () => {
        const { kgts, status } = run({ world: [place(MAIN, 101_000), place(SANDS, 100, 1000)] })
        await after(FIRST_LOOK)
        expect(kgts()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusFoodManagerNoDonor", params: { target: "Castle20" } })
    })

    test("the castle that runs out first is fed first when a donor can't feed both", async () => {
        const { kgts } = run({ world: [place(MAIN, 130_000), place(SANDS, 4000, 1000), place(ICE, 1000, 1000)] })
        await after(FIRST_LOOK)
        expect(kgts().map(p => p.TKID)).toEqual([2])
    })

    test("an unticked kingdom isn't fed", async () => {
        const { kgts } = run({ world: [place(MAIN, 190_000), place(SANDS, 100, 1000)], options: { feedBurningSands: false } })
        await after(HOUR)
        expect(kgts()).toEqual([])
    })

    test("without filling, it sends enough for twice the hours", async () => {
        const { kgts } = run({ world: [place(MAIN, 190_000), place(SANDS, 3000, 1000)], options: { fillReceiver: false } })
        await after(FIRST_LOOK)
        expect(kgts()[0].G[0][1] * 0.8).toBeGreaterThan(8900)
        expect(kgts()[0].G[0][1] * 0.8).toBeLessThan(9300)
    })

    test("a transfer that would land too late is skipped only as far as needed", async () => {
        const { msks, world } = run({ world: [place(MAIN, 190_000), place(SANDS, 1100, 1000)], skips: { "60MinSkip": 5, "30MinSkip": 5 } })
        await after(FIRST_LOOK + 10_000)
        expect(msks()).toEqual([{ MST: "MS5", KID: "1", TT: "2" }])
        await after(HOUR)
        expect(world[1].food).toBeGreaterThan(0)
    })

    test("no skip is spent when they are off, or when the transfer lands in time", async () => {
        const off = run({ world: [place(MAIN, 190_000), place(SANDS, 1100, 1000)], skips: { "60MinSkip": 5 }, options: { foodUseSkips: false } })
        await after(HOUR)
        expect(off.msks()).toEqual([])
        const inTime = run({ world: [place(MAIN, 190_000), place(SANDS, 5000, 1000)], skips: { "60MinSkip": 5 } })
        await after(HOUR)
        expect(inTime.kgts()).toHaveLength(1)
        expect(inTime.msks()).toEqual([])
    })

    test("while wood is on its way there, food waits, and tool supplies don't take the next transfer", async () => {
        const { kgts, status, depart, bot } = run({ world: [place(MAIN, 190_000, 0, { wood: 190_000 }), place(SANDS, 100, 1000)], options: { foodUseSkips: false } })
        depart(1, [["W", 5000]], FIRST_LOOK + 5 * MINUTE)
        await after(FIRST_LOOK)
        expect(kgts()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerSlotTaken" })
        await after(5 * MINUTE + 1000)
        const { supply } = require("../castleSupply.js")
        const { castles } = require("../protocols.js")
        supply("test", new Map([[castles.find(c => c.id == 20), { wood: 20_000 }]]))
        await after(15 * MINUTE)
        expect(kgts()[0].G[0][0]).toBe("F")
        expect(bot.sent.filter(([cmd]) => cmd == "kgt")).toHaveLength(1)
    })

    test("food on its way counts in full, as the game lists it after the loss", async () => {
        const { kgts, depart, status } = run({ world: [place(MAIN, 190_000), place(SANDS, 1500, 1000)] })
        depart(1, [["F", 5000]], HOUR)
        await after(FIRST_LOOK)
        expect(kgts()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerFed" })
    })

    test("after a refusal another castle sends at the next look", async () => {
        const { kgts, logs, status } = run({ world: [place(MAIN, 190_000), place(ICE, 150_000), place(SANDS, 100, 1000)], onKgt: p => p.SCID == 10 ? 5 : 0 })
        await after(FIRST_LOOK)
        expect(kgts().map(p => p.SCID)).toEqual([10])
        expect(logs).toContainEqual(["foodManagerRefused", "INVALID_OBJECT_ID", " ", expect.any(String)])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerRefused" })
        await after(16 * MINUTE)
        expect(kgts().map(p => p.SCID)).toEqual([10, 30])
    })

    test("a refused cart falls back to a transfer from another kingdom in the same look", async () => {
        const { carts, kgts } = run({ world: [place(MAIN, 100, 1000), place(OUTPOST, 190_000), place(SANDS, 190_000)], onCrm: () => 5 })
        await after(FIRST_LOOK + 10_000)
        expect(carts()).toHaveLength(1)
        expect(kgts()).toHaveLength(1)
    })

    test("when the castle list doesn't answer, nothing is sent on old figures", async () => {
        const { kgts, status } = run({ world: [place(MAIN, 190_000), place(SANDS, 100, 1000)], dclAnswers: false })
        await after(HOUR)
        expect(kgts()).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusFoodManagerNoAnswer" })
    })

    test("Log only is on until the player turns it off: it logs the send, and sends and skips nothing", async () => {
        const { bot, logs, status } = run({ world: [place(MAIN, 190_000), place(SANDS, 100, 1000)], options: { foodDryRun: undefined }, skips: { "60MinSkip": 5 } })
        await after(HOUR)
        expect(bot.sent.filter(([cmd]) => ["kgt", "crm", "msk"].includes(cmd))).toEqual([])
        expect(logs).toContainEqual(["dryRunKgt", expect.stringContaining('"TKID":1')])
        expect(status()).toMatchObject({ state: "running", reasonKey: "statusSendResourcesDryRun" })
    })
})

test("every setting has a label in the bot's catalog, and Log only starts on", () => {
    const { mod } = loadModule("plugins/foodManager.js", { mainThread: true })
    expect(mod.pluginOptions.filter(o => !en[o.key]).map(o => o.key)).toEqual([])
    expect(mod.pluginOptions.find(o => o.key == "foodDryRun").default).toBe(true)
    const source = readFileSync(new URL("../plugins/foodManager.js", import.meta.url), "utf8")
    const said = [...source.matchAll(/"((?:status|foodManager|sendResources|dryRun)[A-Z]\w+)"/g)].map(m => m[1])
    expect(said.filter(key => !en[key])).toEqual([])
})
