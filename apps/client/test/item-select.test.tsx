import { createElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Form, Select } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { I18nextProvider } from "react-i18next"
import { describe, expect, test, vi } from "vitest"
import type { GameItem, PluginCatalogEntry, PluginOptionDef, RowColumn, RowValue } from "@gge/contracts"
import bot from "../../../packages/bot-core/locales/en.json"
import client from "../../../packages/i18n/catalogs/en/client.json"
import common from "../../../packages/i18n/catalogs/en/common.json"
import { createServerI18n } from "../../../packages/i18n/src/server.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })
const { orpc } = await import("../src/api.ts")
const { PluginOptionField, itemSearch, itemSearchHandlers, renderItemOption, useGameItems } = await import("../src/components/PluginOptionField.tsx")
const i18n = createServerI18n({ en: { client, common, bot } })

const item = (id: number, name: string, blocked: GameItem["blocked"], supersededBy: number | null = null): GameItem =>
    ({ id, kind: "tool", nameKey: `${name}_name`, name, localName: name, level: null, fameBonus: null, blocked, image: null, variant: null, supersededBy, attackTargets: null })
const ironRam = item(641, "Iron ram", { make: "rubies", buy: "notSold" })
const batteringRam = item(611, "Battering ram", { make: null, buy: null })

function toolRows(rows: RowValue[]) {
    const columns: RowColumn[] = [{ key: "tool", type: "tool", source: "make" }, { key: "stock", type: "number", min: 0, max: 10_000 }]
    const def = { type: "Rows", key: "toolTargets", columns, default: [] } as PluginOptionDef
    const queries = new QueryClient()
    queries.setQueryData(orpc.catalog.gameItems.queryKey({ input: { kinds: ["tool", "banner", "supportTool"], locale: "en" } }), [batteringRam, ironRam])
    return renderToStaticMarkup(
        <I18nextProvider i18n={i18n}>
            <QueryClientProvider client={queries}>
                <Form initialValues={{ options: { toolTargets: rows } }}>
                    <PluginOptionField entry={{ key: "toolsmith", options: [def] } as unknown as PluginCatalogEntry} def={def} castles={[]} hidden={false} />
                </Form>
            </QueryClientProvider>
        </I18nextProvider>,
    )
}

describe("an item picker's search box", () => {
    const input = (active: string) => renderToStaticMarkup(createElement(itemSearch.components.input, { role: "combobox", "aria-activedescendant": active }))

    test("names no active option when antd has none to point at, as after a search that matches only greyed items", () => {
        expect(input("r_e__list_-1")).not.toContain("aria-activedescendant")
    })

    test("still names the option antd made active", () => {
        expect(input("r_e__list_0")).toContain('aria-activedescendant="r_e__list_0"')
    })
})

describe("an item picker's typed search", () => {
    const typed = (text: string) => {
        const search = { text }
        const handlers = itemSearchHandlers(next => { search.text = next })
        handlers.onSearch(text)
        return { search, handlers }
    }

    test("clears when the picker loses focus, so a search that matched nothing does not stay as if chosen", () => {
        const { search, handlers } = typed("zzqx")
        expect(search.text).toBe("zzqx")
        handlers.onBlur()
        expect(search.text).toBe("")
    })

    test("clears on Escape and on no other key", () => {
        const { search, handlers } = typed("zzqx")
        handlers.onKeyDown({ key: "Backspace" })
        expect(search.text).toBe("zzqx")
        handlers.onKeyDown({ key: "Escape" })
        expect(search.text).toBe("")
    })

    test("clears after an item is chosen", () => {
        const { search, handlers } = typed("batt")
        handlers.onSelect()
        expect(search.text).toBe("")
    })

    test("is controlled by the picker, which still opens no empty list", () => {
        expect(itemSearch.notFoundContent).toBeNull()
        const markup = renderToStaticMarkup(createElement(Select, { showSearch: true, notFoundContent: itemSearch.notFoundContent, ...itemSearchHandlers(() => {}), searchValue: "zzqx", open: false }))
        expect(markup).toContain('value="zzqx"')
    })
})

