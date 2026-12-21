import { useTranslation } from "react-i18next"
import type { StoreItem } from "@gge/contracts"
import { CurrencyPicture } from "./CurrencyPicture.tsx"
import type { ItemArt } from "./item-art.ts"
import type { CurrencyLook } from "./store-art.ts"
import { StoreItemArt } from "./StoreItemArt.tsx"
import type { CardState } from "./store-model.ts"

type Props = {
    item: StoreItem; name: string; art: ItemArt; currencyName: string | undefined; currencyLook: CurrencyLook; state: CardState
    /** What the bot buys of this item on its own, as the card says it. */
    auto?: string
    onOpen: () => void
}

function useStateText(item: StoreItem, state: CardState) {
    const { t } = useTranslation("client")
    if (state.kind === "soldOut") return t("store.card.soldOut")
    if (state.kind === "tooExpensive") return t("store.card.tooExpensive", { short: state.short })
    if (state.kind === "blocked") return state.reason === "stopped" ? undefined : t(`store.block.${state.reason}`)
    return item.left !== undefined ? t("store.card.left", { left: item.left }) : undefined
}

export function ItemCard({ item, name, art, currencyName, currencyLook, state, auto, onOpen }: Props) {
    const { i18n } = useTranslation("client")
    const note = useStateText(item, state)
    const number = new Intl.NumberFormat(i18n.language)
    const quiet = state.kind !== "ready"
    return (
        <button type="button" className={`gge-store-card${quiet ? " gge-store-card-quiet" : ""}`} data-state={state.kind} onClick={onOpen}>
            <StoreItemArt art={art} amount={item.amount} language={i18n.language} />
            <span className="gge-store-card-name">{name}</span>
            <span className="gge-store-card-price">
                <CurrencyPicture look={currencyLook} size={20} />
                <span>{number.format(item.price)}</span>
                {currencyName && <span className="gge-sr-only">{currencyName}</span>}
            </span>
            {auto && <span className="gge-store-card-auto">{auto}</span>}
            {note && <span className={`gge-store-card-note${state.kind === "ready" ? "" : " gge-store-card-note-warn"}`}>{note}</span>}
        </button>
    )
}
