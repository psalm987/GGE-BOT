import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot, applyPluginOptions } = require("./harness/load.cjs")
const { startTowers, tower, castleAt, melee, ranged, tool, BARON } = require("./harness/army-bots.cjs")
const { PluginMemory, PluginStatus } = require("../actions.json")
const { towerLevel, victoriesFor, TOP_LEVELS, BASE_LEVELS } = require("../towers.js")
const { targetLevel, listedTowers, levellerHas } = require("../levellerQueue.js")

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE
const MAIN = 1, OUTPOST = 12
const MARCH = 60
const INVALID_POSITION = 6, GENERAL_ERROR = 1
const run = ms => vi.advanceTimersByTimeAsync(ms)
const inventory = () => [melee(601, 50_000), ranged(603, 50_000), tool(614, 50_000, { wallBonus: "10" })]
const row = (targetX, targetY) => ({ targetX, targetY })

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-11-18T12:00:00Z") })
    for (const level of ["warn", "info", "log"]) vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

/**
 * Runs the Leveller against a stand-in game. An attack lands after MARCH seconds: the tower gains a victory when
 * `wins()` is true, and waits `cooldown` seconds either way. `refuse(cra)` may name the error a send fails with,
 * `skips` are the lengths in seconds of the time skips held, and `memory` is what an earlier run kept.
 */
function startLeveller(options, { map, castles = [castleAt(0, 1, 100, 100, { inventory: inventory() })], wins = () => true, refuse = () => undefined, cooldown = 0, countedAfter = 0, skips = [], memory = {}, lookResult = () => 0, used = 0, freeCommanders = 1 }) {
    const bot = fakeBot()
    const settings = { state: true, targetLevel: 3, ...options }
    Object.assign(bot.botConfig, { ggeConfig: { humanize: {} }, plugins: { attackLeveller: settings, attack: { attackLimit: "3500" }, skips: {} }, pluginMemory: { attackLeveller: memory } })
    bot.playerInfo.level = 70
    const movements = [], movementEvents = new EventEmitter()
    const sent = [], statuses = [], looks = [], spent = []
    const kept = { ...memory }
    const seen = area => ({ ...area, extraData: [0, area.extraData[1], Math.max(0, Math.ceil(((area.readyAt ?? 0) - Date.now()) / SECOND))], timeSinceRequest: Date.now() })
    for (const area of map)
        area.readyAt = Date.now() + area.extraData[2] * SECOND
    const protocols = {
        castles, movements, movementEvents, resources: { pegasusTicket: 5, coins: 1e6 }, ClassTypes: {},
        AreaType: { barron: BARON, mainCastle: MAIN, externalKingdom: OUTPOST },
        KingdomID: { greatEmpire: 0, burningSands: 1, everWinterGlacier: 2, firePeaks: 3, 0: "Great Empire", 1: "Burning Sands" },
        ClientCommands: {
            preSpyInfo: async (x, y) => {
                looks.push([x, y])
                const refused = lookResult(x, y)
                if (refused)
                    return { result: refused }
                const area = map.find(area => area.x == x && area.y == y)
                return area ? { areaInfo: seen(area), result: 0 } : { result: INVALID_POSITION }
            },
            skipTarget: async (type, x, y, kingdomID, skip) => {
                spent.push(skip)
                const area = map.find(area => area.x == x && area.y == y)
                area.readyAt -= skip * SECOND
                return { areaInfo: seen(area), result: 0 }
            },
        },
    }
    const horses = [{ wodID: 1, costFactorC1: "1", costFactorC2: "0", unitBoost: "10" }, { wodID: 2, costFactorC1: "1", costFactorC2: "0", unitBoost: "5" }]
    const engine = loadModule("plugins/attack/attack.js", { bot, items: { horses }, extra: { protocols } }).mod
    const attack = {
        ...engine,
        accountLimits: () => ({ used, limit: 3500, resting: false }),
        refuseLockedCastle() {}, waitForCastleUnlock: async () => {}, waitForCastleTroops: () => new Promise(resolve => setTimeout(resolve, MINUTE)),
        waitToAttack: job => job(),
        openAttackScreen: async (castle, areaInfo, kingdomID, commander) => commander,
        sendAttack: async (cra, kingdomID, x, y) => {
            const refused = refuse(cra)
            if (refused)
                throw refused
            sent.push({ x, y, at: Date.now(), cra: structuredClone(cra) })
            const march = { kingdomID, targetAttack: { x, y } }
            movements.push(march)
            const won = wins()
            setTimeout(() => {
                movements.splice(movements.indexOf(march), 1)
                const area = map.find(area => area.x == x && area.y == y)
                setTimeout(() => { area.extraData[1] += won ? 1 : 0 }, countedAfter * SECOND)
                area.readyAt = Date.now() + cooldown * SECOND
            }, MARCH * SECOND)
            return { AAM: { UM: { L: { VIS: 0 } }, M: { KID: kingdomID, TA: [0, x, y], TT: MARCH, PT: 0 } } }
        },
    }
    const commander = {
        waitForCommanderAvailable: async () => ({ lordID: 9, getEffects: () => ({}) }), freeCommander() {}, commanderRefused() {}, freeCommanderCount: () => freeCommanders,
    }
    const pouch = [...skips]
    const skipModule = {
        haveEnoughSkips: left => pouch.reduce((sum, skip) => sum + skip, 0) >= left,
        spendSkip: () => pouch.shift(), skipRefused: () => false,
    }
    loadModule("plugins/attack/attackLeveller.js", {
        bot, items: { horses },
        parentPort: {
            postMessage([type, payload]) {
                if (type == PluginMemory) payload.value === null ? delete kept[payload.key] : kept[payload.key] = payload.value
                if (type == PluginStatus) statuses.push(payload)
            },
            on() {},
        },
        extra: { protocols, "protocols.js": protocols, "./attack.js": attack, "./attack": attack, "../commander.js": commander, "../commander": commander, "../skips.js": skipModule },
    })
    bot.events.emit("load")
    return { sent, statuses, looks, spent, kept, map, settings, last: () => statuses.at(-1) }
}
const targets = game => game.sent.map(({ x, y }) => [x, y])

