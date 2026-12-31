import { createRequire } from "node:module"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { startTowers, tower, castleAt, melee, ranged, tool } = require("./harness/army-bots.cjs")
const { fortressBot, KINGDOM } = require("./harness/fortress-bot.cjs")

const MINUTE = 60_000
const run = ms => vi.advanceTimersByTimeAsync(ms)
const troops = () => [melee(601, 50_000), ranged(603, 50_000), tool(614, 50_000, { wallBonus: "10" })]
const count = (bot, command) => bot.sent.filter(([sent]) => sent == command).length
const HOLDS = "statusStationHoldsAttacks"

beforeEach(() => { for (const level of ["warn", "info", "log", "error", "debug"]) vi.spyOn(console, level).mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

// 30 Dec 2026: the tower plugin opened 111 attack screens in 45 s from a castle Auto Station had locked, and the account was banned.
describe("a castle Auto Station has locked while the troops are away", () => {
    beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-30T21:58:00Z") }))

    test("towers: no attack screen is opened, and the attacks go on once the castle is unlocked", async () => {
        const map = Array.from({ length: 8 }, (_, i) => tower(610 + i, 600))
        const game = startTowers({}, { castles: [castleAt(0, 1, 600, 600, { name: "Ironhold", inventory: troops() })], map, commanders: 2, realQueue: true, realScreen: true })
        game.castleLock.lockCastle(0, 600, 600)
        await run(10 * MINUTE)
        expect(count(game.bot, "adi")).toBe(0)
        expect(game.sent).toEqual([])
        expect(game.statuses.at(-1)).toMatchObject({ state: "waiting", reasonKey: HOLDS, params: { castle: "Ironhold" } })

        game.castleLock.unlockCastle(0, 600, 600)
        await run(5_000)
        expect(game.sent.length).toBeGreaterThan(0)
    })

    test("fortresses: no attack screen is opened, no commander is held, and the attacks go on once the castle is unlocked", async () => {
        const game = fortressBot()
        const { lockCastle, unlockCastle } = require("../castleLock.js")
        lockCastle(KINGDOM, 600, 600)
        await run(10 * MINUTE)
        expect(count(game.bot, "abi")).toBe(0)
        expect(game.log.filter(line => line.startsWith("look")), "no fortress is looked at").toEqual([])
        expect(count(game.bot, "cra")).toBe(0)
        expect(game.pool.held, "Auto Station may need the commander").toBe(false)
        expect(game.statuses.at(-1)).toMatchObject({ state: "waiting", reasonKey: HOLDS })

        unlockCastle(KINGDOM, 600, 600)
        await run(30_000)
        expect(count(game.bot, "cra")).toBe(1)
    })

    test("a castle locked between the screen and the send is not tried again while it is locked", async () => {
        const game = fortressBot({ screenRefusal: () => void require("../castleLock.js").lockCastle(KINGDOM, 600, 600) })
        await run(10 * MINUTE)
        expect(count(game.bot, "abi")).toBe(1)
        expect(count(game.bot, "cra")).toBe(0)
    })

    test("fortresses: with troops to spare but no safe time to come home, no screen is opened, and the attacks go on once it is over", async () => {
        const game = fortressBot()
        const { guardCastle, unlockCastle } = require("../castleLock.js")
        guardCastle(KINGDOM, 600, 600, { kind: "away", until: () => Infinity, stays: () => new Map() })
        await run(10 * MINUTE)
        expect(count(game.bot, "abi")).toBe(0)
        expect(count(game.bot, "cra")).toBe(0)
        expect(game.log.filter(line => line.startsWith("look")).length, "one look per 3-minute wait at most").toBeLessThanOrEqual(4)
        expect(game.pool.held).toBe(false)

        unlockCastle(KINGDOM, 600, 600)
        await run(30_000)
        expect(count(game.bot, "cra")).toBe(1)
    })
})
