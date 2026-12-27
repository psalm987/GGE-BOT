import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Card, Progress, Skeleton, Tabs, Tag, Typography, type FormInstance } from "antd"
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useSearchParams } from "react-router"
import { CommanderMap, type ModuleDef, type PluginCatalogEntry, type PublicAccount } from "@gge/contracts"
import { messageOf, ParchmentCard } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { commandHref } from "../nav.ts"
import { ComingSoon } from "./ComingSoon.tsx"
import { useCurrentAccount } from "../current-account.tsx"
import { GlobalCard, KingdomPanel, SoonCard } from "../components/KingdomPanels.tsx"
import { CommanderPicker } from "../components/CommanderPicker.tsx"
import { GateCosts } from "../components/GateCosts.tsx"
import { CopyToAll } from "../components/PluginOptionField.tsx"
import { OverseersCard } from "../components/OverseersCard.tsx"
import { RiftCard } from "../components/RiftCard.tsx"
import { WheelWinnings } from "../components/WheelWinnings.tsx"
import { PluginSection } from "../components/PluginSection.tsx"
import { PanelFooter, PanelHeader } from "../components/PanelChrome.tsx"
import { AttackAwareSwitch, BreaksPeaceTag, PluginStatusPill, usePluginPill } from "../components/PluginPanels.tsx"
import { attackPluginsOn, changeCount, changedPlugins, commanderPlugins, commandersDiffer, dailyAsked, moduleReducer, pluginsToSave, sharedCommanders, startModule, type ModuleState } from "../module-values.ts"
import { mapDecides } from "../commander-map.ts"
import { footerState, invalidOptions } from "../panel-model.ts"
import { cardsOf, optionsToSave, optionValues, pluginFormValues, type OptionValues } from "../plugin-values.ts"
import { setUnsaved } from "../unsaved.ts"
import "../components/module-panel.css"
import "./module.css"

export function ModuleView({ module }: { module: ModuleDef }) {
    return module.status === "live" ? <LiveModule module={module} /> : <SoonModule module={module} />
}

function SoonModule({ module }: { module: ModuleDef }) {
    return (
        <div className="gge-panel" data-inline="">
            <PanelHeader module={module} />
            <div className="gge-panel-body"><ComingSoon module={module} intro={false} /></div>
        </div>
    )
}

function LiveModule({ module }: { module: ModuleDef }) {
    const account = useCurrentAccount()
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const attackLimit = useQuery(orpc.plugins.attackLimit.queryOptions())
    const entries = useMemo(() => module.plugins.flatMap(key => catalog.data?.find(e => e.key === key && !e.hidden) ?? []), [module, catalog.data])

    if (module.devOnly && catalog.data && !entries.length) return <Navigate to={commandHref(account.id)} replace />
    if (catalog.isPending) return <div className="gge-panel" data-inline=""><div className="gge-panel-body"><Skeleton active paragraph={{ rows: 8 }} /></div></div>
    return <ModuleBody module={module} entries={entries} catalog={catalog.data!} account={account} attackLimit={attackLimit.data ?? null} />
}

