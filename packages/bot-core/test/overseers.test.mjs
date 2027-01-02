import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { OVERSEER_SERVICES, OverseersStatus, PluginCatalogEntry } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { StatusUser, PluginMemory, BotAction } = require("../actions.json")
const domain = require("../overseers.js")
const en = require("../locales/en.json")
const extension = require("./fixtures/protocol/shops-20261209.json").kings_market_extend_food_overseer
const { sale } = require("./fixtures/protocol/free-rewards-20270102.json")
const { hire_marauder: marauder } = require("./fixtures/protocol/shops-20270102.json")
const { SERVICES } = require("../shopTable.js")

afterEach(() => vi.useRealTimers())

const HOUR = 3600
const MINUTE = 60_000
const NOW = Date.parse("2031-02-03T10:00:00Z")

const setting = (over = {}) => ({ id: "food", auto: true, belowHours: 6, maxPrice: 0, ...over })
const settings = (over = {}) => ({ master: true, logOnly: false, dailyRubies: 5000, keepRubies: 50_000, ...over })
const offer = (over = {}) => ({ price: 600, seconds: 7 * 24 * HOUR, discount: null, ...over })
const decide = (over = {}) => domain.decide({
    setting: setting(), settings: settings(), state: { active: true, secondsLeft: 2 * HOUR }, offer: offer(), rubies: 200_000, spent: 0, ...over,
})

describe("the decision for one service", () => {
    test("a running service under its threshold is bought", () => {
        expect(decide()).toEqual({ action: "buy", price: 600, seconds: 7 * 24 * HOUR, discount: null })
    })

    test("a service over its threshold is not due", () => {
        expect(decide({ state: { active: true, secondsLeft: 10 * HOUR } })).toEqual({ action: "skip", reason: "notDue" })
    })

    test("a service that has run out is due at any threshold, and a threshold of 0 waits for that", () => {
        expect(decide({ state: { active: false, secondsLeft: 0 } }).action).toBe("buy")
        expect(decide({ setting: setting({ belowHours: 0 }), state: { active: true, secondsLeft: 60 } })).toEqual({ action: "skip", reason: "notDue" })
        expect(decide({ setting: setting({ belowHours: 0 }), state: { active: false, secondsLeft: 0 } }).action).toBe("buy")
    })

    test("a state the game did not give, or a running service with no time left read, is never guessed", () => {
        expect(decide({ state: undefined })).toEqual({ action: "skip", reason: "stateUnknown" })
        expect(decide({ state: { active: true, secondsLeft: null } })).toEqual({ action: "skip", reason: "stateUnknown" })
        expect(decide({ state: { active: null, secondsLeft: null } })).toEqual({ action: "skip", reason: "stateUnknown" })
    })

    test("an offer that is missing or has no price is skipped", () => {
        expect(decide({ offer: undefined })).toEqual({ action: "skip", reason: "offerMissing" })
        expect(decide({ offer: offer({ price: 0 }) })).toEqual({ action: "skip", reason: "offerMissing" })
        expect(decide({ offer: offer({ price: Number.NaN }) })).toEqual({ action: "skip", reason: "offerMissing" })
    })

    test("a price above the service's cap is skipped, and no cap means no limit", () => {
        expect(decide({ setting: setting({ maxPrice: 599 }) })).toEqual({ action: "skip", reason: "overCap", price: 600 })
        expect(decide({ setting: setting({ maxPrice: 600 }) }).action).toBe("buy")
        expect(decide({ setting: setting({ maxPrice: 0 }), offer: offer({ price: 9_000_000 }) , settings: settings({ dailyRubies: 9_000_000, keepRubies: 0 }), rubies: 10_000_000 }).action).toBe("buy")
    })

    test("a purchase that would leave fewer rubies than the floor is skipped", () => {
        expect(decide({ rubies: 50_599 })).toEqual({ action: "skip", reason: "belowFloor", price: 600 })
        expect(decide({ rubies: 50_600 }).action).toBe("buy")
        expect(decide({ rubies: Number.NaN })).toEqual({ action: "skip", reason: "unknownBalance", price: 600 })
    })

    test("a purchase that would pass the day's ceiling is skipped", () => {
        expect(decide({ spent: 4401 })).toEqual({ action: "skip", reason: "overDaily", price: 600 })
        expect(decide({ spent: 4400 }).action).toBe("buy")
        expect(decide({ settings: settings({ dailyRubies: 0 }) })).toEqual({ action: "skip", reason: "overDaily", price: 600 })
    })

    test("the offer's discount is passed on", () => {
        expect(decide({ offer: offer({ price: 248, discount: 75 }) })).toMatchObject({ action: "buy", price: 248, discount: 75 })
    })
})

