import { GiftOutlined, ShoppingOutlined } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { App, Button, Descriptions, Flex, Form, Input, InputNumber, Modal, Popconfirm, Select, Skeleton, Space, Table, Tag, Typography } from "antd"
import dayjs from "dayjs"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { CURRENCIES, LICENCE_DAYS, MAX_LICENCES_PER_PURCHASE, type AdminLicence, type AdminPointsEntry, type LicenceState } from "@gge/contracts"
import { majorToMinor, messageOf, palette } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { QueryError } from "./AdminPage.tsx"

type Dialog = "give" | "purchase" | "points" | null
const STATE_COLOR: Record<LicenceState, string> = { unused: "gold", waiting: "blue", queued: "blue", running: "green", ended: "default", cancelled: "default" }
const CANCELLABLE = new Set<LicenceState>(["unused", "waiting", "queued"])
const at = (date: Date) => dayjs(date).format("D MMM YY, HH:mm")

/** One player's licences and points as an admin runs them, each change audited by the API. */
export function UserLicencesPanel({ userId, username, isAdmin }: { userId: string; username: string; isAdmin: boolean }) {
    const { message } = App.useApp()
    const { t } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const held = useQuery(orpc.billing.userLicences.queryOptions({ input: { userId } }))
    const [dialog, setDialog] = useState<Dialog>(null)
    const [form] = Form.useForm()
    const close = () => { form.resetFields(); setDialog(null) }
    const settle = (done: string) => ({
        onSuccess: () => {
            message.success(done)
            close()
            for (const queryKey of [orpc.billing.key(), orpc.users.key(), ["audit"]])
                void queryClient.invalidateQueries({ queryKey })
        },
        onError: (error: unknown) => message.error(messageOf(error)),
    })
    const give = useMutation(orpc.billing.giveLicences.mutationOptions(settle(t("userLicences.given"))))
    const cancel = useMutation(orpc.billing.cancelLicence.mutationOptions(settle(t("userLicences.cancelled"))))
    const end = useMutation(orpc.billing.endLicence.mutationOptions(settle(t("userLicences.ended"))))
    const record = useMutation(orpc.billing.recordPurchase.mutationOptions(settle(t("userPlan.recorded"))))
    const adjust = useMutation(orpc.billing.adjustPoints.mutationOptions(settle(t("userPlan.adjusted"))))
    const saving = give.isPending || record.isPending || adjust.isPending

    if (held.error)
        return <QueryError error={held.error} onRetry={() => void held.refetch()} />
    if (!held.data)
        return <Skeleton active paragraph={{ rows: 6 }} />
    const { licences, points } = held.data

    const submit = (values: Record<string, unknown>) => {
        if (dialog === "give")
            give.mutate({ userId, count: values.count as number, days: values.days as number, note: values.note as string })
        else if (dialog === "points")
            adjust.mutate({ userId, delta: values.delta as number, note: values.note as string })
        else if (dialog === "purchase") {
            const amount = values.amount as number | null | undefined
            record.mutate({
                userId, quantity: values.quantity as number, note: (values.note as string | undefined) || undefined,
                ...(amount != null && { amountMinor: majorToMinor(amount), currency: values.currency as typeof CURRENCIES[number] }),
            })
        }
    }

    return (
        <>
            {isAdmin && <Typography.Paragraph type="secondary">{t("userPlan.adminNoPlan")}</Typography.Paragraph>}
            <Descriptions bordered size="small" items={[{
                key: "points", label: t("userPlan.points"),
                children: <Space><strong style={{ color: points.balance < 0 ? palette.crimson : undefined }}>{points.balance}</strong>
                    <Button size="small" onClick={() => setDialog("points")}>{t("userPlan.adjust")}</Button></Space>,
            }]} />

            <Flex wrap gap={8} style={{ margin: "16px 0" }}>
                <Button type="primary" icon={<GiftOutlined />} onClick={() => { form.setFieldsValue({ count: 1, days: LICENCE_DAYS }); setDialog("give") }}>{t("userLicences.give")}</Button>
                <Button icon={<ShoppingOutlined />} onClick={() => { form.setFieldsValue({ quantity: 1 }); setDialog("purchase") }}>{t("userPlan.record")}</Button>
            </Flex>

            <Typography.Title level={5}>{t("userDetail.licences")}</Typography.Title>
            <Table<AdminLicence> rowKey="id" dataSource={licences} pagination={licences.length > 10 ? { pageSize: 10 } : false} size="small" scroll={{ x: 900 }}
                locale={{ emptyText: t("userLicences.empty") }}
                columns={[
                    { title: tc("field.status"), dataIndex: "state", render: (state: LicenceState) => <Tag color={STATE_COLOR[state]}>{t(`userLicences.state.${state}`)}</Tag> },
                    { title: t("userPlan.col.source"), dataIndex: "source", render: (source: AdminLicence["source"], l) => <>{t(`userPlan.source.${source}`)}{l.grantedBy && <Typography.Text type="secondary"> · {l.grantedBy}</Typography.Text>}</> },
                    { title: t("userPlan.days"), dataIndex: "days" },
                    {
                        title: t("userLicences.col.account"), key: "account",
                        render: (_, l) => <>{l.account ?? ""}{l.holder && l.holder !== username && <Typography.Text type="secondary"> {t("userLicences.usedBy", { username: l.holder })}</Typography.Text>}</>,
                    },
                    { title: t("userPlan.col.from"), dataIndex: "startsAt", render: (d: Date | null) => d && at(d) },
                    { title: t("userPlan.col.to"), dataIndex: "endsAt", render: (d: Date | null) => d && at(d) },
                    { title: t("userPlan.col.note"), key: "note", render: (_, l) => <>{l.code && <Typography.Text code>{l.code}</Typography.Text>} {l.note}</> },
                    {
                        title: "", key: "actions", align: "right",
                        render: (_, l) => CANCELLABLE.has(l.state) ? (
                            <Popconfirm title={t("userLicences.cancelConfirm")} description={t("userLicences.cancelBody")} okText={t("userLicences.cancel")} okButtonProps={{ danger: true }} onConfirm={() => cancel.mutate({ licenceId: l.id })}>
                                <Button size="small" danger>{t("userLicences.cancel")}</Button>
                            </Popconfirm>
                        ) : l.state === "running" && (
                            <Popconfirm title={t("userLicences.endConfirm")} description={t("userLicences.endBody")} okText={t("userLicences.end")} okButtonProps={{ danger: true }} onConfirm={() => end.mutate({ licenceId: l.id })}>
                                <Button size="small" danger>{t("userLicences.end")}</Button>
                            </Popconfirm>
                        ),
                    },
                ]} />

            <Typography.Title level={5} style={{ marginTop: 24 }}>{t("userPlan.pointsHistory")}</Typography.Title>
            <Table<AdminPointsEntry> rowKey="id" dataSource={points.history} pagination={points.history.length > 10 ? { pageSize: 10 } : false} size="small"
                locale={{ emptyText: t("userPlan.pointsEmpty") }}
                columns={[
                    { title: t("userPlan.col.when"), dataIndex: "createdAt", render: (d: Date) => at(d) },
                    { title: t("userPlan.col.change"), dataIndex: "delta", render: (n: number) => <strong style={{ color: n > 0 ? palette.emerald : palette.crimson }}>{n > 0 ? `+${n}` : n}</strong> },
                    { title: t("userPlan.col.reason"), dataIndex: "reason", render: (r: AdminPointsEntry["reason"], e) => <>{t(`userPlan.reason.${r}`)}{e.createdBy && <Typography.Text type="secondary"> · {e.createdBy}</Typography.Text>}</> },
                    { title: t("userPlan.col.note"), dataIndex: "note", responsive: ["md"], render: (n: string | null) => n ?? "" },
                ]} />

            <Modal open={dialog !== null} onCancel={close} destroyOnHidden confirmLoading={saving} onOk={() => form.submit()}
                title={dialog === "give" ? t("userLicences.giveTitle", { username }) : dialog === "purchase" ? t("userPlan.recordTitle", { username }) : t("userPlan.adjustTitle", { username })}
                okText={dialog === "give" ? t("userLicences.give") : dialog === "purchase" ? t("userPlan.record") : t("userPlan.adjust")}>
                <Form form={form} layout="vertical" requiredMark={false} disabled={saving} onFinish={submit}>
                    {dialog === "give" && (
                        <Flex wrap gap={16}>
                            <Form.Item label={t("userLicences.count")} name="count" rules={[{ required: true }]}>
                                <InputNumber min={1} max={MAX_LICENCES_PER_PURCHASE} precision={0} style={{ width: 120 }} />
                            </Form.Item>
                            <Form.Item label={t("userPlan.days")} name="days" rules={[{ required: true, message: t("userPlan.daysRequired") }]}>
                                <InputNumber min={1} max={366} precision={0} style={{ width: 120 }} />
                            </Form.Item>
                        </Flex>
                    )}
                    {dialog === "purchase" && (
                        <>
                            <Form.Item label={t("userLicences.count")} name="quantity" rules={[{ required: true }]}>
                                <InputNumber min={1} max={MAX_LICENCES_PER_PURCHASE} precision={0} style={{ width: 120 }} />
                            </Form.Item>
                            <Flex wrap gap={16}>
                                <Form.Item label={t("userPlan.amount")} name="amount" extra={t("userPlan.amountHint")}>
                                    <InputNumber min={0} max={20_000_000} precision={2} style={{ width: 140 }} />
                                </Form.Item>
                                <Form.Item label={t("userPlan.currency")} name="currency" dependencies={["amount"]}
                                    rules={[({ getFieldValue }) => ({ required: getFieldValue("amount") != null, message: t("userPlan.currencyRequired") })]}>
                                    <Select allowClear style={{ width: 110 }} options={CURRENCIES.map(value => ({ value, label: value }))} />
                                </Form.Item>
                            </Flex>
                            <Typography.Paragraph type="secondary">{t("userPlan.recordHint")}</Typography.Paragraph>
                        </>
                    )}
                    {dialog === "points" && (
                        <Form.Item label={t("userPlan.delta")} name="delta" extra={t("userPlan.deltaHint", { balance: points.balance })}
                            rules={[{ required: true, message: t("userPlan.deltaRequired") }, { validator: async (_, v: number) => { if (v === 0) throw new Error(t("userPlan.deltaZero")) } }]}>
                            <InputNumber min={-10_000} max={10_000} precision={0} style={{ width: 140 }} />
                        </Form.Item>
                    )}
                    <Form.Item label={t("userPlan.note")} name="note" extra={dialog === "purchase" ? t("userPlan.noteOptional") : t("userPlan.noteHint")}
                        rules={dialog === "purchase" ? [{ max: 500 }] : [{ required: true, whitespace: true, min: 3, message: t("userPlan.noteRequired") }, { max: 500 }]}>
                        <Input.TextArea autoSize={{ minRows: 2, maxRows: 5 }} maxLength={500} />
                    </Form.Item>
                </Form>
            </Modal>
        </>
    )
}
