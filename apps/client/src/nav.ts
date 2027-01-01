import { createElement, type ReactNode } from "react"
import { ArrowLeftOutlined, BarChartOutlined, ProfileOutlined, SettingOutlined, TeamOutlined, CrownOutlined } from "@ant-design/icons"
import { matchPath, type Params } from "react-router"
import { ACCOUNT_SETTINGS_PLUGINS, MODULES, MODULE_REDIRECTS, STORE_PLUGINS, moduleOfPlugin, type IconId, type ModuleDef, type ModuleGroup } from "@gge/contracts"
import { Icon, type CommandItem, type NavItem } from "@gge/ui"

type Translate = (key: string) => string
export type Labels = { client: Translate; common: Translate }

export type Label = { key: string; ns?: "common" }
const client = (key: string): Label => ({ key })

export type TabDef = { key: string; label: Label; module?: string; group?: ModuleGroup; soon?: true }

export type PageDef = {
    key: string
    label: Label
    description?: Label
    icon: ReactNode
    module?: string
    soon?: true
    moduleGroup?: ModuleGroup
    tabs?: readonly [TabDef, ...TabDef[]]
}

const game = (icon: IconId) => createElement(Icon, { icon })

function moduleTabs(group: ModuleGroup): readonly [TabDef, ...TabDef[]] {
    const modules = MODULES.filter(module => module.group === group && !module.devOnly && !module.page)
    const tab = (module: ModuleDef): TabDef => ({ key: module.id, label: client(`modules.${module.id}.name`), module: module.id, ...module.status === "soon" && { soon: true } })
    return [...modules.filter(module => module.status === "live"), ...modules.filter(module => module.status === "soon")].map(tab) as [TabDef, ...TabDef[]]
}

const modulePage = (key: string, moduleGroup: ModuleGroup, labelKey: string, icon: IconId): PageDef =>
    ({ key, label: client(`automation.group.${labelKey}`), icon: game(icon), moduleGroup, tabs: moduleTabs(moduleGroup) })

export const COMMAND_PAGES: readonly PageDef[] = [
    {
        key: "live", label: client("modules.live-view.name"), description: client("modules.live-view.description"), icon: game("all-seeing-eye"), module: "live-view",
        tabs: [
            { key: "castles", label: client("nav.tab.castles"), module: "live-view" },
            { key: "marches", label: client("liveView.marches.title") },
            { key: "defence", label: client("nav.tab.defence") },
            { key: "map", label: client("modules.live-map.name"), module: "live-map" },
        ],
    },
    { key: "running", label: client("nav.running"), description: client("running.intro"), icon: game("cog") },
    modulePage("offense", "attacks", "attacks", "crossed-axes"),
    modulePage("defense", "defense", "defense", "siren"),
    modulePage("pvp", "pvp", "pvp", "sword-clash"),
    modulePage("production", "utility", "utility", "stone-crafting"),
    modulePage("account", "account", "account", "overlord-helm"),
    { key: "presets", label: client("modules.virtual-presets.name"), description: client("modules.virtual-presets.description"), icon: game("battle-gear"), module: "virtual-presets" },
    {
        key: "discord", label: client("nav.discord"), icon: game("trumpet-flag"),
        tabs: [
            { key: "attacks", label: client("modules.discord-attacks.name"), module: "discord-attacks" },
            { key: "events", label: client("modules.discord-events.name"), module: "discord-events" },
        ],
    },
    {
        key: "event-worlds", label: client("nav.eventWorlds"), icon: game("imperial-crown"), soon: true,
        tabs: [
            { key: "beyond-the-horizon", label: client("nav.tab.beyondTheHorizon"), group: "bth" },
            { key: "jade-desert", label: client("nav.tab.jadeDesert") },
            { key: "outer-realms", label: client("nav.tab.outerRealms"), group: "outer-realms" },
        ],
    },
    {
        key: "store", label: client("nav.store"), icon: game("shopping-cart"), module: "shops",
        tabs: [
            { key: "blacksmith", label: client("store.shop.blacksmith") },
            { key: "armourer", label: client("store.shop.armourer") },
            { key: "nomadKhan", label: client("store.shop.nomadKhan") },
            { key: "samurai", label: client("store.shop.samurai") },
            { key: "kingsMarket", label: client("store.shop.kingsMarket") },
        ],
    },
    { key: "trackers", label: client("nav.trackers"), icon: createElement(BarChartOutlined) },
    {
        key: "logs", label: client("nav.logs"), icon: createElement(ProfileOutlined),
        tabs: [{ key: "lines", label: client("nav.logs") }, { key: "runs", label: client("drawer.runHistory") }],
    },
    {
        key: "settings", label: { key: "nav.settings", ns: "common" }, icon: createElement(SettingOutlined),
        tabs: [
            { key: "account", label: client("drawer.accountSettings") },
            { key: "schedule", label: client("drawer.schedule") },
            { key: "dev-preview", label: client("modules.dev-preview.name"), module: "dev-preview" },
        ],
    },
]

export const pageOf = (key: string) => COMMAND_PAGES.find(page => page.key === key)
export const tabsOf = (page: PageDef): readonly TabDef[] => page.tabs ?? []

export const labelText = ({ client, common }: Labels, { key, ns }: Label) => (ns === "common" ? common : client)(key)

export const pagePath = (page: PageDef, tab?: TabDef) => `/${page.key}${tab && tab !== page.tabs?.[0] ? `/${tab.key}` : ""}`
export const commandHref = (accountId: string, page?: PageDef, tab?: TabDef) => `/a/${accountId}${page ? pagePath(page, tab) : ""}`