describe("a tool row whose saved item the plugin can no longer order", () => {
    test("still shows the item, with the reason it is greyed out, and marks the field", () => {
        const markup = toolRows([{ tool: 641, stock: 100 }])
        expect(markup).toContain("Iron ram #641")
        expect(markup).toContain("Costs rubies")
        expect(markup).toContain("ant-select-status-warning")
    })

    test("shows an item it can order without a reason or a mark", () => {
        const markup = toolRows([{ tool: 611, stock: 100 }])
        expect(markup).toContain("Battering ram #611")
        expect(markup).not.toContain("Costs rubies")
        expect(markup).not.toContain("ant-select-status-warning")
    })
})

describe("an item picker's list", () => {
    // rc-select draws every option, hundreds of troops, in one scrolling box when popupMatchSelectWidth is false
    // (@rc-component/select Select.js: realVirtual = virtual !== false && popupMatchSelectWidth !== false).
    test("draws only the rows in view, however many troops it holds", () => {
        expect(itemSearch).not.toHaveProperty("virtual", false)
        expect(itemSearch.popupMatchSelectWidth).not.toBe(false)
    })

    test("may grow wider than its narrow select, up to 28rem and never past the screen less its margins", () => {
        expect(itemSearch.popupMatchSelectWidth).toBe(448)
        expect(itemSearch.styles.popup.root.maxWidth).toBe("calc(100vw - 32px)")
    })

    test("slides sideways to stay on the screen, opening from either edge of its select, left to right or right to left", () => {
        for (const placement of ["bottomLeft", "bottomRight", "topLeft", "topRight"] as const)
            expect(itemSearch.builtinPlacements[placement].overflow, placement).toMatchObject({ adjustY: true, shiftX: true })
    })

    test("opens no empty list for a search that matches nothing", () => {
        expect(itemSearch.notFoundContent).toBeNull()
    })

    test("wraps an item's name, reason and code onto more lines instead of cutting them off", () => {
        const markup = renderToStaticMarkup(renderItemOption({ data: { value: 641, label: "", text: "Iron ram", code: 641, reason: "Costs rubies" } }))
        expect(markup).toMatch(/^<span style="[^"]*flex-wrap:wrap[^"]*white-space:normal/)
    })

    test("says why an item is greyed in the secondary text colour, which stays readable where antd greys the rest", () => {
        const markup = renderToStaticMarkup(renderItemOption({ data: { value: 641, label: "", text: "Iron ram", code: 641, reason: "Costs rubies" } }))
        expect(markup).toMatch(/<span style="[^"]*color:var\(--gge-muted\)[^"]*">Costs rubies<\/span>/)
    })
})

describe("an item a later version replaces", () => {
    function Catalog({ source }: { source?: "make" }) {
        const { offered, byId, nameOf } = useGameItems(["tool"], source)
        return <output>{JSON.stringify({ offered: offered.map(i => i.id), named: [...byId.values()].map(nameOf) })}</output>
    }
    const render = (source?: "make") => {
        const queries = new QueryClient()
        const earlier = { ...item(610, "Battering ram", { make: null, buy: null }, 611), level: 2 }
        queries.setQueryData(orpc.catalog.gameItems.queryKey({ input: { kinds: ["tool"], locale: "en" } }), [earlier, { ...batteringRam, level: 2 }])
        const markup = renderToStaticMarkup(<I18nextProvider i18n={i18n}><QueryClientProvider client={queries}><Catalog source={source} /></QueryClientProvider></I18nextProvider>)
        return JSON.parse(markup.replace(/^<output>|<\/output>$/g, "").replaceAll("&quot;", '"')) as { offered: number[]; named: string[] }
    }

    test("is offered by no picker that orders, yet keeps its name for what still names it", () => {
        expect(render("make")).toEqual({ offered: [611], named: ["Battering ram Level 2", "Battering ram Level 2"] })
    })

    test("is still offered by a picker that picks from what a castle holds", () => {
        expect(render().offered).toEqual([610, 611])
    })
})
