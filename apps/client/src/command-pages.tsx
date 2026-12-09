import { Tabs } from "antd"
import type { ComponentType } from "react"
import { useTranslation } from "react-i18next"
import { Outlet, Route, useLocation } from "react-router"
import { MODULES, StoreShopId } from "@gge/contracts"
import { ModulePanelRoute } from "./components/ModulePanel.tsx"
import { useGuardedNavigate } from "./components/Shell.tsx"
import { useCurrentAccount } from "./current-account.tsx"
import { COMMAND_PAGES, commandHref, labelText, type PageDef } from "./nav.ts"
import { Automation } from "./pages/Automation.tsx"
import { BeyondTheHorizon } from "./pages/EventWorlds.tsx"
import { LiveCastles, LiveDefence, LiveMarches } from "./pages/LiveView.tsx"
import { LiveMap } from "./pages/LiveMap.tsx"
import { Logs } from "./pages/Logs.tsx"
import { ModuleView } from "./pages/Module.tsx"
import { AccountSettingsTab, RunHistoryTab, ScheduleTab } from "./pages/SystemSettings.tsx"
import { StoreShopPage } from "./store/StoreShopPage.tsx"
import { Trackers } from "./pages/Trackers.tsx"
import { VirtualPresets } from "./pages/VirtualPresets.tsx"

const moduleBody = (id: string): ComponentType => function ModuleTab() { return <ModuleView module={MODULES.find(module => module.id === id)!} /> }

const storeBody = (shop: StoreShopId): ComponentType => function StoreTab() { return <StoreShopPage shop={shop} /> }

export const PAGE_BODIES: Record<string, ComponentType | Record<string, ComponentType>> = {
    live: { castles: LiveCastles, marches: LiveMarches, defence: LiveDefence, map: LiveMap },
    automation: Automation,
    store: Object.fromEntries(StoreShopId.options.map(shop => [shop, storeBody(shop)])),
    presets: VirtualPresets,
    discord: { attacks: moduleBody("discord-attacks"), events: moduleBody("discord-events") },
    "event-worlds": { "beyond-the-horizon": BeyondTheHorizon },
    trackers: Trackers,
    logs: { lines: Logs, runs: RunHistoryTab },
    settings: { account: AccountSettingsTab, schedule: ScheduleTab },
}

function PageFrame({ page }: { page: PageDef & Required<Pick<PageDef, "tabs">> }) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const account = useCurrentAccount()
    const navigate = useGuardedNavigate()
    const segment = useLocation().pathname.split("/")[4]
    const active = page.tabs.find(tab => tab.key === segment) ?? page.tabs[0]
    return (
        <Tabs className="gge-page-tabs" activeKey={active.key}
            items={page.tabs.map(tab => ({ key: tab.key, label: labelText({ client: t, common: tc }, tab.label), children: tab === active ? <Outlet /> : null }))}
            onChange={key => navigate(commandHref(account.id, page, page.tabs.find(tab => tab.key === key)))} />
    )
}

export function commandRoutes() {
    return COMMAND_PAGES.map(page => {
        const body = PAGE_BODIES[page.key]!
        if (!page.tabs) {
            const Page = body as ComponentType
            return (
                <Route key={page.key} path={page.key} element={<Page />}>
                    {/* A module's settings open as a panel over the page, which stays where it is. */}
                    {page.key === "automation" && <Route path=":module" element={<ModulePanelRoute />} />}
                </Route>
            )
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
}