function ModuleBody({ module, entries, catalog, account, attackLimit }: {
    module: ModuleDef; entries: PluginCatalogEntry[]; catalog: PluginCatalogEntry[]; account: PublicAccount; attackLimit: number | null
}) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const { message } = App.useApp()
    const [params, setParams] = useSearchParams()
    const [state, dispatch] = useReducer(moduleReducer, undefined, () => startModule(entries, account.plugins))
    const [resetKey, setResetKey] = useState(0)
    const pickerPlugins = useMemo(() => commanderPlugins(entries), [entries])
    const mapDef = catalog.find(entry => entry.key === "commander")?.options.flatMap(def => def.type === "CommanderMap" ? [def] : [])[0]
    const [mixed, setMixed] = useState(() => commandersDiffer(entries, pluginFormValues(entries, account.plugins)))
    const forms = useRef(new Map<string, FormInstance>())
    const dirty = changedPlugins(entries, state).length > 0
    const invalid = entries.flatMap(entry => invalidOptions(entry, state.values[entry.key]?.options))

    useEffect(() => {
        setUnsaved(dirty)
        return () => setUnsaved(false)
    }, [dirty])
    useEffect(() => {
        if (!dirty) return
        const warn = (e: BeforeUnloadEvent) => e.preventDefault()
        window.addEventListener("beforeunload", warn)
        return () => window.removeEventListener("beforeunload", warn)
    }, [dirty])

    const save = useMutation(orpc.accounts.update.mutationOptions({
        onSuccess: () => {
            dispatch({ type: "saved" })
            setMixed(false)
            // The banner about blocked plugins follows which ones are on.
            for (const queryKey of [orpc.accounts.list.key(), orpc.alerts.key()])
                void queryClient.invalidateQueries({ queryKey })
            message.success(t("module.saved", { name: account.name }))
        },
        onError: error => message.error(messageOf(error)),
    }))
    async function onSave() {
        const valid = await Promise.all([...forms.current.values()].map(form => form.validateFields().then(() => true, () => false)))
        if (valid.includes(false)) return void message.error(t("module.fixErrors"))
        save.mutate({ id: account.id, plugins: pluginsToSave(account.plugins, entries, state.values) })
    }
    function discard() {
        dispatch({ type: "discard" })
        setResetKey(n => n + 1)
    }
    function cancel() {
        discard()
        setUnsaved(false)
    }

    const attackEntries = entries.filter(e => e.category === "attack" && !e.force)
    const on = attackPluginsOn(catalog, account?.plugins ?? {}, state.values)
    const atLimit = attackLimit !== null && on >= attackLimit
    const castles = account?.status?.castles ?? []
    // The gate card reads the settings as the bot would get them, so a cleared field shows its default.
    const autoStation = entries.find(entry => entry.key === "autoStation")

    const sections = entries.map(entry => (
        <PluginSection key={`${entry.key}-${resetKey}`} entry={entry} state={state} disabled={save.isPending} grouped
            castles={castles} accountId={account?.id}
            register={form => form ? forms.current.set(entry.key, form) : forms.current.delete(entry.key)}
            onOptions={options => dispatch({ type: "options", plugin: entry.key, options })} />
    ))
    const cards = entries.flatMap(entry => cardsOf(entry).map(card => (
        <PluginSection key={`${entry.key}-${card}-${resetKey}`} entry={entry} card={card} state={state} disabled={save.isPending} grouped
            castles={castles} accountId={account?.id}
            register={form => form ? forms.current.set(`${entry.key}:${card}`, form) : forms.current.delete(`${entry.key}:${card}`)}
            onOptions={options => dispatch({ type: "options", plugin: entry.key, options })} />
    )))
    const changed = new Set(changedPlugins(entries, state))
    const byKingdom = module.tabs === "kingdoms"
    const commanders = sharedCommanders(entries, state.values)
    const vipDef = entries.find(e => e.key === pickerPlugins[0]?.plugin)?.options.find(def => def.key === pickerPlugins[0]?.vip)
    /** One option's value, put into every plugin of the page: the forms that are drawn, and the page's own state. */
    function copyToAll(key: string, value: unknown) {
        for (const entry of entries) {
            forms.current.get(entry.key)?.setFieldValue(["options", key], value)
            dispatch({ type: "options", plugin: entry.key, options: { ...state.values[entry.key]?.options, [key]: value as OptionValues[string] } })
        }
        message.success(t(each === "events" ? "plugins.copiedToAllEvents" : "plugins.copiedToAll", { label: tb(key, { defaultValue: key }) }))
    }
    const each = module.global?.each ?? "kingdoms"
    const tabbed = module.tabs === "per-plugin" && entries.length > 1 && (
        <Tabs activeKey={entries.find(entry => entry.key === params.get("tab"))?.key ?? entries[0]!.key}
            onChange={tab => setParams(current => { current.set("tab", tab); return current }, { replace: true })}
            items={entries.map((entry, i) => ({
            key: entry.key, forceRender: true, children: sections[i],
            label: <span>{tb(entry.key, { defaultValue: entry.key })}{changed.has(entry.key) && <Tag color="gold" style={{ marginInlineStart: 8 }}>{t("module.changed")}</Tag>}</span>,
        }))} />
    )

    const single = entries.length === 1 ? entries[0]! : null
    const showStatus = attackEntries.length > 0 || Boolean(autoStation) || entries.length > 1
    const enable = single && (
        <HeaderSwitch entry={single} account={account} state={state} blocked={single.category === "attack" && atLimit} readOnly={save.isPending}
            onEnabled={enabled => dispatch({ type: "enabled", plugin: single.key, enabled })} />
    )

    const settings = (
        <>
            {showStatus && (
                <ParchmentCard title={t("module.status")}>
                    {attackEntries.length > 0 && (
                        <div className="gge-module-cap">
                            <Typography.Text type={attackLimit !== null && on > attackLimit ? "danger" : "secondary"}>
                                {attackLimit !== null ? t("plugins.attackCountLimited", { count: on, limit: attackLimit }) : t("plugins.attackCount", { count: on })}
                            </Typography.Text>
                            {attackLimit !== null && <Progress percent={Math.min(100, Math.round(on / attackLimit * 100))} showInfo={false} size="small" status={on > attackLimit ? "exception" : atLimit ? "active" : "normal"}
                                aria-label={t("plugins.attackCountLimited", { count: on, limit: attackLimit })} />}
                        </div>
                    )}
                    {!byKingdom && entries.length > 1 && entries.map(entry => <StatusRow key={entry.key} entry={entry} account={account} state={state} blocked={entry.category === "attack" && atLimit}
                        onEnabled={enabled => dispatch({ type: "enabled", plugin: entry.key, enabled })} readOnly={save.isPending} />)}
                    {account && autoStation && <GateCosts status={account.status} options={optionValues(autoStation, optionsToSave(autoStation, state.values[autoStation.key]?.options))} />}
                </ParchmentCard>
            )}
            {cards}
            {module.id === "rift-raid" && <RiftCard status={account?.status?.rift ?? null} />}
            {module.id === "overseers" && (
                <OverseersCard status={account?.status?.overseers ?? null} savedOn={id => account?.plugins.overseers?.options?.[`${id}Auto`] === true} />
            )}
            <GlobalCard module={module} account={account} asked={dailyAsked(entries, state, module.global?.dailyCapOption)}
                attackLimit={(account?.plugins.attack?.options.attackLimit as string | undefined) || catalog.find(e => e.key === "attack")?.options.flatMap(def => def.key === "attackLimit" && def.type === "Text" ? def.default ?? [] : [])[0]} />

            {byKingdom
                ? <CopyToAll value={{ copy: copyToAll, each }}>
                    <div className="gge-kingdoms">
                        {entries.map((entry, i) => {
                            const kingdom = module.kingdoms![module.plugins.indexOf(entry.key)]!
                            return (
                                <KingdomSection key={entry.key} entry={entry} kingdom={kingdom} module={module} account={account} state={state} changed={changed.has(entry.key)}
                                    blocked={entry.category === "attack" && atLimit} readOnly={save.isPending} locked={castles.length > 0 && !castles.some(c => c.kingdom === kingdom)}
                                    onEnabled={enabled => dispatch({ type: "enabled", plugin: entry.key, enabled })}>
                                    {sections[i]}
                                </KingdomSection>
                            )
                        })}
                    </div>
                </CopyToAll>
                : tabbed
                ? module.global ? <CopyToAll value={{ copy: copyToAll, each }}>{tabbed}</CopyToAll> : tabbed
                : entries.map((entry, i) => entries.length > 1
                    ? <Card key={entry.key} title={<span className="gge-display">{tb(entry.key, { defaultValue: entry.key })}</span>} className="gge-gilded">{sections[i]}</Card>
                    : <ParchmentCard key={entry.key}>{sections[i]}</ParchmentCard>)}

            <SoonCard module={module} />

            {commanders && (
                <CommanderPicker list={commanders.list} vip={commanders.vip} vipMax={vipDef?.type === "Number" ? vipDef.max : 0} commanders={account?.status?.commanders ?? null}
                    disabled={save.isPending} shared={pickerPlugins.length > 1} mixed={mixed}
                    mapLink={account && mapDecides(CommanderMap.catch([]).parse(account.plugins.commander?.options.commanderMap), mapDef?.buckets ?? [], mapDef?.keepsOwnList ?? [], pickerPlugins.map(entry => entry.plugin)) ? `/a/${account.id}/settings` : undefined}
                    onChange={set => dispatch({ type: "commanders", plugins: pickerPlugins, set })} />
            )}
        </>
    )
    const onWinnings = module.id === "wheel-spin" && params.get("view") === "winnings"

    return (
        <div className="gge-panel" data-inline="">
            <PanelHeader module={module} enable={enable || undefined} />
            <div className="gge-panel-body">
                {entries.map(entry => entry.blocked && (
                    <Alert key={entry.key} type="warning" showIcon style={{ marginBottom: 16 }}
                        title={entries.length > 1 ? t("alerts.blockedPlugin", { plugin: tb(entry.key, { defaultValue: entry.key }) }) : t("plugins.blocked")}
                        description={<>{entry.blocked.reason}<br />{t("plugins.blockedBody")}</>} />
                ))}
                {module.id === "wheel-spin"
                    ? <Tabs activeKey={onWinnings ? "winnings" : "settings"}
                        onChange={view => setParams(current => { current.set("view", view); return current }, { replace: true })}
                        items={[
                            { key: "settings", label: t("wheelWins.tab.settings"), forceRender: true, children: <div className="gge-module-view">{settings}</div> },
                            { key: "winnings", label: t("wheelWins.tab.winnings"), children: <WheelWinnings accountId={account.id} running={account.status?.actualState === "running"} /> },
                        ]} />
                    : settings}
            </div>
            {(!onWinnings || dirty) && <PanelFooter state={footerState(changeCount(entries, state), invalid)} saving={save.isPending} cancelDisabled={!dirty}
                onCancel={cancel} onSave={() => void onSave()} />}
        </div>
    )
}

