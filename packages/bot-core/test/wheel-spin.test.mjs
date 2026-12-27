import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest"
import { PluginCatalogEntry, WheelSpun as WheelSpunMessage } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot, applyPluginOptions } = require("./harness/load.cjs")
const { PluginStatus, StatusUser, WheelSpun } = require("../actions.json")
const en = require("../locales/en.json")
const captured = require("./fixtures/protocol/daily-20261121.json").lws_1

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const AFFLUENCE = 89, CLASSIC = 15

const currencies = [
    { Name: "LuckyWheelTicket", JSONKey: "LWT" },
    { Name: "SaleDaysLuckyWheelTicket", JSONKey: "SLWT" },
]

afterEach(() => vi.useRealTimers())

/** The entry the game's event list holds for a running wheel, as captured for event 89. */
const wheelEvent = (EID, RS = 11 * 3600, extra = {}) => ({ EID, RS, OP: [0], OR: [-1], CWC: 1, WCP: 0, HFS: 0, HVPM: 0, JSID: 2, JHID: 2, PMA: 0, ...extra })

/**
 * The plugin, logged in at `at` (10:00 UTC by default), against a game that holds `tickets` ([SLWT, LWT]) and answers each `lws` the way
 * the capture did: the ticket count drops, comes back by the prize, then the reply. `prize` is what a spin wins,
 * `answer` replaces the reply's result code (null silences it, a function gives one for each spin). `carried` is the bot status a run starts with,
 * as ggeBot.js seeds it from what the runner hands over.
 */
function run({ options = {}, tickets = [12, 0], events = [wheelEvent(AFFLUENCE)], prize = ["SLWT", 1], answer = 0, extra = {}, units = [], constructionItems = [], buildings = [], stopping = () => false, at = "2026-11-21T10:00:00Z", carried = {} } = {}) {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(at))
    const bot = fakeBot({ stopping, status: { ...carried } })
    bot.botConfig.plugins.wheelSpin = { state: true, ...options }
    const held = { SLWT: tickets[0], LWT: tickets[1] }
    const reports = [], statusReports = [], logs = [], sentAt = [], won = []
    const cost = { 0: ["LWT", 30], 1: ["SLWT", 1] }
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        sentAt.push(Date.now())
        if (cmd != "lws" || answer === null)
            return
        const [key, price] = cost[p.LWET]
        const code = typeof answer == "function" ? answer() : answer
        setTimeout(() => {
            if (code == 0) {
                held[key] -= price
                bot.xtHandler.emit("sce", [[key, held[key]]], 0)
                if (prize[0] == key) {
                    held[key] += prize[1]
                    bot.xtHandler.emit("sce", [[key, held[key]]], 0)
                }
            }
            bot.xtHandler.emit("lws", code == 0 ? { ...captured.reply.payload, LWET: p.LWET, R: [prize], ...extra } : {}, code)
        }, 300)
    }
    const parentPort = {
        postMessage: message => message[0] == WheelSpun ? won.push(message[1]) : message[0] == PluginStatus ? reports.push(message[1]) : message[0] == StatusUser && statusReports.push(structuredClone(message[1])),
        on() {},
    }
    vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args))
    vi.spyOn(console, "warn").mockImplementation((...args) => logs.push(args))
    loadModule("plugins/wheelSpin.js", { bot, parentPort, items: { currencies, units, constructionItems, buildings }, extra: { "./castleListRead.js": { watchCastleList() {} } } })
    bot.events.emit("load")
    bot.xtHandler.emit("sce", [["SLWT", held.SLWT], ["LWT", held.LWT]], 0)
    bot.xtHandler.emit("sei", { E: events }, 0)
    const spins = () => bot.sent.filter(([cmd]) => cmd == "lws").map(([, p]) => p)
    return { bot, spins, held, logs, sentAt, won, status: () => reports.at(-1), lastReport: () => statusReports.at(-1) }
}

