import { createRequire } from "node:module"
import { afterEach, test, expect, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const err = require("../err.json")
const { PluginMemory } = require("../actions.json")
const TOO_MANY_UNITS = Number(Object.keys(err).find(code => err[code] == "ATTACK_TOO_MANY_UNITS"))
const LORD_IS_USED = Number(Object.keys(err).find(code => err[code] == "LORD_IS_USED"))
const army = { LID: 4, SX: 50, SY: 60, x: 610, y: 600, A: [], RW: [] }

/**
 * attack.js against a game that answers each `cra` 100 ms later. `craAt` collects when each cra was sent, and `refuse(n)`
 * says whether the game refuses the nth one: true refuses it with ATTACK_TOO_MANY_UNITS, a number with that code.
 * `memory` is what attack.js kept in earlier runs, and `kept` what the next run would be handed.
 */
function craGame(options, humanize, { refuse = () => false, memory } = {}) {
    const bot = fakeBot()
    const kept = { ...memory }
    bot.botConfig.pluginMemory = { attack: memory ?? {} }
    const parentPort = { on() {}, postMessage: ([type, write]) => type == PluginMemory && (kept[write.key] = write.value) }
    const craAt = []
    bot.sendXT = async (cmd, params) => {
        if (cmd == "dcl")
            return void setTimeout(() => bot.xtHandler.emit("dcl", {}, 0), 100)
        if (cmd != "cra")
            return
        const p = JSON.parse(params)
        const refused = refuse(craAt.push(Date.now()))
        const code = refused === true ? TOO_MANY_UNITS : refused || 0
        setTimeout(() => bot.xtHandler.emit("cra", code ? {} : { AAM: { M: { KID: 0, TA: [0, p.x, p.y], TT: 60 } } }, code), 100)
    }
    bot.botConfig.plugins.attack = { attackLimit: "", ...options }
    bot.botConfig.ggeConfig = { humanize }
    const { mod } = loadModule("plugins/attack/attack.js", { bot, parentPort, extra: { "protocols": { resources: {} } } })
    /** Queues one attack that spends `screenMs` on its target screen first, as a plugin does before it sends. */
    const queue = ({ screenMs = 0, dryRun = false } = {}) => mod.waitToAttack(async () => {
        if (screenMs)
            await new Promise(done => setTimeout(done, screenMs))
        return mod.sendAttack(army, 0, 610, 600, { dryRun })
    }).catch(() => {})
    const gaps = () => craAt.slice(1).map((at, i) => at - craAt[i])
    return { bot, mod, craAt, queue, gaps, kept }
}

/** Runs the clock until `count` cra have gone out, or `limitMs` has passed. */
async function untilCra(game, count, limitMs = 2 * 60 * 60_000) {
    for (let t = 0; t < limitMs && game.craAt.length < count; t += 50)
        await vi.advanceTimersByTimeAsync(50)
}

async function gapsOf(options, humanize, count = 2) {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame(options, humanize)
    for (let i = 0; i < count; i++)
        game.queue()
    await untilCra(game, count, 6 * 60_000 * count)
    return game.gaps()
}

test("whole-second delays are honoured", async () => {
    const [gap] = await gapsOf({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" })
    expect(gap).toBeGreaterThanOrEqual(3000)
    expect(gap).toBeLessThan(3100)
})

test("fractional delays are not truncated (attack.js:272 parseInt)", async () => {
    const [gap] = await gapsOf({ attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "0" })
    expect(gap).toBeGreaterThanOrEqual(4500)
})

test("with lognormal_delays off the delay stays inside the configured range", async () => {
    const gaps = await gapsOf({ attackDelaySeconds: "20", attackDelayRandomizationSeconds: "15" }, undefined, 11)
    expect(gaps).toHaveLength(10)
    for (const gap of gaps) {
        expect(gap).toBeGreaterThanOrEqual(20_000)
        expect(gap).toBeLessThan(35_100)
    }
}, 30_000)

test("with lognormal_delays on the delay is never shorter than the configured one", async () => {
    const gaps = await gapsOf({ attackDelaySeconds: "20", attackDelayRandomizationSeconds: "15" }, { lognormal_delays: true }, 11)
    expect(gaps).toHaveLength(10)
    for (const gap of gaps) {
        expect(gap).toBeGreaterThanOrEqual(20_000)
        expect(gap).toBeLessThan(6 * 60_000)
    }
}, 30_000)

test("with lognormal_delays on a break makes the next attack wait 2 to 6 times as long", async () => {
    const options = { attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    const [usual] = await gapsOf(options, { lognormal_delays: true })
    expect(usual).toBeGreaterThanOrEqual(3000)
    expect(usual).toBeLessThan(3100)

    vi.spyOn(Math, "random").mockReturnValue(0.01)
    const [afterBreak] = await gapsOf(options, { lognormal_delays: true })
    expect(afterBreak).toBeGreaterThanOrEqual(6120)
    expect(afterBreak).toBeLessThan(6220)
})

test("the delay runs from one cra to the next, so time spent before the send does not add to it", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "5", attackDelayRandomizationSeconds: "0" })
    for (let i = 0; i < 4; i++)
        game.queue({ screenMs: 3000 })
    await untilCra(game, 4)
    expect(game.gaps()).toEqual([5000, 5000, 5000])
})

test("an attack that sends nothing leaves no gap behind it", async () => {
    vi.useFakeTimers()
    const { mod: { waitToAttack }, queue, craAt } = craGame({ attackDelaySeconds: "30", attackDelayRandomizationSeconds: "0" })
    const start = Date.now()
    queue()
    let skippedAt, thirdAt
    waitToAttack(() => { skippedAt = Date.now() - start; return false })
    waitToAttack(() => { thirdAt = Date.now() - start; return false })
    await vi.advanceTimersByTimeAsync(1000)
    expect(craAt).toHaveLength(1)
    expect([skippedAt, thirdAt]).toEqual([100, 100])
})

test("a dry run is paced like a real attack", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const { mod, gaps } = (() => {
        const game = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" })
        return { mod: game.mod, gaps: game }
    })()
    const ranAt = []
    for (let i = 0; i < 3; i++)
        mod.waitToAttack(() => mod.sendAttack(army, 0, 610, 600, { dryRun: true }).then(r => { ranAt.push(Date.now()); return r }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ranAt.slice(1).map((at, i) => at - ranAt[i])).toEqual([3000, 3000])
    expect(gaps.craAt).toEqual([])
})

function loadAttackWithBot(options, bot = fakeBot()) {
    bot.botConfig.plugins.attack = { attackLimit: "", attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0", ...options }
    return { ...loadModule("plugins/attack/attack.js", { bot, extra: { "protocols": { resources: {} } } }).mod, bot }
}

/** A job whose cra the game refuses with `code`, which throws the error's name as sendAttack does. */
const rejectWith = (bot, code) => async () => {
    bot.xtHandler.emit("cra", {}, code)
    throw err[code]
}

test("a refused attack doubles the gap before the next one", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }, undefined, { refuse: n => n == 1 })
    for (let i = 0; i < 3; i++)
        game.queue()
    await untilCra(game, 3, 60_000)
    expect(game.craAt.length).toBe(3)
    expect(game.gaps()).toEqual([6000, 3000])
})

