import { CaretDownOutlined, AppstoreOutlined } from "@ant-design/icons"
import { useQuery } from "@tanstack/react-query"
import { Button, Grid, Layout, Select, Tabs, Tooltip, type MenuProps } from "antd"
import { useMemo, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link, useLocation } from "react-router"
import type { PublicAccount } from "@gge/contracts"
import { Crest, ErrorBoundary, useHeaderTools, weekdayTime } from "@gge/ui"
import { orpc } from "../api.ts"
import { useMe, useSaveLocale } from "../auth.tsx"
import { lastAccountId } from "../current-account.tsx"
import { CENTER_TABS, centerTabOf, centerTabs, labelText } from "../nav.ts"
import { useLicencesVisible } from "../use-billing.ts"
import { AlertBanners } from "./AlertBanners.tsx"
import { LegalLinks } from "./Legal.tsx"
import { NotificationBell } from "./NotificationBell.tsx"
import { ConnectionStatus, GuardedNavigate, useShellCommands, useShellNavigate, useSignOut, type ShellPage } from "./Shell.tsx"
import "./command-center.css"

function useStatusText() {
    const { t } = useTranslation("ui")
    return (account: PublicAccount) => account.sleepingUntil
        ? t("status.sleepingUntil", { time: weekdayTime(account.sleepingUntil) })
        : t(`status.${account.status?.actualState ?? "stopped"}`)
}

export function AccountCenterShell({ children }: { children: ReactNode }) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const screens = Grid.useBreakpoint()
    const phone = !screens.md
    const wide = !!screens.xl
    const me = useMe()
    const navigate = useShellNavigate()
    const saveLocale = useSaveLocale()
    const signOut = useSignOut()
    const { pathname, key: locationKey } = useLocation()
    const licencesVisible = useLicencesVisible()
    const active = centerTabOf(pathname)
    const statusText = useStatusText()
    const accounts = useQuery(orpc.accounts.list.queryOptions())
    const servers = useQuery(orpc.servers.list.queryOptions())
    const list = accounts.data ?? []
    const last = lastAccountId()
    const lastOpen = list.find(account => account.id === last)
    const pages = useMemo<ShellPage[]>(() => centerTabs(licencesVisible).map(tab => ({ key: tab.key, label: labelText({ client: t, common: tc }, tab.label), icon: tab.icon, path: tab.path })), [licencesVisible, t, tc])
    const commands = useShellCommands(navigate, pages, last ?? undefined)
    const serverLabel = new Map(servers.data?.map(s => [s.id, s.label]))
    const option = (account: PublicAccount) => `${account.name} · ${statusText(account)}`
    const openLast = () => { if (lastOpen) navigate(`/a/${lastOpen.id}`) }
    const accountMenu: NonNullable<MenuProps["items"]> = phone ? [
        { key: "command-center", icon: <AppstoreOutlined />, label: t("accountCenter.commandCenter"), disabled: !lastOpen, onClick: openLast },
        ...(list.length ? [{ key: "switch", label: t("commandCenter.switchAccount"), children: list.map(account => ({
            key: `open:${account.id}`, label: `${account.name} · ${serverLabel.get(account.serverId) ?? account.serverId} · ${statusText(account)}`, onClick: () => navigate(`/a/${account.id}`),
        })) }] : []),
    ] : []
    const tools = useHeaderTools({ commands, username: me.data?.username ?? "", onLogout: signOut, accountMenu, onLanguageChange: saveLocale, search: wide ? "full" : "icon", compact: !wide })
    const tabs = (
        <Tabs className="gge-center-tabs" activeKey={active} aria-label={t("accountCenter.title")}
            items={pages.map(page => ({ key: page.key, label: page.label, icon: page.icon }))}
            onChange={key => navigate(CENTER_TABS.find(tab => tab.key === key)!.path)} />
    )
    const commandCenter = (
        <Tooltip title={lastOpen ? undefined : t("accountCenter.commandCenterNone")}>
            <span className="gge-center-command">
                <Button icon={<AppstoreOutlined />} disabled={!lastOpen} onClick={openLast} aria-label={wide ? undefined : t("accountCenter.commandCenter")}>{wide ? t("accountCenter.commandCenter") : null}</Button>
            </span>
        </Tooltip>
    )
    const switcher = (
        <Select className="gge-center-switch" value={lastOpen?.id} placeholder={t("commandCenter.switchAccount")} aria-label={t("commandCenter.switchAccount")}
            popupMatchSelectWidth={false} suffixIcon={<CaretDownOutlined />} onChange={id => navigate(`/a/${id}`)}
            options={list.map(account => ({ value: account.id, label: option(account) }))} />
    )
    return (
        <GuardedNavigate.Provider value={navigate}>
            <Layout className="gge-center" style={{ minHeight: "100dvh" }}>
                <Layout.Header className="gge-center-header">
                    <Link to="/" className="gge-center-brand">
                        <Crest size={28} />
                        <span className="gge-center-brand-text">
                            <span className="gge-display gge-center-brand-name">NeiseBot</span>
                            <span className="gge-center-brand-sub">{t("accountCenter.title")}</span>
                        </span>
                    </Link>
                    {!phone && tabs}
                    <div className="gge-center-tools">
                        <ErrorBoundary inline resetKey={active}><ConnectionStatus /></ErrorBoundary>
                        {!phone && commandCenter}
                        {!phone && switcher}
                        {!phone && <span className="gge-header-rule" aria-hidden />}
                        {tools.search}
                        <NotificationBell />
                        {tools.account}
                    </div>
                </Layout.Header>
                {phone && <div className="gge-center-tabs-row">{tabs}</div>}
                <AlertBanners scope="accounts" />
                <Layout.Content className="gge-content" style={{ padding: phone ? 12 : 24, paddingBottom: 96, maxWidth: 1400, width: "100%", margin: "0 auto" }}>
                    <ErrorBoundary resetKey={locationKey}>{children}</ErrorBoundary>
                    <footer style={{ marginTop: 40 }}><LegalLinks /></footer>
                </Layout.Content>
                {tools.palette}
            </Layout>
        </GuardedNavigate.Provider>
    )
}
