import { existsSync, readFileSync } from "node:fs"
import { beforeAll, expect, test, vi } from "vitest"
import { ACCOUNT_SETTINGS_PLUGINS, ICON_IDS, MODULE_GROUPS, MODULE_REDIRECTS, MODULES, STORE_PLUGINS } from "@gge/contracts"
import { readPluginRegistry } from "@gge/bot-core/pluginRegistry.mts"

const en = JSON.parse(readFileSync(new URL("../../../packages/i18n/catalogs/en/client.json", import.meta.url), "utf8")) as Record<string, string>

let shown: string[]
beforeAll(() => {
    vi.spyOn(console, "debug").mockImplementation(() => {})
    shown = readPluginRegistry({ discordHub: true }).catalog.filter(entry => !entry.hidden).map(entry => entry.key)
})

test("every plugin a player can see belongs to exactly one live module, or to the account's own settings", () => {
    const owners = new Map<string, string[]>()
    for (const key of ACCOUNT_SETTINGS_PLUGINS) owners.set(key, ["account settings"])
    for (const module of MODULES) for (const key of module.plugins) owners.set(key, [...(owners.get(key) ?? []), module.id])
    expect(shown.filter(key => !owners.has(key)), "plugins in no module").toEqual([])
    expect([...owners].filter(([, ids]) => ids.length > 1), "plugins in two modules").toEqual([])
    const devOnly = new Set(MODULES.filter(m => m.devOnly).flatMap(m => m.plugins))
    expect([...owners.keys()].filter(key => !shown.includes(key) && !devOnly.has(key)), "module plugins the catalog does not show").toEqual([])
})

test("a live module has plugins unless it is a page of its own, a soon module has none, and several plugins say how to lay out", () => {
    for (const module of MODULES) {
        expect(module.plugins.length > 0, module.id).toBe(module.status === "live" && !module.page)
        expect(module.page === undefined || module.status === "live", module.id).toBe(true)
        expect(Boolean(module.tabs), module.id).toBe(module.plugins.length > 1)
    }
})

test("a module laid out by kingdom names the kingdom of each plugin, which is the one the plugin's castle picker lists", () => {
    const catalog = readPluginRegistry({ discordHub: true }).catalog
    for (const module of MODULES) {
        expect(module.kingdoms !== undefined, module.id).toBe(module.tabs === "kingdoms")
        if (!module.kingdoms) continue
        expect(module.kingdoms.length, module.id).toBe(module.plugins.length)
        module.plugins.forEach((key, i) => {
            const pickers = catalog.find(entry => entry.key === key)!.options.flatMap(def => def.type === "CastlePicker" ? [def.kingdom] : [])
            expect(pickers, key).toEqual([module.kingdoms![i]])
        })
    }
    expect(MODULES.find(m => m.id === "towers")).toMatchObject({ kingdoms: [0, 1, 2, 3], plugins: ["attackBarronsGreatEmpire", "attackBarronsBurningSands", "attackBarronsEverWinterGlacier", "attackBarronsFirePeaks"] })
})

test("the wheel spin module is live and edits the wheelSpin plugin", () => {
    expect(MODULES.find(m => m.id === "wheel-spin")).toMatchObject({ status: "live", plugins: ["wheelSpin"], group: "account" })
    expect(shown).toContain("wheelSpin")
})

test("the Rift raid module is live under Attacks with the attackRift plugin, which runs only during event 133 and attacks the portal", () => {
    expect(MODULES.find(m => m.id === "rift-raid")).toMatchObject({ status: "live", group: "attacks", plugins: ["attackRift"] })
    const entry = readPluginRegistry({ discordHub: true }).catalog.find(e => e.key === "attackRift")!
    expect(entry).toMatchObject({ force: false, hidden: false, category: "attack", eventOnly: 133, targets: [{ kingdom: 0, areaType: 43 }] })
    expect(entry.breaksPeace).toBeUndefined()
    expect(entry.options.find(def => def.key === "riftOnlyLevelRewards")).toMatchObject({ type: "Checkbox", default: false })
})

test("every setting a module says is still to come, on its global card or its own list, has its English name and description", () => {
    for (const module of MODULES) for (const item of [...module.global?.soon ?? [], ...module.soon ?? []]) for (const part of ["name", "description"])
        expect(en[`modules.${module.id}.soon.${item}.${part}`], `${module.id} ${item} ${part}`).toBeTruthy()
})

test("every page that was merged away opens the module that holds its plugin now, on that plugin's tab", () => {
    expect(Object.keys(MODULE_REDIRECTS).sort()).toEqual(["armourer", "auto-feast", "blacksmith-event-shops", "equip-sell", "offer-buyer"])
    for (const [id, target] of Object.entries(MODULE_REDIRECTS)) {
        expect(MODULES.some(m => m.id === id), `${id} is no module any more`).toBe(false)
        const module = MODULES.find(m => m.id === target.module)
        expect(module, id).toBeDefined()
        if (target.tab) expect(module!.plugins, `${id} tab`).toContain(target.tab)
    }
    expect(MODULE_REDIRECTS.armourer).toEqual({ module: "shops", tab: "buyTools" })
    expect(MODULE_REDIRECTS["auto-feast"]).toEqual({ module: "feast-equipment", tab: "feast" })
})

test("the Store's shops module holds each shop's buying plugin, the one STORE_PLUGINS names for its shop", () => {
    expect(MODULES.find(m => m.id === "shops")!.plugins).toEqual(Object.values(STORE_PLUGINS))
})

test("the recruit and tools module is live with recruiting and healing, each on its own tab", () => {
    const module = MODULES.find(m => m.id === "recruit-tools-heal")
    expect(module).toMatchObject({ status: "live", plugins: ["recruitTools", "healTroops"], tabs: "per-plugin" })
    expect(module?.soon ?? []).not.toContain("heal")
})

