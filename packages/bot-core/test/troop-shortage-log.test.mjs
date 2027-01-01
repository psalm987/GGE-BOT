import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { BotNotice } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { Notify, PluginMemory } = require("../actions.json")

afterEach(() => vi.useRealTimers())

test("a castle's shortage is news once an hour, however many attacks leave in between", () => {
    vi.useFakeTimers()
    const { mod: { shortageIsNews, endShortage } } = loadModule("troopShortage.js")
    const home = { id: 1 }, outpost = { id: 2 }
    expect([shortageIsNews("a.js", home), shortageIsNews("a.js", home), shortageIsNews("a.js", outpost), shortageIsNews("b.js", home)]).toEqual([true, false, true, true])
    vi.advanceTimersByTime(61 * 60_000)
    expect([shortageIsNews("a.js", home), shortageIsNews("a.js", home)]).toEqual([true, false])
    // A castle short of troops sends an attack each time an army comes home, and is short again right after.
    endShortage("a.js")
    expect(shortageIsNews("a.js", home)).toBe(false)
    vi.advanceTimersByTime(61 * 60_000)
    expect(shortageIsNews("a.js", home)).toBe(true)
})

test("the log names the plugin, the castle and what a wave plan lacks: once an hour, or at once when it lacks something else", () => {
    vi.useFakeTimers()
    const { mod: { sayPlanShort } } = loadModule("troopShortage.js")
    const lines = []
    require("../pluginStatus.js").statusReports.on("log", (...line) => lines.push(line))
    const castle = { id: 7, areaInfo: { x: 1, y: 2, extraData: [0, 0, 0, 0, 0, 0, 0, "Alpha Keep"] } }
    const say = missing => sayPlanShort("/plugins/attackKhan.js", castle, missing)
    for (const missing of [[614], [614], [], [614, 215]])
        say(missing)
    expect(lines).toEqual([
        ["attackKhan", 1, ["armyPlanShort", "#614 (Alpha Keep)"]],
        ["attackKhan", 1, ["armyPlanShort", "#614, #215 (Alpha Keep)"]],
    ])
    vi.advanceTimersByTime(61 * 60_000)
    say([614])
    expect(lines).toHaveLength(3)
})

describe("a shortage that lasts", () => {
    const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
    const castle = { id: 7, areaInfo: { x: 1, y: 2, extraData: [0, 0, 0, 0, 0, 0, 0, "Alpha Keep"] } }
    const FILE = "/plugins/attackKhan.js"

    /** One bot's life on the account after another: each run starts with what the runs before kept, as the runner hands it over. */
    function account() {
        vi.useFakeTimers()
        vi.setSystemTime(new Date("2026-12-26T08:00:00Z"))
        const kept = {}, notices = []
        const start = () => {
            const bot = fakeBot()
            bot.botConfig.pluginMemory = structuredClone(kept)
            const postMessage = ([type, message]) => {
                if (type == Notify)
                    notices.push(message)
                if (type == PluginMemory)
                    kept[message.plugin] = { [message.key]: message.value ?? undefined }
            }
            const { mod } = loadModule("troopShortage.js", { bot, parentPort: { postMessage, on() {} } })
            return {
                ...mod,
                stayShort(time, files = [FILE]) {
                    for (let passed = 0; passed < time; passed += 5 * MINUTE) {
                        files.forEach(file => mod.noteShortage(file, castle))
                        vi.advanceTimersByTime(5 * MINUTE)
                    }
                },
            }
        }
        return { start, lasting: () => notices.filter(({ data }) => data.lasting), notices }
    }

    test("is told once as lasting, after 3 days, however often the bot restarts", () => {
        const { start, lasting } = account()
        for (let i = 0; i < 5; i++)
            start().stayShort(14 * HOUR)
        expect(lasting()).toEqual([])
        start().stayShort(3 * HOUR)
        expect(lasting()).toMatchObject([{ kind: "troops_short", data: { plugin: "attackKhan", castle: "Alpha Keep", missing: [], lasting: true } }])
        expect(BotNotice.safeParse(lasting()[0]).success).toBe(true)
        start().stayShort(4 * DAY)
        expect(lasting()).toHaveLength(1)
    })

    test("plugins that have been short equally long share the notice", () => {
        const { start, lasting } = account()
        start().stayShort(3 * DAY + HOUR, [FILE, "/plugins/attackNomads.js"])
        expect(lasting()).toMatchObject([{ data: { plugin: "attackKhan", more: [{ plugin: "attackNomads" }] } }])
    })

    test("counts from anew once an attack has left, also for the next run", () => {
        const { start, lasting } = account()
        const first = start()
        first.stayShort(2 * DAY)
        first.endShortage(FILE)
        start().stayShort(2 * DAY)
        expect(lasting()).toEqual([])
        start().stayShort(DAY + HOUR)
        expect(lasting()).toHaveLength(1)
    })

    test("goes on over a night off, and counts from anew after more than a day", () => {
        const night = account()
        night.start().stayShort(2 * DAY)
        vi.advanceTimersByTime(10 * HOUR)
        night.start().stayShort(DAY)
        expect(night.lasting()).toHaveLength(1)

        const week = account()
        week.start().stayShort(2 * DAY)
        vi.advanceTimersByTime(7 * DAY)
        week.start().stayShort(2 * DAY)
        expect(week.lasting()).toEqual([])
    })
})