describe("the level the Leveller works towards", () => {
    test.each([0, 1, 2, 3])("kingdom %i: the victories for a level are the fewest that reach it", kingdom => {
        for (let level = BASE_LEVELS[kingdom] + 1; level <= TOP_LEVELS[kingdom]; level++) {
            const wins = victoriesFor(level, kingdom)
            expect(towerLevel(wins, kingdom)).toBeGreaterThanOrEqual(level)
            expect(towerLevel(wins - 1, kingdom)).toBeLessThan(level)
        }
    })

    test("is 70 until the player sets one, and never more than the kingdom's top level", () => {
        expect(targetLevel({}, 0)).toBe(70)
        expect(targetLevel({}, 2)).toBe(51)
        expect(targetLevel({ targetLevel: 81 }, 1)).toBe(61)
        expect(targetLevel({ targetLevel: 2 }, 3)).toBe(46)
    })

    test("a tower listed twice counts once, and an empty row not at all", () => {
        expect(listedTowers({ levelTowers: [row(5, 6), row(1, 2), row(5, 6), row(null, 3), {}] })).toEqual([{ x: 5, y: 6 }, { x: 1, y: 2 }])
        expect(listedTowers({})).toEqual([])
    })
})

describe("the Leveller", () => {
    test("finishes the first tower before it starts the next, one attack at a time", async () => {
        const game = startLeveller({ levelTowers: [row(120, 100), row(101, 100)] }, { map: [tower(120, 100), tower(101, 100)] })
        await run(HOUR)
        const needed = victoriesFor(3, 0)
        expect(targets(game)).toEqual([...Array(needed).fill([120, 100]), ...Array(needed).fill([101, 100])])
        for (let i = 1; i < game.sent.length; i++)
            expect(game.sent[i].at - game.sent[i - 1].at).toBeGreaterThan(MARCH * SECOND)
        expect(game.last()).toMatchObject({ state: "stopped", reasonKey: "statusLevellerDone", params: { done: 2, total: 2, target: 3 } })
    })

    test("leaves a tower that is already at the level alone", async () => {
        const game = startLeveller({ levelTowers: [row(120, 100), row(101, 100)] }, { map: [tower(120, 100, { victories: 500 }), tower(101, 100, { victories: victoriesFor(3, 0) - 1 })] })
        await run(10 * MINUTE)
        expect(targets(game)).toEqual([[101, 100]])
    })

    test("passes over coordinates with no tower", async () => {
        const game = startLeveller({ levelTowers: [row(7, 7), row(101, 100)] }, { map: [tower(101, 100)] })
        await run(HOUR)
        expect(targets(game)).toEqual(Array(victoriesFor(3, 0)).fill([101, 100]))
        expect(game.last().params).toMatchObject({ done: 1, total: 2 })
        expect(console.warn).toHaveBeenCalledWith("levellerNoTower", 7, ":", 7)
    })

    test("waits for a tower that cannot be attacked yet, and says how much is left", async () => {
        const game = startLeveller({ levelTowers: [row(101, 100)] }, { map: [tower(101, 100, { wait: 600 })] })
        await run(9 * MINUTE)
        expect(game.sent).toEqual([])
        expect(game.statuses[0]).toMatchObject({ state: "waiting", reasonKey: "statusLevellerCooling", params: { x: 101, y: 100, level: 1, target: 3, wins: victoriesFor(3, 0), minutes: 10, done: 0, total: 1 } })
        await run(2 * MINUTE)
        expect(game.sent).toHaveLength(1)
    })

    test("attacks from the source castle, in its kingdom", async () => {
        const castles = [castleAt(0, 1, 100, 100, { inventory: inventory() }), castleAt(1, 2, 300, 300, { type: OUTPOST, inventory: inventory() })]
        const game = startLeveller({ levelTowers: [row(301, 300)], sourceCastle: { kingdom: 1, id: 2 }, targetLevel: 36 }, { castles, map: [tower(301, 300)] })
        await run(10 * MINUTE)
        expect(game.sent.map(({ cra }) => [cra.SX, cra.SY, cra.KID])).toEqual([[300, 300, 1]])
        expect(game.last().params).toMatchObject({ target: 36, done: 1 })
    })

    test.each([
        ["no towers are listed", { levelTowers: [] }, "statusLevellerNoTowers"],
        ["the kingdom has no towers", { levelTowers: [row(1, 1)], sourceCastle: { kingdom: 4, id: 9 } }, "statusLevellerKingdom"],
        ["the kingdom has no castle", { levelTowers: [row(1, 1)], sourceCastle: { kingdom: 2, id: 9 } }, "statusTowersNoCastle"],
    ])("sends and looks at nothing when %s", async (_, options, reasonKey) => {
        const game = startLeveller(options, { map: [tower(1, 1)] })
        await run(10 * MINUTE)
        expect([game.sent, game.looks]).toEqual([[], []])
        expect(game.last()).toMatchObject({ state: "stopped", reasonKey })
    })

    test("takes up a tower added while it runs", async () => {
        const game = startLeveller({ levelTowers: [] }, { map: [tower(101, 100)] })
        await run(5 * MINUTE)
        applyPluginOptions(game.settings, { ...game.settings, levelTowers: [row(101, 100)] })
        await run(2 * MINUTE)
        expect(game.sent.length).toBeGreaterThan(0)
    })
})

