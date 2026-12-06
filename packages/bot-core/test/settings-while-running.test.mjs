import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { melee, ranged, tool, startTowers, tower, castleAt } = require("./harness/army-bots.cjs")
const { runEvent } = require("./harness/event-bots.cjs")
const { applyPluginOptions } = require("./harness/load.cjs")

const inventory = () => [melee(601, 5000, { meleeAttack: "90" }), ranged(603, 5000, { rangeAttack: "80" })]
const items = { eventAutoScalingCamps: [{ eventAutoScalingCampID: 5, camplevel: "50", playerRageCap: "1500" }] }
const FEATHER = { HBW: -1, PTT: 1 }
const ride = ({ HBW, PTT }) => ({ HBW, PTT })

/** Runs two attacks and hands the plugin `next` as its settings between them. */
async function changedBetweenAttacks(plugin, stored, next, game) {
    let turns = 0
    const waitToAttack = async job => {
        if (++turns == 2)
            applyPluginOptions(stored, next)
        return job()
    }
    const { sent } = await runEvent(plugin, stored, { inventory: inventory(), items, start: { EDID: 3 }, sends: 2, waitToAttack, ...game })
    expect(sent).toHaveLength(2)
    return sent.map(ride)
}

describe("a horse changed while the bot runs rides from the next attack, without a restart", () => {
    test("Nomad camps: coin horse, then Feather", async () => {
        const [before, after] = await changedBetweenAttacks("attackNomads",
            { commanderWhiteList: "1-99", horse: 1 }, { commanderWhiteList: "1-99", horse: 2 },
            { areas: [{ type: 27, x: 110, y: 105, extraData: [0, 0, 0, 0, 0, 5, 0] }] })
        expect(before).toMatchObject({ PTT: 0 })
        expect(before.HBW).toBeGreaterThan(0)
        expect(after).toEqual(FEATHER)
    })

    test("Khan: Use coin, then Use feather", async () => {
        const [before, after] = await changedBetweenAttacks("attackKhan",
            { commanderWhiteList: "1-99", useCoin: true }, { commanderWhiteList: "1-99", useCoin: false, useFeather: true },
            { areas: [{ type: 35, x: 110, y: 105, extraData: [0, 0, 0, 0, 0, 0, 5] }] })
        expect(before).toMatchObject({ PTT: 0 })
        expect(before.HBW).toBeGreaterThan(0)
        expect(after).toEqual(FEATHER)
    })

    test("Berimond invasion camps: Use coin, then Use feather", async () => {
        const [before, after] = await changedBetweenAttacks("attackBerimondInvasion",
            { commanderWhiteList: "1-99", useCoin: true }, { commanderWhiteList: "1-99", useCoin: false, useFeather: true },
            { areas: [{ type: 30, x: 110, y: 105, extraData: [0, 12, 0, 0, 0, 0, 100] }] })
        expect(before).toMatchObject({ PTT: 0 })
        expect(before.HBW).toBeGreaterThan(0)
        expect(after).toEqual(FEATHER)
    })

    test("Storm forts: Use coin, then Use feather", async () => {
        const [before, after] = await changedBetweenAttacks("attackStormForts",
            { commanderWhiteList: "1-99", allowLvl70Easy: true, useCoin: true }, { commanderWhiteList: "1-99", allowLvl70Easy: true, useFeather: true },
            { areas: [{ type: 25, x: 110, y: 105, extraData: [0, 0, 8, 0, 3, 0], timeSinceRequest: 0 }], castle: { aqua: 0, getProductionData: { maxAmountAqua: 1_000_000 } } })
        expect(before).toMatchObject({ PTT: 0 })
        expect(before.HBW).toBeGreaterThan(0)
        expect(after).toEqual(FEATHER)
    })

    describe("Barons", () => {
        afterEach(() => {
            vi.useRealTimers()
            vi.restoreAllMocks()
        })
        test("coin horse, then Feather", async () => {
            vi.useFakeTimers()
            for (const method of ["warn", "info", "log", "debug"])
                vi.spyOn(console, method).mockImplementation(() => {})
            const stored = { horse: 1 }
            const stock = [melee(601, 500_000), ranged(603, 500_000), tool(614, 500_000, { wallBonus: "10" })]
            let sends = 0
            const game = startTowers(stored, {
                castles: [castleAt(0, 1, 600, 600, { inventory: stock })], map: [tower(605, 600, { victories: 300 }), tower(606, 600, { victories: 300 })],
                commanders: 2, travelSeconds: 30, cooldown: 60,
                sendResult: () => void (++sends == 1 && applyPluginOptions(stored, { horse: 2 })),
            })
            await vi.advanceTimersByTimeAsync(10 * 60_000)
            const [before, after] = game.sent.map(ride)
            expect(before).toMatchObject({ PTT: 0 })
            expect(before.HBW).toBeGreaterThan(0)
            expect(after).toEqual(FEATHER)
        })
    })
})