describe("the settings", () => {
    test("start with the master switch off, log only on, 5,000 a day and 50,000 kept", () => {
        expect(domain.readSettings({})).toMatchObject({ master: false, logOnly: true, dailyRubies: 5000, keepRubies: 50_000 })
        expect(domain.readSettings(undefined).services.every(s => !s.auto)).toBe(true)
    })

    test("log only is off only when the player turned it off", () => {
        expect(domain.readSettings({ logOnly: false }).logOnly).toBe(false)
        expect(domain.readSettings({ logOnly: "" }).logOnly).toBe(true)
        expect(domain.readSettings({ logOnly: null }).logOnly).toBe(true)
    })

    test("a service reads its own switch, threshold and cap", () => {
        const read = domain.readSettings({ foodAuto: true, foodBelow: 6, foodMaxPrice: 700, woodAuto: true, taxCollectorAuto: "yes" })
        expect(read.services.find(s => s.id == "food")).toMatchObject({ auto: true, belowHours: 6, maxPrice: 700 })
        expect(read.services.find(s => s.id == "wood")).toMatchObject({ auto: true, belowHours: 24, maxPrice: 0 })
        expect(read.services.find(s => s.id == "stone").auto).toBe(false)
        expect(read.services.find(s => s.id == "taxCollector").auto).toBe(false)
    })

    test("lists the same nine services as the contract, the marauder in its own category", () => {
        expect(domain.SERVICES.map(({ id, category }) => ({ id, category }))).toEqual(OVERSEER_SERVICES.map(({ id, category }) => ({ id, category })))
        expect(domain.SERVICES.filter(s => s.category == "marauder").map(s => s.id)).toEqual(["marauder"])
    })
})

describe("the day's ledger", () => {
    test("counts what was spent today in UTC and starts again at midnight", () => {
        let ledger = domain.addSpend(undefined, NOW, 600)
        ledger = domain.addSpend(ledger, NOW + 1000, 400)
        expect(domain.spentToday(ledger, NOW)).toBe(1000)
        expect(domain.spentToday(ledger, Date.parse("2031-02-04T00:00:01Z"))).toBe(0)
        expect(domain.spentToday(domain.addSpend(ledger, Date.parse("2031-02-04T00:00:01Z"), 5), Date.parse("2031-02-04T01:00:00Z"))).toBe(5)
    })

    test("a refund never goes below zero", () => {
        expect(domain.spentToday(domain.addSpend(domain.addSpend(undefined, NOW, 100), NOW, -500), NOW)).toBe(0)
    })

    test("a damaged ledger counts as nothing spent", () => {
        expect(domain.spentToday({ day: "2031-02-03", spent: "lots" }, NOW)).toBe(0)
        expect(domain.spentToday("x", NOW)).toBe(0)
    })
})

function setup({ options = {}, running = {}, offers = {}, hire = () => ({ result: 0 }), boost = () => ({ result: 0 }), mute = [], rubies = 200_000, memory, protocol = "fake", confirmed = true, items = {}, answer } = {}) {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const bot = fakeBot()
    bot.botConfig.plugins.overseers = { state: true, master: true, logOnly: false, ...options }
    if (memory)
        bot.botConfig.pluginMemory = { overseers: memory }
    bot.playerInfo.rubies = rubies
    const game = { running: structuredClone(running), offers: structuredClone(offers), hires: [], reads: [], boosts: [] }
    const replies = []
    const reply = (cmd, body, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), 100)
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        if (mute.includes(cmd))
            return
        if (answer) {
            const [body, result] = [answer(cmd, p)].flat()
            return body && reply(cmd, body, result)
        }
        if (cmd == "boi") {
            game.reads.push(cmd)
            reply("boi", { running: game.running })
        }
        if (cmd == "mkt")
            reply("mkt", { offers: game.offers })
        if (cmd == "hire") {
            game.hires.push(p)
            const outcome = hire(p, game)
            if (outcome)
                reply("hire", {}, outcome.result)
        }
        if (cmd == "agb") {
            game.boosts.push(p)
            const outcome = boost(p, game)
            if (outcome)
                reply("agb", {}, outcome.result)
        }
    }
    const fake = {
        async readState(ask) {
            const { reply, result } = await ask("boi", {})
            if (result !== 0 || !reply.running)
                return undefined
            return new Map(Object.entries(reply.running).map(([id, v]) => [id, { active: v.active, secondsLeft: v.left ?? null }]))
        },
        async readOffers(ask) {
            const { reply, result } = await ask("mkt", {})
            return result === 0 ? new Map(Object.entries(reply.offers ?? {})) : new Map()
        },
        hire: (service, picked) => confirmed ? { cmd: "hire", params: { S: service.id, P: picked.price } } : undefined,
    }
    const posted = [], logs = []
    const parentPort = { postMessage: message => posted.push(message), on() {} }
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(["log", ...args]))
    vi.spyOn(console, "warn").mockImplementation((...args) => logs.push(["warn", ...args]))
    vi.spyOn(console, "debug").mockImplementation(() => {})
    loadModule("plugins/overseers.js", { bot, parentPort, items, extra: protocol == "fake" ? { "overseersProtocol.js": fake } : {} })
    const cards = () => posted.filter(([type]) => type == StatusUser).map(([, status]) => status.overseers)
    const run = async minutes => {
        await vi.advanceTimersByTimeAsync(minutes * MINUTE)
    }
    const start = async minutes => {
        bot.events.emit("load")
        await run(minutes)
    }
    const kept = key => posted.filter(([type, write]) => type == PluginMemory && write.key == key).map(([, write]) => write.value).at(-1)
    return { bot, game, logs, posted, start, run, cards, kept, card: () => cards().at(-1), said: key => logs.filter(line => line[1] == key) }
}

