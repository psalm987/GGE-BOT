import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { MemoryRouter } from "react-router"
import { describe, expect, test, vi } from "vitest"
import { MODULES, type PluginCatalogEntry, type PluginOptionDef } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"
import { PanelFooter, PanelHeader } from "../src/components/PanelChrome.tsx"
import { PluginSection } from "../src/components/PluginSection.tsx"
import { startModule } from "../src/module-values.ts"
import { footerState, type Invalid, type PanelMode } from "../src/panel-model.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const i18n = createServerI18n({ en: { client, common, bot } })

const def = (value: unknown) => value as PluginOptionDef
const fortress: PluginCatalogEntry = {
    key: "attackFortressesBurningSands", force: false, hidden: false, category: "attack",
    options: [
        def({ type: "CastlePicker", key: "sourceCastle", kingdom: 1, default: null }),
        def({ type: "Number", key: "searchRadius", min: 10, max: 1300, default: 1300, advanced: true }),
        def({ type: "ArmyMode", key: "armyMode", default: "autofill", autofill: { sides: { left: true }, waves: "waves", tools: [], unitOrder: "unitOrder", supply: "supply" } }),
        def({ type: "Waves", key: "waves", army: "waves" }),
        def({ type: "Select", key: "unitOrder", selection: ["Castle", "Fastest"], default: 1, army: "autofill", advanced: true }),
        def({ type: "Checkbox", key: "deleteReports", default: false, advanced: true }),
    ],
}
const towers: PluginCatalogEntry = {
    key: "attackBarronsGreatEmpire", force: false, hidden: false, category: "attack",
    options: [
        def({ type: "Label", key: "targetSettings" }),
        def({ type: "Number", key: "searchRadius", min: 10, max: 100, default: 50 }),
        def({ type: "Label", key: "limitSettings" }),
        def({ type: "Number", key: "maxPerDay", min: 0, max: 4500, default: 0 }),
        def({ type: "Number", key: "attacksPerHour", min: 0, max: 600, default: 0, advanced: true }),
        def({ type: "Label", key: "armourySettings" }),
        def({ type: "Checkbox", key: "autoBuy", default: false, advanced: true }),
    ],
}

const section = (entry: PluginCatalogEntry, mode: PanelMode | undefined) => renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
            <PluginSection entry={entry} state={startModule([entry], { [entry.key]: { enabled: true, options: { maxPerDay: 40 } } })} disabled={false} castles={[]} accountId="a1" mode={mode}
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

describe("a plugin's settings in Simple and in Advanced", () => {
    test("Simple leaves the advanced options out of sight and Advanced shows them", () => {
        const simple = section(fortress, "simple"), advanced = section(fortress, "advanced")
        expect(seen(simple, bot.sourceCastle)).toBe(true)
        expect(seen(simple, bot.searchRadius)).toBe(false)
        expect(seen(simple, bot.unitOrder)).toBe(false)
        expect(seen(simple, bot.deleteReports)).toBe(false)
        for (const key of ["sourceCastle", "searchRadius", "unitOrder", "deleteReports"] as const) expect(seen(advanced, bot[key])).toBe(true)
    })

    test("with no mode it shows every option in a plain list, as the account settings do", () => {
        const plain = section(fortress, undefined)
        expect(plain).not.toContain("gge-collapse")
        for (const key of ["sourceCastle", "searchRadius", "unitOrder", "deleteReports"] as const) expect(seen(plain, bot[key])).toBe(true)
    })

    test("groups the options under their Label as cards that open and close, the first open and the rest closed with a summary of their values", () => {
        const markup = section(towers, "simple")
        const cards = markup.split("<section").slice(1)
        expect(cards.map(card => /aria-expanded="(true|false)"/.exec(card)![1])).toEqual(["true", "false", "false"])
        expect(cards[1]).toContain(`${bot.maxPerDay}: 40`)
        expect(cards[1]).toContain('class="gge-collapse-summary"')
        expect(cards[0]).not.toContain('class="gge-collapse-summary"')
    })

    test("takes a Label group away in Simple when all its options are advanced, and brings it back in Advanced", () => {
        expect(seen(section(towers, "simple"), bot.autoBuy)).toBe(false)
        expect(section(towers, "simple").match(/<section hidden=""/g)).toHaveLength(1)
        expect(section(towers, "advanced")).not.toMatch(/<section hidden=""/)
        expect(seen(section(towers, "advanced"), bot.autoBuy)).toBe(true)
    })

    test("keeps a hidden option in its form, so its saved value is still there to save", () => {
        const markup = section(fortress, "simple")
        expect(markup).toContain('id="attackFortressesBurningSands_options_searchRadius"')
        expect(markup).toContain('id="attackFortressesBurningSands_options_deleteReports"')
    })
})

describe("the panel footer", () => {
    const rows = def({ type: "Rows", key: "profiles", columns: [], default: [] })
    const invalid: Invalid = { plugin: "attackCastleLords", key: "profiles", def: rows, advanced: false }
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

    test("offers Simple and Advanced only when the module has advanced options", () => {
        expect(header()).not.toContain("Advanced")
        const markup = header({ mode: "advanced", onMode: () => {} })
        expect(markup).toContain(">Simple<")
        expect(markup).toContain(">Advanced<")
        expect(markup).toMatch(/ant-segmented-item-selected[^>]*>(?:(?!<\/label>).)*Advanced/s)
    })

    test("has a close button only where the panel can close", () => {
        expect(header()).not.toContain('aria-label="Close"')
        expect(header({ onClose: () => {} })).toContain('aria-label="Close"')
    })
})
