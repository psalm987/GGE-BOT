import { CaretRightFilled, DeleteOutlined, PauseOutlined, PlusOutlined } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Grid, Popconfirm, Skeleton, Space, Tooltip, Typography } from "antd"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate, useSearchParams } from "react-router"
import { ACCOUNT_SETTINGS_PLUGINS, moduleOfPlugin, type PublicAccount } from "@gge/contracts"
import { CrestEmpty, messageOf, ParchmentCard } from "@gge/ui"
import { usePlanHint, useSetDesiredState } from "../account-state.ts"
import { orpc, queryClient } from "../api.ts"
import { useMe } from "../auth.tsx"
import { AccountDrawer, type DrawerTab } from "../components/AccountDrawer.tsx"
import { AccountCard } from "../components/AccountCard.tsx"
import { DashboardOverview } from "../components/DashboardOverview.tsx"
import { AppLayout } from "../components/AppLayout.tsx"
import { needsAttention } from "../attention.ts"
import { accountCardModel, twinKey } from "../dashboard-model.ts"
import { pollInterval, useRealtimeState } from "../realtime.ts"

const MOVED_KEY = "gge.movedNoticeSeen"
const movedNoticeSeen = () => { try { return localStorage.getItem(MOVED_KEY) === "1" } catch { return false } }
const rememberMovedNotice = () => { try { localStorage.setItem(MOVED_KEY, "1") } catch { /* it will show again next time */ } }