/** A game that answers every castle-list request; `log` gets the request, and the jobs below add their own lines. */
function answeringCastleList(log = []) {
    const bot = fakeBot()
    bot.sendXT = async cmd => {
        if (cmd != "dcl")
            return
        log.push("send dcl")
        setTimeout(() => bot.xtHandler.emit("dcl", {}, 0), 100)
    }
    return bot
}

/** When a job queued now runs, in ms from now. */
async function runsAfter(waitToAttack, log, label) {
    const start = Date.now()
    let ranAt
    waitToAttack(() => { ranAt = Date.now() - start; log.push(label); return true })
    for (let t = 0; t < 2 * 60 * 60_000 && ranAt === undefined; t += 1000)
        await vi.advanceTimersByTimeAsync(1000)
    return ranAt
}

test("CANT_START_NEW_ARMIES pauses every attack for 3 minutes, then attacks go on after a fresh castle list", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const log = []
    const { waitToAttack, bot } = loadAttackWithBot({}, answeringCastleList(log))
    waitToAttack(rejectWith(bot, 90), "barons").catch(() => {})
    const ranAt = await runsAfter(waitToAttack, log, "later attack")
    expect(ranAt).toBeGreaterThanOrEqual(3 * 60_000)
    expect(ranAt).toBeLessThan(4 * 60_000)
    expect(log).toEqual(["send dcl", "later attack"])
})

