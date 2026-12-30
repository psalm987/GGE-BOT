import { Table, Tabs, Tag, Typography } from "antd"
import { useTranslation } from "react-i18next"
import type { PointsEntry, Purchase, PurchaseStatus } from "@gge/contracts"
import { CrestEmpty, ParchmentCard, formatMoney, palette } from "@gge/ui"
import { formatWhen } from "../../alert-banners.ts"
import { ScrollBox } from "./ScrollBox.tsx"

const PURCHASE_COLOR: Record<PurchaseStatus, string> = { pending: "blue", paid: "green", failed: "red", refunded: "default" }

/** What the player bought and how their points moved. */
export function BillingHistory({ purchases, points, loading }: { purchases: Purchase[]; points: PointsEntry[]; loading: boolean }) {
    const { t, i18n } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const now = new Date()
    const when = (date: Date) => formatWhen(date, i18n.language, now)

    const purchasesTab = purchases.length === 0 && !loading ? (
        <CrestEmpty title={t("plan.purchases.emptyTitle")} hint={t("plan.purchases.emptyHint")} />
    ) : (
        <ScrollBox label={t("plan.purchases.tab")}>
            <Table<Purchase> rowKey="id" loading={loading} dataSource={purchases} size="middle" style={{ minWidth: 640 }} pagination={purchases.length > 20 ? { pageSize: 20 } : false}
                columns={[
                    { title: t("plan.purchases.col.date"), dataIndex: "createdAt", render: (d: Date) => when(d) },
                    { title: t("nav.plan"), key: "licences", render: (_, p) => <>{t("licences.count", { count: p.quantity })} <Typography.Text type="secondary">· {t("licences.days", { count: p.days })}</Typography.Text></> },
                    { title: t("plan.purchases.col.amount"), key: "amount", render: (_, p) => p.amountMinor !== null && p.currency ? formatMoney(p.amountMinor, p.currency, i18n.language) : <Typography.Text type="secondary">{t("plan.purchases.byHand")}</Typography.Text> },
                    { title: tc("field.status"), dataIndex: "status", render: (s: PurchaseStatus) => <Tag color={PURCHASE_COLOR[s]}>{t(`plan.purchases.status.${s}`)}</Tag> },
                    { title: t("plan.purchases.col.points"), dataIndex: "points", align: "right", render: (n: number) => n ? `+${n}` : "" },
                ]} />
        </ScrollBox>
    )

    const pointsTab = points.length === 0 && !loading ? (
        <CrestEmpty title={t("plan.history.emptyTitle")} hint={t("plan.history.emptyHint")} />
    ) : (
        <ScrollBox label={t("plan.history.tab")}>
            <Table<PointsEntry> rowKey="id" loading={loading} dataSource={points} size="middle" style={{ minWidth: 480 }} pagination={points.length > 20 ? { pageSize: 20 } : false}
                columns={[
                    { title: t("plan.purchases.col.date"), dataIndex: "createdAt", render: (d: Date) => when(d) },
                    { title: t("plan.history.col.reason"), dataIndex: "reason", render: (r: PointsEntry["reason"]) => t(`plan.history.reason.${r}`) },
                    {
                        title: t("plan.history.col.change"), dataIndex: "delta", align: "right",
                        render: (n: number) => <strong style={{ color: n > 0 ? palette.emerald : palette.crimson }}>{n > 0 ? `+${n}` : `−${-n}`}</strong>,
                    },
                ]} />
        </ScrollBox>
    )

    return (
        <ParchmentCard>
            <Tabs items={[
                { key: "purchases", label: t("plan.purchases.tab"), children: purchasesTab },
                { key: "points", label: t("plan.history.tab"), children: pointsTab },
            ]} />
        </ParchmentCard>
    )
}
