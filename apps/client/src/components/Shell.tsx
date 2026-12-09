import { InfoCircleOutlined, SettingOutlined, SyncOutlined, UserOutlined } from "@ant-design/icons"
import { moduleOfPlugin } from "@gge/contracts"
import { App, Grid, Tag } from "antd"
import { useQuery } from "@tanstack/react-query"
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { useLocation, useNavigate } from "react-router"
import { CampaignLayout, ErrorBoundary, type CommandItem, type NavItem } from "@gge/ui"
import { orpc } from "../api.ts"
import { useLogout, useMe, useSaveLocale } from "../auth.tsx"
import { moduleCommands, moduleHref } from "../nav.ts"
import type { BannerScope } from "../alert-banners.ts"
import { pendingCode } from "../plan-model.ts"
import { useRealtimeState } from "../realtime.ts"
import { hasUnsaved, setUnsaved } from "../unsaved.ts"
import { AlertBanners } from "./AlertBanners.tsx"
import { NotificationBell } from "./NotificationBell.tsx"

type Go = (to: string, options?: { replace?: boolean }) => void
const GuardedNavigate = createContext<Go>(() => {})

export const useGuardedNavigate = () => useContext(GuardedNavigate)

export function Shell({ scope, nav, activeKey, pathOf, title, extra, subheader, pages = [], moduleAccountId, children }: {
    scope: BannerScope
    nav: NavItem[]
    activeKey: string
    pathOf: (key: string) => string
    title: ReactNode
    extra?: ReactNode
    subheader?: ReactNode
    pages?: { key: string; label: string; icon: ReactNode; path: string }[]
    moduleAccountId?: string
    children: ReactNode
}) {
    const routerNavigate = useNavigate()
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const { t: tb } = useTranslation("bot")
    const { modal } = App.useApp()
    const navigate = useCallback<Go>((to, options) => {
        if (!hasUnsaved()) return void routerNavigate(to, options)
        modal.confirm({
            title: t("drawer.discardTitle"), content: t("drawer.discardBody"), okText: t("drawer.discard"), okButtonProps: { danger: true }, cancelText: t("drawer.keepEditing"),
            onOk: () => { setUnsaved(false); void routerNavigate(to, options) },
        })
    }, [routerNavigate, modal, t])
    const me = useMe()
    const logout = useLogout()
    const saveLocale = useSaveLocale()
    const verified = !!me.data?.emailVerified
    const { pathname, key: locationKey } = useLocation()
    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), enabled: verified })
    const servers = useQuery({ ...orpc.servers.list.queryOptions(), enabled: verified })
    const catalog = useQuery({ ...orpc.plugins.catalog.queryOptions(), enabled: verified })
    const commands = useMemo<CommandItem[]>(() => {
        const serverLabel = new Map(servers.data?.map(s => [s.id, s.label]))
        const configurable = catalog.data?.filter(entry => entry.options.length > 0 && moduleOfPlugin(entry.key)) ?? []
        const modules = moduleAccountId ? moduleCommands(t, new Set(catalog.data?.map(entry => entry.key)), moduleAccountId, navigate) : []
        return [...pages.map(page => ({ id: `page:${page.key}`, group: "pages" as const, label: page.label, icon: page.icon, run: () => navigate(page.path) })), ...modules, ...(accounts.data ?? []).flatMap(account => [
            {
                id: `account:${account.id}`, group: "accounts" as const, label: account.name, hint: serverLabel.get(account.serverId), icon: <UserOutlined />,
                keywords: [t("palette.accountKeyword")], run: () => navigate(`/a/${account.id}`),
            },
            ...configurable.map(entry => {
                const label = tb(entry.key, { defaultValue: entry.key })
                return {
                    id: `plugin:${account.id}:${entry.key}`, group: "plugins" as const, label, hint: account.name, icon: <SettingOutlined />,
                    keywords: [entry.key, t("palette.pluginKeyword")], run: () => navigate(moduleHref(account.id, moduleOfPlugin(entry.key)!, entry.key)),
                }
            }),
        ])]
    }, [accounts.data, servers.data, catalog.data, pages, moduleAccountId, tb, t, navigate])
    useEffect(() => {
        if (verified && pathname !== "/redeem" && pendingCode())
            navigate("/redeem", { replace: true })
    }, [verified, pathname, navigate])
    async function signOut() {
        await logout.mutateAsync({})
        void routerNavigate("/login", { replace: true })
    }
    return (
        <GuardedNavigate.Provider value={navigate}>
            <CampaignLayout
                product="GGE Command"
                nav={nav}
                activeKey={activeKey}
                onNavigate={key => navigate(pathOf(key))}
                title={title}
                subheader={subheader}
                banners={<AlertBanners scope={scope} />}
                username={me.data?.username ?? ""}
                onLogout={signOut}
                onLanguageChange={saveLocale}
                commands={commands}
                accountMenu={[{ key: "settings", icon: <SettingOutlined />, label: tc("nav.settings"), onClick: () => navigate("/settings") },
                    { key: "credits", icon: <InfoCircleOutlined />, label: t("credits.link"), onClick: () => navigate("/credits") }]}
                extra={<><Extra>{extra}</Extra><NotificationBell /></>}>
                <ErrorBoundary resetKey={locationKey}>{children}</ErrorBoundary>
            </CampaignLayout>
        </GuardedNavigate.Provider>
    )
}

function Extra({ children }: { children: ReactNode }) {
    const { t } = useTranslation("client")
    const phone = !Grid.useBreakpoint().md
    const reconnecting = useRealtimeState() === "polling"
    return (
        <>
            {/* Always in the page, so a screen reader announces the text when it appears. */}
            <span role="status">
                {reconnecting && (
                    <Tag color="warning" icon={<SyncOutlined spin />} style={{ margin: 0 }} aria-label={t("layout.reconnectingLabel")}>
                        {phone ? null : t("layout.reconnecting")}
                    </Tag>
                )}
            </span>
            {children}
        </>
    )
}