test("ATTACK_TOO_MANY_UNITS and refusals in a row from one plugin no longer pause every attack", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    const log = []
    const { waitToAttack, bot } = loadAttackWithBot({}, answeringCastleList(log))
    for (const code of [101, 101, 101, 313])
        waitToAttack(rejectWith(bot, code), "khan").catch(() => {})
    expect(await runsAfter(waitToAttack, log, "another plugin")).toBeLessThan(60_000)
    expect(log).toEqual(["another plugin"])
})

/** The defaults the plugin declares, as the runner hands them to a bot that was never configured. */
const declaredDefaults = () => Object.fromEntries(loadModule("plugins/attack/attack.js", { mainThread: true }).mod.pluginOptions.map(def => [def.key, def.default]))

test.each([
    ["on their own", undefined, 0],
    ["with the attack dialog on and a slow attack screen", { attack_dialog: true }, 800],
])("with the default settings every cra goes out 6 to 10 seconds after the last, %s", async (_, humanize, screenMs) => {
    expect(declaredDefaults()).toMatchObject({ attackDelaySeconds: "6", attackDelayRandomizationSeconds: "4", attackLimit: "4500" })
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ ...declaredDefaults(), attackLimit: "" }, humanize)
    // 25 fit in 10 minutes under the 50-attack cap, so only the delay spaces them.
    for (let i = 0; i < 25; i++)
        game.queue({ screenMs })
    await untilCra(game, 25)
    expect(game.craAt).toHaveLength(25)
    const gaps = game.gaps()
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(6_000)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10_005)
}, 120_000)

test("beforeSend runs once the attack gap is over, and a false from it sends nothing", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "20", attackDelayRandomizationSeconds: "0" }, {})
    game.queue()
    let askedAt
    const second = game.mod.waitToAttack(() => game.mod.sendAttack(army, 0, 610, 600, { beforeSend: async () => (askedAt = Date.now(), false) }))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await second).toBeUndefined()
    expect(game.craAt).toHaveLength(1)
    expect(askedAt - game.craAt[0]).toBeGreaterThanOrEqual(20_000)
})

test("while beforeSend waits outside the queue another attack goes out, and the waiting one keeps the gap after it", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "20", attackDelayRandomizationSeconds: "0" }, {})
    game.queue()
    game.mod.waitToAttack(turn => game.mod.sendAttack(army, 0, 610, 600, {
        beforeSend: async () => (await turn.outsideQueue(() => new Promise(done => setTimeout(done, 30_000))), true),
    })).catch(() => {})
    await vi.advanceTimersByTimeAsync(21_000)
    game.queue()
    await untilCra(game, 3, 5 * 60_000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(game.craAt).toHaveLength(3)
    expect(game.gaps().every(gap => gap >= 20_000)).toBe(true)
})

/** The most cra in any `windowMs` of the sends at `craAt`. */
const busiest = (craAt, windowMs) => Math.max(...craAt.map((t, i) => craAt.filter(u => u >= t && u < t + windowMs).length))

test("every attack plugin together sends at most 90 attacks in any 10 minutes and 540 in any hour", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" })
    for (let i = 0; i < 1800; i++)
        game.queue()
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(game.craAt.filter(t => t < game.craAt[0] + 10 * 60_000), "the first 10 minutes, at a 3-second delay").toHaveLength(90)
    expect(busiest(game.craAt, 10 * 60_000)).toBe(90)
    expect(busiest(game.craAt, 60 * 60_000)).toBe(540)
}, 60_000)

