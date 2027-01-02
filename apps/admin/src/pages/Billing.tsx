import { CheckCircleFilled, ExclamationCircleFilled, PoweroffOutlined, RocketOutlined } from "@ant-design/icons"
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Descriptions, Flex, Form, InputNumber, Modal, Popconfirm, Select, Skeleton, Tabs, Tag, Typography } from "antd"
import dayjs from "dayjs"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useSearchParams } from "react-router"
import { CURRENCIES, LICENCE_DAYS, PURCHASE_STATUSES, type AdminPurchase, type BillingSettings, type BillingStatus, type PurchaseStatus } from "@gge/contracts"
import { CrestEmpty, formatMoney, majorToMinor, messageOf, minorToMajor, ParchmentCard } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { AdminPage, QueryError } from "../components/AdminPage.tsx"
import { AdminTable } from "../components/AdminTable.tsx"

const TABS = ["settings", "purchases"] as const
type Tab = (typeof TABS)[number]
const STATUS_COLOR: Record<PurchaseStatus, string> = { pending: "blue", paid: "green", failed: "red", refunded: "default" }

/** Refetches everything billing shows, and the audit trail, after a change. */
function useSettle() {
    const { message } = App.useApp()
    return (done: string) => ({
        onSuccess: () => {
            message.success(done)
            for (const queryKey of [orpc.billing.key(), orpc.users.key(), ["audit"]])
                void queryClient.invalidateQueries({ queryKey })
        },
        onError: (error: unknown) => message.error(messageOf(error)),
    })
}

/** The switch, whether Paystack can take money, and what flipping it does, said before it is done. */
function GoLiveCard({ status }: { status: BillingStatus | undefined }) {
    const { t } = useTranslation("admin")
    const settle = useSettle()
    const settings = useQuery(orpc.billing.settings.queryOptions())
    const [confirming, setConfirming] = useState(false)
    const setLive = useMutation(orpc.billing.setLive.mutationOptions(settle(t("billing.live.changed"))))
    if (!status)
        return <ParchmentCard title={t("nav.billing")} style={{ marginBottom: 16 }}><Skeleton active paragraph={{ rows: 2 }} /></ParchmentCard>
    const testKey = status.paystackMode === "test"
    const flip = (live: boolean) => setLive.mutate({ live }, { onSuccess: () => setConfirming(false) })

    return (
        <ParchmentCard title={t("nav.billing")} style={{ marginBottom: 16 }}
            extra={status.billingLive
                ? <Popconfirm title={t("billing.live.offConfirm")} description={t("billing.live.offBody")} okText={t("billing.live.off")} okButtonProps={{ danger: true }} onConfirm={() => flip(false)}>
                    <Button danger icon={<PoweroffOutlined />} loading={setLive.isPending}>{t("billing.live.off")}</Button>
                </Popconfirm>
                : <Button type="primary" icon={<RocketOutlined />} disabled={status.missing.length > 0} aria-describedby={status.missing.length ? "billing-missing" : undefined} onClick={() => setConfirming(true)}>{t("billing.live.on")}</Button>}>
            <Descriptions column={{ xs: 1, md: 2 }} size="small" items={[
                {
                    key: "state", label: t("billing.live.state"),
                    children: status.billingLive
                        ? <Tag color="green" icon={<CheckCircleFilled />}>{t("billing.live.isLive")}</Tag>
                        : <Tag>{t("billing.live.isFree")}</Tag>,
                },
                {
                    key: "paystack", label: t("billing.live.paystack"),
                    children: !status.paystackConfigured
                        ? <Tag color="red">{t("billing.live.noKey")}</Tag>
                        : testKey ? <Tag color="orange">{t("billing.live.testKey")}</Tag> : <Tag color="green">{t("billing.live.liveKey")}</Tag>,
                },
            ]} />
            <Typography.Paragraph type="secondary" style={{ margin: "12px 0 0" }}>
                {status.billingLive ? t("billing.live.liveHint") : t("billing.live.freeHint")}
            </Typography.Paragraph>
            {!status.billingLive && status.missing.length > 0 && (
                <Alert id="billing-missing" type="info" showIcon style={{ marginTop: 12 }}
                    title={status.missing.map(what => <div key={what}>{t(`billing.live.missing.${what}`)}</div>)} />
            )}
            {status.paystackConfigured && testKey && (
                <Alert type="warning" showIcon style={{ marginTop: 12 }} title={t("billing.live.testWarning")} description={t("billing.live.testWarningBody")} />
            )}
            <Modal open={confirming} onCancel={() => setConfirming(false)} title={t("billing.live.confirmTitle")} okText={t("billing.live.on")}
                okButtonProps={{ icon: <RocketOutlined /> }} confirmLoading={setLive.isPending} onOk={() => flip(true)}>
                <Typography.Paragraph>
                    {t("billing.live.summary", { count: status.usersGettingTrial, days: settings.data?.trialDays ?? 7 })}
                </Typography.Paragraph>
                <Typography.Paragraph type="secondary">{t("billing.live.summaryKept")}</Typography.Paragraph>
                {testKey && <Alert type="warning" showIcon icon={<ExclamationCircleFilled />} title={t("billing.live.testWarning")} />}
            </Modal>
        </ParchmentCard>
    )
}

