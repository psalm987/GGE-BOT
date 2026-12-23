import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const ActionType = require("../actions.json")
const { AreaType } = require("../areaTypes.js")

beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-20T12:00:00Z") })
    vi.spyOn(console, "debug").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const MINUTE = 60_000
class Lord { constructor(e) { this.lordID = e.ID; this.lordPosition = e.VIS } }
const BARONS = "/plugins/attack/attackBarronsBurningSands.js"

/**
 * The real commander pool with three commanders (lord ids 1 to 3, numbers 1 to 3), and what it told the owner.
 * `plugins` are the bot's plugins and whether each is on; `skip` is the setting, unset by default.
 */
function pool({ plugins = { attackBarronsBurningSands: true }, skip } = {}) {
    const bot = fakeBot()
    for (const [key, on] of Object.entries(plugins))
        bot.botConfig.plugins[key] = { state: on }
    if (skip !== undefined)
        bot.botConfig.plugins.commander = { skipOutsideCommanders: skip }
    const movementEvents = new EventEmitter()
    const movements = []
    const notices = []
    const parentPort = { postMessage: ([action, body]) => action == ActionType.Notify && notices.push(body), on() {} }
    const { mod } = loadModule("plugins/commander.js", { bot, parentPort, extra: { "protocols.js": { ClassTypes: { Lord }, movementEvents, movements, syncMovements: async () => true } } })
    bot.xtHandler.emit("gli", { C: [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }, { ID: 3, VIS: 2 }] }, 0)
    /** A march that left `ago` ms before now, to a target of `type`. */
    const march = (lordID, { type = AreaType.barron, travel = 5 * MINUTE, ago = 0, home = false, advisor } = {}) => ({
        lord: { lordID }, advisor, owner: { ownerID: 7 }, targetOwner: { ownerID: home ? 7 : -1 }, targetAttack: { type },
        totalTime: travel, arrivesAt: Date.now() - ago + travel, endsAt: Date.now() - ago + travel,
    })
    const send = (lordID, options) => {
        const movement = march(lordID, options)
        movements.push(movement)
        movementEvents.emit("outgoing", movement)
        return movement
    }
    /** The commander's army is back: its march home ends. */
    const homeAgain = (lordID, options) => {
        for (let i = movements.length - 1; i >= 0; i--)
            if (movements[i].lord.lordID == lordID)
                movements.splice(i, 1)
        movementEvents.emit("return", march(lordID, { ...options, home: true }))
    }
    const free = () => {
        const taken = []
        for (let lord; (lord = mod.takeFreeCommander("")); )
            taken.push(lord.lordID)
        taken.forEach(id => mod.freeCommander(id))
        return taken.sort()
    }
    /** A plugin asks for a commander, as every attack plugin does before it attacks, and gives it back. */
    const pluginAsks = async (plugin = BARONS) => mod.freeCommander((await mod.waitForCommanderAvailable("", undefined, undefined, plugin)).lordID)
    /** protocols.js lists a march it knows again, the same object, when its army becomes visible. */
    const resight = movement => movementEvents.emit("outgoing", movement)
    return { ...mod, bot, send, resight, homeAgain, free, pluginAsks, notices }
}

/** Past the first minutes online, when the marches the login lists are not news. */
const settle = () => vi.advanceTimersByTimeAsync(3 * MINUTE)