const food = { options: { foodAuto: true, foodBelow: 6 }, running: { food: { active: true, left: 2 * HOUR } }, offers: { food: offer() } }

describe("the plugin's settings", () => {
    test("are accepted by the API, with the master switch off, log only on and nothing automatic", () => {
        const { mod } = loadModule("plugins/overseers.js", { mainThread: true })
        expect(PluginCatalogEntry.safeParse({ key: "overseers", force: false, hidden: false, options: mod.pluginOptions }).error).toBeUndefined()
        const byKey = Object.fromEntries(mod.pluginOptions.map(o => [o.key, o]))
        expect(byKey.master.default).toBe(false)
        expect(byKey.logOnly.default).toBe(true)
        expect(byKey.dailyRubies.default).toBe(5000)
        expect(byKey.keepRubies.default).toBe(50_000)
        for (const { id } of OVERSEER_SERVICES) {
            expect(byKey[`${id}Auto`].default).toBe(false)
            expect(byKey[`${id}MaxPrice`]).toMatchObject({ type: "Number", min: 0 })
        }
        for (const { id } of OVERSEER_SERVICES.filter(({ id }) => id != "speedBoost"))
            expect(byKey[`${id}Below`]).toMatchObject({ type: "Number", min: 0 })
        expect(byKey.speedBoostBelow, "a boost lasts until its event ends and can't be renewed").toBeUndefined()
    })

    test("name every service and every message the plugin uses in en.json", () => {
        for (const { id } of OVERSEER_SERVICES)
            expect(en[domain.nameKey(id)], id).toBeTruthy()
        for (const reason of ["notDue", "stateUnknown", "offerMissing", "eventOff", "overCap", "belowFloor", "unknownBalance", "overDaily", "priceChanged", "cooldown", "logOnly", "unconfirmed", "refused", "noReply", "notVerified"])
            expect(en[`overseerReason${reason[0].toUpperCase()}${reason.slice(1)}`], reason).toBeTruthy()
        for (const key of ["overseersBought", "overseersWouldBuyLogOnly", "overseersWouldBuyUnconfirmed", "overseersSkipped", "overseersRefused", "overseersNotVerified",
            "statusOverseersStarting", "statusOverseersOff", "statusOverseersLogOnly", "statusOverseersChecked", "statusOverseersBought", "statusOverseersNoServices", "overseers", "overseers.description"])
            expect(en[key], key).toBeTruthy()
    })
})

describe("with the master switch off", () => {
    test("nothing is sent, not even a read of the market", async () => {
        const { bot, start, game } = setup({ ...food, options: { ...food.options, master: false } })
        await start(120)
        expect(bot.sent).toEqual([])
        expect(game.hires).toEqual([])
    })
})

describe("a due service", () => {
    test("Food overseer with 2 hours left under a 6 hour threshold is bought once, checked, and logged with its new time left", async () => {
        const { game, logs, start, said, card, bot, posted } = setup({
            ...food,
            hire: (p, g) => { g.running.food = { active: true, left: 7 * 24 * HOUR }; return { result: 0 } },
        })
        await start(10)

        expect(game.hires).toEqual([{ S: "food", P: 600 }])
        expect(said("overseersBought")).toEqual([["log", "overseersBought", "overseerNameFood", " ", 600, " ", 168]])
        expect(posted.filter(([type]) => type == BotAction).map(([, action]) => action))
            .toEqual([{ kind: "bought", tag: "overseers", at: expect.any(Number), dryRun: false, shop: "overseer", plugin: null, item: "overseerNameFood", amount: 1, cost: 600 }])
        expect(card().history[0]).toMatchObject({ id: "food", outcome: "bought", price: 600, reason: null })
        expect(card().spentToday).toBe(600)
        expect(card().lastBoughtAt).toBeGreaterThan(NOW)
        expect(bot.sent.filter(([cmd]) => cmd == "hire")).toHaveLength(1)
        expect(logs.filter(line => line[0] == "warn")).toEqual([])
    })

    test("no other service is bought, though the market offers it", async () => {
        const { game, start } = setup({
            ...food, running: { ...food.running, stone: { active: false, left: 0 } }, offers: { ...food.offers, stone: offer() },
            hire: (p, g) => { g.running[p.S] = { active: true, left: 7 * 24 * HOUR }; return { result: 0 } },
        })
        await start(10)
        expect(game.hires.map(p => p.S)).toEqual(["food"])
    })

    test("a service that is not due is left alone", async () => {
        const { game, start, card } = setup({ ...food, running: { food: { active: true, left: 10 * HOUR } } })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history).toEqual([])
        expect(card().services.find(s => s.id == "food")).toMatchObject({ enabled: true, active: true })
    })

    test("a service switched off is never bought, however due", async () => {
        const { game, start } = setup({ ...food, options: { foodAuto: false }, running: { food: { active: false, left: 0 } } })
        await start(10)
        expect(game.hires).toEqual([])
    })
})