type SettingsForm = Omit<BillingSettings, "licencePriceMinor"> & { price: number | null }

function SettingsTab() {
    const { t } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const settle = useSettle()
    const settings = useQuery(orpc.billing.settings.queryOptions())
    const update = useMutation(orpc.billing.updateSettings.mutationOptions(settle(t("billing.settings.saved"))))
    if (!settings.data)
        return settings.error ? <QueryError error={settings.error} onRetry={() => void settings.refetch()} /> : <Skeleton active />
    const { licencePriceMinor, ...rest } = settings.data
    const initial: SettingsForm = { ...rest, licenceCurrency: rest.licenceCurrency ?? "USD", price: licencePriceMinor === null ? null : minorToMajor(licencePriceMinor) }
    const save = ({ price, licenceCurrency, ...values }: SettingsForm) =>
        update.mutate({ ...values, ...(price ? { licencePriceMinor: majorToMinor(price), licenceCurrency } : { licencePriceMinor: null, licenceCurrency: null }) })
    return (
        <Form<SettingsForm> key={JSON.stringify(settings.data)} layout="vertical" requiredMark={false} initialValues={initial} style={{ maxWidth: 480 }}
            disabled={update.isPending} onFinish={save}>
            <Flex wrap gap={16}>
                <Form.Item label={t("billing.settings.price", { days: LICENCE_DAYS })} name="price" extra={t("billing.settings.priceHint")}>
                    <InputNumber min={0.01} max={400_000} precision={2} placeholder={t("billing.packages.notSold")} style={{ width: 160 }} />
                </Form.Item>
                <Form.Item label={t("billing.packages.col.currency")} name="licenceCurrency">
                    <Select style={{ width: 100 }} options={CURRENCIES.map(value => ({ value, label: value }))} />
                </Form.Item>
            </Flex>
            <Form.Item label={t("billing.settings.licencePoints")} name="licencePoints" rules={[{ required: true }]}>
                <InputNumber min={0} max={1000} precision={0} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item label={t("billing.settings.pointsCost")} name="pointsRedeemCost" rules={[{ required: true }]}>
                <InputNumber min={1} max={1000} precision={0} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item label={t("billing.settings.trialDays")} name="trialDays" extra={t("billing.settings.trialDaysHint")} rules={[{ required: true }]}>
                <InputNumber min={1} max={90} precision={0} style={{ width: 120 }} />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={update.isPending}>{tc("action.save")}</Button>
        </Form>
    )
}

const PAGE = 50

