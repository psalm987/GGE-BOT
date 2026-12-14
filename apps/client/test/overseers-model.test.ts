import { describe, expect, test } from "vitest"
import { OVERSEER_SERVICES, type OverseersStatus } from "@gge/contracts"
import { durationParts, newestFirst, overseerRows, spentToday } from "../src/overseers-model.ts"

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const DAY = 24 * HOUR

const status = (over: Partial<OverseersStatus> = {}): OverseersStatus => ({
    logOnly: true, master: true, checkedAt: NOW - 60_000, nextCheckAt: NOW + 30 * 60_000, lastBoughtAt: null, spentToday: 0, spentResetsAt: NOW + 6 * HOUR, dailyRubies: 5000,
    services: OVERSEER_SERVICES.map(({ id }) => ({ id, enabled: false, due: null, active: null, endsAt: null, offer: null })),
    history: [], ...over,
})

describe("a duration", () => {
    test("shows its two largest units", () => {
        expect(durationParts(3 * DAY + 4 * HOUR + 30 * 60_000)).toEqual([{ unit: "day", value: 3 }, { unit: "hour", value: 4 }])
        expect(durationParts(2 * HOUR + 5 * 60_000)).toEqual([{ unit: "hour", value: 2 }, { unit: "minute", value: 5 }])
        expect(durationParts(7 * DAY)).toEqual([{ unit: "day", value: 7 }])
    })

    test("is under a minute rather than nothing when it is short, and never negative", () => {
        expect(durationParts(20_000)).toEqual([{ unit: "minute", value: 0 }])
        expect(durationParts(-5000)).toEqual([{ unit: "minute", value: 0 }])
    })
})

describe("the rows", () => {
    test("list the ten services in order, the marauder as its own category", () => {
        const rows = overseerRows(status(), () => false, NOW)
        expect(rows.map(row => row.id)).toEqual(["marauder", "food", "stone", "wood", "mead", "beef", "honey", "taxCollector", "drillInstructor", "speedBoost"])
        expect(rows[0]!.category).toBe("marauder")
    })

    test("with no report yet, take their switches from the saved settings and show nothing read", () => {
        const rows = overseerRows(null, id => id === "food", NOW)
        expect(rows.find(row => row.id === "food")).toMatchObject({ enabled: true, left: { kind: "unknown" }, offer: null, last: null })
        expect(rows.find(row => row.id === "wood")).toMatchObject({ enabled: false })
    })

    test("show the time left of a running service and that a missing one has run out", () => {
        const rows = overseerRows(status({ services: [
            { id: "food", enabled: true, due: false, active: true, endsAt: NOW + 2 * HOUR, offer: { price: 563, seconds: 7 * DAY / 1000, discount: 65 } },
            { id: "stone", enabled: true, due: true, active: false, endsAt: null, offer: null },
        ] }), () => false, NOW)
        expect(rows.find(row => row.id === "food")).toMatchObject({ left: { kind: "running", ms: 2 * HOUR }, offer: { price: 563, discount: 65 } })
        expect(rows.find(row => row.id === "stone")).toMatchObject({ left: { kind: "out" } })
        expect(rows.find(row => row.id === "wood")).toMatchObject({ left: { kind: "unknown" } })
    })

    test("a running service whose time is over by the clock is shown as having run out", () => {
        const rows = overseerRows(status({ services: [{ id: "food", enabled: true, due: true, active: true, endsAt: NOW - 1000, offer: null }] }), () => false, NOW)
        expect(rows.find(row => row.id === "food")).toMatchObject({ left: { kind: "out" } })
    })

    test("give each service its newest history entry as its last result", () => {
        const history = [
            { at: NOW - 3 * HOUR, id: "food" as const, outcome: "skipped" as const, reason: "overCap" as const, price: 700, discount: null },
            { at: NOW - 2 * HOUR, id: "wood" as const, outcome: "bought" as const, reason: null, price: 625, discount: null },
            { at: NOW - HOUR, id: "food" as const, outcome: "bought" as const, reason: null, price: 563, discount: 65 },
        ]
        const rows = overseerRows(status({ history }), () => false, NOW)
        expect(rows.find(row => row.id === "food")!.last).toEqual(history[2])
        expect(rows.find(row => row.id === "wood")!.last).toEqual(history[1])
        expect(rows.find(row => row.id === "mead")!.last).toBeNull()
    })

    test("say a switched-on, running service is not due when the bot read that it is not", () => {
        const rows = overseerRows(status({ services: [{ id: "food", enabled: true, due: false, active: true, endsAt: NOW + DAY, offer: null }] }), () => false, NOW)
        expect(rows.find(row => row.id === "food")!.notDue).toBe(true)
        expect(rows.find(row => row.id === "wood")!.notDue).toBe(false)
    })
})

describe("spent today", () => {
    test("shows the worker's total while its UTC day is still running", () => {
        expect(spentToday(status({ spentToday: 1200 }), NOW)).toBe(1200)
    })

    test("is 0 from midnight UTC on, even before the next check reports", () => {
        const reported = status({ spentToday: 1200, spentResetsAt: NOW + HOUR })
        expect(spentToday(reported, NOW + HOUR - 1)).toBe(1200)
        expect(spentToday(reported, NOW + HOUR)).toBe(0)
    })

    test("is 0 with no report yet", () => {
        expect(spentToday(null, NOW)).toBe(0)
    })
})

describe("the history", () => {
    test("lists the newest entry first and at most the count asked", () => {
        const entry = (at: number) => ({ at, id: "food" as const, outcome: "bought" as const, reason: null, price: 1, discount: null })
        expect(newestFirst([entry(1), entry(3), entry(2)], 2).map(e => e.at)).toEqual([3, 2])
    })
})
