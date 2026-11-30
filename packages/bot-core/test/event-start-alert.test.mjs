import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { EventStarted } = require("../actions.json")

afterEach(() => vi.useRealTimers())

const NOW = Date.parse("2031-02-03T04:00:00Z")

function alertingBot() {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const messages = []
    const bot = fakeBot()
    loadModule("eventStartAlert.js", { bot, parentPort: { postMessage: message => messages.push(message), on() {} } })
    const list = async (...E) => {
        bot.xtHandler.emit("sei", { E }, 0)
        await vi.advanceTimersByTimeAsync(0)
    }
    const load = async () => {
        bot.events.emit("load")
        await vi.advanceTimersByTimeAsync(0)
    }
    const started = () => messages.filter(([type]) => type == EventStarted).map(([, payload]) => payload)
    return { list, load, started }
}

describe("a game event starting, reported to the runner", () => {
    test("an event that was already running when the bot logged in is reported as found at login, with when it ends", async () => {
        const { list, load, started } = alertingBot()
        await load()
        await list({ EID: 72, RS: 3600 })

        expect(started()).toEqual([{ eventId: 72, endsAt: NOW + 3600_000, atLogin: true }])
    })

    test("an event that begins while the bot is connected is reported as a live start", async () => {
        const { list, load, started } = alertingBot()
        await load()
        await list({ EID: 72, RS: 3600 })
        await vi.advanceTimersByTimeAsync(10 * 60_000)

        await list({ EID: 72, RS: 3000 }, { EID: 80, RS: 2.8 * 86400 })

        expect(started()).toEqual([
            { eventId: 72, endsAt: NOW + 3600_000, atLogin: true },
            { eventId: 80, endsAt: NOW + 10 * 60_000 + Math.round(2.8 * 86400 * 1000), atLogin: false },
        ])
    })

    test("events in a list that came during the login are reported as found at login", async () => {
        const { list, load, started } = alertingBot()
        const listed = list({ EID: 72, RS: 3600 })
        await vi.advanceTimersByTimeAsync(4500)
        await load()
        await listed

        expect(started()).toEqual([{ eventId: 72, endsAt: NOW + 4500 + 3600_000, atLogin: true }])
    })

    test("the first list, coming long after a login that stopped waiting for it, reports its events as found, not started", async () => {
        const { list, load, started } = alertingBot()
        await load()
        await vi.advanceTimersByTimeAsync(2 * 60_000)

        await list({ EID: 72, RS: 3600 })

        expect(started()).toEqual([{ eventId: 72, endsAt: NOW + 2 * 60_000 + 3600_000, atLogin: true }])
    })

    test("an event a later list adds is a live start, however soon after the login", async () => {
        const { list, load, started } = alertingBot()
        await load()
        await list({ EID: 72, RS: 3600 })
        await vi.advanceTimersByTimeAsync(5000)

        await list({ EID: 72, RS: 3595 }, { EID: 80, RS: 7200 })

        expect(started()).toEqual([
            { eventId: 72, endsAt: NOW + 3600_000, atLogin: true },
            { eventId: 80, endsAt: NOW + 5000 + 7200_000, atLogin: false },
        ])
    })

    test("an event that stops is not reported", async () => {
        const { list, load, started } = alertingBot()
        await load()
        await list({ EID: 72, RS: 3600 })
        await list()

        expect(started()).toHaveLength(1)
    })

    test("each event of a list is reported once, and an event with no end time is left out", async () => {
        const { list, load, started } = alertingBot()
        await load()
        await list({ EID: 72, RS: 3600 }, { EID: 80, RS: 7200 }, { EID: 106 })

        expect(started().map(s => s.eventId)).toEqual([72, 80])
    })
})