test("a rest at the shared limits is said once with its minutes, and a restart isn't needed to go on", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" })
    for (let i = 0; i < 400; i++)
        game.queue()
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    const rests = log.mock.calls.filter(([key]) => key == "attacksRest")
    const longGaps = game.gaps().filter(gap => gap >= 60_000)
    expect(rests).toHaveLength(longGaps.length)
    expect(Math.max(...longGaps), "no rest is the 25 minutes a player reported on 2026-12-27").toBeLessThanOrEqual(3 * 60_000)
    expect(Math.max(...rests.map(call => call[1])) * 60_000).toBeGreaterThanOrEqual(Math.max(...longGaps) - 60_000)
    expect(game.craAt).toHaveLength(400)
}, 60_000)

test("at the default delay the attacks never rest", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "6", attackDelayRandomizationSeconds: "4" })
    for (let i = 0; i < 1000; i++)
        game.queue()
    await untilCra(game, 1000, 3 * 60 * 60_000)
    expect(game.craAt).toHaveLength(1000)
    expect(Math.max(...game.gaps())).toBeLessThan(15_000)
}, 60_000)

test("a bot started again counts the attacks of the run before it", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    const options = { attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }
    const craAt = []
    let memory
    for (let run = 0; run < 12; run++) {
        const game = craGame(options, {}, { memory })
        for (let i = 0; i < 100; i++)
            game.queue()
        await vi.advanceTimersByTimeAsync(8 * 60_000)
        // The stopped run's timers must not send into the next one. Clearing them sets the clock back to its start.
        const stoppedAt = Date.now()
        vi.clearAllTimers()
        vi.setSystemTime(stoppedAt)
        craAt.push(...game.craAt)
        memory = JSON.parse(JSON.stringify(game.kept))
    }
    expect(busiest(craAt, 10 * 60_000)).toBe(90)
    expect(busiest(craAt, 60 * 60_000)).toBeLessThanOrEqual(540)
    expect(craAt.length, "it still attacks after each start").toBeGreaterThan(200)
}, 60_000)

test("kept attacks that are too old, in the future or unreadable hold nothing back", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const now = Date.now()
    for (const sentAt of [Array(540).fill(now - 61 * 60_000), Array(540).fill(now + 60 * 60_000), Array(540).fill("x"), "x"]) {
        const game = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }, {}, { memory: { sentAt } })
        game.queue()
        await vi.advanceTimersByTimeAsync(1000)
        expect(game.craAt).toHaveLength(1)
    }
})

test("a plugin's faster attacks take their seconds off the gap, and never pass the shared limits", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "6", attackDelayRandomizationSeconds: "0" })
    for (let i = 0; i < 200; i++)
        game.mod.waitToAttack(() => game.mod.sendAttack(army, 0, 610, 600, { soonerMs: 2000 })).catch(() => {})
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    const gaps = game.gaps()
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(4000)
    expect(gaps[0]).toBeLessThan(4500)
    expect(busiest(game.craAt, 10 * 60_000)).toBe(90)
}, 60_000)

test("by default attacks are 6 seconds apart plus up to 4 at random", () => {
    const { mod } = loadModule("plugins/attack/attack.js", { mainThread: true })
    const defaults = Object.fromEntries(mod.pluginOptions.map(o => [o.key, o.default]))
    expect([defaults.attackDelaySeconds, defaults.attackDelayRandomizationSeconds]).toEqual(["6", "4"])
})

test("three LORD_IS_USED refusals within 10 minutes pause every attack for 10 minutes, and each names its commander", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const game = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }, {}, { refuse: n => n <= 3 && LORD_IS_USED })
    for (let i = 0; i < 4; i++)
        game.queue()
    await untilCra(game, 4, 30 * 60_000)
    expect(game.craAt[3] - game.craAt[2]).toBeGreaterThanOrEqual(10 * 60_000)
    expect(warn.mock.calls.filter(([key]) => key == "attackCommanderBusy").map(call => call[1])).toEqual([4, 4, 4])
    expect(warn.mock.calls.find(([key]) => key == "attacksPaused")).toEqual(["attacksPaused", 10, "attacksPausedMinutes", "LORD_IS_USED"])
}, 30_000)

