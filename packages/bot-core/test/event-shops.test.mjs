import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PluginCatalogEntry } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus, PluginMemory, BotAction } = require("../actions.json")
const realPlan = require("../eventShopPlan.js")
const en = require("../locales/en.json")

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const SAMURAI = 80
const COMMAND = { BT: 0, TID: SAMURAI, KID: 0, open: ["gbc"] }
const MONDAY_10 = Date.parse("2026-11-30T10:00:00Z")

const packages = [
    { packageID: "3301", costSamuraiToken: "100", maxBuyPerClick: "10" },
    { packageID: "3302", costSamuraiToken: "250" },
    { packageID: "3303", costSamuraiToken: "40" },
    { packageID: "3304", costSamuraiToken: "60" },
    { packageID: "3305", costSamuraiToken: "500" },
    { packageID: "3306", costSamuraiToken: "200", unitID: "215", unitAmount: "100" },
    { packageID: "3204", costKhanTablet: "1", amountC1: "150" },
]
const units = [{ wodID: 215, type: "Samurai" }]
const LIST = [3301, 3302, 3303, 3304, 3305].map(p => ({ shopPackage: p, shopMost: 2 }))

const SAMURAI_SHOP = { plugin: "eventShopSamurai", event: SAMURAI, currency: "samuraiToken" }
const confirmed = () => ({ ...realPlan, SHOPS: { ...realPlan.SHOPS, samurai: { ...realPlan.SHOPS.samurai, command: COMMAND } } })

function run({ options = {}, now = MONDAY_10 - HOUR, tokens = 100_000, onBuy = () => 0, eventDays = 30, plan = realPlan, live, kept, held = {}, shop = SAMURAI_SHOP } = {}) {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const bot = fakeBot()
    const ctl = { stopped: false }
    bot.stopping = () => ctl.stopped
    bot.botConfig.plugins[shop.plugin] = { state: true, ...options }
    if (kept)
        bot.botConfig.pluginMemory = { [shop.plugin]: kept }
    const reports = [], logs = [], memory = {}, actions = [], raw = [], owners = []
    const reply = (cmd, body, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), 100)
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        raw.push([cmd, params])
        owners.push([cmd, require("../requestOwner.js").currentOwner()])
        if (cmd == "jca")
            reply("jaa", { KID: p.KID, grc: { KID: p.KID, AID: p.CID }, gca: { BD: [], scl: { OIDL: [] } }, gpa: {} })
        if (cmd == "gbc")
            reply("gbc", {})
        if (cmd == "sbp")
            reply("sbp", {}, onBuy(p))
        if (cmd == "dcl")
            reply("dcl", { C: [{ KID: 0, AI: [{ AID: 10, AC: Object.entries(held).map(([wod, n]) => [Number(wod), n]) }] }] })
    }
    const parentPort = {
        postMessage: ([type, body]) => {
            if (type == PluginStatus)
                reports.push(body)
            if (type == PluginMemory)
                memory[body.key] = body.value
            if (type == BotAction)
                actions.push({ ...body, nextLogIndex: logs.length })
        },
        on() {},
    }
    for (const level of ["log", "warn"])
        vi.spyOn(console, level).mockImplementation((...args) => logs.push(args))
    vi.spyOn(console, "debug").mockImplementation(() => {})
    loadModule(`plugins/${shop.plugin}.js`, { bot, parentPort, items: { packages, units }, extra: { "./eventShopPlan.js": plan } })
    const protocols = require("../protocols.js")
    bot.events.emit("load")
    bot.xtHandler.emit("gcl", { C: [{ KID: 0, AI: [{ AI: [1, 110, 100, 10, 7, 0, 0, 0, 0, 0, "Keep"] }] }] }, 0)
    bot.xtHandler.emit("sce", [[301, tokens]], 0)
    protocols.resources[shop.currency] = tokens
    const opened = Date.now()
    const open = () => bot.xtHandler.emit("sei", { E: [{ EID: shop.event, RS: Math.round(eventDays * 86_400 - (Date.now() - opened) / 1000), ...live }] }, 0)
    const close = () => bot.xtHandler.emit("sei", { E: [] }, 0)
    open()
    const sentOf = cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p)
    const feed = () => actions.map(({ nextLogIndex, ...action }) => ({ ...action, line: logs[nextLogIndex]?.[0] }))
    return { bot, ctl, raw, owners, open, close, buys: () => sentOf("sbp"), opens: () => sentOf("gbc"), status: () => reports.at(-1), logs, memory, feed }
}

