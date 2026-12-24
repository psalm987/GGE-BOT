import { createRequire } from "node:module"
import path from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { createAttackRoom } = require("../attackRoom.js")
const { loadModule, fakeBot, repo } = require("./harness/load.cjs")
const ActionType = require("../actions.json")
const err = require(path.join(repo, "err.json"))
const code = name => Number(Object.keys(err).find(k => err[k] == name))

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const empty = n => Array.from({ length: n }, () => [-1, 0])
const wave = ({ flankTools = 40, frontTools = 50, flank = 100, front = 200 } = {}) => ({
    L: { T: [[614, flankTools - 10], [651, 10]], U: [[216, flank], [-1, 0]] },
    R: { T: [[614, flankTools - 10], [651, 10]], U: [[216, flank], [-1, 0]] },
    M: { T: [[614, frontTools], [-1, 0], [-1, 0]], U: [[216, front - 20], [507, 20], ...empty(4)] },
})
const attack = (sizes, LID = 3) => ({ SX: 1, SY: 2, TX: 1, TY: 2, KID: 10, LID, A: [wave(sizes), wave(sizes)], RW: empty(8), AST: [-1, -1, -1] })
const count = slots => slots.reduce((sum, [, n]) => sum + n, 0)
const toolsOf = a => a.A.map(w => [count(w.L.T), count(w.M.T), count(w.R.T)])
const troopsOf = a => a.A.map(w => [count(w.L.U), count(w.M.U), count(w.R.U)])
const where = { kingdom: "10", level: 120 }

describe("what a refusal teaches", () => {
    test("too many tools takes more off every side at each try, and leaves the troops", () => {
        const room = createAttackRoom()
        const a = attack()
        const seen = [0, 1, 2, 3].map(tries => [room.refused("TOO_MANY_TOOLS", a, where, tries), toolsOf(a)[0]])
        expect(seen).toEqual([[true, [39, 49, 39]], [true, [37, 47, 37]], [true, [34, 43, 34]], [true, [28, 36, 28]]])
        expect(toolsOf(a)[1]).toEqual([28, 36, 28])
        expect(troopsOf(a)).toEqual(troopsOf(attack()))
    })

    test("the next attack like it is held to what the game took, one already smaller is left alone", () => {
        const room = createAttackRoom()
        room.refused("TOO_MANY_TOOLS", attack(), where, 0)
        const next = attack(), small = attack({ flankTools: 20, frontTools: 20 })
        expect(room.fit(next, where)).toBe(6)
        expect(toolsOf(next)[0]).toEqual([39, 49, 39])
        expect(room.fit(small, where)).toBe(0)
    })

    test("a tool limit holds for every commander at that level only, a troop limit for its commander only", () => {
        const room = createAttackRoom()
        room.refused("TOO_MANY_TOOLS", attack(), where, 0)
        room.refused("ATTACK_TOO_MANY_UNITS", attack(), where, 0)
        const other = attack({}, 4), otherLevel = attack()
        room.fit(other, where)
        room.fit(otherLevel, { ...where, level: 60 })
        expect([toolsOf(other)[0], troopsOf(other)[0]]).toEqual([[39, 49, 39], [100, 200, 100]])
        expect(toolsOf(otherLevel)[0]).toEqual([40, 50, 40])
    })

    test("too many troops also takes from the courtyard", () => {
        const a = { ...attack(), RW: [[216, 100], ...empty(7)] }
        createAttackRoom().refused("ATTACK_TOO_MANY_UNITS", a, where, 0)
        expect([troopsOf(a)[0], count(a.RW)]).toEqual([[98, 196, 98], 98])
    })

    test("too many kinds of troops leaves out the one it sends fewest of", () => {
        const a = attack()
        expect(createAttackRoom().refused("ATTACK_TOO_MANY_UNIT_TYPES", a, where, 0)).toBe(true)
        expect(a.A.map(w => w.M.U[1])).toEqual([[-1, 0], [-1, 0]])
        expect(createAttackRoom().refused("ATTACK_TOO_MANY_UNIT_TYPES", a, where, 0)).toBe(false)
    })

    test("when no smaller size is taken, size isn't the cause: nothing is kept and nothing is tried again that day", () => {
        let now = 0
        const room = createAttackRoom({ now: () => now })
        const a = attack()
        for (let tries = 0; tries < 4; tries++)
            room.refused("TOO_MANY_TOOLS", a, where, tries)
        expect(room.refused("TOO_MANY_TOOLS", a, where, 4)).toBe(false)
        const next = attack()
        expect(room.fit(next, where)).toBe(0)
        expect(room.refused("TOO_MANY_TOOLS", next, where, 0)).toBe(false)
        now = 25 * 60 * 60_000
        expect(room.refused("TOO_MANY_TOOLS", next, where, 0)).toBe(true)
    })

    test("a limit outlives a restart and is forgotten after a day", () => {
        let now = 0, kept
        createAttackRoom({ save: limits => { kept = JSON.parse(JSON.stringify(limits)) }, now: () => now }).refused("TOO_MANY_TOOLS", attack(), where, 0)
        const restarted = createAttackRoom({ limits: kept, now: () => now })
        expect(restarted.fit(attack(), where)).toBe(6)
        now = 25 * 60 * 60_000
        expect(restarted.fit(attack(), where)).toBe(0)
    })

    test("what it keeps fits the plugin memory", () => {
        let kept
        const room = createAttackRoom({ save: limits => { kept = limits } })
        for (let lord = 0; lord < 400; lord++)
            room.refused("ATTACK_TOO_MANY_UNITS", { ...attack({}, 100000 + lord), RW: [[216, 100000], ...empty(7)] }, where, 0)
        expect(JSON.stringify(kept).length).toBeLessThan(16 * 1024)
        expect(Object.keys(kept).at(-1)).toContain("100399")
    })

    test("any other refusal teaches nothing", () => {
        const a = attack()
        expect(createAttackRoom().refused("COOLING_DOWN", a, where, 0)).toBe(false)
        expect(a).toEqual(attack())
    })
})

