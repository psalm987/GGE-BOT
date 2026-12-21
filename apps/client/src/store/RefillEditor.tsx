import { DeleteOutlined, PlusOutlined } from "@ant-design/icons"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Checkbox, InputNumber, Switch } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { StoreItem, StoreShopId } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { CastleSelect } from "../components/PluginOptionField.tsx"
import { useCurrentAccount } from "../current-account.tsx"
import { optionValues } from "../plugin-values.ts"
import { hasRule, logOnlyKey, logsOnly, NEW_REFILL, newKeep, ruleOf, settingsWithRule, storePluginOf, type ArmourerRule, type EventShopRule, type ItemRule } from "./store-refill.ts"

/** One Store item's automatic buying, saved into its shop's plugin, with the shop's Log only beside it while that stops it. */
export function RefillEditor({ shop, item }: { shop: StoreShopId; item: StoreItem }) {
    const { t } = useTranslation("client")
    const { message } = App.useApp()
    const account = useCurrentAccount()
    const catalog = useQuery(orpc.plugins.catalog.queryOptions())
    const plugin = storePluginOf(shop)
    const entry = catalog.data?.find(candidate => candidate.key === plugin)
    const options = entry && optionValues(entry, account.plugins[entry.key]?.options)
    const saved = options && ruleOf(shop, options, item.pid, item.unit)
    const savedLogOnly = options !== undefined && logsOnly(shop, options)
    const [rule, setRule] = useState<ItemRule>()
    const [logOnly, setLogOnly] = useState<boolean>()
    const draft = rule ?? saved
    const logging = logOnly ?? savedLogOnly
    const changed = (rule !== undefined && JSON.stringify(rule) !== JSON.stringify(saved)) || (logOnly !== undefined && logOnly !== savedLogOnly)

    const save = useMutation(orpc.accounts.update.mutationOptions({
        onSuccess: () => {
            setRule(undefined)
            setLogOnly(undefined)
            void queryClient.invalidateQueries({ queryKey: orpc.accounts.list.key() })
            message.success(t("store.auto.saved"))
        },
        onError: error => message.error(messageOf(error)),
    }))

    if (!entry || !draft) return null
    const key = logOnlyKey(shop)
    const enabled = Boolean(account.plugins[entry.key]?.enabled)
    const onSave = () => save.mutate({
        id: account.id,
        plugins: settingsWithRule(account.plugins, entry, item.pid, draft, key && logOnly !== undefined ? { [key]: logOnly } : {}),
    })
    return (
        <section className="gge-store-auto" aria-label={t("store.auto.title")}>
            <h3 className="gge-store-auto-title">{t("store.auto.title")}</h3>
            {draft.kind === "eventShop"
                ? <EventShopFields rule={draft} item={item} disabled={save.isPending} onChange={setRule} />
                : <ArmourerFields rule={draft} disabled={save.isPending} onChange={setRule} />}
            {(savedLogOnly || logging) && hasRule(draft) && (
                <Alert type={logging ? "warning" : "info"} showIcon title={t(logging ? "store.auto.logOnly" : "store.auto.logOnlyOff")}
                    action={<label className="gge-store-auto-switch"><Switch checked={logging} disabled={save.isPending} onChange={setLogOnly} /> {t("store.auto.logOnlySwitch")}</label>} />
            )}
            {!enabled && hasRule(draft) && <p className="gge-store-muted">{t("store.auto.turnsOn")}</p>}
            <Button type="primary" disabled={!changed} loading={save.isPending} onClick={onSave}>{t("store.auto.save")}</Button>
        </section>
    )
}

function EventShopFields({ rule, item, disabled, onChange }: { rule: EventShopRule; item: StoreItem; disabled: boolean; onChange: (rule: EventShopRule) => void }) {
    const { t, i18n } = useTranslation("client")
    const number = new Intl.NumberFormat(i18n.language)
    const whole = (value: number | null, min: number) => Math.max(min, Math.floor(Number(value) || min))
    const refillable = item.unit !== undefined
    return (
        <>
            <div className="gge-store-auto-row">
                <Checkbox checked={rule.most !== undefined} disabled={disabled} onChange={event => onChange({ ...rule, most: event.target.checked ? 1 : undefined })}>{t("store.auto.each")}</Checkbox>
                {rule.most !== undefined && (
                    <label className="gge-store-auto-field">{t("store.auto.most")}
                        <InputNumber min={1} max={1000} value={rule.most} disabled={disabled} onChange={value => onChange({ ...rule, most: whole(value, 1) })} />
                    </label>
                )}
            </div>
            <div className="gge-store-auto-row">
                <Checkbox checked={rule.refill !== undefined} disabled={disabled || (!refillable && rule.refill === undefined)}
                    onChange={event => onChange({ ...rule, refill: event.target.checked ? { ...NEW_REFILL } : undefined })}>{t("store.auto.refill")}</Checkbox>
                {rule.refill && (
                    <>
                        <label className="gge-store-auto-field">{t("store.auto.below")}
                            <InputNumber min={1} max={2_000_000_000} value={rule.refill.below} disabled={disabled} onChange={value => onChange({ ...rule, refill: { ...rule.refill!, below: whole(value, 1) } })} />
                        </label>
                        <label className="gge-store-auto-field">{t("store.auto.packs")}
                            <InputNumber min={1} max={99} value={rule.refill.packs} disabled={disabled} onChange={value => onChange({ ...rule, refill: { ...rule.refill!, packs: Math.min(99, whole(value, 1)) } })} />
                        </label>
                    </>
                )}
            </div>
            <p className="gge-store-muted">{refillable ? t("store.auto.holds", { amount: number.format(item.amount) }) : t("store.auto.noUnit")}</p>
        </>
    )
}

function ArmourerFields({ rule, disabled, onChange }: { rule: ArmourerRule; disabled: boolean; onChange: (rule: ArmourerRule) => void }) {
    const { t } = useTranslation("client")
    const castles = useCurrentAccount().status?.castles ?? []
    const set = (index: number, keep: ArmourerRule["keeps"][number] | undefined) =>
        onChange({ ...rule, keeps: keep ? rule.keeps.map((old, i) => i === index ? keep : old) : rule.keeps.filter((_, i) => i !== index) })
    return (
        <>
            <p className="gge-store-muted">{t("store.auto.keepHint")}</p>
            {rule.keeps.map((keep, i) => (
                <div key={i} className="gge-store-auto-row">
                    <CastleSelect castles={castles} value={keep.castle} aria-label={t("store.auto.castle")} style={{ minWidth: 200, flex: "1 1 200px" }}
                        onChange={castle => castle && set(i, { ...keep, castle })} />
                    <label className="gge-store-auto-field">{t("store.auto.stock")}
                        <InputNumber min={0} max={2_000_000_000} step={100} value={keep.stock} disabled={disabled} onChange={value => set(i, { ...keep, stock: Math.max(0, Math.floor(Number(value) || 0)) })} />
                    </label>
                    <Button icon={<DeleteOutlined />} aria-label={t("store.auto.remove")} disabled={disabled} onClick={() => set(i, undefined)} />
                </div>
            ))}
            <Button icon={<PlusOutlined />} disabled={disabled} onClick={() => onChange({ ...rule, keeps: [...rule.keeps, newKeep(rule.keeps, castles)] })}>{t("store.auto.addCastle")}</Button>
        </>
    )
}