describe("the catalog entry", () => {
    test("is accepted by the API and off by default, with only the captured wheel on and no limits", () => {
        const { mod } = loadModule("plugins/wheelSpin.js", { mainThread: true })
        const entry = { key: "wheelSpin", force: Boolean(mod.force), hidden: Boolean(mod.hidden), options: mod.pluginOptions }
        expect(PluginCatalogEntry.safeParse(entry).error).toBeUndefined()
        expect(entry.force).toBe(false)
        expect(Object.fromEntries(mod.pluginOptions.map(o => [o.key, o.default]))).toEqual({ wheelClassic: false, wheelAffluence: true, wheelMaxTickets: 0, wheelKeepTickets: 0, wheelMaxPerDay: 0, fortuneTeller: false })
    })

    test.each([
        "wheelSpin", "wheelSpin.description", "wheelClassic", "wheelAffluence", "wheelMaxTickets", "wheelKeepTickets", "wheelMaxPerDay",
        "wheelSpin.wheelClassic.help", "wheelSpin.wheelAffluence.help", "wheelSpin.wheelMaxTickets.help", "wheelSpin.wheelKeepTickets.help", "wheelSpin.wheelMaxPerDay.help",
        "fortuneTeller", "wheelSpin.fortuneTeller.help",
        "statusWheelSpinStarting", "statusWheelSpinBothOff", "statusWheelSpinNoWheel", "statusWheelSpinNoTickets", "statusWheelSpinTicketLimit", "statusWheelSpinDayLimit",
        "statusWheelSpinProMode", "statusWheelSpinRefused", "statusWheelSpinSpun", "wheelSpinPrize", "wheelSpinRefused", "wheelSpinNoReply",
    ])("en.json names %s", key => {
        expect(en[key]).toEqual(expect.any(String))
    })
})

describe("the Fortune Teller", () => {
    const fortune = { EID: 117, FTDC: 1 }
    const fortunes = options => {
        const { bot } = run({ options, events: [] })
        bot.playerInfo.rubies = 500
        bot.events.emit("eventStart", fortune)
        return bot.sent.filter(([cmd]) => cmd == "ftl")
    }

    test("is not taken unless the player turns it on", () => {
        expect(fortunes({})).toEqual([])
        expect(fortunes({ fortuneTeller: false })).toEqual([])
    })

    test("is taken once the player turns it on, when the event gives a free fortune and the rubies are there", () => {
        expect(fortunes({ fortuneTeller: true })).toEqual([["ftl", {}]])

        const { bot } = run({ options: { fortuneTeller: true }, events: [] })
        bot.playerInfo.rubies = 99
        bot.events.emit("eventStart", fortune)
        bot.playerInfo.rubies = 500
        bot.events.emit("eventStart", { EID: 117, FTDC: 0 })
        bot.events.emit("eventStart", { EID: 89, FTDC: 1 })
        expect(bot.sent.filter(([cmd]) => cmd == "ftl")).toEqual([])
    })

    test("is never sent by the always-on misc plugin", () => {
        vi.useFakeTimers()
        const bot = fakeBot()
        bot.playerInfo.rubies = 500
        loadModule("plugins/misc.js", { bot, parentPort: { postMessage() {}, on() {} } })
        bot.events.emit("load")
        bot.events.emit("eventStart", fortune)
        expect(bot.sent.filter(([cmd]) => cmd == "ftl")).toEqual([])
    })
})

