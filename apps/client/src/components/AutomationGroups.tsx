import { DownOutlined, SettingOutlined } from "@ant-design/icons"
import { Button, Tag, Typography } from "antd"
import { useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import type { PluginCatalogEntry, PublicAccount } from "@gge/contracts"
import { Icon } from "@gge/ui"
import { automationGroups, cardNeedsAttention, type AutomationCard, type AutomationGroup, type AutomationPlugin } from "../automation-model.ts"
import { attackPluginsOn } from "../module-values.ts"
import type { PluginFormValues } from "../plugin-values.ts"
import { AttackAwareSwitch, BreaksPeaceTag, PluginStatusPill, usePluginPill } from "./PluginPanels.tsx"
import "./automation.css"

const OPEN_KEY = "gge.automationOpen"
const readOpen = (): Record<string, boolean> => {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}")
        return typeof stored === "object" && stored !== null ? stored as Record<string, boolean> : {}
    } catch { return {} }
}
const rememberOpen = (group: string, open: boolean) => { try { localStorage.setItem(OPEN_KEY, JSON.stringify({ ...readOpen(), [group]: open })) } catch { /* the pick just isn't remembered */ } }

/** How many attack plugins are on against the account's limit. */
export function AttackCount({ catalog, values, limit }: { catalog: PluginCatalogEntry[]; values: PluginFormValues; limit: number | null }) {
    const { t } = useTranslation("client")
    const count = attackPluginsOn(catalog, {}, values)
    if (!catalog.some(entry => entry.category === "attack" && !entry.force && !entry.hidden)) return null
    return (
        <Typography.Paragraph type={limit !== null && count > limit ? "danger" : "secondary"} style={{ marginBottom: 8 }}>
            {limit !== null ? t("plugins.attackCountLimited", { count, limit }) : t("plugins.attackCount", { count })}
        </Typography.Paragraph>
    )
}

type Shared = {
    catalog: PluginCatalogEntry[]
    account: PublicAccount
    attackFull: boolean
    disabled: boolean
    onToggle: (plugin: string, on: boolean) => void
    onOpenModule: (moduleId: string) => void
}

export function AutomationGroups({ catalog, values, account, problems, attackLimit, disabled = false, onToggle, onOpenModule }: {
    catalog: PluginCatalogEntry[]
    values: PluginFormValues
    account: PublicAccount
    problems: ReadonlySet<string>
    attackLimit: number | null
    disabled?: boolean
    onToggle: (plugin: string, on: boolean) => void
    onOpenModule: (moduleId: string) => void
}) {
    const botRunning = account.status?.actualState === "running"
    const groups = automationGroups({ catalog, values, states: botRunning ? account.status?.pluginStates : undefined, botRunning, problems })
    const attackFull = attackLimit !== null && attackPluginsOn(catalog, {}, values) >= attackLimit
    return (
        <div className="gge-auto">
            {groups.map(group => <GroupSection key={group.id} group={group} catalog={catalog} account={account} attackFull={attackFull} disabled={disabled} onToggle={onToggle} onOpenModule={onOpenModule} />)}
        </div>
    )
}

function GroupSection({ group, ...shared }: { group: AutomationGroup } & Shared) {
    const { t } = useTranslation("client")
    const [chosen, setChosen] = useState(() => readOpen()[group.id])
    // A group opens once one of its rows is on, which the account's side panel learns a moment after it mounts, and then stays open until the player closes it.
    const wasOn = useRef(false)
    if (group.startsOpen) wasOn.current = true
    const open = chosen ?? wasOn.current
    const body = useId()
    const name = t(`automation.group.${group.id}`)
    const counts = group.id === "soon" ? String(group.cards.length) : t("automation.group.counts", { on: group.on, attention: group.attention, off: group.off })
    return (
        <section className="gge-auto-group" data-open={open ? "" : undefined} aria-label={name}>
            <h2 className="gge-auto-group-title">
                <button type="button" className="gge-auto-group-toggle" aria-expanded={open} aria-controls={body}
                    onClick={() => { rememberOpen(group.id, !open); setChosen(!open) }}>
                    <Icon icon={group.cards[0]!.module.icon} size={28} />
                    <span className="gge-auto-group-name gge-display">{name}</span>
                    <span className="gge-auto-group-counts">{counts}</span>
                    <DownOutlined aria-hidden className="gge-auto-chevron" />
                </button>
            </h2>
            <ul id={body} className="gge-auto-rows" hidden={!open}>
                {group.cards.map(card => <li key={card.module.id}><ModuleRow card={card} {...shared} /></li>)}
            </ul>
        </section>
    )
}

