import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import { MODULES } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { ComingSoon } from "../src/pages/ComingSoon.tsx"
import { PREVIEWS } from "../src/previews/index.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })

const i18n = createServerI18n({ en: { client, common, bot } })

const page = (id: string) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <ComingSoon module={MODULES.find(m => m.id === id)!} />
        </QueryClientProvider>
    </I18nextProvider>,
)
const controls = (html: string) => html.match(/<(?:input|button|select|textarea)\b[^>]*>/g) ?? []

describe("a coming-soon module with a preview", () => {
    test("says it is coming soon before it shows the form", () => {
        const html = page("asset-monitor")
        expect(html).toContain(client["module.soon.tag"])
        expect(html).toContain(client["module.soon.preview"])
        expect(html.indexOf(client["module.soon.preview"])).toBeLessThan(html.indexOf("<form"))
    })

    test("renders every control disabled, with no save bar", () => {
        const html = page("asset-monitor")
        const all = controls(html)
        expect(all.length).toBeGreaterThan(4)
        expect(all.filter(tag => !/\sdisabled(?=[\s=>])/.test(tag))).toEqual([])
        expect(html).not.toContain("gge-savebar")
    })

    test("labels its options in words, never as a raw key", () => {
        const html = page("asset-monitor")
        for (const key of ["previews.assetMonitor.checkInterval", "previews.assetMonitor.protect"])
            expect(html).toContain(client[key as keyof typeof client])
        expect(html).not.toMatch(/previews\.assetMonitor|>dryRun<|>sourceCastle</)
    })

    test("does not ask for a bot start to list castles, as there is no account", () => {
        expect(page("asset-monitor")).not.toContain(client["plugins.castle.none"])
    })

    test("stays a module with no plugins, so the runner has nothing to run", () => {
        for (const id of Object.keys(PREVIEWS)) {
            const module = MODULES.find(m => m.id === id)
            expect(module?.status, id).toBe("soon")
            expect(module?.plugins, id).toEqual([])
        }
    })
})

describe("a coming-soon module without a preview", () => {
    test("keeps the plain card: the promise and where to ask, no form", () => {
        const html = page("rift-raid")
        expect(html).toContain(client["module.soon.tag"])
        expect(html).toContain(client["modules.rift-raid.description"])
        expect(html).toContain(client["module.soon.contact"])
        expect(html).not.toContain("<form")
        expect(controls(html)).toEqual([])
    })
})