export function Dashboard() {
    const { message } = App.useApp()
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const phone = !Grid.useBreakpoint().md
    const accounts = useQuery({ ...orpc.accounts.list.queryOptions(), refetchInterval: pollInterval(useRealtimeState()) })
    const servers = useQuery(orpc.servers.list.queryOptions())
    const me = useMe().data
    const [selected, setSelected] = useState<string[]>([])
    const [drawer, setDrawer] = useState<{ open: boolean; account?: PublicAccount; twinOf?: PublicAccount; tab?: DrawerTab }>({ open: false })
    const navigate = useNavigate()
    const [movedSeen, setMovedSeen] = useState(movedNoticeSeen)

    // A notification links here as /?account=<id>. Old links with &plugin=<key> opened that plugin's dialog, which is now the module's page,
    // or the Account settings tab for the plugins that hold the account's own settings. &tab=account-settings opens that tab.
    // "?add" opens the add-account drawer. Each is taken off the URL once used, so closing the drawer or reloading doesn't reopen it.
    const [params, setParams] = useSearchParams()
    const wanted = params.get("account")
    const wantedPlugin = params.get("plugin")
    const wantedTab: DrawerTab = params.get("tab") === "account-settings" || ACCOUNT_SETTINGS_PLUGINS.includes(wantedPlugin ?? "") ? "account-settings" : "overview"
    const wantsAdd = params.has("add")
    useEffect(() => {
        if (wanted && wantedPlugin && wantedTab === "overview") {
            const module = moduleOfPlugin(wantedPlugin)
            if (module) return void navigate(`/m/${module.id}?account=${wanted}`, { replace: true })
        }
        if (wantsAdd) {
            setDrawer({ open: true })
            setParams(current => { current.delete("add"); return current }, { replace: true })
            return
        }
        if (!wanted || !accounts.data)
            return
        const account = accounts.data.find(a => a.id === wanted)
        if (account)
            setDrawer({ open: true, account, tab: wantedTab })
        setParams(current => {
            current.delete("account")
            current.delete("plugin")
            current.delete("tab")
            return current
        }, { replace: true })
    }, [wanted, wantedPlugin, wantedTab, wantsAdd, accounts.data, setParams, navigate])

    const serverLabel = useMemo(() => new Map(servers.data?.map(s => [s.id, s.label])), [servers.data])
    const listKey = orpc.accounts.list.queryKey()

    const setState = useSetDesiredState()
    const remove = useMutation(orpc.accounts.remove.mutationOptions({
        onSuccess: (_, { ids }) => {
            message.success(t("dashboard.removed", { count: ids.length }))
            setSelected([])
            void queryClient.invalidateQueries({ queryKey: listKey })
        },
        onError: error => message.error(messageOf(error)),
    }))

    const list = accounts.data ?? []
    const running = list.filter(a => a.status?.actualState === "running").length
    const counted = list.filter(a => !a.isTwin).length
    const limit = me?.role === "admin" ? undefined : me?.accountLimit
    const atLimit = limit !== undefined && counted >= limit
    const overLimit = list.filter(a => !a.entitled).length
    const planHint = usePlanHint()
    const limitHint = overLimit
        ? t("dashboard.overLimit", { count: overLimit, hint: planHint })
        : atLimit ? t("dashboard.planAllows", { count: limit }) : undefined
    const twinned = new Set(list.filter(a => a.isTwin).map(twinKey))
    const selectedOverLimit = list.some(a => selected.includes(a.id) && !a.entitled)
    const attention = list.filter(needsAttention).length

    return (
        <AppLayout
            activeKey="accounts"
            title={t("dashboard.title")}
            extra={
                <Space>
                    <Tooltip title={limitHint}>
                        <Button type="primary" icon={<PlusOutlined />} aria-label={t("account.add")} disabled={atLimit} onClick={() => setDrawer({ open: true })} className="gge-press" style={phone ? { width: 44, height: 44 } : undefined}>{phone ? null : t("account.add")}</Button>
                    </Tooltip>
                </Space>
            }>
            {!movedSeen && (
                <Alert type="info" showIcon title={t("moved.title")} description={t("moved.body")} style={{ marginBottom: 16 }}
                    action={<Button size="small" onClick={() => { rememberMovedNotice(); setMovedSeen(true) }}>{t("moved.dismiss")}</Button>} />
            )}
            {list.length > 0 && (
                <DashboardOverview accounts={list} counted={counted} limit={limit} online={running} attention={attention} onOpen={account => setDrawer({ open: true, account })} />
            )}

            <ParchmentCard
                title={t("dashboard.roster")}
                extra={selected.length > 0 && (
                    <Space wrap>
                        <Typography.Text type="secondary">{t("dashboard.selected", { count: selected.length })}</Typography.Text>
                        <Tooltip title={selectedOverLimit ? t("dashboard.selectionOverLimit", { hint: planHint }) : undefined}>
                            <Button icon={<CaretRightFilled />} disabled={selectedOverLimit} onClick={() => setState.mutate({ ids: selected, state: "running" })}>{tc("action.start")}</Button>
                        </Tooltip>
                        <Button icon={<PauseOutlined />} onClick={() => setState.mutate({ ids: selected, state: "stopped" })}>{tc("action.stop")}</Button>
                        <Popconfirm title={t("dashboard.removeConfirm", { count: selected.length })} description={t("dashboard.removeBody")}
                            okText={tc("action.remove")} okButtonProps={{ danger: true }} onConfirm={() => remove.mutate({ ids: selected })}>
                            <Button danger icon={<DeleteOutlined />} loading={remove.isPending}>{tc("action.remove")}</Button>
                        </Popconfirm>
                    </Space>
                )}>
                {/* Being over the limit has its own banner above the page. */}
                {atLimit && !overLimit && <Typography.Paragraph type="secondary" role="status">{limitHint}</Typography.Paragraph>}
                {!accounts.isPending && list.length === 0 ? (
                    <CrestEmpty title={t("dashboard.emptyTitle")} hint={t("dashboard.emptyHint")}
                        action={<Button type="primary" icon={<PlusOutlined />} disabled={atLimit} onClick={() => setDrawer({ open: true })}>{t("dashboard.addFirst")}</Button>} />
                ) : accounts.isPending ? <Skeleton active /> : (
                    <div className="gge-account-grid">
                        {list.map(a => (
                            <AccountCard key={a.id} account={a} model={accountCardModel(a, twinned)} planHint={planHint}
                                serverLabel={serverLabel.get(a.serverId) ?? t("dashboard.server", { id: a.serverId })}
                                selected={selected.includes(a.id)} removing={remove.isPending}
                                actions={{
                                    onSelect: on => setSelected(current => on ? [...current, a.id] : current.filter(id => id !== a.id)),
                                    onStart: () => setState.mutate({ ids: [a.id], state: "running" }),
                                    onStop: () => setState.mutate({ ids: [a.id], state: "stopped" }),
                                    onSettings: () => setDrawer({ open: true, account: a, tab: "account-settings" }),
                                    onEdit: () => setDrawer({ open: true, account: a }),
                                    onTwin: () => setDrawer({ open: true, twinOf: a }),
                                    onRemove: () => remove.mutate({ ids: [a.id] }),
                                }} />
                        ))}
                        <Tooltip title={limitHint}>
                            <div className="gge-account-add-slot">
                                <button type="button" className="gge-account-add" disabled={atLimit} onClick={() => setDrawer({ open: true })}>
                                    <PlusOutlined aria-hidden />{t("account.add")}
                                </button>
                            </div>
                        </Tooltip>
                    </div>
                )}
            </ParchmentCard>

            <AccountDrawer open={drawer.open} account={drawer.account} twinOf={drawer.twinOf} tab={drawer.tab} onClose={() => setDrawer({ open: false })} />
        </AppLayout>
    )
}