describe("a commander something else sends", () => {
    test("stays out of the pool for an hour from its march, even once its army is home", async () => {
        const commanders = pool()
        await settle()
        commanders.send(2)
        commanders.homeAgain(2)
        await vi.advanceTimersByTimeAsync(58 * MINUTE)
        expect(commanders.free()).toEqual([1, 3])
        await vi.advanceTimersByTimeAsync(3 * MINUTE)
        expect(commanders.free()).toEqual([1, 2, 3])
    })

    test("is away an hour from its last march, so a second march an advisor makes keeps it out longer", async () => {
        const commanders = pool()
        await settle()
        commanders.send(2)
        commanders.homeAgain(2)
        await vi.advanceTimersByTimeAsync(40 * MINUTE)
        commanders.send(2)
        commanders.homeAgain(2)
        await vi.advanceTimersByTimeAsync(40 * MINUTE)
        expect(commanders.free()).toEqual([1, 3])
    })

    test("with the setting off, is back in the pool once its army is home", async () => {
        const commanders = pool({ skip: false })
        await settle()
        commanders.send(2)
        expect(commanders.free()).toEqual([1, 3])
        commanders.homeAgain(2)
        expect(commanders.free()).toEqual([1, 2, 3])
    })

    test("is no outside use when the bot sent it, when its march was already out at login, or when it marches home", async () => {
        const commanders = pool()
        const before = commanders.send(3, { ago: 20 * MINUTE })
        await settle()
        const lord = commanders.takeFreeCommander("")
        commanders.send(lord.lordID)
        commanders.send(2, { home: true })
        commanders.homeAgain(lord.lordID)
        commanders.homeAgain(2)
        commanders.homeAgain(before.lord.lordID)
        expect(commanders.free()).toEqual([1, 2, 3])
        expect(commanders.notices).toEqual([])
    })

    test("is no outside use when it is a march the bot sent, sighted again", async () => {
        const commanders = pool()
        await settle()
        await commanders.pluginAsks()
        const lord = commanders.takeFreeCommander("")
        const movement = commanders.send(lord.lordID)
        vi.advanceTimersByTime(10_000)
        commanders.resight(movement)
        commanders.homeAgain(lord.lordID)
        expect(commanders.free()).toContain(lord.lordID)
        expect(commanders.notices).toEqual([])
    })

    test("a commander the game refuses once stays out 3 minutes, as a march home can race the game's own count", async () => {
        for (const skip of [undefined, false]) {
            const commanders = pool({ skip })
            await settle()
            const lord = commanders.takeFreeCommander("")
            commanders.commanderRefused(lord.lordID)
            await vi.advanceTimersByTimeAsync(2 * MINUTE)
            expect(commanders.free(), `setting ${skip}`).not.toContain(lord.lordID)
            await vi.advanceTimersByTimeAsync(2 * MINUTE)
            expect(commanders.free(), `setting ${skip}`).toContain(lord.lordID)
        }
    })

    test("a commander the game refuses again within an hour stays out an hour with the setting on, 3 minutes with it off", async () => {
        for (const [skip, back] of [[undefined, 61 * MINUTE], [false, 4 * MINUTE]]) {
            const commanders = pool({ skip })
            await settle()
            const lord = commanders.takeFreeCommander("")
            commanders.commanderRefused(lord.lordID)
            await vi.advanceTimersByTimeAsync(50 * MINUTE)
            commanders.takeFreeCommander("")
            commanders.commanderRefused(lord.lordID)
            await vi.advanceTimersByTimeAsync(back - 2 * MINUTE)
            expect(commanders.free(), `setting ${skip}`).not.toContain(lord.lordID)
            await vi.advanceTimersByTimeAsync(2 * MINUTE)
            expect(commanders.free(), `setting ${skip}`).toContain(lord.lordID)
        }
    })

    test("two refusals more than an hour apart are two one-offs", async () => {
        const commanders = pool()
        await settle()
        const lord = commanders.takeFreeCommander("")
        commanders.commanderRefused(lord.lordID)
        await vi.advanceTimersByTimeAsync(61 * MINUTE)
        commanders.takeFreeCommander("")
        commanders.commanderRefused(lord.lordID)
        await vi.advanceTimersByTimeAsync(4 * MINUTE)
        expect(commanders.free()).toContain(lord.lordID)
    })
})

