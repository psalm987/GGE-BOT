import { describe, expect, test } from "vitest"
import type { PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"
import { footerState, formOptions, groupShows, hiddenBy, invalidOptions, optionGroups, pairedGroups, summaryOf, warned, type ShowContext, type SummaryWords } from "../src/panel-model.ts"

const def = (value: unknown) => value as PluginOptionDef
const fortress = [
    def({ type: "CastlePicker", key: "sourceCastle", default: null }),
    def({ type: "Number", key: "searchRadius", min: 10, max: 1300, default: 1300 }),
    def({ type: "ArmyMode", key: "armyMode", default: "autofill", autofill: {} }),
    def({ type: "Waves", key: "waves", army: "waves" }),
    def({ type: "Select", key: "unitOrder", selection: ["a", "b"], default: 0, army: "autofill" }),
]
const towers = [
    def({ type: "Label", key: "targetSettings" }),
    def({ type: "CastlePicker", key: "sourceCastle", default: null }),
    def({ type: "Number", key: "searchRadius", min: 10, max: 100, default: 50 }),
    def({ type: "Label", key: "limitSettings" }),
    def({ type: "Number", key: "maxPerDay", min: 0, max: 4500, default: 0 }),
    def({ type: "Label", key: "horseSettings" }),
    def({ type: "Select", key: "horse", selection: ["none", "coin"], default: 1 }),
    def({ type: "Number", key: "horseDistance", min: 1, max: 100, default: 15, showWhen: { key: "horse", in: [3] } }),
    def({ type: "ArmyMode", key: "armyMode", default: "autofill", autofill: {} }),
    def({ type: "Waves", key: "waves", army: "waves" }),
    def({ type: "Label", key: "attackSettings", army: "autofill" }),
    def({ type: "Checkbox", key: "attackLeft", default: false, army: "autofill" }),
    def({ type: "Label", key: "armourySettings", army: "autofill" }),
    def({ type: "Checkbox", key: "autoBuy", default: false, army: "autofill" }),
]
const ctx = (over: Partial<ShowContext> = {}): ShowContext => ({ armyMode: "autofill", values: {}, ...over })
const shownKeys = (options: PluginOptionDef[], context: ShowContext) =>
    optionGroups(options).filter(group => groupShows(group, context)).flatMap(group => group.defs.filter(d => d.type !== "" && !hiddenBy(d, context)).map(d => d.key))

describe("what the panel shows", () => {
    test("every option of the army mode that is on, and every group, at once", () => {
        expect(shownKeys(fortress, ctx())).toEqual(["sourceCastle", "searchRadius", "armyMode", "unitOrder"])
        expect(optionGroups(towers).filter(group => groupShows(group, ctx())).map(group => group.title))
            .toEqual(["targetSettings", "limitSettings", "horseSettings", "armyMode", "attackSettings", "armourySettings"])
    })

    test("the form leaves out the commander options the module's picker draws", () => {
        const camps = {
            key: "attackNomads", force: false, hidden: false,
            options: [
                def({ type: "Label", key: "limitSettings" }),
                def({ type: "Number", key: "maxPerDay", min: 0, max: 9, default: 0 }),
                def({ type: "Text", key: "commanderWhiteList", default: "" }),
            ],
            checks: [{ type: "commanders", option: "commanderWhiteList" }],
        } as PluginCatalogEntry
        expect(formOptions(camps).map(d => d.key)).toEqual(["limitSettings", "maxPerDay"])
    })

    test("the army mode picks which army options show", () => {
        expect(shownKeys(towers, ctx({ armyMode: "waves" }))).toEqual(["sourceCastle", "searchRadius", "maxPerDay", "horse", "armyMode", "waves"])
        expect(shownKeys(towers, ctx({ armyMode: "waves" }))).not.toContain("attackLeft")
    })

    test("an option that waits for a choice stays hidden until the choice is made", () => {
        expect(shownKeys(towers, ctx())).not.toContain("horseDistance")
        expect(shownKeys(towers, ctx({ values: { horse: 3 } }))).toContain("horseDistance")
    })
})

describe("option groups", () => {
    test("a Label and an ArmyMode option each start a group, and options before the first belong to one with no head", () => {
        expect(optionGroups(fortress).map(group => [group.title, group.defs.map(d => d.key)])).toEqual([
            [undefined, ["sourceCastle", "searchRadius"]],
            ["armyMode", ["armyMode", "waves", "unitOrder"]],
        ])
    })

    test("short groups that follow each other share a row, two by two, and one with no partner keeps its own", () => {
        const paired = (options: PluginOptionDef[], context = ctx()) => [...pairedGroups(optionGroups(options), context)].map(group => group.title)
        expect(paired(towers)).toEqual(["targetSettings", "limitSettings", "attackSettings", "armourySettings"])
        expect(paired(towers, ctx({ armyMode: "waves" }))).toEqual(["targetSettings", "limitSettings"])
        const service = (name: string) => [def({ type: "Label", key: name }), def({ type: "Checkbox", key: `${name}On`, default: false })]
        const heading = def({ type: "Label", key: "heading" })
        expect(paired([...service("a"), heading, ...service("b"), ...service("c"), ...service("d")])).toEqual(["b", "c"])
    })

    test("a group with a table or many options never shares a row", () => {
        const label = (key: string) => def({ type: "Label", key })
        const boxes = (count: number) => Array.from({ length: count }, (_, i) => def({ type: "Checkbox", key: `box${i}`, default: false }))
        expect(pairedGroups(optionGroups([label("a"), ...boxes(1), label("b"), def({ type: "Rows", key: "rows", columns: [] })]), ctx()).size).toBe(0)
        expect(pairedGroups(optionGroups([label("a"), ...boxes(1), label("b"), ...boxes(7)]), ctx()).size).toBe(0)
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
        expect(summaryOf(optionGroups(towers).find(g => g.title === "horseSettings")!, { horse: 1 }, ctx(), words)).toBe("L:horse: C1")
    })
})

describe("an option's warning", () => {
    const def: PluginOptionDef = { type: "Select", key: "boosterWaves", selection: ["None", "Every later wave"], warnWhen: [{ key: "rageWaves", in: [6] }, { key: "tabletsOnly", in: [0] }] }
    const shows = (values: Record<string, unknown>) => warned(def, { armyMode: "autofill", values })
    test("shows only while every condition holds, with a switch read as 0 or 1", () => {
        expect(shows({ rageWaves: 6, tabletsOnly: false })).toBe(true)
        expect(shows({ rageWaves: 3, tabletsOnly: false })).toBe(false)
        expect(shows({ rageWaves: 6, tabletsOnly: true })).toBe(false)
    })
})
