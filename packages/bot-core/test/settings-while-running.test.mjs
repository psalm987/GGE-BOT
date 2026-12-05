import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { melee, ranged } = require("./harness/army-bots.cjs")
const { runEvent } = require("./harness/event-bots.cjs")

/**
 * Hands a plugin new settings the way SetPluginOptions does while the bot runs (ggeBot.js applyPluginOptions): the set
 * is replaced whole, in the object botConfig.plugins holds, with no restart.
 */
function applyPluginOptions(stored, next) {
    for (const key of Object.keys(stored))
        if (!Object.hasOwn(next, key))
            delete stored[key]
    Object.assign(stored, next)
}

const inventory = () => [melee(601, 5000, { meleeAttack: "90" }), ranged(603, 5000, { rangeAttack: "80" })]
const items = { eventAutoScalingCamps: [{ eventAutoScalingCampID: 5, camplevel: "50", playerRageCap: "1500" }] }
const FEATHER = { HBW: -1, PTT: 1 }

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
    return sent.map(({ HBW, PTT }) => ({ HBW, PTT }))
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
})
