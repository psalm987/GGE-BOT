import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { readFileSync, readdirSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import { MODULES } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { ComingSoon } from "../src/pages/ComingSoon.tsx"
import { LiveViewSoon } from "../src/pages/LiveViewSoon.tsx"
import { PREVIEWS } from "../src/previews/index.ts"
import { previewKey } from "../src/previews/keys.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })

const pageOf = (module: (typeof MODULES)[number]) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <ComingSoon module={module} />
        </QueryClientProvider>
    </I18nextProvider>,
)
const page = (id: string) => pageOf(MODULES.find(m => m.id === id)!)
const controls = (html: string) => html.match(/<(?:input|button|select|textarea)\b[^>]*>/g) ?? []
const fields = (html: string) => html.match(/class="ant-form-item[ "]/g)?.length ?? 0
const settings = (options: { type: string }[]) => options.filter(def => def.type !== "Label" && def.type !== "").length

describe("a coming-soon module with a preview", () => {
    test("says it is coming soon before it shows the form", () => {
        const html = page("leveller")
        expect(html).toContain(client["module.soon.tag"])
        expect(html).toContain(client["module.soon.preview"])
        expect(html.indexOf(client["module.soon.preview"])).toBeLessThan(html.indexOf("<form"))
    })

    test("renders every control disabled, with no save bar", () => {
        const html = page("leveller")
        const all = controls(html)
        expect(all.length).toBeGreaterThan(4)
        expect(all.filter(tag => !/\sdisabled(?=[\s=>])/.test(tag))).toEqual([])
        expect(html).not.toContain("gge-savebar")
    })

    test("labels its options in words, never as a raw key", () => {
        const html = page("leveller")
        for (const key of ["previews.leveller.targetLevel", "previews.leveller.stopOnRefusals"])
            expect(html).toContain(client[key as keyof typeof client])
        expect(html).not.toMatch(/previews\.leveller|>dryRun<|>sourceCastle</)
    })

    test("does not ask for a bot start to list castles, as there is no account", () => {
        expect(page("leveller")).not.toContain(client["plugins.castle.none"])
    })

    test("stays a module with no plugins, so the runner has nothing to run", () => {
        for (const id of Object.keys(PREVIEWS)) {
            const module = MODULES.find(m => m.id === id)
            expect(module?.status, id).toBe("soon")
            expect(module?.plugins, id).toEqual([])
        }
    })
})

const CATALOGS = "../../../packages/i18n/catalogs"
const read = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")) as Record<string, string>
const LOCALES = readdirSync(new URL(CATALOGS, import.meta.url)).map(locale => ({
    locale, client: read(`${CATALOGS}/${locale}/client.json`), bot: read(`../../../packages/bot-core/locales/${locale}.json`),
}))

describe.each(Object.keys(PREVIEWS))("the preview of %s", id => {
    const module = MODULES.find(m => m.id === id)!
    const entry = PREVIEWS[id]!

    test("renders every setting disabled, with no save bar and no raw key", () => {
        const html = page(id)
        expect(html).toContain(client["module.soon.preview"])
        expect(fields(html)).toBe(settings(entry.options))
        expect(controls(html).filter(tag => !/\sdisabled(?=[\s=>])/.test(tag))).toEqual([])
        expect(html).not.toContain("gge-savebar")
        expect(html).not.toMatch(/previews\.|breaksPeace|plugins\.castle\.none/)
        expect(html).not.toContain(client["plugins.breaksPeace"])
    })

    test.each(LOCALES)("names every option in $locale", ({ locale, client, bot }) => {
        const unnamed = entry.options.flatMap(def => {
            if (def.type === "" || def.key === undefined) return []
            const base = previewKey(entry.key, def)
            const label = bot[def.key] ?? client[base]
            const choices = def.type === "Select" ? def.selection.filter(choice => !(bot[choice] ?? client[`${base}.${choice}`])) : []
            return [...(label ? [] : [def.key]), ...choices.map(choice => `${def.key}.${choice}`)]
        })
        expect(unnamed, `${id} in ${locale}`).toEqual([])
        expect(client[`modules.${module.id}.description`], `${id} description in ${locale}`).toBeTruthy()
    })
})

describe("the live view's coming-soon panels", () => {
    const html = renderToStaticMarkup(<I18nextProvider i18n={i18n}><LiveViewSoon /></I18nextProvider>)

    test("are switched off", () => {
        expect(html).toContain("<fieldset disabled")
        expect(controls(html).filter(tag => !/\sdisabled(?=[\s=>])/.test(tag))).toEqual([])
    })

    test("show no figure that could pass for real data", () => {
        expect(html.replace(/<[^>]*>/g, " ")).not.toMatch(/\d/)
        for (const panel of ["inCastle", "travelling", "wounded"])
            expect(html).toContain(client[`liveView.soon.${panel}` as keyof typeof client])
    })
})

describe("a coming-soon module without a preview", () => {
    test("keeps the plain card: the promise and where to ask, no form", () => {
        // Every module still to come has a preview now, so the Rift raid page stands in as one with none.
        const html = pageOf({ ...MODULES.find(m => m.id === "rift-raid")!, status: "soon", plugins: [] })
        expect(html).toContain(client["module.soon.tag"])
        expect(html).toContain(client["modules.rift-raid.description"])
        expect(html).toContain(client["module.soon.contact"])
        expect(html).not.toContain("<form")
        expect(controls(html)).toEqual([])
    })
})
