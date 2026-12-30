import { useMutation, useQuery } from "@tanstack/react-query"
import { App, Alert, Button, Drawer, Form, Grid, Input, Select, Space, Switch } from "antd"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import type { PublicAccount } from "@gge/contracts"
import { messageOf, SigilStatus } from "@gge/ui"
import { orpc } from "../api.ts"
import { pluginFormValues, toPluginSettings } from "../plugin-values.ts"
import { refreshLicences } from "../use-billing.ts"

type Values = { name: string; serverId: number; password?: string; externalEvent: boolean }

export function AccountDrawer({ open, account, twinOf, onClose }: { open: boolean; account?: PublicAccount; twinOf?: PublicAccount; onClose: () => void }) {
    const { message, modal } = App.useApp()
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const [form] = Form.useForm<Values>()
    const servers = useQuery(orpc.servers.list.queryOptions())
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const isNew = !account
    const phone = !Grid.useBreakpoint().md
    // `account` is as it was when the drawer opened, so the form isn't reset under the player. The status shown is the current one.
    const current = useQuery({ ...orpc.accounts.list.queryOptions(), select: list => list.find(a => a.id === account?.id), enabled: Boolean(account) }).data ?? account

    useEffect(() => {
        if (!open)
            return
        form.resetFields()
        form.setFieldsValue({
            name: account?.name ?? twinOf?.name ?? "",
            serverId: account?.serverId ?? twinOf?.serverId,
            externalEvent: account?.externalEvent ?? Boolean(twinOf),
        })
    }, [open, account, twinOf, form])

    const done = (text: string) => {
        refreshLicences()
        message.success(text)
        onClose()
    }
    const create = useMutation(orpc.accounts.create.mutationOptions({ onSuccess: a => done(t("drawer.added", { name: a.name })) }))
    const update = useMutation(orpc.accounts.update.mutationOptions({ onSuccess: a => {
        done(t("drawer.saved", { name: a.name }))
        if (a.licenceReturned)
            message.info(t("licences.returnedRename", { name: a.name }), 8)
    } }))
    const saving = create.isPending || update.isPending
    const error = create.error ?? update.error

    function save(values: Values) {
        if (isNew)
            create.mutate({
                name: values.name, serverId: values.serverId, password: values.password!, externalEvent: values.externalEvent,
                plugins: toPluginSettings(catalog.data ?? [], pluginFormValues(catalog.data ?? [])),
            })
        else
            update.mutate({ id: account.id, name: values.name, serverId: values.serverId, externalEvent: values.externalEvent, ...(values.password ? { password: values.password } : {}) })
    }

    function close() {
        if (!form.isFieldsTouched())
            return onClose()
        modal.confirm({
            title: t("drawer.discardTitle"),
            content: t("drawer.discardBody"),
            okText: t("drawer.discard"),
            okButtonProps: { danger: true },
            cancelText: t("drawer.keepEditing"),
            onOk: onClose,
        })
    }

    return (
        <Drawer open={open} onClose={close} size={phone ? "100%" : 720} destroyOnHidden
            title={<Space wrap size={[12, 4]}>
                <span className="gge-display">{isNew ? (twinOf ? t("account.addTwinFor", { name: twinOf.name }) : t("drawer.titleNew")) : account.name}</span>
                {current?.entitled && <SigilStatus state={current.status?.actualState} detail={current.status?.lastError} sleepingUntil={current.sleepingUntil} />}
            </Space>}
            footer={<Space style={{ width: "100%", justifyContent: "flex-end" }}>
                <Button onClick={close}>{tc("action.cancel")}</Button>
                <Button type="primary" loading={saving} onClick={() => form.submit()} className="gge-press">{isNew ? t("account.add") : t("drawer.saveChanges")}</Button>
            </Space>}>
            <Form form={form} layout="vertical" requiredMark={false} onFinish={save} disabled={saving}>
                {error && <Alert type="error" showIcon title={messageOf(error)} style={{ marginBottom: 16 }} role="alert" />}
                <Form.Item label={t("drawer.nameLabel")} name="name" rules={[{ required: true, whitespace: true, message: t("drawer.nameRequired") }]}>
                    <Input autoComplete="off" />
                </Form.Item>
                <Form.Item label={tc("field.server")} name="serverId" rules={[{ required: true, message: t("drawer.serverRequired") }]}>
                    <Select showSearch={{ optionFilterProp: "label" }} loading={servers.isPending} placeholder={t("drawer.serverPlaceholder")}
                        options={servers.data?.map(s => ({ value: s.id, label: s.label }))} />
                </Form.Item>
                <Form.Item label={isNew ? t("drawer.passwordNew") : t("drawer.passwordEdit")} name="password"
                    extra={isNew ? t("drawer.passwordHintNew") : t("drawer.passwordHintEdit")}
                    rules={isNew ? [{ required: true, message: t("drawer.passwordRequired") }] : []}>
                    <Input.Password autoComplete="new-password" placeholder={isNew ? undefined : t("drawer.passwordUnchanged")} />
                </Form.Item>
                <Form.Item label={t("drawer.eventLabel")} name="externalEvent" valuePropName="checked" extra={t("drawer.eventHint")}>
                    <Switch />
                </Form.Item>
            </Form>
        </Drawer>
    )
}
