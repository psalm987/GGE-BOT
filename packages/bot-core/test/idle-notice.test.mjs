import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, repo } = require("./harness/load.cjs")
const en = require("../locales/en.json")

const MINUTE = 60_000

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** The log, and a status reporter for any plugin, as they share one worker. */
function watch({ marchesOut } = {}) {
    const lines = []
    const { mod } = loadModule("idleNotice.js")
    mod.logIdleReasons((plugin, level, parts) => lines.push({ plugin, level, parts }), marchesOut)
    const { statusReporter } = require("../pluginStatus.js")
    const report = (plugin, ...status) => statusReporter(`/bot/plugins/${plugin}.js`)(...status)
    return { report, reasons: () => lines.filter(line => line.plugin != "ggeBot"), idle: () => lines.filter(line => line.plugin == "ggeBot") }
}

describe("why a module does nothing", () => {
    test("is logged once in the module's name when it lasts two minutes, with the values it has by then", async () => {
        const { report, reasons } = watch()
        report("toolsmith", "waiting", "statusToolsmithNoResources", { tool: "Ladder" })
        await vi.advanceTimersByTimeAsync(MINUTE)
        expect(reasons()).toEqual([])
        report("toolsmith", "waiting", "statusToolsmithNoResources", { tool: "Mantlet" })
        await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE)
        expect(reasons()).toEqual([{ plugin: "toolsmith", level: 0, parts: [{ key: "statusToolsmithNoResources", params: { tool: "Mantlet" } }] }])
    })

    test("is not logged when the module goes on within two minutes, while it starts, or when its own line says it", async () => {
        const { report, reasons } = watch()
        report("buyTools", "waiting", "statusBuyToolsCoinFloor", { tool: "Ladder" })
        await vi.advanceTimersByTimeAsync(MINUTE)
        report("buyTools", "running")
        report("healTroops", "waiting", "statusHealTroopsStarting")
        report("attackNomads", "waiting", "statusCampNoTroops", { castle: "Home", floor: 100 })
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(reasons()).toEqual([])
    })

    test("comes again after an hour at the earliest, and a new reason at once", async () => {
        const { report, reasons } = watch()
        for (let i = 0; i < 12; i++) {
            report("attackNomads", "waiting", "statusCampsCooling", { minutes: 5 })
            await vi.advanceTimersByTimeAsync(5 * MINUTE)
            report("attackNomads", "running")
        }
        expect(reasons()).toHaveLength(1)
        report("attackNomads", "stopped", "statusCampRunLimit", { limit: 5 })
        await vi.advanceTimersByTimeAsync(3 * MINUTE)
        expect(reasons()[1]).toMatchObject({ level: 1, parts: [{ key: "statusCampRunLimit" }] })
        report("attackNomads", "waiting", "statusCampsCooling", { minutes: 5 })
        await vi.advanceTimersByTimeAsync(3 * MINUTE)
        expect(reasons()).toHaveLength(3)
    })
})

describe("a bot with nothing left to do", () => {
    test("says so once after ten minutes, with the reason of each module", async () => {
        const { report, idle } = watch()
        report("wheelSpin", "waiting", "statusWheelSpinOutOfTickets")
        report("attackNomads", "stopped", "statusCampRunLimit", { limit: 5 })
        await vi.advanceTimersByTimeAsync(9 * MINUTE)
        expect(idle()).toEqual([])
        await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE)
        expect(idle()).toEqual([{ plugin: "ggeBot", level: 0, parts: ["botIdle",
            " ", "wheelSpin", ": ", { key: "statusWheelSpinOutOfTickets", params: {} },
            " ", "attackNomads", ": ", { key: "statusCampRunLimit", params: { limit: 5 } }] }])
    })

    test("is not one where a module works, and the next quiet spell is told again", async () => {
        const { report, idle } = watch()
        report("wheelSpin", "waiting", "statusWheelSpinNoWheel")
        report("attackNomads", "running")
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(idle()).toEqual([])
        for (let i = 0; i < 2; i++) {
            report("attackNomads", "waiting", "statusCampNoTroops")
            await vi.advanceTimersByTimeAsync(11 * MINUTE)
            report("attackNomads", "running")
        }
        expect(idle()).toHaveLength(2)
    })

    test("can still have the helpers every bot runs and a guard that only watches", async () => {
        const { report, idle } = watch()
        report("attack", "running", "statusAttacksToday", { used: 0, limit: 4500 })
        report("autoStation", "running", "statusStationWatching", { count: 6 })
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(idle(), "no module that acts is on").toEqual([])
        report("wheelSpin", "waiting", "statusWheelSpinNoWheel")
        await vi.advanceTimersByTimeAsync(11 * MINUTE)
        expect(idle()).toHaveLength(1)
    })

    test.each(["statusTowersAllOut", "statusSendResourcesOnTheWay"])("is not one with armies or carts out (%s)", async reasonKey => {
        const { report, idle } = watch()
        report("attackBarronsFirePeaks", "waiting", reasonKey)
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(idle()).toEqual([])
    })

    test.each(["statusTowersNoTroops", "statusCampNoTroops", "statusCampPlanShort"])("is not one that waits for the armies it sent (%s), until they are back", async reasonKey => {
        let out = true
        const { report, idle } = watch({ marchesOut: () => out })
        report("attackBarronsFirePeaks", "waiting", reasonKey, { castle: "Home" })
        await vi.advanceTimersByTimeAsync(3 * 60 * MINUTE)
        expect(idle()).toEqual([])
        out = false
        await vi.advanceTimersByTimeAsync(10 * MINUTE)
        expect(idle()).toMatchObject([{ parts: ["botIdle", " ", "attackBarronsFirePeaks", ": ", { key: reasonKey }] }])
    })
})

test("every status the notice names is in en.json", () => {
    const named = readFileSync(join(repo, "idleNotice.js"), "utf8").match(/"(status\w+|botIdle)"/g).map(key => key.slice(1, -1))
    expect(named.filter(key => !en[key] && !en[`${key}_other`])).toEqual([])
})

test("every attack module that waits for troops says so through the shared line", () => {
    const dir = join(repo, "plugins", "attack")
    const own = readdirSync(dir).filter(file => /console\.\w+\("waitingForMoreTroops"/.test(readFileSync(join(dir, file), "utf8")))
    expect(own).toEqual([])
})