describe("an advisor run", () => {
    const run = (number, count = 3) => ({ type: 3, number, count, last: number == count })
    const attack = (commanders, lordID, number, count) => {
        const advisor = run(number, count)
        commanders.send(lordID, { type: AreaType.watchTower, advisor })
        commanders.send(lordID, { home: true, advisor })
        commanders.homeAgain(lordID, { advisor })
    }

    test("the bot started is no outside use for any of its repeats", async () => {
        const commanders = pool()
        await settle()
        await commanders.pluginAsks()
        const lord = commanders.takeFreeCommander("")
        for (const number of [1, 2, 3])
            attack(commanders, lord.lordID, number)
        expect(commanders.notices).toEqual([])
        expect(console.warn).not.toHaveBeenCalled()
        expect(commanders.free()).toContain(lord.lordID)
    })

    test("something else started is reported at its first march, and only there", async () => {
        const commanders = pool()
        await settle()
        await commanders.pluginAsks()
        for (const number of [1, 2, 3])
            attack(commanders, 2, number)
        expect(console.warn).toHaveBeenCalledTimes(1)
        expect(commanders.notices.map(n => [n.data.source, n.data.commanders])).toEqual([["berimond", [2]]])
        expect(commanders.free()).not.toContain(2)
    })

    test("something else started keeps its commander for an hour after the last repeat", async () => {
        const commanders = pool()
        await settle()
        for (let number = 1; number <= 12; number++) {
            attack(commanders, 2, number, 12)
            await vi.advanceTimersByTimeAsync(6 * MINUTE)
        }
        expect(commanders.free()).not.toContain(2)
        await vi.advanceTimersByTimeAsync(50 * MINUTE)
        expect(commanders.free()).not.toContain(2)
        await vi.advanceTimersByTimeAsync(6 * MINUTE)
        expect(commanders.free()).toContain(2)
    })

    test("is over after its last attack, so the next march something else sends is reported", async () => {
        const commanders = pool()
        await settle()
        const lord = commanders.takeFreeCommander("")
        for (const number of [1, 2, 3])
            attack(commanders, lord.lordID, number)
        commanders.send(lord.lordID)
        expect(console.warn).toHaveBeenCalledTimes(1)
    })
})

describe("telling the owner", () => {
    test("names the advisor its target suggests, the commanders and the plugins on that use commanders, once a day", async () => {
        const commanders = pool({ plugins: { attackBarronsBurningSands: true, attackNomads: false } })
        await settle()
        await commanders.pluginAsks()
        commanders.send(2)
        commanders.send(3)
        expect(commanders.notices).toEqual([{
            kind: "commander_conflict", key: "commander_conflict:baron:2026-12-20",
            data: { source: "baron", commanders: [2], plugins: ["attackBarronsBurningSands"], skipping: true },
        }])
        await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE)
        commanders.send(3, { type: AreaType.nomadCamp })
        expect(commanders.notices.map(n => [n.key, n.data.source, n.data.commanders])).toEqual([
            ["commander_conflict:baron:2026-12-20", "baron", [2]],
            ["commander_conflict:nomad:2026-12-21", "nomad", [3]],
        ])
    })

    test.each([
        [AreaType.barron, "baron"], [AreaType.nomadCamp, "nomad"], [AreaType.khanCamp, "nomad"], [AreaType.samCamp, "samurai"],
        [AreaType.beriCamp, "berimond"], [AreaType.watchTower, "berimond"], [AreaType.mainCastle, "other"],
    ])("a march to an area of type %i reads as the %s advisor", async (type, source) => {
        const commanders = pool()
        await settle()
        await commanders.pluginAsks()
        commanders.send(2, { type })
        expect(commanders.notices.map(n => n.data.source)).toEqual([source])
    })

    test("says nothing while no plugin that uses commanders is on, as nothing of the bot's clashes", async () => {
        const off = pool({ plugins: { attackBarronsBurningSands: false } })
        await settle()
        await off.pluginAsks()
        off.send(2)
        const unasked = pool()
        await settle()
        unasked.send(2)
        expect([off.notices, unasked.notices]).toEqual([[], []])
    })

    test("says the setting is off when it is", async () => {
        const commanders = pool({ skip: false })
        await settle()
        await commanders.pluginAsks()
        commanders.send(2)
        expect(commanders.notices.map(n => n.data.skipping)).toEqual([false])
    })

    test("after 3 refusals within 10 minutes, and not after 2", async () => {
        const commanders = pool()
        await settle()
        await commanders.pluginAsks()
        for (const lordID of [1, 2]) {
            commanders.takeFreeCommander("")
            commanders.commanderRefused(lordID)
        }
        expect(commanders.notices).toEqual([])
        commanders.takeFreeCommander("")
        commanders.commanderRefused(3)
        expect(commanders.notices).toEqual([{
            kind: "commander_conflict", key: "commander_conflict:refused:2026-12-20",
            data: { source: "refused", commanders: [1, 2, 3], plugins: ["attackBarronsBurningSands"], skipping: true },
        }])
    })

    test("logs each commander it leaves alone, with where its march went", async () => {
        const commanders = pool()
        await settle()
        commanders.send(2)
        expect(console.warn.mock.calls.filter(([key]) => key == "commanderUsedOutside")).toEqual([["commanderUsedOutside", 2, " ", "baron"]])
    })
})