test("the Shops module is live with a tab for each shop, and every event shop starts in Log only with its switch off", () => {
    const module = MODULES.find(m => m.id === "shops")
    expect(module).toMatchObject({
        status: "live", group: "shops", tabs: "per-plugin",
        plugins: ["eventShopBlacksmith", "buyTools", "eventShopNomadKhan", "eventShopSamurai"],
    })
    expect(MODULES.find(m => m.id === "feast-equipment")).toMatchObject({ status: "live", group: "utility", tabs: "per-plugin", plugins: ["feast", "sellStoredEquipment"] })
    const catalog = readPluginRegistry({ discordHub: true }).catalog
    for (const key of module!.plugins.filter(key => key.startsWith("eventShop"))) {
        const entry = catalog.find(e => e.key === key)!
        expect(entry.force, key).toBe(false)
        expect(entry.eventOnly, key).toBeUndefined()
        expect(entry.options.find(def => def.key === "shopLogOnly"), key).toMatchObject({ type: "Checkbox", default: true })
    }
})

test("the Player attacks module is live under PvP, counts as an attack plugin, breaks peace and starts in Log only with no gear option", () => {
    expect(MODULES.find(m => m.id === "attack-castle-lords")).toMatchObject({ status: "live", group: "pvp", plugins: ["attackCastleLords"] })
    const entry = readPluginRegistry({ discordHub: true }).catalog.find(e => e.key === "attackCastleLords")!
    expect(entry).toMatchObject({ force: false, hidden: false, category: "attack", breaksPeace: true })
    expect(entry.options.find(def => def.key === "playerLogOnly")).toMatchObject({ type: "Checkbox", default: true })
    expect(JSON.stringify(entry.options).toLowerCase()).not.toMatch(/equip|gear/)
})

test("no option drawn in a card depends on another option, since each card is a form of its own", () => {
    const carded = readPluginRegistry({ discordHub: true }).catalog.flatMap(entry => entry.options.filter(def => "card" in def && def.card).map(def => ({ plugin: entry.key, def })))
    expect(carded.length).toBeGreaterThan(0)
    expect(carded.filter(({ def }) => "showWhen" in def && def.showWhen || "army" in def && def.army).map(({ plugin, def }) => `${plugin}.${def.key}`)).toEqual([])
})

test("the Player attacks targets and Log only share one card, with kingdom, X, Y and castle type leading each target", () => {
    const entry = readPluginRegistry({ discordHub: true }).catalog.find(e => e.key === "attackCastleLords")!
    expect(entry.options.filter(def => "card" in def).map(def => [def.key, "card" in def && def.card])).toEqual([["playerLogOnly", "targets"], ["profiles", "targets"]])
    const profiles = entry.options.find(def => def.key === "profiles")
    expect(profiles?.type === "Rows" && profiles.columns.slice(0, 4).map(c => c.key)).toEqual(["playerKingdom", "playerX", "playerY", "playerCastleType"])
})

test("the Asset monitor module is live in the Defense group with one plugin that starts in Log only with protection respected and carries no ends-protection tag while it sends nothing", () => {
    const module = MODULES.find(m => m.id === "asset-monitor")
    expect(module).toMatchObject({ status: "live", group: "defense", plugins: ["assetMonitor"] })
    const entry = readPluginRegistry({ discordHub: true }).catalog.find(e => e.key === "assetMonitor")!
    expect(entry.force).toBe(false)
    expect(entry.eventOnly).toBeUndefined()
    expect(entry.breaksPeace).toBeUndefined()
    expect(entry.options.find(def => def.key === "assetLogOnly")).toMatchObject({ type: "Checkbox", default: true })
    expect(entry.options.find(def => def.key === "assetProtect")).toMatchObject({ type: "Checkbox", default: true })
})

test("ids and orders are unique, orders ascend and groups follow the sidebar's order", () => {
    expect(new Set(MODULES.map(m => m.id)).size).toBe(MODULES.length)
    MODULES.forEach((module, i) => {
        expect(module.id).toMatch(/^[a-z]+(-[a-z]+)*$/)
        if (i) expect(module.order).toBeGreaterThan(MODULES[i - 1]!.order)
        if (i) expect(MODULE_GROUPS.indexOf(module.group), module.id).toBeGreaterThanOrEqual(MODULE_GROUPS.indexOf(MODULES[i - 1]!.group))
    })
})

test("every listed icon is in the game-icons set and has its badge and credit committed", () => {
    const set = JSON.parse(readFileSync(new URL("../../../tools/icons/node_modules/@iconify-json/game-icons/icons.json", import.meta.url), "utf8")) as { icons: Record<string, unknown> }
    const dir = new URL("../../../packages/ui/src/icons/", import.meta.url)
    const credits = JSON.parse(readFileSync(new URL("credits.json", dir), "utf8")) as { icons: { id: string; author: string; source: string; licence: string }[] }
    for (const id of ICON_IDS) {
        expect(id in set.icons, `${id} is in the set`).toBe(true)
        expect(existsSync(new URL(`${id}.svg`, dir)), `${id}.svg`).toBe(true)
        const credit = credits.icons.find(icon => icon.id === id)
        expect(credit, `${id} in credits.json`).toBeDefined()
        expect(credit!.author, `${id} author`).toBeTruthy()
        expect(credit!.source, `${id} source`).toMatch(/^https:\/\/game-icons\.net\//)
        expect(credit!.licence).toBe("CC BY 3.0")
    }
})

test("every module has its English name, and every module its description", () => {
    for (const module of MODULES) for (const part of ["name", "description"]) expect(en[`modules.${module.id}.${part}`], `${module.id} ${part}`).toBeTruthy()
})