describe("the price and spending limits", () => {
    test("a price above the service's cap buys nothing and says why", async () => {
        const { game, start, card, said } = setup({ ...food, options: { ...food.options, foodMaxPrice: 500 } })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history[0]).toMatchObject({ id: "food", outcome: "skipped", reason: "overCap", price: 600 })
        expect(said("overseersSkipped")).toHaveLength(1)
    })

    test("the day's ceiling buys nothing once it would be passed", async () => {
        const { game, start, card } = setup({ ...food, memory: { ledger: { day: "2031-02-03", spent: 4500 } } })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history[0]).toMatchObject({ outcome: "skipped", reason: "overDaily" })
        expect(card().spentToday).toBe(4500)
    })

    test("yesterday's spending does not count against today's ceiling", async () => {
        const { game, start } = setup({
            ...food, memory: { ledger: { day: "2031-02-02", spent: 4999 } },
            hire: (p, g) => { g.running.food = { active: true, left: 7 * 24 * HOUR }; return { result: 0 } },
        })
        await start(10)
        expect(game.hires).toHaveLength(1)
    })

    test("the ruby floor buys nothing that would leave less than it", async () => {
        const { game, start, card } = setup({ ...food, rubies: 50_500 })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history[0]).toMatchObject({ outcome: "skipped", reason: "belowFloor" })
    })

    test("each purchase in a round counts against the floor and the ceiling of the next", async () => {
        const { game, start } = setup({
            options: { foodAuto: true, stoneAuto: true, dailyRubies: 1000 },
            running: { food: { active: false, left: 0 }, stone: { active: false, left: 0 } },
            offers: { food: offer({ price: 600 }), stone: offer({ price: 600 }) },
            hire: (p, g) => { g.running[p.S] = { active: true, left: 7 * 24 * HOUR }; return { result: 0 } },
        })
        await start(10)
        expect(game.hires.map(p => p.S)).toEqual(["food"])
    })

    test("a discounted offer under the cap is bought and the discount is logged", async () => {
        const { game, start, card, said } = setup({
            options: { marauderAuto: true, marauderBelow: 6, marauderMaxPrice: 300 }, running: { marauder: { active: false, left: 0 } },
            offers: { marauder: offer({ price: 248, discount: 75 }) },
            hire: (p, g) => { g.running.marauder = { active: true, left: 17 * 24 * HOUR }; return { result: 0 } },
        })
        await start(10)
        expect(game.hires).toEqual([{ S: "marauder", P: 248 }])
        expect(card().history[0]).toMatchObject({ id: "marauder", outcome: "bought", price: 248, discount: 75 })
        expect(said("overseersBought")[0]).toContain(" -75%")
    })

    test("the price is read again just before buying, and a changed one stops the purchase", async () => {
        const { game, start, card } = setup({ ...food })
        const reads = []
        const original = game.offers
        Object.defineProperty(game, "offers", { get: () => { reads.push(1); return reads.length > 1 ? { food: offer({ price: 700 }) } : original } })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history[0]).toMatchObject({ outcome: "skipped", reason: "priceChanged" })
    })
})

describe("what the game does not show", () => {
    test("an offer missing from the market buys nothing, and no other service stands in for it", async () => {
        const { game, start, card } = setup({
            options: { foodAuto: true, stoneAuto: true }, running: { food: { active: false, left: 0 }, stone: { active: true, left: 20 * 24 * HOUR } },
            offers: { stone: offer() },
        })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history[0]).toMatchObject({ id: "food", outcome: "skipped", reason: "offerMissing" })
    })

    test("a service whose state the game did not give is not bought", async () => {
        const { game, start, card } = setup({ ...food, running: {} })
        await start(10)
        expect(game.hires).toEqual([])
        expect(card().history[0]).toMatchObject({ id: "food", outcome: "skipped", reason: "stateUnknown" })
    })

    test("a reply to the state read that never comes buys nothing", async () => {
        const { game, start } = setup({ ...food, mute: ["boi"] })
        await start(10)
        expect(game.hires).toEqual([])
    })
})

