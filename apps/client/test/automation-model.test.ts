import { describe, expect, test } from "vitest"
import { MODULES, type PluginCatalogEntry, type PluginStates } from "@gge/contracts"
import { automationGroups, AUTOMATION_GROUPS, type AutomationInput } from "../src/automation-model.ts"

const entry = (key: string, over: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry => ({ key, force: false, hidden: false, options: [], ...over })
const everyPlugin = [...new Set(MODULES.flatMap(module => module.plugins))]
const catalog = everyPlugin.map(key => entry(key))
const on = (...keys: string[]) => Object.fromEntries(keys.map(key => [key, { enabled: true, options: {} }]))
const input = (over: Partial<AutomationInput> = {}): AutomationInput => ({ catalog, values: {}, states: undefined, botRunning: false, problems: new Set(), ...over })
const group = (id: string, over?: Partial<AutomationInput>) => automationGroups(input(over)).find(g => g.id === id)!
const card = (id: string, over?: Partial<AutomationInput>) => automationGroups(input(over)).flatMap(g => g.cards).find(c => c.module.id === id)!
const report = (state: "running" | "waiting" | "stopped" | "error"): PluginStates[string] => ({ state, reasonKey: null, params: {} })

describe("the Automation page's groups", () => {
    test("lists the live groups in page order, and the modules still to come last in one closed group", () => {
        const groups = automationGroups(input())
        expect(groups.map(g => g.id)).toEqual([...AUTOMATION_GROUPS, "soon"])
        expect(groups.at(-1)).toMatchObject({ id: "soon", startsOpen: false })
        const soon = MODULES.filter(m => m.status === "soon").map(m => m.id)
        expect(groups.at(-1)!.cards.map(c => c.module.id)).toEqual(soon)
        expect(soon).toContain("coin-farmer")
        expect(groups.slice(0, -1).flatMap(g => g.cards).some(c => c.module.status === "soon")).toBe(false)
    })

    test("gives the pages that are their own screens and the development module no card", () => {
        const ids = automationGroups(input({ catalog: catalog.filter(e => e.key !== "devSettingsPreview") })).flatMap(g => g.cards.map(c => c.module.id))
        for (const id of ["live-view", "live-map", "virtual-presets", "dev-preview"]) expect(ids).not.toContain(id)
    })

    test("leaves out a module whose plugins the catalog hides, and a group left with no card", () => {
        const hidden = catalog.map(e => ["attackKhan", "attackBerimondInvasion"].includes(e.key) ? { ...e, hidden: true } : e)
        expect(card("khan", { catalog: hidden })).toBeUndefined()
        const noDiscord = catalog.filter(e => !["incomingAttacks", "outgoingAttacks", "fortress", "aquaIsland", "aquaTower"].includes(e.key))
        expect(automationGroups(input({ catalog: noDiscord })).map(g => g.id)).not.toContain("discord")
    })

    test("puts the shops in one module in a group of their own", () => {
        expect(group("shops").cards.map(c => c.module.id)).toEqual(["shops"])
        expect(card("shops").plugins.map(p => p.key)).toEqual(["eventShopBlacksmith", "eventShopNomadKhan", "eventShopSamurai", "buyTools", "feast", "sellStoredEquipment"])
    })
})

describe("what a group counts", () => {
    test("counts its cards that are on, that need attention and that are off, which add up to its cards", () => {
        const shops = group("attacks", { values: on("berimondKingdom", "attackKhan", "attackNomads"), botRunning: true, states: { attackKhan: report("error"), berimondKingdom: report("running") } })
        expect(shops).toMatchObject({ on: 2, attention: 1, off: shops.cards.length - 3 })
        expect(shops.on + shops.attention + shops.off).toBe(shops.cards.length)
    })

    test("starts open when one of its cards is on, and closed when none is", () => {
        expect(group("attacks").startsOpen).toBe(false)
        expect(group("attacks", { values: on("attackKhan") }).startsOpen).toBe(true)
    })

    test("counts a plugin the account's problems name as needing attention even when it reports running", () => {
        const g = group("attacks", { values: on("attackKhan"), botRunning: true, states: { attackKhan: report("running") }, problems: new Set(["attackKhan"]) })
        expect(g).toMatchObject({ on: 0, attention: 1 })
    })

    test("ignores the problems of a plugin that is off", () => {
        expect(group("attacks", { problems: new Set(["attackKhan"]) })).toMatchObject({ on: 0, attention: 0 })
    })
})

describe("a module's card", () => {
    test("is off when no plugin is on, and counts the plugins that are on", () => {
        expect(card("shops")).toMatchObject({ on: 0, state: "off" })
        expect(card("shops", { values: on("feast", "buyTools") })).toMatchObject({ on: 2 })
    })

    test("shows the most urgent state of the plugins that are on", () => {
        const values = on("feast", "buyTools", "sellStoredEquipment")
        const states = { feast: report("running"), buyTools: report("waiting"), sellStoredEquipment: report("stopped") }
        expect(card("shops", { values, botRunning: true, states }).state).toBe("waiting")
        expect(card("shops", { values, botRunning: true, states: { ...states, buyTools: report("error") } }).state).toBe("error")
        expect(card("shops", { values: on("feast"), botRunning: true, states: { feast: report("running"), buyTools: report("error") } }).state).toBe("running")
    })

    test("says the bot is stopped for a plugin that is on while the bot is not running", () => {
        expect(card("khan", { values: on("attackKhan") })).toMatchObject({ on: 1, state: "botStopped" })
    })

    test("is quiet while a plugin that is on in a running bot has said nothing yet", () => {
        expect(card("khan", { values: on("attackKhan"), botRunning: true })).toMatchObject({ on: 1, state: "quiet" })
    })

    test("counts a plugin that is always on as on", () => {
        const forced = catalog.map(e => e.key === "chat" ? { ...e, force: true } : e)
        expect(card("messages", { catalog: forced })).toMatchObject({ on: 1 })
    })

    test("is configurable when a plugin has options to edit", () => {
        const withOption = catalog.map(e => e.key === "attackKhan" ? { ...e, options: [{ type: "Checkbox", key: "x", default: false }] as PluginCatalogEntry["options"] } : e)
        expect(card("khan", { catalog: withOption }).configurable).toBe(true)
        expect(card("khan").configurable).toBe(false)
    })
})