function PurchasesTab() {
    const { t, i18n } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const settle = useSettle()
    const [params, setParams] = useSearchParams()
    const status = PURCHASE_STATUSES.find(s => s === params.get("status"))
    const [limit, setLimit] = useState(PAGE)
    const purchases = useQuery(orpc.billing.purchases.queryOptions({ input: { status, limit }, placeholderData: keepPreviousData }))
    const refund = useMutation(orpc.billing.markRefunded.mutationOptions(settle(t("billing.purchases.refunded"))))
    const rows = purchases.data ?? []
    const setStatus = (next: PurchaseStatus | undefined) => setParams(prev => {
        const query = new URLSearchParams(prev)
        if (next) query.set("status", next); else query.delete("status")
        return query
    }, { replace: true })

    return (
        <>
            <Flex wrap gap={8} justify="space-between" align="center" style={{ marginBottom: 12 }}>
                <Typography.Text type="secondary">{t("billing.purchases.intro")}</Typography.Text>
                <Select allowClear placeholder={t("billing.purchases.statusPlaceholder")} aria-label={t("billing.purchases.filterStatus")} style={{ width: 170 }} value={status}
                    options={PURCHASE_STATUSES.map(value => ({ value, label: t(`billing.purchases.status.${value}`) }))} onChange={setStatus} />
            </Flex>
            {purchases.error && <QueryError error={purchases.error} onRetry={() => void purchases.refetch()} />}
            {!purchases.isPending && rows.length === 0 ? (
                <CrestEmpty title={t("billing.purchases.emptyTitle")} hint={status ? t("list.tryDifferent") : t("billing.purchases.emptyHint")} />
            ) : (
                <AdminTable<AdminPurchase> rowKey="id" loading={purchases.isFetching} dataSource={rows} pagination={false} scroll={{ x: 1040 }}
                    columns={[
                        { title: t("billing.purchases.col.date"), dataIndex: "createdAt", width: 150, render: (d: Date) => dayjs(d).format("D MMM YYYY HH:mm") },
                        {
                            title: t("billing.purchases.col.buyer"), key: "buyer",
                            render: (_, p) => p.buyerId ? <Link to={`/users/${p.buyerId}?tab=licences`}>{p.buyer}</Link> : <Typography.Text type="secondary">{t("billing.purchases.deletedBuyer")}</Typography.Text>,
                        },
                        { title: t("billing.purchases.col.licences"), dataIndex: "quantity", width: 100 },
                        { title: t("billing.purchases.col.amount"), key: "amount", render: (_, p) => p.amountMinor !== null && p.currency ? formatMoney(p.amountMinor, p.currency, i18n.language) : <Typography.Text type="secondary">{tc("value.none")}</Typography.Text> },
                        {
                            title: t("billing.purchases.col.how"), dataIndex: "provider",
                            render: (provider: AdminPurchase["provider"], p) => provider === "manual"
                                ? <>{t("billing.purchases.manual")}{p.recordedBy && <Typography.Text type="secondary"> · {p.recordedBy}</Typography.Text>}</>
                                : <Typography.Text code style={{ fontSize: 12 }}>{p.providerRef}</Typography.Text>,
                        },
                        { title: tc("field.status"), dataIndex: "status", width: 120, render: (s: PurchaseStatus) => <Tag color={STATUS_COLOR[s]}>{t(`billing.purchases.status.${s}`)}</Tag> },
                        {
                            title: "", key: "actions", fixed: "end", align: "right", width: 150,
                            render: (_, p) => p.status === "paid" && (
                                <Popconfirm title={t("billing.purchases.refundConfirm")} description={t("billing.purchases.refundBody", { points: p.points })}
                                    okText={t("billing.purchases.refund")} okButtonProps={{ danger: true }} onConfirm={() => refund.mutate({ purchaseId: p.id })}>
                                    <Button danger aria-label={t("billing.purchases.refundFor", { buyer: p.buyer ?? "", count: p.quantity })}>{t("billing.purchases.refund")}</Button>
                                </Popconfirm>
                            ),
                        },
                    ]} />
            )}
            {rows.length >= limit && (
                <Flex justify="center" style={{ marginTop: 12 }}>
                    <Button loading={purchases.isFetching} onClick={() => setLimit(limit + PAGE)}>{t("billing.purchases.more")}</Button>
                </Flex>
            )}
        </>
    )
}

export function Billing() {
    const { t } = useTranslation("admin")
    const [params, setParams] = useSearchParams()
    const tab = TABS.find(name => name === params.get("tab")) ?? "settings"
    const status = useQuery(orpc.billing.status.queryOptions())
    const change = (next: string) => setParams(next === "settings" ? {} : { tab: next }, { replace: true })
    return (
        <AdminPage title={t("nav.billing")}>
            {status.error && <QueryError error={status.error} onRetry={() => void status.refetch()} />}
            <GoLiveCard status={status.data} />
            <ParchmentCard>
                <Tabs activeKey={tab} onChange={change} destroyOnHidden items={[
                    { key: "settings", label: t("billing.tab.settings"), children: <SettingsTab /> },
                    { key: "purchases", label: t("billing.tab.purchases"), children: <PurchasesTab /> },
                ] satisfies { key: Tab; label: string; children: React.ReactNode }[]} />
            </ParchmentCard>
        </AdminPage>
    )
}
