import { createRequire } from "node:module"
import { afterEach, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule } = require("./harness/load.cjs")

afterEach(() => vi.useRealTimers())

test("a castle's shortage is news once an hour while it lasts, and at once after an attack left", () => {
    vi.useFakeTimers()
    const { mod: { shortageIsNews, endShortage } } = loadModule("troopShortage.js")
    const home = { id: 1 }, outpost = { id: 2 }
    expect([shortageIsNews("a.js", home), shortageIsNews("a.js", home), shortageIsNews("a.js", outpost), shortageIsNews("b.js", home)]).toEqual([true, false, true, true])
    vi.advanceTimersByTime(61 * 60_000)
    expect([shortageIsNews("a.js", home), shortageIsNews("a.js", home)]).toEqual([true, false])
    endShortage("a.js")
    expect(shortageIsNews("a.js", home)).toBe(true)
})
