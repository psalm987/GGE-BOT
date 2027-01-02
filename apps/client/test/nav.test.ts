import { expect, test, vi } from "vitest"
import { MODULES, MODULE_REDIRECTS, moduleOfPlugin } from "@gge/contracts"
import { searchCommands } from "@gge/ui"
import { PAGE_BODIES } from "../src/command-pages.tsx"
import {
    COMMAND_PAGES, LEGACY_ROUTES, buildNav, centerTabOf, centerTabs, commandHref, moduleCommands, moduleHref, navPath, pagePath, placeOfModule, resolveLegacy, tabsOf, visibleModules,
} from "../src/nav.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })

const allKeys = new Set(MODULES.flatMap(m => m.plugins))
const labels = { client: (key: string) => key, common: (key: string) => `common:${key}` }
const A = "a1"
const links = () => buildNav(A, labels)
const labelsOf = (keys: string[]) => keys.map(key => COMMAND_PAGES.find(page => page.key === key)!.label.key)

test("the sidebar is one flat list with the way back to the accounts first and no group heading", () => {
    const nav = buildNav(A, labels)
    expect(nav.every(item => !item.children)).toBe(true)
    expect(nav.map(item => item.key)).toEqual([
        "accounts", "live", "running", "offense", "defense", "pvp", "production", "account", "presets", "discord", "event-worlds", "store", "trackers", "logs", "settings",
    ])
    expect(nav[0]).toMatchObject({ label: "nav.accounts", href: "/" })
    expect(nav.find(item => item.key === "settings")!.label).toBe("common:nav.settings")
    expect(navPath(A, "accounts")).toBe("/")
    expect(navPath(A, "offense")).toBe(`/a/${A}/offense`)
})

test("every page link is under the account, and Plan and the player's Settings are not in the sidebar", () => {
    for (const link of links().filter(item => item.key !== "accounts")) expect(link.href).toBe(`/a/${A}/${link.key}`)
    expect(links().map(item => item.key)).not.toContain("plan")
})

test("Event worlds carries a Soon tag, and no other entry does", () => {
    expect(links().filter(item => item.tag).map(item => [item.key, item.tag])).toEqual([["event-worlds", "modules.soonTag"]])
})

test("the pages have the tabs the Command Center names, the first at the page's own address and each other at its own", () => {
    const tabs = (key: string) => tabsOf(COMMAND_PAGES.find(page => page.key === key)!).map(tab => tab.key)
    expect(tabs("live")).toEqual(["castles", "marches", "defence", "map"])
    expect(tabs("discord")).toEqual(["attacks", "events"])
    expect(tabs("event-worlds")).toEqual(["beyond-the-horizon", "jade-desert", "outer-realms"])
    expect(tabs("logs")).toEqual(["lines", "runs"])
    expect(tabs("settings")).toEqual(["account", "schedule", "dev-preview"])
    expect(tabs("store")).toEqual(["blacksmith", "armourer", "nomadKhan", "samurai", "kingsMarket"])
    const live = COMMAND_PAGES.find(page => page.key === "live")!
    expect(live.tabs!.map(tab => commandHref(A, live, tab))).toEqual([`/a/${A}/live`, `/a/${A}/live/marches`, `/a/${A}/live/defence`, `/a/${A}/live/map`])
    const paths = COMMAND_PAGES.flatMap(page => (page.tabs ?? [undefined]).map(tab => pagePath(page, tab)))
    expect(new Set(paths).size).toBe(paths.length)
})

test("each module group is a page whose tabs are its modules in list order, the ones still to come last and tagged", () => {
    const groupPages = COMMAND_PAGES.filter(page => page.moduleGroup)
    expect(groupPages.map(page => [page.key, page.moduleGroup])).toEqual([
        ["offense", "attacks"], ["defense", "defense"], ["pvp", "pvp"], ["production", "utility"], ["account", "account"],
    ])
    for (const page of groupPages) {
        const modules = MODULES.filter(module => module.group === page.moduleGroup && !module.page)
        expect(tabsOf(page).map(tab => tab.module), page.key).toEqual([...modules.filter(m => m.status === "live"), ...modules.filter(m => m.status === "soon")].map(m => m.id))
        expect(tabsOf(page).filter(tab => tab.soon).map(tab => tab.module), page.key).toEqual(modules.filter(m => m.status === "soon").map(m => m.id))
    }
    const tabs = (key: string) => tabsOf(COMMAND_PAGES.find(page => page.key === key)!).map(tab => tab.key)
    expect(tabs("offense")[0]).toBe("berimond")
    expect(tabs("offense").at(-1)).toBe("blade-coast")
    expect(tabs("offense")).toContain("leveller")
    expect(tabs("defense")).toEqual(["alert-autostation", "asset-monitor"])
    expect(tabs("pvp")).toEqual(["attack-castle-lords"])
    expect(tabs("account")).toEqual(["wheel-spin", "overseers", "food-manager", "messages", "castle-manager"])
    expect(tabs("production")).not.toContain("dev-preview")
    expect(labelsOf(["offense", "defense", "pvp", "production", "account"])).toEqual([
        "automation.group.attacks", "automation.group.defense", "automation.group.pvp", "automation.group.utility", "automation.group.account",
    ])
})

