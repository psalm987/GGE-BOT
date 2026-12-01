import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Form } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import type { PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { PluginOptionField } from "../src/components/PluginOptionField.tsx"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })

const html = (def: PluginOptionDef) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <Form>
                <PluginOptionField entry={{ key: "eventShopSamurai", options: [def] } as unknown as PluginCatalogEntry} def={def} castles={[]} hidden={false} />
            </Form>
        </QueryClientProvider>
    </I18nextProvider>,
)

describe("the range line under a number field", () => {
    test("writes a big limit with thousands separators", () => {
        const text = html({ type: "Number", key: "shopCap", min: 0, max: 2_000_000_000, step: 1000, default: 0 })
        expect(text).toContain("Between 0 and 2,000,000,000")
    })

    test("leaves a small limit as it is", () => {
        expect(html({ type: "Number", key: "shopHour", min: 0, max: 23, default: 10 })).toContain("Between 0 and 23")
    })
})
