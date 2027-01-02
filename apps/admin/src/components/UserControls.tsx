import { CheckCircleOutlined, CrownOutlined, LogoutOutlined, SafetyOutlined, StopOutlined } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { App, Button, InputNumber, Popconfirm, Select, Space, Switch, Typography, type ButtonProps } from "antd"
import { useTranslation } from "react-i18next"
import { messageOf } from "@gge/ui"
import { client, orpc, queryClient } from "../api.ts"
import { useMe } from "../auth.tsx"
import { useAttackCapOptions } from "../pages/Settings.tsx"

export type UserRow = Awaited<ReturnType<typeof client.users.list>>["items"][number]

/** The user mutations, each of which refreshes every view of the user and the audit trail. */
export function useUserActions() {
    const { message } = App.useApp()
    const { t } = useTranslation("admin")
    const settle = (done: string) => ({
        onSuccess: () => {
            message.success(done)
            for (const queryKey of [orpc.users.list.key(), orpc.users.get.key(), orpc.billing.key(), ["audit"]])
                void queryClient.invalidateQueries({ queryKey })
        },
        onError: (error: unknown) => message.error(messageOf(error)),
    })
    return {
        setStatus: useMutation(orpc.users.setStatus.mutationOptions(settle(t("userControls.userUpdated")))),
        setRole: useMutation(orpc.users.setRole.mutationOptions(settle(t("userControls.roleUpdated")))),
        setMaxBots: useMutation(orpc.users.setMaxBots.mutationOptions(settle(t("userControls.botLimitUpdated")))),
        setBilling: useMutation(orpc.users.setBilling.mutationOptions(settle(t("userControls.userUpdated")))),
        setAttackCap: useMutation(orpc.users.setAttackPluginCap.mutationOptions(settle(t("userControls.attackLimitUpdated")))),
        revoke: useMutation(orpc.users.revokeSessions.mutationOptions(settle(t("userControls.signedOutEverywhere")))),
        resetTotp: useMutation(orpc.users.resetTotp.mutationOptions(settle(t("userControls.twoFactorReset")))),
    }
}

type Actions = ReturnType<typeof useUserActions>
type Controlled = { user: Pick<UserRow, "id" | "username" | "role" | "maxBots" | "billed" | "attackPluginCap">; actions: Actions }

/** Edits the plan limit when the field loses focus. */
export function BotLimitInput({ user, actions }: Controlled) {
    const { t } = useTranslation("admin")
    return (
        <InputNumber key={`${user.id}:${user.maxBots}`} size="small" min={0} max={50} precision={0} defaultValue={user.maxBots} style={{ width: 64 }}
            aria-label={t("userControls.botLimitFor", { username: user.username })} disabled={user.role === "admin"} title={user.role === "admin" ? t("userControls.adminsNoLimit") : undefined}
            onBlur={e => {
                const value = Number(e.target.value)
                if (Number.isInteger(value) && value >= 0 && value <= 50 && value !== user.maxBots)
                    actions.setMaxBots.mutate({ id: user.id, maxBots: value })
            }}
            onPressEnter={e => e.currentTarget.blur()} />
    )
}

/** Whether this user's game accounts need licences. The setting is kept while billing is off for everyone, and can only be changed while it is on. */
export function BillingSwitch({ user, actions }: Controlled) {
    const { t } = useTranslation("admin")
    const live = useQuery(orpc.billing.status.queryOptions()).data?.billingLive
    const { username, billed } = user
    const off = billed && user.role === "user"
    return (
        <Space wrap>
            <Popconfirm disabled={!live} okText={billed ? t("billing.live.off") : t("billing.live.on")} okButtonProps={{ danger: billed }}
                title={billed ? t("userControls.billingOffConfirm", { username }) : t("userControls.billingOnConfirm", { username })}
                description={off ? t("userControls.billingOffBody") : billed ? undefined : t("userControls.billingOnBody")}
                onConfirm={() => actions.setBilling.mutate({ id: user.id, billed: !billed })}>
                <Switch checked={billed} disabled={!live} loading={actions.setBilling.isPending} aria-label={t("userControls.billingFor", { username })} />
            </Popconfirm>
            <Typography.Text type="secondary">
                {live === false ? t("userControls.billingNeedsLive") : billed ? t("userControls.billingOn") : t("userPlan.adminNoPlan")}
            </Typography.Text>
        </Space>
    )
}

export function AttackCapSelect({ user, actions }: Controlled) {
    const { t } = useTranslation("admin")
    const capOptions = useAttackCapOptions()
    const defaults = useQuery(orpc.settings.get.queryOptions())
    const defaultLabel = capOptions.find(o => o.value === defaults.data?.attackPluginCap)?.label ?? "…"
    return (
        <Select size="small" style={{ width: 180 }} aria-label={t("userControls.attackLimitFor", { username: user.username })}
            value={user.attackPluginCap ?? "default"}
            options={[{ value: "default", label: t("userControls.defaultOption", { label: defaultLabel }) }, ...capOptions]}
            onChange={(value: string) => actions.setAttackCap.mutate({ id: user.id, cap: value === "default" ? null : value as NonNullable<UserRow["attackPluginCap"]> })} />
    )
}

/** Disable or enable, change role, sign out everywhere, and reset 2FA. `compact` keeps them on one line as icons, each with its name as a tooltip. */
export function UserActionButtons({ user, actions, compact = false }: { user: Pick<UserRow, "id" | "username" | "role" | "status" | "totpEnabled">; actions: Actions; compact?: boolean }) {
    const me = useMe().data
    const { t } = useTranslation("admin")
    const button = (label: string, props: ButtonProps) => compact
        ? <Button title={label} aria-label={label} {...props} />
        : <Button {...props}>{label}</Button>
    const roleLabel = user.role === "admin" ? t("userControls.makePlayer") : t("userControls.makeAdmin")
    return (
        <Space wrap={!compact} size={compact ? 4 : undefined}>
            {user.status === "active" ? (
                <Popconfirm title={t("userControls.disableConfirm", { username: user.username })} description={t("userControls.disableBody")} okText={t("userControls.disable")}
                    okButtonProps={{ danger: true }} onConfirm={() => actions.setStatus.mutate({ id: user.id, status: "disabled" })}>
                    {button(t("userControls.disable"), { danger: true, icon: <StopOutlined /> })}
                </Popconfirm>
            ) : (
                button(t("userControls.enable"), { icon: <CheckCircleOutlined />, onClick: () => actions.setStatus.mutate({ id: user.id, status: "active" }) })
            )}
            <Popconfirm title={roleLabel} description={user.username} okText={roleLabel}
                onConfirm={() => actions.setRole.mutate({ id: user.id, role: user.role === "admin" ? "user" : "admin" })}>
                {button(roleLabel, { icon: <CrownOutlined /> })}
            </Popconfirm>
            {button(t("userControls.signOutEverywhere"), { icon: <LogoutOutlined />, "aria-label": t("userControls.signOutFor", { username: user.username }), onClick: () => actions.revoke.mutate({ id: user.id }) })}
            {user.totpEnabled && user.id !== me?.id && (
                <Popconfirm title={t("userControls.reset2faConfirm", { username: user.username })} okText={t("userControls.reset2fa")} okButtonProps={{ danger: true }}
                    description={t("userControls.reset2faBody")}
                    onConfirm={() => actions.resetTotp.mutate({ id: user.id })}>
                    {button(t("userControls.reset2fa"), { icon: <SafetyOutlined />, "aria-label": t("userControls.reset2faFor", { username: user.username }) })}
                </Popconfirm>
            )}
        </Space>
    )
}
