import { expect, test } from "vitest"
import type { PluginCatalogEntry, PluginSettings } from "@gge/contracts"
import { runningPlugins, withTurnedOff } from "../src/running-plugins.ts"

const entry = (key: string, extra: Partial<PluginCatalogEntry> = {}) => ({ key, force: false, hidden: false, options: [], ...extra }) as PluginCatalogEntry
const on = (options = {}) => ({ enabled: true, options })

test("lists the plugins that are on, in the sidebar's order, without those that always run or are hidden", () => {
    const catalog = [entry("recruitTools"), entry("attackSamurai"), entry("feast"), entry("skips", { force: true }), entry("stock", { hidden: true })]
    const saved: PluginSettings = { recruitTools: on(), attackSamurai: on(), feast: { enabled: false, options: {} }, skips: on(), stock: on() }
    expect(runningPlugins(catalog, saved).map(({ entry, module }) => [entry.key, module.group])).toEqual([["attackSamurai", "attacks"], ["recruitTools", "utility"]])
})

test("a plugin with nothing saved isn't running", () => {
    expect(runningPlugins([entry("attackSamurai")], {})).toEqual([])
})

test("turning plugins off keeps their options and every other plugin as saved", () => {
    const saved: PluginSettings = { recruitTools: on({ coinFloor: 5 }), attackSamurai: on(), feast: { enabled: false, options: { a: 1 } } }
    expect(withTurnedOff(saved, new Set(["recruitTools"]))).toEqual({ ...saved, recruitTools: { enabled: false, options: { coinFloor: 5 } } })
    expect(saved.recruitTools!.enabled).toBe(true)
})
