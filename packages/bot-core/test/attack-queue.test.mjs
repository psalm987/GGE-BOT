import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { EventEmitter } from "node:events"
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest"
import { BotNotice } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus } = require("../actions.json")

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const horses = [
    { wodID: 1, costFactorC1: "1", costFactorC2: "0", unitBoost: "10" },
    { wodID: 2, costFactorC1: "0", costFactorC2: "5", unitBoost: "20" },
]

function engine({ attackLimit = "", pegasusTicket = 5, units = [], posted = [] } = {}) {
    const bot = fakeBot()
    bot.playerInfo.level = 70
    const record = bot.sendXT
    bot.sendXT = async (cmd, params) => {
        await record(cmd, params)
        if (cmd == "dcl")
            setTimeout(() => bot.xtHandler.emit("dcl", {}, 0), 10)
    }
    bot.botConfig.plugins.attack = { attackLimit, attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }
    const movementEvents = new EventEmitter()
    const resources = { pegasusTicket }
    const { mod } = loadModule("plugins/attack/attack.js", { bot, items: { horses, units }, parentPort: { postMessage: message => posted.push(message), on() {} }, extra: { "protocols": { resources, movementEvents } } })
    return { ...mod, bot, movementEvents, resources }
}

test("each accepted cra adds one to today's count, so the daily limit is reached within the session", async () => {
    vi.useFakeTimers()
    const { waitToAttack, bot } = engine({ attackLimit: "2" })
    bot.xtHandler.emit("gai", { AC: 1, ACTH: 3500 })
    bot.xtHandler.emit("cra", {}, 0)
    bot.xtHandler.emit("cra", {}, 101)
    await expect(waitToAttack(() => true)).rejects.toBe("ATTACK_LIMIT_REACHED")
})

test("gai sets the count when it arrives, and a new day starts again from zero", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-11-26T23:59:00Z"))
    const { accountLimits, bot } = engine()
    bot.xtHandler.emit("gai", { AC: 40 })
    bot.xtHandler.emit("cra", {}, 0)
    expect(accountLimits().used).toBe(41)
    bot.xtHandler.emit("gai", { AC: 12 })
    expect(accountLimits().used).toBe(12)
    vi.setSystemTime(new Date("2026-11-27T00:01:00Z"))
    expect(accountLimits().used).toBe(0)
    bot.xtHandler.emit("cra", {}, 0)
    expect(accountLimits().used).toBe(1)
})

/** Runs a plugin's attacks through the queue: each throws `error` or returns true, and the times they ran are kept. */
async function attackRun(waitToAttack, plugin, outcomes, ran) {
    for (const error of outcomes)
        await waitToAttack(async () => {
            ran.push([plugin, Date.now()])
            if (error)
                throw error
            return true
        }, plugin).catch(() => {})
}

test("one plugin's repeated refusal makes only that plugin wait longer each time, and a success clears it", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const { waitToAttack } = engine()
    const ran = []
    const refusing = attackRun(waitToAttack, "barons", ["COOLING_DOWN", "COOLING_DOWN", "COOLING_DOWN", "COOLING_DOWN", undefined, "COOLING_DOWN"], ran)
    const other = attackRun(waitToAttack, "camps", Array(12).fill(undefined), ran)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    await Promise.all([refusing, other])

    const barons = ran.filter(([plugin]) => plugin == "barons").map(([, at]) => at)
    const gaps = barons.slice(1).map((at, i) => Math.round((at - barons[i]) / 1000))
    // The queue's own gap, plus 0, 30, 60 and 120 s for the same error again; after the success no extra wait
    const extra = [0, 30, 60, 120, 0]
    gaps.forEach((gap, i) => {
        expect(gap).toBeGreaterThanOrEqual(extra[i])
        expect(gap).toBeLessThan(extra[i] + 15)
    })
    expect(ran.filter(([plugin]) => plugin == "camps")).toHaveLength(12)
    const campsDone = ran.filter(([plugin]) => plugin == "camps").at(-1)[1]
    expect(campsDone, "the other plugin is not held up by the refusals").toBeLessThan(barons[3])
})