describe("after a result that is not certain", () => {
    test("no answer to the purchase is not sent again until the state is read, and then only when it is still due", async () => {
        const { game, start, run, card, bot, said } = setup({ ...food, options: { ...food.options, checkEvery: 5 }, hire: () => undefined })
        await start(10)
        expect(game.hires).toHaveLength(1)
        expect(card().history[0]).toMatchObject({ outcome: "notVerified", reason: "noReply" })
        expect(card().spentToday).toBe(600)
        expect(said("overseersNotVerified")).toHaveLength(1)

        const readsBefore = game.reads.length
        await run(20)
        expect(game.hires).toHaveLength(1)
        expect(game.reads.length).toBeGreaterThan(readsBefore)

        game.running.food = { active: true, left: 7 * 24 * HOUR }
        await run(120)
        expect(game.hires).toHaveLength(1)
        expect(bot.sent.filter(([cmd]) => cmd == "hire")).toHaveLength(1)
    })

    test("a purchase the state does not show afterwards is logged as not verified and waits out a cooldown", async () => {
        const { game, start, run, card } = setup({ ...food, options: { ...food.options, checkEvery: 5 }, hire: () => ({ result: 0 }) })
        await start(10)
        expect(card().history[0]).toMatchObject({ outcome: "notVerified", reason: "notVerified" })
        expect(card().lastBoughtAt).toBeNull()
        await run(15)
        expect(game.hires).toHaveLength(1)
        await run(120)
        expect(game.hires).toHaveLength(2)
    })

    test("after two purchases the game never showed as running, the service stays paused for the rest of the run", async () => {
        const { game, start, run, card } = setup({ ...food, options: { ...food.options, checkEvery: 5 }, hire: () => ({ result: 0 }) })
        await start(10)
        await run(10 * 60)
        expect(game.hires).toHaveLength(2)
        expect(card().history.at(-1)).toMatchObject({ outcome: "skipped", reason: "notVerified" })
        expect(card().spentToday).toBe(1200)
    })

    test("a refusal is not counted as spent, and the game's error is logged", async () => {
        const { game, start, card, logs } = setup({ ...food, hire: () => ({ result: 11 }) })
        await start(10)
        expect(game.hires).toHaveLength(1)
        expect(card().spentToday).toBe(0)
        expect(card().history[0]).toMatchObject({ outcome: "refused", reason: "refused", price: 600 })
        expect(logs.some(line => line[0] == "warn" && line[1] == "overseersRefused")).toBe(true)
    })

    test("repeated refusals back off instead of trying again each round", async () => {
        const { game, start, run } = setup({ ...food, options: { ...food.options, checkEvery: 5 }, hire: () => ({ result: 11 }) })
        await start(10)
        await run(60)
        expect(game.hires.length).toBeLessThanOrEqual(3)
    })
})

describe("log only", () => {
    test("is on unless the player turned it off: it writes what it would buy and sends nothing", async () => {
        const { game, start, said, card } = setup({ ...food, options: { ...food.options, logOnly: undefined } })
        await start(10)
        expect(game.hires).toEqual([])
        expect(said("overseersWouldBuyLogOnly")).toEqual([["log", "overseersWouldBuyLogOnly", "overseerNameFood", " ", 600]])
        expect(card().history[0]).toMatchObject({ outcome: "wouldBuy", reason: "logOnly", price: 600 })
        expect(card().spentToday).toBe(0)
        expect(card().logOnly).toBe(true)
    })

    test("does not read the market's offers again before a purchase it will not make", async () => {
        const { start, bot } = setup({ ...food, options: { ...food.options, logOnly: true } })
        await start(10)
        expect(bot.sent.filter(([cmd]) => cmd == "mkt")).toHaveLength(1)
    })

    const two = {
        options: { marauderAuto: true, marauderBelow: 6, foodAuto: true, foodBelow: 6 },
        running: { marauder: { active: true, left: 2 * HOUR }, food: { active: true, left: 2 * HOUR } },
        offers: { marauder: offer(), food: offer() },
    }
    const verdicts = card => card.history.map(({ id, outcome, reason }) => [id, outcome, reason])

    test("counts what it writes down against the day's limit, so it never lists more than a live run would buy", async () => {
        const live = setup({ ...two, options: { ...two.options, dailyRubies: 1000 }, hire: (p, g) => { g.running[p.S] = { active: true, left: 7 * 24 * HOUR }; return { result: 0 } } })
        await live.start(10)
        const preview = setup({ ...two, options: { ...two.options, dailyRubies: 1000, logOnly: true } })
        await preview.start(10)
        expect(verdicts(live.card())).toEqual([["marauder", "bought", null], ["food", "skipped", "overDaily"]])
        expect(verdicts(preview.card())).toEqual([["marauder", "wouldBuy", "logOnly"], ["food", "skipped", "overDaily"]])
        expect(preview.card().spentToday).toBe(0)
    })

    test("counts what it writes down against the ruby balance to keep, as a live run would", async () => {
        const preview = setup({ ...two, rubies: 51_000, options: { ...two.options, logOnly: true } })
        await preview.start(10)
        expect(verdicts(preview.card())).toEqual([["marauder", "wouldBuy", "logOnly"], ["food", "skipped", "belowFloor"]])
    })

    test("counts a purchase held back for want of a confirmed command the same way", async () => {
        const preview = setup({ ...two, confirmed: false, options: { ...two.options, dailyRubies: 1000 } })
        await preview.start(10)
        expect(verdicts(preview.card())).toEqual([["marauder", "wouldBuy", "unconfirmed"], ["food", "skipped", "overDaily"]])
    })
})

