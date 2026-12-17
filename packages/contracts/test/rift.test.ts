import { describe, expect, test } from "vitest"
import { BotStatus, RiftStatus } from "../src/index.ts"

const rift = {
    bossId: 2, active: true, level: 3, health: 71.5, points: 40, needed: 60, onlyLevelRewards: false,
    levels: [
        { level: 1, minPoints: 5, riftCoins: 0, troops: 12_000, lootBox: true },
        { level: 2, minPoints: 15, riftCoins: 100, troops: 60_000, lootBox: false },
    ],
}

describe("the Rift Raid boss in a status report", () => {
    test("reads a full report", () => {
        expect(RiftStatus.parse(rift)).toEqual(rift)
    })

    test("reads a boss whose level the item tables lack", () => {
        expect(RiftStatus.parse({ ...rift, level: null, needed: null, levels: [] }).level).toBeNull()
    })

    test.each([
        ["a health over 100", { ...rift, health: 100.5 }],
        ["negative points", { ...rift, points: -1 }],
        ["a boss with no id", { ...rift, bossId: 0 }],
        ["a ladder over thirty levels", { ...rift, levels: Array.from({ length: 31 }, (_, i) => ({ level: i + 1, minPoints: i, riftCoins: 0, troops: 0, lootBox: false })) }],
        ["a level that lacks its loot box", { ...rift, levels: [{ level: 1, minPoints: 5, riftCoins: 0, troops: 0 }] }],
    ])("is refused for %s", (_, report) => {
        expect(RiftStatus.safeParse(report).success).toBe(false)
    })

    test("a bot status without it reads as no boss", () => {
        const base = { actualState: "running", heartbeatAt: null, lastError: null, bannedUntil: null }
        expect(BotStatus.parse(base).rift).toBeNull()
        expect(BotStatus.parse({ ...base, rift }).rift).toEqual(rift)
    })
})
