import { Tabs } from "antd"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { Outlet, useLocation } from "react-router"
import { useMe } from "../auth.tsx"
import { lastAccountId } from "../current-account.tsx"
import { CENTER_TABS, centerTabOf, centerTabs, labelText } from "../nav.ts"
import { usePlanVisible } from "../use-billing.ts"
import { Shell, useGuardedNavigate } from "./Shell.tsx"
import "./command-center.css"

function CenterTabs({ active }: { active: string }) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const navigate = useGuardedNavigate()
    const planVisible = usePlanVisible()
    const tabs = centerTabs(planVisible)
    return (
        <Tabs className="gge-center-tabs" activeKey={active} aria-label={t("accountCenter.title")}
            items={tabs.map(tab => ({ key: tab.key, label: labelText({ client: t, common: tc }, tab.label), icon: tab.icon }))}
            onChange={key => navigate(CENTER_TABS.find(tab => tab.key === key)!.path)} />
    )
}

export function AccountCenterLayout() {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const me = useMe()
    const { pathname } = useLocation()
    const planVisible = usePlanVisible()
    const active = centerTabOf(pathname)
    const pages = useMemo(() => centerTabs(planVisible).map(tab => ({ key: tab.key, label: labelText({ client: t, common: tc }, tab.label), icon: tab.icon, path: tab.path })), [planVisible, t, tc])
    if (!me.data) return <Outlet />
    return (
        <Shell scope="accounts" nav={[]} activeKey={active} pathOf={() => "/"} title={t("accountCenter.title")} subheader={<CenterTabs active={active} />}
            pages={pages} moduleAccountId={lastAccountId() ?? undefined}>
            <Outlet />
        </Shell>
    )
}