describe("sendAttack", () => {
    /** A game that takes at most `flankTools` tools a flank, or refuses every attack with `always`. */
    function setup({ flankTools = Infinity, always } = {}) {
        vi.useFakeTimers()
        vi.spyOn(console, "warn").mockImplementation(() => {})
        vi.spyOn(console, "error").mockImplementation(() => {})
        const bot = fakeBot()
        const cras = [], posted = []
        bot.sendXT = async (cmd, params) => {
            const p = JSON.parse(params)
            setTimeout(() => {
                if (cmd == "cra") {
                    cras.push({ at: Date.now(), p })
                    const result = always ? code(always) : toolsOf(p).some(([l, , r]) => Math.max(l, r) > flankTools) ? code("TOO_MANY_TOOLS") : 0
                    bot.xtHandler.emit("cra", result ? {} : { AAM: { M: { KID: 10, TA: [0, 1, 2] } } }, result)
                }
                if (cmd == "dcl")
                    bot.xtHandler.emit("dcl", {}, 0)
            }, 100)
        }
        bot.botConfig.plugins.attack = { attackLimit: "", attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }
        const { mod } = loadModule("plugins/attack/attack.js", { bot, extra: { protocols: { resources: {} } }, parentPort: { postMessage: m => posted.push(m), on() {} } })
        const send = async (a = attack()) => {
            const done = mod.waitToAttack(() => mod.sendAttack(a, 10, 1, 2, { level: 120 })).then(() => "sent", e => e)
            await vi.advanceTimersByTimeAsync(5 * 60_000)
            return done
        }
        return { send, cras, posted }
    }

    test("goes again smaller until the game takes it, with the attack delay between, and the next one fits at once", async () => {
        const { send, cras, posted } = setup({ flankTools: 36 })
        expect(await send()).toBe("sent")
        expect(cras.map(({ p }) => toolsOf(p)[0][0])).toEqual([40, 39, 37, 34])
        for (let i = 1; i < cras.length; i++)
            expect(cras[i].at - cras[i - 1].at).toBeGreaterThanOrEqual(3000)
        expect(posted.some(([type, p]) => type == ActionType.PluginMemory && p.plugin == "attack" && p.key == "room")).toBe(true)

        expect(await send()).toBe("sent")
        expect(cras.map(({ p }) => toolsOf(p)[0][0]).slice(4)).toEqual([34])
    })

    test("an advisor run goes again as the same run", async () => {
        const { send, cras } = setup({ flankTools: 36 })
        const run = { AAT: 1, AAC: 25, AASM: 1 }
        expect(await send({ ...attack(), ...run })).toBe("sent")
        expect(cras).toHaveLength(4)
        for (const { p } of cras)
            expect(p).toMatchObject(run)
    })

    test("the plugin gets the refusal once every smaller size was refused, then at the first try", async () => {
        const { send, cras } = setup({ always: "ATTACK_TOO_MANY_UNITS" })
        expect(await send()).toBe("ATTACK_TOO_MANY_UNITS")
        expect(cras).toHaveLength(5)
        expect(await send()).toBe("ATTACK_TOO_MANY_UNITS")
        expect(cras).toHaveLength(6)
    })

    test("another refusal still goes straight to the plugin", async () => {
        const { send, cras } = setup({ always: "COOLING_DOWN" })
        expect(await send()).toBe("COOLING_DOWN")
        expect(cras).toHaveLength(1)
    })
})