const weekly = (more = {}) => ({ shopRule: 3, shopDay: 0, shopHour: 10, shopPackages: LIST, shopLogOnly: false, ...more })
const sbp = (PID, AMT) => ({ PID, BT: 0, TID: SAMURAI, AMT, KID: 0, AID: -1, PC2: -1, BA: 0, PWR: 0, _PO: -1 })

describe("the catalog entries", () => {
    test.each(["eventShopBlacksmith", "eventShopNomadKhan", "eventShopSamurai"])("%s is accepted by the API with Log only on by default and the same options as the other shops", name => {
        const { mod } = loadModule(`plugins/${name}.js`, { mainThread: true })
        expect(PluginCatalogEntry.safeParse({ key: name, force: false, hidden: false, options: mod.pluginOptions }).error).toBeUndefined()
        expect(mod.pluginOptions).toEqual(realPlan.optionDefs())
        expect(mod.pluginOptions.find(o => o.key == "shopLogOnly").default).toBe(true)
    })

    test("every option, choice, status and log key is in en.json", () => {
        const defs = realPlan.optionDefs()
        const keys = defs.flatMap(o => [o.key, ...o.selection ?? [], ...(o.columns ?? []).map(c => c.key)])
        for (const plugin of ["eventShopBlacksmith", "eventShopNomadKhan", "eventShopSamurai"])
            keys.push(plugin, `${plugin}.description`)
        for (const word of ["Starting", "NoList", "NotOpen", "Waiting", "LogOnly", "Bought", "Nothing", "Unconfirmed"])
            keys.push(`statusEventShops${word}`)
        for (const word of ["Unknown", "SoldOut", "NotListed", "Unpriced", "NoBalance", "Floor", "Cap"])
            keys.push(`eventShopsSkip${word}`)
        for (const word of ["LogOnly", "Bought", "Refused", "Unconfirmed", "NoCastle", "PassDone", "RefillNoTroops"])
            keys.push(`eventShops${word}`)
        for (const key of keys)
            expect(en[key], key).toEqual(expect.any(String))
    })
})

describe("the weekly schedule", () => {
    test("with Monday 10:00 set, buys the list once on Monday and not again until the next Monday", async () => {
        const { buys, opens, owners } = run({ options: weekly(), plan: confirmed() })
        await vi.advanceTimersByTimeAsync(HOUR - 20 * MINUTE)
        expect(buys()).toEqual([])
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(buys()).toEqual([sbp(3301, 2), sbp(3302, 2), sbp(3303, 2), sbp(3304, 2), sbp(3305, 2)])
        expect(opens()).toHaveLength(1)
        const own = owners.filter(([cmd]) => ["jca", "gbc", "sbp"].includes(cmd))
        expect(own, "joining, opening and buying are put down to the plugin").toEqual([["jca", "eventShopSamurai"], ["gbc", "eventShopSamurai"], ...Array(5).fill(["sbp", "eventShopSamurai"])])
        await vi.advanceTimersByTimeAsync(6 * DAY)
        expect(buys()).toHaveLength(5)
        await vi.advanceTimersByTimeAsync(DAY)
        expect(buys()).toHaveLength(10)
    })

    test("a pass opens the shop once and sends each order, byte for byte as before the shop table", async () => {
        const { raw } = run({ options: weekly({ shopPackages: [{ shopPackage: 3301, shopMost: 2 }, { shopPackage: 3303, shopMost: 1 }] }), plan: confirmed() })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(raw.filter(([cmd]) => ["gbc", "sbp"].includes(cmd))).toEqual([
            ["gbc", '{"CID":10,"KID":0}'],
            ["sbp", '{"PID":3301,"BT":0,"TID":80,"AMT":2,"KID":0,"AID":-1,"PC2":-1,"BA":0,"PWR":0,"_PO":-1}'],
            ["sbp", '{"PID":3303,"BT":0,"TID":80,"AMT":1,"KID":0,"AID":-1,"PC2":-1,"BA":0,"PWR":0,"_PO":-1}'],
        ])
    })

    test("a restart in the same week doesn't buy again, because the pass is kept in the plugin's memory", async () => {
        const first = run({ options: weekly(), plan: confirmed() })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(first.buys()).toHaveLength(5)
        const again = run({ options: weekly(), plan: confirmed(), now: MONDAY_10 + 3 * HOUR, kept: { ledger: first.memory.ledger } })
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(again.buys()).toEqual([])
    })
})

