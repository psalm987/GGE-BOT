import { useMutation } from "@tanstack/react-query"
import { Alert, App, Button, InputNumber, Skeleton, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { LICENCE_DAYS, MAX_LICENCES_PER_PURCHASE, type BillingConfig } from "@gge/contracts"
import { CrestEmpty, formatMoney, messageOf, ParchmentCard } from "@gge/ui"
import { orpc } from "../../api.ts"

/** Buys any number of licences in one payment: the price, what that many are good for, and the Pay button when paying online works. */
export function BuyCard({ config }: { config: BillingConfig | undefined }) {
    const { message } = App.useApp()
    const { t, i18n } = useTranslation("client")
    const [quantity, setQuantity] = useState(1)
    const checkout = useMutation(orpc.billing.checkout.mutationOptions({
        onSuccess: ({ authorizationUrl }) => window.location.assign(authorizationUrl),
        onError: error => message.error(messageOf(error)),
    }))
    if (!config)
        return <ParchmentCard title={t("licences.buy.title")} style={{ height: "100%" }}><Skeleton active paragraph={{ rows: 4 }} /></ParchmentCard>
    const { priceMinor, currency } = config
    if (priceMinor === null || currency === null)
        return <ParchmentCard title={t("licences.buy.title")} style={{ height: "100%" }}><CrestEmpty title={t("plan.buy.noneTitle")} hint={t("plan.buy.noneHint")} /></ParchmentCard>

    const money = (minor: number) => formatMoney(minor, currency, i18n.language)
    const total = money(priceMinor * quantity)
    return (
        <ParchmentCard title={t("licences.buy.title")} style={{ height: "100%" }}>
            {!config.onlinePayments && <Alert type="info" showIcon title={t("plan.buy.offline")} />}
            <div>
                <span className="gge-licence-price">{money(priceMinor)}</span>{" "}
                <Typography.Text type="secondary">{t("licences.buy.each", { days: LICENCE_DAYS })}</Typography.Text>
            </div>
            <div className="gge-field">
                <label className="gge-field-label" htmlFor="licence-quantity">{t("licences.buy.quantity")}</label>
                <InputNumber id="licence-quantity" size="large" mode="spinner" min={1} max={MAX_LICENCES_PER_PURCHASE} precision={0} value={quantity} changeOnWheel={false}
                    onChange={value => setQuantity(value ?? 1)} aria-describedby="licence-example" style={{ width: 160 }} />
                <div id="licence-example" className="gge-field-hint">
                    {quantity === 1 ? t("licences.buy.exampleOne", { days: LICENCE_DAYS }) : t("licences.buy.example", { count: quantity, days: LICENCE_DAYS, total: LICENCE_DAYS * quantity })}
                    {config.points > 0 && <> {t("plan.buy.points", { count: config.points * quantity })}.</>}
                </div>
            </div>
            <div className="gge-licence-total" aria-live="polite">
                <span>{t("licences.buy.total")}</span>
                <strong>{total}</strong>
            </div>
            {config.onlinePayments && (
                <Button type="primary" size="large" block loading={checkout.isPending} onClick={() => checkout.mutate({ quantity })}>{t("licences.buy.pay", { price: total })}</Button>
            )}
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>{t("licences.buy.once")}</Typography.Text>
        </ParchmentCard>
    )
}
