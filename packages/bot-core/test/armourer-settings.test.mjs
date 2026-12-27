import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot, applyPluginOptions } = require("./harness/load.cjs")

const ARROW_PACKAGE = 40, LADDER_PACKAGE = 28
const units = [{ wodID: 629, type: "FlamingArrows" }, { wodID: 614, type: "Ladder" }]
const packages = [
    { packageID: String(ARROW_PACKAGE), unitID: "629", unitAmount: "1", packagePriceC1: "100" },
    { packageID: String(LADDER_PACKAGE), unitID: "614", unitAmount: "1", packagePriceC1: "100" },
]
const PLUGINS = [
    { plugin: "attackKhan", stockKey: "stockFlamingArrows", pid: ARROW_PACKAGE, kingdom: 0, castleType: 1 },
    { plugin: "attackStormForts", stockKey: "stockLadders", pid: LADDER_PACKAGE, kingdom: 4, castleType: 12 },
]
// The first check comes 3 to 8 minutes after login, and each next one 25 to 35 minutes after the last.
const FIRST_CHECK_MS = 10 * 60_000, NEXT_CHECK_MS = 35 * 60_000

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

/**
 * Loads `plugin` with `stored` as its settings against a game whose castle in `kingdom` holds no tools and whose armourer
 * sells flaming arrows and ladders. Returns the packages bought, the orders only logged, how often the castles' stock
 * was read from the game, and `check()`, which lets one armourer check run.
 */
function armourerOf({ plugin, kingdom, castleType }, stored) {
    vi.useFakeTimers()
    const dryRuns = []
    vi.spyOn(console, "log").mockImplementation((key, ...rest) => void (key == "dryRunSbp" && dryRuns.push(JSON.parse(rest[0]))))
    for (const method of ["info", "warn", "debug", "error"])
        vi.spyOn(console, method).mockImplementation(() => {})
    const bot = fakeBot()
    bot.botConfig.plugins[plugin] = stored
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        const reply = (key, body) => setTimeout(() => bot.xtHandler.emit(key, body, 0), 1)
        if (cmd == "jca")
            reply("jaa", { KID: p.KID, grc: { KID: p.KID, AID: p.CID }, gca: { BD: [], scl: { OIDL: [] } }, gpa: {} })
        if (cmd == "gbc")
            reply("gbc", {})
        if (cmd == "sbp")
            reply("sbp", { gcu: { C1: 1_000_000 } })
    }
    let homeReads = 0
    const stock = { refreshHome: async () => void homeReads++, toolStock: () => ({ total: 0 }) }
    loadModule(`plugins/attack/${plugin}.js`, { bot, items: { units, packages }, extra: { "stock.js": stock } })
    const protocols = require("../protocols.js")
    protocols.resources.coins = 1_000_000
    bot.xtHandler.emit("gcl", { C: [{ KID: kingdom, AI: [{ AI: [castleType, 100, 100, 10, 0, 0, 0, 0, 0, 0, "Keep"] }] }] }, 0)
    bot.xtHandler.emit("sei", { E: [{ EID: 27, PIDS: [ARROW_PACKAGE, LADDER_PACKAGE] }] }, 0)
    // An empty aquamarine store, so that the Storm plugin's aquamarine shop buys nothing.
    Object.assign(protocols.castles.find(castle => castle.kingdomID == kingdom), { aqua: 0, getProductionData: { maxAmountAqua: 1_000_000 } })
    bot.events.emit("load")
    let checks = 0
    const purchases = () => bot.sent.filter(([cmd]) => cmd == "sbp").map(([, order]) => order.PID)
    return { purchases, dryRuns, homeReads: () => homeReads, check: () => vi.advanceTimersByTimeAsync(checks++ == 0 ? FIRST_CHECK_MS : NEXT_CHECK_MS) }
}

describe.each(PLUGINS)("$plugin's armourer takes settings changed while the bot runs at its next check", setup => {
    test("Log only switched on stops the buying", async () => {
        const stored = { [setup.stockKey]: 1000, armourerSpendCap: 1_000_000 }
        const run = armourerOf(setup, stored)
        await run.check()
        expect(run.purchases()).toEqual([setup.pid])

        applyPluginOptions(stored, { ...stored, dryRun: true })
        await run.check()
        expect(run.purchases()).toEqual([setup.pid])
        expect(run.dryRuns.map(order => order.PID)).toEqual([setup.pid])
    })

    test("a stock raised from 0 is bought", async () => {
        const stored = { armourerSpendCap: 1_000_000 }
        const run = armourerOf(setup, stored)
        await run.check()
        expect(run.purchases()).toEqual([])
        expect(run.homeReads()).toBe(0)

        applyPluginOptions(stored, { ...stored, [setup.stockKey]: 1000 })
        await run.check()
        expect(run.purchases()).toEqual([setup.pid])
    })
})
