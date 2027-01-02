import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const captured = require("./fixtures/protocol/free-rewards-20270102.json")

const MINUTE = 60_000, HOUR = 60 * MINUTE, CASTLE = 10

afterEach(() => vi.useRealTimers())

/** A plugin against a game that answers each request with `answer(cmd, params)`: `[reply, result]`, or nothing for silence. */
function run(plugin, answer) {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2027-01-02T10:00:00Z"))
    const bot = fakeBot()
    const logs = []
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        const reply = answer(cmd, p)
        if (reply)
            setTimeout(() => bot.xtHandler.emit(cmd == "jca" ? "jaa" : cmd, structuredClone(reply[0]), reply[1] ?? 0), 100)
    }
    for (const level of ["log", "warn", "debug"])
        vi.spyOn(console, level).mockImplementation((...args) => logs.push(args))
    loadModule(`plugins/${plugin}.js`, { bot })
    bot.events.emit("load")
    bot.xtHandler.emit("gcl", { C: [{ KID: 0, AI: [{ AI: [1, 100, 100, CASTLE, 0, 0, 0, 0, 0, 0, "Keep"] }] }] }, 0)
    return { bot, said: key => logs.filter(([first]) => first == key), sentOf: cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p), wait: ms => vi.advanceTimersByTimeAsync(ms) }
}

describe("the wheelbarrows", () => {
    const FILL = [900, 10_800, 21_600]
    /** The main castle, where a cart that is not full refuses. `full` holds when each fills next, in seconds from now. */
    const game = ({ full = [-5, -5, -5], refuse } = {}) => {
        const at = full.map(s => Date.parse("2027-01-02T10:00:00Z") + s * 1000)
        const rci = () => ({ RC: at.map((time, RT) => ({ RT, RS: Math.round((time - Date.now()) / 1000) })) })
        return (cmd, p) => {
            if (cmd == "jca")
                return [{ KID: p.KID, grc: { KID: p.KID, AID: p.CID }, gca: { BD: [], scl: { OIDL: [] } }, gpa: {}, rci: rci() }]
            if (cmd == "rcc") {
                if (refuse !== undefined || at[p.RT] > Date.now())
                    return [{}, refuse ?? 1]
                at[p.RT] = Date.now() + FILL[p.RT] * 1000
                return [{ RT: p.RT, A: 97, rci: rci() }]
            }
        }
    }

    test("each full cart is collected once, with the captured request", async () => {
        const { sentOf, said, wait } = run("resourceCarts", game())
        await wait(HOUR)
        expect(sentOf("rcc")).toEqual([captured.cart.send, { RT: 1 }, { RT: 2 }])
        expect(said("cartsCollected")).toEqual([["cartsCollected", 291]])
    })

    test("a cart the castle's join shows as empty is left alone until it is full", async () => {
        const { sentOf, wait } = run("resourceCarts", game({ full: [-5, 9 * 3600, 9 * 3600] }))
        await wait(HOUR)
        expect(sentOf("rcc")).toEqual([{ RT: 0 }])
        await wait(10 * HOUR)
        expect(new Set(sentOf("rcc").map(p => p.RT))).toEqual(new Set([0, 1, 2]))
    })

    test("it visits the castle at most once an hour", async () => {
        const { sentOf, wait } = run("resourceCarts", game())
        await wait(24 * HOUR)
        expect(sentOf("rcc").filter(p => p.RT == 0).length).toBeGreaterThan(15)
        expect(sentOf("rcc").filter(p => p.RT == 0).length).toBeLessThanOrEqual(24)
    })

    test("a refusal and silence are said once and hold the cart for hours", async () => {
        const refused = run("resourceCarts", game({ refuse: 1 }))
        await refused.wait(2 * HOUR)
        expect(refused.sentOf("rcc")).toHaveLength(3)
        expect(refused.said("cartsRefused")).toHaveLength(3)
    })
})

describe("the mercenary post", () => {
    const [LIST] = captured.missions
    const open = (ID, over) => ({ ID, D: 600, RD: 0, P: 0, Q: 0, S: 0, R: [], ...over })
    /** A post with `missions`, whose free missions run 600 s. */
    const game = missions => {
        const list = structuredClone(missions)
        const ends = new Map()
        const view = () => [{ NM: 3600, M: list.map(m => ({ ...m, RD: ends.has(m.ID) ? Math.max(0, Math.round((ends.get(m.ID) - Date.now()) / 1000)) : m.RD })) }]
        return (cmd, { MID }) => {
            const mission = list.find(m => m.ID == MID)
            if (mission?.S == 0) {
                mission.S = 1
                ends.set(MID, Date.now() + mission.D * 1000)
            } else if (mission)
                list.splice(list.indexOf(mission), 1)
            return view()
        }
    }

    test("it claims the finished mission, then starts the free one, as in the capture", async () => {
        const replies = captured.missions.map(reply => [reply])
        const { sentOf, said, wait } = run("mercenaryMissions", () => replies.shift())
        await wait(13 * MINUTE)
        expect(sentOf("mpe")).toEqual(captured.sent)
        expect(said("mercenaryClaimed")).toHaveLength(1)
        expect(said("mercenaryStarted")).toHaveLength(1)
    })

    test("it claims the free mission when it ends and never starts one that costs coins", async () => {
        const { sentOf, wait } = run("mercenaryMissions", game(LIST.M))
        await wait(24 * HOUR)
        const priced = LIST.M.filter(m => m.P > 0 && m.S == 0).map(m => m.ID)
        expect(priced.length).toBeGreaterThan(0)
        expect(sentOf("mpe").map(p => p.MID).filter(id => priced.includes(id))).toEqual([])
        expect(sentOf("mpe").filter(p => p.MID == 2)).toHaveLength(2)
    })

    test.each([
        ["a price of its own", { P: 10 }], ["a price the bot can't read", { P: undefined }], ["a kind that isn't free", { Q: 1 }],
    ])("a mission with %s is never started", async (_what, over) => {
        const { sentOf, wait } = run("mercenaryMissions", game([open(4, over)]))
        await wait(5 * HOUR)
        expect(sentOf("mpe").every(p => p.MID == -1)).toBe(true)
    })

    test("while a mission runs no other is started", async () => {
        const { sentOf, wait } = run("mercenaryMissions", () => [{ NM: 9000, M: [open(1, { S: 1, RD: 3000 }), open(2)] }])
        await wait(30 * MINUTE)
        expect(sentOf("mpe")).toEqual([{ MID: -1 }])
    })

    test("a post that says nothing or refuses is asked less and less", async () => {
        const silent = run("mercenaryMissions", () => undefined)
        await silent.wait(24 * HOUR)
        expect(silent.sentOf("mpe").length).toBeLessThan(10)
        expect(silent.said("mercenaryRefused").length).toBe(silent.sentOf("mpe").length)
    })
})
