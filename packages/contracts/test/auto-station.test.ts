import { describe, expect, test } from "vitest"
import { AutoStationStatus } from "../src/auto-station.ts"

const threat = {
    kingdom: 0, castleId: 1001, name: "Ada's Keep", x: 100, y: 200, phase: "threatened",
    attacks: 2, landsAt: 1_800_000_600_000, leavesAt: 1_800_000_540_000, recallAt: null, troopsLeftHome: false,
}

describe("Auto Station's plan for each threatened castle in a status report", () => {
    test("reads a castle whose troops are due to leave", () => {
        expect(AutoStationStatus.parse({ dryRun: false, threats: [threat] })).toEqual({ dryRun: false, threats: [threat] })
    })

    test("reads a quiet watch with no castle under attack", () => {
        expect(AutoStationStatus.parse({ dryRun: true, threats: [] }).threats).toEqual([])
    })

    test.each([
        ["a phase the page can't name", { ...threat, phase: "panicking" }],
        ["a negative attack count", { ...threat, attacks: -1 }],
        ["a castle without its place", { ...threat, x: undefined }],
    ])("is refused for %s", (_, bad) => {
        expect(AutoStationStatus.safeParse({ dryRun: false, threats: [bad] }).success).toBe(false)
    })
})