/**
 * One module as a line: the switch of a module with one plugin, the icon, the name, and the state of what is on, then the
 * gear that opens the module's settings. A module with several plugins says how many are on and names each one that is.
 */
function ModuleRow({ card, catalog, account, attackFull, disabled, onToggle, onOpenModule }: { card: AutomationCard } & Shared) {
    const { t } = useTranslation("client")
    const { module, plugins } = card
    const name = t(`modules.${module.id}.name`)
    const single = plugins.length === 1 ? plugins[0]! : null
    return (
        <article className="gge-auto-row" data-state={card.state} data-attention={cardNeedsAttention(card.state) || undefined} aria-label={name}>
            {single && <span className="gge-auto-switch"><PluginSwitch plugin={single} entry={catalog.find(e => e.key === single.key)} attackFull={attackFull} disabled={disabled} onToggle={onToggle} /></span>}
            <Icon icon={module.icon} size={32} />
            <div className="gge-auto-row-main">
                <h3 className="gge-auto-row-name gge-display">{name}</h3>
                {module.status === "soon" && <Tag style={{ marginInlineEnd: 0 }}>{t("modules.soonTag")}</Tag>}
                {single && <PluginState plugin={single} entry={catalog.find(e => e.key === single.key)} account={account} />}
                {plugins.length > 1 && <span className="gge-auto-row-count">{t("automation.card.someOn", { on: card.on, total: plugins.length })}</span>}
                {plugins.length > 1 && plugins.filter(plugin => plugin.on).map(plugin => <PluginChip key={plugin.key} plugin={plugin} account={account} />)}
            </div>
            <Button className="gge-auto-gear" icon={<SettingOutlined />} data-module-gear={module.id} aria-label={t("automation.row.settingsFor", { name })} onClick={() => onOpenModule(module.id)} />
        </article>
    )
}

/** A plugin's switch, named for the plugin, or the tag a plugin that can't be switched off wears. */
function PluginSwitch({ plugin, entry, attackFull, disabled, onToggle }: { plugin: AutomationPlugin; entry: PluginCatalogEntry | undefined; attackFull: boolean; disabled: boolean; onToggle: (plugin: string, on: boolean) => void }) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    if (plugin.force) return <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t("plugins.alwaysOn")}</Tag>
    return (
        <AttackAwareSwitch label={tb(plugin.key, { defaultValue: plugin.key })} checked={plugin.on} disabled={disabled}
            blockTurningOn={entry?.category === "attack" && attackFull} onChange={on => onToggle(plugin.key, on)} />
    )
}

/** The state of a module's one plugin in the plugin's own words, and a tag when the account's problems name it. */
function PluginState({ plugin, entry, account }: { plugin: AutomationPlugin; entry: PluginCatalogEntry | undefined; account: PublicAccount }) {
    const { t } = useTranslation("client")
    const running = account.status?.actualState === "running"
    const pill = usePluginPill(plugin.on, running, running ? account.status?.pluginStates?.[plugin.key] : undefined)
    return (
        <>
            {entry?.breaksPeace && <BreaksPeaceTag />}
            {pill && <PluginStatusPill state={pill.state} />}
            {plugin.problem && <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t("automation.card.problem")}</Tag>}
            {plugin.on && pill?.reason && <span className="gge-auto-row-reason">{pill.reason}</span>}
        </>
    )
}

/** One plugin of a module that is on: its name and its state. */
function PluginChip({ plugin, account }: { plugin: AutomationPlugin; account: PublicAccount }) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const running = account.status?.actualState === "running"
    const pill = usePluginPill(plugin.on, running, running ? account.status?.pluginStates?.[plugin.key] : undefined)
    return (
        <span className="gge-auto-chip">
            <span className="gge-auto-chip-name">{tb(plugin.key, { defaultValue: plugin.key })}</span>
            {pill && <PluginStatusPill state={pill.state} />}
            {plugin.problem && <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t("automation.card.problem")}</Tag>}
        </span>
    )
}