test("troops counted before anything is sent (NO_MORE_TROOPS) add no wait", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    const { waitToAttack } = engine()
    const ran = []
    const run = attackRun(waitToAttack, "fortress", ["NO_MORE_TROOPS", "NO_MORE_TROOPS", "NO_MORE_TROOPS"], ran)
    await vi.advanceTimersByTimeAsync(60_000)
    await run
    expect(ran.at(-1)[1] - ran[0][1]).toBeLessThan(5_000)
})

test("only CANT_START_NEW_ARMIES pauses every plugin, for a minute", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    const { waitToAttack, bot } = engine()
    const ran = []
    const first = waitToAttack(async () => {
        ran.push(["barons", Date.now()])
        bot.xtHandler.emit("cra", {}, 304)
        throw "CANT_START_NEW_ARMIES"
    }, "barons").catch(() => {})
    const second = waitToAttack(async () => (ran.push(["camps", Date.now()]), true), "camps")
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    await Promise.all([first, second])
    expect(ran[1][1] - ran[0][1]).toBeGreaterThanOrEqual(60_000)
    expect(ran[1][1] - ran[0][1]).toBeLessThan(2 * 60_000)
})

test("a refusal of another kind no longer pauses every plugin", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    const { waitToAttack, bot } = engine()
    const ran = []
    const refusals = Array.from({ length: 3 }, () => waitToAttack(async () => {
        bot.xtHandler.emit("cra", {}, 101)
        throw "MISSING_UNITS"
    }, "khan").catch(() => {}))
    const other = waitToAttack(async () => (ran.push(Date.now()), true), "camps")
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await Promise.all([...refusals, other])
    expect(ran).toHaveLength(1)
})

test("waitForTroops ends when an army of the plugin comes home, or after 3 minutes at most", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    const { waitForTroops, movementEvents } = engine()
    let woke = false
    const ours = waitForTroops(movement => movement.mine).then(() => { woke = true })
    movementEvents.emit("return", { mine: false })
    await vi.advanceTimersByTimeAsync(1)
    expect(woke).toBe(false)
    movementEvents.emit("return", { mine: true })
    await ours
    expect(movementEvents.listenerCount("return")).toBe(0)

    const start = Date.now()
    await Promise.all([waitForTroops(() => false), vi.advanceTimersByTimeAsync(3 * 60_000)])
    expect(Date.now() - start).toBe(3 * 60_000)
    expect(movementEvents.listenerCount("return")).toBe(0)
})

