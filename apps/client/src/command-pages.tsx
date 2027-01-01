import { useQuery } from "@tanstack/react-query"
import { Tabs, Tag } from "antd"
import { useMemo, type ComponentType } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, Outlet, Route, useLocation, useParams } from "react-router"
import { MODULES, StoreShopId, moduleOfPlugin, type ModuleDef } from "@gge/contracts"
import { orpc } from "./api.ts"
import { cardOf, dotOf } from "./automation-model.ts"
import { useGuardedNavigate } from "./components/Shell.tsx"
import { useCurrentAccount } from "./current-account.tsx"
import { COMMAND_PAGES, commandHref, labelText, moduleHref, type PageDef, type TabDef } from "./nav.ts"
import { pluginFormValues } from "./plugin-values.ts"
import { BeyondTheHorizon, JadeDesert, OuterRealms } from "./pages/EventWorlds.tsx"
import { LiveCastles, LiveDefence, LiveMarches } from "./pages/LiveView.tsx"
import { LiveMap } from "./pages/LiveMap.tsx"
import { Logs } from "./pages/Logs.tsx"
import { ModuleView } from "./pages/Module.tsx"
import { RunningPlugins } from "./pages/RunningPlugins.tsx"
import { AccountSettingsTab, RunHistoryTab, ScheduleTab } from "./pages/SystemSettings.tsx"
import { StoreShopPage } from "./store/StoreShopPage.tsx"
import { Trackers } from "./pages/Trackers.tsx"
import { VirtualPresets } from "./pages/VirtualPresets.tsx"

const moduleOf = (id: string) => MODULES.find(module => module.id === id)!

const moduleBody = (id: string): ComponentType => function ModuleTab() { return <ModuleView module={moduleOf(id)} /> }

const storeBody = (shop: StoreShopId): ComponentType => function StoreTab() { return <StoreShopPage shop={shop} /> }

export const PAGE_BODIES: Record<string, ComponentType | Record<string, ComponentType>> = {
    live: { castles: LiveCastles, marches: LiveMarches, defence: LiveDefence, map: LiveMap },
    ...Object.fromEntries(COMMAND_PAGES.filter(page => page.moduleGroup).map(page => [page.key, Object.fromEntries(page.tabs!.map(tab => [tab.key, moduleBody(tab.module!)]))])),
    store: Object.fromEntries(StoreShopId.options.map(shop => [shop, storeBody(shop)])),
    running: RunningPlugins,
    presets: VirtualPresets,
    discord: { attacks: moduleBody("discord-attacks"), events: moduleBody("discord-events") },
    "event-worlds": { "beyond-the-horizon": BeyondTheHorizon, "jade-desert": JadeDesert, "outer-realms": OuterRealms },
    trackers: Trackers,
    logs: { lines: Logs, runs: RunHistoryTab },
    settings: { account: AccountSettingsTab, schedule: ScheduleTab, "dev-preview": moduleBody("dev-preview") },
}

const PROBLEMS_REFRESH_MS = 30_000

function useVisibleTabs(page: PageDef & Required<Pick<PageDef, "tabs">>) {
    const account = useCurrentAccount()
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const botRunning = account.status?.actualState === "running"
    const problems = useQuery({
        ...orpc.accounts.problems.queryOptions({ input: { id: account.id } }),
        refetchInterval: botRunning ? PROBLEMS_REFRESH_MS : false,
    })
    const problemPlugins = useMemo(() => new Set(problems.data?.map(problem => problem.plugin)), [problems.data])
    const values = useMemo(() => pluginFormValues(catalog.data ?? [], account.plugins), [catalog.data, account.plugins])
    const hidden = (module: ModuleDef | undefined) => Boolean(page.moduleGroup && module?.plugins.length && catalog.data && !module.plugins.some(key => catalog.data.some(entry => entry.key === key && !entry.hidden)))
    return page.tabs.flatMap(tab => {
        const module = tab.module ? MODULES.find(candidate => candidate.id === tab.module) : undefined
        if (hidden(module) || module?.devOnly && !catalog.data) return []
        const card = module && catalog.data ? cardOf(module, { catalog: catalog.data, values, states: botRunning ? account.status?.pluginStates : undefined, botRunning, problems: problemPlugins }) : null
        return [{ tab, dot: dotOf(card) }]
    })
}

function TabLabel({ tab, dot, name }: { tab: TabDef; dot: "attention" | "on" | null; name: string }) {
    const { t } = useTranslation("client")
    return (
        <span className="gge-tab-label">
            {name}
            {dot && <span className="gge-tab-dot" data-state={dot} role="img" aria-label={t(dot === "on" ? "automation.tab.on" : "automation.card.problem")} />}
            {tab.soon && <Tag className="gge-tab-soon">{t("modules.soonTag")}</Tag>}
        </span>
    )
}

function PageFrame({ page }: { page: PageDef & Required<Pick<PageDef, "tabs">> }) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const account = useCurrentAccount()
    const navigate = useGuardedNavigate()
    const segment = useLocation().pathname.split("/")[4]
    const visible = useVisibleTabs(page)
    const active = visible.find(({ tab }) => tab.key === segment)?.tab ?? visible[0]?.tab ?? page.tabs[0]
    if (visible.length <= 1 && page.moduleGroup) return <Outlet />
    return (
        <Tabs className="gge-page-tabs" activeKey={active.key}
            items={visible.map(({ tab, dot }) => ({
                key: tab.key, label: <TabLabel tab={tab} dot={dot} name={labelText({ client: t, common: tc }, tab.label)} />, children: tab === active ? <Outlet /> : null,
            }))}
            onChange={key => navigate(commandHref(account.id, page, page.tabs.find(tab => tab.key === key)))} />
    )
}

function AutomationRedirect() {
    const { module: id } = useParams()
    const { search } = useLocation()
    const account = useCurrentAccount()
    const plugin = new URLSearchParams(search).get("tab") ?? undefined
    const named = MODULES.find(candidate => candidate.id === id)
    // A tab naming a plugin that moved to another module since leads to that module.
    const module = (named && plugin && moduleOfPlugin(plugin)) || named
    return <Navigate to={module ? moduleHref(account.id, module, plugin) : commandHref(account.id, COMMAND_PAGES.find(page => page.moduleGroup))} replace />
}

export function commandRoutes() {
    const pages = COMMAND_PAGES.map(page => {
        const body = PAGE_BODIES[page.key]!
        if (!page.tabs) {
            const Page = body as ComponentType
            return <Route key={page.key} path={page.key} element={<Page />} />
        }
        return (
            <Route key={page.key} path={page.key} element={<PageFrame page={{ ...page, tabs: page.tabs }} />}>
                {page.tabs.map((tab, index) => {
                    const Tab = (body as Record<string, ComponentType>)[tab.key]!
                    return index === 0 ? <Route key={tab.key} index element={<Tab />} /> : <Route key={tab.key} path={tab.key} element={<Tab />} />
                })}
            </Route>
        )
    })
    return [
        ...pages,
        <Route key="automation" path="automation" element={<AutomationRedirect />} />,
        <Route key="automation-module" path="automation/:module" element={<AutomationRedirect />} />,
    ]
}