test("the Store follows Event worlds and opens on the Master Blacksmith, each shop at /store/<shop>", () => {
    const keys = links().map(item => item.key)
    expect(keys.indexOf("store")).toBe(keys.indexOf("event-worlds") + 1)
    const store = COMMAND_PAGES.find(page => page.key === "store")!
    expect(store.tabs!.map(tab => commandHref(A, store, tab))).toEqual([
        `/a/${A}/store`, `/a/${A}/store/armourer`, `/a/${A}/store/nomadKhan`, `/a/${A}/store/samurai`, `/a/${A}/store/kingsMarket`,
    ])
    expect(store.tabs!.map(tab => tab.label.key)).toEqual(["store.shop.blacksmith", "store.shop.armourer", "store.shop.nomadKhan", "store.shop.samurai", "store.shop.kingsMarket"])
})

test("every page and tab has a body", () => {
    for (const page of COMMAND_PAGES) {
        const body = PAGE_BODIES[page.key]
        expect(body, page.key).toBeDefined()
        if (page.tabs) for (const tab of page.tabs) expect((body as Record<string, unknown>)[tab.key], `${page.key}/${tab.key}`).toBeDefined()
        else expect(typeof body, page.key).toBe("function")
    }
})

test("the account center has Accounts and Settings, and Plan only when billing shows it", () => {
    expect(centerTabs(false).map(tab => tab.key)).toEqual(["accounts", "settings"])
    expect(centerTabs(true).map(tab => tab.key)).toEqual(["accounts", "plan", "settings"])
    expect(centerTabOf("/")).toBe("accounts")
    expect(centerTabOf("/plan/return")).toBe("plan")
    expect(centerTabOf("/redeem")).toBe("plan")
    expect(centerTabOf("/settings")).toBe("settings")
})

test("a module is found on the page or tab that shows its body", () => {
    const where = (id: string) => {
        const place = placeOfModule(MODULES.find(module => module.id === id)!)
        return place && [place.page.key, place.tab?.key]
    }
    expect(where("live-view")).toEqual(["live", "castles"])
    expect(where("live-map")).toEqual(["live", "map"])
    expect(where("virtual-presets")).toEqual(["presets", undefined])
    expect(where("discord-attacks")).toEqual(["discord", "attacks"])
    expect(where("discord-events")).toEqual(["discord", "events"])
    expect(where("dev-preview")).toEqual(["settings", "dev-preview"])
    expect(where("khan")).toEqual(["offense", "khan"])
    expect(where("alert-autostation")).toEqual(["defense", "alert-autostation"])
    expect(where("asset-monitor")).toEqual(["defense", "asset-monitor"])
    expect(where("attack-castle-lords")).toEqual(["pvp", "attack-castle-lords"])
    expect(where("shops")).toEqual(["store", "blacksmith"])
    expect(where("feast-equipment")).toEqual(["production", "feast-equipment"])
    expect(where("towers")).toEqual(["offense", "towers"])
    expect(where("castle-manager")).toEqual(["account", "castle-manager"])
    for (const id of ["coin-farmer", "bth-blacksmith", "influence-farming", "recruiter", "equipment-manager", "mp-builder"])
        expect(where(id), id).toEqual(["event-worlds", "beyond-the-horizon"])
    expect(where("outer-realms")).toEqual(["event-worlds", "outer-realms"])
    for (const module of MODULES) expect(placeOfModule(module), module.id).toBeDefined()
})

test("a module's address is its page, or its tab on its group's page, and a plugin picks its tab", () => {
    const module = (id: string) => MODULES.find(m => m.id === id)!
    expect(moduleHref(A, module("khan"))).toBe(`/a/${A}/offense/khan`)
    expect(moduleHref(A, module("berimond"))).toBe(`/a/${A}/offense`)
    expect(moduleHref(A, module("rift-raid"))).toBe(`/a/${A}/offense/rift-raid`)
    expect(moduleHref(A, module("feast-equipment"), "feast")).toBe(`/a/${A}/production/feast-equipment?tab=feast`)
    expect(moduleHref(A, module("shops"), "buyTools")).toBe(`/a/${A}/store/armourer`)
    expect(moduleHref(A, module("shops"), "eventShopSamurai")).toBe(`/a/${A}/store/samurai`)
    expect(moduleHref(A, module("shops"))).toBe(`/a/${A}/store`)
    expect(moduleHref(A, module("discord-events"), "aquaTower")).toBe(`/a/${A}/discord/events?tab=aquaTower`)
    expect(moduleHref(A, module("live-map"))).toBe(`/a/${A}/live/map`)
})