describe("a spin", () => {
    test("is the captured request, sent within a minute of login, and the prize is logged", async () => {
        const { spins, logs, held } = run({ options: { wheelMaxPerDay: 1 } })
        await vi.advanceTimersByTimeAsync(15_000)
        expect(spins()).toEqual([])
        await vi.advanceTimersByTimeAsync(MINUTE)
        expect(spins().length).toBe(1)

        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins()).toEqual([captured.payload])
        expect(logs).toContainEqual(["wheelSpinPrize", "SLWT x1"])
        expect(held.SLWT).toBe(12)
    })

    test("is sent only once the game has confirmed the one before", async () => {
        const { spins, sentAt } = run({ options: { wheelClassic: false }, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(20 * MINUTE)
        expect(spins().length).toBe(12)
        const gaps = sentAt.slice(1).map((at, i) => at - sentAt[i])
        expect(Math.min(...gaps), "the game confirms after 300 ms here").toBeGreaterThan(300)
    })

    test("comes fast enough to use 1000 tickets in 10 minutes, in few enough log lines to keep the rest of the log", async () => {
        const { spins, held, logs, won, lastReport, status } = run({ tickets: [1000, 0], prize: ["STO", 5] })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(spins().length).toBe(1000)
        expect(held.SLWT).toBe(0)
        const amounts = logs.filter(([key]) => key == "wheelSpinPrize").map(([, text]) => Number(text.replace("STO x", "")))
        expect(amounts.length).toBeLessThan(60)
        expect(amounts.reduce((sum, amount) => sum + amount), "every prize is in the log once").toBe(5000)
        expect(won.length, "the winnings go to the runner in as few messages").toBe(amounts.length)
        const sum = pick => won.reduce((total, report) => total + pick(report), 0)
        expect([sum(report => report.tickets), sum(report => report.prizes[0].wins), sum(report => report.prizes[0].amount)]).toEqual([1000, 1000, 5000])
        expect(lastReport().wheelSpins).toMatchObject({ count: 1000, used: { [AFFLUENCE]: { tickets: 1000 } } })
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusWheelSpinOutOfTickets" })
    })

    test("is logged and counted when the bot stops before the next log line", async () => {
        const { bot, spins, logs, won, lastReport } = run({ tickets: [1000, 0], prize: ["STO", 5] })
        while (spins().length < 4)
            await vi.advanceTimersByTimeAsync(100)
        await vi.advanceTimersByTimeAsync(310)
        bot.events.emit("unload")
        expect(logs.map(([, text]) => text)).toEqual(["STO x5", "STO x15"])
        expect(won.map(({ tickets, prizes }) => [tickets, prizes[0].wins, prizes[0].amount])).toEqual([[1, 1, 5], [3, 3, 15]])
        expect(lastReport().wheelSpins.count).toBe(4)
    })
})

describe("a prize in the log and in the winnings", () => {
    let data
    beforeAll(() => {
        data = mkdtempSync(join(tmpdir(), "wheel-prizes-"))
        mkdirSync(join(data, "lang"))
        writeFileSync(join(data, "lang", "en.json"), JSON.stringify({
            currency_name_saleDaysLuckyWheelTicket: "Affluence tickets",
            Horror_name: "Deathly horror",
            relicequip_dialog_category_relicWeapon: "Relic weapon",
            relicequip_dialog_category_relicGem: "Relic gem",
            relicequip_tier7_slot2_name: "Divine courage",
            ci_primary_bakeryStorage: "Food storage build item",
            equipment_unique_2019: "Wolf helmet",
            deco_nomadhorsestatue_name: "Horse statue",
            gold: "Rubies",
        }))
        vi.stubEnv("GGE_DATA_DIR", data)
    })
    afterAll(() => {
        vi.unstubAllEnvs()
        rmSync(data, { recursive: true })
    })

    const weapon = tier => ({ EQ: [901, 2, 2, 5, "", [], 0, 0, 0, 0, 0, 3, [2, tier, 100, []]] })

    test.each([
        ["a currency", ["SLWT", 1], "Affluence tickets x1", "currency:SLWT", "currency", 1],
        ["rubies", ["C2", 50_000], "Rubies x50000", "amount:C2", "currency", 50_000],
        ["troops", ["U", [216, 1500]], "Deathly horror x1500", "unit:216", "unit", 1500],
        ["a relic", ["RI", weapon(7)], "Divine courage (Relic weapon) x1", "relic:2-7", "relic", 1],
        ["a relic of a tier the game data lacks", ["RI", weapon(99)], "Relic weapon x1", "relic:2-99", "relic", 1],
        ["a relic gem", ["RI", { GEM: [902, 31, 7, 100, [], 0] }], "Relic gem x1", "relicGem:31-7", "relic", 1],
        ["an unreadable relic", ["RI", {}], "Relic x1", "relic:unknown", "relic", 1],
        ["a build item", ["CI", 720, 1], "Food storage build item (level 35) x1", "buildItem:720", "buildItem", 1],
        ["a build item the game data lacks", ["CI", 1009, 1], "construction item 1009 x1", "buildItem:1009", "buildItem", 1],
        ["a mystery box the game data lacks", ["LB", [22, 3]], "mystery box 22 x3", "box:22", "box", 3],
        ["a decoration", ["D", [3143, 1]], "Horse statue x1", "building:3143", "building", 1],
        ["named equipment", ["UE", 2019], "Wolf helmet x1", "equipment:2019", "equipment", 1],
        ["a gem, whose id is no amount", ["GID", 419], "gem 419 x1", "other:GID-419", "equipment", 1],
        ["an unknown amount", ["ZZ", 5], "ZZ x5", "other:ZZ", "other", 5],
        ["an unknown list", ["ZZ", [8, 2]], "ZZ 8 2 x1", "other:ZZ-8-2", "other", 1],
        ["an unknown object", ["ZZ", { A: 1 }], "ZZ x1", "other:ZZ", "other", 1],
    ])("reads %s", async (_name, prize, text, id, kind, amount) => {
        const { logs, won } = run({
            options: { wheelMaxPerDay: 1 }, prize, units: [{ wodID: 216, type: "Horror", role: "melee" }],
            constructionItems: [{ constructionItemID: "720", name: "bakeryStorage", level: "35", slotTypeID: "1" }],
            buildings: [{ wodID: "3143", name: "Deco", group: "Building", type: "nomadHorseStatue" }],
        })
        await vi.advanceTimersByTimeAsync(2 * MINUTE)
        expect(logs).toContainEqual(["wheelSpinPrize", text])
        expect(won).toMatchObject([{ wheel: "affluence", tickets: 1, prizes: [{ id, kind, wins: 1, amount }] }])
        expect(WheelSpunMessage.safeParse(won[0]).error).toBeUndefined()
    })
})

describe("the status while the wheel spins", () => {
    test("counts the spins from the first one, before the run ends", async () => {
        const { spins, status } = run({ tickets: [500, 0], prize: ["STO", 1000] })
        while (spins().length == 0)
            await vi.advanceTimersByTimeAsync(1000)
        await vi.advanceTimersByTimeAsync(1000)
        expect(status()).toMatchObject({ state: "running", reasonKey: "statusWheelSpinSpun", params: { spins: 1 } })
    })
})

describe("a player who tries it out", () => {
    test("sees it spin in a run of 139 seconds, with 836 tickets and 300 to keep", async () => {
        const { spins } = run({ tickets: [836, 108], options: { wheelKeepTickets: 300 }, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(139_000)
        expect(spins().length).toBeGreaterThan(3)
    })
})

describe("settings saved while the bot runs", () => {
    test("take effect within seconds, with no restart", async () => {
        const { bot, spins, status } = run({ tickets: [20, 0], options: { wheelKeepTickets: 20 }, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * MINUTE)
        expect(spins()).toEqual([])
        expect(status().reasonKey).toBe("statusWheelSpinNoTickets")

        applyPluginOptions(bot.botConfig.plugins.wheelSpin, { state: true, wheelKeepTickets: 18 })
        bot.events.emit("configModified")
        await vi.advanceTimersByTimeAsync(MINUTE)
        expect(spins().length).toBe(2)
    })

    test("stop a wheel that is switched off between two spins", async () => {
        const { bot, spins } = run({ tickets: [500, 0], prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * MINUTE)
        applyPluginOptions(bot.botConfig.plugins.wheelSpin, { state: true, wheelAffluence: false })
        bot.events.emit("configModified")
        const before = spins().length
        expect(before).toBeGreaterThan(0)
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(spins().length).toBe(before)
    })
})

describe("the tickets to use in each wheel event", () => {
    const options = { wheelMaxTickets: 3 }

    test("stop the wheel at that many tickets and say so", async () => {
        const { spins, held, status } = run({ tickets: [500, 0], options, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(5 * HOUR)
        expect(spins().length).toBe(3)
        expect(held.SLWT).toBe(497)
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusWheelSpinTicketLimit", params: { limit: 3 } })
    })

    test("are counted in tickets, 30 for a spin of the classic wheel, and per wheel", async () => {
        const { spins } = run({ tickets: [500, 500], options: { wheelClassic: true, wheelMaxTickets: 70 }, prize: ["STO", 1000], events: [wheelEvent(CLASSIC), wheelEvent(AFFLUENCE)] })
        await vi.advanceTimersByTimeAsync(5 * HOUR)
        expect(spins().filter(p => p.LWET == 0).length).toBe(2)
        expect(spins().filter(p => p.LWET == 1).length).toBe(70)
    })

    test("can be raised during the event, and the tickets already used still count", async () => {
        const { bot, spins } = run({ tickets: [500, 0], options, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(HOUR)
        applyPluginOptions(bot.botConfig.plugins.wheelSpin, { state: true, wheelMaxTickets: 5 })
        bot.events.emit("configModified")
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins().length).toBe(5)
    })

    test("are not handed back by a restart or a new day in the same event", async () => {
        const first = run({ tickets: [500, 0], options, prize: ["STO", 1000], events: [wheelEvent(AFFLUENCE, 40 * 3600)] })
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(first.spins().length).toBe(3)
        first.bot.events.emit("unload")

        const second = run({ tickets: [497, 0], options, prize: ["STO", 1000], at: "2026-11-22T10:00:00Z", events: [wheelEvent(AFFLUENCE, 16 * 3600)], carried: JSON.parse(JSON.stringify(first.lastReport())) })
        await vi.advanceTimersByTimeAsync(5 * HOUR)
        expect(second.spins()).toEqual([])
    })

    test("are not handed back when the game extends the event", async () => {
        const { bot, spins } = run({ tickets: [500, 0], options, prize: ["STO", 1000], events: [wheelEvent(AFFLUENCE, 2 * 3600)] })
        await vi.advanceTimersByTimeAsync(HOUR)
        bot.xtHandler.emit("sei", { E: [wheelEvent(AFFLUENCE, 6 * 3600)] }, 0)
        await vi.advanceTimersByTimeAsync(3 * HOUR)
        bot.xtHandler.emit("sei", { E: [wheelEvent(AFFLUENCE, 3 * 3600)] }, 0)
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins().length).toBe(3)
    })

    test("start again when the next event starts", async () => {
        const { bot, spins } = run({ tickets: [500, 0], options, prize: ["STO", 1000], events: [wheelEvent(AFFLUENCE, 2 * 3600)] })
        await vi.advanceTimersByTimeAsync(5 * HOUR)
        expect(spins().length).toBe(3)
        bot.xtHandler.emit("sei", { E: [wheelEvent(AFFLUENCE)] }, 0)
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins().length).toBe(6)
    })
})

describe("the tickets to keep", () => {
    test("stop the spinning at the count, counting the cost of one more spin", async () => {
        const { spins, held } = run({ options: { wheelKeepTickets: 10 }, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(spins().length).toBe(2)
        expect(held.SLWT).toBe(10)
    })

    test("keep every ticket when the count is not above the cost of a spin", async () => {
        const { spins, status, logs } = run({ tickets: [5, 0], options: { wheelKeepTickets: 5 }, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(logs, "the log says why, once").toEqual([["wheelKeepsTickets", 5]])
        expect(spins()).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusWheelSpinNoTickets", params: { keep: 5 } })
    })

    test("used up show in the status at once, and new ones start the wheel again", async () => {
        const { spins, status, held, bot } = run({ tickets: [3, 108], prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * MINUTE)
        expect(spins()).toHaveLength(3)
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusWheelSpinOutOfTickets" })
        held.SLWT = 2
        bot.xtHandler.emit("sce", [["SLWT", 2]], 0)
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins()).toHaveLength(5)
    })

    test("the game leaves out of its list are none", async () => {
        const { status } = run({ tickets: [NaN, 108] })
        await vi.advanceTimersByTimeAsync(2 * MINUTE)
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusWheelSpinOutOfTickets" })
        expect(en.statusWheelSpinOutOfTickets).toEqual(expect.any(String))
    })

    test("wait until the game has said how many tickets there are", async () => {
        const { spins, bot } = run({ tickets: [NaN, 0] })
        bot.xtHandler.removeAllListeners("sce")
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins()).toEqual([])
    })
})

describe("only while a wheel event runs", () => {
    test.each([
        ["no wheel event is listed", [{ EID: 101, RS: 40000 }]],
        ["the wheel has under a minute left", [wheelEvent(AFFLUENCE, 45)]],
        ["the wheel is in Pro mode", [wheelEvent(AFFLUENCE, 11 * 3600, { PMA: 1 })]],
    ])("nothing is sent when %s", async (_name, events) => {
        const { spins } = run({ events })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(spins()).toEqual([])
    })

    test("spinning stops when the event's own end time passes, even if the list is never refreshed", async () => {
        const { spins } = run({ events: [wheelEvent(AFFLUENCE, 20 * 60)], tickets: [500, 0], prize: ["STO", 1000], options: { wheelKeepTickets: 0 } })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        const count = spins().length
        expect(count).toBeGreaterThan(0)
        await vi.advanceTimersByTimeAsync(5 * HOUR)
        expect(spins().length).toBe(count)
    })

    test("an event that leaves the list stops the spinning, and its return starts it again", async () => {
        const { spins, bot } = run({ tickets: [500, 0], options: { wheelMaxPerDay: 3 }, prize: ["STO", 1000] })
        bot.xtHandler.emit("sei", { E: [] }, 0)
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins()).toEqual([])

        bot.xtHandler.emit("sei", { E: [wheelEvent(AFFLUENCE)] }, 0)
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins().length).toBe(3)
    })
})

describe("the classic wheel", () => {
    test("is spun with LWET 0 and its own tickets, 30 a spin", async () => {
        const { spins, held } = run({ options: { wheelClassic: true, wheelAffluence: false }, tickets: [0, 65], events: [wheelEvent(CLASSIC)], prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(spins()).toEqual([{ LWET: 0 }, { LWET: 0 }])
        expect(held.LWT).toBe(5)
    })

    test("stays off when the player never set it, since no spin of it has been captured", async () => {
        const { spins } = run({ tickets: [0, 65], events: [wheelEvent(CLASSIC)] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(spins()).toEqual([])
    })

    test("is left alone when it is switched off, and so is the other wheel", async () => {
        const { spins } = run({ options: { wheelClassic: false }, tickets: [0, 65], events: [wheelEvent(CLASSIC), wheelEvent(AFFLUENCE)] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(spins()).toEqual([])
    })

    test("both off sends nothing and says so", async () => {
        const { spins, status } = run({ options: { wheelClassic: false, wheelAffluence: false } })
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(spins()).toEqual([])
        expect(status().reasonKey).toBe("statusWheelSpinBothOff")
    })
})

describe("the daily limit", () => {
    test("caps the spins and starts again after midnight UTC", async () => {
        const { spins, status } = run({ tickets: [500, 0], options: { wheelMaxPerDay: 4 }, prize: ["STO", 1000], events: [wheelEvent(AFFLUENCE, 40 * 3600)] })
        await vi.advanceTimersByTimeAsync(10 * HOUR)
        expect(spins().length).toBe(4)
        expect(status()).toMatchObject({ reasonKey: "statusWheelSpinDayLimit", params: { limit: 4 } })

        await vi.advanceTimersByTimeAsync(6 * HOUR)
        expect(spins().length).toBe(8)
    })

    test("counts the spins of an earlier run that day, carried in the bot's status, so a restart doesn't hand the limit back", async () => {
        const options = { wheelMaxPerDay: 4 }
        const first = run({ tickets: [2, 0], options, prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(2 * HOUR)
        expect(first.spins().length).toBe(2)
        first.bot.events.emit("unload")

        const second = run({ tickets: [500, 0], options, prize: ["STO", 1000], at: "2026-11-21T18:00:00Z", carried: first.lastReport() })
        await vi.advanceTimersByTimeAsync(4 * HOUR)
        expect(second.spins().length).toBe(2)
        expect(second.status()).toMatchObject({ reasonKey: "statusWheelSpinDayLimit", params: { limit: 4 } })
    })

    test("starts again from nothing on a new UTC day, whatever the last run of the day before carried", async () => {
        const options = { wheelMaxPerDay: 4 }
        const first = run({ tickets: [500, 0], options, prize: ["STO", 1000], at: "2026-11-21T20:00:00Z" })
        await vi.advanceTimersByTimeAsync(HOUR)
        expect(first.spins().length).toBe(4)
        first.bot.events.emit("unload")
        const carried = first.lastReport()

        const sameDay = run({ tickets: [500, 0], options, prize: ["STO", 1000], at: "2026-11-21T23:00:00Z", carried })
        await vi.advanceTimersByTimeAsync(50 * MINUTE)
        expect(sameDay.spins()).toEqual([])
        sameDay.bot.events.emit("unload")

        const nextDay = run({ tickets: [500, 0], options, prize: ["STO", 1000], at: "2026-11-22T00:30:00Z", carried })
        await vi.advanceTimersByTimeAsync(4 * HOUR)
        expect(nextDay.spins().length).toBe(4)
    })
})

describe("a refusal or silence", () => {
    test.each([["an error reply", 95], ["no reply", null]])("%s is tried again within 4 minutes, and then not for an hour", async (_name, answer) => {
        const { spins, status } = run({ answer, tickets: [500, 0] })
        await vi.advanceTimersByTimeAsync(5 * MINUTE)
        expect(spins().length).toBe(2)
        expect(status().reasonKey).toBe("statusWheelSpinRefused")
        await vi.advanceTimersByTimeAsync(50 * MINUTE)
        expect(spins().length).toBe(2)
    })

    test("slows the spins down for the rest of the run", async () => {
        const answers = [0, 0, 95]
        const { spins, sentAt } = run({ answer: () => answers.shift() ?? 0, tickets: [500, 0], prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(spins().length).toBeGreaterThan(5)
        const gaps = sentAt.slice(1).map((at, i) => at - sentAt[i])
        expect(gaps[0]).toBeLessThan(1000)
        expect(Math.min(...gaps.slice(2))).toBeGreaterThanOrEqual(4000)
    })
})

describe("what the bot never sends", () => {
    test("a reply that puts the wheel in Pro mode ends the spinning, and no mode change or jackpot is sent", async () => {
        const { spins, bot, status } = run({ tickets: [500, 0], prize: ["STO", 1000], extra: { PMA: 1 } })
        await vi.advanceTimersByTimeAsync(3 * HOUR)
        expect(spins().length).toBe(1)
        expect(bot.sent.map(([cmd]) => cmd).filter(cmd => cmd != "lws")).toEqual([])
        expect(status().reasonKey).toBe("statusWheelSpinProMode")
    })

    test("only lws is ever sent, with both wheels running and every option on", async () => {
        const { bot } = run({ options: { wheelClassic: true }, tickets: [20, 90], events: [wheelEvent(CLASSIC), wheelEvent(AFFLUENCE)], prize: ["STO", 1000] })
        await vi.advanceTimersByTimeAsync(6 * HOUR)
        expect(bot.sent.length).toBeGreaterThan(0)
        expect(new Set(bot.sent.map(([cmd]) => cmd))).toEqual(new Set(["lws"]))
    })
})

describe("lifecycle", () => {
    test("after unload nothing is sent", async () => {
        const { spins, bot } = run()
        bot.events.emit("unload")
        await vi.advanceTimersByTimeAsync(24 * HOUR)
        expect(spins()).toEqual([])
    })

    test("a bot that is stopping sends nothing", async () => {
        const { spins } = run({ stopping: () => true })
        await vi.advanceTimersByTimeAsync(24 * HOUR)
        expect(spins()).toEqual([])
    })
})
