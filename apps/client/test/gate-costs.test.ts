import { describe, expect, test } from "vitest"
import type { PluginCatalogEntry, PublicAccount } from "@gge/contracts"
import { gateView } from "../src/gate-costs.ts"
import { optionsToSave, optionValues } from "../src/plugin-values.ts"

type Status = NonNullable<PublicAccount["status"]>
const castle = (kingdom: number, id: number, name: string) => ({ kingdom, id, name, x: 1, y: 1, type: 1 })
const listed = (kingdom: number, id: number, openGate: { count: number; sixHours: number; twelveHours: number } | null) =>
    ({ kingdom, id, readAt: 0, stock: {}, units: { defenders: [], attackers: [], defenceTools: [], attackTools: [] }, publicOrder: null, productivity: null, guards: null, population: null, openGate })
const status = (rubies: number | null, castles = [castle(0, 1, "Keep"), castle(0, 2, "Outpost"), castle(10, 3, "Berimond Camp")],
    read = [listed(0, 1, { count: 1, sixHours: 1110, twelveHours: 1720 }), listed(0, 2, null), listed(10, 3, { count: 0, sixHours: 450, twelveHours: 700 })]) => ({
    castles,
    resources: { food: null, mead: null, cash: null, gold: rubies, aquamarine: null, attackDailyCount: null, reportedAt: null },
    readBack: { castles: read, movements: [], defence: null, khanRage: null },
} as unknown as Status)

describe("the gate costs on the Auto Station status card", () => {
    test("lists each castle outside Berimond with its open-gate count and both prices, in the castle list's order", () => {
        const view = gateView(status(5000), { stationGateFallback: 1, stationGateMaxRubies: 2000 })
        expect(view).toMatchObject({ length: "sixHours", cap: 2000, rubies: 5000 })
        expect(view.castles).toEqual([
            { key: "0:1", name: "Keep", count: 1, sixHours: 1110, twelveHours: 1720, stays: null },
            { key: "0:2", name: "Outpost", count: null, sixHours: null, twelveHours: null, stays: "unknown" },
        ])
    })

    test("says why a castle's gates would stay shut at the chosen length: above the cap, or more rubies than the player has", () => {
        expect(gateView(status(5000), { stationGateFallback: 2, stationGateMaxRubies: 1000 }).castles[0]!.stays).toBe("overCap")
        expect(gateView(status(1500), { stationGateFallback: 2, stationGateMaxRubies: 2000 }).castles[0]!.stays).toBe("short")
        expect(gateView(status(null), { stationGateFallback: 2, stationGateMaxRubies: 2000 }).castles[0]!.stays, "rubies the bot hasn't read keep the gates shut").toBe("short")
    })

    test("with the gates off, names no length and no reason, and still shows the prices", () => {
        const view = gateView(status(5000), { stationGateFallback: 0, stationGateMaxRubies: 700 })
        expect(view.length).toBeNull()
        expect(view.castles[0]).toMatchObject({ sixHours: 1110, stays: null })
    })

    test("before the bot has run there are no rubies and no castles", () => {
        expect(gateView(null, { stationGateFallback: 1, stationGateMaxRubies: 700 })).toEqual({ length: "sixHours", cap: 700, rubies: null, castles: [] })
    })

    test("a castle the snapshot hasn't listed yet shows as unknown", () => {
        const view = gateView(status(5000, [castle(0, 1, "Keep")], []), { stationGateFallback: 1, stationGateMaxRubies: 700 })
        expect(view.castles).toEqual([{ key: "0:1", name: "Keep", count: null, sixHours: null, twelveHours: null, stays: "unknown" }])
    })

    test("a cap the player cleared reads as the default the bot falls back to", () => {
        const entry = { key: "autoStation", force: false, hidden: false, options: [
            { type: "Select", key: "stationGateFallback", selection: ["Off", "6 hours", "12 hours"], default: 0 },
            { type: "Number", key: "stationGateMaxRubies", min: 0, max: 60_000, default: 700 },
        ] } as unknown as PluginCatalogEntry
        const view = gateView(status(5000), optionValues(entry, optionsToSave(entry, { stationGateFallback: 1, stationGateMaxRubies: null })))
        expect(view.cap).toBe(700)
    })
})
