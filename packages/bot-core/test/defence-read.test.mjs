import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

afterEach(() => vi.useRealTimers())

const MINUTE = 60_000
const main = { id: 5, kingdomID: 0, areaInfo: { type: 1, x: 40, y: 50 } }

/** The defence read with the player `away` in another kingdom or not; each step it takes is in `steps`. */
function watch({ away }) {
    vi.useFakeTimers()
    const bot = fakeBot()
    const steps = []
    let job
    const chores = {
        ask: async cmd => { steps.push(cmd); return { result: 0, reply: {} } },
        chore: (_name, task) => { job = task },
    }
    const { mod } = loadModule("defenceRead.js", { bot, extra: { "./chores.js": chores } })
    mod.watchDefence(() => main, unit => unit, () => away())
    bot.events.emit("load")
    return { steps, read: () => job(() => true) }
}

describe("the main castle's defence read", () => {
    test("in the main castle's kingdom it reads without a join", async () => {
        const { steps, read } = watch({ away: () => false })
        await read()
        expect(steps).toEqual(["dfc"])
    })

    test("from another kingdom it skips the read until the next one, and joins no castle for it", async () => {
        const { steps, read } = watch({ away: () => true })
        const wait = await read()
        expect(steps).toEqual([])
        expect(wait).toBeGreaterThanOrEqual(15 * MINUTE)
    })
})
