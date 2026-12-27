import { createRequire } from "node:module"
import path from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { BotActionReport } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot, repo } = require("./harness/load.cjs")
const { BotAction } = require("../actions.json")
const err = require("../err.json")

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const NOW = 1_800_000_000_000
const THIS_FILE = path.basename(import.meta.filename)

function hostPort() {
    const messages = []
    return { port: { postMessage: message => messages.push(message), on() {} }, actions: () => messages.filter(([type]) => type == BotAction).map(([, action]) => action) }
}

describe("an action a plugin reports", () => {
    test("reaches the runner tagged with the script that logs it, and reads as the contract's report", () => {
        vi.useFakeTimers()
        vi.setSystemTime(NOW)
        const host = hostPort()
        const { mod } = loadModule("pluginStatus.js", { parentPort: host.port })
        mod.reportAction("/bot/plugins/autoStation.js", "recalled", { castle: "Ada's Keep" })
        mod.reportAction("/bot/plugins/autoStation.js", "recalled", { castle: "Ada's Keep", dryRun: true })

        expect(host.actions()).toEqual([
            { kind: "recalled", tag: "autoStation", at: NOW, dryRun: false, castle: "Ada's Keep" },
            { kind: "recalled", tag: "autoStation", at: NOW, dryRun: true, castle: "Ada's Keep" },
        ])
        expect(host.actions().every(action => BotActionReport.safeParse(action).success)).toBe(true)
    })
})

describe("a refusal's log line", () => {
    test("reads back as that refusal and no other", () => {
        const { refusalLine, isRefusalLine } = require("../refusalLog.js")
        const parts = ["[12:00] ", "[", "ggeBot", "] ", ...refusalLine("cra", "LORD_IS_USED")]
        expect(isRefusalLine(parts, "cra", "LORD_IS_USED")).toBe(true)
        expect(isRefusalLine(parts, "cra", "NO_FREE_SLOT")).toBe(false)
        expect(isRefusalLine(["[12:00] ", "[", "attackKhan", "] ", "cra", "LORD_IS_USED"], "cra", "LORD_IS_USED")).toBe(false)
    })
})

describe("an attack sent", () => {
    const refusal = Number(Object.keys(err).find(code => err[code] == "COOLING_DOWN"))
    /** Two waves of soldiers and tools on both flanks, and a courtyard. */
    const army = {
        LID: 4, SX: 50, SY: 60, x: 610, y: 600,
        A: [{ L: { U: [[10, 40]], T: [[611, 5]] }, M: { U: [[10, 100]], T: [] }, R: { U: [[608, 40]], T: [[614, 5]] } }, { L: { U: [[10, 20]], T: [] }, M: { U: [], T: [] }, R: { U: [], T: [[611, 10]] } }],
        RW: [[10, 120]],
    }

    function attack(reply = () => 0, host = hostPort()) {
        vi.useFakeTimers()
        vi.setSystemTime(NOW)
        vi.spyOn(console, "warn").mockImplementation(() => {})
        vi.spyOn(console, "error").mockImplementation(() => {})
        const bot = fakeBot()
        bot.sendXT = async (cmd, params) => {
            const p = JSON.parse(params)
            setTimeout(() => {
                if (cmd == "cra")
                    bot.xtHandler.emit("cra", reply() == 0 ? { AAM: { M: { KID: 0, TA: [0, p.x, p.y], TT: 210 } } } : {}, reply())
                if (cmd == "dcl")
                    bot.xtHandler.emit("dcl", {}, 0)
            }, 100)
        }
        bot.botConfig.plugins.attack = { attackLimit: "", attackDelaySeconds: "3", attackDelayRandomizationSeconds: "0" }
        const { mod } = loadModule("plugins/attack/attack.js", { bot, parentPort: host.port, extra: { "protocols": { resources: {} } } })
        return { ...mod, bot, actions: host.actions }
    }

    test("is not answered by the repeat an advisor pushes for another commander on the same target", async () => {
        const { sendAttack, bot } = attack(() => refusal)
        const sent = sendAttack(army, 0, 610, 600).catch(e => e)
        await vi.advanceTimersByTimeAsync(50)
        bot.xtHandler.emit("cra", { AAM: { UM: { L: { ID: 9 } }, M: { KID: 0, TA: [0, 610, 600], TT: 210 } } }, 0)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(await sent).toBe("COOLING_DOWN")
    })

    test("is reported once the game takes it, with its target and army, tagged with the script that sent it", async () => {
        const { sendAttack, actions } = attack()
        const sent = sendAttack(army, 0, 610, 600)
        await vi.advanceTimersByTimeAsync(1_000)
        await sent
        expect(actions()).toEqual([{ kind: "attackSent", tag: THIS_FILE, at: expect.any(Number), dryRun: false, kingdom: 0, x: 610, y: 600, troops: 320, tools: 20 }])
    })

    test("still counts as sent when reporting it fails, so its commander stays marching", async () => {
        const failingFeed = { postMessage: ([type]) => { if (type == BotAction) throw new Error("port closed") }, on() {} }
        const { sendAttack } = attack(() => 0, { port: failingFeed })
        const sent = sendAttack(army, 0, 610, 600).then(obj => ({ obj }), error => ({ error }))
        await vi.advanceTimersByTimeAsync(1_000)
        expect(await sent).toEqual({ obj: { AAM: { M: { KID: 0, TA: [0, 610, 600], TT: 210 } } } })
    })

    test("is not reported when the game refuses it, nor in a dry run", async () => {
        const refused = attack(() => refusal)
        const sent = refused.sendAttack(army, 0, 610, 600).catch(e => e)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(await sent).toBe("COOLING_DOWN")
        expect(refused.actions()).toEqual([])

        vi.spyOn(console, "log").mockImplementation(() => {})
        const dry = attack()
        expect(await dry.sendAttack(army, 0, 610, 600, { dryRun: true })).toEqual({ dryRun: true })
        expect(dry.actions()).toEqual([])
    })
})