test("the palette reaches every module in one step, by its name, in the account; those a sidebar page is named for are its pages", () => {
    const opened: string[] = []
    const items = moduleCommands(key => key, allKeys, A, path => opened.push(path))
    const named = new Set(["live-view", "virtual-presets", "shops"])
    for (const module of MODULES.filter(module => !named.has(module.id))) {
        const found = searchCommands(items, `modules.${module.id}.name`).find(item => item.id === `module:${module.id}`)
        expect(found, module.id).toBeDefined()
        found!.run()
        expect(opened.at(-1), module.id).toBe(moduleHref(A, module))
    }
    expect(items.some(item => item.id === "module:live-view")).toBe(false)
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
    const palette = (catalogKeys: Set<string>) => moduleCommands(key => key, catalogKeys, A, () => {}).map(item => item.id)
    expect(palette(new Set(["attackKhan"]))).not.toContain("module:dev-preview")
})

const LAST = "last1"
const to = (url: string, last: string | null = LAST) => { const [path, search = ""] = url.split("?"); return resolveLegacy(path!, search ? `?${search}` : "", last) }

test("every legacy address has a case below that leads into the Command Center", () => {
    expect(LEGACY_ROUTES.map(route => route.pattern)).toEqual(["/", "/automation", "/m/:id", "/logs", "/trackers"])
})

test.each([
    ["/?account=x1", "/a/x1"],
    ["/?account=x1&tab=account-settings", "/a/x1/settings"],
    ["/?account=x1&plugin=feast", "/a/x1/production/feast-equipment?tab=feast"],
    ["/?account=x1&plugin=buyTools", "/a/x1/store/armourer"],
    ["/?account=x1&plugin=attack", "/a/x1/settings"],
    ["/?account=x1&plugin=incomingAttacks", "/a/x1/discord?tab=incomingAttacks"],
    ["/automation?account=x1", "/a/x1/offense"],
    ["/m/khan?account=x1", "/a/x1/offense/khan"],
    ["/m/armourer?account=x1", "/a/x1/store/armourer"],
    ["/m/auto-feast?account=x1", "/a/x1/production/feast-equipment?tab=feast"],
    ["/m/blacksmith-event-shops?account=x1", "/a/x1/store"],
    ["/m/alert-autostation?account=x1", "/a/x1/defense"],
    ["/m/shops?account=x1&tab=feast", "/a/x1/production/feast-equipment?tab=feast"],
    ["/m/shops?account=x1&tab=eventShopNomadKhan", "/a/x1/store/nomadKhan"],
    ["/m/live-view?account=x1", "/a/x1/live"],
    ["/m/live-map?account=x1", "/a/x1/live/map"],
    ["/m/virtual-presets?account=x1", "/a/x1/presets"],
    ["/m/discord-events?account=x1&tab=aquaTower", "/a/x1/discord/events?tab=aquaTower"],
    ["/m/coin-farmer?account=x1", "/a/x1/event-worlds"],
    ["/m/account-settings?account=x1", "/a/x1/settings"],
    ["/m/nonsense?account=x1", "/a/x1"],
    ["/logs?account=x1&level=2", "/a/x1/logs?level=2"],
    ["/logs?account=x1&account=x2&tag=feast", "/a/x1/logs?tag=feast"],
    ["/trackers?account=x1", "/a/x1/trackers"],
])("the old address %s leads to %s", (from, expected) => {
    expect(to(from)).toBe(expected)
})

test.each([
    ["/automation", "/a/last1/offense"],
    ["/m/khan", "/a/last1/offense/khan"],
    ["/logs?line=7", "/a/last1/logs?line=7"],
    ["/trackers", "/a/last1/trackers"],
])("without an account in it, the old address %s leads into the last account, %s", (from, expected) => {
    expect(to(from)).toBe(expected)
})

test("with no account at all, an old address leads to the account center", () => {
    for (const from of ["/automation", "/m/khan", "/logs", "/trackers", "/?account=x1&plugin=feast".replace("account=x1&", "")])
        expect(to(from, null) ?? "/", from).toBe("/")
})

test("the account center itself is not an old address", () => {
    expect(to("/")).toBeNull()
    expect(to("/?add=1")).toBeNull()
    expect(to("/plan")).toBeNull()
    expect(to("/a/x1/live")).toBeNull()
})

test.each(Object.entries(MODULE_REDIRECTS))("the merged page /m/%s is followed to the module that holds its plugin now, before the table, on that plugin's tab", (id, moved) => {
    const url = to(`/m/${id}?account=x1`)
    expect(url).toBe(moduleHref("x1", MODULES.find(module => module.id === moved.module)!, moved.tab))
})