describe("a look at a tower", () => {
    test("the game refused is asked again, and says nothing about the tower", async () => {
        let refusals = 1
        const game = startLeveller({ levelTowers: [row(101, 100), row(120, 100)] }, { map: [tower(101, 100), tower(120, 100)], lookResult: () => refusals-- > 0 ? GENERAL_ERROR : 0 })
        await run(3 * MINUTE)
        expect(targets(game)[0]).toEqual([101, 100])
        expect(console.warn).not.toHaveBeenCalledWith("levellerNoTower", 101, ":", 100)
    })

    test("right after a won attack may not show the win yet", async () => {
        const game = startLeveller({ levelTowers: [row(101, 100)], targetLevel: 20 }, { map: [tower(101, 100)], countedAfter: 6 })
        await run(20 * MINUTE)
        expect(game.sent.length).toBeGreaterThan(5)
        expect(console.warn).not.toHaveBeenCalledWith("levellerLost", 101, ":", 100)
    })
})

describe("time skips", () => {
    const map = () => [tower(101, 100, { wait: 3600 })]

    test("are spent on the wait when they cover all of it", async () => {
        const game = startLeveller({ levelTowers: [row(101, 100)], useTimeSkips: true }, { map: map(), skips: [1800, 1800] })
        await run(MINUTE)
        expect(game.spent).toEqual([1800, 1800])
        expect(game.sent).toHaveLength(1)
    })

    test("are kept when they are too few, and when the setting is off", async () => {
        for (const [useTimeSkips, skips] of [[true, [1800]], [false, [1800, 1800]]]) {
            const game = startLeveller({ levelTowers: [row(101, 100)], useTimeSkips }, { map: map(), skips })
            await run(10 * MINUTE)
            expect([game.spent, game.sent]).toEqual([[], []])
        }
    })
})

test.each([["the account's daily cap is reached", { used: 3500 }], ["no commander is free", { freeCommanders: 0 }]])("no time skip is spent while %s", async (_, state) => {
    const game = startLeveller({ levelTowers: [row(101, 100)], useTimeSkips: true }, { map: [tower(101, 100, { wait: 3600 })], skips: [1800, 1800], ...state })
    await run(10 * MINUTE)
    expect(game.spent).toEqual([])
})

