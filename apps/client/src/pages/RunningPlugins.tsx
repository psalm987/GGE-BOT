import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Skeleton, Switch, Tag, Typography } from "antd"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import type { PublicAccount } from "@gge/contracts"
import { Icon, messageOf, ParchmentCard } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { PanelFooter } from "../components/PanelChrome.tsx"
import { BreaksPeaceTag, PluginStatusPill, usePluginPill } from "../components/PluginPanels.tsx"
import { useGuardedNavigate } from "../components/Shell.tsx"
import { useCurrentAccount } from "../current-account.tsx"
import { moduleHref } from "../nav.ts"
import { runningPlugins, withTurnedOff, type RunningPlugin } from "../running-plugins.ts"
import { setUnsaved } from "../unsaved.ts"
import "./module.css"

/** Every plugin of the account that is on, whatever page its settings are on. Switches are saved together, so turning off several restarts the bot once. */
export function RunningPlugins() {
    const { t } = useTranslation("client")
    const { message } = App.useApp()
    const account = useCurrentAccount()
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const running = useMemo(() => runningPlugins(catalog.data ?? [], account.plugins), [catalog.data, account.plugins])
    const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
    // A plugin turned off meanwhile elsewhere is no change of this page.
    const off = useMemo(() => new Set(running.map(({ entry }) => entry.key).filter(key => picked.has(key))), [running, picked])
    const dirty = off.size > 0
    useEffect(() => {
        setUnsaved(dirty)
        return () => setUnsaved(false)
    }, [dirty])
    const save = useMutation(orpc.accounts.update.mutationOptions({
        onSuccess: async () => {
            await Promise.all([orpc.accounts.list.key(), orpc.alerts.key()].map(queryKey => queryClient.invalidateQueries({ queryKey })))
            setPicked(new Set())
            message.success(t("module.saved", { name: account.name }))
        },
        onError: error => message.error(messageOf(error)),
    }))
    if (catalog.isPending) return <Skeleton active paragraph={{ rows: 8 }} />
    return (
        <div className="gge-panel" data-inline="">
            <div className="gge-panel-body">
                <RunningList account={account} running={running} off={off} disabled={save.isPending}
                    onSwitch={(key, on) => setPicked(before => { const next = new Set(before); if (on) next.delete(key); else next.add(key); return next })} />
            </div>
            {running.length > 0 && <PanelFooter state={dirty ? { kind: "changes", count: off.size } : { kind: "clean" }} saving={save.isPending} cancelDisabled={!dirty}
                onCancel={() => setPicked(new Set())} onSave={() => save.mutate({ id: account.id, plugins: withTurnedOff(account.plugins, off) })} />}
        </div>
    )
}

export function RunningList({ account, running, off, disabled, onSwitch }: {
    account: PublicAccount; running: RunningPlugin[]; off: ReadonlySet<string>; disabled: boolean; onSwitch: (key: string, on: boolean) => void
}) {
    const { t } = useTranslation("client")
    const botRunning = account.status?.actualState === "running"
    if (running.length === 0) return <Typography.Text type="secondary">{t("running.empty")}</Typography.Text>
    return (
        <>
            {!botRunning && <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t("running.botStopped")} />}
            <ParchmentCard>
                <div className="gge-running">
                    {running.map(plugin => (
                        <RunningRow key={plugin.entry.key} plugin={plugin} account={account} botRunning={botRunning} on={!off.has(plugin.entry.key)} disabled={disabled}
                            onSwitch={on => onSwitch(plugin.entry.key, on)} />
                    ))}
                </div>
            </ParchmentCard>
        </>
    )
}

function RunningRow({ plugin: { entry, module }, account, botRunning, on, disabled, onSwitch }: {
    plugin: RunningPlugin; account: PublicAccount; botRunning: boolean; on: boolean; disabled: boolean; onSwitch: (on: boolean) => void
}) {
    const { t } = useTranslation("client")
    const { t: tc } = useTranslation("common")
    const { t: tb } = useTranslation("bot")
    const navigate = useGuardedNavigate()
    const label = tb(entry.key, { defaultValue: entry.key })
    const pill = usePluginPill(on, botRunning, account.status?.pluginStates?.[entry.key])
    const href = moduleHref(account.id, module, module.plugins.length > 1 ? entry.key : undefined)
    const live = on && botRunning && !entry.blocked ? pill : null
    return (
        <div className="gge-module-plugin-row" data-plugin={entry.key}>
            <Switch size="small" aria-label={t("plugins.enable", { label })} checked={on} disabled={disabled} onChange={onSwitch} />
            <Icon icon={module.icon} size={24} />
            <span className="gge-module-plugin-name">{label}</span>
            {entry.breaksPeace && <BreaksPeaceTag />}
            {entry.blocked ? <Tag style={{ marginInlineEnd: 0 }}>{t("plugins.blocked")}</Tag> : live && <PluginStatusPill state={live.state} />}
            <Button type="link" href={href} aria-label={`${tc("nav.settings")}: ${label}`} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); navigate(href) }}>{tc("nav.settings")}</Button>
            {live?.reason && <span className="gge-running-reason">{live.reason}</span>}
        </div>
    )
}