describe("a castle that stays short of troops", () => {
    const MINUTE = 60_000
    const castle = { id: 7, kingdomID: 0, areaInfo: { x: 1, y: 2, extraData: [0, 0, 0, 0, 0, 0, 0, "Alpha Keep"] } }
    const units = [{ wodID: 10, type: "EliteDemon", role: "ranged", level: "3" }]
    const data = fs.mkdtempSync(path.join(os.tmpdir(), "gge-shortage-"))
    beforeAll(() => {
        fs.mkdirSync(path.join(data, "lang"))
        fs.writeFileSync(path.join(data, "lang", "en.json"), JSON.stringify({ elitedemon_name: "Veteran horror" }))
        vi.stubEnv("GGE_DATA_DIR", data)
    })
    afterAll(() => {
        vi.unstubAllEnvs()
        fs.rmSync(data, { recursive: true })
    })
    const slot = { item: 10, amount: 5 }
    const empty = { tools: [null, null], units: [null, null] }
    const plan = () => ({ waves: [{ kind: "custom", left: { ...empty, units: [slot, null] }, front: empty, right: empty }], ast: [], rw: [] })

    function shortPlugin(file = "/plugins/attackSamurai.js") {
        vi.useFakeTimers()
        vi.setSystemTime(new Date("2026-12-26T08:00:00Z"))
        for (const level of ["log", "warn"])
            vi.spyOn(console, level).mockImplementation(() => {})
        const posted = []
        const { waitToAttack, waitForCastleTroops, ...rest } = engine({ units, posted })
        /** `file` tries every 5 minutes, or every 10 as the tower plugins do. */
        const shortOf = async (minutes, file, castle, every = 5) => {
            for (let i = 0; i < minutes / every; i++)
                await waitForCastleTroops(castle, file, null, every * MINUTE)
        }
        const send = () => Promise.all([waitToAttack(async () => true, file), vi.advanceTimersByTimeAsync(MINUTE)])
        /** The plugin tries every 5 minutes, as it does with no army coming home. */
        const stayShort = async (minutes, waves) => {
            for (let i = 0; i < minutes / 5; i++)
                await Promise.all([waitForCastleTroops(castle, file, waves), vi.advanceTimersByTimeAsync(5 * MINUTE)])
        }
        const notices = () => posted.map(([, notice]) => notice).filter(notice => notice?.kind == "troops_short")
        const statuses = () => posted.filter(([type]) => type == PluginStatus).map(([, report]) => report)
        return { ...rest, send, stayShort, shortOf, notices, statuses }
    }

    test("tells the owner once after 30 minutes, naming what the wave plan lacks", async () => {
        const { stayShort, notices } = shortPlugin()
        const waves = plan()
        // The instance the engine above loaded, which keeps what a plan lacked.
        const { fillFromPlan } = require("../army.js")
        const cra = { A: [{ L: { T: [], U: [[-1, 0]] }, M: { T: [], U: [] }, R: { T: [], U: [] } }], RW: [], AST: [] }
        const room = { flankUnits: 50, frontUnits: 50, flankTools: 10, frontTools: 10, courtyard: 0 }
        expect(() => fillFromPlan(cra, waves, [], room)).toThrow("NO_MORE_TROOPS")
        await stayShort(30, waves)
        expect(notices()).toEqual([])
        await stayShort(120, waves)
        expect(notices()).toEqual([{
            kind: "troops_short", key: expect.stringMatching(/^troops_short:2026-12-26:[0-9a-f]{16}$/),
            data: { plugin: "attackSamurai", castle: "Alpha Keep", missing: ["Veteran horror (level 3)"] },
        }])
        expect(BotNotice.safeParse(notices()[0]).success).toBe(true)
    })

    test("a plugin that fills its own waves lists nothing", async () => {
        const { stayShort, notices } = shortPlugin()
        await stayShort(45, null)
        expect(notices()).toMatchObject([{ data: { missing: [] } }])
    })

    test("plugins short at the same time share one notice, and one short later gets its own", async () => {
        const { shortOf, notices } = shortPlugin()
        const other = { ...castle, id: 8, areaInfo: { x: 3, y: 4, extraData: [] } }
        const later = async () => {
            await new Promise(resolve => setTimeout(resolve, 60 * MINUTE))
            await shortOf(60, "/plugins/attackKhan.js", castle)
        }
        await Promise.all([
            shortOf(150, "/plugins/attackNomads.js", castle),
            new Promise(resolve => setTimeout(resolve, 5 * MINUTE)).then(() => shortOf(140, "/plugins/attackBarronsFirePeaks.js", other, 10)),
            later(),
            vi.advanceTimersByTimeAsync(3 * 60 * MINUTE),
        ])
        expect(notices().map(({ data }) => data)).toEqual([
            { plugin: "attackNomads", castle: "Alpha Keep", missing: [], more: [{ plugin: "attackBarronsFirePeaks", castle: "3:4", missing: [] }] },
            { plugin: "attackKhan", castle: "Alpha Keep", missing: [] },
        ])
        expect(notices().every(notice => BotNotice.safeParse(notice).success)).toBe(true)
        expect(new Set(notices().map(({ key }) => key)).size).toBe(2)
    })

    test("a plugin that sends an attack before the notice goes is left out of it", async () => {
        const { stayShort, send, notices } = shortPlugin()
        await stayShort(35)
        await send()
        await stayShort(20)
        expect(notices()).toEqual([])
    })

    test("an attack that leaves starts the 30 minutes again", async () => {
        const { stayShort, send, notices } = shortPlugin()
        await stayShort(25)
        await send()
        await stayShort(25)
        expect(notices()).toEqual([])
    })

    test("a shortage from before the plugin went quiet does not count", async () => {
        const { stayShort, notices } = shortPlugin()
        await stayShort(10)
        await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE)
        await stayShort(10)
        expect(notices()).toEqual([])
    })

    test("says so in the log in the plugin's name once an hour, and in its status at once", async () => {
        const { stayShort, statuses } = shortPlugin("/plugins/attackRift.js")
        const lines = []
        require("../pluginStatus.js").statusReports.on("log", (...line) => lines.push(line))
        await stayShort(30)
        expect(lines).toEqual([["attackRift", 1, ["campShortOfTroops"]]])
        expect(statuses().filter(({ plugin }) => plugin == "attackRift")).toEqual([{ plugin: "attackRift", state: "waiting", reasonKey: "statusTowersNoTroops", params: { castle: "Alpha Keep" } }])
        await stayShort(60)
        expect(lines).toHaveLength(2)
    })

    test("ends the wait when an army of that castle comes home, not another's", async () => {
        const { waitForCastleTroops, movementEvents } = engine()
        let woke = false
        const wait = waitForCastleTroops(castle, "/plugins/attackKhan.js").then(() => { woke = true })
        movementEvents.emit("return", { kingdomID: 0, targetAttack: { extraData: [8] } })
        await new Promise(resolve => setImmediate(resolve))
        expect(woke).toBe(false)
        movementEvents.emit("return", { kingdomID: 0, targetAttack: { extraData: [7] } })
        await wait
    })
})

