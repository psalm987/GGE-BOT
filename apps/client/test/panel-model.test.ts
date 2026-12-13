import { afterEach, describe, expect, test, vi } from "vitest"
import type { PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"
import { footerState, formOptions, groupShows, hiddenBy, invalidOptions, optionGroups, readPanelMode, rememberPanelMode, summaryOf, type ShowContext, type SummaryWords } from "../src/panel-model.ts"

const def = (value: unknown) => value as PluginOptionDef
const fortress = [
    def({ type: "CastlePicker", key: "sourceCastle", default: null }),
    def({ type: "Number", key: "searchRadius", min: 10, max: 1300, default: 1300, advanced: true }),
    def({ type: "ArmyMode", key: "armyMode", default: "autofill", autofill: {} }),
    def({ type: "Waves", key: "waves", army: "waves" }),
    def({ type: "Select", key: "unitOrder", selection: ["a", "b"], default: 0, army: "autofill", advanced: true }),
]
const towers = [
    def({ type: "Label", key: "targetSettings" }),
    def({ type: "CastlePicker", key: "sourceCastle", default: null }),
    def({ type: "Number", key: "searchRadius", min: 10, max: 100, default: 50 }),
    def({ type: "Label", key: "limitSettings" }),
    def({ type: "Number", key: "maxPerDay", min: 0, max: 4500, default: 0 }),
    def({ type: "Label", key: "horseSettings" }),
    def({ type: "Select", key: "horse", selection: ["none", "coin"], default: 1, advanced: true }),
    def({ type: "Number", key: "horseDistance", min: 1, max: 100, default: 15, advanced: true, showWhen: { key: "horse", in: [3] } }),
    def({ type: "ArmyMode", key: "armyMode", default: "autofill", autofill: {} }),
    def({ type: "Waves", key: "waves", army: "waves" }),
    def({ type: "Label", key: "attackSettings", army: "autofill" }),
    def({ type: "Checkbox", key: "attackLeft", default: false, army: "autofill" }),
    def({ type: "Label", key: "armourySettings", army: "autofill" }),
    def({ type: "Checkbox", key: "autoBuy", default: false, army: "autofill", advanced: true }),
]
const ctx = (over: Partial<ShowContext> = {}): ShowContext => ({ mode: "simple", armyMode: "autofill", values: {}, ...over })
const shownKeys = (options: PluginOptionDef[], context: ShowContext) =>
    optionGroups(options).filter(group => groupShows(group, context)).flatMap(group => group.defs.filter(d => d.type !== "" && !hiddenBy(d, context)).map(d => d.key))

describe("what Simple and Advanced show", () => {
    test("Simple hides the options marked advanced and Advanced shows them", () => {
        expect(shownKeys(fortress, ctx())).toEqual(["sourceCastle", "armyMode"])
        expect(shownKeys(fortress, ctx({ mode: "advanced" }))).toEqual(["sourceCastle", "searchRadius", "armyMode", "unitOrder"])
    })

    test("a group whose options are all advanced is gone in Simple, with its title", () => {
        const titles = (context: ShowContext) => optionGroups(towers).filter(group => groupShows(group, context)).map(group => group.title)
        expect(titles(ctx())).toEqual(["targetSettings", "limitSettings", "armyMode", "attackSettings"])
        expect(titles(ctx({ mode: "advanced" }))).toEqual(["targetSettings", "limitSettings", "horseSettings", "armyMode", "attackSettings", "armourySettings"])
    })

    test("the commander options the module's picker draws don't keep a group of advanced options in sight", () => {
        const camps = {
            key: "attackNomads", force: false, hidden: false,
            options: [
                def({ type: "Label", key: "horseSettings" }),
                def({ type: "Select", key: "horse", selection: ["none", "coin"], default: 1, advanced: true }),
                def({ type: "Text", key: "commanderWhiteList", default: "" }),
                def({ type: "Number", key: "vipCommanders", min: 0, max: 300, default: 0 }),
            ],
            checks: [{ type: "commanders", option: "commanderWhiteList", vip: "vipCommanders" }],
        } as PluginCatalogEntry
        const titles = (context: ShowContext) => optionGroups(formOptions(camps)).filter(group => groupShows(group, context)).map(group => group.title)
        expect(titles(ctx())).toEqual([])
        expect(titles(ctx({ mode: "advanced" }))).toEqual(["horseSettings"])
    })

    test("the army mode still picks which army options show, whatever the panel's mode", () => {
        expect(shownKeys(towers, ctx({ armyMode: "waves" }))).toEqual(["sourceCastle", "searchRadius", "maxPerDay", "armyMode", "waves"])
        expect(shownKeys(towers, ctx({ mode: "advanced", armyMode: "waves" }))).not.toContain("attackLeft")
    })

    test("an option that waits for a choice stays hidden until the choice is made, in Advanced too", () => {
        expect(shownKeys(towers, ctx({ mode: "advanced" }))).not.toContain("horseDistance")
        expect(shownKeys(towers, ctx({ mode: "advanced", values: { horse: 3 } }))).toContain("horseDistance")
    })

    test("a hidden option is not dropped: the plugin still lists it, so its saved value stays", () => {
        const hidden = towers.filter(d => hiddenBy(d, ctx()) === "advanced").map(d => d.key)
        expect(hidden).toEqual(["horse", "horseDistance", "autoBuy"])
        expect(towers.map(d => d.key)).toEqual(expect.arrayContaining(hidden))
    })
})

describe("option groups", () => {
    test("a Label and an ArmyMode option each start a group, and options before the first belong to one with no head", () => {
        expect(optionGroups(fortress).map(group => [group.title, group.defs.map(d => d.key)])).toEqual([
            [undefined, ["sourceCastle", "searchRadius"]],
            ["armyMode", ["armyMode", "waves", "unitOrder"]],
        ])
    })

    test("a plugin with no Label and no army is one group", () => {
        expect(optionGroups([def({ type: "Checkbox", key: "a" }), def({ type: "Number", key: "b", min: 0, max: 1 })])).toHaveLength(1)
    })
})

describe("the footer", () => {
    const rows = def({ type: "Rows", key: "profiles", columns: [{ key: "x", type: "number", min: 0, max: 9 }], default: [] })
    const entry = { key: "castleLords", force: false, hidden: false, options: [rows] } as PluginCatalogEntry

    test("says no changes, how many wait, or the first option that can't be saved, in that order of need", () => {
        expect(footerState(0, [])).toEqual({ kind: "clean" })
        expect(footerState(3, [])).toEqual({ kind: "changes", count: 3 })
        const [first] = invalidOptions(entry, { profiles: [{ x: 1 }, {}] as never })
        expect(footerState(3, [first!])).toMatchObject({ kind: "invalid", field: { plugin: "castleLords", key: "profiles" } })
    })

    test("finds a table with a half-filled row, and no other kind of option", () => {
        expect(invalidOptions(entry, { profiles: [{ x: 1 }] as never })).toEqual([])
        expect(invalidOptions(entry, { profiles: [{ x: 1 }, {}] as never })).toHaveLength(1)
        expect(invalidOptions({ ...entry, options: [def({ type: "Number", key: "n", min: 0, max: 1 })] }, { n: 5 })).toEqual([])
    })

    test("says whether the option that can't be saved is hidden in Simple", () => {
        const advancedRows = { ...entry, options: [{ ...rows, advanced: true } as PluginOptionDef] }
        expect(invalidOptions(advancedRows, { profiles: [{}] as never })[0]!.advanced).toBe(true)
        expect(invalidOptions(entry, { profiles: [{}] as never })[0]!.advanced).toBe(false)
    })
})

describe("a closed card's summary", () => {
    const words: SummaryWords = { label: d => `L:${d.key}`, choice: (d, i) => `C${i}`, number: n => String(n) }
    const group = optionGroups(towers).find(g => g.title === "limitSettings")!

    test("names what is switched on and what holds a value, and leaves out what is off or empty", () => {
        const mixed = optionGroups([
            def({ type: "Checkbox", key: "on" }), def({ type: "Checkbox", key: "off" }), def({ type: "Number", key: "n", min: 0, max: 9 }),
            def({ type: "Text", key: "empty" }), def({ type: "Text", key: "name" }), def({ type: "Select", key: "pick", selection: ["a", "b"] }),
            def({ type: "Rows", key: "rows", columns: [{ key: "x", type: "number" }], default: [] }), def({ type: "Rows", key: "none", columns: [{ key: "x", type: "number" }], default: [] }),
        ])[0]!
        expect(summaryOf(mixed, { on: true, off: false, n: 7, empty: "", name: "Ash", pick: 1, rows: [{ x: 1 }, { x: 2 }] as never, none: [] }, ctx(), words))
            .toBe("L:on · L:n: 7 · L:name: Ash · L:pick: C1 · L:rows: 2")
    })

    test("is empty when nothing is set, and skips options out of sight", () => {
        expect(summaryOf(group, { maxPerDay: 0 }, ctx(), words)).toBe("L:maxPerDay: 0")
        expect(summaryOf(optionGroups(towers).find(g => g.title === "horseSettings")!, { horse: 1 }, ctx(), words)).toBe("")
        expect(summaryOf(optionGroups(towers).find(g => g.title === "horseSettings")!, { horse: 1 }, ctx({ mode: "advanced" }), words)).toBe("L:horse: C1")
    })
})

describe("the remembered mode", () => {
    afterEach(() => vi.unstubAllGlobals())

    test("is Simple until the player picks Advanced, and then Advanced in this browser", () => {
        const store = new Map<string, string>()
        vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) })
        expect(readPanelMode()).toBe("simple")
        rememberPanelMode("advanced")
        expect(store.get("gge.panelMode")).toBe("advanced")
        expect(readPanelMode()).toBe("advanced")
        rememberPanelMode("simple")
        expect(readPanelMode()).toBe("simple")
    })

    test("is Simple when the browser keeps nothing", () => {
        vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied") }, setItem: () => { throw new Error("denied") } })
        expect(readPanelMode()).toBe("simple")
        expect(() => rememberPanelMode("advanced")).not.toThrow()
    })
})