describe("the hire commands", () => {
    test("every service of the King's Market has the hire request the Store sends, and an event boost has none", () => {
        const { mod } = loadModule("overseersProtocol.js", { mainThread: true })
        const hires = Object.fromEntries(OVERSEER_SERVICES.map(({ id }) => [id, mod.hire({ id })]))
        const ovs = T => ({ cmd: "ovs", params: { T, PO: -1 } })
        expect(hires).toEqual({
            wood: ovs(0), stone: ovs(1), food: ovs(2), honey: ovs(3), mead: ovs(4), beef: ovs(5),
            marauder: { cmd: "bms", params: { PO: -1 } }, taxCollector: { cmd: "btx", params: { PO: -1 } }, drillInstructor: { cmd: "bis", params: { PO: -1 } }, speedBoost: undefined,
        })
        expect(hires.food).toEqual({ cmd: "ovs", params: extension.send.payload })
        for (const [id, { cmd, params }] of Object.entries(SERVICES))
            expect(hires[id], id).toEqual({ cmd, params })
    })

    test("a readable state and offer with no confirmed hire is written down as unconfirmed, never sent", async () => {
        const { game, bot, start, said, card } = setup({ ...food, confirmed: false })
        await start(10)
        expect(game.hires).toEqual([])
        expect(bot.sent.map(([cmd]) => cmd).filter(cmd => cmd != "boi" && cmd != "mkt")).toEqual([])
        expect(said("overseersWouldBuyUnconfirmed")).toEqual([["log", "overseersWouldBuyUnconfirmed", "overseerNameFood", " ", 600]])
        expect(card().history[0]).toMatchObject({ outcome: "wouldBuy", reason: "unconfirmed", price: 600 })
        expect(card().spentToday).toBe(0)
    })
})

describe("the King's Market as the game reports it", () => {
    const market = ({ BO = [], sale, result = 0 } = {}) => {
        vi.useFakeTimers()
        vi.setSystemTime(NOW)
        const bot = fakeBot()
        const { mod } = loadModule("overseersProtocol.js", { bot })
        if (sale)
            bot.xtHandler.emit("sei", { E: [{ RS: 3293, ...sale }] }, 0)
        const ask = async () => {
            if (result === 0)
                bot.xtHandler.emit("boi", { BO }, 0)
            return { reply: {}, result }
        }
        return { bot, mod, ask, read: async () => [await mod.readState(ask), await mod.readOffers()] }
    }

    test("a service the list leaves out is not running, and a running one counts down", async () => {
        const { mod, ask, read } = market({ BO: extension.reply.payload.boi.BO })
        const [state] = await read()
        expect(state.get("food")).toEqual({ active: true, secondsLeft: 6_635_629 })
        expect(state.get("wood")).toEqual({ active: false, secondsLeft: 0 })
        expect((await mod.readState(ask)).size).toBe(9)
    })

    test("a running service with no time left read is never taken for one that ran out", async () => {
        const [state] = await market({ BO: [{ ID: 2, PC: 1 }] }).read()
        expect(state.get("food")).toEqual({ active: true, secondsLeft: null })
    })

    test("before the game listed the services nothing is known, neither state nor price", async () => {
        const { read } = market({ result: 1 })
        expect(await read()).toEqual([undefined, new Map()])
    })

    test.each([
        ["a production overseer at its full price, 2026-11-30", "wood", 625, null, {}],
        ["the marauder at its full price, 2026-11-30", "marauder", 990, null, {}],
        ["the food overseer on a 65% sale, 2026-11-30", "food", 219, 65, { sale }],
        ["the drill instructor on a 65% sale, 2026-11-21", "drillInstructor", 347, 65, { sale: { EID: 75, BID: [10], DIS: 65 } }],
        ["a running food overseer renewed in that sale, 2026-12-09", "food", 157, 75, { sale, BO: [{ ID: 2, RT: 9000, PC: 23 }] }],
    ])("prices %s as the player saw it", async (_what, id, price, discount, setup) => {
        const [, offers] = await market(setup).read()
        expect(offers.get(id)).toEqual({ price, seconds: 7 * 24 * HOUR, discount })
    })

    test("a sale about to end, or over, is not counted on", async () => {
        const [, offers] = await market({ sale: { ...sale, RS: 60 } }).read()
        expect(offers.get("food").price).toBe(625)
        const open = market({ sale: { ...sale, RS: 600 } })
        expect((await open.read())[1].get("food").price).toBe(219)
        await vi.advanceTimersByTimeAsync(600_000)
        expect((await open.read())[1].get("food").price).toBe(625)
    })

    test("a service that ran out is hired anew, without the renewal discount", async () => {
        const [, offers] = await market({ BO: [{ ID: 0, RT: 0, PC: 5 }] }).read()
        expect(offers.get("wood").price).toBe(625)
    })

    test("with log only off, the plugin reads the market, hires the food overseer with the captured request and sees it run", async () => {
        let BO = []
        const { bot, start, card } = setup({
            options: { foodAuto: true }, protocol: "real",
            answer: cmd => {
                if (cmd == "ovs")
                    BO = [{ ID: 2, RT: 7 * 24 * HOUR, PC: 1 }]
                return { boi: { BO }, ovs: { boi: { BO } } }[cmd]
            },
        })
        await start(10)
        expect(bot.sent.filter(([cmd]) => cmd == "ovs")).toEqual([["ovs", extension.send.payload]])
        expect(card().history[0]).toMatchObject({ id: "food", outcome: "bought", price: 625 })
    })

    /** A game that asks to confirm `asks` rubies before it hires the marauder. */
    const confirming = asks => {
        let BO = []
        const run = setup({
            options: { marauderAuto: true }, protocol: "real",
            answer: (cmd, p) => {
                if (cmd == "bms" && p.CC2T !== asks)
                    return [{ ...p, CC2T: asks }, 440]
                if (cmd == "bms")
                    BO = marauder.reply.payload.boi.BO
                return { boi: [{ BO }], bms: [{ boi: { BO } }] }[cmd]
            },
        })
        return { ...run, sent: () => run.bot.sent.filter(([cmd]) => cmd == "bms").map(([, p]) => p) }
    }

    test("a due marauder is hired once its price is confirmed, and counted once", async () => {
        const { start, card, sent } = confirming(990)
        await start(10)
        expect(sent()).toEqual([marauder.ask.payload, marauder.send.payload])
        expect(card().history).toMatchObject([{ id: "marauder", outcome: "bought", price: 990 }])
        expect(card().spentToday).toBe(990)
    })

    test("a price above the one the bot worked out is not confirmed, and nothing counts as spent", async () => {
        const { start, card, sent } = confirming(1200)
        await start(10)
        expect(sent()).toEqual([marauder.ask.payload])
        expect(card().history).toMatchObject([{ id: "marauder", outcome: "refused", price: 990 }])
        expect(card().spentToday).toBe(0)
    })
})

