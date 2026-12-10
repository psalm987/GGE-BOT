import { Grid, Select } from "antd"
import { useQuery } from "@tanstack/react-query"
import { Fragment, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { Outlet, useLocation } from "react-router"
import { SigilStatus } from "@gge/ui"
import { orpc } from "../api.ts"
import { dailyAttackCap } from "../command-center.ts"
import { CurrentAccount, useCurrentAccount } from "../current-account.tsx"
import { buildNav, labelText, navPath, pageOf } from "../nav.ts"
import { Shell, useGuardedNavigate } from "./Shell.tsx"
import { StartStop } from "./StartStop.tsx"
import "../pages/module.css"
import "./command-center.css"

function AccountContext() {
    const { t, i18n } = useTranslation("client")
    const account = useCurrentAccount()
    const navigate = useGuardedNavigate()
    const { pathname } = useLocation()
    const accounts = useQuery(orpc.accounts.list.queryOptions())
    const servers = useQuery(orpc.servers.list.queryOptions())
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const serverLabel = new Map(servers.data?.map(s => [s.id, s.label]))
    const number = new Intl.NumberFormat(i18n.language)
    const done = account.status?.resources?.attackDailyCount ?? null
    const cap = catalog.data ? dailyAttackCap(account, catalog.data) : null
    const attacks = done === null ? "—" : number.format(done)
    return (
        <div className="gge-account-bar">
            <Select className="gge-account-switch" value={account.id} aria-label={t("commandCenter.switchAccount")} popupMatchSelectWidth={false}
                onChange={id => navigate(pathname.replace(`/a/${account.id}`, `/a/${id}`))}
                options={(accounts.data ?? [account]).map(a => ({ value: a.id, label: `${a.name} · ${serverLabel.get(a.serverId) ?? a.serverId}${a.externalEvent ? ` · ${t("module.event")}` : ""}` }))} />
            {account.entitled && <SigilStatus state={account.status?.actualState} detail={account.status?.lastError} sleepingUntil={account.sleepingUntil} />}
            <span className="gge-account-attacks">{cap === null ? t("commandCenter.attacksNoCap", { done: attacks }) : t("commandCenter.attacks", { done: attacks, cap: number.format(cap) })}</span>
        </div>
    )
}

function AccountAction() {
    return <span className="gge-account-action"><StartStop account={useCurrentAccount()} /></span>
}

function CommandCenterShell() {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const account = useCurrentAccount()
    const phone = !Grid.useBreakpoint().md
    const { pathname } = useLocation()
    const pageKey = pathname.split("/")[3] ?? ""
    const nav = useMemo(() => buildNav(account.id, { client: t, common: tc }), [account.id, t, tc])
    const page = pageOf(pageKey)
    const title = page ? labelText({ client: t, common: tc }, page.label) : ""
    const description = page?.description ? labelText({ client: t, common: tc }, page.description) : null
    return (
        <Shell scope="account" nav={nav} activeKey={pageKey} pathOf={key => navPath(account.id, key)} title={null} moduleAccountId={account.id}
            {...phone
                ? { subheader: <div className="gge-account-strip"><AccountContext /><AccountAction /></div> }
                : { context: <AccountContext />, extra: <AccountAction /> }}>
            <Fragment key={account.id}>
                <div className="gge-page-head">
                    <div className="gge-page-head-text">
                        <h1 className="gge-display gge-page-title">{title}</h1>
                        {description && <p className="gge-module-intro">{description}</p>}
                    </div>
                </div>
                <Outlet />
            </Fragment>
        </Shell>
    )
}

export function CommandCenterLayout() {
    return <CurrentAccount><CommandCenterShell /></CurrentAccount>
}
