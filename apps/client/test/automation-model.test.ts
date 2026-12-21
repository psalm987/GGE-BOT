import { describe, expect, test } from "vitest"
import { MODULES, type PluginCatalogEntry, type PluginStates } from "@gge/contracts"
import { cardOf, dotOf, type ModuleCardInput } from "../src/automation-model.ts"

const entry = (key: string, over: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry => ({ key, force: false, hidden: false, options: [], ...over })
const everyPlugin = [...new Set(MODULES.flatMap(module => module.plugins))]
const catalog = everyPlugin.map(key => entry(key))
const on = (...keys: string[]) => Object.fromEntries(keys.map(key => [key, { enabled: true, options: {} }]))
const input = (over: Partial<ModuleCardInput> = {}): ModuleCardInput => ({ catalog, values: {}, states: undefined, botRunning: false, problems: new Set(), ...over })
const card = (id: string, over?: Partial<ModuleCardInput>) => cardOf(MODULES.find(module => module.id === id)!, input(over))!
const report = (state: "running" | "waiting" | "stopped" | "error"): PluginStates[string] => ({ state, reasonKey: null, params: {} })

describe("a module's card", () => {
    test("is left out when the catalog hides every plugin of the module, and for a module with no plugin", () => {
        const hidden = catalog.map(e => ["attackKhan"].includes(e.key) ? { ...e, hidden: true } : e)
        expect(card("khan", { catalog: hidden })).toBeNull()
        expect(card("live-view")).toBeNull()
        expect(card("khan", { catalog: [] })).toBeNull()
    })

    test("is off when no plugin is on, and counts the plugins that are on", () => {
        expect(card("shops")).toMatchObject({ on: 0, state: "off" })
        expect(card("shops", { values: on("eventShopSamurai", "buyTools") })).toMatchObject({ on: 2 })
    })

    test("shows the most urgent state of the plugins that are on", () => {
        const values = on("eventShopSamurai", "buyTools", "eventShopBlacksmith")
        const states = { eventShopSamurai: report("running"), buyTools: report("waiting"), eventShopBlacksmith: report("stopped") }
        expect(card("shops", { values, botRunning: true, states }).state).toBe("waiting")
        expect(card("shops", { values, botRunning: true, states: { ...states, buyTools: report("error") } }).state).toBe("error")
        expect(card("shops", { values: on("eventShopSamurai"), botRunning: true, states: { eventShopSamurai: report("running"), buyTools: report("error") } }).state).toBe("running")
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

    test("a problem the account names makes a plugin that is on need attention, and is ignored for one that is off", () => {
        const problems = new Set(["attackKhan"])
        expect(card("khan", { values: on("attackKhan"), botRunning: true, states: { attackKhan: report("running") }, problems }).state).toBe("problem")
        expect(card("khan", { problems })).toMatchObject({ on: 0, state: "off" })
    })
})

describe("a tab's dot", () => {
    test("is on for a module that is on, attention when it errs or has a problem, and none for one that is off or has no card", () => {
        expect(dotOf(card("khan", { values: on("attackKhan") }))).toBe("on")
        expect(dotOf(card("khan", { values: on("attackKhan"), botRunning: true, states: { attackKhan: report("error") } }))).toBe("attention")
        expect(dotOf(card("khan", { values: on("attackKhan"), botRunning: true, problems: new Set(["attackKhan"]) }))).toBe("attention")
        expect(dotOf(card("khan"))).toBeNull()
        expect(dotOf(null)).toBeNull()
    })
})