describe("the status card", () => {
    test("is accepted by the contract and lists every service with its switch", async () => {
        const { start, card } = setup({ ...food })
        await start(10)
        const parsed = OverseersStatus.safeParse(card())
        expect(parsed.error).toBeUndefined()
        expect(card().services.map(s => s.id)).toEqual(OVERSEER_SERVICES.map(s => s.id))
        expect(card().services.filter(s => s.enabled).map(s => s.id)).toEqual(["food"])
        expect(card().services.find(s => s.id == "food")).toMatchObject({ active: true, offer: { price: 600, seconds: 7 * 24 * HOUR, discount: null } })
        expect(card()).toMatchObject({ dailyRubies: 5000, master: true, logOnly: false })
    })

    test("rounds the end time to a whole millisecond when the game's seconds left are fractional, so the contract still accepts it", async () => {
        const { start, card } = setup({ ...food, running: { food: { active: true, left: 2 * HOUR + 0.0004 } } })
        await start(10)
        const row = card().services.find(s => s.id == "food")
        expect(Number.isInteger(row.endsAt)).toBe(true)
        expect(OverseersStatus.safeParse(card()).error).toBeUndefined()
    })

    test("names the end of the UTC day its spent total counts, so a reader can tell when it resets", async () => {
        const { start, card } = setup({ ...food, memory: { ledger: { day: "2031-02-03", spent: 600 } } })
        await start(10)
        expect(card().spentResetsAt).toBe(Date.parse("2031-02-04T00:00:00Z"))
        expect(domain.dayEndsAt(Date.parse("2031-12-31T23:59:59Z"))).toBe(Date.parse("2032-01-01T00:00:00Z"))
    })

    test("shows the next check, and the history is kept in the plugin's memory", async () => {
        const { start, card, kept } = setup({ ...food, options: { ...food.options, logOnly: true } })
        await start(10)
        expect(card().checkedAt).toBeGreaterThan(NOW)
        expect(card().nextCheckAt).toBeGreaterThan(card().checkedAt)
        expect(kept("history")).toHaveLength(1)
    })

    test("the same result is written to the history once, not at every check", async () => {
        const { start, run, card } = setup({ ...food, options: { ...food.options, foodMaxPrice: 100, checkEvery: 5 } })
        await start(10)
        await run(60)
        expect(card().history).toHaveLength(1)
    })

    test("a history from a past run comes back with the card", async () => {
        const past = [{ at: NOW - 3 * HOUR * 1000, id: "wood", outcome: "bought", reason: null, price: 625, discount: null }]
        const { start, card } = setup({ ...food, memory: { history: past } })
        await start(10)
        expect(card().history.map(h => h.id)).toContain("wood")
    })
})

