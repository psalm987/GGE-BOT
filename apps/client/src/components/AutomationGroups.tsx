import { DownOutlined } from "@ant-design/icons"
import { Button, Tag, Typography } from "antd"
import { useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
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
    account: PublicAccount | undefined
    attackFull: boolean
    disabled: boolean
    onToggle: (plugin: string, on: boolean) => void
    onOpenModule: ((moduleId: string) => void) | undefined
}

/**
 * Every module as a card, in sections that open and close. `values` holds each plugin's switch, which `onToggle` changes:
 * the page saves at once, and the account's side panel writes it into its form. `onOpenModule` leads to a module's own page.
 * The account is for what the plugins report, and `problems` names the plugins it has problems with.
 */
export function AutomationGroups({ catalog, values, account, problems, attackLimit, disabled = false, onToggle, onOpenModule }: {
    catalog: PluginCatalogEntry[]
    values: PluginFormValues
    account: PublicAccount | undefined
    problems: ReadonlySet<string>
    attackLimit: number | null
    disabled?: boolean
    onToggle: (plugin: string, on: boolean) => void
    onOpenModule?: (moduleId: string) => void
}) {
    const botRunning = account?.status?.actualState === "running"
    const groups = automationGroups({ catalog, values, states: botRunning ? account?.status?.pluginStates : undefined, botRunning, problems })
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
    // A group opens once one of its cards is on, which the account's side panel learns a moment after it mounts, and then stays open until the player closes it.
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
            <ul id={body} className="gge-auto-cards" hidden={!open}>
                {group.cards.map(card => <li key={card.module.id}><ModuleCard card={card} {...shared} /></li>)}
            </ul>
        </section>
    )
}

function ModuleCard({ card, catalog, account, attackFull, disabled, onToggle, onOpenModule }: { card: AutomationCard } & Shared) {
    const { t } = useTranslation("client")
    const { module, plugins } = card
    const name = t(`modules.${module.id}.name`)
    const single = plugins.length === 1 ? plugins[0]! : null
    const row = (plugin: AutomationPlugin, alone: boolean) => (
        <PluginRow key={plugin.key} plugin={plugin} entry={catalog.find(e => e.key === plugin.key)} account={account} alone={alone}
            attackFull={attackFull} disabled={disabled} onToggle={onToggle} />
    )
    return (
        <article className="gge-auto-card" data-state={card.state} data-attention={cardNeedsAttention(card.state) || undefined} aria-label={name}>
            <header className="gge-auto-card-head">
                <Icon icon={module.icon} size={32} />
                <h3 className="gge-auto-card-name gge-display">{module.status === "soon" ? <Link to={`/m/${module.id}`}>{name}</Link> : name}</h3>
                {module.status === "soon" && <Tag style={{ marginInlineEnd: 0 }}>{t("modules.soonTag")}</Tag>}
                {single && <PluginSwitch plugin={single} entry={catalog.find(e => e.key === single.key)} attackFull={attackFull} disabled={disabled} onToggle={onToggle} />}
            </header>
            <p className="gge-auto-card-text">{t(`modules.${module.id}.description`)}</p>
            {single && row(single, true)}
            {plugins.length > 1 && (
                <>
                    <span className="gge-auto-card-count">{t("automation.card.someOn", { on: card.on, total: plugins.length })}</span>
                    <ul className="gge-auto-plugins">{plugins.map(plugin => <li key={plugin.key}>{row(plugin, false)}</li>)}</ul>
                </>
            )}
            {module.status === "live" && onOpenModule && card.configurable && (
                <Button className="gge-auto-card-button" aria-label={t(card.on ? "automation.card.editFor" : "automation.card.setUpFor", { name })} onClick={() => onOpenModule(module.id)}>
                    {t(card.on ? "automation.card.edit" : "automation.card.setUp")}
                </Button>
            )}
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

/**
 * One plugin of a card: its state in the plugin's own words. On a card with several plugins it also has the plugin's switch and
 * name. A card with one plugin has the switch in its header already.
 */
function PluginRow({ plugin, entry, account, alone, attackFull, disabled, onToggle }: {
    plugin: AutomationPlugin; entry: PluginCatalogEntry | undefined; account: PublicAccount | undefined; alone: boolean
    attackFull: boolean; disabled: boolean; onToggle: (plugin: string, on: boolean) => void
}) {
    const { t } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const running = account?.status?.actualState === "running"
    const pill = usePluginPill(plugin.on, running, running ? account?.status?.pluginStates?.[plugin.key] : undefined)
    return (
        <div className="gge-auto-plugin" data-alone={alone || undefined}>
            {!alone && <PluginSwitch plugin={plugin} entry={entry} attackFull={attackFull} disabled={disabled} onToggle={onToggle} />}
            {!alone && <span className="gge-auto-plugin-name">{tb(plugin.key, { defaultValue: plugin.key })}</span>}
            {entry?.breaksPeace && <BreaksPeaceTag />}
            {pill && (alone || plugin.on) && <PluginStatusPill state={pill.state} />}
            {plugin.problem && <Tag color="gold" style={{ marginInlineEnd: 0 }}>{t("automation.card.problem")}</Tag>}
            {alone && plugin.on && pill?.reason && <span className="gge-auto-plugin-reason">{pill.reason}</span>}
        </div>
    )
}