test("two LORD_IS_USED refusals, or three over more than 10 minutes, pause nothing", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const two = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }, {}, { refuse: n => n <= 2 && LORD_IS_USED })
    for (let i = 0; i < 3; i++)
        two.queue()
    await untilCra(two, 3, 30 * 60_000)
    expect(two.craAt[2] - two.craAt[1]).toBeLessThan(2 * 60_000)

    const spread = craGame({ attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }, {}, { refuse: n => n <= 3 && LORD_IS_USED })
    for (let i = 0; i < 3; i++) {
        spread.queue()
        await untilCra(spread, i + 1, 10 * 60_000)
        await vi.advanceTimersByTimeAsync(6 * 60_000)
    }
    spread.queue()
    await untilCra(spread, 4, 30 * 60_000)
    expect(spread.craAt[3] - spread.craAt[2]).toBeLessThan(8 * 60_000)
}, 30_000)

const CANT_START_NEW_ARMIES = Number(Object.keys(err).find(code => err[code] == "CANT_START_NEW_ARMIES"))
const COOLING_DOWN = Number(Object.keys(err).find(code => err[code] == "COOLING_DOWN"))
const FASTEST = { attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }
const quiet = () => ["debug", "log", "warn", "error"].forEach(level => vi.spyOn(console, level).mockImplementation(() => {}))

test.each([
    ["one CANT_START_NEW_ARMIES", n => n == 1 && CANT_START_NEW_ARMIES, 1],
    ["three LORD_IS_USED", n => n <= 3 && LORD_IS_USED, 3],
    ["five refusals of any kind", n => n <= 5 && COOLING_DOWN, 5],
])("%s hold the attacks to 40 in 10 minutes and 240 an hour for 2 hours, then the limits go back up", async (_, refuse, last) => {
    vi.useFakeTimers()
    quiet()
    const game = craGame(FASTEST, {}, { refuse })
    for (let i = 0; i < 900; i++)
        game.queue()
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000)
    const slowEnds = game.craAt[last - 1] + 2 * 60 * 60_000
    const slow = game.craAt.filter(t => t < slowEnds), after = game.craAt.filter(t => t > slowEnds + 60_000)
    expect(busiest(slow.slice(last), 10 * 60_000)).toBe(40)
    expect(busiest(slow.slice(last), 60 * 60_000)).toBeLessThanOrEqual(240)
    expect(busiest(after, 10 * 60_000)).toBe(90)
}, 60_000)

test("attacks that slow down after a refusal never rest longer than 3 minutes, also when the hour before was busy", async () => {
    vi.useFakeTimers()
    quiet()
    const game = craGame(FASTEST, {}, { refuse: n => n == 500 && CANT_START_NEW_ARMIES })
    for (let i = 0; i < 800; i++)
        game.queue()
    await untilCra(game, 700, 3 * 60 * 60_000)
    expect(game.craAt.length).toBeGreaterThanOrEqual(700)
    expect(Math.max(...game.gaps())).toBeLessThanOrEqual(3 * 60_000 + 10_000)
    expect(busiest(game.craAt.slice(500), 3 * 60_000)).toBe(12)
}, 60_000)

test("four refusals, or armies too big for their target, slow nothing down", async () => {
    vi.useFakeTimers()
    quiet()
    for (const refuse of [n => n <= 4 && COOLING_DOWN, n => n <= 12 && n % 2 == 1]) {
        const game = craGame(FASTEST, {}, { refuse })
        for (let i = 0; i < 200; i++)
            game.queue()
        await vi.advanceTimersByTimeAsync(40 * 60_000)
        expect(busiest(game.craAt, 10 * 60_000)).toBe(90)
        vi.clearAllTimers()
    }
}, 60_000)

test("a restart doesn't end the slower limits, and an unreadable or far-off kept end holds nothing back", async () => {
    vi.useFakeTimers()
    quiet()
    const mostAfterStart = async slowUntil => {
        const game = craGame(FASTEST, {}, { memory: { slowUntil } })
        for (let i = 0; i < 200; i++)
            game.queue()
        await vi.advanceTimersByTimeAsync(20 * 60_000)
        vi.clearAllTimers()
        return busiest(game.craAt, 10 * 60_000)
    }
    expect(await mostAfterStart(Date.now() + 60 * 60_000)).toBe(40)
    for (const kept of ["x", Date.now() + 1000 * 60 * 60_000, Date.now() - 1])
        expect(await mostAfterStart(kept)).toBe(90)
}, 60_000)