describe("Accelerated movement, a boost of the Global Effect Buff event", () => {
    const DAY_S = 24 * 3600
    const globalEffects = [{ globalEffectID: "2", name: "SpeedBoost" }, { globalEffectID: "11", name: "SpeedBoost" }, { globalEffectID: "3", name: "CollectorTempServerBoost" }]
    const eventList = (price = 2500) => ({ E: [{ EID: 4, RS: DAY_S }, { EID: 610, RS: 3 * DAY_S }, { EID: 612, RS: 2 * DAY_S, GEB: [{ GEID: 3, C2: 900, BV: 10 }, { GEID: 2, C2: price, BV: 50 }] }] })
    const speed = (options = {}, rest = {}) => setup({ options: { speedBoostAuto: true, ...options }, items: { globalEffects }, ...rest })
    const login = (bot, { list = eventList(), boosted = [] } = {}) => {
        bot.xtHandler.emit("sei", list, 0)
        bot.xtHandler.emit("bie", { GE: boosted }, 0)
    }

    test("while the event offers it, it is bought once at the event's price, with agb and its effect id, and runs until the global effects end", async () => {
        const { bot, game, start, said, card, logs } = speed()
        login(bot)
        await start(240)
        expect(game.boosts).toEqual([{ GEID: 2 }])
        expect(said("overseersBought")).toEqual([["log", "overseersBought", "overseerNameSpeedBoost", " ", 2500, " ", expect.any(Number)]])
        expect(said("overseersBought")[0][6], "hours left of the global effects").toBeGreaterThan(71.8)
        expect(card().spentToday).toBe(2500)
        const row = card().services.find(service => service.id == "speedBoost")
        expect(row).toMatchObject({ enabled: true, active: true, due: false })
        expect(Math.abs(row.endsAt - (NOW + 3 * DAY_S * 1000))).toBeLessThan(10 * MINUTE)
        expect(logs.filter(line => line[0] == "warn")).toEqual([])
    })

    test("without the event, nothing is sent and the history says the event isn't running", async () => {
        const { bot, game, start, card } = speed()
        login(bot, { list: { E: [{ EID: 4, RS: DAY_S }] } })
        await start(240)
        expect(game.boosts).toEqual([])
        expect(bot.sent.filter(([cmd]) => cmd == "agb")).toEqual([])
        expect(card().history.at(-1)).toMatchObject({ id: "speedBoost", outcome: "skipped", reason: "eventOff" })
    })

    test("while the event runs without this boost, the history says there is no offer", async () => {
        const { bot, start, card } = speed()
        login(bot, { list: { E: [{ EID: 612, RS: DAY_S, GEB: [] }] } })
        await start(240)
        expect(card().history.at(-1)).toMatchObject({ id: "speedBoost", outcome: "skipped", reason: "offerMissing" })
    })

    test("a boost the game already lists as bought is not bought again", async () => {
        const { bot, game, start, card } = speed()
        login(bot, { boosted: [2] })
        await start(240)
        expect(game.boosts).toEqual([])
        expect(card().services.find(service => service.id == "speedBoost")).toMatchObject({ active: true, due: false })
    })

    test("above its highest price it is skipped, and with log only on it is only written down", async () => {
        const capped = speed({ speedBoostMaxPrice: 2000 })
        login(capped.bot)
        await capped.start(60)
        expect(capped.game.boosts).toEqual([])
        expect(capped.card().history.at(-1)).toMatchObject({ id: "speedBoost", outcome: "skipped", reason: "overCap", price: 2500 })

        const logged = speed({ logOnly: true })
        login(logged.bot)
        await logged.start(60)
        expect(logged.game.boosts).toEqual([])
        expect(logged.said("overseersWouldBuyLogOnly")).toEqual([["log", "overseersWouldBuyLogOnly", "overseerNameSpeedBoost", " ", 2500]])
    })

    test("the daily limit and the ruby floor apply to it", async () => {
        const daily = speed({ dailyRubies: 2000 })
        login(daily.bot)
        await daily.start(60)
        expect(daily.game.boosts).toEqual([])
        expect(daily.card().history.at(-1)).toMatchObject({ outcome: "skipped", reason: "overDaily" })

        const poor = speed({}, { rubies: 51_000 })
        login(poor.bot)
        await poor.start(60)
        expect(poor.game.boosts).toEqual([])
        expect(poor.card().history.at(-1)).toMatchObject({ outcome: "skipped", reason: "belowFloor" })
    })

    test("a purchase the game refuses costs nothing and is not tried again straight away", async () => {
        const { bot, game, start, said, card } = speed({ checkEvery: 5 }, { boost: () => ({ result: 5 }) })
        login(bot)
        await start(10)
        expect(game.boosts).toEqual([{ GEID: 2 }])
        expect(said("overseersRefused")).toHaveLength(1)
        expect(card().spentToday).toBe(0)
    })
})