function KingdomSection({ entry, kingdom, module, account, state, changed, blocked, readOnly, locked, onEnabled, children }: {
    entry: PluginCatalogEntry; kingdom: number; module: ModuleDef; account: PublicAccount | undefined; state: ModuleState; changed: boolean
    blocked: boolean; readOnly: boolean; locked: boolean; onEnabled: (enabled: boolean) => void; children: ReactNode
}) {
    const enabled = Boolean(state.values[entry.key]?.enabled)
    const botRunning = account?.status?.actualState === "running"
    const pill = usePluginPill(enabled, botRunning, botRunning ? account?.status?.pluginStates?.[entry.key] : undefined)
    return (
        <KingdomPanel kingdom={kingdom} icon={module.icon} enabled={enabled} onEnabled={onEnabled} blocked={blocked} readOnly={readOnly} changed={changed}
            pill={account && enabled && botRunning ? pill : null} locked={locked}>
            {children}
        </KingdomPanel>
    )
}

/** The switch of a module with one plugin, for the panel's header, with the plugin's state beside it while it runs. */
function HeaderSwitch({ entry, account, state, blocked, onEnabled, readOnly }: {
    entry: PluginCatalogEntry; account: PublicAccount | undefined; state: ModuleState; blocked: boolean; onEnabled: (enabled: boolean) => void; readOnly: boolean
}) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const enabled = entry.force || Boolean(state.values[entry.key]?.enabled)
    const botRunning = account?.status?.actualState === "running"
    const pill = usePluginPill(enabled, botRunning, botRunning ? account?.status?.pluginStates?.[entry.key] : undefined)
    return (
        <>
            {enabled && botRunning && pill && <PluginStatusPill state={pill.state} />}
            {entry.force
                ? <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t("plugins.alwaysOn")}</Tag>
                : <span className="gge-panel-switch"><AttackAwareSwitch label={tb(entry.key, { defaultValue: entry.key })} checked={enabled} disabled={readOnly} blockTurningOn={blocked} onChange={onEnabled} /></span>}
        </>
    )
}