describe("the live map's feed", () => {
    const bought = (amount, cost, more = {}) => ({ kind: "bought", tag: "eventShops", at: expect.any(Number), dryRun: false, shop: "eventShop", plugin: "eventShopSamurai", item: null, amount, cost, line: "eventShopsBought", ...more })

    test("hears of each package the game sold, with how many and what it cost, just before its log line", async () => {
        const { feed } = run({ options: weekly(), plan: confirmed(), onBuy: p => p.PID == 3302 ? 2 : 0 })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(feed()).toEqual([bought(2, 200)])
    })

    test("hears of what Log only would buy, marked as only logged", async () => {
        const { feed } = run({ options: weekly({ shopLogOnly: true }), plan: confirmed() })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(feed()).toEqual([200, 500, 80, 120, 1000].map(cost => bought(2, cost, { dryRun: true, line: "eventShopsLogOnly" })))
    })
})

describe("a pass the bot didn't finish", () => {
    test("is kept package by package, so a restart in the same week doesn't buy the list again", async () => {
        const first = run({ options: weekly(), plan: confirmed(), onBuy: () => { first.ctl.stopped = true; return 0 } })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(first.buys()).toHaveLength(1)
        const again = run({ options: weekly(), plan: confirmed(), now: MONDAY_10 + 3 * HOUR, kept: first.memory })
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(again.buys()).toEqual([])
    })

    test("keeps what it spent toward the cap too", async () => {
        const first = run({ options: { shopRule: 4, shopCap: 400, shopPackages: LIST, shopLogOnly: false }, plan: confirmed(), onBuy: () => { first.ctl.stopped = true; return 0 } })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(first.memory.ledger.spent).toBe(200)
    })
})

