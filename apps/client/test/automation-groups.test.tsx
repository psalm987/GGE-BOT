import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { MemoryRouter } from "react-router"
import { describe, expect, test, vi } from "vitest"
import { MODULES, type PluginCatalogEntry, type PublicAccount } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { AttackCount, AutomationGroups } from "../src/components/AutomationGroups.tsx"
import type { PluginFormValues } from "../src/plugin-values.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, bot } })

const ATTACK = new Set(["attackKhan", "attackNomads", "berimondKingdom"])
const catalog: PluginCatalogEntry[] = [...new Set(MODULES.flatMap(module => module.plugins))].map(key => ({
    key, force: false, hidden: false, options: [{ type: "Checkbox", key: "log", default: false }] as PluginCatalogEntry["options"], ...ATTACK.has(key) && { category: "attack" as const },
}))
const values = (...keys: string[]): PluginFormValues => Object.fromEntries(catalog.map(e => [e.key, { enabled: keys.includes(e.key), options: {} }]))
const account = (over: Record<string, unknown> = {}) => ({ id: "a1", name: "Ash", status: { actualState: "stopped" }, ...over }) as unknown as PublicAccount

const html = (on: string[], props: Partial<Parameters<typeof AutomationGroups>[0]> = {}) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <MemoryRouter>
            <AutomationGroups catalog={catalog} values={values(...on)} account={account()} problems={new Set()} attackLimit={null} onToggle={() => {}} onOpenModule={() => {}} {...props} />
        </MemoryRouter>
    </I18nextProvider>,
)
const section = (markup: string, name: string) => markup.split("<section ").find(part => new RegExp(`^class="gge-auto-group"[^>]*aria-label="${name}"`).test(part))!
const card = (markup: string, name: string) => markup.split("<article ").find(part => new RegExp(`^class="gge-auto-card"[^>]*aria-label="${name}"`).test(part))!.split("</article>")[0]!

describe("the grouped module cards", () => {
    test("names each group with how many of its cards are on, need attention and are off", () => {
        const markup = html(["attackKhan"])
        expect(section(markup, "Offense")).toMatch(/1 on · 0 need attention · \d+ off/)
        expect(section(markup, "Shops")).toMatch(/0 on · 0 need attention · 1 off/)
    })

    test("opens a group with a card that is on and closes one with none, keeping both bodies in the page", () => {
        const markup = html(["attackKhan"])
        expect(section(markup, "Offense")).toMatch(/aria-expanded="true"/)
        expect(section(markup, "Shops")).toMatch(/aria-expanded="false"/)
        expect(section(markup, "Shops")).toMatch(/<ul id="[^"]+" class="gge-auto-cards" hidden="">/)
        expect(section(markup, "Shops")).toContain("Shops</h3>")
    })

    test("puts the modules still to come in a closed group of their own", () => {
        const markup = html([])
        expect(section(markup, "Coming soon")).toMatch(/aria-expanded="false"/)
        expect(section(markup, "Coming soon")).toContain("Coin farmer")
    })

    test("gives a module with one plugin a switch named for the plugin, on when the plugin is", () => {
        const markup = card(html(["attackKhan"]), "Khan")
        expect(markup).toMatch(/role="switch"[^>]*aria-label="Enable [^"]+"[^>]*aria-checked="true"|aria-label="Enable [^"]+"[^>]*role="switch"[^>]*aria-checked="true"/)
        expect(card(html([]), "Khan")).toContain('aria-checked="false"')
    })

    test("gives a module with several plugins a switch for each, named for the plugin, and says how many are on", () => {
        const markup = card(html(["feast", "buyTools"]), "Shops")
        expect(markup.split('role="switch"').length - 1).toBe(6)
        expect(markup.split("<button ").find(part => part.includes('aria-label="Enable Feast"'))).toContain('aria-checked="true"')
        expect(markup.split("<button ").find(part => part.includes('aria-label="Enable Sell stored equipment"'))).toContain('aria-checked="false"')
        expect(markup).toContain("2 of 6 on")
    })

    test("offers Set up on a module that is off and Edit on one that is on, each named for its module", () => {
        expect(card(html([]), "Khan")).toContain('aria-label="Set up Khan"')
        expect(card(html(["attackKhan"]), "Khan")).toContain('aria-label="Edit Khan"')
    })

    test("offers no button where there is no page to open, as when an account is being created", () => {
        const markup = card(html(["attackKhan"], { onOpenModule: undefined }), "Khan")
        expect(markup).not.toContain("Edit Khan")
        expect(markup).not.toContain("Set up Khan")
    })

    test("will not switch on another attack plugin once the account is at its limit, but still switches one off", () => {
        const markup = html(["attackKhan", "attackNomads"], { attackLimit: 2 })
        expect(card(markup, "Berimond")).toMatch(/ant-switch[^"]*"[^>]*disabled|disabled[^>]*ant-switch/)
        expect(card(markup, "Khan")).not.toMatch(/ant-switch-disabled/)
    })

    test("says a plugin that is on needs attention when the account's problems name it", () => {
        const markup = html(["attackKhan"], { problems: new Set(["attackKhan"]) })
        expect(card(markup, "Khan")).toContain("Needs attention")
        expect(section(markup, "Offense")).toMatch(/0 on · 1 need attention/)
    })
})

describe("the attack count line", () => {
    const line = (on: string[], limit: number | null) => renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><AttackCount catalog={catalog} values={values(...on)} limit={limit} /></I18nextProvider>)

    test("says how many attack plugins are on against the limit", () => {
        expect(line(["attackKhan", "attackNomads"], 4)).toContain("Attack plugins on: 2 / 4")
    })

    test("says only the count when the account has no limit", () => {
        expect(line(["attackKhan"], null)).toContain("Attack plugins on: 1<")
    })
})
