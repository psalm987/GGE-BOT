import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { fakeBot, loadModule } = require("./harness/load.cjs")

describe("how attacks on Berimond towers end", () => {
    const { newResults, resultCounter } = loadModule("berimondResults.js", { bot: fakeBot(), items: { units: [] } }).mod
    /** Lands one attack a second, each by its own commander, and judges them all at once. */
    function fight(ends) {
        let now = 1_000_000, points = 0
        const heard = []
        const counter = resultCounter(newResults(now), { clock: () => now, onEnd: (tower, lost) => heard.push([tower, lost]) })
        counter.points(points)
        ends.forEach((_, i) => counter.sent({ id: i, lordID: i, commander: i, landsAt: now + 5000 * (i + 1), tower: `${i}:0` }))
        ends.forEach((end, i) => {
            now += 5000
            if (end == "won")
                counter.points(points += 100)
            if (end == "won" || end == "home")
                counter.home(i)
        })
        now += 60_000
        counter.judge()
        return heard
    }

    test("are told in the order they landed, so wins between losses are not told first", () => {
        expect(fight(["lost", "won", "lost", "won", "lost"])).toEqual([["0:0", true], ["1:0", false], ["2:0", true], ["3:0", false], ["4:0", true]])
    })

    test("an army that comes home without points, as from a tower that had fallen, did not lose", () => {
        expect(fight(["home"])).toEqual([["0:0", false]])
    })
})