describe("options changed while the bot runs", () => {
    const now = MONDAY_10 - HOUR
    const change = (bot, more) => {
        Object.assign(bot.botConfig.plugins.eventShopSamurai, more)
        bot.events.emit("configModified")
    }

    test("turning Log only on before the pass stops it from buying", async () => {
        const { bot, buys, logs } = run({ options: weekly(), plan: confirmed(), now })
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        change(bot, { shopLogOnly: true })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toEqual([])
        expect(logs.some(([key]) => key == "eventShopsLogOnly")).toBe(true)
    })

    test("turning Log only on in the middle of a pass stops the rest of it", async () => {
        const run1 = run({ options: weekly(), plan: confirmed(), now, onBuy: () => { change(run1.bot, { shopLogOnly: true }); return 0 } })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(run1.buys()).toHaveLength(1)
    })

    test("a new list and a new cap apply to the next pass", async () => {
        const { bot, buys } = run({ options: weekly({ shopCap: 400 }), plan: confirmed(), now })
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        change(bot, { shopCap: 200, shopPackages: [{ shopPackage: 3304, shopMost: 5 }, { shopPackage: 3301, shopMost: 5 }] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toEqual([sbp(3304, 3)])
    })
})

describe("the spend cap without the event's time left", () => {
    test("isn't reset by a restart an hour later, because the guessed end stays the same", async () => {
        const options = { shopRule: 4, shopCap: 400, shopPackages: LIST, shopLogOnly: false }
        const first = run({ options, plan: confirmed(), live: { RS: undefined } })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(first.buys()).toHaveLength(3)
        const again = run({ options, plan: confirmed(), now: Date.now() + HOUR, live: { RS: undefined }, kept: first.memory })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(again.buys()).toEqual([])
    })

    test("a later event under the same id starts a fresh ledger", async () => {
        const options = { shopRule: 4, shopCap: 400, shopPackages: LIST, shopLogOnly: false }
        const first = run({ options, plan: confirmed(), live: { RS: undefined } })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        const again = run({ options, plan: confirmed(), now: Date.now() + 8 * DAY, live: { RS: undefined }, kept: first.memory })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(again.buys()).toHaveLength(3)
    })
})

describe("the other launch rules", () => {
    test("once when the event starts: one pass when it opens, not again for the same event", async () => {
        const { buys, open, close } = run({ options: { shopRule: 0, shopPackages: LIST, shopLogOnly: false }, plan: confirmed() })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toHaveLength(5)
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toHaveLength(5)
        close()
        open()
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toHaveLength(5)
    })

    test("minutes before the event ends: nothing early, one pass inside the window", async () => {
        const { buys } = run({ options: { shopRule: 1, shopMinutesBefore: 60, shopPackages: LIST, shopLogOnly: false }, plan: confirmed(), eventDays: 0.1 })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toEqual([])
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toHaveLength(5)
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toHaveLength(5)
    })

    test("when the currency reaches an amount: waits below it, buys once at it", async () => {
        const { buys, bot } = run({ options: { shopRule: 2, shopCurrencyAt: 5000, shopPackages: LIST, shopLogOnly: false }, plan: confirmed(), tokens: 1000 })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toEqual([])
        require("../protocols.js").resources.samuraiToken = 6000
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toHaveLength(5)
        expect(bot.sent.filter(([c]) => c == "sbp")).toHaveLength(5)
    })

    test("by hand: one pass each time the bot starts, never on its own again", async () => {
        const { buys } = run({ options: { shopRule: 4, shopPackages: LIST, shopLogOnly: false }, plan: confirmed() })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toHaveLength(5)
        await vi.advanceTimersByTimeAsync(3 * DAY)
        expect(buys()).toHaveLength(5)
    })

    test("waits while the shop's event isn't running and says so", async () => {
        const { buys, close, status } = run({ options: { shopRule: 4, shopPackages: LIST, shopLogOnly: false }, plan: confirmed() })
        close()
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(buys()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusEventShopsNotOpen" })
    })
})

describe("the floor, the cap and a sold-out package", () => {
    const now = MONDAY_10 - HOUR
    test("the pass stops at the currency floor", async () => {
        const { buys } = run({ options: weekly({ shopFloor: 600 }), plan: confirmed(), tokens: 1000, now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toEqual([sbp(3301, 2), sbp(3303, 2), sbp(3304, 2)])
    })

    test("nothing more is bought once the spend cap for the event is reached", async () => {
        const { buys } = run({ options: weekly({ shopCap: 400 }), plan: confirmed(), now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toEqual([sbp(3301, 2), sbp(3303, 2), sbp(3304, 2)])
        await vi.advanceTimersByTimeAsync(7 * DAY)
        expect(buys()).toHaveLength(3)
    })

    test("a package the game says is sold out is skipped and the next one bought", async () => {
        const { buys, logs } = run({ options: weekly(), plan: confirmed(), now, onBuy: p => p.PID == 3302 ? 237 : 0 })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys().map(p => p.PID)).toEqual([3301, 3302, 3303, 3304, 3305])
        expect(logs.some(([key]) => key == "eventShopsRefused")).toBe(true)
    })

    test("a package missing from the shop's own list is skipped", async () => {
        const { buys, logs } = run({ options: weekly(), plan: confirmed(), now, live: { PIDS: [3301, 3303] } })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys().map(p => p.PID)).toEqual([3301, 3303])
        expect(logs.filter(([key]) => key == "eventShopsSkipNotListed").map(([, pid]) => pid)).toEqual([3302, 3304, 3305])
    })

    test("an unreadable refusal ends the pass instead of trying the rest", async () => {
        const { buys } = run({ options: weekly(), plan: confirmed(), now, onBuy: () => 999 })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toHaveLength(1)
    })
})

describe("the Nomad and Khan shop, whose command is confirmed", () => {
    const buy = require("./fixtures/protocol/shops-20270102.json").nomad_khan_buy_khan_tablet_tab
    const khan = options => run({
        options: { shopRule: 0, shopPackages: [{ shopPackage: 3204, shopMost: 1 }], ...options }, shop: { plugin: "eventShopNomadKhan", event: 94, currency: "khanTablet" }, tokens: 514_633,
    })

    test("with Log only off, the plugin sends the captured purchase, byte for byte", async () => {
        const { raw } = khan({ shopLogOnly: false })
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(raw.filter(([cmd]) => cmd == "sbp")).toEqual([["sbp", JSON.stringify(buy.send.payload)]])
    })

    test("with Log only never saved, it still sends nothing", async () => {
        const { bot, logs } = khan({})
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(bot.sent.filter(([cmd]) => ["sbp", "gbc"].includes(cmd))).toEqual([])
        expect(logs.find(([key]) => key == "eventShopsLogOnly")[1]).toBe(JSON.stringify(buy.send.payload))
    })
})

describe("Log only and the unconfirmed commands", () => {
    const now = MONDAY_10 - HOUR

    test("Log only is on when the option was never saved, and it sends nothing, not even to open the shop", async () => {
        const { bot, logs, status } = run({ options: { shopRule: 3, shopPackages: LIST }, plan: confirmed(), now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(bot.sent.filter(([cmd]) => ["sbp", "gbc"].includes(cmd))).toEqual([])
        expect(logs.filter(([key]) => key == "eventShopsLogOnly").map(([, order]) => JSON.parse(order).PID)).toEqual([3301, 3302, 3303, 3304, 3305])
        expect(status()).toMatchObject({ reasonKey: "statusEventShopsLogOnly", params: { count: 5 } })
    })

    test("the dry run lists what it would buy: the whole order when the command is known, the package and count when it isn't", async () => {
        const known = run({ options: weekly({ shopLogOnly: true, shopPackages: [{ shopPackage: 3301, shopMost: 3 }] }), plan: confirmed(), now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(known.logs.find(([key]) => key == "eventShopsLogOnly")[1]).toBe(JSON.stringify(sbp(3301, 3)))
        const unknown = run({ options: weekly({ shopLogOnly: true, shopPackages: [{ shopPackage: 3301, shopMost: 3 }] }), now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(JSON.parse(unknown.logs.find(([key]) => key == "eventShopsLogOnly")[1])).toEqual({ PID: 3301, AMT: 3, cost: 300 })
    })

    test("a shop whose command isn't confirmed refuses a real send with a log line, once, and sends nothing", async () => {
        const { bot, logs, status, memory } = run({ options: weekly(), now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(bot.sent.filter(([cmd]) => ["sbp", "gbc"].includes(cmd))).toEqual([])
        expect(logs.filter(([key]) => key == "eventShopsUnconfirmed")).toEqual([["eventShopsUnconfirmed", "Samurai shop"]])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusEventShopsUnconfirmed" })
        expect(memory.ledger?.weeklySlot ?? 0).toBe(0)
    })

    test("a shop with no known price skips every package and buys nothing", async () => {
        const { buys, logs } = run({ options: weekly({ shopLogOnly: true }), plan: { ...realPlan, SHOPS: { ...realPlan.SHOPS, samurai: { ...realPlan.SHOPS.samurai, priceField: undefined, currency: undefined } } }, now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(buys()).toEqual([])
        expect(logs.filter(([key]) => key == "eventShopsSkipUnpriced")).toHaveLength(5)
    })

    test("with no packages listed, sends nothing and says so", async () => {
        const { bot, status } = run({ options: weekly({ shopPackages: [] }), plan: confirmed(), now })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(bot.sent.filter(([cmd]) => ["sbp", "gbc"].includes(cmd))).toEqual([])
        expect(status()).toMatchObject({ reasonKey: "statusEventShopsNoList" })
    })
})

describe("refill when low", () => {
    const refill = (more = {}, rows = [{ shopPackage: 3306, shopBelow: 500, shopPacks: 2 }]) => ({ shopRefills: rows, shopLogOnly: false, ...more })

    test("buys the row's packages when the main castle holds fewer of the troop inside than the amount, without waiting for the rule", async () => {
        const { buys } = run({ options: refill(), plan: confirmed(), held: { 215: 300 } })
        await vi.advanceTimersByTimeAsync(5 * MINUTE)
        expect(buys()).toEqual([sbp(3306, 2)])
    })

    test("buys nothing while the castle holds the amount or more", async () => {
        const { buys, status } = run({ options: refill(), plan: confirmed(), held: { 215: 500 } })
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        expect(buys()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusEventShopsWaiting" })
    })

    test("refills a package at most every 30 minutes, so troops that don't show up can't spend the currency in a loop", async () => {
        const { buys } = run({ options: refill(), plan: confirmed(), held: { 215: 0 } })
        await vi.advanceTimersByTimeAsync(5 * MINUTE)
        expect(buys()).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        expect(buys()).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        expect(buys()).toHaveLength(2)
    })

    test("a refill doesn't count as the list's weekly pass, which still buys at Monday 10:00", async () => {
        const { buys } = run({ options: weekly(refill()), plan: confirmed(), held: { 215: 0 } })
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        expect(buys()).toEqual([sbp(3306, 2)])
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(buys().filter(order => order.PID != 3306)).toEqual([sbp(3301, 2), sbp(3302, 2), sbp(3303, 2), sbp(3304, 2), sbp(3305, 2)])
    })

    test("shares the spend cap with the list", async () => {
        const { buys } = run({ options: refill({ shopCap: 300 }), plan: confirmed(), held: { 215: 0 } })
        await vi.advanceTimersByTimeAsync(5 * MINUTE)
        expect(buys()).toEqual([sbp(3306, 1)])
    })

    test("with Log only on, logs the refill and sends nothing", async () => {
        const { buys, logs, opens } = run({ options: refill({ shopLogOnly: true }), plan: confirmed(), held: { 215: 0 } })
        await vi.advanceTimersByTimeAsync(5 * MINUTE)
        expect(buys()).toEqual([])
        expect(opens()).toEqual([])
        expect(logs.filter(([key]) => key == "eventShopsLogOnly")).toHaveLength(1)
    })

    test("a package that holds no troop or tool is never refilled, and the log says so once", async () => {
        const { buys, logs } = run({ options: refill({}, [{ shopPackage: 3301, shopBelow: 500, shopPacks: 1 }]), plan: confirmed() })
        await vi.advanceTimersByTimeAsync(30 * MINUTE)
        expect(buys()).toEqual([])
        expect(logs.filter(([key]) => key == "eventShopsRefillNoTroops")).toEqual([["eventShopsRefillNoTroops", 3301]])
    })

    test("saved settings from before refills read the same: no refill rows, the same list and rule", () => {
        const saved = { shopRule: 3, shopDay: 0, shopHour: 10, shopPackages: LIST, shopCap: 5000, shopLogOnly: false }
        expect(realPlan.readSettings(saved)).toMatchObject({ rule: "weekly", cap: 5000, refills: [], list: LIST.map(r => ({ pid: r.shopPackage, most: 2 })) })
    })
})
