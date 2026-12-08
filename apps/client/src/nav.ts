import { createElement } from "react"
import { BarChartOutlined, CrownOutlined, ControlOutlined, ProfileOutlined, SettingOutlined, TeamOutlined } from "@ant-design/icons"
import { MODULES, MODULE_GROUPS, MODULE_REDIRECTS, type ModuleGroup } from "@gge/contracts"
import { Icon, type NavItem } from "@gge/ui"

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

/** The sidebar: one group per module group, in the registry's order, with the app's own pages placed among them. */
export function buildNav({ client, common }: Labels, planVisible: boolean, catalogKeys: ReadonlySet<string>): NavItem[] {
    const page = (key: PageKey, label: string, icon: typeof TeamOutlined): NavItem => ({ key, label, icon: createElement(icon), href: PAGES[key] })
    const extras: Partial<Record<ModuleGroup, { first?: NavItem[]; last?: NavItem[] }>> = {
        overview: { first: [page("accounts", client("nav.overview"), TeamOutlined), page("automation", client("nav.automation"), ControlOutlined)], last: [page("logs", client("nav.logs"), ProfileOutlined)] },
        utility: { first: [page("trackers", client("nav.trackers"), BarChartOutlined)] },
        settings: { last: [...planVisible ? [page("plan", client("nav.plan"), CrownOutlined)] : [], page("settings", common("nav.settings"), SettingOutlined)] },
    }
    return MODULE_GROUPS.flatMap((group): NavItem[] => [
        {
            key: `group:${group}`,
            label: client(`modules.group.${group}`),
            children: [
                ...extras[group]?.first ?? [],
                ...MODULES.filter(module => module.group === group && (!module.devOnly || module.plugins.some(key => catalogKeys.has(key)))).map((module): NavItem => ({
                    key: moduleKey(module.id), label: client(`modules.${module.id}.name`), href: `/m/${module.id}`,
                    icon: createElement(Icon, { icon: module.icon }), ...module.status === "soon" && { tag: client("modules.soonTag") },
                })),
                ...extras[group]?.last ?? [],
            ],
        },
    ])
}
