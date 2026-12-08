import { createElement } from "react"
import { BarChartOutlined, CrownOutlined, ControlOutlined, ProfileOutlined, SettingOutlined, TeamOutlined } from "@ant-design/icons"
import { MODULES, MODULE_REDIRECTS, type ModuleDef } from "@gge/contracts"
import { Icon, type CommandItem, type NavItem } from "@gge/ui"

export const PAGES = { accounts: "/", automation: "/automation", logs: "/logs", plan: "/plan", settings: "/settings", trackers: "/trackers" } as const
export type PageKey = keyof typeof PAGES

export const moduleKey = (id: string) => `m:${id}`
export const moduleIdOf = (key: string) => key.startsWith("m:") ? key.slice(2) : null

/** The address a sidebar key leads to. */
export const pathOf = (key: string) => {
    const id = moduleIdOf(key)
    return id ? `/m/${id}` : PAGES[key as PageKey]
}

/** Where a module page that was merged into another now lives, on the tab of its plugin, with the rest of the address kept. Null for any other id. */
export function movedModulePath(id: string | undefined, search: URLSearchParams): string | null {
    const moved = id ? MODULE_REDIRECTS[id] : undefined
    if (!moved) return null
    const next = new URLSearchParams(search)
    if (moved.tab) next.set("tab", moved.tab)
    const query = next.toString()
    return `/m/${moved.module}${query ? `?${query}` : ""}`
}

type Translate = (key: string) => string
type Labels = { client: Translate; common: Translate }

const SCREENS = MODULES.filter(module => module.page)

export const navKeyOfModule = (module: ModuleDef): string => module.page ? moduleKey(module.id) : "automation"

export const visibleModules = (catalogKeys: ReadonlySet<string>): ModuleDef[] =>
    MODULES.filter(module => !module.devOnly || module.plugins.some(key => catalogKeys.has(key)))

export function moduleCommands(client: Translate, catalogKeys: ReadonlySet<string>, open: (path: string) => void): CommandItem[] {
    return visibleModules(catalogKeys).filter(module => !module.page).map(module => ({
        id: `module:${module.id}`, group: "modules" as const, label: client(`modules.${module.id}.name`),
        icon: createElement(Icon, { icon: module.icon }), run: () => open(`/m/${module.id}`),
    }))
}

export function buildNav({ client, common }: Labels, planVisible: boolean): NavItem[] {
    const page = (key: PageKey, label: string, icon: typeof TeamOutlined): NavItem => ({ key, label, icon: createElement(icon), href: PAGES[key] })
    const screen = (module: ModuleDef): NavItem => ({ key: moduleKey(module.id), label: client(`modules.${module.id}.name`), href: `/m/${module.id}`, icon: createElement(Icon, { icon: module.icon }) })
    const [liveView, liveMap, presets] = SCREENS.map(screen)
    return [
        {
            key: "group:operations", label: client("nav.groupOperations"),
            children: [
                page("accounts", client("nav.overview"), TeamOutlined), page("automation", client("nav.automation"), ControlOutlined),
                liveView!, liveMap!, presets!,
                page("trackers", client("nav.trackers"), BarChartOutlined), page("logs", client("nav.logs"), ProfileOutlined),
            ],
        },
        {
            key: "group:system", label: client("nav.groupSystem"),
            children: [...planVisible ? [page("plan", client("nav.plan"), CrownOutlined)] : [], page("settings", common("nav.settings"), SettingOutlined)],
        },
    ]
}