describe("the armourer topping up tools", () => {
    const LADDER = 28
    const units = [{ wodID: 614, type: "Ladder" }]
    const packages = [{ packageID: String(LADDER), unitID: "614", unitAmount: "1", packagePriceC1: "220" }]

    function keepStocked(options) {
        vi.useFakeTimers()
        vi.setSystemTime(NOW)
        const logs = [], owners = []
        vi.spyOn(console, "info").mockImplementation((...args) => logs.push(args))
        vi.spyOn(console, "log").mockImplementation((...args) => logs.push(args))
        vi.spyOn(console, "debug").mockImplementation(() => {})
        const bot = fakeBot()
        bot.sendXT = async (cmd, params) => {
            owners.push([cmd, require("../requestOwner.js").currentOwner()])
            const p = JSON.parse(params)
            const reply = (key, body) => setTimeout(() => bot.xtHandler.emit(key, body, 0), 1)
            if (cmd == "jca")
                reply("jaa", { KID: p.KID, grc: { KID: p.KID, AID: p.CID }, gca: { BD: [], scl: { OIDL: [] } }, gpa: {} })
            if (cmd == "gbc")
                reply("gbc", {})
            if (cmd == "sbp")
                reply("sbp", { gcu: { C1: 100_000 } })
        }
        const host = hostPort()
        const { mod } = loadModule("armourer.js", { bot, parentPort: host.port, items: { units, packages } })
        const stockFile = path.join(repo, "plugins/stock.js")
        require.cache[stockFile] = { id: stockFile, filename: stockFile, loaded: true, exports: { refreshHome: async () => {}, toolStock: () => ({ total: 0 }) } }
        const protocols = require("../protocols.js")
        protocols.resources.coins = 1_000_000
        require("../requestOwner.js").runAs("attackKhan", () => mod.keepStocked("khanArmourer", [["ladders", 614]], 0, () => ({ ladders: 1000, armourerSpendCap: 1_000_000, ...options }), ["khanDefenceToolsBought", "khanDefenceToolsCoins"]))
        bot.events.emit("load")
        bot.xtHandler.emit("gcl", { C: [{ KID: 0, AI: [{ AI: [1, 100, 100, 10, 0, 0, 0, 0, 0, 0, "Keep"] }] }] }, 0)
        bot.xtHandler.emit("sei", { E: [{ EID: 27, PIDS: [LADDER] }] }, 0)
        return { actions: host.actions, logs, owners, done: () => vi.advanceTimersByTimeAsync(10 * 60_000) }
    }

    test("reports what it bought and spent in one check, as its log line does", async () => {
        const run = keepStocked()
        await run.done()
        expect(run.actions()).toEqual([{ kind: "bought", tag: "armourer", at: expect.any(Number), dryRun: false, shop: "armourer", plugin: null, item: null, amount: 1000, cost: 220_000 }])
        expect(run.logs.find(([key]) => key == "khanDefenceToolsBought")).toEqual(["khanDefenceToolsBought", 1000, " ", "khanDefenceToolsCoins", 220_000])
    })

    test("puts what it sends down to the plugin that asked for the stock", async () => {
        const run = keepStocked()
        await run.done()
        const own = run.owners.filter(([cmd]) => ["jca", "gbc", "sbp"].includes(cmd))
        expect(own.map(([cmd]) => cmd)).toContain("sbp")
        expect(new Set(own.map(([, owner]) => owner))).toEqual(new Set(["attackKhan"]))
    })

    test("marks a dry run's buys as only logged", async () => {
        const run = keepStocked({ dryRun: true })
        await run.done()
        expect(run.actions().map(({ dryRun, amount }) => [dryRun, amount])).toEqual([[true, 1000]])
    })
})
