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
const row = (markup: string, name: string) => markup.split("<article ").find(part => new RegExp(`^class="gge-auto-row"[^>]*aria-label="${name}"`).test(part))!.split("</article>")[0]!

describe("the module rows", () => {
    test("names each group with how many of its rows are on, need attention and are off", () => {
        const markup = html(["attackKhan"])
        expect(section(markup, "Offense")).toMatch(/1 on · 0 need attention · \d+ off/)
        expect(section(markup, "Shops")).toMatch(/0 on · 0 need attention · 1 off/)
    })

    test("opens a group with a row that is on and closes one with none, keeping both bodies in the page", () => {
        const markup = html(["attackKhan"])
        expect(section(markup, "Offense")).toMatch(/aria-expanded="true"/)
        expect(section(markup, "Shops")).toMatch(/aria-expanded="false"/)
        expect(section(markup, "Shops")).toMatch(/<ul id="[^"]+" class="gge-auto-rows" hidden="">/)
        expect(section(markup, "Shops")).toContain("Shops</h3>")
    })

    test("puts the modules still to come in a closed group of their own", () => {
        const markup = html([])
        expect(section(markup, "Coming soon")).toMatch(/aria-expanded="false"/)
        expect(section(markup, "Coming soon")).toContain("Castle manager")
    })

    test("gives a module with one plugin a switch named for the plugin, on when the plugin is", () => {
        const markup = row(html(["attackKhan"]), "Khan")
        expect(markup).toMatch(/role="switch"[^>]*aria-label="Enable [^"]+"[^>]*aria-checked="true"|aria-label="Enable [^"]+"[^>]*role="switch"[^>]*aria-checked="true"/)
        expect(row(html([]), "Khan")).toContain('aria-checked="false"')
    })

    test("gives a module with several plugins no switch of its own, says how many are on, and names each one that is", () => {
        const markup = row(html(["feast", "buyTools"]), "Shops")
        expect(markup).not.toContain('role="switch"')
        expect(markup).toContain("2 of 6 on")
        const chips = markup.split('class="gge-auto-chip-name">').slice(1).map(part => part.split("<")[0])
        expect(chips).toEqual(["Buy tools", "Feast"])
    })

    test("ends every row with a gear named for its module, and leaves the description for the panel", () => {
        for (const [on, name, id] of [[[], "Khan", "khan"], [["attackKhan"], "Khan", "khan"], [[], "Shops", "shops"]] as const) {
            const markup = row(html([...on]), name)
            expect(markup).toContain(`aria-label="Settings for ${name}"`)
            expect(markup.lastIndexOf("gge-auto-gear")).toBeGreaterThan(markup.lastIndexOf("gge-auto-row-name"))
            expect(markup).not.toContain(client[`modules.${id}.description` as keyof typeof client])
        }
        expect(row(html([]), "Castle manager")).toContain('aria-label="Settings for Castle manager"')
    })

    test("will not switch on another attack plugin once the account is at its limit, but still switches one off", () => {
        const markup = html(["attackKhan", "attackNomads"], { attackLimit: 2 })
        expect(row(markup, "Berimond")).toMatch(/ant-switch[^"]*"[^>]*disabled|disabled[^>]*ant-switch/)
        expect(row(markup, "Khan")).not.toMatch(/ant-switch-disabled/)
    })

    test("says a plugin that is on needs attention when the account's problems name it", () => {
        const markup = html(["attackKhan"], { problems: new Set(["attackKhan"]) })
        expect(row(markup, "Khan")).toContain("Needs attention")
        expect(section(markup, "Offense")).toMatch(/0 on · 1 need attention/)
    })

    test("leaves the Discord modules to their own page, so no row and no count holds them", () => {
        const markup = html(["incomingAttacks", "outgoingAttacks", "fortress", "aquaIsland", "aquaTower"])
        expect(markup).not.toContain("Discord")
        const groups = ["Offense", "Defense &amp; PvP", "Shops", "Production &amp; upkeep", "Account"]
        for (const name of groups) {
            const part = section(markup, name)
            const [on, attention, off] = part.match(/(\d+) on · (\d+) need attention · (\d+) off/)!.slice(1).map(Number)
            expect(on! + attention! + off!).toBe(part.split('<article class="gge-auto-row"').length - 1)
        }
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
