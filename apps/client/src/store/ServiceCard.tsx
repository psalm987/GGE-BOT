import { Button, Modal } from "antd"
import { useTranslation } from "react-i18next"
import { OVERSEER_SERVICES, type IconId, type StoreService } from "@gge/contracts"
import { Icon } from "@gge/ui"
import { client } from "../api.ts"
import { spanText } from "./format.ts"
import { TradeActions, TradeResult } from "./TradeActions.tsx"
import type { Unbuyable } from "./store-model.ts"
import { useTrade } from "./use-trade.ts"

const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1)
const categoryOf = (service: StoreService["service"]) => OVERSEER_SERVICES.find(entry => entry.id === service)?.category ?? "other"
const effectOf = (service: StoreService["service"]) => categoryOf(service) === "production" ? "production" : service
const ICON_OF_CATEGORY: Record<string, IconId> = { marauder: "crossed-axes", production: "overlord-helm", other: "banknote" }

const serviceIcon = (service: StoreService["service"]): IconId => service === "drillInstructor" ? "swordman" : ICON_OF_CATEGORY[categoryOf(service)] ?? "overlord-helm"

function useServiceName() {
    const { t } = useTranslation("bot")
    return (service: StoreService["service"]) => t(`overseerName${capital(service)}`)
}

type CardProps = { service: StoreService; blocked: Unbuyable | undefined; balance: number | undefined; onOpen: () => void }

export const hireBlock = (service: StoreService, balance: number | undefined, blocked: Unbuyable | undefined): Unbuyable | "short" | undefined =>
    blocked ?? (service.price === undefined ? "priceUnknown" : balance !== undefined && balance < service.price ? "short" : undefined)

export function ServiceCard({ service, blocked, balance, onOpen }: CardProps) {
    const { t, i18n } = useTranslation("client")
    const name = useServiceName()(service.service)
    const number = new Intl.NumberFormat(i18n.language)
    const days = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "day", unitDisplay: "long" })
    const running = (service.runningSeconds ?? 0) > 0
    const block = hireBlock(service, balance, blocked)
    return (
        <article className="gge-store-service" aria-label={name}>
            <Icon icon={serviceIcon(service.service)} size={44} />
            <div className="gge-store-service-main">
                <h3 className="gge-store-service-name">{name}</h3>
                <p className="gge-store-muted">{t(`store.service.effect.${effectOf(service.service)}`)}</p>
                <p className="gge-store-service-facts">
                    {service.durationDays !== undefined && <span>{days.format(service.durationDays)}</span>}
                    {service.price !== undefined && <span className="gge-store-card-price"><Icon icon="gems" size={20} /><span>{number.format(service.price)}</span><span className="gge-sr-only">{t("dashboard.kpi.rubies")}</span></span>}
                    {running && <span className="gge-store-running">{t("store.service.left", { time: spanText(service.runningSeconds! * 1000, i18n.language) })}</span>}
                </p>
                {block && <p className="gge-store-card-note gge-store-card-note-warn">{block === "short" ? t("store.service.short") : t(`store.block.${block}`)}</p>}
            </div>
            <Button size="large" type={block ? "default" : "primary"} onClick={onOpen} aria-label={`${running ? t("store.service.extend") : t("store.service.hire")}: ${name}`}>
                {running ? t("store.service.extend") : t("store.service.hire")}
            </Button>
        </article>
    )
}

type FormProps = { service: StoreService; name: string; balance: number | undefined; block: Unbuyable | "short" | undefined; phase: Parameters<typeof TradeResult>[0]["phase"]; onConfirm: () => void; onChange: () => void; onClose: () => void }

export function HireForm({ service, name, balance, block, phase, onConfirm, onChange, onClose }: FormProps) {
    const { t, i18n } = useTranslation("client")
    const running = (service.runningSeconds ?? 0) > 0
    const reason = block === "short" ? t("store.service.short") : block ? t(`store.block.${block}`) : undefined
    return (
        <div className="gge-store-buy">
            <div className="gge-store-buy-item">
                <Icon icon={serviceIcon(service.service)} size={64} />
                <div>
                    <strong className="gge-store-buy-name">{name}</strong>
                    <span className="gge-store-muted">{t(`store.service.effect.${effectOf(service.service)}`)}</span>
                </div>
            </div>
            {service.price !== undefined && (
                <p className="gge-store-cost">
                    <span>{t("store.service.spends", { price: service.price })}</span>
                    <span className="gge-store-muted">{balance === undefined ? t("store.balanceUnknown") : `/ ${new Intl.NumberFormat(i18n.language).format(balance)}`}</span>
                </p>
            )}
            <TradeResult phase={phase} currencyName={t("dashboard.kpi.rubies")} />
            <TradeActions phase={phase} confirmLabel={running ? t("store.service.extend") : t("store.service.hire")} blocked={reason} onConfirm={onConfirm} onChange={onChange} onClose={onClose} />
        </div>
    )
}

type DialogProps = { accountId: string; service: StoreService; balance: number | undefined; blocked: Unbuyable | undefined; onSettled: () => void; onClose: () => void }

export function HireDialog({ accountId, service, balance, blocked, onSettled, onClose }: DialogProps) {
    const { t } = useTranslation("client")
    const name = useServiceName()(service.service)
    const trade = useTrade(requestId => client.store.hire({ accountId, requestId, service: service.service, expectedPrice: service.price! }), onSettled)
    const waiting = trade.phase.step === "waiting"
    const running = (service.runningSeconds ?? 0) > 0
    const block = hireBlock(service, balance, blocked)
    return (
        <Modal open title={running ? t("store.service.extend") : t("store.service.hire")} footer={null} onCancel={onClose} closable={!waiting} maskClosable={false} keyboard={!waiting}
            destroyOnHidden centered width={480}>
            <HireForm service={service} name={name} balance={balance} block={block} phase={trade.phase} onConfirm={trade.press} onChange={trade.startNewOrder} onClose={onClose} />
        </Modal>
    )
}
