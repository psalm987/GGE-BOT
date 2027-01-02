import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import type { ReadBackCastle } from "@gge/contracts"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { castleRows, soldiersIn, unitsByPlace } from "../src/live-units-model.ts"
import { CastleUnitsCard } from "../src/pages/LiveViewUnits.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })

const AT = 1_800_000_000_000
const NONE = { defenders: [], attackers: [], defenceTools: [], attackTools: [] }
const castle = (kingdom: number, id: number, over: Partial<ReadBackCastle> = {}): ReadBackCastle =>
    ({ kingdom, id, readAt: AT, stock: {}, units: NONE, travelling: NONE, wounded: { defenders: [], attackers: [] }, publicOrder: null, productivity: null, guards: null, population: null, openGate: null, ...over })
const keep = castle(0, 1, {
    units: { ...NONE, attackers: [{ wodID: 271, amount: 120 }], attackTools: [{ wodID: 950, amount: 30 }] },
    travelling: { ...NONE, attackers: [{ wodID: 271, amount: 80 }] },
    wounded: { defenders: [{ wodID: 220, amount: 5 }], attackers: [] },
})
const storm = castle(4, 2, { units: { ...NONE, attackers: [{ wodID: 272, amount: 200 }, { wodID: 271, amount: 100 }] }, travelling: null, wounded: null })
const names = [{ kingdom: 0, id: 1, name: "Main Keep", x: 693, y: 526, type: 1 }, { kingdom: 4, id: 2, name: "Storm Hold", x: 300, y: 310, type: 12 }]

describe("units by place", () => {
    test("add up every castle's units of one kind, the largest first, with soldiers and tools apart", () => {
        const all = unitsByPlace([keep, storm])
        expect(all.home).toEqual({ soldiers: 420, tools: 30, groups: [
            { group: "attackers", total: 420, units: [{ wodID: 271, amount: 220 }, { wodID: 272, amount: 200 }] },
            { group: "attackTools", total: 30, units: [{ wodID: 950, amount: 30 }] },
        ] })
        expect([all.travelling!.soldiers, all.wounded!.soldiers, soldiersIn(all)]).toEqual([80, 5, 505])
    })

    test("tell a place the bot hasn't read from an empty one", () => {
        expect(unitsByPlace([storm])).toMatchObject({ travelling: null, wounded: null })
        expect(unitsByPlace([castle(0, 3)]).wounded).toEqual({ soldiers: 0, tools: 0, groups: [] })
    })

    test("list the castles by kingdom under the names the bot found", () => {
        expect(castleRows([storm, keep], names).map(row => row.castle?.name)).toEqual(["Main Keep", "Storm Hold"])
    })
})

describe("the troops and tools card", () => {
    const i18n = createServerI18n({ en: { client, common } })
    const card = (castles: ReadBackCastle[]) => renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
            <QueryClientProvider client={new QueryClient()}>
                <CastleUnitsCard readBack={{ at: AT, castles, movements: [], movementCount: 0, seen: [] }} castles={names} />
            </QueryClientProvider>
        </I18nextProvider>,
    )

    test("opens on all castles, with each castle to choose", () => {
        const html = card([keep, storm])
        expect(html).toContain(client["liveView.army.allCastles"])
        expect(html).toContain("Soldiers: 505")
        expect(html.match(/<button type="button" class="gge-army-castle"/g)).toHaveLength(2)
    })

    test("says nobody is wounded only once the bot has read the hospital", () => {
        expect(card([castle(0, 1)])).toContain(client["liveView.army.none.wounded"])
        const unread = card([storm])
        expect(unread).not.toContain(client["liveView.army.none.wounded"])
        expect(unread).toContain("The bot hasn&#x27;t read this yet.")
    })

    test("says so when the game hasn't listed any castle", () => {
        expect(card([])).toContain("The game hasn&#x27;t listed")
    })
})
