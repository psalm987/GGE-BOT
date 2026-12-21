import { MinusOutlined, PlusOutlined } from "@ant-design/icons"
import { Button, InputNumber, Modal, Slider } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { StoreItem, StoreShopId } from "@gge/contracts"
import { client } from "../api.ts"
import { CurrencyPicture } from "./CurrencyPicture.tsx"
import type { ItemArt } from "./item-art.ts"
import type { CurrencyLook } from "./store-art.ts"
import { StoreItemArt } from "./StoreItemArt.tsx"
import { TradeActions, TradeResult } from "./TradeActions.tsx"
import { clampQuantity, maxQuantity, type TradePhase, type Unbuyable } from "./store-model.ts"
import { RefillEditor } from "./RefillEditor.tsx"
import { storePluginOf } from "./store-refill.ts"
import { useTrade } from "./use-trade.ts"

export type BuyTarget = { shop: StoreShopId; tab: string; item: StoreItem; name: string; art: ItemArt; currencyName: string | undefined; currencyLook: CurrencyLook; balance: number | undefined; blocked: Unbuyable | undefined }

type FormProps = {
    target: BuyTarget
    quantity: number
    phase: TradePhase
    onQuantity: (quantity: number) => void
    onConfirm: () => void
    onChange: () => void
    onClose: () => void
}

function useBlockedText(target: BuyTarget, max: number) {
    const { t } = useTranslation("client")
    const { blocked, item, balance } = target
    if (blocked) return t(`store.block.${blocked}`)
    if (item.left === 0) return t("store.card.soldOut")
    if (max < 1) return balance === undefined ? t("store.balanceUnknown") : t("store.dialog.cannotPay")
    return undefined
}

export function BuyForm({ target, quantity, phase, onQuantity, onConfirm, onChange, onClose }: FormProps) {
    const { t, i18n } = useTranslation("client")
    const { item, balance, art, name, currencyName, currencyLook } = target
    const max = maxQuantity(item, balance)
    const locked = phase.step !== "idle"
    const blocked = useBlockedText(target, max)
    const number = new Intl.NumberFormat(i18n.language)
    const cost = item.price * quantity
    const step = (by: number) => onQuantity(clampQuantity(quantity + by, max))
    return (
        <div className="gge-store-buy">
            <div className="gge-store-buy-item">
                <StoreItemArt art={art} amount={item.amount} size={96} language={i18n.language} />
                <div>
                    <strong className="gge-store-buy-name">{name}</strong>
                    {item.left !== undefined && <span className="gge-store-muted">{t("store.card.left", { left: item.left })}</span>}
                </div>
            </div>
            <div className="gge-store-qty" role="group" aria-label={t("store.dialog.quantity")}>
                <Button size="large" icon={<MinusOutlined />} aria-label={t("store.dialog.less")} disabled={locked || quantity <= 1} onClick={() => step(-1)} />
                <InputNumber className="gge-store-qty-input" size="large" controls={false} min={1} max={Math.max(1, max)} value={quantity} disabled={locked || max < 1}
                    aria-label={t("store.dialog.quantity")} onChange={value => onQuantity(clampQuantity(Number(value), max))} />
                <Button size="large" icon={<PlusOutlined />} aria-label={t("store.dialog.more")} disabled={locked || quantity >= max} onClick={() => step(1)} />
                <Slider className="gge-store-qty-slider" min={1} max={Math.max(2, max)} value={quantity} disabled={locked || max < 2} tooltip={{ open: false }}
                    ariaLabelForHandle={t("store.dialog.quantity")} onChange={value => onQuantity(clampQuantity(value, max))} />
                <Button size="large" disabled={locked || max < 2 || quantity >= max} onClick={() => onQuantity(max)}>{t("store.dialog.max")}</Button>
            </div>
            <p className="gge-store-cost">
                <span>{t("store.dialog.cost")}</span>
                <CurrencyPicture look={currencyLook} size={22} />
                <strong>{number.format(cost)}</strong>
                <span className="gge-store-muted">{balance === undefined ? t("store.balanceUnknown") : `/ ${number.format(balance)}`}</span>
                {currencyName && <span className="gge-sr-only">{currencyName}</span>}
            </p>
            <TradeResult phase={phase} currencyName={currencyName} />
            <TradeActions phase={phase} confirmLabel={t("store.trade.buy")} blocked={blocked} onConfirm={onConfirm} onChange={onChange} onClose={onClose} />
        </div>
    )
}

export function BuyDialog({ accountId, target, onSettled, onClose }: { accountId: string; target: BuyTarget; onSettled: () => void; onClose: () => void }) {
    const { t } = useTranslation("client")
    const [quantity, setQuantity] = useState(1)
    const { shop, tab, item } = target
    const trade = useTrade(requestId => client.store.buy({ accountId, requestId, shop, tab, pid: item.pid, quantity, expectedPrice: item.price }), onSettled)
    const waiting = trade.phase.step === "waiting"
    return (
        <Modal open title={t("store.dialog.buyTitle")} footer={null} onCancel={onClose} closable={!waiting} maskClosable={false} keyboard={!waiting} destroyOnHidden centered width={520}>
            <BuyForm target={target} quantity={quantity} phase={trade.phase} onQuantity={setQuantity} onConfirm={trade.press}
                onChange={trade.startNewOrder} onClose={onClose} />
            {storePluginOf(shop) && <RefillEditor shop={shop} item={item} />}
        </Modal>
    )
}