export function placeOfModule(module: ModuleDef): { page: PageDef; tab?: TabDef } | undefined {
    for (const page of COMMAND_PAGES) {
        const tab = tabsOf(page).find(candidate => candidate.module === module.id || candidate.group === module.group)
        if (tab) return { page, tab }
        if (page.module === module.id) return { page, tab: page.tabs?.[0] }
    }
    return undefined
}

const STORE_TAB_OF_PLUGIN: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(STORE_PLUGINS).map(([shop, plugin]) => [plugin, shop]))

export function modulePath(module: ModuleDef, plugin?: string) {
    if (module.id === "shops") {
        const store = pageOf("store")!
        return pagePath(store, tabsOf(store).find(tab => tab.key === STORE_TAB_OF_PLUGIN[plugin ?? ""]))
    }
    const place = placeOfModule(module)
    const base = place ? pagePath(place.page, place.tab) : ""
    return plugin ? `${base}?tab=${plugin}` : base
}
export const moduleHref = (accountId: string, module: ModuleDef, plugin?: string) => `/a/${accountId}${modulePath(module, plugin)}`

export const ACCOUNTS_KEY = "accounts"

export function buildNav(accountId: string, labels: Labels): NavItem[] {
    return [
        { key: ACCOUNTS_KEY, label: labels.client("nav.accounts"), icon: createElement(ArrowLeftOutlined), href: "/" },
        ...COMMAND_PAGES.map(page => ({
            key: page.key, label: labelText(labels, page.label), icon: page.icon, href: commandHref(accountId, page),
            ...page.soon && { tag: labels.client("modules.soonTag") },
        })),
    ]
}

export const navPath = (accountId: string, key: string) => key === ACCOUNTS_KEY ? "/" : commandHref(accountId, pageOf(key))

export type CenterTab = { key: "accounts" | "plan" | "settings"; path: string; label: Label; icon: ReactNode }
export const CENTER_TABS: readonly CenterTab[] = [
    { key: "accounts", path: "/", label: client("nav.accounts"), icon: createElement(TeamOutlined) },
    { key: "plan", path: "/plan", label: client("nav.plan"), icon: createElement(CrownOutlined) },
    { key: "settings", path: "/settings", label: { key: "nav.settings", ns: "common" }, icon: createElement(SettingOutlined) },
]
export const centerTabs = (planVisible: boolean) => CENTER_TABS.filter(tab => tab.key !== "plan" || planVisible)
export const centerTabOf = (pathname: string): CenterTab["key"] =>
    pathname === "/redeem" || pathname.startsWith("/plan") ? "plan" : pathname.startsWith("/settings") ? "settings" : "accounts"

export const visibleModules = (catalogKeys: ReadonlySet<string>): ModuleDef[] =>
    MODULES.filter(module => !module.devOnly || module.plugins.some(key => catalogKeys.has(key)))

export function moduleCommands(translate: Translate, catalogKeys: ReadonlySet<string>, accountId: string, open: (path: string) => void): CommandItem[] {
    const named = new Set(COMMAND_PAGES.map(page => page.module))
    return visibleModules(catalogKeys).filter(module => !named.has(module.id)).map(module => ({
        id: `module:${module.id}`, group: "modules" as const, label: translate(`modules.${module.id}.name`),
        icon: createElement(Icon, { icon: module.icon }), run: () => open(moduleHref(accountId, module)),
    }))
}

type LegacyContext = { params: Params; rest: URLSearchParams; account: string | null }
export type LegacyRoute = { pattern: string; to: (context: LegacyContext) => string | null }

const withQuery = (path: string, query: URLSearchParams) => (query.size ? `${path}?${query}` : path)

function legacyModule({ params, rest }: LegacyContext) {
    const moved = params.id ? MODULE_REDIRECTS[params.id] : undefined
    const query = new URLSearchParams(rest)
    if (moved?.tab) query.set("tab", moved.tab)
    const id = moved?.module ?? params.id
    if (id === "account-settings") return "/settings"
    const named = MODULES.find(candidate => candidate.id === id)
    // A tab naming a plugin that moved to another module since leads to that module.
    const module = (named && moduleOfPlugin(query.get("tab") ?? "")) ?? named
    if (!module) return ""
    if (module.id === "shops") return modulePath(module, query.get("tab") ?? undefined)
    const place = placeOfModule(module)
    return place ? withQuery(pagePath(place.page, place.tab), query) : ""
}

function legacyAccount({ rest }: LegacyContext) {
    const plugin = rest.get("plugin") ?? ""
    if (rest.get("tab") === "account-settings" || ACCOUNT_SETTINGS_PLUGINS.includes(plugin)) return "/settings"
    const module = moduleOfPlugin(plugin)
    return module ? modulePath(module, plugin) : ""
}

export const LEGACY_ROUTES: readonly LegacyRoute[] = [
    { pattern: "/", to: context => context.account === null ? null : legacyAccount(context) },
    { pattern: "/automation", to: () => "/offense" },
    { pattern: "/m/:id", to: legacyModule },
    { pattern: "/logs", to: ({ rest }) => withQuery("/logs", rest) },
    { pattern: "/trackers", to: () => "/trackers" },
]

export function resolveLegacy(pathname: string, search: string, lastAccount: string | null): string | null {
    const query = new URLSearchParams(search)
    for (const route of LEGACY_ROUTES) {
        const match = matchPath({ path: route.pattern, end: true }, pathname)
        if (!match) continue
        const rest = new URLSearchParams(query)
        const account = rest.get("account")
        rest.delete("account")
        const tail = route.to({ params: match.params, rest, account })
        if (tail === null) return null
        const id = account ?? lastAccount
        return id ? `/a/${id}${tail}` : "/"
    }
    return null
}
