import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import type { AdminPlugin } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { useMe } from "../auth.tsx"

/** Another admin may turn a plugin off at any time, and the counts move as bots start and stop. */
export const pluginsQuery = () => ({ ...orpc.plugins.list.queryOptions(), refetchInterval: 30_000 })
const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.plugins.key() })

/** The plugin's name as players see it, or its key once it left the catalog. */
export function usePluginName() {
    const { t } = useTranslation("bot")
    return (key: string) => t(key, { defaultValue: key })
}

/** What the change does to bots that run now. */
function useRestartNote() {
    const { t } = useTranslation("admin")
    return (running: number) => running ? t("control.restarts", { n: running }) : t("control.noRestarts")
}

/** Turns a plugin off for every account, or changes the reason of one that is off. */
export function BlockPluginButton({ plugin, small }: { plugin: AdminPlugin; small?: boolean }) {
    const { message } = App.useApp()
    const { t } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const nameOf = usePluginName()
    const restartNote = useRestartNote()
    const [open, setOpen] = useState(false)
    const [form] = Form.useForm<{ reason: string }>()
    const off = plugin.block !== null
    const block = useMutation(orpc.plugins.block.mutationOptions({
        onSuccess: () => { message.success(off ? t("control.reasonSaved") : t("control.turnedOff", { plugin: nameOf(plugin.key) })); setOpen(false) },
        onError: error => message.error(messageOf(error)),
        onSettled: refresh,
    }))
    return (
        <>
            <Button danger={!off} size={small ? "small" : "middle"} onClick={() => setOpen(true)}
                aria-label={t(off ? "control.changeReasonOf" : "control.turnOffOf", { plugin: nameOf(plugin.key) })}>
                {t(off ? "control.changeReason" : "control.turnOff")}
            </Button>
            <Modal open={open} onCancel={() => setOpen(false)} destroyOnHidden confirmLoading={block.isPending} onOk={() => form.submit()}
                title={t(off ? "control.changeReasonOf" : "control.turnOffOf", { plugin: nameOf(plugin.key) })}
                okText={off ? tc("action.save") : t("control.turnOff")} okButtonProps={{ danger: !off }}>
                {!off && (
                    <>
                        <Typography.Paragraph>{t("control.offBody", { n: plugin.enabled })}</Typography.Paragraph>
                        {plugin.alsoStops.map(key => <Typography.Paragraph key={key}>{t("control.alsoStops", { plugin: nameOf(plugin.key), other: nameOf(key) })}</Typography.Paragraph>)}
                        <Typography.Paragraph>{restartNote(plugin.running)}</Typography.Paragraph>
                    </>
                )}
                <Form form={form} layout="vertical" requiredMark={false} preserve={false} disabled={block.isPending} initialValues={{ reason: plugin.block?.reason ?? "" }}
                    onFinish={({ reason }) => block.mutate({ key: plugin.key, reason })}>
                    <Form.Item name="reason" label={t("control.reason")} extra={t("control.reasonHint")} rules={[{ required: true, whitespace: true, message: t("control.reasonRequired") }]}>
                        <Input.TextArea autoFocus maxLength={300} showCount rows={3} />
                    </Form.Item>
                </Form>
            </Modal>
        </>
    )
}

export function UnblockPluginButton({ plugin }: { plugin: AdminPlugin }) {
    const { message } = App.useApp()
    const { t } = useTranslation("admin")
    const nameOf = usePluginName()
    const restartNote = useRestartNote()
    const unblock = useMutation(orpc.plugins.unblock.mutationOptions({
        onSuccess: () => message.success(t("control.turnedOn", { plugin: nameOf(plugin.key) })),
        onError: error => message.error(messageOf(error)),
        onSettled: refresh,
    }))
    const label = t(plugin.inCatalog ? "control.turnOn" : "control.remove")
    return (
        <Popconfirm title={t(plugin.inCatalog ? "control.turnOnOf" : "control.removeOf", { plugin: nameOf(plugin.key) })} okText={label}
            description={plugin.inCatalog ? restartNote(plugin.running) : undefined} onConfirm={() => unblock.mutateAsync({ key: plugin.key }).catch(() => {})}>
            <Button type={plugin.inCatalog ? "primary" : "default"} loading={unblock.isPending}>{label}</Button>
        </Popconfirm>
    )
}

/** On every admin page while a plugin is off, so nobody forgets to turn it on again. */
export function ActiveBlocks() {
    const { t, i18n } = useTranslation("admin")
    const nameOf = usePluginName()
    const signedIn = !!useMe().data
    const plugins = useQuery({ ...pluginsQuery(), enabled: signedIn })
    const off = plugins.data?.filter(plugin => plugin.block) ?? []
    if (!off.length)
        return null
    const names = new Intl.ListFormat(i18n.language).format(off.map(plugin => nameOf(plugin.key)))
    return <Alert type="error" showIcon style={{ marginBottom: 16 }} title={t("control.active", { plugins: names })} action={<Link to="/control">{t("nav.control")}</Link>} />
}
