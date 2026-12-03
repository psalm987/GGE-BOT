import { Alert, Form, Row, Typography, type FormInstance } from "antd"
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import type { AccountCastle, ArmyMode, PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"
import { ParchmentCard } from "@gge/ui"
import type { ModuleState } from "../module-values.ts"
import { cardOf, type OptionValues } from "../plugin-values.ts"
import { PluginOptionField } from "./PluginOptionField.tsx"

/**
 * One plugin's options as a form: the description, the peace warning and every option, with the values kept by the caller.
 * With `card`, only that card's options, in a card of their own. Without it, the options no card asked for.
 */
export function PluginSection({ entry, state, disabled, castles, accountId, register, onOptions, inForm, card }: {
    entry: PluginCatalogEntry; state: ModuleState; disabled: boolean; accountId: string | undefined; card?: string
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
                    <PluginFields entry={entry} card={card} castles={castles} accountId={accountId} />
                </Form>
            </div>
        </div>
    )
    return card ? <ParchmentCard title={tb(`${entry.key}.${card}.title`)}>{body}</ParchmentCard> : body
}

function PluginFields({ entry, card, castles, accountId }: { entry: PluginCatalogEntry; card: string | undefined; castles: AccountCastle[]; accountId: string | undefined }) {
    // An option tagged with an army mode shows only while the plugin's Army switch is on that mode.
    const modeKey = entry.options.find(def => def.type === "ArmyMode")?.key
    const mode = (Form.useWatch(["options", modeKey ?? ""]) as ArmyMode | undefined) ?? "autofill"
    const otherMode = (def: PluginOptionDef) => "army" in def && def.army !== undefined && def.army !== mode
    // An option with showWhen shows only while the option it names holds one of the listed choices.
    const values = (Form.useWatch(["options"]) as Record<string, unknown> | undefined) ?? {}
    const unwanted = (def: PluginOptionDef) => def.type !== "" && def.showWhen !== undefined && !def.showWhen.in.includes(Number(values[def.showWhen.key]))
    return (
        <Row gutter={[24, 0]}>
            {entry.options.filter(def => cardOf(def) === card).map((def, i) => <PluginOptionField key={def.key ?? `gap-${i}`} entry={entry} def={def} castles={castles} accountId={accountId}
                hidden={otherMode(def) || unwanted(def)} />)}
        </Row>
    )
}