test("with no horse chosen and no feathers left nothing is warned, and the attack walks", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { getAttackInfo } = engine({ pegasusTicket: 0 })
    const cra = getAttackInfo(0, { areaInfo: { x: 1, y: 1 }, unlockedHorses: [1, 2] }, { x: 2, y: 2 }, { lordID: 1 }, 50, 1, {}, 0)
    expect(cra).toMatchObject({ HBW: -1, PTT: 0 })
    expect(warn).not.toHaveBeenCalled()
})

test("feather with none left rides the coin horse instead, and warns at most every 10 minutes", () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { getAttackInfo, resources } = engine({ pegasusTicket: 0 })
    const ride = () => getAttackInfo(0, { areaInfo: { x: 1, y: 1 }, unlockedHorses: [1, 2] }, { x: 2, y: 2 }, { lordID: 1 }, 50, 1, { useFeather: true }, 0)
    expect(ride()).toMatchObject({ HBW: 1, PTT: 0 })
    ride()
    expect(warn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10 * 60_000)
    ride()
    expect(warn).toHaveBeenCalledTimes(2)
    resources.pegasusTicket = 1
    expect(ride()).toMatchObject({ HBW: -1, PTT: 1 })
})

test("an attack waiting outside the queue lets the others run, carries on ahead of the attacks still queued, and its error still reaches its plugin", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "debug").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
    const { waitToAttack, sendAttack } = engine()
    const ran = []
    const stepping = waitToAttack(async turn => {
        ran.push("spy sent")
        await turn.outsideQueue(() => new Promise(resolve => setTimeout(resolve, 12_000)))
        ran.push("spy read")
        throw "NO_SPY_REPORT"
    }, "khan").catch(e => e)
    const others = Array.from({ length: 5 }, (_, i) => waitToAttack(async () => {
        const sent = await sendAttack({ SX: 1, SY: 1, x: 2, y: 2 }, 0, 2, 2, { dryRun: true })
        ran.push(`attack ${i}`)
        return sent
    }, "camps"))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await stepping).toBe("NO_SPY_REPORT")
    await Promise.all(others)
    // The queue waits 3 s after the spy steps out and each attack then holds the shortest gap, 4 s, to the next cra, so attacks 0 to 2 send while
    // the spies travel 12 s. Attack 3 is already at the front, waiting for its slot at 15 s, when the spy comes back to take the next turn.
    expect(ran).toEqual(["spy sent", "attack 0", "attack 1", "attack 2", "attack 3", "spy read", "attack 4"])
})

test("what a plugin's turn sends is put down to that plugin, also after it stepped out of the queue", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const { waitToAttack } = engine()
    const { currentOwner } = require("../requestOwner.js")
    const seen = { attackNomads: [], attackKhan: [] }
    const attackAs = name => waitToAttack(async turn => {
        seen[name].push(currentOwner())
        await turn.outsideQueue(() => new Promise(resolve => setTimeout(resolve, 5000)))
        seen[name].push(currentOwner())
        return true
    }, `/bot/plugins/attack/${name}.js`)

    const both = Promise.all([attackAs("attackNomads"), attackAs("attackKhan")])
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await both

    expect(seen).toEqual({ attackNomads: ["attackNomads", "attackNomads"], attackKhan: ["attackKhan", "attackKhan"] })
    expect(currentOwner()).toBeUndefined()
})
