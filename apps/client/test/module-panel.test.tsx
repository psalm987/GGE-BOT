import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import { MODULES, type PluginCatalogEntry, type PluginOptionDef } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { PanelFooter, PanelHeader } from "../src/components/PanelChrome.tsx"
import { PluginSection } from "../src/components/PluginSection.tsx"
import { startModule } from "../src/module-values.ts"
import { footerState, type Invalid } from "../src/panel-model.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })

const def = (value: unknown) => value as PluginOptionDef
const fortress: PluginCatalogEntry = {
    key: "attackFortressesBurningSands", force: false, hidden: false, category: "attack",
    options: [
        def({ type: "CastlePicker", key: "sourceCastle", kingdom: 1, default: null }),
        def({ type: "Number", key: "searchRadius", min: 10, max: 1300, default: 1300 }),
        def({ type: "ArmyMode", key: "armyMode", default: "autofill", autofill: { sides: { left: true }, waves: "waves", tools: [], unitOrder: "unitOrder", supply: "supply" } }),
        def({ type: "Waves", key: "waves", army: "waves" }),
        def({ type: "Select", key: "unitOrder", selection: ["Castle", "Fastest"], default: 1, army: "autofill" }),
        def({ type: "Checkbox", key: "deleteReports", default: false }),
    ],
}
const towers: PluginCatalogEntry = {
    key: "attackBarronsGreatEmpire", force: false, hidden: false, category: "attack",
    options: [
        def({ type: "Label", key: "targetSettings" }),
        def({ type: "Number", key: "searchRadius", min: 10, max: 100, default: 50 }),
        def({ type: "Label", key: "limitSettings" }),
        def({ type: "Number", key: "maxPerDay", min: 0, max: 4500, default: 0 }),
        def({ type: "Number", key: "attacksPerHour", min: 0, max: 600, default: 0 }),
        def({ type: "Label", key: "armourySettings" }),
        def({ type: "Checkbox", key: "autoBuy", default: false }),
    ],
}

const section = (entry: PluginCatalogEntry, grouped: boolean) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <PluginSection entry={entry} state={startModule([entry], { [entry.key]: { enabled: true, options: { maxPerDay: 40 } } })} disabled={false} castles={[]} accountId="a1" grouped={grouped}
                register={() => {}} onOptions={() => {}} />
        </QueryClientProvider>
    </I18nextProvider>,
)
/** Whether a field's label is on screen: present, and not inside a column or card that is display:none or hidden. */
const seen = (markup: string, label: string) => {
    const at = markup.indexOf(`>${label}<`)
    if (at < 0) return false
    const before = markup.slice(0, at)
    const col = before.lastIndexOf('<div style="padding-inline:12px')
    const card = before.lastIndexOf("<section")
    return !markup.slice(col, markup.indexOf(">", col)).includes("display:none") && !(card >= 0 && /hidden=""/.test(markup.slice(card, markup.indexOf(">", card))))
}

describe("a plugin's settings", () => {
    test.each([["grouped into cards", true], ["in a plain list, as the account settings do", false]])("show every option at once %s", (_, grouped) => {
        const markup = section(fortress, grouped)
        for (const key of ["sourceCastle", "searchRadius", "unitOrder", "deleteReports"] as const) expect(seen(markup, bot[key])).toBe(true)
        expect(markup.includes("gge-collapse")).toBe(grouped)
    })

    test("sit under their Label as cards that all start open", () => {
        const cards = section(towers, true).split("<section").slice(1)
        expect(cards.map(card => /aria-expanded="(true|false)"/.exec(card)![1])).toEqual(["true", "true", "true"])
        for (const key of ["searchRadius", "attacksPerHour", "autoBuy"] as const) expect(seen(section(towers, true), bot[key])).toBe(true)
    })

    test("keep an option the army mode hides in the form, so its saved value is still there to save", () => {
        const markup = section({ ...fortress, options: fortress.options.map(d => d.key === "unitOrder" ? { ...d, army: "waves" } as PluginOptionDef : d) }, true)
        expect(seen(markup, bot.unitOrder)).toBe(false)
        expect(markup).toContain('id="attackFortressesBurningSands_options_unitOrder"')
    })
})

describe("the panel footer", () => {
    const rows = def({ type: "Rows", key: "profiles", columns: [], default: [] })
    const invalid: Invalid = { plugin: "attackCastleLords", key: "profiles", def: rows }
    const footer = (state: ReturnType<typeof footerState>) => renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><PanelFooter state={state} saving={false} onCancel={() => {}} onSave={() => {}} /></I18nextProvider>)
    const saveDisabled = (markup: string) => /<button[^>]*disabled=""[^>]*><span>Save changes/.test(markup)

    test("says No changes while nothing is edited, and Save changes waits", () => {
        const markup = footer(footerState(0, []))
        expect(markup).toContain(">No changes<")
        expect(saveDisabled(markup)).toBe(true)
        expect(markup).toContain("Cancel")
    })

    test("counts the unsaved changes and lets them be saved", () => {
        const markup = footer(footerState(3, []))
        expect(markup).toContain("Unsaved changes: 3")
        expect(saveDisabled(markup)).toBe(false)
    })

    test("names the first setting that can't be saved, and holds Save until it is fixed", () => {
        const markup = footer(footerState(3, [invalid]))
        expect(markup).toContain("Fix Attack profiles to save")
        expect(saveDisabled(markup)).toBe(true)
    })
})

describe("the panel header", () => {
    const module = MODULES.find(m => m.id === "fortress")!
    const header = (props: Partial<Parameters<typeof PanelHeader>[0]> = {}) => renderToStaticMarkup(
        <I18nextProvider i18n={i18n}><PanelHeader module={module} {...props} /></I18nextProvider>)

    test("names the module with its one-line description, and links its guide", () => {
        const markup = header()
        expect(markup).toContain(client["modules.fortress.name"])
        expect(markup).toContain(client["modules.fortress.description"])
        expect(markup).toMatch(/<a [^>]*href="[^"]*\/modules\/fortress\/"[^>]*>.*Guide/)
    })
})
