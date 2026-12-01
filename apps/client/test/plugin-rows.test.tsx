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

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })
const { COLUMNS } = createRequire(import.meta.url)("../../../packages/bot-core/playerAttackPlan.js") as { COLUMNS: RowColumn[] }

const html = (plugin: string, columns: RowColumn[], rows: RowValue[]) => {
    const def = { type: "Rows", key: "profiles", columns, default: [] } as PluginOptionDef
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
