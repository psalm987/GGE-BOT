import { CaretRightFilled, DeleteOutlined, PauseOutlined, PlusOutlined } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Grid, Popconfirm, Skeleton, Space, Tooltip, Typography } from "antd"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate, useSearchParams } from "react-router"
import type { PublicAccount } from "@gge/contracts"
import { CrestEmpty, messageOf } from "@gge/ui"
import { useCantRunHint, useSetDesiredState } from "../account-state.ts"
import { orpc, queryClient } from "../api.ts"
import { useMe } from "../auth.tsx"
import { AccountDrawer } from "../components/AccountDrawer.tsx"
import { AccountCard } from "../components/AccountCard.tsx"
import { DashboardOverview } from "../components/DashboardOverview.tsx"
import { FiguresPill } from "../components/FiguresPill.tsx"
import { needsAttention } from "../attention.ts"
import { accountCardModel, figuresOf, twinKey } from "../dashboard-model.ts"
import { pollInterval, useRealtimeState } from "../realtime.ts"
import { UseLicenceDialog, type LicenceUse } from "../components/licences/UseLicence.tsx"
import { refreshLicences, useNeedsLicences } from "../use-billing.ts"

const MOVED_KEY = "gge.commandCenterNoticeSeen"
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
    const [drawer, setDrawer] = useState<{ open: boolean; account?: PublicAccount; twinOf?: PublicAccount }>({ open: false })
    const [movedSeen, setMovedSeen] = useState(movedNoticeSeen)

    const navigate = useNavigate()
    const [params, setParams] = useSearchParams()
    const wantsAdd = params.has("add")
    useEffect(() => {
        if (!wantsAdd) return
        setDrawer({ open: true })
        setParams(current => { current.delete("add"); return current }, { replace: true })
    }, [wantsAdd, setParams])

    const serverLabel = useMemo(() => new Map(servers.data?.map(s => [s.id, s.label])), [servers.data])
    const listKey = orpc.accounts.list.queryKey()

    const setState = useSetDesiredState()
    const remove = useMutation(orpc.accounts.remove.mutationOptions({
        onSuccess: ({ licenceReturned }, { ids }) => {
            message.success([t("dashboard.removed", { count: ids.length }), licenceReturned && t("licences.returned")].filter(Boolean).join(". "))
            setSelected([])
            refreshLicences()
        },
        onError: error => message.error(messageOf(error)),
    }))

    const list = accounts.data ?? []
    const running = list.filter(a => a.status?.actualState === "running").length
    const counted = list.filter(a => !a.isTwin).length
    const limit = me?.role === "admin" ? undefined : me?.accountLimit
    const atLimit = limit !== undefined && counted >= limit
    const overLimit = list.filter(a => !a.entitled).length
    const cantRunHint = useCantRunHint()
    const needsLicences = useNeedsLicences()
    const [use, setUse] = useState<LicenceUse | null>(null)
    const limitHint = overLimit && !needsLicences
        ? t("dashboard.overLimit", { count: overLimit, hint: cantRunHint })
        : atLimit ? needsLicences ? t("ACCOUNT_LIMIT", { ns: "errors", count: limit }) : t("dashboard.planAllows", { count: limit }) : undefined
    const twinned = new Set(list.filter(a => a.isTwin).map(twinKey))
    const selectedOverLimit = list.some(a => selected.includes(a.id) && !a.entitled)
    const attention = list.filter(needsAttention).length

    return (
        <>
            {!movedSeen && (
                <Alert type="info" showIcon title={t("moved.title")} description={t("moved.body")} style={{ marginBottom: 16 }}
                    action={<Button size="small" onClick={() => { rememberMovedNotice(); setMovedSeen(true) }}>{t("moved.dismiss")}</Button>} />
            )}
            <header className="gge-page-head">
                <div className="gge-page-head-text">
                    <Typography.Title level={1} className="gge-display gge-page-title">{t("nav.accounts")}</Typography.Title>
                    <Typography.Text type="secondary">{t("accountCenter.intro")}</Typography.Text>
                </div>
                {selected.length > 0 ? (
                    <Space wrap>
                        <Typography.Text type="secondary">{t("dashboard.selected", { count: selected.length })}</Typography.Text>
                        <Tooltip title={selectedOverLimit ? needsLicences ? t("licences.selectionWithout") : t("dashboard.selectionOverLimit", { hint: cantRunHint }) : undefined}>
                            <Button icon={<CaretRightFilled />} disabled={selectedOverLimit} onClick={() => setState.mutate({ ids: selected, state: "running" })}>{tc("action.start")}</Button>
                        </Tooltip>
                        <Button icon={<PauseOutlined />} onClick={() => setState.mutate({ ids: selected, state: "stopped" })}>{tc("action.stop")}</Button>
                        <Popconfirm title={t("dashboard.removeConfirm", { count: selected.length })} description={t("dashboard.removeBody")}
                            okText={tc("action.remove")} okButtonProps={{ danger: true }} onConfirm={() => remove.mutate({ ids: selected })}>
                            <Button danger icon={<DeleteOutlined />} loading={remove.isPending}>{tc("action.remove")}</Button>
                        </Popconfirm>
                    </Space>
                ) : (
                    <Tooltip title={limitHint}>
                        <Button type="primary" icon={<PlusOutlined />} aria-label={t("account.add")} disabled={atLimit} onClick={() => setDrawer({ open: true })} className="gge-press">{phone ? null : t("account.add")}</Button>
                    </Tooltip>
                )}
            </header>
            {/* Being over the limit has its own banner above the page. */}
            {atLimit && (!overLimit || needsLicences) && <Typography.Paragraph type="secondary" role="status">{limitHint}</Typography.Paragraph>}
            {!accounts.isPending && list.length === 0 ? (
                <CrestEmpty title={t("dashboard.emptyTitle")} hint={t("dashboard.emptyHint")}
                    action={<Button type="primary" icon={<PlusOutlined />} disabled={atLimit} onClick={() => setDrawer({ open: true })}>{t("dashboard.addFirst")}</Button>} />
            ) : accounts.isPending ? <Skeleton active /> : (
                <div className="gge-account-grid">
                    {list.map(a => (
                        <AccountCard key={a.id} account={a} model={accountCardModel(a, twinned)} cantRunHint={cantRunHint} needsLicences={needsLicences}
                            serverLabel={serverLabel.get(a.serverId) ?? t("dashboard.server", { id: a.serverId })}
                            selected={selected.includes(a.id)} removing={remove.isPending}
                            actions={{
                                onSelect: on => setSelected(current => on ? [...current, a.id] : current.filter(id => id !== a.id)),
                                onStart: () => setState.mutate({ ids: [a.id], state: "running" }),
                                onStop: () => setState.mutate({ ids: [a.id], state: "stopped" }),
                                onEdit: () => setDrawer({ open: true, account: a }),
                                onTwin: () => setDrawer({ open: true, twinOf: a }),
                                onRemove: () => remove.mutate({ ids: [a.id] }),
                                onLicence: () => setUse({ accountId: a.id, start: !a.entitled }),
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

            {list.length > 0 && (
                <FiguresPill figures={figuresOf(list)}>
                    {close => (
                        <DashboardOverview accounts={list} counted={counted} limit={needsLicences ? undefined : limit} online={running} attention={attention}
                            onOpen={account => { close(); void navigate(`/a/${account.id}`) }} />
                    )}
                </FiguresPill>
            )}

            <UseLicenceDialog use={use} onClose={() => setUse(null)} />
            <AccountDrawer open={drawer.open} account={drawer.account} twinOf={drawer.twinOf} onClose={() => setDrawer({ open: false })} />
        </>
    )
}
