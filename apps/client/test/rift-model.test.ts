import { describe, expect, test } from "vitest"
import type { RiftStatus } from "@gge/contracts"
import { bossNameKey, pointsShare, riftRows, youOn } from "../src/rift-model.ts"

const status = (over: Partial<RiftStatus> = {}): RiftStatus => ({
    bossId: 1, active: true, level: 3, health: 80, points: 40, needed: 60, onlyLevelRewards: false,
    levels: [1, 2, 3, 4, 9].map(level => ({ level, minPoints: [5, 15, 60, 140, 850][[1, 2, 3, 4, 9].indexOf(level)]!, riftCoins: level * 10, troops: level * 1000, lootBox: level % 2 === 1 })),
    ...over,
})

describe("where the player stands on the ladder", () => {
    test("the levels below the current one say nothing, the current one is in progress, and the ones above are not yet", () => {
        expect(riftRows(status()).map(row => [row.level, row.you])).toEqual([[1, null], [2, null], [3, "current"], [4, "notYet"], [9, "notYet"]])
    })

    test("the current level is reached once the points are the level's minimum", () => {
        expect(youOn({ level: 3, minPoints: 60, riftCoins: 0, troops: 0, lootBox: false }, { level: 3, points: 59 })).toBe("current")
        expect(youOn({ level: 3, minPoints: 60, riftCoins: 0, troops: 0, lootBox: false }, { level: 3, points: 60 })).toBe("reached")
    })

    test("with no known level no row is marked", () => {
        expect(riftRows(status({ level: null, needed: null })).every(row => row.you === null)).toBe(true)
    })

    test("keeps each row's rewards as the contract gives them", () => {
        expect(riftRows(status())[3]).toEqual({ level: 4, minPoints: 140, riftCoins: 40, troops: 4000, lootBox: false, you: "notYet" })
    })
})

describe("the points as a share of what the level needs", () => {
    test.each([[40, 60, 67], [60, 60, 100], [90, 60, 100], [0, 60, 0]])("%i of %i is %i percent", (points, needed, share) => {
        expect(pointsShare({ points, needed })).toBe(share)
    })

    test("is none while the level's need is unknown", () => {
        expect(pointsShare({ points: 40, needed: null })).toBeNull()
        expect(pointsShare({ points: 40, needed: 0 })).toBeNull()
    })
})

test("a boss's name is a key of the bot's catalog", () => {
    expect(bossNameKey(2)).toBe("riftBoss_2")
})
