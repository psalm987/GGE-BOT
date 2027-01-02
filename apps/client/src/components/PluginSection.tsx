import { Alert, Form, Row, Typography, type FormInstance } from "antd"
import { useEffect, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { AccountCastle, ArmyMode, PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"
import { CollapsiblePanel, ParchmentCard } from "@gge/ui"
import type { ModuleState } from "../module-values.ts"
import { formOptions, groupShows, hiddenBy, invalidOptions, optionGroups, pairedGroups, summaryOf, warned, type ShowContext } from "../panel-model.ts"
import { cardOf, type OptionValues } from "../plugin-values.ts"
import { PluginOptionField, useOptionWords } from "./PluginOptionField.tsx"

/** One plugin's options as a form: the description, the peace warning and every option, with the values kept by the caller. */
export function PluginSection({ entry, state, disabled, castles, accountId, register, onOptions, inForm, card, grouped }: {
    entry: PluginCatalogEntry; state: ModuleState; disabled: boolean; accountId: string | undefined; card?: string
    /** Groups the options into cards under their titles. Left out, they show in a plain list. */
    grouped?: boolean
    castles: AccountCastle[]
    register: (form: FormInstance | null) => void; onOptions: (options: OptionValues) => void
    /** Drawn inside another form, so it is a div: a form cannot hold a form. */
    inForm?: boolean
}) {
    const { t } = useTranslation("client")
    const { t: tb, i18n } = useTranslation("bot")
    const [form] = Form.useForm<{ options: OptionValues }>()
    useEffect(() => { register(form); return () => register(null) }, [form, register])
    const options = state.values[entry.key]?.options ?? {}
    const descriptionKey = `${entry.key}.description`
    const body = (
        <div className="gge-module-section">
            <div>
                {!card && i18n.exists(descriptionKey, { ns: "bot" }) && <Typography.Paragraph type="secondary">{tb(descriptionKey)}</Typography.Paragraph>}
                {!card && entry.breaksPeace && <Alert type="warning" showIcon title={t("plugins.breaksPeace")} description={t("plugins.breaksPeaceBody")} style={{ marginBottom: 16 }} />}
                {!card && entry.eventOnly !== undefined && <Alert type="info" showIcon title={t("plugins.eventOnly")} description={t("plugins.eventOnlyBody")} style={{ marginBottom: 16 }} />}
                <Form name={card ? `${entry.key}-${card}` : entry.key} form={form} component={inForm ? "div" : undefined} layout="vertical" requiredMark={false} disabled={disabled} initialValues={{ options }}
                    onValuesChange={(_, all) => onOptions({ ...options, ...all.options })}>
                    <PluginFields entry={entry} card={card} castles={castles} accountId={accountId} grouped={grouped} options={options} />
                </Form>
            </div>
        </div>
    )
    return card ? <ParchmentCard title={tb(`${entry.key}.${card}.title`)}>{body}</ParchmentCard> : body
}

function PluginFields({ entry, card, castles, accountId, grouped, options }: {
    entry: PluginCatalogEntry; card: string | undefined; castles: AccountCastle[]; accountId: string | undefined; grouped: boolean | undefined; options: OptionValues
}) {
    const { t } = useTranslation("client")
    const words = useOptionWords(entry.key)
    // An option tagged with an army mode shows only while the plugin's Army switch is on that mode.
    const modeKey = entry.options.find(def => def.type === "ArmyMode")?.key
    const armyMode = (Form.useWatch(["options", modeKey ?? ""]) as ArmyMode | undefined) ?? "autofill"
    // An option with showWhen shows only while the option it names holds one of the listed choices.
    const values = (Form.useWatch(["options"]) as Record<string, unknown> | undefined) ?? {}
    const context: ShowContext = { armyMode, values }
    const defs = formOptions(entry).filter(def => cardOf(def) === card)
    const fields = (list: PluginOptionDef[]) => (
        <Row gutter={[24, 0]}>
            {list.map((def, i) => <PluginOptionField key={def.key ?? `gap-${i}`} entry={entry} def={def} castles={castles} accountId={accountId} hidden={Boolean(hiddenBy(def, context))} warned={warned(def, context)} />)}
        </Row>
    )
    if (!grouped || card !== undefined) return fields(defs)

    const invalid = new Set(invalidOptions(entry, options).map(field => field.key))
    const groups = optionGroups(defs)
    const paired = pairedGroups(groups, context)
    return (
        <div className="gge-groups">
            {groups.map((group, i) => {
                const shown = groupShows(group, context)
                const key = group.head ? `${group.head.type}-${group.title}` : `lead-${i}`
                if (!group.defs.length) return shown && <div key={key}>{fields(group.head ? [group.head] : [])}</div>
                if (!group.head) return <div key={key} hidden={!shown}>{fields(group.defs)}</div>
                return (
                    <GroupCard key={key} title={words.label(group.head)} shown={shown} paired={paired.has(group)}
                        invalid={group.defs.some(def => def.key !== undefined && invalid.has(def.key))}
                        summary={summaryOf(group, options, context, words) || t("panel.summary.default")}>
                        {fields(group.defs)}
                    </GroupCard>
                )
            })}
        </div>
    )
}

/** One group of options as a card that starts open and can be closed: one with an option that can't be saved opens by itself, and a closed card says what it holds. */
function GroupCard({ title, shown, paired, invalid, summary, children }: { title: string; shown: boolean; paired: boolean; invalid: boolean; summary: string; children: ReactNode }) {
    const [open, setOpen] = useState(true)
    useEffect(() => { if (invalid) setOpen(true) }, [invalid])
    return (
        <CollapsiblePanel className="gge-group" data-paired={paired ? "" : undefined} hidden={!shown} title={<strong className="gge-display">{title}</strong>} summary={summary} open={open} onOpenChange={setOpen}>
            {children}
        </CollapsiblePanel>
    )
}