function StatusRow({ entry, account, state, blocked, onEnabled, readOnly }: {
    entry: PluginCatalogEntry; account: PublicAccount | undefined; state: ModuleState; blocked: boolean; onEnabled: (enabled: boolean) => void; readOnly: boolean
}) {
    const { t } = useTranslation("bot")
    const { t: tc } = useTranslation("client")
    const label = t(entry.key, { defaultValue: entry.key })
    const enabled = entry.force || Boolean(state.values[entry.key]?.enabled)
    const botRunning = account?.status?.actualState === "running"
    const pill = usePluginPill(enabled, botRunning, botRunning ? account?.status?.pluginStates?.[entry.key] : undefined)
    return (
        <div className="gge-module-plugin-row">
            {entry.force
                ? <Tag color="gold" style={{ marginInlineEnd: 0 }}>{tc("plugins.alwaysOn")}</Tag>
                : <AttackAwareSwitch label={label} checked={enabled} onChange={onEnabled} blockTurningOn={blocked} disabled={readOnly} />}
            <span className="gge-module-plugin-name">{label}</span>
            {entry.breaksPeace && <BreaksPeaceTag />}
            {account && enabled && botRunning && pill && <PluginStatusPill state={pill.state} />}
            {account && enabled && botRunning && pill?.reason && <span style={{ flexBasis: "100%", color: "var(--gge-muted)", fontSize: 14 }}>{pill.reason}</span>}
        </div>
    )
}
