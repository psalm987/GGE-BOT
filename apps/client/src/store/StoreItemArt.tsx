import { Icon } from "@gge/ui"
import type { ItemArt } from "./item-art.ts"

export function StoreItemArt({ art, amount, size = 72, language }: { art: ItemArt; amount: number; size?: number; language: string }) {
    return (
        <span className={`gge-store-art gge-store-art-${art.frame}`} style={{ "--gge-tint-of": `var(--gge-${art.tint})`, width: size, height: size } as React.CSSProperties}>
            <Icon icon={art.icon} size={Math.round(size * 0.62)} />
            <span className="gge-store-art-amount">{`${new Intl.NumberFormat(language).format(amount)}×`}</span>
        </span>
    )
}
