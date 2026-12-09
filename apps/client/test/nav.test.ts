import { expect, test } from "vitest"
import { MODULES, moduleOfPlugin } from "@gge/contracts"
import { searchCommands } from "@gge/ui"
import { buildNav, moduleCommands, moduleIdOf, moduleKey, movedModulePath, navKeyOfModule, pathOf, visibleModules } from "../src/nav.ts"

const allKeys = new Set(MODULES.flatMap(m => m.plugins))
const labels = { client: (key: string) => key, common: (key: string) => key }

const links = (planVisible = true) => buildNav(labels, planVisible).flatMap(group => group.children ?? [])

test("the sidebar has an Operations group and a System group, with no module of its own", () => {
    const nav = buildNav(labels, true)
    expect(nav.map(group => group.label)).toEqual(["nav.groupOperations", "nav.groupSystem"])
    expect(nav[0]!.children!.map(item => item.key)).toEqual(["accounts", "automation", "m:live-view", "m:live-map", "m:virtual-presets", "trackers", "logs"])
    expect(nav[1]!.children!.map(item => item.key)).toEqual(["plan", "settings"])
    expect(links().filter(item => item.key.startsWith("m:"))).toHaveLength(3)
})

test("the plan is in the sidebar only when billing shows it", () => {
    expect(links(true).map(item => item.key)).toContain("plan")
    expect(links(false).map(item => item.key)).not.toContain("plan")
})

test("the screens that are modules link to their pages", () => {
    for (const id of ["live-view", "live-map", "virtual-presets"])
        expect(links().find(item => item.key === moduleKey(id))?.href).toBe(`/m/${id}`)
})

test("a module page highlights Automation, and a screen of its own highlights its entry", () => {
    const keyOf = (id: string) => navKeyOfModule(MODULES.find(module => module.id === id)!)
    expect(keyOf("khan")).toBe("automation")
    expect(keyOf("shops")).toBe("automation")
    expect(keyOf("castle-manager")).toBe("automation")
    for (const id of ["live-view", "live-map", "virtual-presets"]) expect(keyOf(id)).toBe(moduleKey(id))
})

test("the palette reaches every module in one step, by its name, those with a sidebar entry through the sidebar's pages", () => {
    const opened: string[] = []
    const items = moduleCommands(key => key, allKeys, path => opened.push(path))
    for (const module of MODULES.filter(module => !links().some(link => link.key === moduleKey(module.id)))) {
        const found = searchCommands(items, `modules.${module.id}.name`).find(item => item.id === `module:${module.id}`)
        expect(found, module.id).toBeDefined()
        found!.run()
        expect(opened.at(-1), module.id).toBe(`/m/${module.id}`)
    }
})

test("a key leads to its path", () => {
    expect(pathOf("m:khan")).toBe("/m/khan")
    expect(pathOf("logs")).toBe("/logs")
    expect(moduleIdOf("m:khan")).toBe("khan")
    expect(moduleIdOf("logs")).toBeNull()
})

test("an old plugin link finds the module that edits the plugin", () => {
    expect(moduleOfPlugin("attackKhan")?.id).toBe("khan")
    expect(moduleOfPlugin("attackBarronsFirePeaks")?.id).toBe("towers")
    expect(moduleOfPlugin("noSuchPlugin")).toBeUndefined()
})

test("a development module shows only where the catalog has its plugin", () => {
    const ids = (catalogKeys: Set<string>) => visibleModules(catalogKeys).map(module => module.id)
    expect(ids(allKeys)).toContain("dev-preview")
    expect(ids(new Set(["attackKhan"]))).not.toContain("dev-preview")
    const palette = (catalogKeys: Set<string>) => moduleCommands(key => key, catalogKeys, () => {}).map(item => item.id)
    expect(palette(new Set(["attackKhan"]))).not.toContain("module:dev-preview")
})

test("the Automation page is a sidebar link to /automation", () => {
    const link = links().find(item => item.key === "automation")
    expect(link?.href).toBe("/automation")
    expect(pathOf("automation")).toBe("/automation")
})

test.each([
    ["armourer", "/m/shops?tab=buyTools"],
    ["blacksmith-event-shops", "/m/shops?tab=eventShopBlacksmith"],
    ["auto-feast", "/m/shops?tab=feast"],
    ["equip-sell", "/m/shops?tab=sellStoredEquipment"],
    ["offer-buyer", "/m/shops"],
])("the old page /m/%s leads to Shops, on the tab of its plugin", (id, to) => {
    expect(movedModulePath(id, new URLSearchParams())).toBe(to)
})

test("a moved page keeps the account in the address, and a page that did not move has no new address", () => {
    expect(movedModulePath("armourer", new URLSearchParams("account=a1"))).toBe("/m/shops?account=a1&tab=buyTools")
    expect(movedModulePath("khan", new URLSearchParams())).toBeNull()
    expect(movedModulePath(undefined, new URLSearchParams())).toBeNull()
})
