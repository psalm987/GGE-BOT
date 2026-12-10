import { MenuOutlined } from "@ant-design/icons"
import { Button, ConfigProvider, Drawer, Grid, Layout, Menu, Typography, type MenuProps } from "antd"
import { useContext, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { type CommandItem } from "./CommandPalette.tsx"
import { Crest } from "./Crest.tsx"
import { ErrorBoundary } from "./ErrorBoundary.tsx"
import { GroupedNav } from "./GroupedNav.tsx"
import { useHeaderTools } from "./HeaderTools.tsx"
import { type Preference } from "./i18n/store.ts"
import { palette } from "./palette.ts"

/**
 * A page link. With `children` it is a collapsible group instead. A sidebar with a group or with any `href` shows real links;
 * one with neither is the plain menu. `tag` is a small word after the label, such as "Soon". An empty `nav` leaves the sidebar out.
 */
export type NavItem = { key: string; label: string; icon?: ReactNode; href?: string; tag?: string; children?: NavItem[] }

function Brand({ product, tagline }: { product: string; tagline?: string }) {
    return (
        <span className="gge-brand">
            <span className="gge-display gge-brand-name">{product}</span>
            {tagline && <span className="gge-brand-tagline">{tagline}</span>}
        </span>
    )
}

/**
 * The war-table shell: a sider with the crest and labelled navigation, a top
 * bar with the page title and the user's banner. The sider collapses to icons
 * below 992px and becomes a drawer on a phone.
 */
export function CampaignLayout({ product, tagline, nav, activeKey, onNavigate, title, context, extra, alerts, subheader, banners, username, onLogout, accountMenu = [], onLanguageChange, commands = [], children }: {
    product: string
    /** A small line under the product name in the sidebar and its drawer. */
    tagline?: string
    nav: NavItem[]
    activeKey: string
    onNavigate: (key: string) => void
    title: ReactNode
    /** What the page is about, at the start of the header in place of a title, such as the open account. */
    context?: ReactNode
    /** Actions before the tools, set off from them by a rule. */
    extra?: ReactNode
    /** The notifications bell, between search and the theme. */
    alerts?: ReactNode
    /** A row of tabs or a context bar between the header and the page, for a shell that has no sidebar or needs more than the header holds. */
    subheader?: ReactNode
    /** Notices for the whole app, between the header and the page, such as an AlertStack. */
    banners?: ReactNode
    username: string
    onLogout: () => void
    /** Extra entries above "Sign out" in the account menu. */
    accountMenu?: NonNullable<MenuProps["items"]>
    /** Fires after the user picks a language in the header, for apps that also save it to the account. */
    onLanguageChange?: (preference: Preference) => void
    /** What the command palette can do besides the pages, languages and signing out, such as opening an account. */
    commands?: CommandItem[]
    children: ReactNode
}) {
    const { t } = useTranslation("ui")
    const [collapsed, setCollapsed] = useState(false)
    const screens = Grid.useBreakpoint()
    const phone = !screens.md
    const [drawerOpen, setDrawerOpen] = useState(false)
    const { direction } = useContext(ConfigProvider.ConfigContext)
    const grouped = nav.some(item => item.children || item.href)
    const sidebar = nav.length > 0
    const tools = useHeaderTools({ nav, onNavigate, commands, username, onLogout, accountMenu, onLanguageChange, search: phone ? "menu" : screens.xl ? "full" : "icon", compact: !screens.xl })
    const menu = (compact: boolean, close?: () => void) => grouped
        ? <GroupedNav nav={nav} activeKey={activeKey} compact={compact} onNavigate={key => { onNavigate(key); close?.() }} />
        : <Menu theme="dark" mode="inline" selectedKeys={[activeKey]} onClick={e => { onNavigate(e.key); close?.() }}
            items={nav.map(n => ({ key: n.key, icon: n.icon, label: n.label }))} style={{ borderInlineEnd: 0, marginTop: 8 }} />
    return (
        <Layout style={{ minHeight: "100dvh" }}>
{sidebar && !phone && (
                <Layout.Sider breakpoint="lg" collapsedWidth={64} collapsed={collapsed} onCollapse={setCollapsed} width={232}
                    className={grouped ? "gge-sider-grouped" : undefined}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: collapsed && !phone ? "16px 12px" : "16px 20px", height: 64, flex: "none" }}>
                        <Crest size={28} title={product} />
                        {!collapsed && <Brand product={product} tagline={tagline} />}
                    </div>
                    <hr className="gge-rule" />
                    {menu(collapsed)}
                </Layout.Sider>
            )}
            {sidebar && phone && (
                <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement={direction === "rtl" ? "right" : "left"} size={288}
                    title={<span style={{ display: "flex", alignItems: "center", gap: 10 }}><Crest size={24} /><Brand product={product} tagline={tagline} /></span>}
                    styles={{ body: { padding: 0, display: "flex", flexDirection: "column", background: palette.nav }, header: { background: palette.nav } }}
                    rootClassName="gge-nav-drawer">
                    {menu(false, () => setDrawerOpen(false))}
                </Drawer>
            )}
            <Layout>
                <Layout.Header style={{ display: "flex", alignItems: "center", gap: phone ? 4 : 16, borderBottom: `1px solid ${palette.rule}`, ...(phone && { padding: "0 8px" }) }}>
                    {sidebar && phone && <Button type="text" icon={<MenuOutlined />} aria-label={t("nav.openMenu")} aria-haspopup="dialog" onClick={() => setDrawerOpen(true)} style={{ height: 44, minWidth: 44 }} />}
                    {context
                        ? <div className="gge-header-context"><ErrorBoundary inline resetKey={activeKey}>{context}</ErrorBoundary></div>
                        : <Typography.Title level={3} className="gge-display" ellipsis style={{ margin: 0, flex: 1, minWidth: 0, fontSize: phone ? 17 : 20 }}>{title}</Typography.Title>}
                    <ErrorBoundary inline resetKey={activeKey}>{extra}</ErrorBoundary>
                    {extra && !phone && <span className="gge-header-rule" aria-hidden />}
                    {tools.search}
                    {alerts}
                    {tools.account}
                </Layout.Header>
                {subheader}
                {banners}
                <Layout.Content className="gge-content" style={{ padding: phone ? 12 : 24, maxWidth: 1400, width: "100%", margin: "0 auto" }}>{children}</Layout.Content>
            </Layout>
            {tools.palette}
        </Layout>
    )
}
