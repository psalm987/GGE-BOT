import { createRequire } from "node:module"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Form } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import type { PluginCatalogEntry, PluginOptionDef, RowColumn, RowValue } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { PluginOptionField } from "../src/components/PluginOptionField.tsx"
import { rowsComplete } from "../src/panel-model.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })
const { COLUMNS } = createRequire(import.meta.url)("../../../packages/bot-core/playerAttackPlan.js") as { COLUMNS: RowColumn[] }

const html = (plugin: string, columns: RowColumn[], rows: RowValue[], extra: { ordered?: true } = {}) => {
    const def = { type: "Rows", key: "profiles", columns, default: [], ...extra } as PluginOptionDef
    return renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
            <QueryClientProvider client={new QueryClient()}>
                <Form initialValues={{ options: { profiles: rows } }}>
                    <PluginOptionField entry={{ key: plugin, options: [def] } as unknown as PluginCatalogEntry} def={def} castles={[]} hidden={false} />
                </Form>
            </QueryClientProvider>
        </I18nextProvider>,
    )
}
const shown = (markup: string, text: string) => markup.split(`>${text}<`).length - 1

const profile = { playerState: 1, playerKingdom: 0, playerX: 412, playerY: 733, playerCastleType: 0, sourceCastle: { kingdom: 0, id: -1 }, playerCommander: 0, playerGeneral: 104, playerPreset: 3, playerWaves: 2, playerTimes: 1 }

describe("a Rows table with more columns than a card holds", () => {
    const markup = html("attackCastleLords", COLUMNS, [profile, { ...profile, playerCommander: 2 }])

    test("names every field in its own row, the last column included, so a row that wraps still reads", () => {
        for (const header of [bot.playerState, bot.playerCommander, bot.playerTimes])
            expect(shown(markup, header)).toBe(2)
    })

    test("lets a row's fields wrap onto more lines instead of running past the card", () => {
        expect(markup).toContain("repeat(auto-fill")
    })

    test("holds each field box to its column and each castle select to the box, so a long pick cannot widen it", () => {
        const boxes = markup.split("grid-template-columns:minmax(0, 1fr)").length - 1
        expect(boxes).toBe(2 * COLUMNS.length)
        expect(markup).toMatch(/<div class="ant-select[^"]*"[^>]*style="width:100%"/)
    })

    test("shows a row's commander as any of the picked commanders, or the commander's number", () => {
        expect(markup).toContain("Any from the picked commanders")
        expect(markup).toContain('title="2"')
    })
})

describe("a tick box that stands in for a number", () => {
    const columns: RowColumn[] = [{ key: "batch", type: "number", min: 1, max: 1000 }, { key: "maxBatch", type: "checkbox", insteadOf: "batch" }]
    const inputs = (row: RowValue) => [...html("recruitTools", columns, [row]).matchAll(/<input[^>]*>/g)].map(([tag]) => tag)

    test("ticked, switches the number off and keeps what was typed", () => {
        const [number, box] = inputs({ batch: 250, maxBatch: true })
        expect(number).toMatch(/\sdisabled/)
        expect(number).toContain('value="250"')
        expect(box).toMatch(/type="checkbox"/)
        expect(box).toMatch(/\schecked/)
    })

    test("unticked, leaves the number to type in", () => {
        const [number, box] = inputs({ batch: 250 })
        expect(number).not.toMatch(/\sdisabled/)
        expect(box).not.toMatch(/\schecked/)
    })

    test("a row needs the number only while the box is not ticked", () => {
        expect(rowsComplete(columns, [{ maxBatch: true }, { batch: 5 }])).toBe(true)
        expect(rowsComplete(columns, [{}])).toBe(false)
        expect(rowsComplete(columns, [{ maxBatch: false }])).toBe(false)
    })
})

describe("a Rows table with a few columns", () => {
    test("keeps one header line over its rows", () => {
        const columns: RowColumn[] = [{ key: "playerX", type: "number", min: 0, max: 10 }, { key: "playerY", type: "number", min: 0, max: 10 }]
        const markup = html("attackCastleLords", columns, [{ playerX: 1, playerY: 2 }, { playerX: 3, playerY: 4 }])
        expect(shown(markup, "Target X")).toBe(1)
    })

    test("leaves its cells and castle selects unstyled", () => {
        const columns: RowColumn[] = [{ key: "playerX", type: "number", min: 0, max: 10 }, { key: "sourceCastle", type: "castle" }]
        const markup = html("attackCastleLords", columns, [{ playerX: 1 }])
        expect(markup).not.toContain("minmax(0, 1fr)")
        expect(markup).toMatch(/<div class="ant-select[^"]*"(?![^>]*style=)/)
    })
})

describe("a Rows table the plugin reads from the top", () => {
    const columns: RowColumn[] = [{ key: "dethroneWay", type: "choice", selection: ["Exile, paid in coins", "Exile, paid in Khan medals"] }, { key: "dethroneMaxEach", type: "number", min: 1, max: 10 }]
    const rows = [{ dethroneWay: 0, dethroneMaxEach: 1 }, { dethroneWay: 1, dethroneMaxEach: 2 }]
    const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*aria-label="(Move [^"]*)"[^>]*>/g)].map(([tag, name]) => [name, /\sdisabled/.test(tag)])

    test("moves each row up and down by its choice's name, but not past either end", () => {
        expect(buttons(html("attackForeign", columns, rows, { ordered: true }))).toEqual([
            ["Move Exile, paid in coins up", true], ["Move Exile, paid in coins down", false],
            ["Move Exile, paid in Khan medals up", false], ["Move Exile, paid in Khan medals down", true],
        ])
    })
    test("has no move buttons when the order means nothing", () => {
        expect(buttons(html("attackForeign", columns, rows))).toEqual([])
    })
})
