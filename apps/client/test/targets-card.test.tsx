import { createRequire } from "node:module"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import type { PluginCatalogEntry, PluginOptionDef, RowColumn, RowValue } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { PluginSection } from "../src/components/PluginSection.tsx"
import { cardsOf } from "../src/plugin-values.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })
const { COLUMNS } = createRequire(import.meta.url)("../../../packages/bot-core/playerAttackPlan.js") as { COLUMNS: RowColumn[] }

const options = [
    { type: "Checkbox", key: "playerLogOnly", default: true, card: "targets" },
    { type: "Rows", key: "profiles", columns: COLUMNS, default: [], card: "targets" },
    { type: "Number", key: "maxPerDay", min: 1, max: 200, default: 5 },
] as PluginOptionDef[]
const entry = { key: "attackCastleLords", options } as unknown as PluginCatalogEntry
const row = { playerState: 1, playerKingdom: 0, playerX: 412, playerY: 733, playerCastleType: 0, sourceCastle: { kingdom: 0, id: -1 }, playerCommander: 0, playerGeneral: 0, playerPreset: 0, playerWaves: 1, playerTimes: 1 }

const section = (card: string | undefined, rows: RowValue[] = []) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <PluginSection entry={entry} card={card} state={{ baseline: {}, values: { attackCastleLords: { enabled: true, options: { profiles: rows, playerLogOnly: true, maxPerDay: 5 } } } }}
                disabled={false} castles={[]} accountId={undefined} register={() => {}} onOptions={() => {}} />
        </QueryClientProvider>
    </I18nextProvider>,
)

describe("the Targets to attack card", () => {
    test("is named, and says where to add coordinates when no target is saved", () => {
        const html = section("targets")
        expect(html).toContain("Targets to attack")
        expect(html).toContain("Add the coordinates you want to attack.")
        expect(html).toContain("Add target")
    })

    test("holds Log only and the targets, and none of the plugin's other options", () => {
        const html = section("targets")
        expect(html).toContain(bot.playerLogOnly)
        expect(html).not.toContain(bot.maxPerDay)
    })

    test("shows kingdom, X, Y and castle type before the other fields of a target", () => {
        const html = section("targets", [row])
        const at = ["Target kingdom", "Target X", "Target Y", "Castle type", "State"].map(name => html.indexOf(`>${name}<`))
        expect(at.every(index => index > 0)).toBe(true)
        expect(at).toEqual([...at].sort((a, b) => a - b))
    })
})

describe("the rest of the plugin's options", () => {
    test("leave out what the card holds", () => {
        const html = section(undefined)
        expect(html).not.toContain("Add target")
        expect(html).not.toContain(bot.playerLogOnly)
        expect(html).toContain(bot.maxPerDay)
    })

    test("name the cards the plugin asks for, once each", () => {
        expect(cardsOf(entry)).toEqual(["targets"])
        expect(cardsOf({ key: "x", options: [{ type: "Number", key: "n", min: 0, max: 1 }] } as unknown as PluginCatalogEntry)).toEqual([])
    })
})
