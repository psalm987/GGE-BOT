import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Form } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import { OVERSEER_SERVICES, type PluginCatalogEntry, type PluginOptionDef } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { PluginOptionField } from "../src/components/PluginOptionField.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })

const html = (plugin: string, def: PluginOptionDef) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <Form>
                <PluginOptionField entry={{ key: plugin, options: [def] } as unknown as PluginCatalogEntry} def={def} castles={[]} hidden={false} />
            </Form>
        </QueryClientProvider>
    </I18nextProvider>,
)

const names = (text: string) => [...text.matchAll(/aria-label="([^"]*)"/g)].map(match => match[1])

describe("the Overseers service switches", () => {
    test("each one is named by its service, so a screen reader can tell the nine apart", () => {
        const accessible = OVERSEER_SERVICES.map(({ id }) => names(html("overseers", { type: "Checkbox", key: `${id}Auto`, default: false }))[0])
        expect(accessible[0]).toBe("Buy and renew automatically: Marauder (more glory and loot)")
        expect(accessible[7]).toBe("Buy and renew automatically: Tax collector")
        expect(new Set(accessible).size).toBe(OVERSEER_SERVICES.length)
    })

    test("a checkbox that is not a service switch keeps its label as its only name", () => {
        expect(names(html("overseers", { type: "Checkbox", key: "master", default: false }))).toEqual([])
        expect(names(html("other", { type: "Checkbox", key: "marauderAuto", default: false }))).toEqual([])
    })

    test("the master switch says it is a second switch apart from the module's own", () => {
        expect(bot.master).toMatch(/^Master switch/)
        expect(bot["overseers.master.help"]).toContain("apart from the Overseers switch in the Status card")
    })
})