describe("the Leveller stops itself", () => {
    const options = { levelTowers: [row(101, 100), row(120, 100)] }
    const map = () => [tower(101, 100), tower(120, 100)]

    test("after 3 attacks lost in a row on a tower, for 24 hours", async () => {
        const game = startLeveller(options, { map: map(), wins: () => false })
        await run(23 * HOUR)
        expect(targets(game)).toEqual(Array(3).fill([101, 100]))
        expect(game.last()).toMatchObject({ state: "stopped", reasonKey: "statusLevellerBeaten", params: { x: 101, y: 100, losses: 3, level: 1 } })
        await run(2 * HOUR)
        expect(game.sent.length).toBe(6)
    })

    test("but losses from before a settings change don't count", async () => {
        const game = startLeveller(options, { map: map(), wins: () => false })
        await run(2.5 * MINUTE)
        expect(game.kept.losses.count).toBe(2)
        applyPluginOptions(game.settings, { ...game.settings, minTroops: 500 })
        await run(1.5 * MINUTE)
        expect(game.kept.losses.count).toBe(1)
    })

    test("but not when a won attack comes between the lost ones", async () => {
        const results = [false, false, true, false, false, true]
        const game = startLeveller({ ...options, targetLevel: 20 }, { map: map(), wins: () => results.shift() ?? true })
        await run(15 * MINUTE)
        expect(game.sent.length).toBeGreaterThan(6)
        expect(game.statuses.some(({ state }) => state == "stopped")).toBe(false)
    })

    test("after 10 attacks the game refused in 24 hours, 5 minutes apart", async () => {
        const tries = []
        const game = startLeveller(options, { map: map(), refuse: () => { tries.push(Date.now()); return "INVALID_PARAMETER_VALUE" } })
        await run(5 * HOUR)
        expect(tries).toHaveLength(10)
        for (let i = 1; i < tries.length; i++)
            expect(tries[i] - tries[i - 1]).toBeGreaterThanOrEqual(5 * MINUTE)
        expect(game.last()).toMatchObject({ state: "stopped", reasonKey: "statusLevellerRefused", params: { refusals: 10 } })
    })

    test("and stays stopped after a reconnect, until a setting changes", async () => {
        const first = startLeveller(options, { map: map(), wins: () => false })
        await run(HOUR)
        const second = startLeveller(options, { map: map(), memory: structuredClone(first.kept) })
        await run(HOUR)
        expect(second.sent).toEqual([])
        applyPluginOptions(second.settings, { ...second.settings, targetLevel: 2 })
        await run(2 * MINUTE)
        expect(second.sent.length).toBeGreaterThan(0)
    })

    test("and a reconnect during a march neither repeats the attack nor loses its result", async () => {
        const first = startLeveller(options, { map: map(), wins: () => false })
        await run(10 * SECOND)
        const towers = map()
        const second = startLeveller(options, { map: towers, memory: structuredClone(first.kept) })
        await run(40 * SECOND)
        expect(second.sent).toEqual([])
        await run(30 * SECOND)
        expect(second.kept.losses).toMatchObject({ count: 1 })
    })
})

describe("the Towers plugins leave the Leveller's towers alone", () => {
    const leveller = over => ({ state: true, levelTowers: [row(101, 100)], targetLevel: 20, ...over })
    const area = (victories = 0) => tower(101, 100, { victories })

    test("only while the Leveller is on and the tower is below its level, in its kingdom", () => {
        expect(levellerHas({ attackLeveller: leveller() }, 0, area())).toBe(true)
        expect(levellerHas({ attackLeveller: leveller({ state: false }) }, 0, area())).toBe(false)
        expect(levellerHas({ attackLeveller: leveller() }, 1, area())).toBe(false)
        expect(levellerHas({ attackLeveller: leveller() }, 0, area(victoriesFor(20, 0)))).toBe(false)
        expect(levellerHas({ attackLeveller: leveller() }, 0, tower(102, 100))).toBe(false)
        expect(levellerHas({}, 0, area())).toBe(false)
    })

    test.each([["with it on", leveller(), [[103, 100]]], ["with it off", leveller({ state: false }), [[101, 100], [103, 100]]]])("%s", async (_, attackLeveller, expected) => {
        const game = startTowers({ state: true, distance: 10, useTimeSkips: true }, {
            castles: [castleAt(0, 1, 100, 100, { inventory: inventory() })], map: [area(), tower(103, 100)], commanders: 2,
        })
        game.bot.botConfig.plugins.attackLeveller = attackLeveller
        await run(5 * MINUTE)
        expect(game.sent.map(cra => [cra.TX, cra.TY])).toEqual(expected)
    })
})
