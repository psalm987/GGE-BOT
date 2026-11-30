import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Form } from "antd"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, test, vi } from "vitest"
import type { PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"

vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { exists: () => false } }),
}))
vi.stubGlobal("window", { location: { origin: "http://localhost" } })
vi.stubGlobal("document", { documentElement: { lang: "en", dataset: {} }, querySelector: () => null })
const { PluginOptionField } = await import("../src/components/PluginOptionField.tsx")
const { CommanderTiles } = await import("../src/components/CommanderTiles.tsx")

const entry = { key: "commander", options: [] } as unknown as PluginCatalogEntry
const def = { type: "CommanderMap", key: "commanderMap", buckets: [] } as unknown as PluginOptionDef

const renderMap = (disabled: boolean) => renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
        <Form disabled={disabled}>
            <PluginOptionField entry={entry} def={def} castles={[]} hidden={false} />
        </Form>
    </QueryClientProvider>)

const tileButtons = (html: string) => [...html.matchAll(/<button[^>]*class="gge-commander-tile[^>]*>/g)].map(m => m[0])

test("the map's tiles take no clicks while its form is disabled", () => {
    const tiles = tileButtons(renderMap(true))
    expect(tiles).toHaveLength(50)
    expect(tiles.every(tile => tile.includes("disabled"))).toBe(true)
})

test("the map's tiles take clicks while its form is enabled", () => {
    expect(tileButtons(renderMap(false)).some(tile => tile.includes("disabled"))).toBe(false)
})

test("the map shows the picker's Select all and Clear buttons", () => {
    const html = renderMap(false)
    expect(html).toContain("plugins.commanderPicker.all")
    expect(html).toContain("plugins.commanderPicker.clear")
})

test("the shared tiles disable every tile with the disabled flag and leave the extra slot to its caller", () => {
    const html = renderToStaticMarkup(
        <CommanderTiles groupLabel="g" commanders={null} disabled onPick={() => {}} status={null}
            tiles={[1, 2, 3].map(position => ({ position, label: `c${position}`, pressed: false, beyond: false }))}
            extra={<button className="gge-commander-tile" data-extra>vip</button>} />)
    const tiles = tileButtons(html)
    expect(tiles.filter(tile => !tile.includes("data-extra")).every(tile => tile.includes("disabled"))).toBe(true)
    expect(tiles.find(tile => tile.includes("data-extra"))).not.toContain("disabled")
})
